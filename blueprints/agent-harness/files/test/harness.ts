import type { TestContext } from 'node:test';
import { Approvals } from '@forge-foundation/approvals';
import { Auth } from '@forge-foundation/auth';
import { Http } from '@forge-foundation/http';
import { FixtureProvider, modelsCapability, type FixtureScript } from '@forge-foundation/models';
import { onCleanup, tempDir, waitFor } from '@forge-foundation/testing';
import type { Run, RunCall, RunStatus } from '../src/agent.ts';
import { buildApp } from '../src/app.ts';
import { loadSettings } from '../src/forge/index.ts';

export type RunDetail = Run & { calls: RunCall[]; messages: Array<{ role: string; content: string }> };

/** The real application on a free port, with a scripted model in place of Ollama. */
export async function start(t: TestContext, script: FixtureScript, options: { dataDir?: string; settings?: Record<string, unknown>; delayMs?: number } = {}) {
  const dataDir = options.dataDir ?? tempDir(t);
  const settings = loadSettings({ app: { dataDir }, http: { port: 0 }, logging: { level: 'error' }, models: { model: 'fixture' }, jobs: { drainSeconds: 0 }, ...options.settings }).value;
  const provider = new FixtureProvider(script, options.delayMs === undefined ? {} : { delayMs: options.delayMs });
  const app = buildApp(settings, { models: modelsCapability({ provider }) });
  await app.start();
  onCleanup(t, () => app.stop());
  const { url } = app.get(Http);

  /** A caller with an API token for the given roles. */
  const as = async (...roles: string[]) => {
    const { token, info } = await app.get(Auth).createToken({ name: roles.join('-'), kind: 'user', roles });
    const call = (path: string, method = 'GET', body?: unknown) =>
      fetch(url + path, { method, headers: { authorization: `Bearer ${token.reveal()}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const json = async <T>(path: string, method?: string, body?: unknown) => (await (await call(path, method, body)).json()) as T;
    const run = (goal: string, extra: object = {}) => json<Run>('/api/runs', 'POST', { goal, ...extra });
    const until = (id: string, ...statuses: RunStatus[]) =>
      waitFor(async () => {
        const detail = await json<RunDetail>(`/api/runs/${id}`);
        return statuses.includes(detail.status) && detail;
      }, { what: `run to be ${statuses.join(' or ')}` });
    return { id: info.principalId, tokenId: info.id, call, json, run, until };
  };
  const pending = () => waitFor(async () => (await app.get(Approvals).list({ status: 'pending' }))[0], { what: 'an approval request' });
  return { app, url, dataDir, provider, as, pending };
}
