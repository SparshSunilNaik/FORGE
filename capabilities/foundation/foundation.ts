import { resolve } from 'node:path';
import type { Capability, Logger } from '@forge-foundation/core';
import { loadConfig, type LoadedConfig } from '@forge-foundation/config';
import { instanceCapability } from '@forge-foundation/lifecycle';
import { createLogger, jsonSink, observabilityCapability, prettySink } from '@forge-foundation/observability';
import type { MigrationSet } from '@forge-foundation/storage';
import { z } from 'zod';

/** The folder that holds package.json, from `src/forge` and from `dist/forge` alike. */
export const projectRoot = resolve(import.meta.dirname, '../..');

export const foundationSettings = {
  app: z.strictObject({ dataDir: z.string().min(1).default('data') }).prefault({}),
  logging: z
    .strictObject({
      level: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
      format: z.enum(['auto', 'json', 'pretty']).default('auto'),
    })
    .prefault({}),
};

export interface FoundationSettings {
  app: { dataDir: string };
  logging: { level: 'debug' | 'info' | 'warn' | 'error'; format: 'auto' | 'json' | 'pretty' };
}

/** Facts that one capability gives to another when the application is put together. */
export interface Shared {
  migrations: MigrationSet[];
}

/** A path inside the data folder. */
export function inData(settings: FoundationSettings, ...parts: string[]): string {
  return resolve(projectRoot, settings.app.dataDir, ...parts);
}

/** Precedence, lowest first: schema defaults, config/default.json, config/local.json, environment, overrides. */
export function load<S extends z.ZodType>(schema: S, envPrefix: string, overrides: Record<string, unknown> = {}): LoadedConfig<z.output<S>> {
  return loadConfig({
    schema,
    files: [
      { name: 'config/default.json', path: resolve(projectRoot, 'config/default.json'), optional: true },
      { name: 'config/local.json', path: resolve(projectRoot, 'config/local.json'), optional: true },
    ],
    env: { prefix: envPrefix },
    overrides,
  });
}

export function appLogger(settings: FoundationSettings): Logger {
  const { level, format } = settings.logging;
  const pretty = format === 'pretty' || (format === 'auto' && process.stderr.isTTY);
  return createLogger({ level, sink: pretty ? prettySink() : jsonSink() });
}

export function foundation(settings: FoundationSettings): Capability<any>[] {
  return [instanceCapability({ lockPath: inData(settings, 'app.lock') }), observabilityCapability()];
}
