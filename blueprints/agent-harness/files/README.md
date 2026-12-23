# __FORGE_TITLE__

An agent that works through tasks with tools, asks a person before it does anything risky, and keeps
a record of what happened. Created with FORGE.

## Run it

You need [Ollama](https://ollama.com) running with a model that supports tools, such as `qwen3:4b`.
This application never downloads models.

```sh
npm install
npm run admin -- create-user ann --role admin
npm start
```

Open http://127.0.0.1:4330 and sign in. Stop the application with Ctrl+C: unfinished runs continue at
the next start.

| Command | What it does |
| --- | --- |
| `npm start` | Run the application |
| `npm run admin` | Manage accounts and API tokens |
| `npm test` | Run the tests, with a scripted model and no inference |
| `npm run typecheck` | Check types |
| `npm run build` | Compile to `dist/`; run the result with `node dist/main.js` |

## How a run works

1. Someone states a goal. The run is saved, and a background job picks it up.
2. The model answers, or asks for tools. Each step is saved before the next begins.
3. Every tool call goes through one gateway. It checks permissions, arguments and time limits.
4. A high-risk call, such as writing a file, waits until a person approves that exact call.
5. The run ends with an answer, an error or a cancellation. The audit log links all of it.

A tool call starts at most once. If the application crashes while a tool runs, the model is told that
the outcome is unknown, because repeating the call could repeat its effect.

## Roles

`src/policy.ts` defines them: `requester` starts runs, `operator` also decides approvals, `auditor`
reads everything, and `admin` can do all of this. An agent can never do more than the person it works
for, or more than `agent.scope` allows.

## API

Use a session from the browser, or a token from `npm run admin -- create-token ci --role requester`.

```sh
curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"goal":"List the files in the workspace"}' http://127.0.0.1:4330/api/runs
```

| Route | Needs |
| --- | --- |
| `GET /api/runs`, `GET /api/runs/:id` | Your own runs, or `runs:read` for all |
| `POST /api/runs` | `runs:create` |
| `POST /api/runs/:id/cancel` | Your own run, or `runs:cancel` |
| `GET /api/approvals` | Your own, or `approvals:read` for all |
| `POST /api/approvals/:id/decide` | A signed-in person with `approvals:decide`, and the `digest` that was shown. If the request is `masked`, also `seen` from the next one |
| `GET /api/approvals/:id/arguments` | The same person. The exact arguments, and `seen` |
| `GET /api/tools`, `/api/jobs`, `/api/audit`, `/metrics` | `tools:list`, `jobs:read`, `audit:read`, `metrics:read` |
| `GET /healthz`, `GET /readyz` | Nothing |

## Settings

Put personal settings in `config/local.json`, which Git ignores, or in environment variables such as
`__FORGE_ENV_PREFIX__MODELS__MODEL=qwen3:4b`. They override `config/default.json`.

| Setting | Meaning |
| --- | --- |
| `models.model` | Model to use when a run names none |
| `agent.maxSteps` | Most model turns in one run |
| `agent.scope` | The most any agent may do |
| `approvals.requireSecondPerson` | Someone other than the run's owner must approve |

## Where things are

- `src/tools.ts` has the tools. Add yours there.
- `src/policy.ts` has the roles, and `src/agent.ts` the agent loop.
- `src/server.ts` has the HTTP routes, and `public/` the console.
- `src/forge/` is maintained by FORGE. You may edit it; upgrades then merge your changes or ask.

With the FORGE CLI, `forge add mcp` adds tools from MCP servers, and `forge backup` makes a verified
copy of the data. The application also backs itself up once a day to `data/backups`.

## License

This application contains code from FORGE, under the Apache License 2.0. When you pass it on, keep
`vendor/forge/LICENSE` and `vendor/forge/NOTICE`. For your own code, choose any license you like.
