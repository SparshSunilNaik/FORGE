import { join } from 'node:path';
import { APPROVAL_STATUSES, Approvals } from '@forge-foundation/approvals';
import { Audit } from '@forge-foundation/audit';
import { Auth, parseCookies, requestAuthenticator, serializeCookie, sessionCookieName } from '@forge-foundation/auth';
import { ForgeError } from '@forge-foundation/core';
import { Jobs } from '@forge-foundation/jobs';
import { Models } from '@forge-foundation/models';
import { Observability } from '@forge-foundation/observability';
import { describePrincipal } from '@forge-foundation/permissions';
import { Tools } from '@forge-foundation/tools';
import { z } from 'zod';
import { Agent } from './agent.ts';
import { projectRoot } from './forge/foundation.ts';
import type { ServerExtension } from './forge/http.ts';
import { policy } from './policy.ts';

/** Browsers send `Secure` cookies only over HTTPS. Set this when a TLS proxy is in front. */
const secure = process.env['__FORGE_ENV_PREFIX__SECURE_COOKIES'] === 'true';
const Limit = z.strictObject({ limit: z.coerce.number().int().min(1).max(200).default(50) });

export const server: ServerExtension = {
  uses: [Agent, Auth, Approvals, Audit, Jobs, Tools, Models, Observability],
  policy,
  authenticate: ({ get, app }) => requestAuthenticator(get(Auth), sessionCookieName(app.name, secure)),
  staticDir: join(projectRoot, 'public'),
  routes: ({ get, app }) => {
    const [agent, auth, approvals] = [get(Agent), get(Auth), get(Approvals)];
    const cookieName = sessionCookieName(app.name, secure);
    return [
      {
        method: 'POST',
        path: '/api/login',
        access: 'public',
        handler: async (context) => {
          const input = await context.body(z.strictObject({ username: z.string().min(1).max(100), password: z.string().min(1).max(1000) }));
          const previousToken = parseCookies(context.request.headers['cookie']).get(cookieName);
          const session = await auth.login({ ...input, ...(previousToken ? { previousToken } : {}) });
          return { json: { expiresAt: session.expiresAt }, headers: { 'set-cookie': serializeCookie(cookieName, session.token.reveal(), { secure }) } };
        },
      },
      {
        method: 'POST',
        path: '/api/logout',
        access: 'authenticated',
        handler: async ({ request }) => {
          const token = parseCookies(request.headers['cookie']).get(cookieName);
          if (token) await auth.logout(token);
          return { status: 204, headers: { 'set-cookie': serializeCookie(cookieName, '', { secure, maxAgeSeconds: 0 }) } };
        },
      },
      {
        method: 'GET',
        path: '/api/session',
        access: 'authenticated',
        handler: async ({ principal, identity }) => ({
          json: {
            app: app.name, version: app.version, principal: { ...describePrincipal(principal), roles: principal.roles }, csrfToken: identity!.csrfToken ?? null,
            can: { decide: policy.can(principal, 'approvals:decide'), audit: policy.can(principal, 'audit:read'), create: policy.can(principal, 'runs:create') },
          },
        }),
      },
      {
        method: 'GET',
        path: '/api/models',
        access: { permission: 'runs:create' },
        handler: async ({ signal }) => ({ json: { models: (await get(Models).listModels(signal)).filter((model) => model.capabilities.tools !== 'no') } }),
      },
      {
        method: 'GET',
        path: '/api/tools',
        access: { permission: 'tools:list' },
        handler: () => ({ json: { tools: get(Tools).registry.list().map((tool) => get(Tools).registry.describe(tool.id)) } }),
      },
      {
        method: 'GET',
        path: '/api/runs',
        access: 'authenticated',
        handler: (context) => {
          const { limit } = context.parseQuery(Limit);
          const all = policy.can(context.principal, 'runs:read');
          if (!all) context.authorize('runs:read', { ownerId: context.principal.id });
          return { json: { runs: agent.list({ limit, ...(all ? {} : { ownerId: context.principal.id }) }) } };
        },
      },
      {
        method: 'POST',
        path: '/api/runs',
        access: { permission: 'runs:create' },
        handler: async (context) => {
          const input = await context.body(z.strictObject({ goal: z.string().trim().min(1).max(20_000), model: z.string().max(200).optional(), idempotencyKey: z.string().min(1).max(200).optional() }));
          return { status: 202, json: await agent.create(context.principal, input) };
        },
      },
      {
        method: 'GET',
        path: '/api/runs/:id',
        access: 'authenticated',
        handler: (context) => {
          const run = agent.get(context.params['id']!);
          // Someone else's run looks the same as one that does not exist.
          if (!policy.can(context.principal, 'runs:read', { ownerId: run.ownerId })) throw new ForgeError('RUN_NOT_FOUND', 'There is no such run.', { category: 'not_found' });
          return { json: { ...run, ...agent.transcript(run.id) } };
        },
      },
      { method: 'POST', path: '/api/runs/:id/cancel', access: 'authenticated', handler: async ({ params, principal }) => ({ json: await agent.cancel(params['id']!, principal) }) },
      {
        method: 'GET',
        path: '/api/approvals',
        access: 'authenticated',
        handler: async (context) => {
          const { status, limit } = context.parseQuery(Limit.extend({ status: z.enum(APPROVAL_STATUSES).optional() }));
          const all = policy.can(context.principal, 'approvals:read');
          if (!all) context.authorize('approvals:read', { ownerId: context.principal.id });
          return { json: { approvals: await approvals.list({ limit, ...(status ? { status } : {}), ...(all ? {} : { ownerId: context.principal.id }) }) } };
        },
      },
      {
        method: 'POST',
        path: '/api/approvals/:id/decide',
        access: { permission: 'approvals:decide' },
        handler: async (context) => {
          const input = await context.body(z.strictObject({ decision: z.enum(['approve', 'deny']), digest: z.string(), seen: z.string().optional(), note: z.string().max(1000).optional() }));
          const shown = await approvals.get(context.params['id']!);
          if (shown.digest !== input.digest) throw new ForgeError('APPROVAL_MISMATCH', 'This is not the request that was shown. Reload and look again.', { category: 'conflict' });
          return { json: await approvals.decide(shown.id, { decision: input.decision, approver: context.principal, ...(input.note ? { note: input.note } : {}), ...(input.seen ? { seen: input.seen } : {}) }) };
        },
      },
      {
        // The exact arguments, including anything that looks like a secret, for the person who decides.
        method: 'GET',
        path: '/api/approvals/:id/arguments',
        access: { permission: 'approvals:decide' },
        handler: async ({ params, principal }) => {
          if (principal.kind !== 'user' || principal.token !== undefined) throw new ForgeError('APPROVER_NOT_ALLOWED', 'Only a person who signed in can see these.', { category: 'forbidden' });
          const { args, seen } = await approvals.operation(params['id']!);
          get(Audit).record({ actor: describePrincipal(principal), action: 'approval.arguments_shown', resource: { type: 'approval', id: params['id']! }, outcome: 'success', correlationId: (await approvals.get(params['id']!)).correlationId });
          return { json: { args, seen } };
        },
      },
      {
        method: 'GET',
        path: '/api/jobs',
        access: { permission: 'jobs:read' },
        handler: async (context) => ({ json: { stats: await get(Jobs).queue.stats(), jobs: await get(Jobs).queue.list(context.parseQuery(Limit)) } }),
      },
      {
        method: 'GET',
        path: '/api/audit',
        access: { permission: 'audit:read' },
        handler: async (context) => {
          const query = context.parseQuery(Limit.extend({ correlationId: z.string().optional(), actorId: z.string().optional(), action: z.string().optional(), cursor: z.string().optional() }));
          return { json: await get(Audit).query(Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined))) };
        },
      },
      { method: 'GET', path: '/metrics', access: { permission: 'metrics:read' }, handler: () => ({ text: get(Observability).metrics.render() }) },
    ];
  },
};
