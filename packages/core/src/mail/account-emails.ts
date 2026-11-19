import type { EmailContent } from './mailer';

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function linkEmail(intro: string, action: string, url: string, outro: string): EmailContent {
  const safeUrl = escapeHtml(url);
  return {
    text: `${intro}\n\n${action}: ${url}\n\n${outro}\n\nWatchdog`,
    html: `<p>${escapeHtml(intro)}</p><p><a href="${safeUrl}">${escapeHtml(action)}</a></p><p>${escapeHtml(outro)}</p><p>Watchdog</p>`,
  };
}

export function verifyEmail(url: string): EmailContent {
  return linkEmail(
    'Welcome to Watchdog. Please confirm this is your email address.',
    'Verify your email',
    url,
    "If you didn't sign up, you can ignore this email.",
  );
}

export function resetPasswordEmail(url: string): EmailContent {
  return linkEmail(
    'Someone asked to reset the password for your Watchdog account.',
    'Choose a new password',
    url,
    "If it wasn't you, ignore this email; your password stays the same.",
  );
}
