import { useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, call, useApi, type Approval, type AuditEvent, type Catalog, type Job, type Operations, type Project, type Run } from './api.ts';
import { Assembly } from './assembly.tsx';
import { eventTitle, statusMeaning, statusWord } from './explain.ts';
import { Glyph } from './glyphs.tsx';
import { Await, Command, Facts, Field, Problem, Status, plural, took, when } from './parts.tsx';
import type { PageProps } from './projects.tsx';

type Sources = Extract<Operations, { state: 'connected' }>['sources'];
export type Kind = keyof Sources;
interface Common { id: string; title: string; status: string; at: string; correlationId: string }
type Record_ = Common & ({ kind: 'runs'; data: Run } | { kind: 'approvals'; data: Approval } | { kind: 'jobs'; data: Job } | { kind: 'audit'; data: AuditEvent });
const TITLES: Record<Kind, [many: string, one: string]> = { runs: ['Runs', 'Run'], approvals: ['Approvals', 'Approval'], jobs: ['Jobs', 'Job'], audit: ['Audit log', 'Audit event'] };
const EMPTY: Record<Kind, string> = {
  runs: 'No runs yet. One appears when somebody gives the agent something to do, on its own page or through its API.', approvals: 'No approvals yet. One appears when a step is risky enough to need a person.',
  jobs: 'No background jobs yet. They appear when the application puts work into its queue.', audit: 'The audit log is empty. It fills as people and agents do things.',
};
const KINDS = Object.keys(TITLES) as Kind[];

/** Everything the application reported, latest first. */
export function recordsOf({ runs, approvals, jobs, audit }: Sources): Record_[] {
  const list = [
    ...('data' in runs ? runs.data.runs.map((data): Record_ => ({ kind: 'runs', id: data.id, title: data.goal, status: data.status, at: data.createdAt, correlationId: data.correlationId, data })) : []),
    ...('data' in approvals ? approvals.data.approvals.map((data): Record_ => ({ kind: 'approvals', id: data.id, title: eventTitle(data.action), status: data.status, at: data.createdAt, correlationId: data.correlationId, data })) : []),
    ...('data' in jobs ? jobs.data.jobs.map((data): Record_ => ({ kind: 'jobs', id: data.id, title: eventTitle(data.type), status: data.status, at: data.createdAt, correlationId: data.correlationId, data })) : []),
    ...('data' in audit ? audit.data.events.map((data): Record_ => ({ kind: 'audit', id: data.id, title: eventTitle(data.action), status: data.outcome, at: data.at, correlationId: data.correlationId, data })) : []),
  ];
  return list.sort((a, b) => b.at.localeCompare(a.at));
}

/** Lets a person pick one of the registered projects, and keeps the choice in the address. */
export function WithProject({ rest, page, children }: { rest: string[]; page: string; children: (project: Project, picker: ReactNode) => ReactNode }) {
  const projects = useApi<{ projects: Project[] }>('/api/projects');
  return (
    <Await from={projects}>
      {({ projects: all }) => {
        const usable = all.filter((item) => !item.problem);
        const chosen = usable.find((item) => item.id === rest[0]) ?? usable[0];
        if (!chosen) return <div className="blank"><p>There is no project to work with yet. Create one, or add the folder of one that you have.</p><div className="actions"><a className="button primary" href="#/create">Create an application</a><a className="button" href="#/projects/add">Add an existing project</a></div></div>;
        const picker = (
          <label className="picker"><span>Project</span>
            <select value={chosen.id} onChange={(event) => (location.hash = `#/${page}/${event.target.value}`)}>{usable.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          </label>
        );
        return children(chosen, picker);
      }}
    </Await>
  );
}

// Finding a running application asks its own code where it keeps its lock. That happens only after the person agreed, once per visit.
const allowed = new Set<string>();

// Where each kind of record comes from. Runs belong to the agent of the agent harness, the others to a capability.
const SOURCES: Array<[Kind, glyph: string, about: string, has: (project: Project) => boolean]> = [
  ['runs', 'tools', 'What the agent was asked to do, step by step', (project) => project.blueprint === 'agent-harness'],
  ['approvals', 'approvals', 'What waits for a person, and what they decided', (project) => project.capabilities?.includes('approvals') === true],
  ['jobs', 'jobs', 'Background work, its attempts and results', (project) => project.capabilities?.includes('jobs') === true],
  ['audit', 'audit', 'Who did what, and how it ended', (project) => project.capabilities?.includes('audit') === true],
];

/** The question or instruction before a connection, beside what the project could show after it. */
function Before({ project, catalog, children }: { project: Project; catalog: Catalog; children: ReactNode }) {
  return (
    <div className="before">
      <section className="blank">{children}</section>
      <section className="could" aria-label="What it can report">
        <div className="bay-view" aria-hidden="true"><Assembly small places catalog={catalog.capabilities} ids={project.capabilities ?? []} /></div>
        <ul>
          {SOURCES.map(([kind, glyph, about, has]) => {
            const there = has(project);
            return <li key={kind} className={there ? '' : 'without'}><Glyph id={glyph} /><div><strong>{TITLES[kind][0]}</strong><p>{there ? about : `${project.name} has none`}</p></div></li>;
          })}
        </ul>
      </section>
    </div>
  );
}

export function OperationsPage({ rest, say, catalog }: PageProps) {
  return (
    <div className="page">
      <WithProject rest={rest} page="operations">
        {(project, picker) => <Gate key={project.id} project={project} catalog={catalog} picker={picker} rest={rest} say={say} />}
      </WithProject>
    </div>
  );
}

function Gate({ project, catalog, picker, rest, say }: { project: Project; catalog: Catalog; picker: ReactNode; rest: string[]; say: PageProps['say'] }) {
  const [open, setOpen] = useState(project.connected === true || allowed.has(project.id));
  const head = <div className="page-head"><h1>Operations</h1>{picker}</div>;
  if (open) return <Live head={head} project={project} catalog={catalog} rest={rest} say={say} />;
  return (
    <>
      {head}
      <Before project={project} catalog={catalog}>
        <h2>See what {project.name} is doing</h2>
        <p>First the workbench has to find out whether it is running. For that, it runs the project’s own <code>src/forge/describe.ts</code>, which reads its configuration. It does so only when you ask.</p>
        <button className="primary" onClick={() => (allowed.add(project.id), setOpen(true))}>Check if it is running</button>
      </Before>
    </>
  );
}

function Live({ head, project, catalog, rest, say }: { head: ReactNode; project: Project; catalog: Catalog; rest: string[]; say: PageProps['say'] }) {
  const [following, setFollowing] = useState(true);
  const operations = useApi<Operations>(`/api/projects/${project.id}/operations`, following ? 5000 : undefined);
  const [token, setToken] = useState('');
  const [error, setError] = useState<ApiError>();
  const state = operations.data?.state;
  // Only a connected application is asked again and again. Asking about the others would run their code each time.
  if (state && following !== (state === 'connected')) setFollowing(state === 'connected');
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
    <>
      {head}
      <Await from={operations}>
        {(now) => {
          if (now.state === 'stopped') return <Before project={project} catalog={catalog}><h2>{project.name} is not running</h2><p>Operations shows a running application. Start it in a terminal, in its folder, and check again.</p><p className="mono quiet">{project.path}</p><Command>npm start</Command><button onClick={() => void operations.reload()}>Check again</button></Before>;
          if (now.state === 'locked') return <Before project={project} catalog={catalog}><h2>{project.name} is running out of reach</h2><p>It has no address on this computer that the workbench could ask.</p><button onClick={() => void operations.reload()}>Check again</button></Before>;
          if (now.state === 'connect') {
            return (
              <Before project={project} catalog={catalog}>
                <h2>{project.name} is running</h2>
                <p>It answers at <a href={now.url} target="_blank" rel="noreferrer">{now.url}</a>. To show its runs, approvals, jobs and audit log here, give the workbench a token. An auditor can read and cannot change anything. Create one in the project folder:</p>
                <Command>npm run --silent admin -- create-token workbench --role auditor</Command>
                <form className="inline" onSubmit={(event) => void connect(event)}>
                  <Field label="Token" type="password" value={token} onChange={(event) => setToken(event.target.value)} required help="Kept in memory until the workbench stops. It is never written to disk, and is sent only to this application." />
                  <button className="primary">Connect</button>
                  {error && <Problem error={error} />}
                </form>
              </Before>
            );
          }
          return now.state === 'connected' ? <Console project={project} url={now.url} sources={now.sources} rest={rest} disconnect={() => void disconnect()} /> : null;
        }}
      </Await>
    </>
  );
}

function Console({ project, url, sources, rest, disconnect }: { project: Project; url: string; sources: Sources; rest: string[]; disconnect: () => void }) {
  const kind = KINDS.find((item) => item === rest[1]) ?? 'runs';
  const [status, setStatus] = useState<string>();
  const [query, setQuery] = useState('');
  const [trace, setTrace] = useState<string>();
  const all = recordsOf(sources);
  const mine = trace ? all.filter((item) => item.correlationId === trace) : all.filter((item) => item.kind === kind);
  const words = query.trim().toLowerCase();
  const shown = mine.filter((item) => (!status || item.status === status) && (!words || `${item.title} ${JSON.stringify(item.data)}`.toLowerCase().includes(words)));
  const chosen = all.find((item) => item.id === rest[2]) ?? shown[0];
  const statuses = [...new Set(mine.map((item) => item.status))];
  const go = (nextKind: Kind, id = '') => void (location.hash = `#/operations/${project.id}/${nextKind}${id && `/${id}`}`);
  const part = sources[kind];
  return (
    <>
      <div className="meters" role="group" aria-label="Kind of record">
        {KINDS.map((item) => {
          const source = sources[item];
          const list = all.filter((other) => other.kind === item);
          const open = item === 'audit' ? 0 : list.filter((other) => ['waiting', 'pending', 'running', 'queued'].includes(other.status)).length;
          const bad = list.filter((other) => ['failed', 'failure', 'dead', 'interrupted', 'denied'].includes(other.status)).length;
          return (
            <button key={item} aria-pressed={!trace && item === kind} onClick={() => (setTrace(undefined), setStatus(undefined), go(item))}>
              <span>{TITLES[item][0]}</span>
              <strong>{'problem' in source ? 'Not available' : list.length}</strong>
              <small>{'problem' in source ? source.problem : [list.length >= 50 && 'Latest 50', open && `${open} open`, bad && `${bad} failed`].filter(Boolean).join(', ') || 'Nothing open'}</small>
            </button>
          );
        })}
      </div>
      <div className="bar">
        {trace
          ? <><p>Everything that belongs to one request: <code>{trace}</code></p><button onClick={() => (setTrace(undefined), setStatus(undefined))}>Back to all</button></>
          : <p>Connected to <a href={url} target="_blank" rel="noreferrer">{url}</a>. Decide approvals there, signed in as a person.</p>}
        <button onClick={disconnect}>Disconnect</button>
      </div>
      <div className="console">
        <section>
          <div className="filters">
            <label className="search"><span className="hidden">Filter</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter by any text" /></label>
            {statuses.length > 1 && <div className="toggles" role="group" aria-label="Status">{statuses.map((item) => <button key={item} aria-pressed={item === status} onClick={() => setStatus(item === status ? undefined : item)}>{statusWord(item)}</button>)}</div>}
          </div>
          {!trace && 'problem' in part ? <p className="quiet">{part.problem}</p> : shown.length === 0 ? <p className="quiet">{mine.length ? 'Nothing matches the filter.' : `${EMPTY[kind]}`}</p> : (
            <div className="table" role="region" aria-label={trace ? 'One request' : TITLES[kind][0]} tabIndex={0}>
              <table className="records">
                <thead><tr><th scope="col">Status</th>{trace && <th scope="col">Kind</th>}<th scope="col">{kind === 'runs' && !trace ? 'Goal' : 'What'}</th><th scope="col">Detail</th><th scope="col">When</th></tr></thead>
                <tbody>
                  {shown.map((item) => (
                    <tr key={item.id} className={item.id === chosen?.id ? 'on' : ''} onClick={() => go(item.kind, item.id)}>
                      <td><Status>{item.status}</Status></td>{trace && <td>{TITLES[item.kind][1]}</td>}
                      <td><button className="goal" aria-pressed={item.id === chosen?.id} onClick={(event) => (event.stopPropagation(), go(item.kind, item.id))}>{item.title}</button></td><td className="quiet">{inBrief(item)}</td><td>{when(item.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="quiet">Of each kind, the application reports its latest 50.</p>
        </section>
        <aside className="panel" aria-label="Record">
          {chosen ? <Detail item={chosen} url={url} onTrace={trace === chosen.correlationId ? undefined : () => (setStatus(undefined), setQuery(''), setTrace(chosen.correlationId))} /> : <p className="quiet">Choose a record to see what the application knows about it.</p>}
        </aside>
      </div>
    </>
  );
}

function inBrief(item: Record_): string {
  if (item.kind === 'runs') return plural(item.data.steps, 'step');
  if (item.kind === 'approvals') return `${item.data.risk} risk`;
  if (item.kind === 'jobs') return `Attempt ${item.data.attempts} of ${item.data.maxAttempts}`;
  return `By ${item.data.actor.kind}`;
}

const json = (value: unknown) => <pre tabIndex={0}>{JSON.stringify(value, null, 2)}</pre>;
const filled = (value: unknown) => value !== null && value !== undefined && !(typeof value === 'object' && Object.keys(value).length === 0);

function Detail({ item, url, onTrace }: { item: Record_; url: string; onTrace: (() => void) | undefined }) {
  const facts = ((): Array<[string, ReactNode] | false> => {
    if (item.kind === 'runs') {
      const { steps, model, finishedAt, createdAt, answer, error } = item.data;
      return [['Steps', steps], !!model && ['Model', model], ['Started', when(createdAt)], !!finishedAt && ['Took', took(Date.parse(finishedAt) - Date.parse(createdAt))], !!answer && ['Answer', <span className="answer">{answer}</span>], filled(error) && ['Error', typeof error === 'string' ? error : error && typeof error === 'object' && 'message' in error ? String(error.message) : json(error)]];
    }
    if (item.kind === 'approvals') {
      const { risk, resource, reason, requester, display, createdAt, expiresAt } = item.data;
      return [['Risk', risk], !!resource && ['Concerns', <code>{resource}</code>], !!reason && ['Reason', reason], ['Asked by', <code>{requester.id}</code>], ['Asked', when(createdAt)], ['Expires', when(expiresAt)], filled(display) && ['Exact input', json(display)]];
    }
    if (item.kind === 'jobs') {
      const { attempts, maxAttempts, createdAt, startedAt, finishedAt, payload, result } = item.data as Job & { result?: unknown };
      return [['Attempts', `${attempts} of ${maxAttempts}`], ['Created', when(createdAt)], !!startedAt && !!finishedAt && ['Took', took(Date.parse(finishedAt) - Date.parse(startedAt))], filled(payload) && ['Input', json(payload)], filled(result) && ['Result', json(result)]];
    }
    const { actor, resource, metadata, at } = item.data;
    return [['Who', <code>{actor.id}</code>], filled(resource) && ['Concerns', json(resource)], ['When', when(at)], filled(metadata) && ['Details', json(metadata)]];
  })();
  return (
    <>
      <p className="quiet">{TITLES[item.kind][1]}</p>
      <h2>{item.title}</h2>
      <p><Status>{item.status}</Status></p>
      {statusMeaning(item.status) && <p className="quiet">{statusMeaning(item.status)}</p>}
      {item.kind === 'approvals' && item.status === 'pending' && <a className="button primary" href={url} target="_blank" rel="noreferrer">Decide in the application</a>}
      <Facts>{facts}</Facts>
      {onTrace && <button onClick={onTrace} title="Runs, approvals, jobs and audit events that belong together">Show everything related</button>}
      <details className="more"><summary>Technical details</summary><Facts>{[
        ['Status', <code>{item.status}</code>], item.kind === 'runs' && filled(item.data.error) && ['Error', json(item.data.error)], item.kind === 'jobs' && ['Type', <code>{item.data.type}</code>], item.kind === 'approvals' && ['Action', <code>{item.data.action}</code>], item.kind === 'audit' && ['Event', <code>{item.data.action}</code>], ['Identifier', <code>{item.id}</code>], ['Request', <code>{item.correlationId}</code>],
      ]}</Facts></details>
    </>
  );
}
