/**
 * Transactional email through a Resend-compatible HTTP API (POST /emails, Bearer key).
 * Password reset and email verification are only offered when EMAIL_API_KEY and EMAIL_FROM are set;
 * without them the UI hides those flows instead of showing links that cannot work.
 */
import { getEndpoints } from '../adapters/endpoints';
import { httpRequest } from '../adapters/http';
import type { Env } from '../types';
import { frontendUrl } from './oauth';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export const emailEnabled = (env: Env) => Boolean(env.EMAIL_API_KEY && env.EMAIL_FROM);

/** Publishing needs a verified address (only when email is set up; otherwise nobody could verify). */
export const verifiedEmailRequired = (env: Env) =>
  emailEnabled(env) && env.REQUIRE_VERIFIED_EMAIL !== 'false';

export async function sendEmail(env: Env, message: EmailMessage): Promise<void> {
  if (!emailEnabled(env)) throw new Error('Email is not configured');
  await httpRequest(`${getEndpoints(env).email}/emails`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}` },
    json: {
      from: env.EMAIL_FROM,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
    },
    platform: 'email',
  });
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string,
  );

export function appLink(env: Env, path: string, params: Record<string, string>): string {
  return `${frontendUrl(env)}${path}?${new URLSearchParams(params)}`;
}

function layout(heading: string, intro: string, buttonLabel: string, link: string, footer: string) {
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#111827;max-width:480px;margin:0 auto;padding:24px">
<h1 style="font-size:20px">${escapeHtml(heading)}</h1>
<p>${escapeHtml(intro)}</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${escapeHtml(buttonLabel)}</a></p>
<p style="font-size:13px;color:#6b7280">Or paste this link into your browser:<br>${escapeHtml(link)}</p>
<p style="font-size:13px;color:#6b7280">${escapeHtml(footer)}</p></body></html>`;
  const text = `${heading}\n\n${intro}\n\n${buttonLabel}: ${link}\n\n${footer}\n`;
  return { html, text };
}

export function passwordResetEmail(to: string, link: string): EmailMessage {
  return {
    to,
    subject: 'Reset your Ads SaaS password',
    ...layout(
      'Reset your password',
      'Someone asked to reset the password for this account. The link works once and expires in 1 hour.',
      'Choose a new password',
      link,
      'If you did not ask for this, you can ignore this email. Your password stays the same.',
    ),
  };
}

export function verificationEmail(to: string, link: string): EmailMessage {
  return {
    to,
    subject: 'Confirm your email for Ads SaaS',
    ...layout(
      'Confirm your email address',
      'Confirming your address lets you publish ads and recover your account if you forget your password.',
      'Confirm email',
      link,
      'The link works for 7 days. If you did not create an account, you can ignore this email.',
    ),
  };
}
