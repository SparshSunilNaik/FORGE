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
