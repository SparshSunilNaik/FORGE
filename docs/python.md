# Python

FORGE runs on Node.js. From Python you use a harness through its HTTP API, with a small client that
needs Python 3.10 or newer and nothing else. It is not on PyPI:

```sh
pip install ./python
```

It starts runs, waits for them, and reads tools, approvals and the audit log. It cannot decide
approvals, create accounts or build applications: this is a client and not a Python version of FORGE.

See [its README](../python/README.md) and [a complete program](../python/examples/run_goal.py).

## Your own language

`contracts/` has JSON Schemas for approvals, audit events, jobs, tools and the project manifest. They
are generated from the TypeScript code, and the build fails when they are out of date. The Python
client's types are tested against them.

## Python tools for an agent

Offer them as an MCP server, and connect that with `forge add mcp`. See
[MCP servers](access.md#mcp-servers).
