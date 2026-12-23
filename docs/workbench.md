# Workbench

```sh
forge workbench
```

It prints a link. The link works in the tab where you open it, until the workbench stops. Everything it shows is also available
from the command line, and no project depends on it.

![The workbench drawing how capabilities rest on each other](images/capabilities.png)

| Page | Shows |
| --- | --- |
| Overview | Your projects, those that need attention first |
| Projects | Files you changed, history, and what an upgrade would do |
| Blueprints, Capabilities | What this version of FORGE contains |
| Operations | Runs, approvals, jobs and the audit log of a running application |
| Doctor, Releases | The same checks as `forge doctor` and `forge release --check` |

**Projects.** The workbench knows only the folders you register. It never searches for others.
Forgetting a project leaves its files alone. Register only projects you trust, because checks and
operations run their code, as `forge doctor` does.

**Operations.** Give the workbench a token of the application, best with the role `auditor`, which
cannot change anything. The token stays in memory until the workbench stops, and goes only to an
address on this computer. Approvals are decided in the application, by a person who signed in.

![Runs, approvals, jobs and audit log of a running agent](images/operations.png)

**Security.** It listens on this computer only. Without the key from the link it answers nothing.
The key is new at every start, is never written to disk, and is not a cookie, because browsers would send
that to other servers on this computer too. The list of projects is in
`~/Library/Application Support/forge`, `~/.config/forge` or `%APPDATA%\forge`. Set `FORGE_HOME` to use
another folder.
