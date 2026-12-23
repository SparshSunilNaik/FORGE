import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ForgeError } from '@forge-foundation/core';
import type { Principal } from '@forge-foundation/permissions';
import { BEARER_PREFIX, type AuthService } from './service.ts';

/** The parts of a request these helpers read. Node's `IncomingMessage` fits. */
export interface RequestLike {
  headers: Record<string, string | string[] | undefined>;
}

export interface Identity {
  principal: Principal;
  /** Set only for cookies, which browsers send unasked: state-changing requests must return it in a header. */
  csrfToken?: string;
}

export function parseCookies(header: string | string[] | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of String(header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at < 1) continue;
    const name = part.slice(0, at).trim();
    // The first one wins, as the most specific path is sent first.
    if (!cookies.has(name)) cookies.set(name, part.slice(at + 1).trim());
  }
  return cookies;
}

export interface CookieOptions {
  /** Requires HTTPS. Turn off only for plain HTTP on loopback. */
  secure: boolean;
  maxAgeSeconds?: number;
}

/**
 * Always HttpOnly and SameSite=Strict. With `secure`, the name must carry the `__Host-` prefix.
 *
 * Do not sign people in with a cookie on 127.0.0.1. Browsers send it to every port of a host, so any
 * other server there that the person visits receives it and can act as them. See `requestAuthenticator`.
 */
export function serializeCookie(name: string, value: string, options: CookieOptions): string {
  if (!/^[\w-]+$/.test(name) || !/^[\w.~-]*$/.test(value)) throw new ForgeError('COOKIE_INVALID', 'Unsafe cookie name or value.', { category: 'validation' });
  return [
    `${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict',
    ...(options.secure ? ['Secure'] : []),
    ...(options.maxAgeSeconds === undefined ? [] : [`Max-Age=${Math.trunc(options.maxAgeSeconds)}`]),
  ].join('; ');
}

/** Browsers share cookies between ports of one host, so include the application's name. */
export function sessionCookieName(app: string, secure: boolean): string {
  return `${secure ? '__Host-' : ''}forge_${app.replace(/[^\w-]/g, '_')}`;
}

export function bearerToken(request: RequestLike): string | undefined {
  const header = request.headers['authorization'];
  return typeof header === 'string' ? /^Bearer ([^\s]+)$/i.exec(header)?.[1] : undefined;
}

/**
 * Accept an API token, or a session token from `login({ bearer: true })`, sent as `Authorization: Bearer`. The page keeps its session
 * token in `sessionStorage`, which belongs to one scheme, host and port, and the browser never sends it
 * by itself. That rules out both theft by a server on another port and forged requests.
 *
 * With `cookieName`, a session is read from that cookie instead. This is for applications made
 * before 1.0, and shares the session with every port of the host.
 */
export function requestAuthenticator(auth: AuthService, cookieName?: string): (request: RequestLike) => Promise<Identity | undefined> {
  return async (request) => {
    if (request.headers['authorization'] !== undefined) {
      const token = bearerToken(request);
      if (token === undefined) return undefined;
      // A person's session never counts as an API token, nor the other way round: only a person may approve.
      const principal = cookieName === undefined && token.startsWith(BEARER_PREFIX) ? (await auth.authenticateSession(token))?.principal : await auth.authenticateToken(token);
      return principal ? { principal } : undefined;
    }
    // A bad token never falls back to a cookie.
    if (cookieName === undefined) return undefined;
    const cookie = parseCookies(request.headers['cookie']).get(cookieName);
    return cookie ? auth.authenticateSession(cookie) : undefined;
  };
}

const equal = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Access control for a single-user application on this machine, without accounts.
 *
 * A random key is kept in a file only the current user can read. The application prints a link
 * that carries it, and the page exchanges the link for a key that it keeps in its own tab and sends in
 * a header. Other users, other websites and servers on other ports have neither.
 */
export class LocalAccess {
  readonly cookieName: string;
  readonly #file: string;
  /** New at every start and never stored, so that links in the history of a browser end with the application. */
  readonly #launch = randomBytes(32).toString('base64url');
  readonly #page = randomBytes(32).toString('base64url');
  #key: string | undefined;
  readonly #principal: Principal;

  constructor(options: { file: string; app: string; principal?: Principal }) {
    this.cookieName = sessionCookieName(options.app, false);
    this.#principal = options.principal ?? Object.freeze({ id: 'user:local', kind: 'user', roles: ['owner'] });
    this.#file = options.file;
  }

  static #load(file: string): string {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(file, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (process.platform !== 'win32') chmodSync(file, 0o600);
    const key = readFileSync(file, 'utf8').trim();
    if (key.length < 40) throw new ForgeError('LOCAL_KEY_INVALID', 'The local access key file is damaged.', { hint: `Delete ${file} and start again.` });
    return key;
  }

  /** Only for the cookie, which has to survive a restart. */
  #derive(purpose: string): string {
    return createHmac('sha256', (this.#key ??= LocalAccess.#load(this.#file))).update(purpose).digest('base64url');
  }

  /** Print this for the user, and serve `/open` with `exchange`. Treat the link like a password. It works until the application stops. */
  launchUrl(baseUrl: string): string {
    const url = new URL('/open', baseUrl);
    url.searchParams.set('access', this.#launch);
    return url.href;
  }

  /** Exchange the value from a launch link for the key that `authenticateHeader` accepts, or nothing if it is wrong. */
  exchange(access: string): string | undefined {
    return equal(access, this.#launch) ? this.#page : undefined;
  }

  /** Accept the key from `exchange`, sent as `Authorization: Bearer`. Cookies are ignored. */
  async authenticateHeader(request: RequestLike): Promise<Identity | undefined> {
    const key = bearerToken(request);
    return key !== undefined && equal(key, this.#page) ? { principal: this.#principal } : undefined;
  }

  /** @deprecated Every server on 127.0.0.1 receives this cookie. Use `exchange` and `authenticateHeader`. */
  redeem(access: string): string | undefined {
    if (!equal(access, this.#launch)) return undefined;
    return serializeCookie(this.cookieName, this.#derive('cookie'), { secure: false, maxAgeSeconds: 30 * 86_400 });
  }

  /** @deprecated Reads the cookie of `redeem`. Use `authenticateHeader`. */
  async authenticate(request: RequestLike): Promise<Identity | undefined> {
    const cookie = parseCookies(request.headers['cookie']).get(this.cookieName);
    if (!cookie || !equal(cookie, this.#derive('cookie'))) return undefined;
    return { principal: this.#principal, csrfToken: this.#derive('csrf') };
  }
}
