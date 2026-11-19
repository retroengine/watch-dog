import nodemailer from 'nodemailer';

export type EmailContent = { text: string; html: string };
export type SentEmail = { to: string; subject: string } & EmailContent;

export type Mailer = {
  sendAccountEmail(to: string, subject: string, content: EmailContent): Promise<void>;
};

/** Nodemailer over SMTP: Mailpit locally, a transactional provider in production (section 12.1). */
export function createSmtpMailer(options: { smtpUrl: string; fromAccount: string }): Mailer {
  const transport = nodemailer.createTransport(options.smtpUrl);
  return {
    async sendAccountEmail(to, subject, content) {
      await transport.sendMail({ from: options.fromAccount, to, subject, text: content.text, html: content.html });
    },
  };
}

/** Records emails instead of sending them. Tests read `sent` to follow verification and reset links. */
export function createMemoryMailer(): Mailer & { sent: SentEmail[] } {
  const sent: SentEmail[] = [];
  return {
    sent,
    async sendAccountEmail(to, subject, content) {
      sent.push({ to, subject, ...content });
    },
  };
}
