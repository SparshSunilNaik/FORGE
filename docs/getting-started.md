# Getting started

## Install

You need Node.js 22.18 or newer, with npm. Git is needed for release checks. FORGE needs no
administrator rights, no account and no paid service.

FORGE is not on npm. Install the [latest release](https://github.com/SparshSunilNaik/FORGE/releases/latest):

```sh
gh release download v1.0.0 -R SparshSunilNaik/FORGE
npm install --global ./forge-foundation-cli-1.0.0.tgz
forge doctor
```

Or build the repository, which is newer and carries the Apache license:

```sh
npm ci
npm run build
npm install --global ./build/forge-foundation-cli-1.0.1.tgz
forge doctor
```

On Windows, write the path to the archive as `.\build\forge-foundation-cli-1.0.1.tgz`. To install
without changing global packages, run `npm install <path to the archive>` in any folder and use
`npx forge`.

## In the browser

```sh
forge workbench
```

Open the link that it prints. **Create an application** leads through four steps: choose, configure, review and
build. Nothing is written before the third step, and then only what it showed. At the end you see the commands
that start your application. [More about the workbench](workbench.md).

The rest of this page does the same in a terminal.

## Create a first project

This one needs no model:

```sh
forge create hello --blueprint minimal-service
cd hello
npm test
npm start
```

Open http://127.0.0.1:4310/healthz. Stop with Ctrl+C.

`npm install` ran while the project was created. It fetched zod and TypeScript from npm. The FORGE
packages came from the CLI and are in `vendor/forge`, so the project does not need the CLI again.

## Create an agent

An agent needs a model that supports tools. Install [Ollama](https://ollama.com), start it, and fetch
a model yourself, because FORGE never downloads one: `ollama pull qwen3:4b`.

```sh
forge create my-agent --blueprint agent-harness
cd my-agent
npm run admin -- create-user ann --role admin
```

Set the model in `config/local.json`:

```json
{ "schemaVersion": 1, "models": { "model": "qwen3:4b" } }
```

Then run `npm start`, open http://127.0.0.1:4330, sign in, and give the agent a goal such as "Create a file named note.txt
that says hello". It asks for approval before it writes.

## What is yours

| Where | Who maintains it |
| --- | --- |
| `src/*.ts`, `public/`, `test/`, `config/`, the documentation | You. FORGE creates them once |
| `src/forge/` | FORGE. You may change it, and [upgrades](upgrades.md) merge or ask |
| `vendor/forge/` | FORGE. The packages, as archives with checksums |
| `.forge/` | FORGE. What it created, so that an upgrade can tell your changes apart. Commit it |
| `data/` | The running application. Git ignores it |

## Add a capability

```sh
forge list
forge add backup --dry-run
forge add backup
```

`forge add` also adds what a capability needs. To adopt an existing Node.js project that uses ES
modules, run `forge init --with storage --dry-run` in it.
