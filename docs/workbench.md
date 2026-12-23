# Workbench

```sh
forge workbench
```

It prints a link. The link works in the tab where you open it, until the workbench stops. Everything it
shows is also available from the command line, and no project depends on it.

![The overview, with what the approvals of an agent need and what uses them](images/overview.png)

| Page | Shows |
| --- | --- |
| Overview | What you can do, your projects, and a drawing of one of them |
| Projects | Your applications: where they are, their state, what you changed, and what an upgrade would do |
| Blueprints | Which application to start from: what it is for, what it needs, and what is not included |
| Capabilities | What each part does, when you need it, and what it needs itself |
| Operations | Runs, approvals, jobs and the audit log of a running application |
| Doctor, Releases | The same checks as `forge doctor` and `forge release --check`, with what each one means |

**How it works** at the top explains FORGE in four sentences. **Search**, or ⌘K, or Ctrl K, goes to any page,
project, blueprint or capability. Package names, files, settings and identifiers are under “Technical details”.

**The drawing.** Each block is a capability. It stands above exactly the blocks that it needs, directly
or through others, and a rod marks each direct need. A dashed outline is a capability that the project
does not have. Point at a block to see what it does and how it is connected, and click it for more. **Assembled view**
puts the blocks together, and **Text list** shows the same as text.

![All capabilities, each standing on what it needs](images/capabilities.png)

![Three blueprints with their purpose](images/blueprints.png)

**Projects.** The workbench knows only the folders you register. It never searches for others.
“Remove from workbench” takes a project off the list and leaves its folder alone. Looking at a
project only reads its files. Its code runs when you start checks or let Operations look for the running
application, as with `forge doctor`, so do that only in projects you trust.

**Create an application.** In four steps: choose a blueprint, give it a name and extra parts, review what would be
written, and build it. The workbench creates only new folders, inside your home folder, and never in a hidden folder,
in `node_modules`, `Library` or `AppData`, or inside another FORGE project. It shows the full path and every file
first, and creates nothing if that would have changed since. Installing the packages is a choice of yours.
The workbench does not start applications. It shows the commands for that. For any other place, use `forge create`.

**Operations.** Events have plain names, and their technical name is under the details.
Give the workbench a token of the application, best with the role `auditor`, which cannot change anything.
The token stays in memory until the workbench stops, and goes only to an address on this computer. Approvals are decided in the application, by a person who signed in.

![Runs, approvals, jobs and audit log of a running agent](images/operations.png)

**Security.** It listens on this computer only. Without the key from the link it answers nothing.
The key is new at every start, is never written to disk, and is not a cookie, because browsers would send
that to other servers on this computer too. The list of projects is in
`~/Library/Application Support/forge`, `~/.config/forge` or `%APPDATA%\forge`. Set `FORGE_HOME` to use
another folder.
