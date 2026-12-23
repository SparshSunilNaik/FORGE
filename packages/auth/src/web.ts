import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ForgeError } from '@forge-foundation/core';
import type { Principal } from '@forge-foundation/permissions';
import type { AuthService } from './service.ts';

/** The parts of a request these helpers read. Node's `IncomingMessage` fits. */
export interface RequestLike {
  headers: Record<string, string | string[] | undefined>;
}

export interface Identity {
  principal: Principal;
  /** Set for cookie authentication: state-changing requests must send it back in a header. */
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

/** Always HttpOnly and SameSite=Strict. With `secure`, the name must carry the `__Host-` prefix. */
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

/** Accept an API token, or a session cookie. A request with a bad token never falls back to its cookie. */
export function requestAuthenticator(auth: AuthService, cookieName: string): (request: RequestLike) => Promise<Identity | undefined> {
  return async (request) => {
    if (request.headers['authorization'] !== undefined) {
      const token = bearerToken(request);
      const principal = token === undefined ? undefined : await auth.authenticateToken(token);
      return principal ? { principal } : undefined;
    }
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
 * that carries it; opening the link once stores a cookie. Other users and other websites cannot
 * use the application, because they have neither.
 */
export class LocalAccess {
  readonly cookieName: string;
  readonly #key: string;
  readonly #principal: Principal;

  constructor(options: { file: string; app: string; principal?: Principal }) {
    this.cookieName = sessionCookieName(options.app, false);
    this.#principal = options.principal ?? Object.freeze({ id: 'user:local', kind: 'user', roles: ['owner'] });
    this.#key = LocalAccess.#load(options.file);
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

  #derive(purpose: string): string {
    return createHmac('sha256', this.#key).update(purpose).digest('base64url');
  }

  /** Print this for the user, and serve `/open` with `redeem`. Treat the link like a password. */
  launchUrl(baseUrl: string): string {
    const url = new URL('/open', baseUrl);
    url.searchParams.set('access', this.#derive('launch'));
    return url.href;
  }

  /** Exchange the value from a launch link for a cookie header, or nothing if it is wrong. */
  redeem(access: string): string | undefined {
    if (!equal(access, this.#derive('launch'))) return undefined;
    return serializeCookie(this.cookieName, this.#derive('cookie'), { secure: false, maxAgeSeconds: 30 * 86_400 });
  }

  async authenticate(request: RequestLike): Promise<Identity | undefined> {
    const cookie = parseCookies(request.headers['cookie']).get(this.cookieName);
    if (!cookie || !equal(cookie, this.#derive('cookie'))) return undefined;
    return { principal: this.#principal, csrfToken: this.#derive('csrf') };
  }
}
