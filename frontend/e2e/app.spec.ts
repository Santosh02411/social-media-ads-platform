import { mkdirSync } from 'node:fs'
import { test, expect, type Locator, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

// One continuous journey (serial, shared browser session): a new user signs up, connects ad accounts,
// uploads media, writes copy with AI, publishes through the real queue, controls the ads, and reads
// real metrics. The backend talks to the local mock of Meta/Google/TikTok/Claude (see scripts/).
test.describe.configure({ mode: 'serial' })

const API = 'http://localhost:8787'
const ORIGIN = 'http://localhost:3000'
const PASSWORD = 'Str0ngPassw0rd'
const EMAIL = `ui+${Date.now()}@example.com`
const CAMPAIGN = `Coffee Launch ${Date.now() % 10000}`

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
// A minimal MP4 header ("ftyp" box) followed by padding
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(4084, 1)])

let page: Page
const pageErrors: string[] = []
const consoleErrors: string[] = []

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext()
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (msg) => {
    // Intentional 4xx responses (bad token, conflicts) log "Failed to load resource": not a page bug
    if (msg.type() === 'error' && !msg.text().includes('Failed to load resource'))
      consoleErrors.push(msg.text())
  })
})

test.afterAll(async () => {
  await page.context().close()
})

/** Accepts a confirmation, whether it is a native dialog or an in-page one. */
async function confirmDialog(action: () => Promise<void>) {
  page.once('dialog', (dialog) => void dialog.accept())
  await action()
  const inPage = page
    .getByRole('dialog')
    .getByRole('button', { name: /^(confirm|delete|disconnect|remove)/i })
  if (await inPage.isVisible({ timeout: 1000 }).catch(() => false)) await inPage.click()
}

/** README screenshots: SCREENSHOTS=1 npm run test:e2e. Hides toasts and swaps the random test e-mail. */
async function shot(name: string, options: { focus?: Locator } = {}) {
  if (!process.env.SCREENSHOTS) return
  mkdirSync('../docs/screenshots', { recursive: true })
  // Toasts auto-dismiss within 5 s (errors are the longest): wait it out so none is in the picture
  await page.waitForTimeout(5500)
  await page.evaluate(() => {
    document.querySelectorAll('p[title$="@example.com"]').forEach((e) => (e.textContent = 'you@example.com'))
  })
  if (options.focus) await options.focus.scrollIntoViewIfNeeded()
  else await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(900) // let charts finish animating
  await page.screenshot({ path: `../docs/screenshots/${name}.png` })
}

/** WCAG A/AA findings (serious + critical) for the current page, as readable lines. */
async function accessibilityProblems(label: string): Promise<string[]> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map(
      (v) =>
        `[${label}] ${v.id} (${v.impact}): ${v.help} -> ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(' '))
          .join(' | ')}`,
    )
}

async function expectAccessible(label: string) {
  const problems = await accessibilityProblems(label)
  expect(problems, problems.join('\n')).toEqual([])
}

const card = (title: string) =>
  page
    .locator('li, div.bg-white')
    .filter({ has: page.getByRole('heading', { name: title }) })
    .last()
const nav = (name: string) => page.getByRole('link', { name, exact: true }).first()

test('protected pages send a signed-out visitor to the login page', async () => {
  await page.goto('/dashboard')
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('heading', { name: 'Sign in to account' })).toBeVisible()
  await expectAccessible('login page')
})

test('sign-up validates, then creates the account', async () => {
  await page.getByRole('button', { name: 'Sign up' }).first().click()
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()

  await page.getByLabel('Full Name').fill('Ursula UI')
  await page.getByLabel('Email address').fill(EMAIL)
  const submit = page.locator('form').getByRole('button', { name: 'Sign up' })

  await page.getByLabel('Password', { exact: true }).fill('abcdefghij')
  await page.getByLabel('Confirm Password').fill('abcdefghij')
  await submit.click()
  await expect(page.getByText('Password must contain at least one number')).toBeVisible()

  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByLabel('Confirm Password').fill('Different1234')
  await submit.click()
  await expect(page.getByText('Passwords do not match')).toBeVisible()

  await page.getByLabel('Confirm Password').fill(PASSWORD)
  await submit.click()
  await expect(page.getByText('Account created! Please sign in.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Sign in to account' })).toBeVisible()
})

test('sign-in: wrong password is refused, right password opens the (empty) dashboard', async () => {
  await page.getByLabel('Email address').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('WrongPassw0rd')
  await page.locator('form').getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Invalid email or password')).toBeVisible()
  await expect(page).toHaveURL(/\/login/)

  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.locator('form').getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/dashboard/)
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await expect(page.getByText('No performance data yet')).toBeVisible() // honest empty state, no fake numbers
  await shot('dashboard-empty')
})

test('integrations: one-click OAuth for Facebook, Google and TikTok; manual for Instagram', async () => {
  await nav('Integrations').click()
  await expect(page.getByRole('heading', { name: 'Integrations' })).toBeVisible()
  await expect(page.getByText('Sandbox mode')).toBeVisible()

  for (const name of ['Facebook', 'Google Ads', 'TikTok']) {
    await card(name)
      .getByRole('button', { name: `Connect with ${name}` })
      .click()
    await expect(page.getByText('Platform connected')).toBeVisible({ timeout: 20_000 }) // round trip through provider + callback
    await expect(card(name).getByText('Connected', { exact: true })).toBeVisible()
    await page
      .getByText('Platform connected')
      .waitFor({ state: 'hidden', timeout: 15_000 })
      .catch(() => {})
  }
  await expect(card('Facebook').getByText('Mock Ad Account')).toBeVisible()

  // Instagram by hand: a bad token is rejected by the platform, a good one connects
  await card('Instagram').getByRole('button', { name: 'Enter credentials manually' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Access token').fill('bad-token')
  await dialog.getByLabel('Ad account ID').fill('555111')
  await dialog.getByLabel('Facebook Page ID').fill('777')
  await dialog.getByLabel('Instagram business account ID').fill('888')
  await dialog.getByRole('button', { name: 'Verify and connect' }).click()
  await expect(page.getByText(/invalid or expired/i)).toBeVisible()
  await dialog.getByLabel('Access token').fill('manual-ig-token')
  await dialog.getByRole('button', { name: 'Verify and connect' }).click()
  await expect(page.getByText('Instagram connected')).toBeVisible()
  await expect(card('Instagram').getByText('Manual credentials')).toBeVisible()

  // "Test connection" is a real call
  await card('Instagram').getByRole('button', { name: 'Test connection' }).click()
  await expect(page.getByText(/Connected to Mock Ad Account/)).toBeVisible()
  await shot('integrations')
})

test('media: upload an image and a video, preview them', async () => {
  await nav('Media').click()
  await expect(
    page
      .getByRole('heading', { name: 'Media Library' })
      .or(page.getByRole('heading', { name: /Media/ }))
      .first(),
  ).toBeVisible()

  for (const file of [
    { name: 'hero.png', mimeType: 'image/png', buffer: PNG },
    { name: 'promo.mp4', mimeType: 'video/mp4', buffer: MP4 },
  ]) {
    await page.locator('input[type=file]').setInputFiles(file)
    await page.getByRole('button', { name: 'Upload Media' }).click()
    // wait for the upload to FINISH (the file name is also shown in the "Selected" panel before that)
    const done = page.getByText('Media uploaded successfully!')
    await expect(done).toBeVisible()
    await done.waitFor({ state: 'hidden', timeout: 15_000 })
  }
  await expect(page.locator('img[alt="hero.png"]')).toBeVisible()
  await expect(page.locator('video')).toHaveCount(1)
  // the image really loads through the authenticated file route
  await expect
    .poll(() => page.locator('img[alt="hero.png"]').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0)
  await shot('media')
})

test('new campaign: AI copy, creative, targeting, then publish through the queue', async () => {
  await nav('Campaigns').click()
  await page
    .getByRole('link', { name: /New Campaign/ })
    .first()
    .click()
  await expect(page.getByRole('heading', { name: 'New campaign' })).toBeVisible()

  await page.getByLabel('Campaign name').fill(CAMPAIGN)
  for (const platform of ['Facebook', 'Instagram', 'Google Ads', 'TikTok']) {
    await page.locator('label', { hasText: platform }).first().locator('input').check()
  }

  // AI copy (the Claude API, here answered by the mock)
  await page.getByLabel('Product name').fill('Bean Box')
  await page.getByLabel('Product description').fill('Small-batch coffee roasted to order and shipped fresh.')
  await page.getByRole('button', { name: 'Generate copy' }).click()
  await expect(page.getByText('Fresh Roasted Coffee').first()).toBeVisible()
  await page.getByRole('button', { name: 'Use this copy' }).click()
  await expect(page.getByText(/Copy applied/)).toBeVisible()
  await expect(page.getByLabel(/^Headline/)).toHaveValue('Fresh Roasted Coffee')

  await page.getByLabel('Destination URL').fill('https://example.com/coffee')
  await page.getByRole('button', { name: 'United Kingdom' }).click()
  await page.getByLabel(/Google keywords/).fill('fresh coffee, coffee subscription')
  await page.locator('label:has(img[alt="hero.png"]) input').check()
  await page.locator('label:has-text("promo.mp4") input').check()

  await shot('new-campaign', { focus: page.getByText('Write the copy with AI') })
  await page.getByRole('button', { name: 'Create and publish' }).click()
  await expect(page).toHaveURL(/\/campaigns$/)
  await expect(page.getByText('Publishing started').first()).toBeVisible()
})

test('the campaign publishes on every platform and ends up paused (safe default)', async () => {
  const row = page.locator('li').filter({ hasText: CAMPAIGN })
  await expect(row.getByText('created', { exact: true })).toHaveCount(4, { timeout: 60_000 })
  await expect(row.getByText('paused', { exact: true })).toBeVisible()
  await expect(row.getByText(/Ads exist on the platforms but are paused/)).toBeVisible()
  await shot('campaigns')
})

test('activate, refuse to delete a live campaign, then pause', async () => {
  const row = () => page.locator('li').filter({ hasText: CAMPAIGN })
  await row().getByRole('button', { name: 'Activate' }).click()
  await expect(row().getByText('active', { exact: true })).toBeVisible({ timeout: 45_000 })

  await confirmDialog(() => row().getByTitle('Delete').click())
  await expect(page.getByText(/Pause the campaign before deleting/)).toBeVisible()
  await expect(row()).toBeVisible()

  await row().getByRole('button', { name: 'Pause' }).click()
  await expect(row().getByText('paused', { exact: true })).toBeVisible({ timeout: 45_000 })
})

test('dashboard shows the real numbers the platforms reported', async () => {
  await nav('Dashboard').click()
  await page.getByRole('button', { name: 'Sync' }).click()
  await expect(page.getByText(/Refreshing the numbers/)).toBeVisible()

  // totals of the mock: 14,430 impressions, 636 clicks, $312.00 spend
  await expect(page.getByText('14,430').first()).toBeVisible({ timeout: 45_000 })
  await expect(page.getByText('636').first()).toBeVisible()
  await expect(page.getByText('$312.00').first()).toBeVisible()
  await expect(page.locator('.recharts-surface').first()).toBeVisible()
  await expect(page.getByText('Top campaigns by spend')).toBeVisible()
  await expect(page.getByText(CAMPAIGN).first()).toBeVisible()
  await expect(page.getByText('No performance data yet')).toHaveCount(0)
  await shot('dashboard')
})

test('campaign list: server-side paging, search, filter and sort', async () => {
  const platforms = await (await page.context().request.get(`${API}/api/platforms/connected`)).json()
  const platformId = platforms.platforms[0].id
  for (let i = 1; i <= 12; i++) {
    const res = await page.context().request.post(`${API}/api/campaigns`, {
      headers: { Origin: ORIGIN },
      data: { title: `Draft ${String(i).padStart(2, '0')}`, budget: 5 + i, platforms: [platformId] },
    })
    expect(res.status()).toBe(201)
  }

  await nav('Campaigns').click()
  await expect(page.getByText(/1–10 of 13/)).toBeVisible()
  await expect(page.locator('ul > li').filter({ has: page.getByRole('heading') })).toHaveCount(10)

  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText(/11–13 of 13/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled()
  await page.getByRole('button', { name: 'Previous' }).click()

  await page.getByLabel('Search campaigns').fill('Draft 07')
  await expect(page.getByRole('heading', { name: 'Draft 07' })).toBeVisible()
  await expect(page.locator('ul > li').filter({ has: page.getByRole('heading') })).toHaveCount(1)
  await page.getByLabel('Search campaigns').fill('')

  await page.getByLabel('Filter by status').selectOption('paused')
  await expect(page.locator('ul > li').filter({ has: page.getByRole('heading') })).toHaveCount(1)
  await expect(page.getByRole('heading', { name: CAMPAIGN })).toBeVisible()
  await page.getByLabel('Filter by status').selectOption('all')

  await page.getByLabel('Search campaigns').fill('Draft')
  await page.getByLabel('Sort campaigns').selectOption('budget')
  await expect(page.locator('ul > li').first().getByRole('heading')).toHaveText('Draft 12') // highest budget first
  await page.getByLabel('Sort campaigns').selectOption('name')
  await expect(page.locator('ul > li').first().getByRole('heading')).toHaveText('Draft 01')
})

test('delete asks first: Escape and Cancel keep the campaign, Delete removes it', async () => {
  await page.getByLabel('Search campaigns').fill('Draft 12')
  const row = page.locator('li').filter({ hasText: 'Draft 12' })
  const dialog = page.getByRole('dialog', { name: /Delete "Draft 12"/ })

  await row.getByTitle('Delete').click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused() // the safe choice has focus
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(row.getByTitle('Delete')).toBeFocused() // focus goes back to where the user was
  await expect(row).toBeVisible()

  await row.getByTitle('Delete').click()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(row).toBeVisible()

  await row.getByTitle('Delete').click()
  await dialog.getByRole('button', { name: 'Delete' }).click()
  await expect(row).toHaveCount(0)
  await page.getByLabel('Search campaigns').fill('')
})

test('duplicating a campaign uses an in-page prompt', async () => {
  await page.getByLabel('Search campaigns').fill('Draft 01')
  const row = page.locator('li').filter({ hasText: 'Draft 01' })
  await row.getByTitle('Duplicate').click()
  const dialog = page.getByRole('dialog', { name: 'Duplicate campaign' })
  await expect(dialog.getByLabel('Title for the copy')).toHaveValue('Draft 01 (copy)')
  await dialog.getByLabel('Title for the copy').fill('Draft 01 clone')
  await dialog.getByRole('button', { name: 'Duplicate' }).click()
  await page.getByLabel('Search campaigns').fill('clone')
  await expect(page.getByRole('heading', { name: 'Draft 01 clone' })).toBeVisible()
  await page.getByLabel('Search campaigns').fill('')
})

test('a paused campaign can be deleted', async () => {
  await page.getByLabel('Search campaigns').fill(CAMPAIGN)
  const row = page.locator('li').filter({ hasText: CAMPAIGN })
  await expect(row).toBeVisible()
  await confirmDialog(() => row.getByTitle('Delete').click())
  await expect(page.getByText(/Paused ads may still exist/)).toBeVisible()
  await expect(row).toHaveCount(0)
})

test('status page: overview counts and the activity log', async () => {
  await nav('Status').click()
  await expect(page.getByRole('heading', { name: 'Status & Monitoring' })).toBeVisible()
  await expect(page.getByText('Total Campaigns')).toBeVisible()
  await expect(page.getByText('Recent Activity')).toBeVisible()

  await page.getByRole('button', { name: 'Logs' }).click()
  await expect(page.getByText('Campaign publish started').first()).toBeVisible()
  await expect(page.getByText('Platform connected').first()).toBeVisible()

  await page.getByRole('button', { name: 'Jobs' }).click() // empty: the deleted campaign took its jobs with it
  await expect(page.getByRole('heading', { name: 'Status & Monitoring' })).toBeVisible()
})

test('mobile layout: slide-over menu, no sideways scrolling', async () => {
  await page.setViewportSize({ width: 390, height: 800 })
  const overflowing: string[] = []
  for (const path of ['/dashboard', '/campaigns', '/campaigns/new', '/integrations', '/media', '/status']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0) // sidebar is hidden until opened
    await page.waitForLoadState('networkidle')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 1) overflowing.push(`${path} (+${overflow}px)`)
  }
  expect(overflowing, `pages that scroll sideways on a phone: ${overflowing.join(', ')}`).toEqual([])

  await page.goto('/campaigns')
  await shot('campaigns-mobile')
  await page.getByRole('button', { name: 'Open menu' }).click()
  const menu = page.getByRole('dialog', { name: 'Menu' })
  await expect(menu.getByRole('link', { name: 'Media' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await page.getByRole('button', { name: 'Open menu' }).click()
  await menu.getByRole('link', { name: 'Media' }).click()
  await expect(page).toHaveURL(/\/media$/)
  await expect(menu).toHaveCount(0) // closes by itself after navigating
  await page.setViewportSize({ width: 1280, height: 900 })
})

test('accessibility: no serious or critical WCAG A/AA violations on any page', async () => {
  const problems: string[] = []
  for (const [path, label] of [
    ['/dashboard', 'dashboard'],
    ['/campaigns', 'campaigns'],
    ['/campaigns/new', 'new campaign'],
    ['/integrations', 'integrations'],
    ['/media', 'media'],
    ['/status', 'status'],
  ]) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    problems.push(...(await accessibilityProblems(label)))
  }
  expect(problems, problems.join('\n')).toEqual([])
})

test('signing out revokes access', async () => {
  await page.getByRole('button', { name: 'Sign out' }).first().click()
  await expect(page).toHaveURL(/\/login/)
  await page.goto('/campaigns')
  await expect(page).toHaveURL(/\/login/)
})

test('no uncaught errors or React/console errors during the whole journey', async () => {
  expect(pageErrors, pageErrors.join('\n')).toEqual([])
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([])
})
