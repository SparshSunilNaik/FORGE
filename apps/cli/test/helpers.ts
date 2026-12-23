import { Readable, Writable } from 'node:stream';
import { join } from 'node:path';
import { runCli, type CliOptions } from '../dist/cli.js';

export const assetsDir = join(import.meta.dirname, '../assets');

class Capture extends Writable {
  text = '';
  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.text += chunk.toString();
    done();
  }
}

export interface CliRun {
  code: number;
  out: string;
  err: string;
  json: any;
}

/** Run the CLI in this process. `answers` are typed one line at a time, as each question appears. */
export async function forge(cwd: string, args: string[], options: CliOptions & { answers?: string[] } = {}): Promise<CliRun> {
  const { answers, ...rest } = options;
  const [stdout, stderr] = [new Capture(), new Capture()];
  const stdin = new Readable({ read() {} });
  if (answers) {
    const pending = [...answers];
    let seen = 0;
    const write = stderr._write.bind(stderr);
    stderr._write = (chunk, encoding, done) => {
      write(chunk, encoding, done);
      const questions = stderr.text.split('? ').length - 1;
      if (questions > seen && pending.length) {
        seen = questions;
        setImmediate(() => stdin.push(`${pending.shift()}\n`));
      }
    };
  }
  const code = await runCli(args, { stdin, stdout, stderr, env: {}, cwd, assetsDir, ...(answers ? { interactive: true } : {}), ...rest });
  return { code, out: stdout.text, err: stderr.text, json: args.includes('--json') ? JSON.parse(stdout.text) : undefined };
}
