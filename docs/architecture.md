# Architecture and decisions

```text
   forge (CLI)  ──────────────  workbench (optional, in the browser)
        │                            │
        └────── project engine ──────┘        creates, checks, upgrades
                     │
          blueprints + capabilities           templates, copied into projects
                     │
   ─ ─ ─ ─ ─ ─ ─ ─ ─ ┼ ─ ─ ─ ─ ─ ─ ─ ─        below: inside your application
                     │
   your code ── src/forge/ ── packages in vendor/forge/
```

A generated application contains everything it needs. It has no connection to the CLI, the workbench
or any FORGE server, because there is none.

**Packages.** `core` has the life cycle and errors, and depends only on zod. `permissions`, `storage`,
`http` and `config` stand on it, and the others on those. `npm run check` refuses circular
dependencies, undeclared imports and packages without tests.

**One request, one id.** A correlation id begins with a request and is stored with its run, approvals,
jobs and audit events.

## Decisions

Each one states what was given up.

**TypeScript on Node.js for everything.** The CLI, applications and browser share one language and one
set of types, and Node.js 22 runs TypeScript directly. Python programs use the
[HTTP API](python.md) instead of a second implementation that would lag behind.

**SQLite, through `node:sqlite`.** Nothing to install, one file to back up, real transactions. One
computer only. Node.js 22 and 24 still call the module experimental, so `storage` is the only package
that touches it. PostgreSQL was left out, because an interface without a tested second implementation
is a guess.

**Packages travel inside the project.** `vendor/forge/*.tgz` makes a project work without a registry
and keeps old projects buildable. It adds about a quarter of a megabyte to a repository.

**Two owners of files.** FORGE maintains `src/forge/`, you own the rest. This is what makes upgrades
safe: there is no guessing about whose change wins. The price is that improvements to files you own
reach new projects only.

**Three-way merges, all or nothing.** `.forge/base` keeps what was generated, so that a merge knows
your changes. A journal makes the change of many files recoverable.

**A small HTTP server instead of a framework.** Routes must state who may call them, and there is no
default. It does JSON, event streams and files, and nothing else. Use a framework when you need one.

**Jobs in the same database.** Work and data commit together. Throughput is limited to what one SQLite
file can take, which is plenty for one computer.

**At least once for jobs, at most once for tools and approvals.** Repeating a job is safe if it is
written for that. Repeating a tool call that an agent asked for may not be. So FORGE reports an unknown
outcome instead of trying again.

**A CLI first.** Everything can be scripted, and the workbench adds views, not abilities.

**The name `@forge-foundation`.** The scope `@forge` on npm belongs to another company.

## Existing harnesses

AEGIS, NEMESIS, ORACLE, COGNITION, MIDAS, GENESIS and SENTIENT were not opened, changed or examined for
FORGE. If their owner wants to, there are three independent ways, from small to large:

1. **Watch.** An application that offers `/api/session`, `/api/runs`, `/api/approvals`, `/api/jobs` and
   `/api/audit` as in `contracts/` can be shown by the workbench, if it is also a FORGE project.
2. **Offer or use tools.** An MCP server lets a FORGE agent use another harness, and the other way
   round, through the same permissions and approvals.
3. **Adopt parts.** `forge init --with audit` adds single capabilities to a Node.js project and leaves
   its source files alone. Do it on a branch. Moving data needs a migration written for that harness.

Nothing here is a plan to migrate them.
