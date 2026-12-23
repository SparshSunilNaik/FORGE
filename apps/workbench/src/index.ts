import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { bearerToken } from '@forge-foundation/auth';
import { createApp, type App, type Logger } from '@forge-foundation/core';
import { Http, httpCapability } from '@forge-foundation/http';
import { environmentChecks, listFiles, resolveCapabilities, resolvePackages, type Assets } from '@forge-foundation/project';
import { z } from 'zod';
import { Projects } from './projects.ts';
import { Registry, forgeHome } from './registry.ts';
import { VERSION } from './version.ts';

export { Projects, Registry, VERSION, forgeHome };
export type { CheckRun, Operations, ProjectSummary, UpgradePreview } from './projects.ts';
export type { Registration } from './registry.ts';

export interface WorkbenchOptions {
  assets: Assets;
  /** The built web files. */
  webDir: string;
  /** Holds the list of projects. */
  home: string;
  port?: number;
  logger?: Logger;
}

function catalog(assets: Assets) {
  const resolved = (ids: readonly string[]) => resolveCapabilities(assets, ids).map((item) => item.id);
  return {
    version: assets.version,
    blueprints: [...assets.blueprints.values()].map((item) => ({
      id: item.id, title: item.title, description: item.description, version: item.version, chosen: item.capabilities, capabilities: resolved(item.capabilities), files: listFiles(item.dir).sort(),
    })),
    capabilities: [...assets.capabilities.values()].map((item) => ({
      id: item.id, title: item.title, description: item.description, requires: item.requires, packages: resolvePackages(assets, item.packages), files: item.files.map(({ to, owner }) => ({ path: to, owner })),
    })),
  };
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
          { method: 'GET', path: '/api/session', access, handler: () => ({ json: { version: VERSION, node: process.versions.node, platform: `${process.platform} ${process.arch}`, home: options.home } }) },
          { method: 'GET', path: '/api/catalog', access, handler: () => ({ json: catalog(options.assets) }) },
          { method: 'GET', path: '/api/environment', access, handler: async () => ({ json: { checks: await environmentChecks() } }) },
          { method: 'GET', path: '/api/projects', access, handler: () => ({ json: { projects: projects.list() } }) },
          {
            method: 'POST', path: '/api/projects', access,
            handler: async (context) => {
              const { path } = await context.body(z.strictObject({ path: z.string().trim().min(1).max(4096) }));
              return { status: 201, json: registry.add(path) };
            },
          },
          { method: 'GET', path: '/api/projects/:id', access, handler: ({ params }) => ({ json: projects.detail(params['id']!) }) },
          { method: 'DELETE', path: '/api/projects/:id', access, handler: ({ params }) => (projects.forget(params['id']!), { status: 204 }) },
          { method: 'GET', path: '/api/projects/:id/checks/:kind', access, handler: ({ params }) => ({ json: { run: projects.checks(params['id']!, Kind.parse(params['kind'])) } }) },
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
  });  keys.set(app, key.toString());
  return app;
}

const keys = new WeakMap<App, string>();

/** The link that signs a browser tab in, for as long as the workbench runs. Treat it like a password. */
export function launchUrl(app: App): string {
  // Browsers do not send the part after "#" to servers or to other pages.
  return `${app.get(Http).url}/#/open/${keys.get(app)}`;
}
