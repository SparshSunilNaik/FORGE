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
  // Published next to the lock file, so that other tools can find this instance.
  onReady: () => app.get(Instance).update({ url: app.get(Http).url }),
});
