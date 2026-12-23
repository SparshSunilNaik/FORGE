import { readFileSync } from 'node:fs';
import { ForgeError, describeIssues, redact } from '@forge-foundation/core';
import { z } from 'zod';

export * from './secrets.ts';
export { VERSION } from './version.ts';

type Json = Record<string, unknown>;

export interface ConfigFile {
  /** Layer name shown in diagnostics, for example "project". */
  name: string;
  path: string;
  /** A missing optional file is an empty layer. A missing required file is an error. */
  optional?: boolean;
}

/** Upgrades a file written for version `from` to `from + 1`. */
export type ConfigMigration = (values: Json) => Json;

export interface LoadConfigOptions<S extends z.ZodType> {
  schema: S;
  /** Lowest precedence. Schema defaults apply below even these. */
  defaults?: Json;
  /** Later files override earlier ones. */
  files?: ConfigFile[];
  /** `PREFIX_SECTION__KEY_NAME` sets `section.keyName`. */
  env?: { prefix: string; source?: Record<string, string | undefined> };
  /** Highest precedence: explicit command line arguments. */
  overrides?: Json;
  /** Current version of the file format. Files declare theirs in `schemaVersion`; absent means 1. */
  schemaVersion?: number;
  /** Keyed by the version each step upgrades from. */
  migrations?: Record<number, ConfigMigration>;
}

export interface ConfigSetting {
  path: string;
  value: unknown;
  source: string;
}

export interface LoadedConfig<T> {
  value: T;
  /** Every setting with the layer that supplied it, redacted for display. */
  explain(): ConfigSetting[];
}

const isPlain = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/** Objects merge key by key. Arrays and scalars replace. */
function mergeInto(target: Json, layer: Json, source: string, origins: Map<string, string>, prefix = ''): void {
  for (const [key, value] of Object.entries(layer)) {
    if (value === undefined) continue;
    if (FORBIDDEN.has(key)) throw new ForgeError('CONFIG_INVALID', `${source}: the key "${key}" is not allowed.`, { category: 'validation' });
    const path = prefix ? `${prefix}.${key}` : key;
    if (isPlain(value)) {
      if (!isPlain(target[key])) target[key] = {};
      mergeInto(target[key] as Json, value, source, origins, path);
    } else {
      target[key] = structuredClone(value);
      for (const known of origins.keys()) if (known.startsWith(`${path}.`)) origins.delete(known);
      origins.set(path, source);
    }
  }
}

function readLayer(file: ConfigFile, options: { schemaVersion: number; migrations: Record<number, ConfigMigration> }): Json {
  let text: string;
  try {
    text = readFileSync(file.path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && file.optional) return {};
    throw new ForgeError('CONFIG_UNREADABLE', `Cannot read ${file.name} configuration at ${file.path}.`, { category: 'validation', cause: error });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's message quotes file content, which could be sensitive.
    throw new ForgeError('CONFIG_INVALID', `${file.path} is not valid JSON.`, { category: 'validation' });
  }
  if (!isPlain(parsed)) throw new ForgeError('CONFIG_INVALID', `${file.path} must contain a JSON object.`, { category: 'validation' });
  const { schemaVersion = 1, $schema: _ignored, ...rest } = parsed;
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new ForgeError('CONFIG_INVALID', `${file.path}: schemaVersion must be a positive integer.`, { category: 'validation' });
  }
  if (schemaVersion > options.schemaVersion) {
    throw new ForgeError('CONFIG_TOO_NEW', `${file.path} uses configuration version ${schemaVersion}, but this application understands up to ${options.schemaVersion}.`, {
      category: 'validation',
      hint: 'Upgrade the application, or restore the older configuration file.',
    });
  }
  let values: Json = rest;
  for (let version = schemaVersion; version < options.schemaVersion; version++) {
    const step = options.migrations[version];
    if (!step) throw new ForgeError('CONFIG_MIGRATION_MISSING', `No migration from configuration version ${version}.`, { category: 'validation' });
    values = step(values);
  }
  return values;
}

type JsonSchema = { type?: string | string[]; properties?: Record<string, JsonSchema>; anyOf?: JsonSchema[]; allOf?: JsonSchema[]; additionalProperties?: JsonSchema | boolean };

/** Find the schema at a path, so that environment strings convert to the declared type. */
function schemaAt(root: JsonSchema, path: string[]): JsonSchema | undefined {
  let node: JsonSchema | undefined = root;
  for (const key of path) {
    const branches: JsonSchema[] = [node, ...(node.anyOf ?? []), ...(node.allOf ?? [])];
    const holder = branches.find((branch) => branch.properties?.[key]) ?? branches.find((branch) => isPlain(branch.additionalProperties));
    node = holder?.properties?.[key] ?? (holder?.additionalProperties as JsonSchema | undefined);
    if (!node) return undefined;
  }
  return node;
}

function acceptsOnlyStrings(schema: JsonSchema): boolean {
  if (schema.anyOf) return schema.anyOf.filter((item) => item.type !== 'null').every(acceptsOnlyStrings);
  return schema.type === 'string' || (schema.type === undefined && !schema.properties);
}

const camel = (segment: string) => segment.toLowerCase().replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());

function envLayer(schema: z.ZodType, prefix: string, source: Record<string, string | undefined>): Json {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
  const out: Json = {};
  for (const [name, raw] of Object.entries(source)) {
    if (!name.startsWith(prefix) || raw === undefined || raw === '') continue;
    const path = name.slice(prefix.length).split('__').map(camel);
    const target = schemaAt(json, path);
    if (!target) {
      throw new ForgeError('CONFIG_UNKNOWN_VARIABLE', `Environment variable ${name} does not match any setting.`, {
        category: 'validation',
        hint: `It would set "${path.join('.')}". Use "__" between sections and "_" between words.`,
      });
    }
    let value: unknown = raw;
    if (!acceptsOnlyStrings(target)) {
      try {
        value = JSON.parse(raw);
      } catch {
        // Leave the text as it is; validation reports the type mismatch by path.
      }
    }
    let node = out;
    for (const key of path.slice(0, -1)) node = (node[key] ??= {}) as Json;
    node[path.at(-1)!] = value;
  }
  return out;
}

function leaves(value: unknown, prefix = ''): Array<[string, unknown]> {
  if (!isPlain(value) || Object.keys(value).length === 0) return prefix ? [[prefix, value]] : [];
  return Object.entries(value).flatMap(([key, item]) => leaves(item, prefix ? `${prefix}.${key}` : key));
}

/**
 * Resolve configuration. Precedence, lowest first:
 * schema defaults, `defaults`, each file in order, environment, `overrides`.
 */
export function loadConfig<S extends z.ZodType>(options: LoadConfigOptions<S>): LoadedConfig<z.output<S>> {
  const origins = new Map<string, string>();
  const merged: Json = {};
  const fileOptions = { schemaVersion: options.schemaVersion ?? 1, migrations: options.migrations ?? {} };
  mergeInto(merged, options.defaults ?? {}, 'defaults', origins);
  for (const file of options.files ?? []) mergeInto(merged, readLayer(file, fileOptions), file.name, origins);
  if (options.env) mergeInto(merged, envLayer(options.schema, options.env.prefix, options.env.source ?? process.env), 'environment', origins);
  mergeInto(merged, options.overrides ?? {}, 'arguments', origins);

  const result = options.schema.safeParse(merged);
  if (!result.success) {
    const issues = describeIssues(result.error).map((line, i) => {
      const path = result.error.issues[i]!.path.map(String).join('.');
      const source = origins.get(path);
      return source ? `${line} (from ${source})` : line;
    });
    throw new ForgeError('CONFIG_INVALID', `Configuration is invalid:\n  ${issues.join('\n  ')}`, { category: 'validation', details: { issues } });
  }
  const value = result.data;
  return {
    value,
    explain: () => {
      const safe = redact(value, { maxDepth: 20 });
      return leaves(safe)
        .map(([path, item]) => ({ path, value: item, source: origins.get(path) ?? 'schema default' }))
        .sort((a, b) => a.path.localeCompare(b.path));
    },
  };
}
