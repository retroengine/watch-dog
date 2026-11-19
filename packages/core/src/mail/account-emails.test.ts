import { describe, expect, it } from 'vitest';
import { resetPasswordEmail, verifyEmail } from './account-emails';

describe('account emails', () => {
  it('put the link in both the text and the HTML version', () => {
    const url = 'http://localhost:5173/api/auth/verify-email?token=abc';
    const email = verifyEmail(url);
    expect(email.text).toContain(url);
    expect(email.html).toContain('href="http://localhost:5173/api/auth/verify-email?token=abc"');
  });

  it('escape the link in HTML so a crafted URL cannot inject markup', () => {
    const email = resetPasswordEmail('http://x/"><script>alert(1)</script>');
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&#34;&#62;&#60;script&#62;');
  });
});
