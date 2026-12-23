import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ForgeError, toSafeError } from '@forge-foundation/core';
import { isLocked, readInstanceInfo } from '@forge-foundation/lifecycle';
import {
  describeApp, fileStates, pendingTransaction, planUpgrade, projectChecks, readManifest, releaseChecks, resolveCapabilities, writes, type Assets, type Check, type Manifest,
} from '@forge-foundation/project';
import type { Registration, Registry } from './registry.ts';

export interface ProjectSummary extends Registration {
  name: string;
  /** Why the project cannot be read. The other fields are then missing. */
  problem?: string;
  appVersion?: string;
  forgeVersion?: string;
  blueprint?: string | null;
  /** Every capability, with the ones that others brought along. */
  capabilities?: string[];
  /** Files that FORGE maintains and that were changed or deleted here. */
  changed?: string[];
  interrupted?: string | null;
}

export interface UpgradePreview {
  from: string;
  to: string;
  state: 'current' | 'ready' | 'conflict' | 'blocked';
  changes: Array<{ path: string; kind: string; reason: string }>;
  notes: string[];
  problem?: string;
}

export interface CheckRun {
  state: 'running' | 'finished';
  startedAt: string;
  finishedAt?: string;
  checks: Check[];
  /** The run itself broke. */
  problem?: string;
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
const SOURCES = { runs: '/api/runs', approvals: '/api/approvals', jobs: '/api/jobs', audit: '/api/audit' } as const;
type Source = keyof typeof SOURCES;

export type Operations =
  | { state: 'stopped' | 'locked' | 'connect'; url?: string }
  | { state: 'connected'; url: string; sources: Record<Source, { data: unknown } | { problem: string }> };

/** Reads the registered projects, and runs their checks when asked. */
export class Projects {
  readonly #registry: Registry;
  readonly #assets: Assets;
  /** Tokens live here only, and are gone when the workbench stops. */
  readonly #tokens = new Map<string, string>();
  readonly #runs = new Map<string, CheckRun>();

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
      const pkg = JSON.parse(readFileSync(join(item.path, 'package.json'), 'utf8')) as { version?: string };
      return {
        ...item, name: manifest.name, ...(pkg.version ? { appVersion: pkg.version } : {}), forgeVersion: manifest.forgeVersion, blueprint: manifest.blueprint?.id ?? null,
        capabilities: this.#capabilities(manifest), interrupted: pendingTransaction(item.path)?.action ?? null,
        changed: fileStates(item.path, manifest).filter((file) => file.owner === 'forge' && file.state !== 'unchanged').map((file) => file.path),
      };
    } catch (error) {
      return { ...item, name: item.path.split(/[\\/]/).at(-1)!, problem: existsSync(item.path) ? toSafeError(error).message : 'The folder is gone.' };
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
    if (summary.problem !== undefined) return { ...summary, history: [], files: [], upgrade: null };
    const manifest = readManifest(item.path);
    return { ...summary, history: manifest.history.slice(-10).reverse(), files: fileStates(item.path, manifest), upgrade: this.upgrade(id) };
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

  /** Starts in the background. Doctor asks the application to describe itself, and release checks also build and test it. */
  startChecks(id: string, kind: 'doctor' | 'release'): CheckRun {
    const { path } = this.#registry.get(id);
    readManifest(path);
    if (['doctor', 'release'].some((other) => this.#runs.get(`${other}:${id}`)?.state === 'running')) {
      throw new ForgeError('CHECKS_RUNNING', 'Checks of this project are already running.', { category: 'conflict' });
    }
    const run: CheckRun = { state: 'running', startedAt: new Date().toISOString(), checks: [] };
    this.#runs.set(`${kind}:${id}`, run);
    const work = kind === 'doctor'
      ? projectChecks(path, this.#assets).then((checks) => void run.checks.push(...checks))
      : releaseChecks(path, { assets: this.#assets, onCheck: (check) => run.checks.push(check) });
    void work.catch((error: unknown) => (run.problem = toSafeError(error).message)).finally(() => Object.assign(run, { state: 'finished', finishedAt: new Date().toISOString() }));
    return run;
  }

  /** The address of the running application. Only this computer is accepted, because a token goes there. */
  async #address(path: string): Promise<{ state: 'stopped' | 'locked' } | { state: 'running'; url: string }> {
    const { lock } = await describeApp(path);
    if (!isLocked(lock)) return { state: 'stopped' };
    const url = readInstanceInfo(lock)?.['url'];
    if (typeof url !== 'string' || !URL.canParse(url)) return { state: 'locked' };
    const { protocol, hostname, origin } = new URL(url);
    return protocol === 'http:' && LOOPBACK.has(hostname) ? { state: 'running', url: origin } : { state: 'locked' };
  }

  async #ask(url: string, token: string, path: string): Promise<{ status: number; body: unknown }> {
    // A redirect could take the token elsewhere.
    const response = await fetch(url + path, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(5_000) }).catch(() => {
      throw new ForgeError('APP_UNREACHABLE', 'The application does not answer.', { category: 'unavailable' });
    });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  }

  async operations(id: string): Promise<Operations> {
    const { path } = this.#registry.get(id);
    const address = await this.#address(path);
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
    const address = await this.#address(this.#registry.get(id).path);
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
    for (const kind of ['doctor', 'release']) this.#runs.delete(`${kind}:${id}`);
  }
}
