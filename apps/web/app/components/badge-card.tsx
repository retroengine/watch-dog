import type { MonitorDto } from '@watchdog/shared';
import { useState } from 'react';
import { useSetBadge } from '~/lib/queries';
import { CopyIcon } from './icons';
import { Button, Card, Notice } from './ui';

const KINDS = [
  { kind: 'status', label: 'Status' },
  { kind: 'uptime30d', label: 'Uptime, 30 days' },
] as const;

/**
 * README badges (section M10 step 6). Off by default; turning one on creates a random public id, and
 * turning it off kills every link that was pasted. The badge shows the monitor's name and its status or
 * uptime, nothing else.
 */
export function BadgeCard({ monitor: m }: { monitor: MonitorDto }) {
  const set = useSetBadge(m.id);
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-medium">README badge</h2>
          <p className="text-sm text-muted">
            {m.publicId
              ? 'Anyone with these links sees this monitor’s name and status. Turning the badge off breaks them.'
              : 'Show this monitor’s status or uptime in a README. The badge shows its name, never its address.'}
          </p>
        </div>
        <Button busy={set.isPending} onClick={() => set.mutate(!m.publicId)}>
          {m.publicId ? 'Turn off' : 'Turn on'}
        </Button>
      </div>
      {set.isError && <Notice tone="error">{set.error.message}</Notice>}
      {m.publicId && (
        <ul className="space-y-3">
          {KINDS.map(({ kind, label }) => (
            <BadgeLink key={kind} label={label} name={m.name} src={`/badge/${m.publicId}.svg?kind=${kind}`} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function BadgeLink({ label, name, src }: { label: string; name: string; src: string }) {
  const [copied, setCopied] = useState(false);
  // The page's own origin: this screen only runs in the browser, and it is right even without VITE_SITE_URL.
  const markdown = `![${name.replace(/[[\]]/g, '')} ${label.toLowerCase()}](${window.location.origin}${src})`;
  return (
    <li className="space-y-1.5">
      <p className="text-sm text-muted">{label}</p>
      <img src={src} alt={`${label} badge`} height={20} />
      <div className="flex gap-2">
        <code className="num min-w-0 flex-1 truncate rounded-lg bg-surface-2 px-2 py-1.5 text-xs" title={markdown}>
          {markdown}
        </code>
        <Button
          variant="ghost"
          onClick={() => {
            void navigator.clipboard.writeText(markdown).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          <CopyIcon /> {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </li>
  );
}
