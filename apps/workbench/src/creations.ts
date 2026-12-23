import { accessSync, constants, lstatSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ForgeError, randomId, sha256, toSafeError } from '@forge-foundation/core';
import { checkName, create, findProject, installDependencies, planCreate, resolveCapabilities, type Assets, type Creation } from '@forge-foundation/project';
import { originOf, type PlannedFile } from './catalog.ts';
import type { Registry } from './registry.ts';

export interface CreationRequest {
  blueprint: string;
  name: string;
  /** An existing folder. The project becomes a new folder inside it. */
  parent: string;
  /** In addition to those of the blueprint. */
  capabilities: string[];
}

export interface CreationPreview {
  /** The exact folder that would be created, with every link in the path resolved. */
  root: string;
  name: string;
  blueprint: string;
  capabilities: string[];
  files: PlannedFile[];
  /** Packages in package.json. Those of FORGE come with the project, the others from the npm registry. */
  dependencies: { forge: string[]; npm: string[]; development: string[] };
  notes: string[];
  /** The same operation on the command line. */
  command: string;
  /** Stands for exactly this plan. Creating needs it, so nothing else than what was shown is ever written. */
  confirm: string;
}

export interface CreationRun {
  id: string;
  root: string;
  name: string;
  state: 'installing' | 'finished';
  installed: boolean;
  /** The project's address in the workbench. */
  project: string;
  scripts: string[];
  /** How many files were written. */
  files: number;
  /** The command that goes to the project's folder. */
  enter: string;
  problem?: string;
  hint?: string;
}

const refuse = (code: string, message: string, hint?: string) => new ForgeError(code, message, { category: 'validation', ...(hint ? { hint } : {}) });
/** For pasting into a terminal: a name such as $(command) must stay a name. */
export function quote(text: string, windows = process.platform === 'win32'): string {
  if ((windows ? /^[\w./:\\-]+$/ : /^[\w./:-]+$/).test(text)) return text;
  if (!windows) return `'${text.replaceAll("'", `'\\''`)}'`;
  // PowerShell looks for variables between double quotes, and reads curly quotes like straight ones.
  return /[$`%\u201c-\u201e]/.test(text) ? `'${text.replace(/['\u2018-\u201b]/g, '$&$&')}'` : `"${text}"`;
}

/**
 * Creates projects for the browser, with the same engine as `forge create` and narrower limits: only a
 * new folder, only below the person's home folder, and only what they saw in the preview.
 */
export class Creations {
  readonly #assets: Assets;
  readonly #registry: Registry;
  readonly #allowed: string[];
  readonly #runs = new Map<string, CreationRun>();

  constructor(assets: Assets, registry: Registry, allowed: readonly string[] = [homedir()]) {
    this.#assets = assets;
    this.#registry = registry;
    this.#allowed = allowed.map((path) => realpathSync(path));
  }

  /** Folders below which projects can be created. */
  get allowed(): readonly string[] {
    return this.#allowed;
  }

  /** The real folder that will hold the project. Links are resolved first, so they cannot lead out of the allowed folders. */
  #parent(input: string): string {
    if (input.includes('\0') || !isAbsolute(input)) throw refuse('PATH_NOT_ABSOLUTE', 'Give the full path of the folder that will hold the project.');
    let real: string;
    try {
      real = realpathSync(input);
    } catch {
      throw refuse('PATH_MISSING', `There is no folder at ${input}.`, 'Create it first, or choose another one.');
    }
    if (!statSync(real).isDirectory()) throw refuse('PATH_NOT_FOLDER', `${real} is not a folder.`);
    const inside = this.#allowed.map((home) => relative(home, real)).find((path) => !isAbsolute(path) && path.split(sep)[0] !== '..');
    if (inside === undefined) throw refuse('PATH_NOT_ALLOWED', `${real} is outside your home folder.`, 'The workbench creates projects only in your home folder. On the command line, "forge create" works anywhere.');
    const parts = inside.split(sep).filter(Boolean);
    if (parts.some((part) => part.startsWith('.') || part.toLowerCase() === 'node_modules') || /^(library|appdata)$/i.test(parts[0] ?? '')) {
      throw refuse('PATH_NOT_ALLOWED', `${real} is a hidden or system folder.`, 'Choose a folder for documents or source code.');
    }
    const outer = (() => {
      try {
        return findProject(real);
      } catch {
        return undefined;
      }
    })();
    if (outer) throw refuse('INSIDE_PROJECT', `${real} belongs to the FORGE project at ${outer}.`, 'Choose a folder outside of it.');
    try {
      accessSync(real, constants.W_OK);
    } catch {
      throw refuse('PATH_NOT_WRITABLE', `You may not write to ${real}.`);
    }
    return real;
  }

  #plan(request: CreationRequest): { creation: Creation; confirm: string; blueprint: string } {
    const name = checkName(request.name);
    const root = join(this.#parent(request.parent), name);
    // Looks at the name itself: a link that leads nowhere counts as taken too.
    if (lstatSync(root, { throwIfNoEntry: false })) throw new ForgeError('PATH_TAKEN', `${root} exists already.`, { category: 'conflict', hint: 'Choose another name. The workbench never writes into an existing folder.' });
    const creation = planCreate(this.#assets, { root, name, blueprint: request.blueprint, capabilities: request.capabilities });
    const { changes, manifest } = creation.plan;
    const confirm = sha256(JSON.stringify([root, manifest.forgeVersion, manifest.blueprint, manifest.capabilities, changes.map((change) => [change.path, change.kind, change.content ? sha256(change.content) : null])]));
    return { creation, confirm, blueprint: request.blueprint };
  }

  /** What would be written, and where. Writes nothing. */
  preview(request: CreationRequest): CreationPreview {
    const { creation: { root, plan }, confirm, blueprint } = this.#plan(request);
    const own = new Set(resolveCapabilities(this.#assets, this.#assets.blueprints.get(blueprint)!.capabilities).map((item) => item.id));
    const extra = [...new Set(request.capabilities)].filter((id) => !own.has(id));
    const { dependencies, devDependencies } = plan.manifest.packageJson;
    const ours = (id: string) => id.startsWith('@forge-foundation/');
    return {
      root, name: plan.manifest.name, blueprint, confirm, notes: plan.notes,
      dependencies: { forge: Object.keys(dependencies).filter(ours), npm: Object.keys(dependencies).filter((id) => !ours(id)), development: Object.keys(devDependencies) },
      capabilities: resolveCapabilities(this.#assets, plan.manifest.capabilities).map((item) => item.id),
      files: plan.changes.map((change): PlannedFile => ({
        path: change.path, owner: plan.manifest.files[change.path]?.owner ?? 'you', bytes: change.content?.length ?? 0, from: originOf(this.#assets, blueprint, change.path),
      })).sort((a, b) => (a.path < b.path ? -1 : 1)),
      command: ['forge create', quote(root), '--blueprint', blueprint, ...extra.flatMap((id) => ['--with', id])].join(' '),
    };
  }

  /** Creates exactly what the preview showed, registers it, and installs its dependencies in the background. */
  start(request: CreationRequest, confirm: string, install: boolean): CreationRun {
    if ([...this.#runs.values()].some((run) => run.state === 'installing')) throw new ForgeError('CREATION_RUNNING', 'Another project is being created.', { category: 'conflict', hint: 'Wait until it is finished.' });
    const { creation, confirm: now } = this.#plan(request);
    if (now !== confirm) throw new ForgeError('PREVIEW_OUTDATED', 'This is not what the preview showed. Nothing was created.', { category: 'conflict', hint: 'Look at the preview again.' });
    create(creation, { fresh: true });
    const { id: project } = this.#registry.add(creation.root);
    const run: CreationRun = { id: randomId('new'), root: creation.root, name: creation.plan.manifest.name, state: install ? 'installing' : 'finished', installed: false, project, scripts: Object.keys(creation.plan.manifest.packageJson.scripts), files: creation.plan.changes.length, enter: `cd ${quote(creation.root)}` };
    this.#runs.set(run.id, run);
    if (install) {
      void installDependencies(creation.root, { alone: true })
        .then(() => (run.installed = true), (error: unknown) => {
          const { message, hint } = toSafeError(error);
          Object.assign(run, { problem: message, ...(hint ? { hint } : {}) });
        })
        .finally(() => (run.state = 'finished'));
    }
    return run;
  }

  get(id: string): CreationRun {
    const run = this.#runs.get(id);
    if (!run) throw new ForgeError('CREATION_UNKNOWN', 'The workbench does not know this creation.', { category: 'not_found' });
    return run;
  }
}
