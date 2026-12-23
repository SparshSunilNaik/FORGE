"""Give a goal to a running agent harness and print its answer.

    export FORGE_TOKEN=$(npm run --silent admin -- create-token script --role requester)
    python run_goal.py "List the files in the workspace"
"""

import os
import sys

from forge_client import ForgeClient, ForgeError


def main() -> int:
    token = os.environ.get("FORGE_TOKEN")
    if len(sys.argv) != 2 or not token:
        print(__doc__, file=sys.stderr)
        return 2
    client = ForgeClient(os.environ.get("FORGE_URL", "http://127.0.0.1:4330"), token)
    try:
        run = client.start_run(sys.argv[1])
        for state in client.watch(run.id):
            note = " (someone has to approve a step in the console)" if state.status == "waiting" else ""
            print(f"{state.status}, step {state.steps}{note}", file=sys.stderr)
        print(client.result(run.id))
    except ForgeError as error:
        print(f"{error.code}: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
