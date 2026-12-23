# Capabilities

A capability is a part of an application with a name, a type and a life cycle. The application starts
capabilities in the order of what they require and stops them in reverse.

| Capability | Adds | Requires |
| --- | --- | --- |
<!-- generated:capabilities -->
| `approvals` | Durable human approval, bound to the exact operation and spent once. | storage, permissions |
| `audit` | Append-only, redacted record of security-relevant actions. | storage |
| `auth` | Password users, sessions and API tokens, stored only as hashes. | storage, permissions |
| `backup` | Verified snapshots with retention, and safe restore. | storage |
| `http` | Routes, health endpoints, event streams and static files, closed by default. |  |
| `jobs` | Durable local queue with retries, schedules and crash recovery. | storage |
| `local-access` | Lets only the person running the application use it, through a private link. |  |
| `mcp` | Tools from external MCP servers, allowed one by one and run through the gateway. | tools |
| `models` | Ollama or any OpenAI-compatible endpoint. Never falls back to another provider. |  |
| `permissions` | Roles, permissions, ownership and delegation, in one policy file. |  |
| `storage` | SQLite with migrations, transactions and integrity checks. |  |
| `tools` | Typed tools behind one gateway for permissions, approval, limits and audit. | permissions, approvals, audit |
<!-- /generated -->

`forge inspect <capability>` shows its files. [The workbench](workbench.md) draws how they rest on
each other.

## In a generated project

`forge add` writes `src/forge/<name>.ts`, which reads the settings and creates the capability.
Capabilities that need decisions from you also create a file of yours, once:

| File | Holds |
| --- | --- |
| `src/server.ts` | HTTP routes. Each states who may call it |
| `src/migrations.ts` | Your tables |
| `src/policy.ts` | Roles and permissions |
| `src/tools.ts` | Tools that agents can use |
| `src/jobs.ts` | Background jobs |

## Write your own

<!-- example: capability.ts -->
```ts
import { capabilityKey, createApp, defineCapability } from '@forge-foundation/core';

interface Greeter {
  greet(name: string): string;
}

/** The key carries the type, so `app.get(Greeting)` returns a Greeter. */
export const Greeting = capabilityKey<Greeter>('greeting');

export const greeting = (options: { word: string }) =>
  defineCapability({
    key: Greeting,
    version: '1.0.0',
    description: 'Greets people',
    // Get other services from the context, and list them in `requires` so that they start first.
    setup: ({ logger }) => ({
      greet: (name) => {
        logger.debug('Greeting', { name });
        return `${options.word}, ${name}`;
      },
    }),
    start: () => console.log('started'),
    stop: () => console.log('stopped'),
    health: () => ({ status: 'ok' }),
  });

const app = createApp({ name: 'example', version: '1.0.0', capabilities: [greeting({ word: 'Hello' })] });
await app.start();
console.log(app.get(Greeting).greet('Ann'));
await app.stop();

// Output:
// started
// Hello, Ann
// stopped
```
<!-- /example -->

Rules that keep a capability easy to work with:

- Open files, connections and the like in `setup`. Begin background work in `start`.
- Undo both in `stop`. It also runs when another capability failed to start.
- Name what you need in `requires`. A missing or circular requirement is an error at start, not later.
- Return `degraded` from `health` when the application can go on, and `failed` when it cannot.

Put yours in the list that `src/app.ts` passes to `createApp`, next to `forgeCapabilities(settings)`.
FORGE's own capabilities use exactly the same functions, so any of them can be replaced: provide a
capability with the same key and leave FORGE's out with `forge remove`.
