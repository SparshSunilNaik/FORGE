import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, useApi, type Blueprint, type CreationPreview, type CreationRun, type Project } from './api.ts';
import { BlueprintCards } from './blueprints.tsx';
import { Glyph } from './glyphs.tsx';
import { RunDiagnostics, type PageProps } from './projects.tsx';
import { Chips, Command, Facts, Field, FileTree, Mark, Problem, Stage, plural, size } from './parts.tsx';
import { needsOf } from './plan.ts';

const STEPS = ['Choose', 'Configure', 'Review', 'Build'] as const;
const parentOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '');
/** The rule of the engine, which checks again. */
function nameProblem(name: string): string {
  if (/^[a-z][a-z0-9-]{0,62}$/.test(name) && !name.endsWith('-')) return '';
  const better = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 63).replace(/-+$/, '');
  return `Use lowercase letters, digits and dashes, starting with a letter.${better ? ` For example: ${better}` : ''}`;
}

/** From an idea to a project on disk. Nothing is written before the button in the third step, and then only what was shown. */
export function Create({ catalog, session, rest, say }: PageProps) {
  const [blueprintId, setBlueprint] = useState(catalog.blueprints.find((item) => item.id === rest[0])?.id);
  const [step, setStep] = useState(blueprintId ? 1 : 0);
  const [extra, setExtra] = useState<string[]>([]);
  const [name, setName] = useState('my-app');
  const [parent, setParent] = useState(session.createIn[0] ?? '');
  const [install, setInstall] = useState(true);
  const [tried, setTried] = useState(false);
  const [preview, setPreview] = useState<CreationPreview>();
  const [run, setRun] = useState<CreationRun>();
  const [error, setError] = useState<ApiError>();
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const nameField = useRef<HTMLDivElement>(null);
  const known = useApi<{ projects: Project[] }>('/api/projects');
  const places = useId();
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current !== step) (heading.current?.focus({ preventScroll: true }), scrollTo(0, 0));
    shown.current = step;
  }, [step]);

  const steps = (
    <ol className="steps" aria-label="Steps">
      {STEPS.map((title, i) => <li key={title} {...(i === step ? { 'aria-current': 'step' as const } : {})} className={i < step ? 'done' : ''}>{i < step && !run ? <button className="plain" onClick={() => (setError(undefined), setStep(i))}>{title}</button> : title}</li>)}
    </ol>
  );
  const blueprint = catalog.blueprints.find((item) => item.id === blueprintId);
  if (step === 0 || !blueprint) {
    const choose = (id: string) => {
      if (id !== blueprintId) setExtra([]);
      setBlueprint(id);
      setStep(1);
    };
    return (
      <div className="page">
        <div className="page-head"><h1 ref={heading} tabIndex={-1}>What do you want to build?</h1>{steps}</div>
        <p className="lead">Choose the closest to your idea. You can add parts next, and change its code later.</p>
        <BlueprintCards catalog={catalog} current={blueprintId} action={(item) => <><button className="primary" onClick={() => choose(item.id)}>Choose this<span className="hidden"> {item.title}</span></button><a className="button" href={`#/blueprints/${item.id}`}>Look inside<span className="hidden"> {item.title}</span></a></>} />
      </div>
    );
  }

  const title = (id: string) => catalog.capabilities.find((item) => item.id === id)!.title;
  const own = new Set(blueprint.capabilities);
  const ids = [...new Set([...own, ...extra.flatMap((id) => [id, ...needsOf(catalog.capabilities, id)])])].filter((id) => id !== 'foundation');
  const added = ids.filter((id) => !own.has(id));
  const request = { blueprint: blueprint.id, name, parent, capabilities: extra };
  const toggle = (id: string) => {
    if (step !== 1) return say(`${title(id)}: ${catalog.capabilities.find((item) => item.id === id)!.guide.plain}`);
    if (own.has(id) || id === 'foundation') return say(`${title(id)} belongs to this blueprint.`);
    if (!ids.includes(id)) return setExtra([...extra, id]);
    // Taking a part away takes everything along that rests on it.
    setExtra([...new Set(extra.flatMap((other) => [other, ...needsOf(catalog.capabilities, other)]))].filter((other) => other !== id && other !== 'foundation' && !own.has(other) && !needsOf(catalog.capabilities, other).has(id)));
  };
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    await work().catch((problem: ApiError) => {
      setError(problem);
      if (problem.message.includes('not what the preview showed')) setStep(1);
    });
    setBusy(false);
  };
  const look = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (nameProblem(name)) return nameField.current?.querySelector('input')?.focus();
    void attempt(async () => (setPreview(await call('/api/creations/preview', 'POST', request)), setStep(2)));
  };
  const make = () => void attempt(async () => (setRun(await call('/api/creations', 'POST', { ...request, confirm: preview!.confirm, install })), setStep(3)));
  const optional = catalog.capabilities.filter((item) => item.id !== 'foundation' && !own.has(item.id));

  return (
    <div className="split create">
      <Stage catalog={catalog} ids={ids} places={step === 1} onSelect={toggle} entrance building hint={step === 1 ? 'Click a dashed outline to add that part.' : 'This is what your application is made of.'}>
        <h1 ref={heading} tabIndex={-1}>{step === 1 ? `Configure your ${blueprint.title}` : step === 2 ? `Review ${preview!.name}` : run!.state === 'installing' ? `Building ${run!.name}` : run!.problem ? `${run!.name} needs one more step` : `${run!.name} is ready`}</h1>
        {steps}
      </Stage>
      <aside className="inspector wide">
        {step === 1 && (
          <form className="panel" onSubmit={look} noValidate>
            <h2>Name and place</h2>
            <div ref={nameField}><Field label="Name" value={name} onChange={(event) => setName(event.target.value)} onBlur={() => setTried(true)} required maxLength={63} wrong={tried && nameProblem(name)} help="Lowercase letters, digits and dashes." /></div>
            <Field label="Create it in" value={parent} onChange={(event) => setParent(event.target.value)} required list={places} help={`A folder that exists, inside ${session.createIn.join(' or ')}.`} />
            <datalist id={places}>{[...new Set((known.data?.projects ?? []).map((item) => parentOf(item.path)).filter((path) => session.createIn.some((home) => path.startsWith(home))))].map((path) => <option key={path} value={path} />)}</datalist>
            {!nameProblem(name) && parent.trim() && <p className="quiet">The new folder will be <code>{`${parent.trim().replace(/[\\/]+$/, '')}${parent.includes('\\') ? '\\' : '/'}${name}`}</code></p>}
            <h2>Extra parts <small>Optional</small></h2>
            <p className="quiet">{blueprint.title} is complete without them. An extra part is set up and ready for your code to use. It does not change the pages by itself.</p>
            <ul className="extras" aria-label="Extra capabilities">
              {optional.map((item) => {
                const on = ids.includes(item.id);
                const brings = [...needsOf(catalog.capabilities, item.id)].filter((id) => id !== 'foundation' && !own.has(id));
                const because = on && !extra.includes(item.id) ? extra.filter((id) => needsOf(catalog.capabilities, id).has(item.id)) : [];
                return (
                  <li key={item.id}>
                    <label className="check">
                      <input type="checkbox" checked={on} onChange={() => toggle(item.id)} />
                      <Glyph id={item.id} />
                      <span>{item.title}<small>{item.guide.plain}</small>{because.length ? <small className="along">Needed by {because.map(title).join(', ')}</small> : brings.length > 0 && <small className="along">Brings along {brings.map(title).join(', ')}</small>}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <details className="more"><summary>Already included: {plural(own.size, 'part')}</summary><Chips catalog={catalog} ids={['foundation', ...own]} /></details>
            <div className="last">
              {error && <Problem error={error} />}
              <div className="actions"><button className="primary" disabled={busy}>{busy ? 'Preparing' : 'Continue to review'}</button><button type="button" onClick={() => setStep(0)}>Back</button></div>
              <p className="quiet">Nothing is written yet.</p>
            </div>
          </form>
        )}
        {step === 2 && preview && (
          <section className="panel">
            <h2>What will be created</h2>
            <Facts>{[
              ['Name', preview.name], ['New folder', <code>{preview.root}</code>], ['Application', blueprint.title],
              ['Parts', `${plural(own.size, 'part')} of the blueprint${added.length ? `, and ${added.map(title).join(', ')}` : ''}`],
              ['Files', `${preview.files.length}, ${size(preview.files.reduce((sum, file) => sum + file.bytes, 0))}`],
              ['Packages', `${preview.dependencies.forge.length} of FORGE, which come with it. From npm: ${[...preview.dependencies.npm, ...preview.dependencies.development].join(', ')}`],
              ['Conflicts', 'None. The folder does not exist yet, and nothing outside it is changed.'],
            ]}</Facts>
            {preview.notes.map((note) => <p key={note}>{note}</p>)}
            <label className="check"><input type="checkbox" checked={install} onChange={(event) => setInstall(event.target.checked)} /><span>Install the packages now<small>Runs npm install in the new folder, which downloads from the npm registry. Install scripts of packages do not run.</small></span></label>
            <div className="last">
              {error && <Problem error={error} />}
              <div className="actions"><button className="primary" disabled={busy} onClick={make}>{busy ? 'Creating' : `Create ${preview.name}`}</button><button disabled={busy} onClick={() => (setError(undefined), setStep(1))}>Back</button></div>
              <p className="quiet">This writes the files. You can delete the folder at any time.</p>
            </div>
            <details className="more"><summary>See all {preview.files.length} files</summary><FileTree catalog={catalog} label="Files that will be created" files={preview.files} /><p className="quiet">And <code>.forge/</code>, with the record that upgrades compare with.</p></details>
            <details className="more"><summary>The same as a command</summary><Command>{preview.command}</Command></details>
          </section>
        )}
        {step === 3 && run && <Result run={run} update={setRun} blueprint={blueprint} say={say} />}
      </aside>
    </div>
  );
}

function Result({ run, update, blueprint, say }: { run: CreationRun; update: (run: CreationRun) => void; blueprint: Blueprint; say: PageProps['say'] }) {
  const state = useApi<CreationRun>(`/api/creations/${run.id}`, run.state === 'installing' ? 1000 : undefined);
  useEffect(() => {
    if (state.data) update(state.data);
  }, [state.data]);
  const port = blueprint.settings.find((setting) => setting.path === 'http.port')?.default;
  const has = (id: string) => blueprint.capabilities.includes(id);
  return (
    <section className="panel">
      <h2>Progress</h2>
      <div role="status"><ul className="progress">
        <li><Mark state="passed" word="Done" /><span>{plural(run.files, 'file')} written to <code>{run.root}</code></span></li>
        <li><Mark state="passed" word="Done" /><span>Added to your projects</span></li>
        <li>{run.state === 'installing' ? <><Mark state="running" /><span>Installing packages with npm. This can take a minute.</span></> : run.installed ? <><Mark state="passed" word="Done" /><span>Packages installed</span></> : run.problem ? <><Mark state="failed" /><span>The packages are not installed</span></> : <><Mark state="skipped" /><span>Packages not installed, as you chose</span></>}</li>
      </ul></div>
      {run.problem && <Problem error={{ message: run.problem, hint: run.hint }} />}
      <div className="actions">
        <a className="button primary" href={`#/projects/${run.project}`}>Open {run.name}</a>
        {run.installed && <RunDiagnostics id={run.project} say={say} />}
        <a className="button" href={`#/projects/${run.project}/files`}>View its files</a>
      </div>
      <h2>Start it</h2>
      <p className="quiet">The workbench does not start applications. Paste these into a terminal, one after the other.</p>
      <ol className="recipe">
        <li><p>Go to its folder</p><Command>{run.enter}</Command></li>
        {!run.installed && run.state === 'finished' && <li><p>Install the packages</p><Command>npm install</Command></li>}
        {run.scripts.includes('admin') && <li><p>Create your account. It asks for a password</p><Command>npm run admin -- create-user me --role admin</Command></li>}
        <li><p>Start it</p><Command>npm start</Command></li>
        <li><p>{has('local-access') ? 'Open the link that it prints' : <>Open <code>{`http://127.0.0.1:${String(port)}`}</code></>}</p></li>
      </ol>
      {has('models') && <p className="quiet">It needs a model. With Ollama running, choose one of your models on its page, or set <code>models.model</code> in <code>config/local.json</code>. FORGE never downloads a model.</p>}
    </section>
  );
}
