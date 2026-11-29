import { describe, expect, it } from 'vitest';
import { UpdateMeInput, UserName } from './me';

describe('UserName', () => {
  it('trims and accepts ordinary names, including non-Latin scripts', () => {
    expect(UserName.parse('  Asha  ')).toBe('Asha');
    expect(UserName.parse('आशा')).toBe('आशा');
  });

  it.each(['', '   ', 'x'.repeat(101), 'a\u0000b', 'a\nb', 'a\u0085b'])('rejects %j', (name) => {
    expect(UserName.safeParse(name).success).toBe(false);
  });
});

describe('UpdateMeInput', () => {
  it('rejects unknown fields such as role', () => {
    expect(UpdateMeInput.safeParse({ role: 'admin' }).success).toBe(false);
  });
});
