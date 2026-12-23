import { capabilityKey, defineCapability, type Capability, type CapabilityContext, type CapabilityKey } from '@forge-foundation/core';
import type { Policy } from '@forge-foundation/permissions';
import { HttpServer, type Authenticator, type HttpServerOptions, type Route } from './server.ts';
import { VERSION } from './version.ts';

export * from './server.ts';
export { VERSION };

export const Http = capabilityKey<HttpServer>('http');

/** Liveness says the process answers. Readiness says the application can do its work. */
export function healthRoutes(context: Pick<CapabilityContext, 'health' | 'app'>): Route[] {
  return [
    { method: 'GET', path: '/healthz', access: 'public', handler: () => ({ json: { status: 'ok' } }) },
    {
      method: 'GET',
      path: '/readyz',
      access: 'public',
      handler: async () => {
        const report = await context.health();
        const ready = report.state === 'ready' && report.status !== 'failed';
        // Names and states only: details could tell an anonymous caller too much.
        const checks = Object.fromEntries(Object.entries(report.checks).map(([id, check]) => [id, check.status]));
        return { status: ready ? 200 : 503, json: { ready, status: report.status, checks } };
      },
    },
  ];
}

export interface HttpCapabilityOptions extends Omit<HttpServerOptions, 'routes' | 'authenticate' | 'policy' | 'logger'> {
  /** Services the routes use. They start before the server and stop after it. */
  uses?: ReadonlyArray<CapabilityKey<unknown>>;
  routes: (context: CapabilityContext) => Route[];
  authenticate?: (context: CapabilityContext) => Authenticator;
  policy?: Policy;
}

export function httpCapability(options: HttpCapabilityOptions): Capability<HttpServer> {
  const { uses, routes, authenticate, policy, ...rest } = options;
  return defineCapability({
    key: Http,
    version: VERSION,
    description: 'HTTP server',
    ...(uses ? { requires: uses } : {}),
    setup: (context) =>
      new HttpServer({
        ...rest,
        logger: context.logger,
        routes: [...healthRoutes(context), ...routes(context)],
        ...(authenticate ? { authenticate: authenticate(context) } : {}),
        ...(policy ? { policy } : {}),
      }),
    start: async (server, { logger }) => {
      logger.info('Listening', { url: await server.listen() });
    },
    stop: (server) => server.close(),
    health: (server) => ({ status: server.listening ? 'ok' : 'failed' }),
  });
}
