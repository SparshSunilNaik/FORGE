# Security

This page describes the boundaries. [SECURITY.md](../SECURITY.md) says how to report a problem, and
each generated project has its own `SECURITY.md`.

## What FORGE defends against

| Threat | Defence |
| --- | --- |
| A model that was tricked by text it read | Text never adds permission. Risky calls wait for a person. If anything in the arguments was hidden or cut, it has to be looked at before the call can be approved |
| An agent that does more than its person may | Permissions are the overlap of both, and are checked at every call |
| An approval used twice, or for something else | It is bound to a digest of the operation and spent in one transaction |
| Another website calling the local application | Host names and origins are checked, and nothing signs a request in by itself: there are no cookies |
| Another server on this computer | Generated applications and the workbench use no cookies, which browsers would send to every port of `127.0.0.1`. The key stays in one browser tab and is sent in a header. `localhost` leads to `127.0.0.1`, as another program can listen on `[::1]` |
| Another user of this computer | Loopback alone is not trusted: a password or a private link is needed. Keys are readable only by you |
| Secrets in files and logs | Settings accept references, not secrets. Logs hide common kinds. `forge release` looks for them |
| A crash at the wrong moment | Transactions, leases, and states that say when an outcome is unknown |
| A project from someone else with prepared FORGE files | Paths in the manifest and in journals are checked, and no change follows a link out of the project |
| Changed or swapped packages | Vendored archives are checked against checksums. Install scripts are off in this repository |

## What it does not defend against

- **Someone who can act as you on this computer.** They can read `data/`, change the database, and run
  the application's code.
- **Your own tools and code.** They run with all rights of the process. FORGE has no sandbox.
- **MCP servers you start.** A local one is a program with your rights. Only its tools are limited. A lower risk
  that you set for a tool counts only while the tool is exactly as you reviewed it.
- **Applications made with FORGE 0.9 that still sign in with a cookie.** Another local server that you visit
  could take it. `forge doctor` warns, and [Upgrades](upgrades.md#from-09-to-10) says what to change.
- **A program that takes over the port of an application you have open.** The page in that tab would talk to it. Close
  the tab when you stop an application.
- **Scripts inside a page.** They could read its key. The pages show text of models and people only as text, and a
  content security policy keeps foreign scripts out. Keep both when you change a page.
- **A disk that is read by others.** Databases and backups are not encrypted. Use the encryption of the
  operating system.
- **The network.** The HTTP server speaks plain HTTP. For access from elsewhere, put a TLS proxy in
  front, and set `http.allowedHosts`.
- **Wrong answers.** A model can be wrong within everything it is allowed to do.

`forge doctor`, `forge inspect` and `forge release` run code of the project. The workbench does so when
you start checks or look for a running application, and not when it shows a project. Use them only in
projects you trust.

The workbench can create projects. A request needs the key of its launch link, and the confirmation of
a preview that still holds. It can write only a new folder inside your home folder, and runs no
command except `npm install` in that folder, without install scripts and only if you leave it switched on.
