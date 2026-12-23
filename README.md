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

![The workbench: an AI agent taken apart, with what the approvals need and what uses them](docs/images/overview.png)

## Start

You need Node.js 22.18 or newer, on macOS, Linux or Windows. FORGE is not on npm, so build it:

```sh
npm ci
npm run build
npm install --global ./build/forge-foundation-cli-1.0.0.tgz
forge doctor
forge workbench
```

The last command prints a link. It opens the workbench, which explains FORGE and creates a first application in
four steps. [Getting started](docs/getting-started.md) continues from here, and
[the documentation](docs/README.md) covers the rest.

## State

Version 1.0.0 is complete for its [documented scope](docs/PROGRESS.md) and not published to a package
registry. That page says what was tested, how, and what is missing. FORGE is in maintenance: fixes, but no
planned features. The main limits: one computer with SQLite, no sandbox for tools, and model support
verified with Ollama only.

## Work on FORGE

```sh
npm run build
npm run typecheck
npm run check
npm test
npm run smoke
```

`packages/` holds the libraries, `capabilities/` and `blueprints/` the templates, `apps/` the CLI and
the workbench, and `python/` the Python client. See [Architecture](docs/architecture.md).

## License

None. All rights are reserved by the owner, and nobody else has permission to use, copy or change this
code. The parts of others that it includes keep their own licenses.
