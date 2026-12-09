import { forwardRef, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router';
import { isApiError } from '~/lib/api';

/* ---------- buttons ---------- */

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg hover:opacity-90',
  secondary: 'border border-border bg-surface text-text hover:bg-surface-2',
  danger: 'border border-down/40 bg-surface text-down hover:bg-down-soft',
  ghost: 'text-muted hover:bg-surface-2 hover:text-text',
};
const BASE =
  'inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50';

export function Button({
  variant = 'secondary',
  busy = false,
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      aria-busy={busy || undefined}
      className={`${BASE} ${VARIANTS[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

export function ButtonLink({
  to,
  variant = 'secondary',
  className = '',
  children,
}: {
  to: string;
  variant?: Variant;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link to={to} className={`${BASE} ${VARIANTS[variant]} ${className}`}>
      {children}
    </Link>
  );
}

/* ---------- form fields ---------- */

export const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text placeholder:text-muted/70 aria-[invalid=true]:border-down';

type FieldProps = { label: ReactNode; hint?: ReactNode; error?: string; children: (id: string, describedBy: string | undefined) => ReactNode };

/** Label, control, hint and error wired together for screen readers. */
export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children(id, describedBy)}
      {hint && (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-xs font-medium text-down" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput(
  { className = '', ...rest },
  ref,
) {
  return <input ref={ref} {...rest} className={`${inputClass} ${className}`} />;
});

/** A labelled input in one line, for the common case. */
export const LabeledInput = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode; error?: string }
>(function LabeledInput({ label, hint, error, ...rest }, ref) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, describedBy) => (
        <TextInput ref={ref} id={id} aria-describedby={describedBy} aria-invalid={error ? true : undefined} {...rest} />
      )}
    </Field>
  );
});

/* ---------- surfaces and states ---------- */

export function Card({ className = '', children }: { className?: string; children: ReactNode }) {
  return <section className={`rounded-xl border border-border bg-surface p-4 sm:p-5 ${className}`}>{children}</section>;
}

export function PageHeader({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {children}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

/** A placeholder block while data loads; announced once to screen readers by the region around it. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-surface-2 ${className}`} />;
}

export function Loading({ label = 'Loading', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} className="space-y-3">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-12" />
      ))}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border px-6 py-10 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</div>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

/** What went wrong, in words, with a retry. Never a stack trace. */
export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const message = isApiError(error)
    ? error.message
    : 'We could not load this. Check your connection and try again.';
  return (
    <div role="alert" className="rounded-xl border border-down/30 bg-down-soft px-4 py-3 text-sm text-down">
      <p>{message}</p>
      {retry && (
        <button type="button" onClick={retry} className="mt-2 font-medium underline underline-offset-2">
          Try again
        </button>
      )}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'ok' | 'error'; children: ReactNode }) {
  const tones = {
    info: 'border-accent/30 bg-accent-soft text-text',
    warn: 'border-warn/30 bg-warn-soft text-text',
    ok: 'border-up/30 bg-up-soft text-text',
    error: 'border-down/30 bg-down-soft text-down',
  };
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-lg border px-4 py-3 text-sm ${tones[tone]}`}>
      {children}
    </div>
  );
}

/** "12 of 20 monitors" with a bar. The bar is decoration; the words carry the meaning. */
export function QuotaMeter({ used, allowed, noun }: { used: number; allowed: number; noun: string }) {
  const pct = allowed === 0 ? 100 : Math.min(100, (used / allowed) * 100);
  const full = used >= allowed;
  return (
    <div className="min-w-40 space-y-1.5">
      <p className="text-sm">
        <span className="num font-medium">{used}</span> of <span className="num">{allowed}</span> {noun}
        {full && <span className="ml-1 font-medium text-warn">· limit reached</span>}
      </p>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
        <div className={`h-full rounded-full ${full ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
