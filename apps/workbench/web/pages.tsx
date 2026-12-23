import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, call, useApi, type Approval, type AuditEvent, type Catalog, type Check, type CheckRun, type Job, type Operations, type Part, type Project, type ProjectDetail, type Run, type Session } from './api.ts';
import { Await, Checks, Command, Field, Problem, Section, Status, foundationsOf, plural, verdict, when } from './parts.tsx';

export interface PageProps { catalog: Catalog; session: Session; say: (message: string) => void; rest: string[] }

/** What a person should look at, in the order of urgency. */
export function concerns(project: Project, version: string): string[] {
  if (project.problem) return [project.problem];
  return [
    ...(project.interrupted ? [`"${project.interrupted}" was interrupted. Run "forge upgrade --recover" in the project.`] : []),
    ...(project.forgeVersion !== version ? [`Uses FORGE ${project.forgeVersion}. This is ${version}.`] : []),
  ];
}

function AddProject({ say, done }: { say: PageProps['say']; done: () => Promise<void> }) {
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
      <Field label="Project folder" value={path} onChange={(event) => setPath(event.target.value)} required spellCheck={false} autoComplete="off" placeholder="/full/path/to/project" help="The workbench only knows the projects you register here. It never searches your disk, and it runs a project’s code only for checks and operations. Register only projects you trust." />
      <button className="primary">Register project</button>
      {error && <Problem error={error} />}
    </form>
  );
}

function ProjectRow({ project, catalog }: { project: Project; catalog: Catalog }) {
  const list = concerns(project, catalog.version);
  return (
    <article className="project">
      <div>
        <h2><a href={`#/projects/${project.id}`}>{project.name}</a></h2>
        <p className="mono quiet">{project.path}</p>
        {list.map((text) => <p key={text}><Status tone={project.problem ? 'bad' : 'wait'}>{text}</Status></p>)}
        {!project.problem && (
          <p className="quiet">
            Version {project.appVersion}{project.blueprint ? `, from the blueprint ${project.blueprint}` : ', adopted with forge init'}.
            {project.changed?.length ? ` You changed ${plural(project.changed.length, 'file')} that FORGE maintains.` : ''}
          </p>
        )}
      </div>
      {project.capabilities && <Section catalog={catalog.capabilities} ids={project.capabilities} label={`Capabilities of ${project.name}`} />}
    </article>
  );
}

export function Overview({ catalog, session, say }: PageProps) {
  const projects = useApi<{ projects: Project[] }>('/api/projects');
  const environment = useApi<{ checks: Check[] }>('/api/environment');
  const broken = environment.data?.checks.filter((item) => item.status === 'fail') ?? [];
  return (
    <Await from={projects}>
      {({ projects: all }) => {
        const urgent = all.filter((item) => concerns(item, catalog.version).length > 0);
        return (
          <>
            <h1>{all.length === 0 ? 'No projects yet' : urgent.length ? `${urgent.length} of ${plural(all.length, 'project')} ${urgent.length === 1 ? 'needs' : 'need'} attention` : `${plural(all.length, 'project')}, all in order`}</h1>
            {broken.length > 0 && <section><h2>This computer</h2><Checks checks={broken} /></section>}
            {all.length === 0 ? (
              <section>
                <p>Create a project on the command line, then register its folder here.</p>
                <Command>forge create my-agent --blueprint agent-harness</Command>
                <AddProject say={say} done={projects.reload} />
              </section>
            ) : (
              <section className="projects" aria-label="Projects">{[...urgent, ...all.filter((item) => !urgent.includes(item))].map((item) => <ProjectRow key={item.id} project={item} catalog={catalog} />)}</section>
            )}
            <p className="mono quiet facts">FORGE {session.version}, Node.js {session.node}, {session.platform}</p>
          </>
        );
      }}
    </Await>
  );
}

export function Projects(props: PageProps) {
  const [id] = props.rest;
  return id ? <ProjectPage key={id} id={id} {...props} /> : <ProjectList {...props} />;
}

function ProjectList({ catalog, say }: PageProps) {
  const projects = useApi<{ projects: Project[] }>('/api/projects');
  return (
    <>
      <h1>Projects</h1>
      <AddProject say={say} done={projects.reload} />
      <Await from={projects}>
        {({ projects: all }) => (all.length === 0 ? <p>No project is registered.</p> : <section className="projects" aria-label="Registered projects">{all.map((item) => <ProjectRow key={item.id} project={item} catalog={catalog} />)}</section>)}
      </Await>
    </>
  );
}

const UPGRADE = {
  current: ['good', 'Up to date'], ready: ['wait', 'An upgrade is ready'], conflict: ['bad', 'An upgrade needs your decision'], blocked: ['bad', 'This project cannot be upgraded'],
} as const;

function ProjectPage({ id, catalog, say }: PageProps & { id: string }) {
  const detail = useApi<ProjectDetail>(`/api/projects/${id}`);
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
      {(project) => (
        <>
          <h1>{project.name}</h1>
          <p className="mono quiet">{project.path}</p>
          {project.problem && <Problem error={{ message: project.problem, hint: 'Repair the project, or forget it if it moved.' }} />}
          {project.capabilities && (
            <div className="columns">
              <section>
                <h2>Built from</h2>
                <Section catalog={catalog.capabilities} ids={project.capabilities} label="Capabilities" />
              </section>
              {project.upgrade && (
                <section>
                  <h2>Upgrade</h2>
                  <p><Status tone={UPGRADE[project.upgrade.state][0]}>{UPGRADE[project.upgrade.state][1]}</Status></p>
                  <p>{project.upgrade.state === 'current' ? `The project uses FORGE ${project.upgrade.from}, like this workbench.` : project.upgrade.problem ?? `From FORGE ${project.upgrade.from} to ${project.upgrade.to}.`}</p>
                  {project.upgrade.changes.length > 0 && (
                    <details>
                      <summary>{plural(project.upgrade.changes.length, 'file')} would change</summary>
                      <ul className="plain mono">{project.upgrade.changes.map((change) => <li key={change.path}><Status tone={change.kind === 'conflict' ? 'bad' : ''}>{change.kind}</Status> {change.path}</li>)}</ul>
                    </details>
                  )}
                  {project.upgrade.state !== 'current' && project.upgrade.state !== 'blocked' && <Command>forge upgrade --dry-run</Command>}
                </section>
              )}
            </div>
          )}
          {project.files.length > 0 && (
            <section>
              <h2>Files from FORGE</h2>
              <p>{project.changed?.length ? 'You changed these files that FORGE maintains. An upgrade merges your changes, or stops and asks.' : 'You changed none of the files that FORGE maintains, so an upgrade can replace them.'}</p>
              {project.changed?.length ? <ul className="plain mono">{project.changed.map((path) => <li key={path}>{path}</li>)}</ul> : null}
              <details>
                <summary>All {project.files.length} files</summary>
                <Table head={['File', 'Maintained by', 'State']} rows={project.files.map((file) => [<code>{file.path}</code>, file.owner === 'you' ? 'You' : 'FORGE', file.owner === 'you' ? '' : file.state])} label="Files from FORGE" />
              </details>
            </section>
          )}
          {project.history.length > 0 && (
            <section>
              <h2>History</h2>
              <Table head={['When', 'What', 'FORGE']} rows={project.history.map((item) => [when(item.at), item.action, <code>{item.to}</code>])} label="History" />
            </section>
          )}
          <section>
            <button onClick={() => void forget()}>Forget this project</button>
            <p className="quiet">Removes it from the workbench only. Its files stay as they are.</p>
          </section>
        </>
      )}
    </Await>
  );
}

function Table({ head, rows, label }: { head: string[]; rows: ReactNode[][]; label: string }) {
  return (
    <div className="table" role="region" aria-label={label} tabIndex={0}>
      <table>
        <thead><tr>{head.map((text) => <th key={text} scope="col">{text}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function Blueprints({ catalog }: PageProps) {
  return (
    <>
      <h1>Blueprints</h1>
      <p className="lead">Each one creates a complete application that runs without FORGE. The code is yours from the start.</p>
      {catalog.blueprints.map((item) => (
        <article key={item.id} className="blueprint">
          <div>
            <h2>{item.title}</h2>
            <p>{item.description}</p>
            <Command>{`forge create my-app --blueprint ${item.id}`}</Command>
            <details>
              <summary>{plural(item.files.length, 'file')} of application code and documentation</summary>
              <ul className="plain mono">{item.files.map((file) => <li key={file}>{file}</li>)}</ul>
            </details>
          </div>
          <Section catalog={catalog.capabilities} ids={item.capabilities} label={`Capabilities of ${item.title}`} />
        </article>
      ))}
    </>
  );
}

export function Capabilities({ catalog, rest }: PageProps) {
  const chosen = catalog.capabilities.find((item) => item.id === rest[0]) ?? catalog.capabilities.find((item) => item.id === 'jobs')!;
  const under = [...foundationsOf(catalog.capabilities, chosen.id)].map((id) => catalog.capabilities.find((item) => item.id === id)!.title);
  return (
    <>
      <h1>Capabilities</h1>
      <p className="lead">A capability rests on the ones below it. Choose one to see what comes with it.</p>
      <Section catalog={catalog.capabilities} ids={catalog.capabilities.map((item) => item.id)} selected={chosen.id} onSelect={(id) => (location.hash = `#/capabilities/${id}`)} label="All capabilities" />
      <section aria-live="polite">
        <h2>{chosen.title}</h2>
        <p className="lead">{chosen.description}</p>
        <dl>
          <dt>Rests on</dt><dd>{under.length ? under.join(', ') : 'Nothing. Every project has it.'}</dd>
          <dt>Files</dt><dd className="mono">{chosen.files.map((file) => <div key={file.path}>{file.path}{file.owner === 'you' && <span className="quiet"> (yours once created)</span>}</div>)}</dd>
          <dt>Packages</dt><dd className="mono">{chosen.packages.join(', ')}</dd>
        </dl>
        {chosen.id !== 'foundation' && <Command>{`forge add ${chosen.id}`}</Command>}
      </section>
    </>
  );
}

/** Lets a person pick one of the registered projects, and keeps the choice in the address. */
function Picker({ projects, chosen, page }: { projects: Project[]; chosen: Project; page: string }) {
  return (
    <div className="field picker">
      <label htmlFor="project">Project</label>
      <select id="project" value={chosen.id} onChange={(event) => (location.hash = `#/${page}/${event.target.value}`)}>
        {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </div>
  );
}

function WithProject({ rest, page, children }: { rest: string[]; page: string; children: (project: Project) => ReactNode }) {
  const projects = useApi<{ projects: Project[] }>('/api/projects');
  return (
    <Await from={projects}>
      {({ projects: all }) => {
        const usable = all.filter((item) => !item.problem);
        const chosen = usable.find((item) => item.id === rest[0]) ?? usable[0];
        if (!chosen) return <p>Register a project first, on the page <a href="#/projects">Projects</a>.</p>;
        return <><Picker projects={usable} chosen={chosen} page={page} />{children(chosen)}</>;
      }}
    </Await>
  );
}

export function OperationsPage({ rest, say }: PageProps) {
  return (
    <>
      <h1>Operations</h1>
      <WithProject rest={rest} page="operations">{(project) => <Live key={project.id} project={project} say={say} />}</WithProject>
    </>
  );
}

const TONES: Record<string, 'good' | 'bad' | 'wait'> = {
  succeeded: 'good', executed: 'good', success: 'good', approved: 'good', failed: 'bad', failure: 'bad', denied: 'bad', dead: 'bad', interrupted: 'bad', expired: 'bad', waiting: 'wait', pending: 'wait',
};
const tone = (word: string) => <Status tone={TONES[word] ?? ''}>{word}</Status>;

function Live({ project, say }: { project: Project; say: PageProps['say'] }) {
  const operations = useApi<Operations>(`/api/projects/${project.id}/operations`, 5000);
  const [token, setToken] = useState('');
  const [error, setError] = useState<ApiError>();
  const [trace, setTrace] = useState<string>();
  const connect = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await call(`/api/projects/${project.id}/connection`, 'POST', { token });
      setToken('');
      setError(undefined);
      say('Connected.');
      await operations.reload();
    } catch (problem) {
      setError(problem as ApiError);
    }
  };
  const disconnect = async () => {
    await call(`/api/projects/${project.id}/connection`, 'DELETE').catch((problem: Error) => say(problem.message));
    await operations.reload();
  };
  return (
    <Await from={operations}>
      {(now) => {
        if (now.state === 'stopped') return <><p>{project.name} is not running. Start it in its folder:</p><Command>npm start</Command></>;
        if (now.state === 'locked') return <p>{project.name} is running, but it has no address on this computer that the workbench could ask.</p>;
        if (now.state === 'connect') {
          return (
            <section>
              <p>{project.name} is running at <a href={now.url} target="_blank" rel="noreferrer">{now.url}</a>. To show its runs, approvals, jobs and audit log here, give the workbench a token. An auditor can read and cannot change anything. Create one in the project folder:</p>
              <Command>npm run --silent admin -- create-token workbench --role auditor</Command>
              <form className="inline" onSubmit={(event) => void connect(event)}>
                <Field label="Token" type="password" value={token} onChange={(event) => setToken(event.target.value)} required autoComplete="off" help="Kept in memory until the workbench stops. It is never written to disk, and is sent only to this application." />
                <button className="primary">Connect</button>
                {error && <Problem error={error} />}
              </form>
            </section>
          );
        }
        if (now.state !== 'connected') return null;
        const { runs, approvals, jobs, audit } = now.sources;
        const mine = <T extends { correlationId: string }>(list: T[]) => (trace ? list.filter((item) => item.correlationId === trace) : list);
        const follow = (id: string) => <button className="small" onClick={() => setTrace(id)} aria-label={`Trace ${id}`}>Trace</button>;
        return (
          <>
            <div className="bar">
              {trace ? <p>Everything that belongs to one request: <code>{trace}</code></p> : <p>Connected to <a href={now.url} target="_blank" rel="noreferrer">{now.url}</a>. Decide approvals there, signed in as a person.</p>}
              {trace ? <button onClick={() => setTrace(undefined)}>Show everything</button> : <button onClick={() => void disconnect()}>Disconnect</button>}
            </div>
            <Source title="Runs" part={runs} none="No runs." rows={(data) => mine<Run>(data.runs).map((item) => [tone(item.status), <span className="goal">{item.goal}</span>, plural(item.steps, 'step'), when(item.createdAt), follow(item.correlationId)])} head={['Status', 'Goal', 'Progress', 'Started', 'Request']} />
            <Source title="Approvals" part={approvals} none="No approvals." rows={(data) => mine<Approval>(data.approvals).map((item) => [tone(item.status), <code>{item.action}</code>, item.risk, when(item.createdAt), follow(item.correlationId)])} head={['Status', 'Action', 'Risk', 'Asked', 'Request']} />
            <Source title="Jobs" part={jobs} none="No jobs." rows={(data) => mine<Job>(data.jobs).map((item) => [tone(item.status), <code>{item.type}</code>, `${item.attempts} of ${item.maxAttempts}`, when(item.createdAt), follow(item.correlationId)])} head={['Status', 'Type', 'Attempts', 'Created', 'Request']} />
            <Source title="Audit log" part={audit} none="No events." rows={(data) => mine<AuditEvent>(data.events).map((item) => [tone(item.outcome), <code>{item.action}</code>, <code>{item.actor.id}</code>, when(item.at), follow(item.correlationId)])} head={['Outcome', 'Action', 'Who', 'When', 'Request']} />
            <p className="quiet">Shows the latest 50 of each.</p>
          </>
        );
      }}
    </Await>
  );
}

function Source<T>({ title, part, none, head, rows }: { title: string; part: Part<T>; none: string; head: string[]; rows: (data: T) => ReactNode[][] }) {
  const list = 'data' in part ? rows(part.data) : [];
  return (
    <section>
      <h2>{title}</h2>
      {'problem' in part ? <p className="quiet">{part.problem}</p> : list.length ? <Table head={head} rows={list} label={title} /> : <p className="quiet">{none}</p>}
    </section>
  );
}

function RunChecks({ project, kind, button, explain }: { project: Project; kind: 'doctor' | 'release'; button: string; explain: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const state = useApi<{ run: CheckRun | null }>(`/api/projects/${project.id}/checks/${kind}`, busy ? 700 : undefined);
  const run = state.data?.run ?? null;
  useEffect(() => setBusy(run?.state === 'running'), [run?.state]);
  const start = async () => {
    try {
      await call(`/api/projects/${project.id}/checks/${kind}`, 'POST', undefined);
      setError(undefined);
      await state.reload();
    } catch (problem) {
      setError(problem as ApiError);
    }
  };
  return (
    <section>
      <div className="bar">
        <p>{explain}</p>
        <button className="primary" disabled={busy} onClick={() => void start()}>{button}</button>
      </div>
      {error && <Problem error={error} />}
      <Await from={state}>
        {() => (
          <>
            <p role="status" className="verdict">{run ? verdict(run) : 'Not run since the workbench started.'}{run?.finishedAt && <span className="quiet"> {when(run.finishedAt)}</span>}</p>
            {run && <Checks checks={run.checks} />}
          </>
        )}
      </Await>
    </section>
  );
}

export function Doctor({ rest }: PageProps) {
  const environment = useApi<{ checks: Check[] }>('/api/environment');
  return (
    <>
      <h1>Doctor</h1>
      <section>
        <h2>This computer</h2>
        <Await from={environment}>{({ checks }) => <Checks checks={checks} />}</Await>
      </section>
      <section>
        <h2>One project</h2>
        <WithProject rest={rest} page="doctor">
          {(project) => <RunChecks key={project.id} project={project} kind="doctor" button="Check project" explain="Looks at its files, dependencies, configuration, database and backups. Changes nothing." />}
        </WithProject>
      </section>
    </>
  );
}

export function Releases({ rest, catalog }: PageProps) {
  return (
    <>
      <h1>Releases</h1>
      <p className="lead">Checks whether a project is ready to release. FORGE never tags, publishes or pushes: that stays with you.</p>
      <WithProject rest={rest} page="releases">
        {(project) => (
          <>
            <p>{project.name} {project.appVersion}, built with FORGE {project.forgeVersion}. {project.forgeVersion === catalog.version ? '' : <a href={`#/projects/${project.id}`}>See what an upgrade would change</a>}</p>
            <RunChecks key={project.id} project={project} kind="release" button="Run release checks" explain="Builds and tests the project, starts it once with a temporary data folder, and looks for secrets and known vulnerabilities. This can take a few minutes." />
          </>
        )}
      </WithProject>
    </>
  );
}
