import { execFile } from 'node:child_process';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { ForgeError, Secret } from '@forge-foundation/core';
import { z } from 'zod';

const REFERENCE = /^(env|file|keychain):(.+)$/;

/**
 * Schema for a setting that points at a secret: `env:NAME`, `file:path` or `keychain:service/account`.
 * A literal secret in a configuration file fails validation, so it cannot be committed by accident.
 */
export const secretReference = () =>
  z.string().regex(REFERENCE, 'must be a reference such as "env:API_KEY", "file:./secret.txt" or "keychain:service/account"');

export type CommandRunner = (command: string, args: string[]) => Promise<string>;

const run: CommandRunner = (command, args) =>
  new Promise((done, fail) => {
    execFile(command, args, { timeout: 15_000, windowsHide: true }, (error, stdout) => (error ? fail(error) : done(stdout)));
  });

export interface ResolveSecretOptions {
  env?: Record<string, string | undefined>;
  /** Base for relative `file:` references. */
  baseDir?: string;
  platform?: NodeJS.Platform;
  runner?: CommandRunner;
}

const missing = (reference: string, why: string, hint?: string) =>
  new ForgeError('SECRET_UNAVAILABLE', `Secret "${reference}" is unavailable: ${why}`, {
    category: 'unavailable',
    ...(hint ? { hint } : {}),
  });

/** Read a secret at the moment it is needed. Errors name the reference, never the value. */
export async function resolveSecret(reference: string, options: ResolveSecretOptions = {}): Promise<Secret> {
  const match = REFERENCE.exec(reference);
  if (!match) {
    // Do not echo the text: it may be a secret that was pasted in the wrong place.
    throw new ForgeError('SECRET_REFERENCE_INVALID', 'A secret reference must start with env:, file: or keychain:.', { category: 'validation' });
  }
  const [, kind, target] = match as unknown as [string, 'env' | 'file' | 'keychain', string];
  const platform = options.platform ?? process.platform;
  if (kind === 'env') {
    const value = (options.env ?? process.env)[target];
    if (!value) throw missing(reference, 'the variable is not set.', `Set ${target} in the environment.`);
    return new Secret(value);
  }
  if (kind === 'file') {
    const path = resolve(options.baseDir ?? process.cwd(), target);
    let text: string;
    try {
      if (!lstatSync(path).isFile() && !statSync(path).isFile()) throw new Error('not a file');
      if (platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
        throw missing(reference, 'other users can read the file.', `Run: chmod 600 "${path}"`);
      }
      text = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
    } catch (error) {
      if (error instanceof ForgeError) throw error;
      throw missing(reference, 'the file cannot be read.');
    }
    if (!text) throw missing(reference, 'the file is empty.');
    return new Secret(text);
  }
  const slash = target.indexOf('/');
  const service = slash < 0 ? target : target.slice(0, slash);
  const account = slash < 0 ? undefined : target.slice(slash + 1);
  const runner = options.runner ?? run;
  let command: [string, string[]];
  if (platform === 'darwin') {
    command = ['/usr/bin/security', ['find-generic-password', '-s', service, ...(account ? ['-a', account] : []), '-w']];
  } else if (platform === 'linux') {
    command = ['secret-tool', ['lookup', 'service', service, ...(account ? ['account', account] : [])]];
  } else {
    throw missing(reference, `keychain references are not supported on ${platform}.`, 'Use an env: or file: reference.');
  }
  try {
    const value = (await runner(...command)).replace(/\r?\n$/, '');
    if (!value) throw new Error('empty');
    return new Secret(value);
  } catch {
    throw missing(reference, 'the system keychain has no such entry, or access was refused.');
  }
}
