import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { bearerToken } from '@forge-foundation/auth';
import { createApp, type App, type Logger } from '@forge-foundation/core';
import { Http, httpCapability } from '@forge-foundation/http';
import type { Assets } from '@forge-foundation/project';
import { z } from 'zod';
import { describeCatalog } from './catalog.ts';
import { Creations, quote } from './creations.ts';
import { Projects, computerChecks, stateOf } from './projects.ts';
import { Registry, forgeHome } from './registry.ts';
import { VERSION } from './version.ts';

export { Creations, Projects, Registry, VERSION, forgeHome, quote, stateOf };
export type { PlannedFile, Setting } from './catalog.ts';
export type { CreationPreview, CreationRequest, CreationRun } from './creations.ts';
export type { CheckRun, Operations, ProjectSummary, UpgradePreview } from './projects.ts';
export type { Registration } from './registry.ts';

export interface WorkbenchOptions {
  assets: Assets;
  /** The built web files. */
  webDir: string;
  /** Holds the list of projects. */
  home: string;
  port?: number;
  /** Folders below which the browser may create projects. The person's home folder unless given. */
  createIn?: string[];
  logger?: Logger;
}

/**
 * The workbench as an application. It listens on loopback only, and every route apart from the
 * page itself needs the key in the launch link. The key is made at every start and kept in memory.
 * The browser sends it in a header: a cookie would also reach every other server on this computer,
 * because browsers do not tell ports apart, and whoever holds it can run a project's code.
 */
export function createWorkbench(options: WorkbenchOptions): App {
  const registry = new Registry(join(options.home, 'projects.json'));
  const projects = new Projects(registry, options.assets);
  const creations = new Creations(options.assets, registry, options.createIn);
  const catalog = describeCatalog(options.assets);
  const Creation = { blueprint: z.string().max(64), name: z.string().trim().max(64), parent: z.string().trim().min(1).max(4096), capabilities: z.array(z.string().max(64)).max(50).default([]) };
  const Kind = z.enum(['doctor', 'release']);
  const access = 'authenticated' as const;
  const key = Buffer.from(randomBytes(32).toString('base64url'));
  const owner = Object.freeze({ id: 'user:local', kind: 'user' as const, roles: ['owner'] });
  const app = createApp({
    name: 'forge-workbench',
    version: VERSION,
    ...(options.logger ? { logger: options.logger } : {}),
    capabilities: [
      httpCapability({
        port: options.port ?? 4300,
        portFallback: true,
        staticDir: options.webDir,
        contentSecurityPolicy: "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        authenticate: () => async (request) => {
          const given = Buffer.from(bearerToken(request) ?? '');
          return given.length === key.length && timingSafeEqual(given, key) ? { principal: owner } : undefined;
        },
        routes: () => [
          { method: 'GET', path: '/api/session', access, handler: () => ({ json: { version: VERSION, node: process.versions.node, platform: `${process.platform} ${process.arch}`, home: options.home, createIn: creations.allowed } }) },
          { method: 'GET', path: '/api/catalog', access, handler: () => ({ json: catalog }) },
          { method: 'GET', path: '/api/environment', access, handler: async () => ({ json: { checks: await computerChecks() } }) },
          { method: 'GET', path: '/api/projects', access, handler: () => ({ json: { projects: projects.list() } }) },
          {
            method: 'POST', path: '/api/projects', access,
            handler: async (context) => {
              const { path } = await context.body(z.strictObject({ path: z.string().trim().min(1).max(4096) }));
              return { status: 201, json: registry.add(path) };
            },
          },
          // The preview only reads. Creating needs its confirmation, so a request cannot skip what the person saw.
          { method: 'POST', path: '/api/creations/preview', access, handler: async (context) => ({ json: creations.preview(await context.body(z.strictObject(Creation))) }) },
          {
            method: 'POST', path: '/api/creations', access,
            handler: async (context) => {
              const { confirm, install, ...request } = await context.body(z.strictObject({ ...Creation, confirm: z.string().regex(/^[0-9a-f]{64}$/), install: z.boolean() }));
              return { status: 201, json: creations.start(request, confirm, install) };
            },
          },
          { method: 'GET', path: '/api/creations/:id', access, handler: ({ params }) => ({ json: creations.get(params['id']!) }) },
          { method: 'GET', path: '/api/projects/:id', access, handler: ({ params }) => ({ json: projects.detail(params['id']!) }) },
          { method: 'DELETE', path: '/api/projects/:id', access, handler: ({ params }) => (projects.forget(params['id']!), { status: 204 }) },
          { method: 'GET', path: '/api/projects/:id/checks/:kind', access, handler: ({ params }) => ({ json: { run: projects.checks(params['id']!, Kind.parse(params['kind'])), ...(params['kind'] === 'release' ? { plan: projects.releasePlan } : {}) } }) },
          { method: 'POST', path: '/api/projects/:id/checks/:kind', access, handler: ({ params }) => ({ status: 202, json: { run: projects.startChecks(params['id']!, Kind.parse(params['kind'])) } }) },
          { method: 'GET', path: '/api/projects/:id/operations', access, handler: async ({ params }) => ({ json: await projects.operations(params['id']!) }) },
          {
            method: 'POST', path: '/api/projects/:id/connection', access,
            handler: async (context) => {
              const { token } = await context.body(z.strictObject({ token: z.string().trim().regex(/^[\x21-\x7e]{10,500}$/, 'This is not a token.') }));
              await projects.connect(context.params['id']!, token);
              return { status: 204 };
            },
          },
          { method: 'DELETE', path: '/api/projects/:id/connection', access, handler: ({ params }) => (projects.disconnect(params['id']!), { status: 204 }) },
        ],
      }),
    ],
  });
  keys.set(app, key.toString());
  return app;
}

const keys = new WeakMap<App, string>();

/** The link that signs a browser tab in, for as long as the workbench runs. Treat it like a password. */
export function launchUrl(app: App): string {
  // Browsers do not send the part after "#" to servers or to other pages.
  return `${app.get(Http).url}/#/open/${keys.get(app)}`;
}
