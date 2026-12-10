const THRESHOLDS = [30, 14, 7, 3, 1] as const;
const DAY_MS = 86_400_000;

/** The thresholds a monitor warns at: those at or below its `ssl_warn_days` (0 turns warnings off). */
export function thresholdsFor(warnDays: number): number[] {
  return THRESHOLDS.filter((t) => t <= warnDays);
}

/** Whole days until `validTo`, rounded down (negative once expired). */
export function daysUntil(validTo: Date, now: Date): number {
  return Math.floor((validTo.getTime() - now.getTime()) / DAY_MS);
}

export type CertificateInput = {
  /** The certificate's expiry from this check, or null when the check saw no certificate. */
  validTo: Date | null;
  now: Date;
  warnDays: number;
  /** The smallest threshold already alerted for this certificate (`monitors.ssl_alerted_days`). */
  alertedDays: number | null;
};

export type CertificateStep = {
  alertedDays: number | null;
  alert: { daysLeft: number; threshold: number } | null;
};

/**
 * Certificate-expiry warnings (section M6 step 5). Pure. Alerts once per threshold crossed and stores the
 * smallest threshold reached, so each later check is quiet until the next threshold. If several are
 * crossed at once (the monitor was paused for a week), one alert covers them all. A renewal (days left
 * above every threshold again) clears the memory.
 */
export function certificateStep(input: CertificateInput): CertificateStep {
  return expiryStep({ ...input, thresholds: thresholdsFor(input.warnDays) });
}

/** Domain-expiry warnings use the certificate logic with fixed thresholds (section M13 E step 5). */
export const DOMAIN_THRESHOLDS = [30, 14, 7] as const;

/** certificateStep for any expiry date and any thresholds, largest first. Pure. */
export function expiryStep(input: {
  validTo: Date | null;
  now: Date;
  thresholds: readonly number[];
  alertedDays: number | null;
}): CertificateStep {
  const { validTo, now, thresholds, alertedDays } = input;
  const largest = thresholds[0];
  if (validTo === null || largest === undefined) return { alertedDays, alert: null };

  const daysLeft = daysUntil(validTo, now);
  if (daysLeft > largest) return { alertedDays: null, alert: null };

  // The smallest threshold that days-left has reached: 2 days left with [14, 7, 3, 1] reaches 3.
  const reached = thresholds.filter((t) => daysLeft <= t).at(-1);
  if (reached === undefined) return { alertedDays, alert: null };
  if (alertedDays !== null && reached >= alertedDays) return { alertedDays, alert: null };
  return { alertedDays: reached, alert: { daysLeft, threshold: reached } };
}
