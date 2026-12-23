# Troubleshooting

Run `forge doctor` in the project first. It names most problems and what to do. Every error of the CLI
has a code, which `--json` shows.

| What you see | What to do |
| --- | --- |
| `FORGE needs Node.js 22.18 or newer` | Install a newer Node.js |
| The model endpoint does not answer | Start Ollama, or correct `models.baseUrl` |
| `MODEL_NOT_FOUND` | Fetch the model with `ollama pull`, or correct `models.model`. FORGE downloads none |
| `OUTPUT_LIMIT`, or an answer that reached the length limit | Raise `agent.maxOutputTokens` or `chat.maxOutputTokens`. Thoughts count too |
| Thoughts appear in the answer | Remove `agent.reasoning` or `chat.reasoning` from your settings |
| The application says that another instance runs | Stop that one. If the process is gone, just start again: the lock ends with its process |
| A migration's checksum differs | Undo the edit to a migration that already ran, and add a new migration |
| The database is newer than the application | Upgrade the application, or restore a backup from before |
| `forge upgrade` exits with 3 | Something overlaps. See [Upgrades](upgrades.md) |
| A change was interrupted | `forge upgrade --recover` |
| A Local AI assistant made with 1.0.0 opens with “session is not defined” and an empty menu of models | A defect in 1.0.0. Add the line `let session;` to `public/app.js`, next to the other `let` lines. Without it, the page works once you send a first message |
| The workbench asks for a link | Run `forge workbench` and open what it prints |
| An approval is `interrupted` | The application stopped during the action. Check whether it happened, then ask again |
| A setting has no effect | `forge inspect --settings` shows each value and where it comes from |

**Exit codes.** 0 success, 1 failure, 2 wrong use or a confirmation is needed, 3 conflict, 4 checks
failed, 130 cancelled.

**Order of settings.** Environment variables win over `config/local.json`, which wins over
`config/default.json`. The variable for `models.model` in a project named `my-agent` is
`MY_AGENT_MODELS__MODEL`.
