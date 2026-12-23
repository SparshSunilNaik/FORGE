import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, call, useApi, type Check, type CheckRun, type Project } from './api.ts';
import { WithProject } from './operations.tsx';
import type { PageProps } from './projects.tsx';
import { Await, Checks, Gauge, GroupedChecks, Mark, Problem, took, verdict, when } from './parts.tsx';

function RunChecks({ project, kind, button, explain }: { project: Project; kind: 'doctor' | 'release'; button: string; explain: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const state = useApi<{ run: CheckRun | null; plan?: Check[] }>(`/api/projects/${project.id}/checks/${kind}`, busy ? 700 : undefined);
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
    <Await from={state}>
      {({ plan }) => {
        const checks = run?.checks ?? plan ?? [];
        const mood = !run ? 'not-run' : run.state === 'running' ? 'running' : run.problem || run.ready === false || run.checks.some((item) => item.state === 'failed') ? 'failed' : run.checks.some((item) => item.state === 'advice') ? 'advice' : 'passed';
        return (
          <section className="instrument">
            <div className={`reading ${mood}`}>
              <div>
                <p role="status" className="verdict">{run ? verdict(run) : 'Not run since the workbench started'}</p>
                <p className="quiet">{run?.finishedAt ? <>{when(run.finishedAt)}, took {took(Date.parse(run.finishedAt) - Date.parse(run.startedAt))}</> : explain}</p>
              </div>
              <button className="primary" disabled={busy} onClick={() => void start()}>{button}</button>
              {checks.length > 0 && <Gauge checks={checks} />}
            </div>
            {error && <Problem error={error} />}
            {run?.finishedAt && <p className="quiet">{explain}</p>}
            {checks.length > 0 && (run?.finishedAt ? <GroupedChecks checks={checks} kind={kind} /> : <Checks checks={checks} kind={kind} />)}
          </section>
        );
      }}
    </Await>
  );
}

export function Doctor({ rest }: PageProps) {
  const environment = useApi<{ checks: Check[] }>('/api/environment');
  return (
    <div className="page">
      <WithProject rest={rest} page="doctor">
        {(project, picker) => (
          <>
            <div className="page-head"><h1>Doctor</h1>{picker}</div>
            <p className="lead">Finds out whether a project is healthy, and says what to do if it is not. It changes nothing.</p>
            <RunChecks key={project.id} project={project} kind="doctor" button="Run diagnostics" explain="Looks at files, packages, settings, database and backups. To read the settings, it runs the project’s own describe.ts." />
          </>
        )}
      </WithProject>
      <section className="instrument">
        <h2>This computer</h2>
        <p className="quiet">What FORGE needs to work here.</p>
        <Await from={environment}>{({ checks }) => <Checks checks={checks} kind="doctor" />}</Await>
      </section>
      <Legend states={['passed', 'advice', 'failed', 'skipped']} />
    </div>
  );
}

const LEGEND: Array<[Check['state'], ReactNode]> = [
  ['passed', 'It ran and found nothing wrong.'], ['advice', 'It works, but have a look. A warning does not stop a release.'], ['failed', 'It found a problem that you should fix.'],
  ['skipped', 'It had nothing to look at.'], ['not-run', 'It has not run, so nothing is known.'], ['unsupported', 'The project has no script for it.'],
];

function Legend({ states }: { states: Array<Check['state']> }) {
  return <section className="key"><h2>What the results mean</h2><ul>{LEGEND.filter(([state]) => states.includes(state)).map(([state, text]) => <li key={state}><Mark state={state} /><span>{text}</span></li>)}</ul></section>;
}

export function Releases({ rest, catalog }: PageProps) {
  return (
    <div className="page">
      <WithProject rest={rest} page="releases">
        {(project, picker) => (
          <>
            <div className="page-head"><h1>Releases</h1>{picker}</div>
            <p className="lead">{project.name} {project.appVersion}, built with FORGE {project.forgeVersion}. {project.forgeVersion === catalog.version ? '' : <a href={`#/projects/${project.id}`}>See what an upgrade would change</a>} </p>
            <ol className="how three">
              <li><strong>Run the checks</strong><p>They build and test {project.name} and look for secrets.</p></li>
              <li><strong>Fix what failed</strong><p>Each result says what to do. Then run the checks again.</p></li>
              <li><strong>Release it yourself</strong><p>FORGE never tags, uploads or publishes your project.</p></li>
            </ol>
            <RunChecks key={project.id} project={project} kind="release" button="Run release checks" explain="This runs the project’s own code: type check, tests, build, and one start with a temporary data folder. It can take a few minutes." />
            <Legend states={LEGEND.map(([state]) => state)} />
            <p className="quiet">A project is called ready only when every check ran and none failed.</p>
          </>
        )}
      </WithProject>
    </div>
  );
}
