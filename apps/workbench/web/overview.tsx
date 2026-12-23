import { useState } from 'react';
import { useApi, type Check, type Operations, type Project } from './api.ts';
import { Welcome } from './intro.tsx';
import { recordsOf } from './operations.tsx';
import { concerns, kindOf, type PageProps } from './projects.tsx';
import { Await, CapabilityPanel, Checks, Stage, Status, plural, when } from './parts.tsx';

export function Overview(props: PageProps) {
  const projects = useApi<{ projects: Project[] }>('/api/projects');
  return <Await from={projects}>{({ projects: all }) => <Home {...props} projects={all} />}</Await>;
}

function Home({ catalog, session, projects, help }: PageProps & { projects: Project[] }) {
  const readable = projects.filter((item) => item.capabilities);
  const [shownId, setShownId] = useState<string>();
  const [selected, setSelected] = useState<string>();
  // Without a project, the drawing shows what a blueprint would make.
  const project = readable.find((item) => item.id === shownId) ?? readable[0];
  const example = project ? undefined : catalog.blueprints.find((item) => item.id === shownId) ?? catalog.blueprints[0]!;
  const ids = project?.capabilities ?? example!.capabilities;
  const choices = project ? readable.map((item) => [item.id, item.name]) : catalog.blueprints.map((item) => [item.id, item.title]);
  return (
    <>
      <Welcome />
      <div className="split">
        <Stage catalog={catalog} ids={ids} places selected={selected} onSelect={(id) => setSelected((old) => (old === id ? undefined : id))} entrance>
          <h1>Build AI applications on your own computer</h1>
          <p className="lead">FORGE makes complete applications from tested parts. The code is yours.</p>
        </Stage>
        <aside className="inspector">
          {selected ? <CapabilityPanel catalog={catalog} id={selected} onSelect={setSelected} onClose={() => setSelected(undefined)} /> : (
            <>
              <section className="panel">
                <h2>What do you want to do?</h2>
                <ul className="doors">
                  <li><a className="first" href="#/create"><strong>Create an application</strong><span>In four steps, with a preview.</span></a></li>
                  <li><a href={projects.length ? '#/projects' : '#/projects/add'}><strong>Open an existing project</strong><span>{projects.length ? `${plural(projects.length, 'project')} here, or add another.` : 'Add a folder that FORGE made.'}</span></a></li>
                  <li><a href="#/blueprints"><strong>Explore blueprints</strong><span>Compare {catalog.blueprints.length} kinds of application.</span></a></li>
                  <li><button onClick={help}><strong>Learn how FORGE works</strong><span>The idea in four short steps.</span></button></li>
                </ul>
              </section>
              <section className="panel">
                <h2>About the drawing</h2>
                {choices.length > 1 && <label className="shown">{project ? 'Project' : 'Example'} <select value={project?.id ?? example!.id} onChange={(event) => setShownId(event.target.value)}>{choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>}
                <p className="quiet">It shows {project ? project.name : 'what FORGE would make'}, taken apart. Each block is a part of the application and stands on the parts that it needs.</p>
                {project ? <a className="button" href={`#/projects/${project.id}`}>Open {project.name}</a> : <a className="button" href={`#/create/${example!.id}`}>Create this application</a>}
              </section>
            </>
          )}
        </aside>
      </div>
      <div className="deck three">
        <section>
          <h2>Your projects</h2>
          {projects.length === 0 && <p className="quiet">None yet. A project appears here when you create one, or add its folder.</p>}
          <ul className="rows">
            {projects.map((item) => (
              <li key={item.id}>
                <a href={`#/projects/${item.id}`}>{item.name}</a>
                <span className="quiet">{item.problem ? item.path : `${kindOf(item, catalog)}${item.appVersion ? `, version ${item.appVersion}` : ''}`}</span>
                {concerns(item, catalog.version).map((text) => <p key={text} className="concern">{text}</p>)}
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2>What you can build</h2>
          <ul className="rows">{catalog.blueprints.map((item) => <li key={item.id}><a href={`#/blueprints/${item.id}`}>{item.title}</a><span className="quiet">{item.guide.plain}</span></li>)}</ul>
        </section>
        {projects.length ? <Recent projects={projects} /> : <Computer />}
        <p className="workspace">FORGE {session.version} with {catalog.blueprints.length} blueprints, {catalog.capabilities.length} capabilities and {catalog.packages.length} packages. Node.js {session.node} on {session.platform}. <a href="#/doctor">Check this computer</a></p>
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
      <h2>Recent activity</h2>
      {!connected && <><p className="quiet">When one of your applications is running, connect to it to see here what it does and what waits for a person.</p><a className="button" href="#/operations">Connect an application</a></>}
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
  return <section><h2>Is this computer ready?</h2><Await from={environment}>{({ checks }) => <Checks checks={checks} />}</Await></section>;
}
