import { useId, useState, type ReactNode } from 'react';
import type { ApiError, Capability, Catalog, Check, CheckRun, CheckState, Loaded, Origin, Setting } from './api.ts';
import { Assembly } from './assembly.tsx';
import { Glyph } from './glyphs.tsx';
import { levels, needsOf, usersOf } from './plan.ts';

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
export const took = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`);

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
      {from.data !== undefined ? children(from.data) : !from.error && <p className="loading" role="status">Loading</p>}
    </>
  );
}

export function Command({ children }: { children: string }) {
  const [state, setState] = useState<'' | 'Copied' | 'Select it to copy'>('');
  const copy = async () => {
    setState(await navigator.clipboard.writeText(children).then(() => 'Copied' as const, () => 'Select it to copy' as const));
    setTimeout(() => setState(''), 2000);
  };
  return (
    <div className="command">
      <code tabIndex={0}>{children}</code>
      <button onClick={() => void copy()} aria-label={`Copy "${children}"`} className={state === 'Copied' ? 'done' : ''}>{state || 'Copy'}</button>
    </div>
  );
}

export function Field({ label, help, ...input }: { label: string; help?: ReactNode } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} {...(help ? { 'aria-describedby': `${id}-help` } : {})} spellCheck={false} autoComplete="off" {...input} />
      {help && <p id={`${id}-help`} className="quiet">{help}</p>}
    </div>
  );
}

/** A few choices of which one holds. */
export function Switch<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, ReactNode]>; onChange: (value: T) => void }) {
  return (
    <div className="switch" role="group" aria-label={label}>
      {options.map(([id, text]) => <button key={id} aria-pressed={id === value} onClick={() => onChange(id)}>{text}</button>)}
    </div>
  );
}

export function Facts({ children }: { children: Array<[string, ReactNode] | false | undefined | null> }) {
  return <dl className="facts">{children.map((item) => item && <div key={item[0]}><dt>{item[0]}</dt><dd>{item[1]}</dd></div>)}</dl>;
}

export function Table({ head, rows, label }: { head: string[]; rows: ReactNode[][]; label: string }) {
  return (
    <div className="table" role="region" aria-label={label} tabIndex={0}>
      <table>
        <thead><tr>{head.map((text) => <th key={text} scope="col">{text}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

// States of checks. Shape and word say the same as the colour.
const STATES: Record<CheckState | 'running', [word: string, shape: ReactNode]> = {
  passed: ['Passed', <path key="p" d="m5 10.500 3.500 3.500L15 6.500" />],
  advice: ['Advice', <path key="a" d="M10 5v6M10 14.500v.1" />],
  failed: ['Failed', <path key="f" d="m6 6 8 8M14 6l-8 8" />],
  skipped: ['Skipped', <path key="s" d="M6 10h8" />],
  'not-run': ['Not run', null],
  unsupported: ['Unsupported', <path key="u" d="M14 6 6 14" />],
  running: ['Running', <path key="r" d="M10 6v4l3 2" />],
};
export function Mark({ state }: { state: CheckState | 'running' }) {
  const [word, shape] = STATES[state];
  return <span className={`mark ${state}`}><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.500" />{shape}</svg>{word}</span>;
}

/** One division for each check, in order. The list below it says the same in words. */
export const Gauge = ({ checks }: { checks: Check[] }) => <div className="gauge" aria-hidden="true">{checks.map((item) => <i key={item.id} className={item.state} title={`${item.title}: ${STATES[item.state][0]}`} />)}</div>;

export function Checks({ checks }: { checks: Check[] }) {
  return (
    <ul className="checks">
      {checks.map((item) => (
        <li key={item.id} className={item.state}>
          <Mark state={item.state} />
          <div>
            <strong>{item.title}</strong>
            {item.message && <p>{item.message}</p>}
            {item.hint && item.state !== 'passed' && <p className="remedy">{item.hint}</p>}
          </div>
          {item.ms !== undefined && <span className="took">{took(item.ms)}</span>}
        </li>
      ))}
    </ul>
  );
}

export function verdict(run: CheckRun): string {
  const count = (state: CheckState) => run.checks.filter((item) => item.state === state).length;
  if (run.state === 'running') return `Running, ${plural(run.checks.length - count('not-run'), 'check')} done`;
  if (run.problem) return `The checks broke off: ${run.problem}`;
  if (run.ready) return 'Ready to release';
  const open = count('failed') + count('unsupported') + (run.ready === undefined ? 0 : count('not-run') + count('skipped'));
  if (run.ready === false) return `Not ready: ${plural(open, 'check')} of ${run.checks.length} did not pass`;
  return open ? `${plural(open, 'check')} failed` : count('advice') ? `No check failed, ${count('advice')} with advice` : 'All in order';
}

const TONES: Record<string, 'good' | 'bad' | 'wait'> = {
  succeeded: 'good', executed: 'good', success: 'good', approved: 'good', failed: 'bad', failure: 'bad', denied: 'bad', dead: 'bad', interrupted: 'bad', expired: 'bad', waiting: 'wait', pending: 'wait',
};
export const Status = ({ children }: { children: string }) => <span className={`status ${TONES[children] ?? ''}`}>{children}</span>;

export const titleOf = (catalog: Catalog, { kind, id }: Origin) =>
  kind === 'capability' ? catalog.capabilities.find((item) => item.id === id)?.title ?? id : kind === 'blueprint' ? 'Blueprint' : kind === 'package' ? `Package ${id}` : 'FORGE';

interface Leaf { path: string; owner: 'forge' | 'you'; from: Origin; note?: ReactNode }
/** Files in their folders. Folders open and close. */
export function FileTree({ files, catalog, label, open = 1 }: { files: Leaf[]; catalog: Catalog; label: string; open?: number }) {
  const branch = (items: Leaf[], prefix: string, depth: number): ReactNode => {
    const folders = new Map<string, Leaf[]>();
    const here: Leaf[] = [];
    for (const item of items) {
      const [name, ...rest] = item.path.slice(prefix.length).split('/');
      if (rest.length) folders.set(name!, [...(folders.get(name!) ?? []), item]);
      else here.push(item);
    }
    return (
      <ul>
        {[...folders].map(([name, inner]) => (
          <li key={name}>
            <details open={depth < open && name !== 'vendor'}>
              <summary><span className="folder">{name}</span><span className="quiet">{plural(inner.length, 'file')}</span></summary>
              {branch(inner, `${prefix}${name}/`, depth + 1)}
            </details>
          </li>
        ))}
        {here.map((item) => (
          <li key={item.path} className="file">
            <code>{item.path.slice(prefix.length)}</code>
            <span className="quiet">{titleOf(catalog, item.from)}</span>
            <span className={item.owner}>{item.owner === 'you' ? 'Yours' : 'Maintained'}</span>
            {item.note}
          </li>
        ))}
      </ul>
    );
  };
  return <div className="tree" role="region" aria-label={label} tabIndex={0}>{branch(files, '', 0)}</div>;
}

const show = (value: unknown) => (value === null || value === '' ? 'not set' : typeof value === 'object' ? (Object.keys(value).length ? JSON.stringify(value) : 'empty') : String(value));
export function Settings({ settings }: { settings: Setting[] }) {
  return (
    <ul className="settings">
      {settings.map((item) => (
        <li key={item.path}>
          <code>{item.path}</code><span className="value">{show(item.default)}</span>
          <p className="quiet">{item.description ? `${item.description} ` : ''}Accepts: {item.allowed}.</p>
        </li>
      ))}
    </ul>
  );
}

/** Signs of capabilities. With `onSelect`, buttons that lead to them. */
export function Chips({ catalog, ids, onSelect }: { catalog: Catalog; ids: Iterable<string>; onSelect?: ((id: string) => void) | undefined }) {
  const items = catalog.capabilities.filter((item) => [...ids].includes(item.id));
  return <ul className="chips">{items.map((item) => <li key={item.id}>{onSelect ? <button onClick={() => onSelect(item.id)}><Glyph id={item.id} />{item.title}</button> : <span><Glyph id={item.id} />{item.title}</span>}</li>)}</ul>;
}

/** Everything the registry knows about one capability. */
export function CapabilityPanel({ catalog, id, onSelect, onClose, children }: { catalog: Catalog; id: string; onSelect: (id: string) => void; onClose?: () => void; children?: ReactNode }) {
  const item = catalog.capabilities.find((other) => other.id === id);
  if (!item) return null;
  const direct = item.requires.length || id === 'foundation' ? item.requires : ['foundation'];
  const through = [...needsOf(catalog.capabilities, id)].filter((name) => !direct.includes(name));
  const users = usersOf(catalog.capabilities, id);
  const along = item.packages.filter((name) => !item.brings.includes(name));
  return (
    <section className="panel capability" aria-label={item.title}>
      <div className="nameplate"><span className="tile"><Glyph id={id} /></span><h2>{item.title}</h2>{onClose && <button className="plain" onClick={onClose}>Close</button>}</div>
      <p>{item.description}</p>
      {children}
      <h3>Needs</h3>
      {direct.length ? <Chips catalog={catalog} ids={direct} onSelect={onSelect} /> : <p className="quiet">Nothing. Every application has it.</p>}
      {through.length > 0 && <><p className="quiet">And through those:</p><Chips catalog={catalog} ids={through} onSelect={onSelect} /></>}
      <h3>Used by</h3>
      {users.size ? <Chips catalog={catalog} ids={users} onSelect={onSelect} /> : <p className="quiet">No other capability.</p>}
      <h3>Files it adds</h3>
      <ul className="lines">{item.files.map((file) => <li key={file.path}><code>{file.path}</code><span className="quiet">{file.owner === 'you' ? 'Yours' : 'Maintained'}</span></li>)}</ul>
      <h3>SDK packages</h3>
      <p className="mono">{item.brings.join(', ')}</p>
      {along.length > 0 && <p className="quiet">They bring <span className="mono">{along.join(', ')}</span></p>}
      <h3>Settings</h3>
      {item.settings.length ? <Settings settings={item.settings} /> : <p className="quiet">None. It works as it is.</p>}
      {id !== 'foundation' && <><h3>Add it to a project</h3><Command>{`forge add ${id}`}</Command></>}
    </section>
  );
}

/** The same facts as the drawing, as a list. */
export function PartsList({ catalog, ids, selected, onSelect }: { catalog: readonly Capability[]; ids: readonly string[]; selected?: string | undefined; onSelect: (id: string) => void }) {
  const title = (id: string) => catalog.find((item) => item.id === id)?.title ?? id;
  return (
    <ol className="parts-list" aria-label="Capabilities, highest first">
      {levels(catalog, ids).map((row) => (
        <li key={row[0]!.id}>
          <ul>
            {row.map((item) => (
              <li key={item.id}>
                <button aria-pressed={item.id === selected} onClick={() => onSelect(item.id)}>
                  <Glyph id={item.id} /><span><strong>{item.title}</strong><small>{item.requires.length ? `Needs ${item.requires.map(title).join(', ')}` : item.id === 'foundation' ? 'Carries everything' : 'Needs Foundation'}</small></span>
                </button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

export interface StageProps {
  catalog: Catalog; ids: readonly string[]; places?: boolean; selected?: string | undefined; onSelect: (id: string) => void; entrance?: boolean; building?: boolean;
  children?: ReactNode;
}
/** The assembly on its bench, with its controls. */
export function Stage({ catalog, ids, places, selected, onSelect, entrance, building, children }: StageProps) {
  const [view, setView] = useState<'drawing' | 'list'>('drawing');
  const [state, setState] = useState<'apart' | 'together'>('apart');
  return (
    <section className={`stage ${view}${building ? ' building' : ''}`} aria-label="Architecture">
      {children && <div className="stage-head">{children}</div>}
      {view === 'drawing' && <Assembly catalog={catalog.capabilities} ids={ids} places={places ?? false} selected={selected} onSelect={onSelect} open={state === 'apart'} entrance={entrance ?? false} />}
      <PartsList catalog={catalog.capabilities} ids={ids} selected={selected} onSelect={onSelect} />
      <div className="stage-controls">
        <Switch label="View" value={view} options={[['drawing', 'Drawing'], ['list', 'List']]} onChange={setView} />
        {view === 'drawing' && <Switch label="Assembly" value={state} options={[['apart', 'Apart'], ['together', 'Together']]} onChange={setState} />}
      </div>
    </section>
  );
}
