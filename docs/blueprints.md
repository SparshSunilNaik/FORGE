# Blueprints

A blueprint creates a complete application with tests, configuration, a README and a description of
its security. Every one shuts down cleanly and runs without the FORGE CLI.

| Blueprint | What you get | Port |
| --- | --- | --- |
| `minimal-service` | An HTTP service with health checks, configuration and structured logs | 4310 |
| `local-ai-web` | A private chat application for the browser, with a local model and saved conversations | 4320 |
| `agent-harness` | An agent with typed tools, roles, approvals, durable runs, an audit log, a console and an API | 4330 |

```sh
forge create my-app --blueprint local-ai-web --dry-run
forge create my-app --blueprint local-ai-web --with audit
```

All listen on this computer only. `local-ai-web` has no accounts: it prints a link that signs your
browser in. `agent-harness` has accounts, because approving is a decision by a person.

The README in the created project explains its settings, routes and files. `forge release --check`
runs each blueprint's tests, build, and a real start and stop; the FORGE build does this for all of
them on macOS, Linux and Windows.
