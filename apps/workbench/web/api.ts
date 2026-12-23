import type { Approval } from '@forge-foundation/approvals';
import type { AuditEvent } from '@forge-foundation/audit';
import type { Job } from '@forge-foundation/jobs';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface Check { id: string; title: string; status: 'pass' | 'warn' | 'fail' | 'skip'; message: string; hint?: string }
export interface CheckRun { state: 'running' | 'finished'; startedAt: string; finishedAt?: string; checks: Check[]; problem?: string }
export interface Session { version: string; node: string; platform: string; home: string }
export interface Blueprint { id: string; title: string; description: string; version: string; chosen: string[]; capabilities: string[]; files: string[] }
export interface Capability { id: string; title: string; description: string; requires: string[]; packages: string[]; files: Array<{ path: string; owner: 'forge' | 'you' }> }
export interface Catalog { version: string; blueprints: Blueprint[]; capabilities: Capability[] }
export interface Project {
  id: string; path: string; addedAt: string; name: string; problem?: string; appVersion?: string; forgeVersion?: string; blueprint?: string | null;
  capabilities?: string[]; changed?: string[]; interrupted?: string | null;
}
export interface Upgrade { from: string; to: string; state: 'current' | 'ready' | 'conflict' | 'blocked'; changes: Array<{ path: string; kind: string; reason: string }>; notes: string[]; problem?: string }
export interface ProjectDetail extends Project {
  history: Array<{ at: string; action: string; to: string }>;
  files: Array<{ path: string; owner: 'forge' | 'you'; state: 'unchanged' | 'changed' | 'missing' }>;
  upgrade: Upgrade | null;
}
export type { Approval, AuditEvent, Job };
export type Part<T> = { data: T } | { problem: string };
export interface Run { id: string; goal: string; status: string; steps: number; createdAt: string; correlationId: string }
export type Operations =
  | { state: 'stopped' | 'locked' | 'connect'; url?: string }
  | {
      state: 'connected'; url: string;
      sources: { runs: Part<{ runs: Run[] }>; approvals: Part<{ approvals: Approval[] }>; jobs: Part<{ stats: Record<string, number>; jobs: Job[] }>; audit: Part<{ events: AuditEvent[] }> };
    };

export class ApiError extends Error {
  readonly status: number;
  readonly hint: string | undefined;
  constructor(status: number, message: string, hint?: string) {
    super(message);
    this.status = status;
    this.hint = hint;
  }
}

const KEY = 'forge-workbench-key';
/** Take the key out of the address, so that it does not stay in view. A reload finds it in this tab's storage. */
function takeKey(): boolean {
  const given = /^#\/open\/([\w-]+)$/.exec(location.hash)?.[1];
  if (!given) return false;
  sessionStorage.setItem(KEY, given);
  history.replaceState(null, '', '#/overview');
  return true;
}
takeKey();
// A link opened in a tab that already shows the workbench changes the address without loading the page.
addEventListener('hashchange', () => takeKey() && location.reload());
const key = sessionStorage.getItem(KEY) ?? '';

export async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => {
    throw new ApiError(0, 'The workbench has stopped.', 'Run "forge workbench" again and open the new link.');
  });
  if (response.status === 204) return undefined as T;
  const value = (await response.json().catch(() => undefined)) as { error?: { message: string; hint?: string } } | undefined;
  if (!response.ok) throw new ApiError(response.status, value?.error?.message ?? `The workbench answered with status ${response.status}.`, value?.error?.hint);
  return value as T;
}

export interface Loaded<T> { data: T | undefined; error: ApiError | undefined; reload: () => Promise<void> }

/** Load something, and load it again every `everyMs` while the page is visible. */
export function useApi<T>(path: string | undefined, everyMs?: number): Loaded<T> {
  const [state, setState] = useState<{ path?: string | undefined; data?: T | undefined; error?: ApiError | undefined }>({});
  const current = useRef(path);
  current.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    const next = await call<T>(path).then((data) => ({ path, data }), (error: ApiError) => ({ path, error }));
    // An answer for a page that was left must not replace the one that is shown.
    if (current.current === path) setState((old) => ('error' in next && old.path === path ? { ...old, error: next.error } : next));
  }, [path]);
  useEffect(() => {
    void reload();
    // Projects change in the terminal and the editor, so look again when the person comes back.
    const again = () => void reload();
    addEventListener('focus', again);
    return () => removeEventListener('focus', again);
  }, [reload]);
  useEffect(() => {
    if (!everyMs) return;
    const timer = setInterval(() => void (document.hidden || reload()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, reload]);
  const fresh = state.path === path;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, reload };
}
