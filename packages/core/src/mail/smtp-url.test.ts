import { describe, expect, it } from 'vitest';
import { smtpUrlProblem } from './smtp-url';

describe('smtpUrlProblem', () => {
  it.each(['smtps://user:pass@smtp.example.in:465', 'smtp://user:pass@smtp.example.in:587?requireTLS=true'])(
    'accepts %s, which never sends in the clear',
    (url) => {
      expect(smtpUrlProblem(url)).toBeNull();
    },
  );

  it.each([
    ['smtp://smtp.example.in:587', /smtps/],
    ['smtp://smtp.example.in:587?requireTLS=false', /smtps/],
    ['smtps://smtp.example.in:465?secure=false', /smtps/],
    ['smtp://smtp.example.in:587?requireTLS=true&ignoreTLS=true', /ignoreTLS/],
    ['smtps://smtp.example.in:465?tls.rejectUnauthorized=false', /certificate/],
    ['direct://smtp.example.in', /smtps/],
  ])('refuses %s, which can be read or stripped on the way', (url, problem) => {
    expect(smtpUrlProblem(url)).toMatch(problem);
  });

  it('reports a value that is not a URL instead of throwing, since the TypeError would carry the password', () => {
    expect(smtpUrlProblem('smtps://user:pass@[bad:465')).toBe('Must be a valid URL');
  });
});
