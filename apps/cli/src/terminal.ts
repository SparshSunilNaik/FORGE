import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { ForgeError } from '@forge-foundation/core';

type Stream = Writable & { isTTY?: boolean; columns?: number };

export interface TerminalOptions {
  stdin: Readable & { isTTY?: boolean };
  stdout: Stream;
  stderr: Stream;
  env: Record<string, string | undefined>;
  json: boolean;
  /** Overrides the detection of a person at the keyboard. */
  interactive?: boolean;
}

/** Output for people goes to stdout in plain mode and nowhere in JSON mode. Questions and errors use stderr. */
export class Terminal {
  readonly json: boolean;
  readonly interactive: boolean;
  readonly #o: TerminalOptions;
  readonly #color: boolean;

  constructor(options: TerminalOptions) {
    this.#o = options;
    this.json = options.json;
    const { env, stdin, stdout, stderr } = options;
    this.interactive = options.interactive ?? (!options.json && stdin.isTTY === true && stderr.isTTY === true && !env['CI']);
    this.#color = !options.json && !env['NO_COLOR'] && env['TERM'] !== 'dumb' && (stdout.isTTY === true || env['FORCE_COLOR'] === '1');
  }

  #paint(code: string, value: string): string {
    return this.#color ? `\u001b[${code}m${value}\u001b[0m` : value;
  }
  bold = (value: string) => this.#paint('1', value);
  dim = (value: string) => this.#paint('2', value);
  /** The molten amber of the FORGE mark. Used for the mark and for what needs attention. */
  ember = (value: string) => this.#paint('38;5;208', value);
  good = (value: string) => this.#paint('32', value);
  bad = (value: string) => this.#paint('31', value);

  print(line = ''): void {
    if (!this.json) this.#o.stdout.write(`${line}\n`);
  }

  /** The only thing written to stdout in JSON mode. */
  printJson(value: unknown): void {
    this.#o.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  }

  error(line: string): void {
    this.#o.stderr.write(`${line}\n`);
  }

  /** Progress that does not belong in the result. */
  status(line: string): void {
    if (!this.json) this.#o.stderr.write(`${this.dim(line)}\n`);
  }

  /** Columns as wide as their content. The last one is left as it is. */
  table(rows: string[][], indent = '  '): void {
    const plain = (cell: string) => cell.replace(/\u001b\[[\d;]*m/g, '');
    const widths = rows.reduce<number[]>((all, row) => row.map((cell, i) => Math.max(all[i] ?? 0, plain(cell).length)), []);
    for (const row of rows) {
      this.print(`${indent}${row.map((cell, i) => (i === row.length - 1 ? cell : cell + ' '.repeat(widths[i]! - plain(cell).length))).join('  ')}`.trimEnd());
    }
  }

  async ask(question: string, fallback?: string): Promise<string> {
    if (!this.interactive) throw new ForgeError('INPUT_NEEDED', `An answer is needed: ${question}`, { category: 'validation' });
    const input = createInterface({ input: this.#o.stdin, output: this.#o.stderr });
    try {
      const answer = await new Promise<string>((done, fail) => {
        const cancelled = () => fail(new ForgeError('CANCELLED', 'Cancelled.', { category: 'cancelled' }));
        input.once('SIGINT', cancelled).once('close', cancelled);
        input.question(`${this.ember('?')} ${question}${fallback ? this.dim(` (${fallback})`) : ''} `, done);
      });
      return answer.trim() || fallback || '';
    } finally {
      input.removeAllListeners('close');
      input.close();
    }
  }

  async confirm(question: string): Promise<boolean> {
    return /^y(es)?$/i.test(await this.ask(`${question} [y/N]`));
  }

  async choose<T>(question: string, options: Array<{ label: string; value: T }>): Promise<T> {
    options.forEach(({ label }, i) => this.error(`  ${i + 1}  ${label}`));
    while (true) {
      const picked = options[Number(await this.ask(question, '1')) - 1];
      if (picked) return picked.value;
      this.error(`Enter a number from 1 to ${options.length}.`);
    }
  }
}
