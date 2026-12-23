import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { ForgeError } from './errors.ts';

/** Time source. Inject one in tests instead of patching globals. */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/** Returns a new identifier such as `job_0mf3k2p9x7q1…`. */
export type IdSource = (prefix: string) => string;

/** Time-ordered, 80 random bits. Sorting ids sorts by creation time to the millisecond. */
export const randomId: IdSource = (prefix) =>
  `${prefix}_${Date.now().toString(36).padStart(9, '0')}${randomBytes(10).toString('hex')}`;

export interface RequestContext {
  /** Connects request, approval, tool action, job and outcome. */
  correlationId: string;
  actorId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

/** The active correlation id, or a new one when called outside any request. */
export function correlationId(): string {
  return storage.getStore()?.correlationId ?? randomId('cor');
}

/**
 * Deterministic JSON with sorted keys, used to bind approvals to exact arguments.
 * Rejects anything JSON would silently drop or change.
 */
export function canonicalJson(value: unknown): string {
  const encode = (input: unknown, path: string): string => {
    if (input === null || typeof input === 'boolean' || typeof input === 'string') return JSON.stringify(input);
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw notJson(path);
      return JSON.stringify(input);
    }
    if (Array.isArray(input)) return `[${input.map((item, i) => encode(item, `${path}[${i}]`)).join(',')}]`;
    if (typeof input === 'object') {
      const proto = Object.getPrototypeOf(input);
      if (proto !== Object.prototype && proto !== null) throw notJson(path);
      const entries = Object.entries(input).filter(([, item]) => item !== undefined);
      entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${encode(item, `${path}.${key}`)}`).join(',')}}`;
    }
    throw notJson(path);
  };
  return encode(value, '$');
}

function notJson(path: string): ForgeError {
  return new ForgeError('NOT_JSON', `Value at ${path} cannot be represented exactly as JSON.`, { category: 'validation' });
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Resolves after `ms`, or rejects with the abort reason. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Run `fn` with a deadline. The signal passed to `fn` aborts on timeout or when `signal` does.
 * JavaScript cannot stop code that ignores its signal, so such work may continue unobserved.
 */
export async function withTimeout<T>(
  ms: number,
  fn: (signal: AbortSignal) => Promise<T>,
  options: { signal?: AbortSignal | undefined; error?: () => Error } = {},
): Promise<T> {
  const controller = new AbortController();
  const makeError =
    options.error ??
    (() => new ForgeError('TIMEOUT', `Timed out after ${ms} ms.`, { category: 'timeout', retryable: true }));
  const outer = options.signal;
  if (outer?.aborted) throw abortError(outer);
  let onOuter: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = makeError();
      reject(error);
      controller.abort(error);
    }, ms);
    onOuter = () => {
      const error = abortError(outer!);
      reject(error);
      controller.abort(error);
    };
    outer?.addEventListener('abort', onOuter, { once: true });
  });
  try {
    return await Promise.race([fn(controller.signal), interrupted]);
  } finally {
    clearTimeout(timer);
    if (onOuter) outer?.removeEventListener('abort', onOuter);
  }
}

export function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof ForgeError) return reason;
  return new ForgeError('CANCELLED', 'The operation was cancelled.', { category: 'cancelled', cause: reason });
}
