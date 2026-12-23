import { ForgeError } from '@forge-foundation/core';

export { VERSION } from './version.ts';

export type PrincipalKind = 'user' | 'service' | 'agent' | 'system';

/** Who is acting. Built by the authentication layer or by `delegate`, never from request data. */
export interface Principal {
  readonly id: string;
  readonly kind: PrincipalKind;
  readonly roles: readonly string[];
  /**
   * Upper bound on what this principal may do, whatever its roles allow.
   * Used for scoped tokens and for agents acting on someone's behalf.
   */
  readonly scope?: readonly string[];
  /**
   * Set when an API token was used instead of signing in. Names the token, and stays the same when
   * it is rotated. Some decisions, such as approvals, need the person and not a token.
   */
  readonly token?: string;
  /** The principal that delegated authority. */
  readonly onBehalfOf?: Principal;
}

export interface Resource {
  type?: string;
  id?: string;
  ownerId?: string;
}

export interface Decision {
  allowed: boolean;
  permission: string;
  reason: string;
}

export interface RoleDefinition {
  /**
   * `area:action`, with `*` matching one whole segment and a trailing `*` matching the rest.
   * Append `@own` to grant it only for resources the principal owns.
   */
  permissions: readonly string[];
  inherits?: readonly string[];
}

const SEGMENT = /^(\*|[a-zA-Z0-9_.-]+)$/;

function assertPattern(pattern: string): void {
  const base = pattern.endsWith('@own') ? pattern.slice(0, -4) : pattern;
  if (!base.split(':').every((segment) => SEGMENT.test(segment))) {
    throw new ForgeError('PERMISSION_INVALID', `"${pattern}" is not a valid permission.`, { category: 'validation' });
  }
}

export function permissionMatches(pattern: string, permission: string): boolean {
  const want = pattern.split(':');
  const have = permission.split(':');
  for (let i = 0; i < want.length; i++) {
    if (want[i] === '*' && i === want.length - 1) return have.length > i;
    if (have[i] === undefined || (want[i] !== '*' && want[i] !== have[i])) return false;
  }
  return want.length === have.length;
}

/** Role-based permissions with ownership and delegation. Denies anything not granted. */
export class Policy {
  readonly #roles = new Map<string, readonly string[]>();

  constructor(roles: Record<string, RoleDefinition>) {
    const expand = (name: string, trail: string[]): string[] => {
      const role = Object.hasOwn(roles, name) ? roles[name] : undefined;
      if (!role) throw new ForgeError('ROLE_UNKNOWN', `Role "${trail.at(-1)}" inherits unknown role "${name}".`, { category: 'validation' });
      if (trail.includes(name)) throw new ForgeError('ROLE_CYCLE', `Roles inherit each other: ${[...trail, name].join(' → ')}.`, { category: 'validation' });
      role.permissions.forEach(assertPattern);
      return [...role.permissions, ...(role.inherits ?? []).flatMap((parent) => expand(parent, [...trail, name]))];
    };
    for (const name of Object.keys(roles)) this.#roles.set(name, [...new Set(expand(name, []))]);
  }

  hasRole(name: string): boolean {
    return this.#roles.has(name);
  }

  check(principal: Principal, permission: string, resource: Resource = {}): Decision {
    const deny = (reason: string): Decision => ({ allowed: false, permission, reason });
    if (permission.includes('*') || permission.includes('@')) return deny('the requested permission is not specific');
    const covers = (patterns: readonly string[]) =>
      patterns.some((pattern) => {
        if (!pattern.endsWith('@own')) return permissionMatches(pattern, permission);
        return resource.ownerId !== undefined && ownerOf(principal) === resource.ownerId && permissionMatches(pattern.slice(0, -4), permission);
      });
    if (principal.scope && !covers(principal.scope)) return deny('outside the scope of this credential or delegation');
    if (principal.onBehalfOf) {
      // A delegate can never do more than the person behind it.
      const parent = this.check(principal.onBehalfOf, permission, resource);
      return parent.allowed ? { allowed: true, permission, reason: `delegated by ${principal.onBehalfOf.id}` } : deny(`${principal.onBehalfOf.id} does not have it`);
    }
    for (const role of principal.roles) {
      const granted = this.#roles.get(role);
      if (granted && covers(granted)) return { allowed: true, permission, reason: `role ${role}` };
    }
    return deny('no role grants it');
  }

  can(principal: Principal, permission: string, resource?: Resource): boolean {
    return this.check(principal, permission, resource).allowed;
  }

  require(principal: Principal, permission: string, resource?: Resource): void {
    const decision = this.check(principal, permission, resource);
    if (!decision.allowed) {
      throw new ForgeError('FORBIDDEN', `Not allowed: ${permission}.`, { category: 'forbidden', details: { permission } });
    }
  }
}

/** The person or service at the root of a delegation chain. Resources belong to them. */
export function ownerOf(principal: Principal): string {
  return principal.onBehalfOf ? ownerOf(principal.onBehalfOf) : principal.id;
}

/** Give an agent a subset of someone's authority. The scope can only narrow. */
export function delegate(from: Principal, to: { id: string; kind?: PrincipalKind; scope: readonly string[] }): Principal {
  to.scope.forEach(assertPattern);
  return Object.freeze({ id: to.id, kind: to.kind ?? 'agent', roles: [], scope: [...to.scope], onBehalfOf: from });
}

/** For work the application itself starts, such as scheduled maintenance. Give it an explicit scope. */
export function systemPrincipal(id: string, options: { roles: readonly string[]; scope?: readonly string[] }): Principal {
  return Object.freeze({ id: `system:${id}`, kind: 'system', roles: [...options.roles], ...(options.scope ? { scope: [...options.scope] } : {}) });
}

/** A flat form for audit records and API responses. */
export function describePrincipal(principal: Principal): { id: string; kind: PrincipalKind; onBehalfOf?: string } {
  return { id: principal.id, kind: principal.kind, ...(principal.onBehalfOf ? { onBehalfOf: ownerOf(principal) } : {}) };
}
