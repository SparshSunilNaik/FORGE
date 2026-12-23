# Changelog

## 0.9.1, not released yet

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
