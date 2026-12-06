import { MailError, toEmail } from '@watchdog/core';
import type { Sender } from './types';

export type EmailConfig = { address: string };

/** SMTP replies in the 5xx range are final; 4xx and connection problems are retried. */
export const sendEmail: Sender<EmailConfig> = async (out, config, deps) => {
  const email = toEmail(out.message);
  try {
    await deps.mailer.sendAlertEmail(config.address, email.subject, { text: email.text, html: email.html });
    return { ok: true };
  } catch (err) {
    if (err instanceof MailError) {
      return { ok: false, permanent: err.responseCode !== null && err.responseCode >= 500, error: err.message };
    }
    return { ok: false, permanent: false, error: 'The email could not be sent' };
  }
};
