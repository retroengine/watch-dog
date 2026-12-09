import type { Db } from '@watchdog/db';
import type { ContactMessage } from '@watchdog/shared';
import type { EmailContent } from '../mail/mailer';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Stores a services enquiry (section M10 step 2). The row is the record; the email is only a nudge. */
export async function saveContactMessage(db: Db, message: ContactMessage, ip: string | null): Promise<void> {
  await db
    .insertInto('contact_messages')
    .values({ name: message.name, email: message.email, message: message.message, ip })
    .execute();
}

/** The operator's copy. Everything in it was typed by a stranger, so the HTML part escapes all of it. */
export function contactEmail(message: ContactMessage): { subject: string; content: EmailContent } {
  const text = `New message from the contact form.\n\nName: ${message.name}\nEmail: ${message.email}\n\n${message.message}\n`;
  const html =
    `<p>New message from the contact form.</p>` +
    `<p>Name: ${escapeHtml(message.name)}<br>Email: ${escapeHtml(message.email)}</p>` +
    `<p style="white-space:pre-wrap">${escapeHtml(message.message)}</p>`;
  return { subject: `Contact form: ${message.name}`, content: { text, html } };
}
