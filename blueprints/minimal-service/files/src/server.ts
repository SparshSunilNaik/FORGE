import type { ServerExtension } from './forge/http.ts';

const startedAt = Date.now();

/** HTTP routes. `/healthz` and `/readyz` are added for you. */
export const server: ServerExtension = {
  routes: ({ app }) => [
    // Every route states who may call it: 'public', 'authenticated' or { permission: '…' }.
    {
      method: 'GET',
      path: '/',
      access: 'public',
      handler: () => ({ json: { name: app.name, version: app.version, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) } }),
    },
  ],
};
