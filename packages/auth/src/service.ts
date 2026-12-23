import { randomBytes, timingSafeEqual } from 'node:crypto';
import { EventBus, ForgeError, Secret, randomId, sha256, systemClock, type Clock, type IdSource } from '@forge-foundation/core';
import type { Policy, Principal, PrincipalKind } from '@forge-foundation/permissions';
import type { MigrationSet, SqliteDatabase } from '@forge-foundation/storage';
import { DEFAULT_COST, checkPasswordRules, hashPassword, needsRehash, verifyPassword, type PasswordCost } from './password.ts';

export const authMigrations: MigrationSet = {
  namespace: 'forge.auth',
  migrations: [
    {
      version: 1,
      name: 'users, sessions and tokens',
      up: `CREATE TABLE forge_users (
        id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
        roles TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE forge_sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES forge_users (id) ON DELETE CASCADE,
        csrf TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX forge_sessions_user ON forge_sessions (user_id);
      CREATE TABLE forge_api_tokens (
        id TEXT PRIMARY KEY, family TEXT NOT NULL, name TEXT NOT NULL, principal_id TEXT NOT NULL, kind TEXT NOT NULL, roles TEXT NOT NULL, scope TEXT,
        secret_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER, last_used_at INTEGER, revoked_at INTEGER
      ) STRICT;
      CREATE TABLE forge_login_failures (username TEXT PRIMARY KEY COLLATE NOCASE, failures INTEGER NOT NULL, locked_until INTEGER NOT NULL) STRICT;`,
    },
  ],
};

export interface User {
  id: string;
  username: string;
  roles: string[];
  disabled: boolean;
  createdAt: string;
}

export interface Session {
  /** Give this to the browser in a cookie. Only its hash is stored. */
  token: Secret;
  csrfToken: string;
  expiresAt: string;
  principal: Principal;
}

export interface ApiToken {
  id: string;
  name: string;
  principalId: string;
  kind: PrincipalKind;
  roles: string[];
  scope?: string[];
  createdAt: string;
  expiresAt?: string;
  lastUsedAt?: string;
  revoked: boolean;
}

export interface AuthEvent {
  type:
    | 'auth.user_created' | 'auth.user_changed' | 'auth.login_succeeded' | 'auth.login_failed' | 'auth.login_locked'
    | 'auth.logout' | 'auth.sessions_revoked' | 'auth.token_created' | 'auth.token_revoked' | 'auth.token_rotated';
  principalId?: string;
  tokenId?: string;
}

export interface AuthServiceOptions {
  db: SqliteDatabase;
  /** Used to reject unknown role names when users and tokens are created. */
  policy: Policy;
  clock?: Clock;
  ids?: IdSource;
  /** Longest life of a session. Default 7 days. */
  sessionTtlMs?: number;
  /** A session ends after this long without use. Default 12 hours. */
  sessionIdleMs?: number;
  /** Failures before an account name is locked for a while. Default 5. */
  maxFailures?: number;
  /** First lock duration; it doubles with each further failure, up to one hour. Default 30 s. */
  lockMs?: number;
  passwordCost?: PasswordCost;
}

interface UserRow { id: string; username: string; password_hash: string; roles: string; disabled: number; created_at: number }
interface TokenRow {
  id: string; family: string; name: string; principal_id: string; kind: PrincipalKind; roles: string; scope: string | null;
  secret_hash: string; created_at: number; expires_at: number | null; last_used_at: number | null; revoked_at: number | null;
}

const newToken = () => randomBytes(32).toString('base64url');
const iso = (ms: number) => new Date(ms).toISOString();
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const toUser = (row: UserRow): User => ({
  id: row.id, username: row.username, roles: JSON.parse(row.roles) as string[], disabled: row.disabled === 1, createdAt: iso(row.created_at),
});
const toToken = (row: TokenRow): ApiToken => ({
  id: row.id, name: row.name, principalId: row.principal_id, kind: row.kind, roles: JSON.parse(row.roles) as string[],
  ...(row.scope === null ? {} : { scope: JSON.parse(row.scope) as string[] }),
  createdAt: iso(row.created_at),
  ...(row.expires_at === null ? {} : { expiresAt: iso(row.expires_at) }),
  ...(row.last_used_at === null ? {} : { lastUsedAt: iso(row.last_used_at) }),
  revoked: row.revoked_at !== null,
});

/** Marks sessions that were made for a header. Its hash covers it, so it cannot be put before another token. */
export const BEARER_PREFIX = 'fgs_';

/** Password users with sessions, and API tokens for people and services. Secrets are stored only as hashes. */
export class AuthService {
  /** Security events, for example to copy into the audit log. */
  readonly events = new EventBus<{ auth: AuthEvent }>();
  readonly #o: AuthServiceOptions;
  readonly #db: SqliteDatabase;
  readonly #clock: Clock;
  readonly #ids: IdSource;
  #decoy: Promise<string> | undefined;

  constructor(options: AuthServiceOptions) {
    this.#o = options;
    this.#db = options.db;
    this.#clock = options.clock ?? systemClock;
    this.#ids = options.ids ?? randomId;
  }

  #emit(event: AuthEvent): void {
    this.events.emit('auth', event);
  }

  #checkRoles(roles: readonly string[]): void {
    for (const role of roles) {
      if (!this.#o.policy.hasRole(role)) throw new ForgeError('ROLE_UNKNOWN', `There is no role "${role}".`, { category: 'validation' });
    }
  }

  async createUser(input: { username: string; password: string; roles: string[] }): Promise<User> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,99}$/.test(input.username)) {
      throw new ForgeError('USERNAME_INVALID', 'A username may contain letters, digits, dots, dashes, underscores and @.', { category: 'validation' });
    }
    this.#checkRoles(input.roles);
    checkPasswordRules(input.password);
    const hash = await hashPassword(input.password, this.#o.passwordCost);
    const id = this.#ids('usr');
    try {
      this.#db.run('INSERT INTO forge_users (id, username, password_hash, roles, created_at) VALUES (?, ?, ?, ?, ?)', [id, input.username, hash, JSON.stringify(input.roles), this.#clock.now()]);
    } catch (error) {
      if (error instanceof ForgeError && error.code === 'STORAGE_CONSTRAINT') throw new ForgeError('USERNAME_TAKEN', 'That username is taken.', { category: 'conflict' });
      throw error;
    }
    this.#emit({ type: 'auth.user_created', principalId: id });
    return this.getUser(id);
  }

  #userRow(id: string): UserRow {
    const row = this.#db.get<UserRow>('SELECT * FROM forge_users WHERE id = ?', [id]);
    if (!row) throw new ForgeError('USER_NOT_FOUND', 'There is no such user.', { category: 'not_found' });
    return row;
  }

  async getUser(id: string): Promise<User> {
    return toUser(this.#userRow(id));
  }

  async listUsers(): Promise<User[]> {
    return this.#db.all<UserRow>('SELECT * FROM forge_users ORDER BY username').map(toUser);
  }

  /**
   * Any change here ends the user's sessions, so that old authority does not linger. Only what is
   * given changes, so that two changes at the same time cannot undo each other.
   */
  async updateUser(id: string, change: { password?: string; roles?: string[]; disabled?: boolean }): Promise<User> {
    this.#userRow(id);
    if (change.roles) this.#checkRoles(change.roles);
    if (change.password !== undefined) checkPasswordRules(change.password);
    const hash = change.password === undefined ? null : await hashPassword(change.password, this.#o.passwordCost);
    this.#db.transaction(() => {
      this.#db.run('UPDATE forge_users SET password_hash = COALESCE(?, password_hash), roles = COALESCE(?, roles), disabled = COALESCE(?, disabled) WHERE id = ?', [
        hash, change.roles ? JSON.stringify(change.roles) : null, change.disabled === undefined ? null : change.disabled ? 1 : 0, id,
      ]);
      this.#db.run('DELETE FROM forge_sessions WHERE user_id = ?', [id]);
    });
    this.#emit({ type: 'auth.user_changed', principalId: id });
    return this.getUser(id);
  }

  /**
   * Check a password and open a new session. The token is always new, and `previousToken` is
   * revoked, so a token planted before login never becomes authenticated.
   *
   * With `bearer`, the token is for the `Authorization` header, as `requestAuthenticator` expects it. A
   * session that was ever in a cookie does not count there, because other servers may have seen it.
   */
  async login(input: { username: string; password: string; previousToken?: string; bearer?: boolean }): Promise<Session> {
    const refuse = () => new ForgeError('LOGIN_FAILED', 'The username or password is wrong, or the account is locked for now.', { category: 'unauthenticated' });
    const name = input.username.slice(0, 200);
    // Counted before the password is checked, and forgotten when it is right. Checking takes long
    // enough that many guesses at once would otherwise all start before the first one failed.
    if (!this.#reserveAttempt(name)) {
      this.#emit({ type: 'auth.login_locked' });
      throw refuse();
    }
    // More than one round only if the password hash changes in the meantime.
    for (let round = 0; round < 3; round++) {
      const row = this.#db.get<UserRow>('SELECT * FROM forge_users WHERE username = ?', [name]);
      // Do the same work for unknown names, so response time does not reveal which exist.
      const stored = row?.password_hash ?? (await (this.#decoy ??= hashPassword(newToken(), this.#o.passwordCost)));
      const valid = await verifyPassword(input.password, stored);
      if (!row || !valid) {
        this.#emit({ type: 'auth.login_failed', ...(row ? { principalId: row.id } : {}) });
        throw refuse();
      }
      const upgraded = needsRehash(stored, this.#o.passwordCost ?? DEFAULT_COST) ? await hashPassword(input.password, this.#o.passwordCost) : stored;
      // The account may have changed while the password was checked, so look again.
      const session = this.#db.transaction(() => {
        const current = this.#db.get<UserRow>('SELECT * FROM forge_users WHERE id = ?', [row.id]);
        if (!current || current.disabled === 1) return 'refused';
        if (current.password_hash !== stored) return undefined;
        if (upgraded !== stored) this.#db.run('UPDATE forge_users SET password_hash = ? WHERE id = ?', [upgraded, row.id]);
        this.#db.run('DELETE FROM forge_login_failures WHERE username = ?', [name]);
        if (input.previousToken) this.#db.run('DELETE FROM forge_sessions WHERE token_hash = ?', [sha256(input.previousToken)]);
        return this.#openSession(current, input.bearer ? BEARER_PREFIX : '');
      });
      if (session === 'refused') break;
      if (session) {
        this.#emit({ type: 'auth.login_succeeded', principalId: row.id });
        return session;
      }
    }
    this.#emit({ type: 'auth.login_failed' });
    throw refuse();
  }

  /** Count an attempt, unless the name is locked. The attempt that reaches the limit locks it for the next ones. */
  #reserveAttempt(username: string): boolean {
    const now = this.#clock.now();
    const limit = this.#o.maxFailures ?? 5;
    return this.#db.transaction(() => {
      const guard = this.#db.get<{ failures: number; locked_until: number }>('SELECT failures, locked_until FROM forge_login_failures WHERE username = ?', [username]);
      if (guard && guard.locked_until > now) return false;
      const failures = (guard?.failures ?? 0) + 1;
      const lock = failures < limit ? 0 : now + Math.min(3_600_000, (this.#o.lockMs ?? 30_000) * 2 ** Math.min(failures - limit, 20));
      this.#db.run(
        'INSERT INTO forge_login_failures VALUES (?, ?, ?) ON CONFLICT (username) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until',
        [username, failures, lock],
      );
      return true;
    });
  }

  #openSession(user: UserRow, prefix: string): Session {
    const now = this.#clock.now();
    const token = prefix + newToken();
    const csrf = newToken();
    const expires = now + (this.#o.sessionTtlMs ?? 7 * 86_400_000);
    this.#db.run('DELETE FROM forge_sessions WHERE expires_at <= ?', [now]);
    this.#db.run('INSERT INTO forge_sessions VALUES (?, ?, ?, ?, ?, ?)', [sha256(token), user.id, csrf, now, now, expires]);
    return { token: new Secret(token), csrfToken: csrf, expiresAt: iso(expires), principal: this.#principal(user) };
  }

  #principal(user: UserRow): Principal {
    return Object.freeze({ id: user.id, kind: 'user' as const, roles: JSON.parse(user.roles) as string[] });
  }

  /** Roles are read on every call, so changes apply at once. */
  async authenticateSession(token: string): Promise<{ principal: Principal; csrfToken: string } | undefined> {
    const now = this.#clock.now();
    const hash = sha256(token);
    const row = this.#db.get<UserRow & { csrf: string; last_seen_at: number; expires_at: number }>(
      'SELECT u.*, s.csrf, s.last_seen_at, s.expires_at FROM forge_sessions s JOIN forge_users u ON u.id = s.user_id WHERE s.token_hash = ?',
      [hash],
    );
    if (!row) return undefined;
    if (row.disabled === 1 || row.expires_at <= now || row.last_seen_at + (this.#o.sessionIdleMs ?? 43_200_000) <= now) {
      this.#db.run('DELETE FROM forge_sessions WHERE token_hash = ?', [hash]);
      return undefined;
    }
    // Avoid a write per request.
    if (now - row.last_seen_at > 60_000) this.#db.run('UPDATE forge_sessions SET last_seen_at = ? WHERE token_hash = ?', [now, hash]);
    return { principal: this.#principal(row), csrfToken: row.csrf };
  }

  async logout(token: string): Promise<void> {
    const row = this.#db.get<{ user_id: string }>('DELETE FROM forge_sessions WHERE token_hash = ? RETURNING user_id', [sha256(token)]);
    if (row) this.#emit({ type: 'auth.logout', principalId: row.user_id });
  }

  async revokeSessions(userId: string): Promise<number> {
    const { changes } = this.#db.run('DELETE FROM forge_sessions WHERE user_id = ?', [userId]);
    this.#emit({ type: 'auth.sessions_revoked', principalId: userId });
    return changes;
  }

  /**
   * Create a token for a service, or, with `userId`, for a program acting for a person. The latter
   * never has more than that person has at the moment it is used. The plain token is returned once
   * and cannot be recovered.
   */
  async createToken(input: { name: string; userId?: string; roles: string[]; scope?: string[]; ttlMs?: number }): Promise<{ token: Secret; info: ApiToken }> {
    if (!input.name.trim() || input.name.length > 100) throw new ForgeError('TOKEN_NAME_INVALID', 'A token needs a name of at most 100 characters.', { category: 'validation' });
    this.#checkRoles(input.roles);
    if (input.userId !== undefined) {
      const { roles } = await this.getUser(input.userId);
      const missing = input.roles.find((role) => !roles.includes(role));
      if (missing !== undefined) throw new ForgeError('TOKEN_EXCEEDS_USER', `This person does not have the role "${missing}".`, { category: 'validation' });
    }
    return this.#insertToken(input);
  }

  #insertToken(input: { name: string; userId?: string; roles: string[]; scope?: string[]; ttlMs?: number; family?: string }): { token: Secret; info: ApiToken } {
    if (input.ttlMs !== undefined && !(input.ttlMs > 0)) throw new ForgeError('TOKEN_TTL_INVALID', 'A token lifetime must be positive.', { category: 'validation' });
    const id = randomBytes(6).toString('hex');
    const family = input.family ?? id;
    const secret = newToken();
    const now = this.#clock.now();
    this.#db.run(
      'INSERT INTO forge_api_tokens (id, family, name, principal_id, kind, roles, scope, secret_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id, family, input.name, input.userId ?? `service:${family}`, input.userId === undefined ? 'service' : 'user', JSON.stringify(input.roles), input.scope ? JSON.stringify(input.scope) : null,
        sha256(secret), now, input.ttlMs === undefined ? null : now + input.ttlMs,
      ],
    );
    this.#emit({ type: 'auth.token_created', tokenId: id });
    return { token: new Secret(`fgt_${id}_${secret}`), info: toToken(this.#tokenRow(id)) };
  }

  #tokenRow(id: string): TokenRow {
    const row = this.#db.get<TokenRow>('SELECT * FROM forge_api_tokens WHERE id = ?', [id]);
    if (!row) throw new ForgeError('TOKEN_NOT_FOUND', 'There is no such token.', { category: 'not_found' });
    return row;
  }

  async listTokens(): Promise<ApiToken[]> {
    return this.#db.all<TokenRow>('SELECT * FROM forge_api_tokens ORDER BY created_at DESC').map(toToken);
  }

  async authenticateToken(token: string): Promise<Principal | undefined> {
    const match = /^fgt_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/.exec(token);
    if (!match) return undefined;
    const row = this.#db.get<TokenRow>('SELECT * FROM forge_api_tokens WHERE id = ?', [match[1]!]);
    const now = this.#clock.now();
    if (!row || !sameHash(row.secret_hash, sha256(match[2]!))) return undefined;
    if (row.revoked_at !== null && row.revoked_at <= now) return undefined;
    if (row.expires_at !== null && row.expires_at <= now) return undefined;
    if (now - (row.last_used_at ?? 0) > 60_000) this.#db.run('UPDATE forge_api_tokens SET last_used_at = ? WHERE id = ?', [now, row.id]);
    return this.#tokenPrincipal(row);
  }

  /**
   * The present authority of whoever started work that continues later. Store `id` and `token` of
   * their principal and pass both, so that work started with a token stays within that token.
   * Returns nothing once the account is disabled or the token is revoked or expired.
   */
  async currentPrincipal(who: { id: string; token?: string | null | undefined }): Promise<Principal | undefined> {
    if (who.token === undefined || who.token === null) {
      const user = this.#db.get<UserRow>('SELECT * FROM forge_users WHERE id = ?', [who.id]);
      return user && user.disabled === 0 ? this.#principal(user) : undefined;
    }
    const now = this.#clock.now();
    const token = this.#db.get<TokenRow>(
      `SELECT * FROM forge_api_tokens WHERE family = ? AND principal_id = ? AND (revoked_at IS NULL OR revoked_at > ?) AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      [who.token, who.id, now, now],
    );
    return token && this.#tokenPrincipal(token);
  }

  #tokenPrincipal(row: TokenRow): Principal | undefined {
    let roles = JSON.parse(row.roles) as string[];
    if (row.kind === 'user') {
      const user = this.#db.get<UserRow>('SELECT * FROM forge_users WHERE id = ?', [row.principal_id]);
      if (!user || user.disabled === 1) return undefined;
      const held = JSON.parse(user.roles) as string[];
      roles = roles.filter((role) => held.includes(role));
    }
    return Object.freeze({ id: row.principal_id, kind: row.kind, roles, token: row.family, ...(row.scope === null ? {} : { scope: JSON.parse(row.scope) as string[] }) });
  }

  async revokeToken(id: string): Promise<void> {
    this.#tokenRow(id);
    this.#db.run('UPDATE forge_api_tokens SET revoked_at = min(COALESCE(revoked_at, ?), ?) WHERE id = ?', [this.#clock.now(), this.#clock.now(), id]);
    this.#emit({ type: 'auth.token_revoked', tokenId: id });
  }

  /** Issue a replacement with the same authority. The old token keeps working for `graceMs`. */
  async rotateToken(id: string, options: { graceMs?: number } = {}): Promise<{ token: Secret; info: ApiToken }> {
    const row = this.#tokenRow(id);
    const now = this.#clock.now();
    if (row.revoked_at !== null) throw new ForgeError('TOKEN_REVOKED', 'The token is already revoked.', { category: 'conflict' });
    if (row.expires_at !== null && row.expires_at <= now) throw new ForgeError('TOKEN_EXPIRED', 'The token has expired. Create a new one.', { category: 'conflict' });
    const next = this.#insertToken({
      name: row.name, family: row.family, ...(row.kind === 'user' ? { userId: row.principal_id } : {}), roles: JSON.parse(row.roles) as string[],
      ...(row.scope === null ? {} : { scope: JSON.parse(row.scope) as string[] }),
      ...(row.expires_at === null ? {} : { ttlMs: row.expires_at - row.created_at }),
    });
    this.#db.run('UPDATE forge_api_tokens SET revoked_at = ? WHERE id = ?', [now + (options.graceMs ?? 0), id]);
    this.#emit({ type: 'auth.token_rotated', tokenId: id });
    return next;
  }
}
