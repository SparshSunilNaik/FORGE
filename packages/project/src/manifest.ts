import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ForgeError, parseWith, satisfies, sha256 } from '@forge-foundation/core';
import { z } from 'zod';
import { Owner, RelativePath } from './assets.ts';

export const MANIFEST_PATH = '.forge/manifest.json';
export const BASE_DIR = '.forge/base';

export const ManifestSchema = z
  .strictObject({
    $schema: z.string().optional(),
    formatVersion: z.literal(1),
    /** Fixed when the project is created: environment variables and data depend on it. */
    name: z.string(),
    envPrefix: z.string(),
    /** The FORGE release that last wrote this project. */
    forgeVersion: z.string(),
    /** Null for a project that adopted FORGE instead of being created by it. */
    blueprint: z.strictObject({ id: z.string(), version: z.string() }).nullable(),
    /** Capabilities asked for. Their requirements are worked out from these. */
    capabilities: z.array(z.string()),
    requires: z.strictObject({ node: z.string() }),
    /** SHA-256 of each file as FORGE wrote it, with line endings normalised. */
    files: z.record(RelativePath, z.strictObject({ owner: Owner, sha256: z.string() })),
    /** The entries of package.json that FORGE maintains, with the values it wrote. */
    packageJson: z.strictObject({
      dependencies: z.record(z.string(), z.string()),
      devDependencies: z.record(z.string(), z.string()),
      scripts: z.record(z.string(), z.string()),
    }),
    history: z.array(z.strictObject({ id: z.string(), at: z.string(), action: z.string(), from: z.string().nullable(), to: z.string() })),
  })
  .meta({ id: 'ProjectManifest', title: 'FORGE project manifest' });
export type Manifest = z.infer<typeof ManifestSchema>;

const BINARY = /\.(tgz|png|ico|woff2)$/;
export const isBinary = (path: string) => BINARY.test(path);

/** Git may convert line endings on checkout, which must not look like an edit. */
export function contentHash(path: string, content: Buffer): string {
  return sha256(isBinary(path) ? content : content.toString('utf8').replace(/\r\n/g, '\n'));
}

export function findProject(start: string): string {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, MANIFEST_PATH))) return dir;
    if (dirname(dir) === dir) break;
  }
  throw new ForgeError('NOT_A_PROJECT', `No FORGE project in ${resolve(start)} or above it.`, {
    category: 'not_found',
    hint: 'Create one with "forge create <name>", or adopt an existing project with "forge init".',
  });
}

export function readManifest(root: string): Manifest {
  const path = join(root, MANIFEST_PATH);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ForgeError('MANIFEST_UNREADABLE', `Cannot read ${path}.`, { category: 'validation', cause: error, hint: 'Restore it from version control.' });
  }
  const version = (raw as { formatVersion?: unknown } | null)?.formatVersion;
  if (typeof version === 'number' && version > 1) {
    throw new ForgeError('MANIFEST_TOO_NEW', 'A newer FORGE wrote this project.', { category: 'conflict', hint: 'Upgrade the FORGE CLI.' });
  }
  return parseWith(ManifestSchema, raw, `The manifest at ${path}`, 'MANIFEST_INVALID');
}

export function checkNode(manifest: Manifest, version = process.versions.node): boolean {
  return satisfies(version, manifest.requires.node);
}

export function envPrefixFor(name: string): string {
  const prefix = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `${/^\d/.test(prefix) ? 'APP_' : ''}${prefix}_`;
}

export function checkName(name: string): string {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(name) || name.endsWith('-')) {
    throw new ForgeError('NAME_INVALID', `"${name}" cannot be a project name.`, { category: 'validation', hint: 'Use lowercase letters, digits and dashes, starting with a letter.' });
  }
  return name;
}
