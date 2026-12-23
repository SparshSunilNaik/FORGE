import type { z } from 'zod';

/**
 * Your application's own settings, for example `{ greeting: z.string().default('Hello') }`.
 * They join FORGE's in config/default.json, config/local.json and the environment.
 */
export const ownSettings = {} satisfies Record<string, z.ZodType>;
