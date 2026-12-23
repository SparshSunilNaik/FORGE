import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, call, useApi, type Check, type CheckRun, type Project } from './api.ts';
import { WithProject } from './operations.tsx';
import type { PageProps } from './projects.tsx';
import { Await, Checks, Gauge, Mark, Problem, took, verdict, when } from './parts.tsx';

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
            {checks.length > 0 && <Checks checks={checks} />}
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
            <RunChecks key={project.id} project={project} kind="doctor" button="Check project" explain="Looks at files, dependencies, configuration, database and backups. It runs the project’s describe.ts and changes nothing." />
          </>
        )}
      </WithProject>
      <section className="instrument">
        <h2>This computer</h2>
        <Await from={environment}>{({ checks }) => <><Gauge checks={checks} /><Checks checks={checks} /></>}</Await>
      </section>
    </div>
  );
}

const LEGEND: Array<[Check['state'], ReactNode]> = [
  ['passed', 'It ran and found nothing wrong.'], ['advice', 'It ran. You may want to act, but it does not stop a release.'], ['failed', 'It ran and found a problem.'],
  ['skipped', 'It had nothing to look at.'], ['not-run', 'It has not run, so nothing is known.'], ['unsupported', 'The project has no script for it.'],
];

export function Releases({ rest, catalog }: PageProps) {
  return (
    <div className="page">
      <WithProject rest={rest} page="releases">
        {(project, picker) => (
          <>
            <div className="page-head"><h1>Releases</h1>{picker}</div>
            <p className="lead">{project.name} {project.appVersion}, built with FORGE {project.forgeVersion}. {project.forgeVersion === catalog.version ? '' : <a href={`#/projects/${project.id}`}>See what an upgrade would change</a>} Tagging and publishing stay with you.</p>
            <RunChecks key={project.id} project={project} kind="release" button="Run release checks" explain="Builds and tests the project, starts it once with a temporary data folder, and looks for secrets and known vulnerabilities. This can take a few minutes." />
            <details className="key"><summary>What the results mean</summary><ul>{LEGEND.map(([state, text]) => <li key={state}><Mark state={state} /><span>{text}</span></li>)}</ul><p>Only a project whose every check ran, with none failed, is called ready.</p></details>
          </>
        )}
      </WithProject>
    </div>
  );
}
