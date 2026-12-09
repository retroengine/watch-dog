/** A span of time in milliseconds since the epoch; `end` is exclusive (section M8 step 1). */
export type Interval = { start: number; end: number };

/** Sorted, with overlapping and touching intervals joined; empty ones dropped. */
export function merge(list: readonly Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out.at(-1);
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

/** `base` with every part covered by `remove` cut out. */
export function subtract(base: readonly Interval[], remove: readonly Interval[]): Interval[] {
  let result = merge(base);
  for (const r of merge(remove)) {
    result = result
      .flatMap((b) => [
        ...(r.start > b.start ? [{ start: b.start, end: Math.min(b.end, r.start) }] : []),
        ...(r.end < b.end ? [{ start: Math.max(b.start, r.end), end: b.end }] : []),
      ])
      .filter((i) => i.end > i.start);
  }
  return result;
}

/** How long `a` and `b` overlap. Each list is merged first, so overlaps inside one list count once. */
export function overlapMs(a: readonly Interval[], b: readonly Interval[]): number {
  let total = 0;
  const mb = merge(b);
  for (const x of merge(a)) {
    for (const y of mb) total += Math.max(0, Math.min(x.end, y.end) - Math.max(x.start, y.start));
  }
  return total;
}

export const totalMs = (list: readonly Interval[]) => merge(list).reduce((sum, i) => sum + (i.end - i.start), 0);
