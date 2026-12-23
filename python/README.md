# FORGE client for Python

Starts runs in an agent harness created with FORGE, waits for answers, and reads tools, approvals and
the audit log. It needs Python 3.10 or newer and no other packages.

It is a client, not a Python version of FORGE. The harness itself runs on Node.js.

```sh
pip install ./python
```

```python
from forge_client import ForgeClient

client = ForgeClient("http://127.0.0.1:4330", token)
run = client.start_run("List the files in the workspace")
print(client.result(run.id))
```

Create the token in the harness with `npm run admin -- create-token script --role requester`. A token
cannot decide approvals: a person has to sign in for that. `examples/run_goal.py` is a complete
program.

Its models are tested against `contracts/`, the JSON Schemas that the TypeScript packages generate.
