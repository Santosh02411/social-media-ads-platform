import { defineConfig } from '@playwright/test'

// Browser tests against the REAL stack: Next.js (production build) + the Worker + the mock platforms.
//   npm run test:e2e        (see ../scripts/ui-e2e.sh: resets the database, then runs this)
// In CI Playwright downloads its own Chromium. Where that is not possible, point CHROMIUM_PATH at any Chromium.
const chromiumPath = process.env.CHROMIUM_PATH

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: chromiumPath
      ? {
          executablePath: chromiumPath,
          // Only what a sandboxed container needs. Deliberately NOT --disable-web-security: CORS and cookies are under test.
          args: [
            '--no-sandbox',
            '--single-process',
            '--no-zygote',
            '--disable-gpu',
            '--in-process-gpu',
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
          ],
        }
      : {},
  },
  webServer: [
    {
      command: 'node scripts/mock-platforms.mjs',
      cwd: '../backend',
      url: 'http://localhost:9100/__state',
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'npx wrangler dev --port 8787',
      cwd: '../backend',
      url: 'http://localhost:8787/health',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run start',
      url: 'http://localhost:3000/login',
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
})
