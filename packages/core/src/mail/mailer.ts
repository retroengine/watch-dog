import nodemailer from 'nodemailer';

export type EmailContent = { text: string; html: string };
/** `stream` is set for alert emails, which go out from their own sender (section 16.10). */
export type SentEmail = { to: string; subject: string; stream?: 'alerts' } & EmailContent;

export type Mailer = {
  sendAccountEmail(to: string, subject: string, content: EmailContent): Promise<void>;
  /** Alerts use a separate From address (and, in production, a separate sending subdomain). */
  sendAlertEmail(to: string, subject: string, content: EmailContent): Promise<void>;
};

/** Thrown for SMTP refusals, with the server's reply code: 5xx is final, 4xx is worth retrying. */
export class MailError extends Error {
  override name = 'MailError';
  readonly responseCode: number | null;
  constructor(message: string, responseCode: number | null) {
    super(message);
    this.responseCode = responseCode;
  }
}

/** Nodemailer over SMTP: Mailpit locally, a transactional provider in production (section 12.1). */
export function createSmtpMailer(options: { smtpUrl: string; fromAccount: string; fromAlerts?: string }): Mailer {
  const transport = nodemailer.createTransport(options.smtpUrl);
  const send = async (from: string, to: string, subject: string, content: EmailContent) => {
    try {
      await transport.sendMail({ from, to, subject, text: content.text, html: content.html });
    } catch (err) {
      const code = (err as { responseCode?: unknown }).responseCode;
      // Never echo the server's reply: it can quote the recipient address.
      throw new MailError(
        typeof code === 'number'
          ? `The mail server refused the message (${code})`
          : 'The mail server could not be reached',
        typeof code === 'number' ? code : null,
      );
    }
  };
  return {
    sendAccountEmail: (to, subject, content) => send(options.fromAccount, to, subject, content),
    sendAlertEmail: (to, subject, content) => send(options.fromAlerts ?? options.fromAccount, to, subject, content),
  };
}

/** Records emails instead of sending them. Tests read `sent` to follow links; `failWith` simulates refusals. */
export function createMemoryMailer(): Mailer & { sent: SentEmail[]; failWith: MailError | null } {
  const sent: SentEmail[] = [];
  const mailer = {
    sent,
    failWith: null as MailError | null,
    async sendAccountEmail(to: string, subject: string, content: EmailContent) {
      sent.push({ to, subject, ...content });
    },
    async sendAlertEmail(to: string, subject: string, content: EmailContent) {
      if (mailer.failWith) throw mailer.failWith;
      sent.push({ to, subject, stream: 'alerts', ...content });
    },
  };
  return mailer;
}
