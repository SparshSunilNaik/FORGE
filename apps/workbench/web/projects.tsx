import { useRef, useState, type FormEvent } from 'react';
import { ApiError, call, useApi, type Catalog, type Project, type ProjectDetail, type Session } from './api.ts';
import { Assembly } from './assembly.tsx';
import { Await, CapabilityPanel, Chips, Command, Facts, Field, FileTree, Problem, Stage, Table, plural, when } from './parts.tsx';

export interface PageProps { catalog: Catalog; session: Session; say: (message: string) => void; rest: string[] }

/** What a person should look at, in the order of urgency. */
export function concerns(project: Project, version: string): string[] {
  if (project.problem) return [project.problem];
  return [
    ...(project.interrupted ? [`"${project.interrupted}" was interrupted. Run "forge upgrade --recover" in the project.`] : []),
    ...(project.forgeVersion !== version ? [`Uses FORGE ${project.forgeVersion}. This is ${version}.`] : []),
  ];
}
export const kindOf = (project: Project, catalog: Catalog) => (project.blueprint ? catalog.blueprints.find((item) => item.id === project.blueprint)?.title ?? project.blueprint : 'Adopted project');

export function AddProject({ say, done }: { say: PageProps['say']; done: () => Promise<void> }) {
  const [path, setPath] = useState('');
  const [error, setError] = useState<ApiError>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await call('/api/projects', 'POST', { path });
      setPath('');
      setError(undefined);
      say('Project registered.');
      await done();
    } catch (problem) {
      setError(problem as ApiError);
    }
  };
  return (
    <form className="inline" onSubmit={(event) => void submit(event)}>
      <Field label="Project folder" value={path} onChange={(event) => setPath(event.target.value)} required placeholder="/full/path/to/project" help="The workbench knows only the projects you register, and never searches your disk." />
      <button>Register project</button>
      {error && <Problem error={error} />}
    </form>
  );
}

export function Projects(props: PageProps) {
  const [id] = props.rest;
  return id ? <ProjectPage key={id} id={id} {...props} /> : <ProjectList {...props} />;
}

function ProjectList({ catalog, say }: PageProps) {
  const projects = useApi<{ projects: Project[] }>('/api/projects');
  return (
    <div className="page">
      <h1>Projects</h1>
      <Await from={projects}>
        {({ projects: all }) => (
          <>
            {all.length === 0 && <p className="lead">No project is registered. Create one, or register a folder that has one.</p>}
            {all.length > 0 && (
              <ul className="bays" aria-label="Registered projects">
                {all.map((item) => (
                  <li key={item.id} className="bay">
                    <div className="bay-view" aria-hidden="true">{item.capabilities && <Assembly small places catalog={catalog.capabilities} ids={item.capabilities} />}</div>
                    <div className="bay-text">
                      <h2><a href={`#/projects/${item.id}`}>{item.name}</a></h2>
                      <p className="mono quiet">{item.path}</p>
                      {concerns(item, catalog.version).map((text) => <p key={text} className="concern">{text}</p>)}
                      {!item.problem && <Facts>{[['Made from', kindOf(item, catalog)], ['Version', item.appVersion ?? 'none'], ['FORGE', item.forgeVersion], ['Files you changed', item.changed?.length ? `${item.changed.length} of those FORGE maintains` : 'None that FORGE maintains']]}</Facts>}
                      {item.capabilities && <Chips catalog={catalog} ids={item.capabilities} />}
                    </div>
                    <div className="bay-actions">
                      <a className="button" href={`#/projects/${item.id}`}>Inspect</a>
                      {!item.problem && <><a className="button" href={`#/operations/${item.id}`}>Operations</a><a className="button" href={`#/doctor/${item.id}`}>Doctor</a><a className="button" href={`#/releases/${item.id}`}>Release</a></>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Await>
      <section className="foot">
        <div><h2>Register a project you have</h2><AddProject say={say} done={projects.reload} /></div>
        <div>
          <h2>Create a new one</h2>
          <ul className="rows">{catalog.blueprints.map((item) => <li key={item.id}><a href={`#/create/${item.id}`}>{item.title}</a><span className="quiet">{item.description}</span></li>)}</ul>
        </div>
      </section>
    </div>
  );
}

const UPGRADE = {
  current: ['good', 'Up to date'], ready: ['wait', 'An upgrade is ready'], conflict: ['bad', 'An upgrade needs your decision'], blocked: ['bad', 'This project cannot be upgraded'],
} as const;

function ProjectPage({ id, catalog, say }: PageProps & { id: string }) {
  const detail = useApi<ProjectDetail>(`/api/projects/${id}`);
  const [selected, setSelected] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const forget = async () => {
    try {
      await call(`/api/projects/${id}`, 'DELETE');
      say('Project forgotten. Its files are unchanged.');
      location.hash = '#/projects';
    } catch (error) {
      say((error as Error).message);
    }
  };
  return (
    <Await from={detail}>
      {(project) => {
        const own = project.capabilities ?? [];
        const { manifest, upgrade } = project;
        const forgetting = (
          <>
            <button onClick={() => dialog.current?.showModal()}>Forget this project</button>
            <dialog ref={dialog} className="ask" aria-label={`Forget ${project.name}?`}>
              <h2>Forget {project.name}?</h2>
              <p>It leaves the workbench. Its folder and files stay exactly as they are, and you can register it again.</p>
              <div className="actions"><button className="primary" onClick={() => void forget()}>Forget</button><button onClick={() => dialog.current?.close()}>Keep</button></div>
            </dialog>
          </>
        );
        if (project.problem) {
          return <div className="page"><h1>{project.name}</h1><p className="mono quiet">{project.path}</p><Problem error={{ message: project.problem, hint: 'Repair the project, or forget it if it moved.' }} /><div>{forgetting}</div></div>;
        }
        const included = selected === 'foundation' || (selected && own.includes(selected));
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
                    <p className={`fit ${included ? 'in' : ''}`}>{included ? `Part of ${project.name}` : `Not part of ${project.name}. Add it with the command below.`}</p>
                  </CapabilityPanel>
                ) : (
                  <>
                    <section className="panel">
                      <h2>Manifest</h2>
                      {concerns(project, catalog.version).map((text) => <p key={text} className="concern">{text}</p>)}
                      <Facts>{[
                        ['Made from', `${kindOf(project, catalog)}${manifest?.blueprint ? ` ${manifest.blueprint.version}` : ''}`], ['Version', project.appVersion ?? 'none'], ['FORGE', project.forgeVersion], ['Node.js', manifest?.node],
                        ['Variables start with', <code>{manifest?.envPrefix}</code>], ['Capabilities', `${own.length}, and Foundation`], ['SDK packages', manifest?.packages.length], ['Scripts', <span className="mono">{manifest?.scripts.join(', ')}</span>],
                      ]}</Facts>
                    </section>
                    <section className="panel">
                      <h2>Run something</h2>
                      <p className="quiet">This page only reads files. The pages below run the project’s own code, and only when you ask.</p>
                      <a className="button" href={`#/operations/${id}`}>Operations</a><a className="button" href={`#/doctor/${id}`}>Doctor</a><a className="button" href={`#/releases/${id}`}>Release checks</a>
                    </section>
                  </>
                )}
              </aside>
            </div>
            <div className="deck two">
              <section>
                <h2>Files from FORGE</h2>
                <p className="quiet">{project.changed?.length ? `You changed ${plural(project.changed.length, 'file')} that FORGE maintains. An upgrade merges your changes, or stops and asks.` : 'You changed none of the files that FORGE maintains, so an upgrade can replace them.'}</p>
                <FileTree catalog={catalog} label="Files from FORGE" files={project.files.map((file) => ({ ...file, note: file.owner === 'forge' && file.state !== 'unchanged' && <span className="bad">{file.state}</span> }))} />
              </section>
              <section>
                {upgrade && (
                  <>
                    <h2>Upgrade</h2>
                    <p className={`status ${UPGRADE[upgrade.state][0]}`}>{UPGRADE[upgrade.state][1]}</p>
                    <p>{upgrade.state === 'current' ? `The project uses FORGE ${upgrade.from}, like this workbench.` : upgrade.problem ?? `From FORGE ${upgrade.from} to ${upgrade.to}.`}</p>
                    {upgrade.changes.length > 0 && <details><summary>{plural(upgrade.changes.length, 'file')} would change</summary><ul className="lines">{upgrade.changes.map((change) => <li key={change.path}><code>{change.path}</code><span className={change.kind === 'conflict' ? 'bad' : 'quiet'}>{change.kind}</span></li>)}</ul></details>}
                    {upgrade.state !== 'current' && upgrade.state !== 'blocked' && <Command>forge upgrade --dry-run</Command>}
                  </>
                )}
                <h2>History</h2>
                <Table label="History" head={['When', 'What', 'FORGE']} rows={project.history.map((item) => [when(item.at), item.action, item.to])} />
                <h2>Remove from the workbench</h2>
                <div>{forgetting}</div>
              </section>
            </div>
          </>
        );
      }}
    </Await>
  );
}
