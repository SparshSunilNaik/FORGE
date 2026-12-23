# FORGE

FORGE creates and maintains local-first AI applications and agent harnesses. It brings the parts that
each of them needs: storage, permissions, approvals, durable jobs, an audit log, model access, backups
and safe upgrades. The applications run on their own and do not need FORGE afterwards.

```sh
forge workbench                                  # in the browser, step by step
forge create my-agent --blueprint agent-harness  # or as one command
```

The second line gives you an agent that uses tools within the permissions of the person it works for, waits for
approval before risky steps, continues after a crash, and records what happened. It works with local
models through [Ollama](https://ollama.com). No account, paid service or central server is involved.

**[See FORGE at sparshsunilnaik.github.io/FORGE](https://sparshsunilnaik.github.io/FORGE/)**: take an application apart, put
your own together, and read the documentation.

![The workbench: an AI agent taken apart, with what the approvals need and what uses them](docs/images/overview.png)

## Start

You need Node.js 22.18 or newer. FORGE is not on npm. Download the
[latest release](https://github.com/SparshSunilNaik/FORGE/releases/latest) and install it:

```sh
gh release download v1.0.1 -R SparshSunilNaik/FORGE
npm install --global ./forge-foundation-cli-1.0.1.tgz
forge doctor
forge workbench
```

Or build this repository:

```sh
npm ci
npm run build
npm install --global ./build/forge-foundation-cli-1.0.1.tgz
```

`forge workbench` prints a link. It opens the workbench, which explains FORGE and creates a first application in
four steps. [Getting started](docs/getting-started.md) continues from here, and
[the documentation](docs/README.md) covers the rest.

## What you can start from

| Blueprint | What it builds | It needs |
| --- | --- | --- |
| `agent-harness` | An agent with tools, permissions, human approval, durable runs, an audit log and a console | A model that supports tools, and one account |
| `local-ai-web` | A private chat page with saved conversations | Any chat model |
| `minimal-service` | A small HTTP service with health checks, settings and logs | Nothing apart from Node.js |

Each is ordinary TypeScript with its own tests. Add [capabilities](docs/capabilities.md) at any time with `forge add`.

## State

The latest release is 1.0.1. It is complete for its [documented scope](docs/PROGRESS.md) and not published to a package
registry. That page says what was tested, how, and what is missing. FORGE is in maintenance: fixes, but no
planned features. The main limits: one computer with SQLite, no sandbox for tools, and model support
verified with Ollama only. Version 1.0.1 was tested on macOS with Node.js 26. Linux, Windows and older versions
of Node.js were last tested with an earlier commit.

## Work on FORGE

```sh
npm run build
npm run typecheck
npm run check
npm test
npm run smoke
```

`packages/` holds the libraries, `capabilities/` and `blueprints/` the templates, `apps/` the CLI and
the workbench, `python/` the Python client, and `website/` the website. See [Contributing](CONTRIBUTING.md) and
[Architecture](docs/architecture.md).

## License

[Apache License 2.0](LICENSE). FORGE is free and open source, for commercial use too, under the terms of that
license. Copyright 2026 Sparsh Sunil Naik. The parts of others that it includes keep
[their own licenses](docs/evidence/dependencies.md).

Applications that you create contain code from FORGE. Keep `vendor/forge/LICENSE` and `vendor/forge/NOTICE` when you
pass them on. For your own code, choose any license you like.

The license holds from version 1.0.1 on. The published archives of 0.9.0 and 1.0.0 are older and
do not contain it.
