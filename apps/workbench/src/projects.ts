import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { Agent, get, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { ForgeError, toSafeError } from '@forge-foundation/core';
import { isLocked, readInstanceInfo } from '@forge-foundation/lifecycle';
import {
  RELEASE_CHECKS, describeApp, environmentChecks, fileStates, pendingTransaction, planUpgrade, projectChecks, readManifest, releaseChecks, resolveCapabilities, writes, type Assets, type Check, type Manifest,
} from '@forge-foundation/project';
import { originOf } from './catalog.ts';
import type { Registration, Registry } from './registry.ts';

export interface ProjectSummary extends Registration {
  name: string;
  /** Why the project cannot be read. The other fields are then missing. */
  problem?: string;
  /** There is nothing at its path any more. */
  missing?: boolean;
  /** The latest doctor run since the workbench started. */
  doctor?: { at: string; failed: number; warnings: number };
  appVersion?: string;
  forgeVersion?: string;
  blueprint?: string | null;
  /** Every capability, with the ones that others brought along. */
  capabilities?: string[];
  /** Files that FORGE maintains and that were changed or deleted here. */
  changed?: string[];
  interrupted?: string | null;
  /** The workbench holds a token of the running application. */
  connected?: boolean;
}

export interface UpgradePreview {
  from: string;
  to: string;
  state: 'current' | 'ready' | 'conflict' | 'blocked';
  changes: Array<{ path: string; kind: string; reason: string }>;
  notes: string[];
  problem?: string;
}

export type CheckState = 'passed' | 'advice' | 'failed' | 'skipped' | 'not-run' | 'unsupported';
export interface CheckResult extends Omit<Check, 'status'> {
  state: CheckState;
  /** How long it took, where that was measured. */
  ms?: number;
}

export interface CheckRun {
  state: 'running' | 'finished';
  startedAt: string;
  finishedAt?: string;
  /** For a release this lists every check from the start, and those that did not run say so. */
  checks: CheckResult[];
  /** For a release: every check ran, and none of them stands in the way. */
  ready?: boolean;
  /** The run itself broke. */
  problem?: string;
}

/** A check that could not do its work fails on the command line. Here it also says why. */
export function stateOf({ status, message }: Pick<Check, 'status' | 'message'>): CheckState {
  if (status === 'fail') return message.startsWith('Not run,') ? 'not-run' : /^There is no "[^"]+" script in package\.json\.$/.test(message) ? 'unsupported' : 'failed';
  return ({ pass: 'passed', warn: 'advice', skip: 'skipped' } as const)[status];
}
const resultOf = ({ status, ...check }: Check): CheckResult => ({ ...check, state: stateOf({ status, message: check.message }) });
/** Whether this computer has what FORGE needs. */
export const computerChecks = async (): Promise<CheckResult[]> => (await environmentChecks()).map(resultOf);
const notRun = (): CheckResult[] => RELEASE_CHECKS.map(([id, title]) => ({ id, title, state: 'not-run', message: '' }));

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
const SOURCES = { runs: '/api/runs', approvals: '/api/approvals', jobs: '/api/jobs', audit: '/api/audit' } as const;
type Source = keyof typeof SOURCES;

export type Operations =
  | { state: 'stopped' | 'locked' | 'connect'; url?: string }
  | { state: 'connected'; url: string; sources: Record<Source, { data: unknown } | { problem: string }> };

/** Unlike fetch, this follows no redirect and uses no proxy, which could take the token elsewhere. */
async function askDirectly(url: string, token: string): Promise<{ status: number; body: unknown }> {
  const request = get(url, { agent: new Agent(), headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5_000) });
  request.on('error', () => undefined);
  const [response] = (await once(request, 'response')) as [IncomingMessage];
  let text = '';
  response.setEncoding('utf8');
  for await (const chunk of response) {
    text += chunk;
    if (text.length > 32 * 1024 * 1024) throw new Error('The answer is too long.');
  }
  try {
    return { status: response.statusCode!, body: JSON.parse(text) };
  } catch {
    return { status: response.statusCode!, body: undefined };
  }
}

/** Reads the registered projects, and runs their checks when asked. */
export class Projects {
  readonly #registry: Registry;
  readonly #assets: Assets;
  /** Tokens live here only, and are gone when the workbench stops. */
  readonly #tokens = new Map<string, string>();
  readonly #runs = new Map<string, CheckRun>();
  /** Where each application keeps its lock, once it has said so. Asking runs its code, so it is asked as rarely as possible. */
  readonly #locks = new Map<string, string>();

  constructor(registry: Registry, assets: Assets) {
    this.#registry = registry;
    this.#assets = assets;
  }

  list(): ProjectSummary[] {
    return this.#registry.list().map((item) => this.#summary(item));
  }

  #summary(item: Registration): ProjectSummary {
    try {
      const manifest = readManifest(item.path);
      const pkg = JSON.parse(readFileSync(join(item.path, 'package.json'), 'utf8')) as { version?: unknown };
      const run = this.#runs.get(`doctor:${item.id}`);
      const count = (state: CheckState) => run!.checks.filter((check) => check.state === state).length;
      return {
        ...item, name: manifest.name, ...(run?.finishedAt && !run.problem ? { doctor: { at: run.finishedAt, failed: count('failed'), warnings: count('advice') } } : {}), ...(typeof pkg.version === 'string' && pkg.version ? { appVersion: pkg.version } : {}), forgeVersion: manifest.forgeVersion, blueprint: manifest.blueprint?.id ?? null,
        capabilities: this.#capabilities(manifest), interrupted: pendingTransaction(item.path)?.action ?? null,
        connected: this.#tokens.has(item.id),
        changed: fileStates(item.path, manifest).filter((file) => file.owner === 'forge' && file.state !== 'unchanged').map((file) => file.path),
      };
    } catch (error) {
      return { ...item, name: item.path.split(/[\\/]/).at(-1)!, ...(existsSync(item.path) ? { problem: toSafeError(error).message } : { missing: true, problem: 'The folder is no longer there. It was moved, renamed or deleted.' }) };
    }
  }

  #capabilities(manifest: Manifest): string[] {
    try {
      return resolveCapabilities(this.#assets, manifest.capabilities).map((item) => item.id);
    } catch {
      return manifest.capabilities;
    }
  }

  detail(id: string) {
    const item = this.#registry.get(id);
    const summary = this.#summary(item);
    if (summary.problem !== undefined) return { ...summary, history: [], files: [], upgrade: null, manifest: null };
    const manifest = readManifest(item.path);
    const { formatVersion, envPrefix, blueprint, capabilities, requires, packageJson } = manifest;
    const packages = Object.entries(packageJson.dependencies).flatMap(([name, source]) => (name.startsWith('@forge-foundation/') ? [{ id: name.split('/')[1]!, version: /-(\d[^/]*)\.tgz$/.exec(source)?.[1] ?? source }] : []));
    return {
      ...summary, history: manifest.history.slice(-10).reverse(), upgrade: this.upgrade(id),
      files: fileStates(item.path, manifest).map((file) => ({ ...file, from: originOf(this.#assets, manifest.blueprint?.id ?? null, file.path) })),
      manifest: { formatVersion, envPrefix, blueprint, chosen: capabilities, node: requires.node, scripts: Object.keys(packageJson.scripts), packages },
    };
  }

  /** What "forge upgrade" would do. Writes nothing. */
  upgrade(id: string): UpgradePreview {
    const { path } = this.#registry.get(id);
    const from = readManifest(path).forgeVersion;
    const to = this.#assets.version;
    try {
      const plan = planUpgrade(this.#assets, path);
      const changes = plan.changes.filter((change) => change.kind !== 'keep').map(({ path: file, kind, reason }) => ({ path: file, kind, reason }));
      const state = changes.some((change) => change.kind === 'conflict') ? 'conflict' : from === to && writes(plan).length === 0 ? 'current' : 'ready';
      return { from, to, state, changes, notes: plan.notes };
    } catch (error) {
      return { from, to, state: 'blocked', changes: [], notes: [], problem: toSafeError(error).message };
    }
  }

  checks(id: string, kind: 'doctor' | 'release'): CheckRun | null {
    this.#registry.get(id);
    return this.#runs.get(`${kind}:${id}`) ?? null;
  }

  /** What a release check would look at, before any has run. */
  readonly releasePlan = notRun();

  /** Starts in the background. Doctor asks the application to describe itself, and release checks also build and test it. */
  startChecks(id: string, kind: 'doctor' | 'release'): CheckRun {
    const { path } = this.#registry.get(id);
    readManifest(path);
    if (['doctor', 'release'].some((other) => this.#runs.get(`${other}:${id}`)?.state === 'running')) {
      throw new ForgeError('CHECKS_RUNNING', 'Checks of this project are already running.', { category: 'conflict' });
    }
    const run: CheckRun = { state: 'running', startedAt: new Date().toISOString(), checks: kind === 'release' ? notRun() : [] };
    this.#runs.set(`${kind}:${id}`, run);
    let last = performance.now();
    const record = (check: Check) => {
      const now = performance.now();
      // The checks named "project." arrive together, so nothing is known about each of them.
      const result: CheckResult = { ...resultOf(check), ...(check.id.startsWith('project.') ? {} : { ms: Math.round(now - last) }) };
      last = now;
      const at = run.checks.findIndex((item) => item.id === check.id);
      if (at < 0) run.checks.push(result);
      else run.checks[at] = result;
    };
    const work = kind === 'doctor'
      ? projectChecks(path, this.#assets).then((checks) => void run.checks.push(...checks.map(resultOf)))
      : releaseChecks(path, { assets: this.#assets, onCheck: record });
    void work.catch((error: unknown) => (run.problem = toSafeError(error).message)).finally(() => {
      Object.assign(run, { state: 'finished', finishedAt: new Date().toISOString() });
      if (kind === 'release') run.ready = !run.problem && run.checks.every((check) => check.state === 'passed' || check.state === 'advice');
    });
    return run;
  }

  /** The address of the running application. Only this computer is accepted, because a token goes there. */
  async #address({ id, path }: Registration): Promise<{ state: 'stopped' | 'locked' } | { state: 'running'; url: string }> {
    let lock = this.#locks.get(id);
    // A connected application is asked again and again, so once it stops, its code must not run each time.
    if (lock && this.#tokens.has(id) && !isLocked(lock)) return { state: 'stopped' };
    if (!lock || !isLocked(lock)) {
      ({ lock } = await describeApp(path));
      this.#locks.set(id, lock);
      if (!isLocked(lock)) return { state: 'stopped' };
    }
    const url = readInstanceInfo(lock)?.['url'];
    if (typeof url !== 'string' || !URL.canParse(url)) return { state: 'locked' };
    const { protocol, hostname, origin } = new URL(url);
    return protocol === 'http:' && LOOPBACK.has(hostname) ? { state: 'running', url: origin } : { state: 'locked' };
  }

  async #ask(url: string, token: string, path: string): Promise<{ status: number; body: unknown }> {
    try {
      return await askDirectly(url + path, token);
    } catch {
      throw new ForgeError('APP_UNREACHABLE', 'The application does not answer.', { category: 'unavailable' });
    }
  }

  async operations(id: string): Promise<Operations> {
    const address = await this.#address(this.#registry.get(id));
    if (address.state !== 'running') return { state: address.state };
    const token = this.#tokens.get(id);
    if (!token) return { state: 'connect', url: address.url };
    const sources = await Promise.all(
      Object.entries(SOURCES).map(async ([name, route]) => {
        const { status, body } = await this.#ask(address.url, token, `${route}?limit=50`);
        if (status === 200) return [name, { data: body }];
        return [name, { problem: status === 403 ? 'The token may not read this.' : status === 401 ? 'The token was revoked or has expired.' : status === 404 ? 'This application does not offer it.' : `The application answered with status ${status}.` }];
      }),
    );
    return { state: 'connected', url: address.url, sources: Object.fromEntries(sources) as Record<Source, { data: unknown } | { problem: string }> };
  }

  /** Remember a token for as long as the workbench runs, after checking that the application accepts it. */
  async connect(id: string, token: string): Promise<void> {
    const address = await this.#address(this.#registry.get(id));
    if (address.state !== 'running') throw new ForgeError('APP_NOT_RUNNING', 'Start the application first.', { category: 'conflict' });
    const { status } = await this.#ask(address.url, token, '/api/session');
    if (status !== 200) throw new ForgeError('TOKEN_REFUSED', status === 401 ? 'The application did not accept this token.' : `The application answered with status ${status}.`, { category: 'validation' });
    this.#tokens.set(id, token);
  }

  disconnect(id: string): void {
    this.#tokens.delete(id);
  }

  forget(id: string): void {
    this.#registry.remove(id);
    this.disconnect(id);
    this.#locks.delete(id);
    for (const kind of ['doctor', 'release']) this.#runs.delete(`${kind}:${id}`);
  }
}
