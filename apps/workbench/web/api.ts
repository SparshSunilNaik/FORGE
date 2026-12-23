import { useCallback, useEffect, useRef, useState } from 'react';

export interface Check { id: string; title: string; status: 'pass' | 'warn' | 'fail' | 'skip'; message: string; hint?: string }
export interface CheckRun { state: 'running' | 'finished'; startedAt: string; finishedAt?: string; checks: Check[]; problem?: string }
export interface Session { version: string; node: string; platform: string; home: string; csrfToken: string }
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
export type Part<T> = { data: T } | { problem: string };
export interface Run { id: string; goal: string; status: string; steps: number; createdAt: string; correlationId: string }
export interface Approval { id: string; status: string; action: string; risk: string; createdAt: string; correlationId: string; requester: { id: string } }
export interface Job { id: string; type: string; status: string; attempt: number; createdAt: string; correlationId: string }
export interface AuditEvent { id: string; at: string; action: string; outcome: string; actor: { id: string }; correlationId: string }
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

let csrf = '';
export const setCsrf = (token: string) => void (csrf = token);

export async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(method === 'GET' ? {} : { 'x-forge-csrf': csrf }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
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
