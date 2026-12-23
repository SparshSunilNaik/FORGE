# Upgrades

Install the newer CLI, then in the project:

```sh
git status
forge backup --label "before the upgrade"
forge upgrade --dry-run
forge upgrade
npm test
```

## What happens to each file

| File | You did not change it | You changed it |
| --- | --- | --- |
| In `src/forge/` | Replaced | Merged when the changes do not overlap. Otherwise a conflict |
| Created once for you, such as `src/tools.ts` | Never touched | Never touched |
| `package.json` | Entries from FORGE are updated | Yours stay |
| No longer part of FORGE | Deleted | Kept, and reported |

With a conflict, nothing at all is written, and the exit code is 3. Look at it with
`forge upgrade --diff`, then settle each file:

```sh
forge upgrade --resolve src/forge/http.ts=mine
forge upgrade --resolve src/forge/http.ts=theirs
```

## From 1.0.0 to 1.0.1

The page of a Local AI assistant made with 1.0.0 opens with “session is not defined” and an empty menu of models.
`public/app.js` is yours, so the upgrade leaves it alone. Add one line to it, before `let conversationId;`:

```js
let session;
```

Then reload the page. The menu now works, and starts with the first model that is installed. To start with the model from
your settings, take over the changes in `public/app.js`, `src/server.ts` and `src/chat.ts` from a fresh project,
as described below. The other blueprints had no such defect.

## From 0.9 to 1.0

Projects made with 0.9 from `agent-harness` or `local-ai-web` keep the sign-in in a cookie. Browsers send
it to **every** server on `127.0.0.1`. A local server that you visit could take it and act as you, approvals
included. The files that decide this, `src/server.ts` and `public/app.js`, are yours, so the upgrade leaves them
alone. `forge doctor` warns until they change.

```sh
forge create ../fresh --blueprint agent-harness --no-install
git diff --no-index src/server.ts ../fresh/src/server.ts
git diff --no-index public/app.js ../fresh/public/app.js
```

If you never changed the two files, copy the new ones. Otherwise take over the parts about signing in. Do the same
for `test/` and `SECURITY.md`. Then restart the application and sign in again. The old cookie stays in the
browser for a while, but no longer opens anything: sessions from a cookie are not accepted in the header. If
an untrusted local server was running in the time before, look through the audit log.

The warning looks for the functions that 0.9 used, and for `set-cookie`. If you wrote a sign-in of your own, no
warning is no proof.

`http://localhost:…` now leads to `http://127.0.0.1:…`, because another program can answer under
the first name. Scripts that send changes have to use the second. To allow another name, set `http.allowedHosts`.

## When something goes wrong

All files change together or not at all. FORGE writes down what it will do before it does it. If the
computer stops halfway, the next command says so, and `forge upgrade --recover` restores the files.

`forge upgrade --rollback` undoes the latest `add`, `remove` or `upgrade`. It refuses when you edited
the files since then.

**Data.** An upgrade changes files, not data. Migrations run when the new version starts, and cannot
be undone. After a rollback the old version refuses the newer database. Restore the backup:
`forge restore latest --replace`.

An older CLI refuses to change a project that a newer one upgraded.

`npm run upgrade-check` in the FORGE repository tests all of this between two packed versions, with a
project that was changed first.
