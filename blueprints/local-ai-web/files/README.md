# __FORGE_TITLE__

A private chat application in your browser. It uses a model on your own computer and saves
conversations in a local database. Created with FORGE.

## Run it

You need [Ollama](https://ollama.com) running with at least one chat model. This application never
downloads models.

```sh
npm install
npm start
```

The terminal shows a link. Open it once, and the browser remembers you for 30 days. Stop the
application with Ctrl+C.

| Command | What it does |
| --- | --- |
| `npm start` | Run the application |
| `npm run dev` | Run it and restart when a file changes |
| `npm test` | Run the tests, with a scripted model and no inference |
| `npm run typecheck` | Check types |
| `npm run build` | Compile to `dist/`; run the result with `node dist/main.js` |

## Settings

Put personal settings in `config/local.json`, which Git ignores, or in environment variables such as
`__FORGE_ENV_PREFIX__CHAT__REASONING=true`. They override `config/default.json`.

| Setting | Meaning |
| --- | --- |
| `models.model` | Model to use when none is chosen in the browser |
| `models.provider`, `models.baseUrl` | `ollama`, or `openai-compatible` for LM Studio, llama.cpp, vLLM and others |
| `chat.contextTokens` | How much of a conversation the model reads. More needs more memory. |
| `chat.reasoning` | Tell a model that can think to do so, or not to. Unset, the model decides |
| `chat.systemPrompt` | Instructions for the model |

`config/local.example.json` shows an OpenAI-compatible server. An endpoint on another computer also
needs `"allowRemote": true`, because your messages go there and it may charge you.

## Your data

Everything is in `data/`. With the FORGE CLI, `forge backup` makes a verified copy and
`forge restore <file>` puts one back. Without it, stop the application and copy the folder.

## Where things are

- `src/chat.ts` saves conversations and talks to the model.
- `src/server.ts` has the HTTP routes, and `public/` the page.
- `src/migrations.ts` has the database tables. Add migrations; never edit old ones.
- `src/forge/` is maintained by FORGE. You may edit it; upgrades then merge your changes or ask.

## License

This application contains code from FORGE, under the Apache License 2.0. When you pass it on, keep
`vendor/forge/LICENSE` and `vendor/forge/NOTICE`. For your own code, choose any license you like.
