# Changelog

## 1.0.1, 2026-12-23

A correction for the Local AI assistant, and the first release with a license.

- **Fixed:** the page of `local-ai-web` opened with “session is not defined” and an empty menu of models, until a
  first message was sent. It now opens with its models. **Projects made with 1.0.0 keep the defect**, because the page
  is theirs: see [Upgrades](docs/upgrades.md).
- **Fixed:** the menu starts with the model from the settings, `models.model`, as its guide says. It would have started
  with the first model that is installed. A model that you choose in the page still counts more.
- A test in a real browser covers the first page, and `npm run check` finds undeclared names in the pages of blueprints.
- FORGE is open source, under the [Apache License 2.0](LICENSE). This holds for the repository from this version
  on. The archives of 0.9.0 and 1.0.0 were published before and do not contain the license.
- Generated applications contain `vendor/forge/LICENSE` and `vendor/forge/NOTICE`, which cover the parts that come
  from FORGE. Your own code stays yours to license. The packages and the command line carry both files too.
- [CONTRIBUTING.md](CONTRIBUTING.md) explains how to work on FORGE.

## 1.0.0, 2026-12-23

The first stable version. It includes everything of 0.9.1, which was never released.

**Security.** Applications made from `agent-harness` and `local-ai-web` no longer sign in with a cookie.
Browsers send cookies to every port of `127.0.0.1`, so another local server that you visited could act as you.
The page now keeps its key in its own tab and sends it in a header. **Projects made with 0.9 have to change
two files of their own**: see [Upgrades](docs/upgrades.md). `forge doctor` warns until they have.

- The workbench explains itself: what FORGE is, what you can build, what each part does and when you need it, what
  each check means, and what to do next.
- Creating an application has four steps: choose, configure, review and build. It checks the name while
  you type, says what extra parts bring along, and ends with the commands that start the application.
- Blueprints are compared by purpose, needs and limits. They are now called AI agent, Local AI assistant and Backend
  service. Their identifiers are the same as before.
- The drawing shows connections when you point at a part, has a legend, and is labelled “Exploded view” and
  “Assembled view”.
- Projects show the latest result of doctor and have the same actions everywhere. A missing folder is explained.
- Operations use plain words for states and events.
- Applications send pages from `localhost` and `[::1]` to the address where they listen, usually `127.0.0.1`, and refuse
  changes under the other names. Another program can answer there. `http.allowedHosts` allows a name.
- The link of `local-ai-web` is new at every start. Before, it worked until its key file was deleted.
- Pages are sent with `Cross-Origin-Opener-Policy: same-origin`.
- SDK: `requestAuthenticator` without a cookie name accepts, in the `Authorization` header, a session from
  `login({ bearer: true })`. `LocalAccess` has `exchange` and `authenticateHeader`. The cookie versions still work and are deprecated.
- `capability.json` and `blueprint.json` have a `guide` with plain explanations.

## 0.9.1, never released

- The workbench has a new design. It draws a project as an assembly, in which every block stands on the
  capabilities that it needs.
- Projects can be created in the workbench, after a preview of every file.
- Blueprints and capabilities show their files, settings, requirements and packages.
- Operations have filters, details and a view of everything that belongs to one request.
- Checks distinguish passed, advice, failed, skipped, not run and unsupported. A release is called ready
  only when every check ran.
- Showing a project no longer runs its code. Operations ask first.
- ⌘K, or Ctrl K, goes to any page, project, blueprint or capability.
- `RELEASE_CHECKS` in the project package lists the release checks.

## 0.9.0, 2026-12-23

The first complete version.

- Core packages for configuration, storage, backups, permissions, accounts, approvals, tools, MCP, jobs,
  models, audit, observability, HTTP and life cycle.
- The `forge` command: create, init, add, remove, list, inspect, doctor, dev, test, build, backup,
  restore, upgrade, release and workbench.
- Blueprints: `minimal-service`, `local-ai-web` and `agent-harness`.
- The workbench, a local view of projects and running applications.
- A Python client for agent harnesses, and JSON Schemas for other languages.
