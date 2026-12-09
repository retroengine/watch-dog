import { formatMs } from '~/lib/format';

export type Phases = {
  dnsMs: number | null;
  connectMs: number | null;
  tlsMs: number | null;
  serverMs: number | null;
  downloadMs: number | null;
};

const PHASES: { key: keyof Phases; label: string; color: string; explain: string }[] = [
  { key: 'dnsMs', label: 'DNS', color: 'var(--chart-5)', explain: 'looking up the address' },
  { key: 'connectMs', label: 'Connect', color: 'var(--chart-3)', explain: 'opening the TCP connection' },
  { key: 'tlsMs', label: 'TLS', color: 'var(--chart-4)', explain: 'the HTTPS handshake' },
  { key: 'serverMs', label: 'Server', color: 'var(--chart-1)', explain: 'waiting for the first byte' },
  { key: 'downloadMs', label: 'Download', color: 'var(--chart-2)', explain: 'receiving the body' },
];

/**
 * Where the time goes, one stacked horizontal bar (section 8.2): slow DNS, a slow handshake and a slow
 * server need different fixes. The legend lists every value, so the bar is never the only source.
 */
export function PhaseBreakdown({ phases, caption }: { phases: Phases; caption?: string }) {
  const present = PHASES.filter((p) => (phases[p.key] ?? 0) > 0);
  const total = present.reduce((sum, p) => sum + (phases[p.key] ?? 0), 0);
  return (
    <figure className="space-y-3">
      {caption && <figcaption className="text-xs text-muted">{caption}</figcaption>}
      <div className="flex h-3 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
        {present.map((p) => (
          <div
            key={p.key}
            style={{ width: `${((phases[p.key] ?? 0) / Math.max(total, 1)) * 100}%`, background: p.color }}
          />
        ))}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-5">
        {PHASES.map((p) => (
          <div key={p.key} title={p.explain}>
            <dt className="flex items-center gap-1.5 text-xs text-muted">
              <span className="h-2 w-2 rounded-full" style={{ background: p.color }} aria-hidden="true" />
              {p.label}
            </dt>
            <dd className="num">{phases[p.key] === null ? '—' : formatMs(phases[p.key])}</dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}
