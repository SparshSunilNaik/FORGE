import { useState } from 'react';
import { useApi, type Check, type Operations, type Project } from './api.ts';
import { recordsOf } from './operations.tsx';
import { AddProject, concerns, type PageProps } from './projects.tsx';
import { Await, CapabilityPanel, Checks, Facts, Stage, Status, plural, when } from './parts.tsx';

export function Overview(props: PageProps) {
  const projects = useApi<{ projects: Project[] }>('/api/projects');
  return <Await from={projects}>{({ projects: all }) => (all.length ? <Workspace {...props} projects={all} /> : <FirstProject {...props} reload={projects.reload} />)}</Await>;
}

function Workspace({ catalog, session, projects }: PageProps & { projects: Project[] }) {
  const urgent = projects.filter((item) => concerns(item, catalog.version).length > 0);
  const readable = projects.filter((item) => item.capabilities);
  const [shownId, setShownId] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const shown = readable.find((item) => item.id === shownId) ?? readable[0];
  const select = (id: string) => setSelected((old) => (old === id ? undefined : id));
  return (
    <>
      <div className="split">
        <Stage catalog={catalog} ids={shown?.capabilities ?? []} places={shown !== undefined} selected={selected} onSelect={select} entrance>
          <h1>{urgent.length ? `${urgent.length} of ${plural(projects.length, 'project')} ${urgent.length === 1 ? 'needs' : 'need'} attention` : `${plural(projects.length, 'project')} registered`}</h1>
          {shown && (readable.length > 1
            ? <label className="shown">Showing <select value={shown.id} onChange={(event) => setShownId(event.target.value)}>{readable.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            : <p className="quiet">Showing <a href={`#/projects/${shown.id}`}>{shown.name}</a>, read from its files. <a href={`#/doctor/${shown.id}`}>Doctor</a> checks more.</p>)}
        </Stage>
        <aside className="inspector">
          {selected
            ? <CapabilityPanel catalog={catalog} id={selected} onSelect={setSelected} onClose={() => setSelected(undefined)} />
            : (
              <>
                <section className="panel">
                  <h2>Workspace</h2>
                  <Facts>{[
                    ['Projects', <a href="#/projects">{projects.length}</a>], ['Blueprints', <a href="#/blueprints">{catalog.blueprints.length}</a>], ['Capabilities', <a href="#/capabilities">{catalog.capabilities.length}</a>],
                    ['SDK packages', <a href="#/capabilities/packages">{catalog.packages.length}</a>], ['FORGE', session.version], ['Node.js', session.node], ['System', session.platform],
                  ]}</Facts>
                </section>
                <section className="panel">
                  <h2>Start something</h2>
                  <a className="button primary" href="#/create">Create an application</a>
                  <a className="button" href="#/projects">Register a project</a>
                  {shown && <a className="button" href={`#/operations/${shown.id}`}>See what {shown.name} is doing</a>}
                  {shown && <a className="button" href={`#/doctor/${shown.id}`}>Check {shown.name}</a>}
                </section>
              </>
            )}
        </aside>
      </div>
      <div className="deck three">
        <section>
          <h2>Projects</h2>
          <ul className="rows">
            {[...urgent, ...projects.filter((item) => !urgent.includes(item))].map((item) => (
              <li key={item.id}>
                <a href={`#/projects/${item.id}`}>{item.name}</a>
                <span className="quiet">{item.blueprint ? catalog.blueprints.find((other) => other.id === item.blueprint)?.title ?? item.blueprint : item.problem ? '' : 'Adopted project'} {item.appVersion}</span>
                {concerns(item, catalog.version).map((text) => <p key={text} className="concern">{text}</p>)}
              </li>
            ))}
          </ul>
        </section>
        <Recent projects={projects} />
        <Computer />
      </div>
    </>
  );
}

/** Only of applications the person connected: looking for others would run their code. */
function Recent({ projects }: { projects: Project[] }) {
  const connected = projects.find((item) => item.connected);
  const operations = useApi<Operations>(connected && `/api/projects/${connected.id}/operations`, 10_000);
  return (
    <section>
      <h2>Recent operations</h2>
      {!connected && <><p className="quiet">Nothing to show until you connect a running application. The workbench then lists its runs, approvals and audited actions here.</p><a className="button" href="#/operations">Connect an application</a></>}
      {connected && (
        <Await from={operations}>
          {(now) => {
            if (now.state !== 'connected') return <p className="quiet">{connected.name} is not running.</p>;
            const records = recordsOf(now.sources).filter((item) => item.kind !== 'jobs').slice(0, 6);
            return records.length === 0 ? <p className="quiet">{connected.name} has done nothing yet.</p> : (
              <ul className="rows">
                {records.map((item) => <li key={item.id}><a href={`#/operations/${connected.id}/${item.kind}/${item.id}`}>{item.title}</a><span className="quiet"><Status>{item.status}</Status> {when(item.at)}</span></li>)}
              </ul>
            );
          }}
        </Await>
      )}
    </section>
  );
}

function Computer() {
  const environment = useApi<{ checks: Check[] }>('/api/environment');
  return <section><h2>This computer</h2><Await from={environment}>{({ checks }) => <Checks checks={checks} />}</Await></section>;
}

/** Nothing is registered: choose a blueprint, and see at once what it would be made of. */
function FirstProject({ catalog, say, reload }: PageProps & { reload: () => Promise<void> }) {
  const [chosen, setChosen] = useState(catalog.blueprints[0]!.id);
  const [selected, setSelected] = useState<string>();
  const blueprint = catalog.blueprints.find((item) => item.id === chosen)!;
  return (
    <>
      <div className="split">
        <Stage catalog={catalog} ids={blueprint.capabilities} places selected={selected} onSelect={(id) => setSelected((old) => (old === id ? undefined : id))} entrance building>
          <h1>No projects yet</h1>
          <p className="lead">Pick a blueprint and see what it is made of. Dashed places are parts that you can add.</p>
        </Stage>
        <aside className="inspector">
          {selected ? <CapabilityPanel catalog={catalog} id={selected} onSelect={setSelected} onClose={() => setSelected(undefined)} /> : (
            <section className="panel">
              <h2>Create your first application</h2>
              <div className="choices" role="group" aria-label="Blueprint">
                {catalog.blueprints.map((item) => <button key={item.id} aria-pressed={item.id === chosen} onClick={() => setChosen(item.id)}><strong>{item.title}</strong><span>{item.description}</span></button>)}
              </div>
              <a className="button primary" href={`#/create/${chosen}`}>Create from {blueprint.title}</a>
            </section>
          )}
        </aside>
      </div>
      <div className="deck two">
        <section><h2>Register a project you have</h2><AddProject say={say} done={reload} /></section>
        <Computer />
      </div>
    </>
  );
}
