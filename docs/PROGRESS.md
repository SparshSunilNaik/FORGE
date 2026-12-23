# Progress

Updated 2026-12-23. This page records what exists and what was verified, and by what means.

## State

Working towards the first release. The version in the repository is 0.9.0, and nothing is released.

| Part | State | Verified by |
| --- | --- | --- |
| Core packages (15) | Complete for the documented scope | Unit, integration, crash and security tests |
| Project engine | Create, add, remove, init, upgrade, rollback, recovery | Tests with modified projects and killed processes |
| Command line | 14 commands | Tests, and a smoke test of the packed tarball |
| Blueprints (3) | Complete | Their own tests and `forge release --check` |
| Live model test | Not started | |
| Python client | Not started | |
| Reference harness | Not started | |
| Workbench | Not started | |
| Documentation | Not started | |
| Independent security review | Not started | |

## Decisions

- Packages use the scope `@forge-foundation`, because `@forge` belongs to another company on npm.
- Generated projects carry the FORGE packages as archives in `vendor/forge`. They need no FORGE
  registry, service or CLI to run.
- FORGE maintains `src/forge/`. Files such as `src/tools.ts` belong to the project and are never
  changed after they are created.
- SQLite runs through `node:sqlite`. PostgreSQL is not supported or tested.

## Defects found by testing, and fixed

- A silent MCP server left a process behind after its startup timeout.
- The release smoke test could not find an application that had logging turned down.
- Agent runs started before their job types were registered.

## Next

Live tests with Ollama, the reference harness, the Python client, the Workbench, documentation, and
an independent security review.
