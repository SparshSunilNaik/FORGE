import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import type { Socket } from 'node:net';
import { pipeline, type Readable } from 'node:stream';
import {
  ForgeError,
  isForgeError,
  parseWith,
  randomId,
  runWithContext,
  silentLogger,
  toSafeError,
  type ErrorCategory,
  type Logger,
} from '@forge-foundation/core';
import type { Policy, Principal, Resource } from '@forge-foundation/permissions';
import type { z } from 'zod';

export interface Identity {
  principal: Principal;
  csrfToken?: string;
}

export type Authenticator = (request: IncomingMessage) => Promise<Identity | undefined>;

/**
 * Who may call a route. There is no default, so an open route is always a visible decision.
 * A `permission` is checked before the handler runs; ownership needs a check in the handler.
 */
export type Access = 'public' | 'authenticated' | { permission: string };

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Route {
  method: Method;
  /** `/runs/:id` style. */
  path: string;
  access: Access;
  handler(context: RequestContext): Promise<Reply | void> | Reply | void;
}

export interface Reply {
  status?: number;
  json?: unknown;
  text?: string;
  html?: string;
  headers?: Record<string, string | string[]>;
}

export interface EventStream {
  send(event: string, data: unknown): Promise<void>;
  close(): void;
}

const STATUS: Record<ErrorCategory, number> = {
  validation: 400, unauthenticated: 401, forbidden: 403, not_found: 404, conflict: 409,
  limit: 413, timeout: 504, cancelled: 499, unavailable: 503, internal: 500,
};

export class RequestContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly params: Record<string, string>;
  readonly query: URLSearchParams;
  /** Aborts when the client disconnects or the server shuts down. */
  readonly signal: AbortSignal;
  readonly correlationId: string;
  readonly #identity: Identity | undefined;
  readonly #policy: Policy | undefined;
  readonly #maxBody: number;

  constructor(init: {
    request: IncomingMessage; response: ServerResponse; params: Record<string, string>; query: URLSearchParams; signal: AbortSignal;
    correlationId: string; identity: Identity | undefined; policy: Policy | undefined; maxBody: number;
  }) {
    this.request = init.request;
    this.response = init.response;
    this.params = init.params;
    this.query = init.query;
    this.signal = init.signal;
    this.correlationId = init.correlationId;
    this.#identity = init.identity;
    this.#policy = init.policy;
    this.#maxBody = init.maxBody;
  }

  /** The caller. Throws on a public route that received no credentials. */
  get principal(): Principal {
    if (!this.#identity) throw new ForgeError('UNAUTHENTICATED', 'Sign in first.', { category: 'unauthenticated' });
    return this.#identity.principal;
  }

  get identity(): Identity | undefined {
    return this.#identity;
  }

  /** Check a permission against a specific resource, for example one with an owner. */
  authorize(permission: string, resource?: Resource): void {
    if (!this.#policy) throw new ForgeError('POLICY_MISSING', 'The server has no policy.', { category: 'internal' });
    this.#policy.require(this.principal, permission, resource);
  }

  async body<S extends z.ZodType>(schema: S): Promise<z.output<S>> {
    const type = this.request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') throw new ForgeError('CONTENT_TYPE', 'Send the body as application/json.', { category: 'validation' });
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of this.request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > this.#maxBody) throw new ForgeError('BODY_TOO_LARGE', `The body is larger than ${this.#maxBody} bytes.`, { category: 'limit' });
      chunks.push(chunk);
    }
    let value: unknown;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new ForgeError('BODY_INVALID', 'The body is not valid JSON.', { category: 'validation' });
    }
    return parseWith(schema, value, 'The request body', 'BODY_INVALID');
  }

  parseQuery<S extends z.ZodType>(schema: S): z.output<S> {
    return parseWith(schema, Object.fromEntries(this.query), 'The query string', 'QUERY_INVALID');
  }

  /** Switch the response to server-sent events. Respects back-pressure. */
  events(): EventStream {
    const { response } = this;
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    response.flushHeaders();
    return {
      send: async (event, data) => {
        if (response.destroyed || response.writableEnded) return;
        if (!/^[\w.-]+$/.test(event)) throw new ForgeError('EVENT_INVALID', 'Unsafe event name.');
        if (!response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) {
          await new Promise<void>((done) => {
            const finish = () => {
              response.off('drain', finish).off('close', finish);
              done();
            };
            response.on('drain', finish).on('close', finish);
          });
        }
      },
      close: () => void response.end(),
    };
  }
}

export interface HttpServerOptions {
  routes: Route[];
  /** Default 127.0.0.1. */
  host?: string;
  /** 0 picks a free port. */
  port?: number;
  /** Use another free port when the preferred one is taken. */
  portFallback?: boolean;
  /**
   * Host names this server answers to. Loopback names are automatic on a loopback bind; any
   * other bind must list them. This is what stops DNS rebinding.
   */
  allowedHosts?: string[];
  authenticate?: Authenticator;
  policy?: Policy;
  /** Serve files from this folder for GET requests that match no route. */
  staticDir?: string;
  /** Who may load static files. Default `public`: they are the login page and its assets. */
  staticAccess?: 'public' | 'authenticated';
  contentSecurityPolicy?: string;
  maxBodyBytes?: number;
  /** Time to finish open requests on shutdown. Default 5 s. */
  drainMs?: number;
  logger?: Logger;
  onRequest?: (record: { method: string; route: string; status: number; durationMs: number }) => void;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
export const CSRF_HEADER = 'x-forge-csrf';
const DEFAULT_CSP = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'";

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

interface Compiled {
  route: Route;
  segments: string[];
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** A deliberately small server: JSON routes, event streams and static files, closed by default. */
export class HttpServer {
  readonly #files = new WeakMap<Socket, Set<Readable>>();
  readonly #o: HttpServerOptions;
  readonly #host: string;
  readonly #routes: Compiled[];
  readonly #logger: Logger;
  readonly #server: Server;
  readonly #shutdown = new AbortController();
  #url: string | undefined;

  constructor(options: HttpServerOptions) {
    this.#o = options;
    this.#host = options.host ?? '127.0.0.1';
    this.#logger = options.logger ?? silentLogger;
    if (!LOOPBACK.has(this.#host) && !options.allowedHosts?.length) {
      throw new ForgeError('HTTP_HOSTS_REQUIRED', `Listening on ${this.#host} exposes this server to the network, so allowedHosts must be set.`, {
        category: 'validation',
        hint: 'Use 127.0.0.1, or list the host names that clients will use.',
      });
    }
    const seen = new Set<string>();
    for (const route of options.routes) {
      const name = `${route.method} ${route.path}`;
      if (seen.has(name)) throw new ForgeError('ROUTE_DUPLICATE', `Route ${name} is defined twice.`, { category: 'conflict' });
      seen.add(name);
      if (route.access !== 'public' && !options.authenticate) throw new ForgeError('ROUTE_UNPROTECTED', `Route ${name} needs authentication, but none is configured.`);
      if (typeof route.access === 'object' && !options.policy) throw new ForgeError('ROUTE_UNPROTECTED', `Route ${name} needs a permission, but there is no policy.`);
    }
    if (options.staticAccess === 'authenticated' && !options.authenticate) throw new ForgeError('ROUTE_UNPROTECTED', 'Static files need authentication, but none is configured.');
    this.#routes = options.routes.map((route) => ({ route, segments: route.path.split('/').filter(Boolean) }));
    this.#server = createServer({ requestTimeout: 60_000, headersTimeout: 15_000, maxHeaderSize: 16_384 }, (request, response) => void this.#handle(request, response));
  }

  /** Available once listening. */
  get url(): string {
    if (!this.#url) throw new ForgeError('HTTP_NOT_LISTENING', 'The server is not listening.', { category: 'unavailable' });
    return this.#url;
  }

  get listening(): boolean {
    return this.#server.listening;
  }

  async listen(): Promise<string> {
    const bind = (port: number) =>
      new Promise<void>((done, fail) => {
        this.#server.once('error', fail);
        this.#server.listen({ port, host: this.#host, exclusive: true }, () => {
          this.#server.off('error', fail);
          done();
        });
      });
    const port = this.#o.port ?? 0;
    try {
      await bind(port);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      if (!this.#o.portFallback) {
        throw new ForgeError('PORT_IN_USE', `Port ${port} is already in use.`, { category: 'conflict', hint: 'Stop the other program or choose another port.' });
      }
      await bind(0);
    }
    const address = this.#server.address() as { port: number };
    this.#url = `http://${this.#host.includes(':') ? `[${this.#host}]` : this.#host}:${address.port}`;
    return this.#url;
  }

  async close(): Promise<void> {
    if (!this.#server.listening) return;
    const closed = new Promise<void>((done) => this.#server.close(() => done()));
    // Long-lived streams watch this signal and end themselves.
    this.#shutdown.abort(new ForgeError('CANCELLED', 'The server is shutting down.', { category: 'cancelled' }));
    this.#server.closeIdleConnections();
    const timer = setTimeout(() => this.#server.closeAllConnections(), this.#o.drainMs ?? 5_000);
    await closed;
    clearTimeout(timer);
  }

  #hostAllowed(header: string | undefined): boolean {
    if (!header) return false;
    let name: string;
    try {
      name = new URL(`http://${header}`).hostname.replace(/^\[|\]$/g, '');
    } catch {
      return false;
    }
    return (LOOPBACK.has(this.#host) && LOOPBACK.has(name)) || (this.#o.allowedHosts ?? []).includes(name);
  }

  /**
   * The proper address, when a request used another name of this computer. `localhost` can also mean `[::1]`,
   * where a different program may listen on the same port. A page opened under that name would send its key there.
   */
  #properOrigin(header: string): string | undefined {
    const { hostname, port } = new URL(`http://${header}`);
    const name = hostname.replace(/^\[|\]$/g, '');
    if (name === this.#host || (this.#o.allowedHosts ?? []).includes(name)) return undefined;
    return `http://${this.#host.includes(':') ? `[${this.#host}]` : this.#host}${port && `:${port}`}`;
  }

  /** Refuse browser requests that another site caused. */
  #checkOrigin(request: IncomingMessage): void {
    const { origin, host } = request.headers;
    const site = request.headers['sec-fetch-site'];
    const refuse = () => new ForgeError('CROSS_ORIGIN', 'Requests from other sites are not accepted.', { category: 'forbidden' });
    if (origin !== undefined) {
      let from: string;
      try {
        from = new URL(origin).host;
      } catch {
        throw refuse();
      }
      if (from !== host) throw refuse();
    } else if (site !== undefined && site !== 'same-origin' && site !== 'none') throw refuse();
  }

  #match(method: string, path: string): { route: Route; params: Record<string, string> } | 'method' | undefined {
    const parts = path.split('/').filter(Boolean);
    let pathExists = false;
    for (const { route, segments } of this.#routes) {
      if (segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const ok = segments.every((segment, i) => {
        if (!segment.startsWith(':')) return segment === parts[i];
        try {
          params[segment.slice(1)] = decodeURIComponent(parts[i]!);
          return true;
        } catch {
          return false;
        }
      });
      if (!ok) continue;
      pathExists = true;
      if (route.method === method || (method === 'HEAD' && route.method === 'GET')) return { route, params };
    }
    return pathExists ? 'method' : undefined;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const t0 = performance.now();
    const incoming = request.headers['x-correlation-id'];
    const correlationId = typeof incoming === 'string' && /^[\w-]{8,100}$/.test(incoming) ? incoming : randomId('cor');
    const method = request.method ?? 'GET';
    let routeName = 'unmatched';
    response.setHeader('x-correlation-id', correlationId);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('x-frame-options', 'DENY');
    response.setHeader('cross-origin-resource-policy', 'same-origin');
    // A page that opens this one gets no handle to its window.
    response.setHeader('cross-origin-opener-policy', 'same-origin');
    response.setHeader('content-security-policy', this.#o.contentSecurityPolicy ?? DEFAULT_CSP);
    const gone = new AbortController();
    response.once('close', () => {
      if (!response.writableFinished) gone.abort(new ForgeError('CANCELLED', 'The client disconnected.', { category: 'cancelled' }));
      const durationMs = performance.now() - t0;
      this.#o.onRequest?.({ method, route: routeName, status: response.statusCode, durationMs });
      this.#logger.debug('request', { method, route: routeName, status: response.statusCode, durationMs: Math.round(durationMs), correlationId });
    });

    await runWithContext({ correlationId }, async () => {
      try {
        if (!this.#hostAllowed(request.headers.host)) throw new ForgeError('HOST_NOT_ALLOWED', 'This host name is not accepted.', { category: 'forbidden' });
        const safe = method === 'GET' || method === 'HEAD';
        const url = new URL(request.url ?? '/', 'http://internal');
        const proper = this.#properOrigin(request.headers.host!);
        if (proper) {
          routeName = 'other-host';
          if (safe) return this.#send(response, { status: 307, text: '', headers: { location: `${proper}${url.pathname}${url.search}` } });
          throw new ForgeError('HOST_NOT_ALLOWED', `Use the address ${proper} instead.`, { category: 'forbidden' });
        }
        if (!safe) this.#checkOrigin(request);
        const match = this.#match(method, url.pathname);
        if (match === 'method') {
          routeName = 'method-not-allowed';
          return this.#send(response, { status: 405, json: { error: { code: 'METHOD_NOT_ALLOWED', message: 'This method is not supported here.' } } });
        }
        if (!match) {
          if (safe && this.#o.staticDir) {
            routeName = 'static';
            if (this.#o.staticAccess === 'authenticated' && !(await this.#o.authenticate!(request))) throw new ForgeError('UNAUTHENTICATED', 'Sign in first.', { category: 'unauthenticated' });
            if (await this.#static(url.pathname, method, response)) return;
          }
          throw new ForgeError('NOT_FOUND', 'Nothing here.', { category: 'not_found' });
        }
        const { route, params } = match;
        routeName = `${route.method} ${route.path}`;
        const identity = await this.#o.authenticate?.(request);
        if (route.access !== 'public') {
          if (!identity) throw new ForgeError('UNAUTHENTICATED', 'Sign in first.', { category: 'unauthenticated' });
          if (typeof route.access === 'object') this.#o.policy!.require(identity.principal, route.access.permission);
        }
        if (!safe && identity?.csrfToken !== undefined && route.access !== 'public') {
          const sent = request.headers[CSRF_HEADER];
          if (typeof sent !== 'string' || !same(sent, identity.csrfToken)) {
            throw new ForgeError('CSRF_REQUIRED', `Send the session's token in the ${CSRF_HEADER} header.`, { category: 'forbidden' });
          }
        }
        const context = new RequestContext({
          request, response, params, query: url.searchParams, correlationId, identity,
          signal: AbortSignal.any([gone.signal, this.#shutdown.signal]),
          policy: this.#o.policy,
          maxBody: this.#o.maxBodyBytes ?? 1_048_576,
        });
        const reply = await route.handler(context);
        if (reply) this.#send(response, reply);
        else if (!response.headersSent) this.#send(response, { status: 204 });
      } catch (error) {
        this.#fail(response, error, routeName);
      }
    });
  }

  #fail(response: ServerResponse, error: unknown, route: string): void {
    const safe = toSafeError(error);
    if (!isForgeError(error) || safe.category === 'internal') this.#logger.error('Request failed', { route, error });
    if (response.headersSent) return void response.destroy();
    const status = STATUS[safe.category];
    if (status === 413) response.setHeader('connection', 'close');
    this.#send(response, { status, json: { error: safe }, ...(status === 401 ? { headers: { 'www-authenticate': 'Bearer' } } : {}) });
  }

  #send(response: ServerResponse, reply: Reply): void {
    if (response.headersSent || response.destroyed) return;
    const [type, body] =
      reply.html !== undefined
        ? ['text/html; charset=utf-8', reply.html]
        : reply.text !== undefined
          ? ['text/plain; charset=utf-8', reply.text]
          : reply.json !== undefined
            ? ['application/json; charset=utf-8', JSON.stringify(reply.json)]
            : [undefined, ''];
    response.writeHead(reply.status ?? 200, {
      'cache-control': 'no-store',
      ...(type ? { 'content-type': type } : {}),
      ...(reply.status === 204 ? {} : { 'content-length': Buffer.byteLength(body) }),
      ...reply.headers,
    });
    response.end(response.req.method === 'HEAD' ? undefined : body);
  }

  /**
   * Close a file when its visitor goes away. In Node.js 22, `pipeline` does not do so for a response
   * that still waits behind others on its connection. One listener per connection is enough.
   */
  #closeWith(socket: Socket, stream: Readable): void {
    let open = this.#files.get(socket);
    if (!open) {
      const files = new Set<Readable>();
      socket.once('close', () => files.forEach((file) => file.destroy()));
      this.#files.set(socket, (open = files));
    }
    const files = open;
    files.add(stream);
    stream.once('close', () => files.delete(stream));
    if (socket.destroyed) stream.destroy();
  }

  async #static(pathname: string, method: string, response: ServerResponse): Promise<boolean> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return false;
    }
    // Hidden files are never public, and backslashes are separators on Windows.
    if (/[\0\\]/.test(decoded) || decoded.split('/').some((part) => part.startsWith('.'))) return false;
    const root = await realpath(resolve(this.#o.staticDir!));
    let file: string;
    try {
      file = await realpath(join(root, decoded.endsWith('/') ? `${decoded}index.html` : decoded));
    } catch {
      return false;
    }
    if (!file.startsWith(root + sep)) return false;
    const info = await stat(file);
    if (!info.isFile()) return false;
    response.writeHead(200, {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': info.size,
      'cache-control': 'no-cache',
    });
    if (method === 'HEAD') {
      response.end();
      return true;
    }
    // `pipeline` refuses a visitor who has already gone.
    if (response.destroyed) return true;
    const stream = createReadStream(file);
    this.#closeWith(response.req.socket, stream);
    pipeline(stream, response, () => {});
    return true;
  }
}
