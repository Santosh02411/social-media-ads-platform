import { afterEach, describe, expect, it } from 'vitest';
import {
  appLink,
  emailEnabled,
  passwordResetEmail,
  sendEmail,
  verificationEmail,
  verifiedEmailRequired,
} from '../../src/services/email';
import { json, mockFetch, testEnv } from './helpers';

let restore = () => {};
afterEach(() => restore());
const install = (respond: Parameters<typeof mockFetch>[0]) => {
  const mock = mockFetch(respond);
  restore = mock.restore;
  return mock.requests;
};

const configured = { EMAIL_API_KEY: 're_test', EMAIL_FROM: 'Ads SaaS <noreply@example.com>' };

describe('when e-mail features are on', () => {
  it('needs both a key and a sender', () => {
    expect(emailEnabled(testEnv())).toBe(false);
    expect(emailEnabled(testEnv({ EMAIL_API_KEY: 'k' }))).toBe(false);
    expect(emailEnabled(testEnv({ EMAIL_FROM: 'a@b.c' }))).toBe(false);
    expect(emailEnabled(testEnv(configured))).toBe(true);
  });

  it('requires a verified address to publish only when mail works, and unless switched off', () => {
    expect(verifiedEmailRequired(testEnv())).toBe(false); // nobody could verify: never lock people out
    expect(verifiedEmailRequired(testEnv(configured))).toBe(true);
    expect(verifiedEmailRequired(testEnv({ ...configured, REQUIRE_VERIFIED_EMAIL: 'false' }))).toBe(false);
  });
});

describe('sending', () => {
  it('posts a Resend-style request with the key in a header', async () => {
    const requests = install(() => json({ id: 'email_1' }));
    await sendEmail(testEnv(configured), {
      to: 'a@example.com',
      subject: 'Hi',
      text: 'text',
      html: '<p>html</p>',
    });
    const [req] = requests;
    expect(req.url.toString()).toBe('https://api.resend.com/emails');
    expect(req.method).toBe('POST');
    expect(req.headers.get('authorization')).toBe('Bearer re_test');
    expect(req.body).toEqual({
      from: configured.EMAIL_FROM,
      to: ['a@example.com'],
      subject: 'Hi',
      text: 'text',
      html: '<p>html</p>',
    });
    expect(req.url.search).toBe(''); // the key never travels in the URL
  });

  it('can be pointed at the sandbox in development, but never in production', async () => {
    let requests = install(() => json({}));
    await sendEmail(testEnv({ ...configured, EMAIL_API_BASE: 'http://localhost:9100/email' }), {
      to: 'a@b.co',
      subject: 's',
      text: 't',
      html: 'h',
    });
    expect(requests[0].url.toString()).toBe('http://localhost:9100/email/emails');
    restore();

    requests = install(() => json({}));
    await sendEmail(
      testEnv({
        ...configured,
        ENVIRONMENT: 'production',
        ALLOWED_ORIGINS: 'https://app.example.com',
        EMAIL_API_BASE: 'https://evil.example',
      }),
      { to: 'a@b.co', subject: 's', text: 't', html: 'h' },
    );
    expect(requests[0].url.hostname).toBe('api.resend.com');
  });

  it('refuses to send when not configured, and surfaces provider failures', async () => {
    await expect(sendEmail(testEnv(), { to: 'a@b.co', subject: 's', text: 't', html: 'h' })).rejects.toThrow(
      /not configured/,
    );
    install(() => json({ message: 'API key is invalid' }, 401));
    await expect(
      sendEmail(testEnv(configured), { to: 'a@b.co', subject: 's', text: 't', html: 'h' }),
    ).rejects.toMatchObject({ code: 'AUTH_FAILED' });
  });
});

describe('the messages', () => {
  const env = testEnv({ FRONTEND_URL: 'http://localhost:3000' });

  it('build links on the frontend and encode the token', () => {
    expect(appLink(env, '/reset-password', { token: 'abc' })).toBe(
      'http://localhost:3000/reset-password?token=abc',
    );
    expect(appLink(env, '/x', { a: 'b c&d' })).toBe('http://localhost:3000/x?a=b+c%26d');
  });

  it('the reset email says it expires, works once, and can be ignored', () => {
    const mail = passwordResetEmail('a@example.com', 'http://localhost:3000/reset-password?token=t');
    expect(mail.to).toBe('a@example.com');
    expect(mail.subject).toMatch(/reset/i);
    expect(mail.text).toContain('http://localhost:3000/reset-password?token=t');
    expect(mail.text).toMatch(/1 hour/);
    expect(mail.text).toMatch(/ignore/i);
  });

  it('the verification email links to the verify page', () => {
    const mail = verificationEmail('a@example.com', 'http://localhost:3000/verify-email?token=t');
    expect(mail.subject).toMatch(/confirm/i);
    expect(mail.html).toContain('href="http://localhost:3000/verify-email?token=t"');
  });

  it('HTML-escapes anything interpolated, so a crafted link cannot inject markup', () => {
    const mail = verificationEmail('a@example.com', 'http://x.test/?a=1&b="><script>alert(1)</script>');
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&amp;b=&quot;&gt;&lt;script&gt;');
  });
});
