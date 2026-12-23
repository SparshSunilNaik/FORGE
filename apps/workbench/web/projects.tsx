import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, useApi, type Catalog, type Project, type ProjectDetail, type Session } from './api.ts';
import { Assembly } from './assembly.tsx';
import { Await, CapabilityPanel, Chips, Command, Facts, Field, FileTree, Problem, Stage, Switch, Table, plural, when } from './parts.tsx';

export interface PageProps { catalog: Catalog; session: Session; say: (message: string) => void; rest: string[]; /** Opens "How FORGE works". */ help: () => void }

/** What a person should look at, in the order of urgency. */
export function concerns(project: Project, version: string): string[] {
  if (project.problem) return [project.problem];
  return [
    ...(project.interrupted ? [`"${project.interrupted}" was interrupted. Run "forge upgrade --recover" in the project.`] : []),
    ...(project.forgeVersion !== version ? [`Made with FORGE ${project.forgeVersion}. This is ${version}.`] : []),
  ];
}
export const kindOf = (project: Project, catalog: Catalog) => (project.blueprint ? catalog.blueprints.find((item) => item.id === project.blueprint)?.title ?? project.blueprint : 'Your own application');

/** Only what a doctor run found. Nobody has looked before that. */
function diagnostics({ doctor }: Project) {
  if (!doctor) return 'Not run since the workbench started';
  const found = [doctor.failed && `${doctor.failed} failed`, doctor.warnings && plural(doctor.warnings, 'warning')].filter(Boolean).join(', ');
  return <>{found ? <span className={doctor.failed ? 'bad' : 'concern'}>{found}</span> : 'No problem found'}, {when(doctor.at)}</>;
}
const facts = (project: Project, catalog: Catalog): Parameters<typeof Facts>[0]['children'] => [
  ['Application', kindOf(project, catalog)], ['Version', project.appVersion ?? 'none'], ['Made with', `FORGE ${project.forgeVersion}`], ['Diagnostics', diagnostics(project)],
  ['Customized', project.changed?.length ? `${plural(project.changed.length, 'file')} that FORGE maintains` : 'No file that FORGE maintains'],
];

/** Starts doctor, because the person pressed it, and shows the result. */
export function RunDiagnostics({ id, say }: { id: string; say: PageProps['say'] }) {
  const run = async () => {
    // Already running is as good as started.
    await call(`/api/projects/${id}/checks/doctor`, 'POST').catch((error: ApiError) => error.status !== 409 && say(error.message));
    location.hash = `#/doctor/${id}`;
  };
  return <button onClick={() => void run()} title="Runs the project’s describe.ts to read its settings. Changes nothing.">Run diagnostics</button>;
}

const Actions = ({ id, say }: { id: string; say: PageProps['say'] }) => (
  <>
    <a className="button" href={`#/projects/${id}/architecture`}>Inspect architecture</a>
    <RunDiagnostics id={id} say={say} />
    <a className="button" href={`#/operations/${id}`}>View operations</a>
    <a className="button" href={`#/releases/${id}`}>Review release readiness</a>
  </>
);

/** Takes a project off the list. It never touches the folder, and says so. */
function RemoveProject({ project, say, done }: { project: Project; say: PageProps['say']; done: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const remove = async () => {
    try {
      await call(`/api/projects/${project.id}`, 'DELETE');
      say(`${project.name} was removed from the workbench. ${project.missing ? '' : 'Its files are unchanged.'}`);
      done();
    } catch (error) {
      say((error as Error).message);
    }
  };
  return (
    <>
      <button onClick={() => dialog.current?.showModal()}>Remove from workbench</button>
      <dialog ref={dialog} className="ask" aria-label={`Remove ${project.name} from the workbench?`}>
        <h2>Remove {project.name} from the workbench?</h2>
        <p>{project.missing ? 'Its folder is not there any more, so only this entry disappears.' : 'Only this entry disappears. The folder and all its files stay exactly as they are, and you can add it again.'}</p>
        <div className="actions"><button className="primary" onClick={() => void remove()}>Remove from workbench</button><button onClick={() => dialog.current?.close()}>Cancel</button></div>
      </dialog>
    </>
  );
}

export function AddProject({ say, done }: { say: PageProps['say']; done: () => Promise<void> }) {
  const [path, setPath] = useState('');
  const [error, setError] = useState<ApiError>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await call('/api/projects', 'POST', { path });
      setPath('');
      setError(undefined);
      say('Project added.');
      await done();
    } catch (problem) {
      setError(problem as ApiError);
    }
  };
  return (
    <form className="inline" onSubmit={(event) => void submit(event)}>
      <Field label="Project folder" value={path} onChange={(event) => setPath(event.target.value)} required placeholder="/full/path/to/project" help="The folder that holds its package.json. The workbench never searches your disk." />
      <button>Add project</button>
      {error && <Problem error={error} />}
    </form>
  );
}

export function Projects(props: PageProps) {
  const [id] = props.rest;
  return id && id !== 'add' ? <ProjectPage key={id} id={id} {...props} /> : <ProjectList {...props} />;
}

function ProjectList({ catalog, say, rest }: PageProps) {
  const projects = useApi<{ projects: Project[] }>('/api/projects');
  const add = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (rest[0] === 'add') (add.current?.scrollIntoView({ block: 'center' }), add.current?.querySelector('input')?.focus({ preventScroll: true }));
  }, [rest[0], projects.data === undefined]);
  return (
    <div className="page">
      <div className="page-head"><h1>Projects</h1><a className="button" href="#/projects/add">Add an existing project</a></div>
      <Await from={projects}>
        {({ projects: all }) => (
          <>
            {all.length === 0 && <div className="blank"><h2>No projects yet</h2><p>A project is an application that FORGE made. Create your first one, or add the folder of one that you already have.</p><a className="button primary" href="#/create">Create an application</a></div>}
            {all.length > 0 && (
              <ul className="bays" aria-label="Your projects">
                {all.map((item) => (
                  <li key={item.id} className={`bay${item.problem ? ' broken' : ''}`}>
                    {!item.problem && <div className="bay-view" aria-hidden="true">{item.capabilities && <Assembly small places catalog={catalog.capabilities} ids={item.capabilities} />}</div>}
                    <div className="bay-text">
                      <h2><a href={`#/projects/${item.id}`}>{item.name}</a></h2>
                      <p className="mono quiet">{item.path}</p>
                      {concerns(item, catalog.version).map((text) => <p key={text} className="concern">{text}</p>)}
                      {item.missing && <p className="quiet">If you moved it, add its new folder below, and remove this entry.</p>}
                      {!item.problem && <Facts>{facts(item, catalog)}</Facts>}
                      {item.capabilities && <Chips catalog={catalog} ids={item.capabilities} />}
                    </div>
                    <div className="bay-actions">
                      {!item.problem && <><a className="button primary" href={`#/projects/${item.id}`}>Open project</a><Actions id={item.id} say={say} /></>}
                      {item.problem && <RemoveProject project={item} say={say} done={() => void projects.reload()} />}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Await>
      <section className="add" ref={add}>
        <h2>Add an existing project</h2>
        <AddProject say={say} done={projects.reload} />
      </section>
    </div>
  );
}

const UPGRADE = {
  current: ['good', 'Up to date'], ready: ['wait', 'An upgrade is ready'], conflict: ['bad', 'An upgrade needs your decision'], blocked: ['bad', 'This project cannot be upgraded'],
} as const;

function ProjectPage({ id, catalog, say, rest }: PageProps & { id: string }) {
  const detail = useApi<ProjectDetail>(`/api/projects/${id}`);
  const [selected, setSelected] = useState<string>();
  const files = useRef<HTMLElement>(null);
  const side = rest[1] === 'architecture' ? 'architecture' : 'summary';
  const loaded = detail.data !== undefined;
  useEffect(() => {
    if (rest[1] === 'files') files.current?.scrollIntoView();
  }, [rest[1], loaded]);
  return (
    <Await from={detail}>
      {(project) => {
        const own = project.capabilities ?? [];
        const { manifest, upgrade } = project;
        const removing = <RemoveProject project={project} say={say} done={() => (location.hash = '#/projects')} />;
        if (project.problem) {
          return <div className="page"><h1>{project.name}</h1><p className="mono quiet">{project.path}</p><Problem error={{ message: project.problem, hint: project.missing ? 'If you moved it, add its new folder on the page “Projects”, and remove this entry.' : 'Repair the project, or remove it from the workbench.' }} /><div className="actions">{project.missing && <a className="button primary" href="#/projects/add">Add its new folder</a>}{removing}</div></div>;
        }
        const included = selected === 'foundation' || (selected && own.includes(selected));
        const along = own.filter((name) => !manifest?.chosen.includes(name) && name !== 'foundation');
        return (
          <>
            <div className="split">
              <Stage catalog={catalog} ids={own} places selected={selected} onSelect={(name) => setSelected((old) => (old === name ? undefined : name))} entrance>
                <h1>{project.name}</h1>
                <p className="mono quiet">{project.path}</p>
              </Stage>
              <aside className="inspector">
                {selected ? (
                  <CapabilityPanel catalog={catalog} id={selected} onSelect={setSelected} onClose={() => setSelected(undefined)}>
                    <p className={`fit ${included ? 'in' : ''}`}>{included ? `Part of ${project.name}` : `Not part of ${project.name}. You can add it with the command below.`}</p>
                  </CapabilityPanel>
                ) : (
                  <>
                    <Switch label="Show" value={side} options={[['summary', 'Summary'], ['architecture', 'Architecture']]} onChange={(next) => (location.hash = `#/projects/${id}${next === 'summary' ? '' : `/${next}`}`)} />
                    {side === 'summary' ? (
                      <>
                        <section className="panel">
                          <h2>Summary</h2>
                          {concerns(project, catalog.version).map((text) => <p key={text} className="concern">{text}</p>)}
                          <Facts>{[...facts(project, catalog), upgrade && ['Upgrade', <span className={`status ${UPGRADE[upgrade.state][0]}`}>{UPGRADE[upgrade.state][1]}</span>]]}</Facts>
                        </section>
                        <section className="panel">
                          <h2>What do you want to do?</h2>
                          <Actions id={id} say={say} />
                          <p className="quiet">This page only reads files. Diagnostics, operations and release checks run the project’s own code, and only when you ask.</p>
                        </section>
                        <details className="more">
                          <summary>Technical details</summary>
                          <Facts>{[
                            ['Blueprint', manifest?.blueprint ? <><code>{manifest.blueprint.id}</code> {manifest.blueprint.version}</> : 'none'], ['Node.js', manifest?.node], ['Variables start with', <code>{manifest?.envPrefix}</code>],
                            ['SDK packages', manifest?.packages.length], ['Scripts', <span className="mono">{manifest?.scripts.join(', ')}</span>],
                          ]}</Facts>
                        </details>
                      </>
                    ) : (
                      <section className="panel">
                        <h2>Architecture</h2>
                        <p>{project.name} is made of {plural(own.filter((name) => name !== 'foundation').length, 'part')} on a common foundation. Each block stands on the parts that it needs. Click one to see what it does.</p>
                        <h3>Chosen for this project</h3>
                        <Chips catalog={catalog} ids={manifest?.chosen ?? []} onSelect={setSelected} />
                        {along.length > 0 && <><h3>Brought along by those</h3><Chips catalog={catalog} ids={along} onSelect={setSelected} /></>}
                        <h3>Can be added</h3>
                        <Chips catalog={catalog} ids={catalog.capabilities.map((item) => item.id).filter((name) => name !== 'foundation' && !own.includes(name))} onSelect={setSelected} />
                      </section>
                    )}
                  </>
                )}
              </aside>
            </div>
            <div className="deck two">
              <section ref={files} className="target">
                <h2>Files from FORGE</h2>
                <p className="quiet">{project.changed?.length ? `You changed ${plural(project.changed.length, 'file')} that FORGE maintains. An upgrade merges your changes, or stops and asks.` : 'You changed none of the files that FORGE maintains, so an upgrade can replace them.'} It never changes those marked “Yours”.</p>
                <FileTree catalog={catalog} label="Files from FORGE" files={project.files.map((file) => ({ ...file, note: file.owner === 'forge' && file.state !== 'unchanged' && <span className="bad">{file.state}</span> }))} />
              </section>
              <section>
                {upgrade && (
                  <>
                    <h2>Upgrade</h2>
                    <p className={`status ${UPGRADE[upgrade.state][0]}`}>{UPGRADE[upgrade.state][1]}</p>
                    <p>{upgrade.state === 'current' ? `The project uses FORGE ${upgrade.from}, like this workbench.` : upgrade.problem ?? `From FORGE ${upgrade.from} to ${upgrade.to}. You run it in a terminal, in the project’s folder. The first command only shows what would change.`}</p>
                    {upgrade.changes.length > 0 && <details><summary>{plural(upgrade.changes.length, 'file')} would change</summary><ul className="lines">{upgrade.changes.map((change) => <li key={change.path}><code>{change.path}</code><span className={change.kind === 'conflict' ? 'bad' : 'quiet'}>{change.kind}</span></li>)}</ul></details>}
                    {upgrade.notes.map((note) => <p key={note} className="concern">{note}</p>)}
                    {upgrade.state !== 'current' && upgrade.state !== 'blocked' && <><Command>forge upgrade --dry-run</Command><Command>forge upgrade</Command></>}
                  </>
                )}
                <details className="more"><summary>History of changes by FORGE</summary><Table label="History" head={['When', 'What', 'FORGE']} rows={project.history.map((item) => [when(item.at), item.action, item.to])} /></details>
                <h2>Remove from the workbench</h2>
                <p className="quiet">Takes the project off the list. It does not delete anything on your disk.</p>
                <div>{removing}</div>
              </section>
            </div>
          </>
        );
      }}
    </Await>
  );
}
