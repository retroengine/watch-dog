import { describe, expect, it } from 'vitest';
import { RedirectBudget } from './redirect-budget';

describe('RedirectBudget', () => {
  it("keeps one account to half a host's redirect budget, so other accounts still get through", () => {
    let now = 0;
    const budget = new RedirectBudget(30, { now: () => now });
    let greedy = 0;
    for (; now < 60_000; now += 500) if (budget.tryTake('greedy', 'sso.test').ok) greedy++;
    expect(greedy).toBeLessThanOrEqual(5 + 15); // its burst plus 15 a minute, not the host's 30
    expect(budget.tryTake('someone-else', 'sso.test').ok).toBe(true);
  });

  it('charges the host for every account together', () => {
    let now = 0;
    const budget = new RedirectBudget(30, { now: () => now });
    let taken = 0;
    for (let i = 0; i < 100; i++) if (budget.tryTake(`account-${i}`, 'sso.test').ok) taken++;
    expect(taken).toBe(5); // the host's burst, however many accounts ask
    now = 60_000;
    expect(budget.tryTake('account-0', 'other.test').ok).toBe(true); // hosts are separate
  });
});
