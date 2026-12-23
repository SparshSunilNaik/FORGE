import { join } from 'node:path';
import { ForgeError } from '@forge-foundation/core';
import { runMain } from '@forge-foundation/lifecycle';
import { createLogger } from '@forge-foundation/observability';
import { text, type CommandSpec } from '../command.ts';

export const workbench: CommandSpec = {
  name: 'workbench',
  arity: [0, 0],
  summary: 'Open a local web view of blueprints, capabilities and your projects',
  details:
    'Listens on this computer only and prints a link that opens the workbench. Treat the link like a password. It stops working when the workbench stops. The workbench knows only the projects you register in it, and runs until you press Ctrl+C.',
  options: { port: { value: 'number', description: 'Port to prefer. Default 4300. Another one is used when it is taken.' } },
  examples: ['forge workbench', 'forge workbench --port 4400'],
  async run({ flags, terminal, assets }) {
    const port = Number(text(flags['port']) ?? 4300);
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new ForgeError('USAGE', '--port takes a number from 0 to 65535.', { category: 'validation' });
    const all = assets();
    // Loaded only here, so that the other commands start quickly.
    const { createWorkbench, forgeHome, launchUrl } = await import('@forge-foundation/workbench');
    const app = createWorkbench({ assets: all, webDir: join(all.dir, 'workbench'), home: forgeHome(), port, logger: createLogger({ level: 'warn' }) });
    await runMain(app, {
      onReady: () => {
        const url = launchUrl(app);
        if (terminal.json) terminal.printJson({ ok: true, command: 'workbench', data: { url } });
        else terminal.print(`${terminal.ember(terminal.bold('FORGE'))} workbench\n\n  ${url}\n\nOpen this link in your browser. It works until you press Ctrl+C.`);
      },
    });
    // The process ends when runMain has shut the application down.
    return new Promise<never>(() => {});
  },
};
