import { join } from 'node:path';
import { Local } from '@forge-foundation/auth';
import { Models } from '@forge-foundation/models';
import { Observability } from '@forge-foundation/observability';
import { z } from 'zod';
import { Chat } from './chat.ts';
import { projectRoot } from './forge/foundation.ts';
import type { ServerExtension } from './forge/http.ts';

export const server: ServerExtension = {
  uses: [Chat, Local, Models, Observability],
  authenticate: (context) => (request) => context.get(Local).authenticate(request),
  staticDir: join(projectRoot, 'public'),
  routes: ({ get, app }) => {
    const chat = get(Chat);
    const local = get(Local);
    const provider = get(Models);
    return [
      {
        method: 'GET',
        path: '/open',
        access: 'public',
        handler: ({ query }) => {
          const cookie = local.redeem(query.get('access') ?? '');
          if (!cookie) return { status: 403, text: 'This link is not valid. Use the one shown in the terminal.' };
          return { status: 303, text: '', headers: { location: '/', 'set-cookie': cookie } };
        },
      },
      {
        method: 'GET',
        path: '/api/session',
        access: 'authenticated',
        handler: async ({ identity, signal }) => {
          const health = await provider.health(signal);
          return { json: { app: app.name, csrfToken: identity!.csrfToken, provider: { id: provider.id, locality: provider.locality, ...health } } };
        },
      },
      {
        method: 'GET',
        path: '/api/models',
        access: 'authenticated',
        // Embedding models cannot answer.
        handler: async ({ signal }) => ({ json: { models: (await provider.listModels(signal)).filter((model) => model.capabilities.structuredOutput !== 'no') } }),
      },
      { method: 'GET', path: '/api/conversations', access: 'authenticated', handler: () => ({ json: { conversations: chat.list() } }) },
      { method: 'POST', path: '/api/conversations', access: 'authenticated', handler: () => ({ status: 201, json: chat.create() }) },
      { method: 'GET', path: '/api/conversations/:id', access: 'authenticated', handler: ({ params }) => ({ json: chat.read(params['id']!) }) },
      {
        method: 'PATCH',
        path: '/api/conversations/:id',
        access: 'authenticated',
        handler: async (context) => chat.rename(context.params['id']!, (await context.body(z.strictObject({ title: z.string().trim().min(1).max(200) }))).title),
      },
      { method: 'DELETE', path: '/api/conversations/:id', access: 'authenticated', handler: ({ params }) => chat.delete(params['id']!) },
      {
        method: 'POST',
        path: '/api/conversations/:id/messages',
        access: 'authenticated',
        handler: async (context) => {
          const input = await context.body(z.strictObject({ content: z.string().trim().min(1).max(200_000), model: z.string().max(200).optional() }));
          const updates = chat.send(context.params['id']!, { ...input, signal: context.signal });
          // Wait for the first update, so that problems before it are ordinary error responses.
          const first = await updates.next();
          const stream = context.events();
          if (!first.done) await stream.send(first.value.type, first.value);
          for await (const update of updates) await stream.send(update.type, update);
          stream.close();
        },
      },
      { method: 'GET', path: '/metrics', access: 'authenticated', handler: () => ({ text: get(Observability).metrics.render() }) },
    ];
  },
};
