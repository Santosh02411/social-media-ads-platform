import { describe, expect, it } from 'vitest';
import {
  accountSelectSchema,
  adCopySchema,
  campaignCreateSchema,
  campaignUpdateSchema,
  credentialSchemaFor,
  loginSchema,
  passwordSchema,
  platformCreateSchema,
  registerSchema,
} from '../../src/validation/schemas';

const validCampaign = { title: 'Launch', budget: 20, platforms: ['p1'] };

describe('passwords and accounts', () => {
  it.each([
    ['short1', false],
    ['alllettersnonumber', false],
    ['12345678901', false],
    ['Str0ngPassw0rd', true],
    ['a'.repeat(73) + '1', false], // bcrypt only uses 72 bytes
  ])('password %s -> %s', (password, ok) => {
    expect(passwordSchema.safeParse(password).success).toBe(ok);
  });

  it('normalises the email on register and login', () => {
    const parsed = registerSchema.parse({ email: '  Alice@Example.COM ', password: 'Str0ngPassw0rd' });
    expect(parsed.email).toBe('alice@example.com');
    expect(loginSchema.parse({ email: 'BOB@x.io', password: 'x' }).email).toBe('bob@x.io');
  });

  it('does not apply the strength policy to login (older accounts may predate it)', () => {
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'abc' }).success).toBe(true);
  });
});

describe('campaign validation', () => {
  it('fills safe defaults', () => {
    const c = campaignCreateSchema.parse(validCampaign);
    expect(c).toMatchObject({
      budgetType: 'daily',
      objective: 'TRAFFIC',
      publishPaused: true,
      callToAction: 'LEARN_MORE',
      mediaIds: [],
    });
    expect(c.targeting).toEqual({ countries: ['US'], ageMin: 18, ageMax: 65, keywords: [] });
  });

  it.each([
    ['negative budget', { budget: -1 }],
    ['zero budget', { budget: 0 }],
    ['absurd budget', { budget: 1e9 }],
    ['no platforms', { platforms: [] }],
    ['duplicate platforms', { platforms: ['p1', 'p1'] }],
    ['unsupported country', { targeting: { countries: ['ZZ'] } }],
    ['age min above max', { targeting: { countries: ['US'], ageMin: 50, ageMax: 30 } }],
    ['javascript: URL', { destinationUrl: 'javascript:alert(1)' }],
    ['ftp URL', { destinationUrl: 'ftp://example.com/x' }],
    ['end before start', { scheduleStart: '2026-12-10', scheduleEnd: '2026-12-01' }],
    ['lifetime budget without an end date', { budgetType: 'lifetime' }],
    ['unknown objective', { objective: 'CONVERSIONS' }],
  ])('rejects %s', (_label, patch) => {
    expect(campaignCreateSchema.safeParse({ ...validCampaign, ...patch }).success).toBe(false);
  });

  it('accepts a lifetime budget with an end date, and empty strings for optional fields', () => {
    const ok = campaignCreateSchema.safeParse({
      ...validCampaign,
      budgetType: 'lifetime',
      scheduleEnd: '2026-12-31',
      description: '',
      scheduleStart: '',
    });
    expect(ok.success).toBe(true);
    expect(ok.success && ok.data.description).toBeNull();
  });

  it('update needs at least one field and cannot set the status or other protected fields', () => {
    expect(campaignUpdateSchema.safeParse({}).success).toBe(false);
    expect(campaignUpdateSchema.safeParse({ title: 'New' }).success).toBe(true);
    const stripped = campaignUpdateSchema.parse({ title: 'New', status: 'active', user_id: 'x' });
    expect(stripped).toEqual({ title: 'New' }); // unknown keys are dropped, never mass-assigned
  });
});

describe('platform credentials', () => {
  it('accepts snake_case keys from the UI and normalises them', () => {
    const schema = credentialSchemaFor('facebook')!;
    expect(schema.parse({ access_token: 't', account_id: '1', page_id: '2' })).toEqual({
      accessToken: 't',
      accountId: '1',
      pageId: '2',
    });
  });

  it('maps platform-native names onto accountId', () => {
    expect(credentialSchemaFor('google')!.parse({ refreshToken: 'r', customerId: '123' })).toMatchObject({
      accountId: '123',
    });
    expect(credentialSchemaFor('tiktok')!.parse({ accessToken: 't', advertiserId: '9' })).toMatchObject({
      accountId: '9',
    });
  });

  it('requires an Instagram account for Instagram, and strips unknown fields', () => {
    const schema = credentialSchemaFor('instagram')!;
    expect(schema.safeParse({ accessToken: 't', accountId: '1', pageId: '2' }).success).toBe(false);
    const ok = schema.parse({
      accessToken: 't',
      accountId: '1',
      pageId: '2',
      business_account_id: '3',
      extra: 'x',
    });
    expect(ok).toEqual({ accessToken: 't', accountId: '1', pageId: '2', instagramUserId: '3' });
  });

  it('has no schema for unknown platform types', () => {
    expect(credentialSchemaFor('myspace')).toBeNull();
  });

  it('platform creation takes no credentials', () => {
    expect(
      platformCreateSchema.parse({ name: ' FB ', type: 'facebook', config: { accessToken: 'x' } }),
    ).toEqual({ name: 'FB', type: 'facebook' });
    expect(platformCreateSchema.safeParse({ name: 'x', type: 'myspace' }).success).toBe(false);
  });

  it('account selection needs an account id', () => {
    expect(accountSelectSchema.safeParse({}).success).toBe(false);
    expect(accountSelectSchema.safeParse({ accountId: '1', pageId: '2' }).success).toBe(true);
  });
});

describe('AI ad copy input', () => {
  it('applies defaults and enforces sizes', () => {
    expect(
      adCopySchema.parse({ productName: 'Beans', description: 'Freshly roasted coffee beans' }),
    ).toMatchObject({ tone: 'friendly', language: 'English', objective: 'TRAFFIC' });
    expect(adCopySchema.safeParse({ productName: '', description: 'long enough description' }).success).toBe(
      false,
    );
    expect(adCopySchema.safeParse({ productName: 'x', description: 'short' }).success).toBe(false);
    expect(adCopySchema.safeParse({ productName: 'x', description: 'y'.repeat(1001) }).success).toBe(false);
  });
});
