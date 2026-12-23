import type { ServerExtension } from './forge/http.ts';

/** Your HTTP routes. `/healthz` and `/readyz` are added for you. */
export const server: ServerExtension = {
  routes: () => [
    // Every route states who may call it: 'public', 'authenticated' or { permission: '…' }.
    { method: 'GET', path: '/hello', access: 'public', handler: () => ({ json: { hello: 'world' } }) },
  ],
};
