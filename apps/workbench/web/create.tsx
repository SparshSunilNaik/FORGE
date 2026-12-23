import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, useApi, type CreationPreview, type CreationRun, type Project } from './api.ts';
import type { PageProps } from './projects.tsx';
import { Command, Facts, Field, FileTree, Problem, Stage, size } from './parts.tsx';
import { needsOf } from './plan.ts';

const STEPS = ['Design', 'Review', 'Result'] as const;
const parentOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '');

/** From a blueprint to a project on disk. Nothing is written before the last button, and then only what was shown. */
export function Create({ catalog, session, rest, say }: PageProps) {
  const [blueprintId, setBlueprint] = useState(catalog.blueprints.some((item) => item.id === rest[0]) ? rest[0]! : catalog.blueprints[0]!.id);
  const [extra, setExtra] = useState<string[]>([]);
  const [name, setName] = useState('my-app');
  const [parent, setParent] = useState(session.createIn[0] ?? '');
  const [install, setInstall] = useState(true);
  const [preview, setPreview] = useState<CreationPreview>();
  const [run, setRun] = useState<CreationRun>();
  const [error, setError] = useState<ApiError>();
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const known = useApi<{ projects: Project[] }>('/api/projects');
  const places = useId();
  const blueprint = catalog.blueprints.find((item) => item.id === blueprintId)!;
  const own = new Set(blueprint.capabilities);
  const ids = [...new Set([...own, ...extra.flatMap((id) => [id, ...needsOf(catalog.capabilities, id)])])].filter((id) => id !== 'foundation');
  const request = { blueprint: blueprintId, name, parent, capabilities: extra };
  const step = run ? 2 : preview ? 1 : 0;
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current !== step) heading.current?.focus();
    shown.current = step;
  }, [step]);

  const toggle = (id: string) => {
    if (step !== 0) return;
    if (own.has(id) || id === 'foundation') return say(`${catalog.capabilities.find((item) => item.id === id)!.title} belongs to this blueprint.`);
    if (!ids.includes(id)) return setExtra([...extra, id]);
    // Taking a part away takes everything along that rests on it.
    setExtra([...new Set(extra.flatMap((other) => [other, ...needsOf(catalog.capabilities, other)]))].filter((other) => other !== id && other !== 'foundation' && !own.has(other) && !needsOf(catalog.capabilities, other).has(id)));
  };
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    await work().catch((problem: ApiError) => {
      setError(problem);
      if (problem.message.includes('not what the preview showed')) setPreview(undefined);
    });
    setBusy(false);
  };
  const look = (event: FormEvent) => {
    event.preventDefault();
    void attempt(async () => setPreview(await call('/api/creations/preview', 'POST', request)));
  };
  const make = () => void attempt(async () => setRun(await call('/api/creations', 'POST', { ...request, confirm: preview!.confirm, install })));
  const added = ids.filter((id) => !own.has(id));

  return (
    <div className="split create">
      <Stage catalog={catalog} ids={ids} places={step === 0} onSelect={toggle} entrance building>
        <h1 ref={heading} tabIndex={-1}>{step === 0 ? 'Create an application' : step === 1 ? `Review ${preview!.name}` : run!.state === 'installing' ? `Installing ${run!.name}` : `${run!.name} is ready`}</h1>
        <ol className="steps">{STEPS.map((title, i) => <li key={title} {...(i === step ? { 'aria-current': 'step' as const } : {})} className={i < step ? 'done' : ''}>{title}</li>)}</ol>
        {step === 0 && <p className="quiet">Choose a dashed place to add that part. What it needs comes along.</p>}
      </Stage>
      <aside className="inspector wide">
        {step === 0 && (
          <form className="panel" onSubmit={look}>
            <h2>Blueprint</h2>
            <div className="choices" role="group" aria-label="Blueprint">
              {catalog.blueprints.map((item) => <button type="button" key={item.id} aria-pressed={item.id === blueprintId} onClick={() => (setBlueprint(item.id), setExtra([]))}><strong>{item.title}</strong><span>{item.description}</span></button>)}
            </div>
            <h2>Extra parts</h2>
            <div className="toggles" role="group" aria-label="Extra capabilities">
              {catalog.capabilities.filter((item) => item.id !== 'foundation' && !own.has(item.id)).map((item) => <button type="button" key={item.id} aria-pressed={ids.includes(item.id)} onClick={() => toggle(item.id)}>{item.title}</button>)}
            </div>
            <Field label="Name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={63} help="Lowercase letters, digits and dashes. It also names the folder." />
            <Field label="Create it in" value={parent} onChange={(event) => setParent(event.target.value)} required list={places} help={`A folder that exists, inside ${session.createIn.join(' or ')}.`} />
            <datalist id={places}>{[...new Set((known.data?.projects ?? []).map((item) => parentOf(item.path)).filter((path) => session.createIn.some((home) => path.startsWith(home))))].map((path) => <option key={path} value={path} />)}</datalist>
            {error && <Problem error={error} />}
            <button className="primary" disabled={busy}>Preview the files</button>
            <p className="quiet">The preview writes nothing.</p>
          </form>
        )}
        {step === 1 && preview && (
          <section className="panel">
            <h2>What will happen</h2>
            <Facts>{[
              ['New folder', <code>{preview.root}</code>], ['Blueprint', blueprint.title], ['Added parts', added.length ? added.map((id) => catalog.capabilities.find((item) => item.id === id)!.title).join(', ') : 'None'],
              ['Files', `${preview.files.length}, ${size(preview.files.reduce((sum, file) => sum + file.bytes, 0))}`],
              ['Also', <><code>.forge/</code>, with the manifest and the originals that upgrades compare with</>],
            ]}</Facts>
            <FileTree catalog={catalog} label="Files that will be created" files={preview.files} />
            {preview.notes.map((note) => <p key={note}>{note}</p>)}
            <label className="check"><input type="checkbox" checked={install} onChange={(event) => setInstall(event.target.checked)} /><span>Install dependencies<small>Runs npm install, which downloads packages from the npm registry. Their install scripts do not run.</small></span></label>
            {error && <Problem error={error} />}
            <div className="actions"><button className="primary" disabled={busy} onClick={make}>Create {preview.name}</button><button disabled={busy} onClick={() => (setPreview(undefined), setError(undefined))}>Change the design</button></div>
            <h3>The same on the command line</h3>
            <Command>{preview.command}</Command>
          </section>
        )}
        {run && <Result run={run} />}
      </aside>
    </div>
  );
}

function Result({ run: first }: { run: CreationRun }) {
  const [waiting, setWaiting] = useState(first.state === 'installing');
  const state = useApi<CreationRun>(`/api/creations/${first.id}`, waiting ? 1000 : undefined);
  const run = state.data ?? first;
  useEffect(() => setWaiting(run.state === 'installing'), [run.state]);
  return (
    <section className="panel">
      <h2>{run.state === 'installing' ? 'The files are in place' : run.problem ? 'Created, but not installed' : 'Created'}</h2>
      <p role="status">{run.state === 'installing' ? 'Now npm installs the dependencies. This can take a minute.' : run.problem ? '' : run.installed ? 'The files are written and the dependencies are installed.' : 'The files are written. Install the dependencies before you start it.'}</p>
      {run.problem && <Problem error={{ message: run.problem, hint: run.hint }} />}
      <Facts>{[['Folder', <code>{run.root}</code>]]}</Facts>
      <a className="button primary" href={`#/projects/${run.project}`}>Open {run.name}</a>
      <h3>Next, in your terminal</h3>
      <Command>{run.enter}</Command>
      {!run.installed && run.state === 'finished' && <Command>npm install</Command>}
      {run.scripts.includes('admin') && <Command>npm run admin -- create-user me --role admin</Command>}
      <Command>npm start</Command>
    </section>
  );
}
