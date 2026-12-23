import { ForgeError, abortError, sleep, type Secret } from '@forge-foundation/core';

export interface RetryPolicy {
  /** Including the first try. */
  attempts: number;
  baseDelayMs: number;
}

export interface TransportOptions {
  baseUrl: string;
  apiKey?: Secret;
  retry?: RetryPolicy;
  fetch?: typeof fetch;
}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

export function isLoopbackUrl(url: string): boolean {
  return LOOPBACK.test(new URL(url).hostname);
}

/** Whether prompts stay on this machine. Anything else needs permission, whichever protocol it speaks. */
export function localityOf(baseUrl: string, allowRemote: boolean | undefined): 'local' | 'remote' {
  if (isLoopbackUrl(baseUrl)) return 'local';
  if (allowRemote) {
    if (new URL(baseUrl).protocol === 'https:') return 'remote';
    throw new ForgeError('MODEL_URL_INSECURE', 'Prompts may only be sent to another machine over https.', { category: 'validation', hint: 'For a server without https, use an SSH tunnel and its local address.' });
  }
  throw new ForgeError('MODEL_REMOTE_NOT_ALLOWED', `${new URL(baseUrl).host} is not on this machine.`, {
    category: 'validation',
    hint: 'Set allowRemote to true if prompts may be sent there. The service may charge for use.',
  });
}

/** Validate an endpoint, and refuse to send a key in clear text over a network. */
export function checkBaseUrl(baseUrl: string, hasKey: boolean): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ForgeError('MODEL_URL_INVALID', 'The model endpoint is not a valid URL.', { category: 'validation' });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ForgeError('MODEL_URL_INVALID', 'The model endpoint must use http or https.', { category: 'validation' });
  if (url.username || url.password) throw new ForgeError('MODEL_URL_INVALID', 'Put credentials in apiKey, not in the URL.', { category: 'validation' });
  if (hasKey && url.protocol === 'http:' && !isLoopbackUrl(baseUrl)) {
    throw new ForgeError('MODEL_URL_INSECURE', 'An API key may only be sent over https, or to this machine.', { category: 'validation' });
  }
  return baseUrl.replace(/\/+$/, '');
}

/** Read a whole body, but not an endless one. */
async function readText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      chunks.push(next.value);
      size += next.value.byteLength;
      if (size > limit) throw new ForgeError('MODEL_BAD_RESPONSE', `The model endpoint sent more than ${limit} bytes.`, { category: 'unavailable' });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readError(response: Response): Promise<string> {
  const text = (await readText(response, 65_536).catch(() => '')).slice(0, 2000);
  try {
    const body = JSON.parse(text) as { error?: string | { message?: string } };
    return typeof body.error === 'string' ? body.error : (body.error?.message ?? text);
  } catch {
    return text;
  }
}

function fromStatus(status: number, message: string, retryAfterMs: number | undefined): ForgeError {
  const details = { status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  if (status === 401 || status === 403) return new ForgeError('MODEL_AUTH', 'The model endpoint rejected the credentials.', { category: 'forbidden', details });
  if (status === 429) return new ForgeError('MODEL_RATE_LIMITED', 'The model endpoint is limiting requests.', { category: 'unavailable', retryable: true, details });
  if (/context.{0,20}(length|window|size)|maximum context|too many tokens/i.test(message)) {
    return new ForgeError('MODEL_CONTEXT_EXCEEDED', 'The conversation is longer than the model can read.', { category: 'limit', details });
  }
  if (status === 404) return new ForgeError('MODEL_NOT_FOUND', 'The endpoint does not have this model or path.', { category: 'not_found', details, hint: 'Check the model name. FORGE does not download models.' });
  if (status >= 500) return new ForgeError('MODEL_SERVER_ERROR', `The model endpoint failed with status ${status}.`, { category: 'unavailable', retryable: true, details });
  return new ForgeError('MODEL_REQUEST_REJECTED', `The model endpoint rejected the request: ${message.slice(0, 300) || `status ${status}`}`, { category: 'validation', details });
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
  retry?: boolean;
}

/** Sends requests and normalises failures. Retries only before any of the answer has been read. */
export class Transport {
  readonly baseUrl: string;
  readonly #o: TransportOptions;

  constructor(options: TransportOptions) {
    this.baseUrl = checkBaseUrl(options.baseUrl, options.apiKey !== undefined);
    this.#o = options;
  }

  /** The time limit is for the start of the answer. The caller reads the rest, for example with `lines`. */
  send(path: string, init: RequestOptions): Promise<Response> {
    return this.#send(path, init, async (response) => response);
  }

  async #send<T>(path: string, init: RequestOptions, read: (response: Response) => Promise<T>): Promise<T> {
    const { attempts, baseDelayMs } = init.retry === false ? { attempts: 1, baseDelayMs: 0 } : (this.#o.retry ?? { attempts: 3, baseDelayMs: 300 });
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#once(path, init, read);
      } catch (error) {
        if (!(error instanceof ForgeError) || !error.retryable || attempt >= attempts) throw error;
        const asked = error.details?.['retryAfterMs'];
        // A long Retry-After is the caller's decision, not something to sit through silently.
        if (typeof asked === 'number' && asked > 30_000) throw error;
        const wait = Math.max(typeof asked === 'number' ? asked : 0, baseDelayMs * 2 ** (attempt - 1) * (0.5 + Math.random()));
        await sleep(wait, init.signal).catch(() => {
          throw abortError(init.signal!);
        });
      }
    }
  }

  /** `read` runs within the time limit too. */
  async #once<T>(path: string, init: RequestOptions, read: (response: Response) => Promise<T>): Promise<T> {
    const timer = new AbortController();
    const handle = setTimeout(() => timer.abort(), init.timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timer.signal]) : timer.signal;
    try {
      if (init.signal?.aborted) throw abortError(init.signal);
      const response = await (this.#o.fetch ?? fetch)(`${this.baseUrl}${path}`, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: {
          accept: 'application/json, text/event-stream, application/x-ndjson',
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(this.#o.apiKey ? { authorization: `Bearer ${this.#o.apiKey.reveal()}` } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        // Following a redirect could carry the prompt to a host nobody chose.
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        const after = Number(response.headers.get('retry-after'));
        throw fromStatus(response.status, await readError(response), Number.isFinite(after) && after > 0 ? after * 1000 : undefined);
      }
      return await read(response);
    } catch (error) {
      if (error instanceof ForgeError) throw error;
      if (init.signal?.aborted) throw abortError(init.signal);
      if (timer.signal.aborted) {
        throw new ForgeError('MODEL_TIMEOUT', `The model endpoint did not answer within ${init.timeoutMs} ms.`, { category: 'timeout' });
      }
      throw new ForgeError('MODEL_UNREACHABLE', `Cannot reach the model endpoint at ${new URL(this.baseUrl).host}.`, {
        category: 'unavailable', retryable: true, cause: error, hint: 'Check that the server is running and that the address is right.',
      });
    } finally {
      clearTimeout(handle);
    }
  }

  async json<T>(path: string, init: { body?: unknown; signal?: AbortSignal | undefined; timeoutMs?: number; retry?: boolean } = {}): Promise<T> {
    const text = await this.#send(path, { ...init, timeoutMs: init.timeoutMs ?? 10_000 }, (response) => readText(response, 10_000_000));
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new ForgeError('MODEL_BAD_RESPONSE', 'The model endpoint sent something that is not JSON.', { category: 'unavailable', cause: error });
    }
  }

  /** Read a response line by line, failing if it goes quiet or is cut off by `signal`. */
  async *lines(response: Response, idleMs: number, signal: AbortSignal | undefined): AsyncGenerator<string> {
    if (!response.body) throw new ForgeError('MODEL_BAD_RESPONSE', 'The model endpoint sent an empty response.', { category: 'unavailable' });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        let timer: NodeJS.Timeout | undefined;
        let onAbort: (() => void) | undefined;
        const interrupted = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ForgeError('MODEL_STALLED', `The model stopped sending for ${idleMs} ms.`, { category: 'timeout' })), idleMs);
          onAbort = () => reject(abortError(signal!));
          if (signal?.aborted) onAbort();
          else signal?.addEventListener('abort', onAbort, { once: true });
        });
        let chunk: { done: boolean; value?: Uint8Array | undefined };
        try {
          chunk = await Promise.race([reader.read(), interrupted]);
        } catch (error) {
          if (error instanceof ForgeError) throw error;
          if (signal?.aborted) throw abortError(signal);
          throw new ForgeError('MODEL_DISCONNECTED', 'The model endpoint closed the connection in the middle of its answer.', { category: 'unavailable', cause: error });
        } finally {
          clearTimeout(timer);
          if (onAbort) signal?.removeEventListener('abort', onAbort);
        }
        buffer += decoder.decode(chunk.value, { stream: !chunk.done });
        if (buffer.length > 10_000_000) throw new ForgeError('MODEL_BAD_RESPONSE', 'The model endpoint sent an unreasonably long line.', { category: 'unavailable' });
        const parts = buffer.split('\n');
        buffer = parts.pop()!;
        for (const part of parts) yield part.replace(/\r$/, '');
        if (chunk.done) {
          if (buffer) yield buffer;
          return;
        }
      }
    } finally {
      // Tells the server to stop generating when the consumer leaves early.
      await reader.cancel().catch(() => {});
    }
  }
}

export function parseLine<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new ForgeError('MODEL_BAD_RESPONSE', 'The model endpoint sent a line that is not JSON.', { category: 'unavailable', cause: error });
  }
}
