import { useId, useState, type ReactNode } from 'react';
import type { ApiError, Capability, Check, CheckRun, Loaded } from './api.ts';

export function Wordmark() {
  return (
    <svg className="wordmark" viewBox="0 0 91 20" role="img" aria-label="FORGE">
      <path d="M4 0h11v5H5v3h8v5H5v7H0V4z" />
      <path fillRule="evenodd" d="M22 0h8l4 4v12l-4 4h-8l-4-4V4zm2 5-1 1v8l1 1h4l1-1V6l-1-1z" />
      <path className="hearth" d="m24 5-1 1v8l1 1h4l1-1V6l-1-1z" />
      <path fillRule="evenodd" d="M37 0h12l4 4v5l-2.500 2.500L53 14v6h-5v-5l-2-2h-4v7h-5zm5 5v3h5l1-1V6l-1-1z" />
      <path d="M60 0h8l4 4v2h-5V5h-5l-1 1v8l1 1h5v-2h-3V9h8v7l-4 4h-8l-4-4V4z" />
      <path d="M75 0h16v5H80v3h9v4h-9v3h11v5H75z" />
    </svg>
  );
}

export const when = (iso: string) => <time dateTime={iso}>{new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>;
export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function Problem({ error, retry }: { error: Pick<ApiError, 'message' | 'hint'>; retry?: () => void }) {
  return (
    <div className="problem" role="alert">
      <p>{error.message}</p>
      {error.hint && <p className="quiet">{error.hint}</p>}
      {retry && <button onClick={retry}>Try again</button>}
    </div>
  );
}

/** Shows a request while it loads, when it failed, and when it is there. */
export function Await<T>({ from, children }: { from: Loaded<T>; children: (data: T) => ReactNode }) {
  return (
    <>
      {from.error && <Problem error={from.error} retry={() => void from.reload()} />}
      {from.data !== undefined ? children(from.data) : !from.error && <p className="quiet" role="status">Loading</p>}
    </>
  );
}

export function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(children);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="command">
      <code tabIndex={0}>{children}</code>
      <button onClick={() => void copy()} aria-label={`Copy "${children}"`}>{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

/** Capabilities in courses: each one lies above everything it requires. */
export function courses(catalog: Capability[], ids: readonly string[]): Capability[][] {
  const all = new Map(catalog.map((item) => [item.id, item]));
  const depths = new Map<string, number>();
  const depth = (id: string): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    const below = id === 'foundation' ? [] : ['foundation', ...(all.get(id)?.requires ?? [])];
    const value = below.length ? 1 + Math.max(...below.map(depth)) : 0;
    depths.set(id, value);
    return value;
  };
  const rows: Capability[][] = [];
  for (const id of new Set(['foundation', ...ids])) {
    const item = all.get(id);
    if (item) (rows[depth(id)] ??= []).push(item);
  }
  return rows.filter(Boolean).reverse();
}

/** Everything a capability rests on, itself not included. */
export function foundationsOf(catalog: Capability[], id: string): Set<string> {
  const found = new Set<string>(id === 'foundation' ? [] : ['foundation']);
  const visit = (name: string) => {
    for (const next of catalog.find((item) => item.id === name)?.requires ?? []) if (!found.has(next)) visit((found.add(next), next));
  };
  visit(id);
  return found;
}

/** The section drawing of an application. With `onSelect`, its blocks are buttons. */
export function Section({ catalog, ids, selected, onSelect, label }: { catalog: Capability[]; ids: readonly string[]; selected?: string; onSelect?: (id: string) => void; label: string }) {
  const under = selected ? foundationsOf(catalog, selected) : new Set<string>();
  return (
    <ol className={`section${onSelect ? ' large' : ''}`} aria-label={label}>
      {courses(catalog, ids).map((row) => (
        <li key={row[0]!.id}>
          <ul>
            {row.map((item) => {
              const tone = item.id === selected ? 'chosen' : under.has(item.id) ? 'under' : '';
              return (
                <li key={item.id} className={`block ${tone}`}>
                  {onSelect ? <button aria-pressed={item.id === selected} onClick={() => onSelect(item.id)}>{item.title}</button> : <span>{item.title}</span>}
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ol>
  );
}

const WORDS = { pass: 'Passed', warn: 'Advice', fail: 'Failed', skip: 'Not checked' } as const;

export function Checks({ checks }: { checks: Check[] }) {
  return (
    <ul className="checks">
      {checks.map((item) => (
        <li key={item.id}>
          <Status tone={item.status === 'pass' ? 'good' : item.status === 'fail' ? 'bad' : item.status === 'warn' ? 'wait' : ''}>{WORDS[item.status]}</Status>
          <div>
            <strong>{item.title}</strong>
            <p>{item.message}</p>
            {item.hint && item.status !== 'pass' && <p className="quiet">{item.hint}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function verdict(run: CheckRun): string {
  const count = (status: Check['status']) => run.checks.filter((item) => item.status === status).length;
  if (run.state === 'running') return run.checks.length ? `Running, ${plural(run.checks.length, 'check')} done` : 'Running';
  if (run.problem) return `The checks broke off: ${run.problem}`;
  const failed = count('fail');
  return failed ? `${failed} of ${run.checks.length} checks failed` : count('warn') ? `No check failed, ${count('warn')} with advice` : `${plural(count('pass'), 'check')} passed`;
}

export function Status({ tone = '', children }: { tone?: '' | 'good' | 'bad' | 'wait'; children: ReactNode }) {
  return <span className={`status ${tone}`}>{children}</span>;
}

export function Field({ label, help, ...input }: { label: string; help?: ReactNode } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} {...(help ? { 'aria-describedby': `${id}-help` } : {})} {...input} />
      {help && <p id={`${id}-help`} className="quiet">{help}</p>}
    </div>
  );
}
