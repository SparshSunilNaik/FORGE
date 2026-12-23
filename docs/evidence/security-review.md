# Security review

On 2026-12-23 a separate agent reviewed commit `79886f7` without the author's notes. It read the source
and wrote working attacks against the built packages. This was a review by an AI model, not by a human
or a security company.

It found 14 problems: 2 high, 8 medium and 4 low. All are fixed, each with a test. The reviewer's
attacks were then run again, two of them adapted to changed functions. None works any more.

| | Problem | Now |
| --- | --- | --- |
| High | An approver saw a redacted or shortened copy, so a call could hide a part that then ran | A copy that leaves anything out is marked. Approving needs a value that only comes with the exact arguments. The console also spells out invisible and text-reversing characters |
| High | `forge upgrade --recover` and `--rollback` followed a journal that came with a project, and could write or delete files outside it | The journal is checked like any input, no step may leave the project, and saved originals must match their hashes |
| Medium | The workbench cookie reached every server on `127.0.0.1`, and its link worked forever | No cookie. The key is made at every start, stays in memory and is sent in a header |
| Medium | Many guesses at once got around the login lock | An attempt is counted before the password is checked |
| Medium | A login or change that was under way could undo a change to the account | Only given fields change, and a login looks at the account again before it opens a session |
| Medium | A token made for a person had their full rights in later work, survived disabling and could approve | A token is limited to the person's present roles, later work keeps the token's limits, and no token can approve |
| Medium | Cancelling a run could leave it working | Cancelling stops the work directly, whichever job does it |
| Medium | Visitors who left kept files open until the server ran out | Files close with the connection |
| Medium | `allowRemote` was ignored for Ollama | Both providers check it, and need HTTPS for another computer |
| Medium | A prepared manifest could delete data that the plan did not list | Paths in the manifest are checked |
| Low | Losing rights did not stop the remaining calls of the same turn | Rights are read before every call |
| Low | A reviewed MCP tool could change afterwards | A review is bound to a fingerprint of the tool |
| Low | Hostile text made redaction slow enough to block the server | Bounded patterns, and very long text is cut first |
| Low | A model endpoint could stall or send without end | The time limit covers the whole answer, and its size is limited |

## Would the tests notice?

Before the review, 16 guards were broken on purpose, one at a time. The tests noticed 13. Two tests were
too weak and were improved, for redirects of model endpoints and for opening a database from many
processes. The third guard, for expired approvals, exists twice, and the tests notice when both are gone.

After the fixes, 15 of the new guards were broken in the same way. The tests noticed 13. The
test for changes during a login was improved. The other guard closes files of visitors who left. It makes
a difference only in Node.js 22, so CI checks it there, where removing it made the test fail. The guards for stopping a run and
for rights during a turn have tests, but were not part of this check.

## What remains

- Applications made with 0.9 share their session cookie with other servers on `127.0.0.1`. [Since 1.0.0](#the-sign-in-of-100)
  there is no cookie.
- A tool that does not support cancelling finishes its call when a run is cancelled.
- Registering a project in the workbench allows it to run that project's code. The page says so.
- GitHub Actions in the workflow are pinned by version tag, not by commit.

**Not covered:** Windows, MCP over HTTP, the MCP server side beyond reading, fuzzing of backup and export
files, power loss, `scripts/`, and most of the web interface code. The fixes were not reviewed
independently.

[Dependencies](dependencies.md) lists what FORGE is built on, and the result of `npm audit`.

## The workbench of 0.9.1

On 2026-12-23 another agent attacked the new workbench before it was committed, mainly the creation of
projects. It was again an AI model. It found no way past the key, and no way for a request alone to write outside
the allowed folders. It found six problems. All are fixed, each with a test.

| | Problem | Now |
| --- | --- | --- |
| Medium | Inside an npm workspace, installing wrote to the folder above, and settings there could run a program | npm ignores workspaces above a project that the workbench creates |
| Medium | After a connected application stopped, the overview ran the project's code every 10 seconds | A connected application that stopped is only looked at, not asked |
| Low | A link planted under a predictable name could catch the files of a new project | The name is random, and anything already there stops the creation |
| Low | A folder that appeared after the plan could be filled | The workbench refuses it |
| Low | A damaged version in `package.json` broke the pages | It is left out |
| Low | The `cd` command to copy could run a command hidden in a folder name | Names are quoted for the shell |

The reviewer also noted that `fetch` can use a proxy. The token of an application now travels without one. That was
tried by hand with a proxy that recorded requests.

`forge create` still installs like npm does, so inside a workspace the packages go to the folder above.
The fixes were checked by their author, not by the reviewer.

## The sign-in of 1.0.0

Version 1.0.0 replaced the session cookies of generated applications with a key that stays in one browser tab. On
2026-12-23 another agent, again an AI model, attacked that change and the creation of projects with a
real browser, before the release. It found no critical or high problem, two medium ones and six low ones. All are
fixed. Its two medium attacks were repeated on newly generated applications and get nothing any more.

| | Problem | Now |
| --- | --- | --- |
| Medium | A page opened under `localhost` could send its key to another program on the same port of `[::1]` | Pages move to the address where the application listens, and changes under another name are refused |
| Medium | After moving a project from 0.9, the old cookie still worked as a key | Sessions for a header are marked, and no other session is accepted there |
| Low | One unreadable file stopped all checks of doctor | It is skipped here, and reported by the checks that are about files |
| Low | The new check of doctor missed some ways to set a cookie | It knows more of them. The upgrade guide says that no warning is no proof |
| Low | `SECURITY.md` said that closing the tab ends a session | It says what happens: the tab forgets it, and it ends after the idle time |
| Low | The key of `local-ai-web` was permanent and stayed in the history of the browser | It is new at every start, like the link |
| Low | A page that opened the application kept a handle to its window | `Cross-Origin-Opener-Policy` cuts it |
| Low | A link with a wrong key signed a tab out of `local-ai-web` | The tab returns to the key that worked |

It could not get past the key or a person's approval, reach another folder through links or races, overwrite
anything, or make the workbench run a command of its choice. It used Chrome on macOS only. The fixes have tests but were
not reviewed independently. No human has reviewed the security of FORGE.
