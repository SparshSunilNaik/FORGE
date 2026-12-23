import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { ForgeError, abortError, sleep } from '@forge-foundation/core';

/** Sent over IPC because Windows has no signal a child can handle. */
export const SHUTDOWN_MESSAGE = 'forge:shutdown';

export interface ManagedProcessOptions {
  command: string;
  args?: string[];
  cwd?: string;
  /** The complete environment. Defaults to a small safe subset, not to everything this process has. */
  env?: Record<string, string>;
  /** Resolves true once the child can serve. Polled until it does. */
  ready?: (signal: AbortSignal) => Promise<boolean>;
  readyTimeoutMs?: number;
  stopTimeoutMs?: number;
  onOutput?: (stream: 'stdout' | 'stderr', text: string) => void;
  /** Open an IPC channel for graceful shutdown. Only for Node.js children. */
  ipc?: boolean;
  /** Restart after an unexpected exit, waiting longer each time. */
  restart?: { maxRestarts: number; baseDelayMs?: number };
}

const SAFE_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH'];

/** Environment variables that programs need to run, without the credentials a shell often holds. */
export function safeEnvironment(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of SAFE_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}

/** A child process that is started without a shell and is never left behind. */
export class ManagedProcess {
  readonly #options: ManagedProcessOptions;
  #child: ChildProcess | undefined;
  #exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
  #stopping = false;
  #restarts = 0;
  #tail = '';
  readonly #killOnExit = () => this.#kill('SIGKILL');

  constructor(options: ManagedProcessOptions) {
    this.#options = options;
  }

  get pid(): number | undefined {
    return this.running ? this.#child?.pid : undefined;
  }

  get running(): boolean {
    return this.#child !== undefined && this.#child.exitCode === null && this.#child.signalCode === null;
  }

  get restarts(): number {
    return this.#restarts;
  }

  /** The last few kilobytes of output, for diagnostics. */
  get outputTail(): string {
    return this.#tail;
  }

  async start(signal?: AbortSignal): Promise<void> {
    if (this.running) return;
    this.#stopping = false;
    await this.#launch();
    if (!this.#options.ready) return;
    const timeout = this.#options.readyTimeoutMs ?? 15_000;
    const deadline = Date.now() + timeout;
    try {
      while (true) {
        if (signal?.aborted) throw abortError(signal);
        if (!this.running) throw this.#failure('CHILD_EXITED', 'exited before it was ready');
        const probe = AbortSignal.timeout(Math.max(1, Math.min(2_000, deadline - Date.now())));
        if (await this.#options.ready(probe).catch(() => false)) return;
        if (Date.now() >= deadline) throw this.#failure('CHILD_NOT_READY', `was not ready within ${timeout} ms`);
        await sleep(100, signal);
      }
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  #failure(code: string, what: string): ForgeError {
    return new ForgeError(code, `"${this.#options.command}" ${what}.`, {
      category: 'unavailable',
      details: { output: this.#tail.slice(-2000) },
    });
  }

  async #launch(): Promise<void> {
    const { command, args = [], cwd, env, ipc } = this.#options;
    const stdio: StdioOptions = ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'];
    const child = spawn(command, args, {
      ...(cwd === undefined ? {} : { cwd }),
      env: env ?? safeEnvironment(),
      stdio,
      shell: false,
      windowsHide: true,
      // Own process group on POSIX, so that grandchildren can be signalled too.
      detached: process.platform !== 'win32',
    });
    this.#child = child;
    for (const name of ['stdout', 'stderr'] as const) {
      child[name]?.setEncoding('utf8').on('data', (text: string) => {
        this.#tail = (this.#tail + text).slice(-8192);
        this.#options.onOutput?.(name, text);
      });
    }
    this.#exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    process.once('exit', this.#killOnExit);
    void this.#exit.then(() => {
      process.removeListener('exit', this.#killOnExit);
      void this.#maybeRestart();
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', (error) =>
        reject(new ForgeError('CHILD_SPAWN_FAILED', `Could not start "${command}": ${error.message}`, { category: 'unavailable', cause: error })),
      );
    });
  }

  async #maybeRestart(): Promise<void> {
    const policy = this.#options.restart;
    if (this.#stopping || !policy || this.#restarts >= policy.maxRestarts) return;
    const delay = Math.min(30_000, (policy.baseDelayMs ?? 500) * 2 ** this.#restarts);
    this.#restarts++;
    await sleep(delay);
    if (!this.#stopping) await this.#launch().catch(() => this.#maybeRestart());
  }

  /** Resolves with the exit code once the child has gone. */
  async wait(): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    if (!this.#exit) throw new ForgeError('CHILD_NOT_STARTED', 'The process was never started.', { category: 'conflict' });
    return this.#exit;
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    if (!this.running || !this.#exit) return;
    if (this.#options.ipc && this.#child?.connected) this.#child.send(SHUTDOWN_MESSAGE, () => {});
    else if (process.platform !== 'win32') this.#kill('SIGTERM');
    const timer = setTimeout(() => this.#kill('SIGKILL'), this.#options.stopTimeoutMs ?? 5_000);
    if (process.platform === 'win32' && !this.#options.ipc) this.#kill('SIGKILL');
    await this.#exit;
    clearTimeout(timer);
  }

  #kill(signal: NodeJS.Signals): void {
    const pid = this.#child?.pid;
    if (pid === undefined || !this.running) return;
    if (process.platform === 'win32') {
      // Ends the whole tree. taskkill ships with every supported Windows version.
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => this.#child?.kill());
      return;
    }
    try {
      process.kill(-pid, signal);
    } catch {
      this.#child?.kill(signal);
    }
  }
}
