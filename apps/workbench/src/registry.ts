import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { ForgeError, parseWith, sha256 } from '@forge-foundation/core';
import { MANIFEST_PATH, readManifest } from '@forge-foundation/project';
import { z } from 'zod';

const RegistrySchema = z.strictObject({ schemaVersion: z.literal(1), projects: z.array(z.strictObject({ path: z.string(), addedAt: z.string() })) });

export interface Registration {
  /** Derived from the path, so that addresses in the browser stay valid. */
  id: string;
  path: string;
  addedAt: string;
}

/** Where the workbench keeps its own state. `FORGE_HOME` overrides it. */
export function forgeHome(env: Record<string, string | undefined> = process.env, platform = process.platform): string {
  if (env['FORGE_HOME']) return env['FORGE_HOME'];
  if (platform === 'win32') return join(env['APPDATA'] ?? join(homedir(), 'AppData/Roaming'), 'forge');
  if (platform === 'darwin') return join(homedir(), 'Library/Application Support/forge');
  return join(env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'forge');
}

/** The projects a person has named. Nothing is ever searched for. */
export class Registry {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  list(): Registration[] {
    if (!existsSync(this.#file)) return [];
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(this.#file, 'utf8'));
    } catch {
      throw new ForgeError('REGISTRY_DAMAGED', `The list of projects at ${this.#file} is not valid JSON.`, { category: 'validation', hint: 'Repair or delete that file. Your projects are not affected.' });
    }
    return parseWith(RegistrySchema, value, 'The list of projects', 'REGISTRY_DAMAGED').projects.map((item) => ({ id: sha256(item.path).slice(0, 12), ...item }));
  }

  get(id: string): Registration {
    const found = this.list().find((item) => item.id === id);
    if (!found) throw new ForgeError('PROJECT_NOT_REGISTERED', 'This project is not registered.', { category: 'not_found' });
    return found;
  }

  add(input: string): Registration {
    if (!isAbsolute(input)) throw new ForgeError('PATH_NOT_ABSOLUTE', 'Give the full path of the project folder.', { category: 'validation' });
    if (!existsSync(input)) throw new ForgeError('PATH_MISSING', `There is no folder at ${input}.`, { category: 'not_found' });
    const path = realpathSync(input);
    if (!existsSync(join(path, MANIFEST_PATH))) throw new ForgeError('NOT_A_PROJECT', `${path} is not a FORGE project.`, { category: 'not_found', hint: 'Give the folder that contains .forge. To adopt an existing project, run "forge init" in it.' });
    readManifest(path);
    const known = this.list();
    const id = sha256(path).slice(0, 12);
    const existing = known.find((item) => item.id === id);
    if (existing) return existing;
    const added = { path, addedAt: new Date().toISOString() };
    this.#save([...known, { id, ...added }]);
    return { id, ...added };
  }

  /** Forgets the project. Its files stay as they are. */
  remove(id: string): void {
    this.get(id);
    this.#save(this.list().filter((item) => item.id !== id));
  }

  #save(projects: Registration[]): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const temporary = `${this.#file}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, projects: projects.map(({ path, addedAt }) => ({ path, addedAt })) }, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, this.#file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
