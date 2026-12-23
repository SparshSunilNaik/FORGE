# Security

**What limits an agent.** Its tools, the roles of the person it works for, and `agent.scope`. These
are checked on every call, just before it runs. Text from files, web pages or models never adds
permission. A model can still be tricked into *asking* for something harmful, and for that reason
high-risk tools wait for a person.

**What an approval covers.** One call, with exactly the arguments that were shown, once. It ends if
it is not used in time. Agents and API tokens cannot approve
anything, only people who signed in. By default the person who started a run may
approve its calls if their role allows it; set `approvals.requireSecondPerson` to prevent that.

**Files.** File tools reach only `data/workspace`, including through symbolic links.

**Accounts.** Passwords are stored as scrypt hashes, and session and API tokens as SHA-256 hashes.
Changing a person's roles or password ends their sessions. A name is locked for a while after five
wrong passwords.

**Network.** The application listens on this computer only. For a network, put a TLS proxy in front,
set `http.host` and `http.allowedHosts`, and set the environment variable
`__FORGE_ENV_PREFIX__SECURE_COOKIES=true`.

**Data.** `data/app.db` holds goals, tool arguments, results and the audit log, without encryption.
Logs and audit entries hide common kinds of secrets, but goals and results are stored as they are.
Anyone who can write to the database file can change the audit log.

**Models.** Messages go to the configured endpoint and nowhere else. An endpoint on another computer
is refused unless `models.allowRemote` is true.
