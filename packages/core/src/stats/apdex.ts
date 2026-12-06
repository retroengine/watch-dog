/**
 * Apdex (section 8.6): satisfied = successful within T, tolerating = successful within 4T, everything else
 * (slower, or failed) is frustrated. (satisfied + tolerating ÷ 2) ÷ total, or null with no checks.
 */
export function apdex(counts: { satisfied: number; tolerating: number; total: number }): number | null {
  if (counts.total <= 0) return null;
  return (counts.satisfied + counts.tolerating / 2) / counts.total;
}

export const APDEX_RATINGS = [
  { min: 0.94, label: 'excellent' },
  { min: 0.85, label: 'good' },
  { min: 0.7, label: 'fair' },
  { min: 0.5, label: 'poor' },
  { min: 0, label: 'unacceptable' },
] as const;

export function apdexRating(score: number): (typeof APDEX_RATINGS)[number]['label'] {
  return (APDEX_RATINGS.find((r) => score >= r.min) ?? APDEX_RATINGS[APDEX_RATINGS.length - 1]!).label;
}
