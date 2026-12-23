# __FORGE_TITLE__

A small HTTP service, created with FORGE.

## Run it

```sh
npm install
npm start
```

It listens at http://127.0.0.1:4310. Stop it with Ctrl+C.

| Command | What it does |
| --- | --- |
| `npm start` | Run the service |
| `npm run dev` | Run it and restart when a file changes |
| `npm test` | Run the tests |
| `npm run typecheck` | Check types |
| `npm run build` | Compile to `dist/`; run the result with `node dist/main.js` |

## Endpoints

- `GET /` describes the service.
- `GET /healthz` answers while the process is alive.
- `GET /readyz` answers 200 once the service can do its work, and 503 otherwise.

## Settings

Later sources override earlier ones:

1. `config/default.json`, which you commit.
2. `config/local.json`, which Git ignores.
3. Environment variables, such as `__FORGE_ENV_PREFIX__HTTP__PORT=8080` for `http.port`.

A setting that does not exist or has the wrong type stops the service from starting.

## Where things are

- `src/server.ts` has your routes, and `src/app.ts` puts the application together.
- `src/settings.ts` is for settings of your own.
- `src/forge/` is maintained by FORGE. You may edit it; upgrades then merge your changes or ask.

With the FORGE CLI, `forge add storage` adds a database, and `forge list` shows what else there is.
The service itself does not need the CLI.

## License

This application contains code from FORGE, under the Apache License 2.0. When you pass it on, keep
`vendor/forge/LICENSE` and `vendor/forge/NOTICE`. For your own code, choose any license you like.
