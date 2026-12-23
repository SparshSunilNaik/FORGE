import { Local } from '@forge-foundation/auth';
import { errorMessage } from '@forge-foundation/core';
import { Http } from '@forge-foundation/http';
import { Instance, runMain } from '@forge-foundation/lifecycle';
import { buildApp } from './app.ts';
import { loadSettings } from './forge/index.ts';

let app: ReturnType<typeof buildApp>;
try {
  app = buildApp(loadSettings().value);
} catch (error) {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exit(1);
}
await runMain(app, {
  onReady: () => {
    const { url } = app.get(Http);
    app.get(Instance).update({ url });
    // The link carries the key to this application, so it goes to the terminal and not to the log.
    process.stdout.write(`\nOpen __FORGE_TITLE__:\n  ${app.get(Local).launchUrl(url)}\n\n`);
  },
});
