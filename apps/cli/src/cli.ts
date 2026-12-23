import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { ForgeError, isForgeError, toSafeError } from '@forge-foundation/core';
import { findProject, loadAssets, type Assets } from '@forge-foundation/project';
import { EXIT, type CommandSpec, type OptionSpec } from './command.ts';
import { backup, restore } from './commands/data.ts';
import { add, create, init, inspect, list, remove, upgrade } from './commands/project.ts';
import { build, dev, doctor, release, test } from './commands/run.ts';
import { Terminal } from './terminal.ts';
import { VERSION } from './version.ts';

export type { CommandSpec, OptionSpec };
export { EXIT, VERSION };

/** In the order that help shows them. */
export const COMMANDS: CommandSpec[] = [create, init, add, remove, list, inspect, doctor, dev, test, build, backup, restore, upgrade, release];

export const GLOBAL_OPTIONS: Record<string, OptionSpec> = {
  json: { description: 'Print one JSON object: { ok, command, data } or { ok, command, error }.' },
  help: { short: 'h', description: 'Show help for a command.' },
};

export interface CliOptions {
  stdin?: Readable & { isTTY?: boolean };
  stdout?: Writable & { isTTY?: boolean };
  stderr?: Writable & { isTTY?: boolean };
  env?: Record<string, string | undefined>;
  cwd?: string;
  assetsDir?: string;
  interactive?: boolean;
  /** Extra commands, such as the workbench. */
  commands?: CommandSpec[];
}

const usage = (message: string, hint?: string) => new ForgeError('USAGE', message, { category: 'validation', ...(hint ? { hint } : {}) });
export const synopsis = (command: CommandSpec) =>
  ['forge', command.name, command.args, Object.keys(command.options).length ? '[options]' : '', command.passthrough ? '[-- arguments]' : ''].filter(Boolean).join(' ');
export const optionLabel = (name: string, option: OptionSpec) => `${option.short ? `-${option.short}, ` : ''}--${name}${option.value ? ` <${option.value}>` : ''}`;

function showHelp(terminal: Terminal, commands: CommandSpec[], command?: CommandSpec): void {
  if (!command) {
    terminal.print(`${terminal.ember(terminal.bold('FORGE'))} ${VERSION}\nCreate, extend, check and upgrade applications that run on their own.\n`);
    terminal.print(terminal.bold('Commands'));
    terminal.table(commands.map((item) => [item.name, item.summary]));
    terminal.print(`\n"forge help <command>" explains one of them. Every command accepts --json.`);
    return;
  }
  terminal.print(`${command.summary}.\n\n  ${synopsis(command)}\n`);
  if (command.details) terminal.print(`${command.details.replace(/(.{1,90})(\s+|$)/g, '$1\n').trimEnd()}\n`);
  terminal.print(terminal.bold('Options'));
  terminal.table(Object.entries({ ...command.options, ...GLOBAL_OPTIONS }).map(([name, option]) => [optionLabel(name, option), option.description]));
  terminal.print(`\n${terminal.bold('Examples')}`);
  for (const example of command.examples) terminal.print(`  ${example}`);
}

function exitCodeFor(error: unknown): number {
  const { code, category } = toSafeError(error);
  if (category === 'cancelled') return EXIT.cancelled;
  if (['USAGE', 'CONFIRMATION_NEEDED', 'INPUT_NEEDED'].includes(code)) return EXIT.usage;
  return category === 'conflict' ? EXIT.conflict : EXIT.failure;
}

/** Run one command and return the exit code. Never throws and never ends the process. */
export async function runCli(argv: string[], options: CliOptions = {}): Promise<number> {
  const commands = [...COMMANDS, ...(options.commands ?? [])];
  const split = argv.indexOf('--');
  const own = split < 0 ? argv : argv.slice(0, split);
  const terminal = new Terminal({
    stdin: options.stdin ?? process.stdin, stdout: options.stdout ?? process.stdout, stderr: options.stderr ?? process.stderr, env: options.env ?? process.env,
    json: own.includes('--json'), ...(options.interactive === undefined ? {} : { interactive: options.interactive }),
  });
  const [first, ...others] = own;
  const wantsHelp = first === undefined || ['help', '--help', '-h'].includes(first);
  const name = wantsHelp ? others.find((arg) => !arg.startsWith('-')) : first;
  try {
    if (first === '--version' || first === '-v') {
      if (terminal.json) terminal.printJson({ ok: true, command: 'version', data: { version: VERSION } });
      else terminal.print(VERSION);
      return EXIT.ok;
    }
    const command = commands.find((item) => item.name === name);
    if (name !== undefined && !command) {
      const close = commands.find((item) => item.name.startsWith(name.slice(0, 3)))?.name;
      throw usage(`There is no command "${name}".`, close ? `Did you mean "forge ${close}"?` : 'Run "forge help" to see the commands.');
    }
    if (wantsHelp || own.includes('--help') || own.includes('-h')) {
      showHelp(terminal, commands, command);
      if (terminal.json) terminal.printJson({ ok: true, command: 'help', data: describeCommands(command ? [command] : commands) });
      return EXIT.ok;
    }
    const spec = command!;
    let parsed;
    try {
      parsed = parseArgs({
        args: others, allowPositionals: true, strict: true,
        options: Object.fromEntries(
          Object.entries({ ...spec.options, ...GLOBAL_OPTIONS }).map(([key, option]) => [key, { type: option.value ? ('string' as const) : ('boolean' as const), multiple: option.multiple ?? false, ...(option.short ? { short: option.short } : {}) }]),
        ),
      });
    } catch (error) {
      throw usage((error as Error).message.split('\n')[0]!.replace(/\. To specify.*/, '.'), `See "forge help ${spec.name}".`);
    }
    const { positionals, values } = parsed;
    const [min, max] = spec.arity;
    if (positionals.length < min || positionals.length > max) throw usage(positionals.length < min ? `Something is missing: ${synopsis(spec)}` : `Too many arguments: ${synopsis(spec)}`, `See "forge help ${spec.name}".`);
    if (split >= 0 && !spec.passthrough) throw usage(`"forge ${spec.name}" does not take arguments after --.`);
    const cwd = options.cwd ?? process.cwd();
    let assets: Assets | undefined;
    const result = await spec.run({
      args: positionals, flags: values as Record<string, string | string[] | true | undefined>, rest: split < 0 ? [] : argv.slice(split + 1), terminal, cwd,
      assets: () => (assets ??= loadAssets(options.assetsDir ?? join(import.meta.dirname, '../assets'))),
      project: () => findProject(cwd),
    });
    const exitCode = result?.exitCode ?? EXIT.ok;
    if (terminal.json) terminal.printJson({ ok: exitCode === EXIT.ok, command: spec.name, data: result?.data ?? null });
    return exitCode;
  } catch (error) {
    const safe = toSafeError(error);
    if (terminal.json) terminal.printJson({ ok: false, command: name ?? null, error: safe });
    else {
      terminal.error(`${terminal.bad('Error:')} ${safe.message}`);
      if (Array.isArray(safe.details?.['files'])) for (const file of safe.details['files']) terminal.error(`  ${String(file)}`);
      if (typeof safe.details?.['output'] === 'string') terminal.error(safe.details['output']);
      if (safe.hint) terminal.error(safe.hint);
      // An unexpected error is a defect, so show where it happened.
      if (!isForgeError(error) && error instanceof Error) terminal.error(terminal.dim(error.stack ?? error.message));
    }
    return exitCodeFor(error);
  }
}

/** Plain data about the commands, for documentation and tools. */
export function describeCommands(commands: CommandSpec[] = COMMANDS) {
  return commands.map((command) => ({
    name: command.name, usage: synopsis(command), summary: command.summary, details: command.details ?? null, examples: command.examples,
    options: Object.entries({ ...command.options, ...GLOBAL_OPTIONS }).map(([key, option]) => ({ name: key, label: optionLabel(key, option), description: option.description, repeatable: option.multiple ?? false })),
  }));
}
