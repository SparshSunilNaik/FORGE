# FORGE

FORGE creates and maintains local-first AI applications and agent harnesses. It gives them the parts
that every such application needs, such as storage, permissions, approvals, durable jobs, audit logs
and model access. The applications run on their own and do not need FORGE afterwards.

FORGE is in development and has no release yet. See [the progress page](docs/PROGRESS.md) for what
works today.

## Try it from source

You need Node.js 22.18 or newer.

```sh
npm ci
npm run build
npm install --global ./build/forge-foundation-cli-0.9.0.tgz
forge create my-agent --blueprint agent-harness
```

## License

No license has been chosen yet, so no permission to use or copy this code is given.
