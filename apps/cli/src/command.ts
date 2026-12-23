import type { Assets } from '@forge-foundation/project';
import type { Terminal } from './terminal.ts';

export interface OptionSpec {
  /** Name of the value in help. Absent for a switch. */
  value?: string;
  short?: string;
  multiple?: boolean;
  description: string;
}

export interface CommandSpec {
  name: string;
  /** Positional arguments as shown in help, for example `<name>` or `[backup]`. */
  args?: string;
  /** Allowed number of positional arguments. */
  arity: [min: number, max: number];
  summary: string;
  details?: string;
  options: Record<string, OptionSpec>;
  examples: string[];
  /** Everything after `--` goes to the program that this command starts. */
  passthrough?: boolean;
  run(context: CommandContext): Promise<CommandResult | void>;
}

export interface CommandContext {
  args: string[];
  /** Switches are true or absent. */
  flags: Record<string, string | string[] | true | undefined>;
  rest: string[];
  terminal: Terminal;
  cwd: string;
  /** Loaded when first needed, so that commands without them start quickly. */
  assets(): Assets;
  /** The nearest FORGE project at or above the current folder. */
  project(): string;
}

export interface CommandResult {
  exitCode?: number;
  /** Printed with --json. */
  data?: unknown;
}

export const EXIT = { ok: 0, failure: 1, usage: 2, conflict: 3, checksFailed: 4, cancelled: 130 } as const;

export const text = (value: CommandContext['flags'][string]): string | undefined => (typeof value === 'string' ? value : undefined);
export const many = (value: CommandContext['flags'][string]): string[] => (Array.isArray(value) ? value : typeof value === 'string' ? [value] : []);
