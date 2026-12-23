#!/usr/bin/env node
// Check the version before loading anything that needs it, so that the message is a clear one.
const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`FORGE needs Node.js 22.18 or newer. This is ${process.versions.node}.\n`);
  process.exit(1);
}
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  // Node.js 22 and 24 announce their built-in SQLite as experimental on every start.
  if (warning.name !== 'ExperimentalWarning') process.stderr.write(`${warning.name}: ${warning.message}\n`);
});
const { runCli } = await import('./cli.ts');
process.exitCode = await runCli(process.argv.slice(2));

export {};
