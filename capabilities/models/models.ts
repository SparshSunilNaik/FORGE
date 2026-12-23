import type { Capability } from '@forge-foundation/core';
import { resolveSecret, secretReference } from '@forge-foundation/config';
import { OllamaProvider, OpenAICompatibleProvider, modelsCapability, type ModelProvider } from '@forge-foundation/models';
import { z } from 'zod';
import { projectRoot } from './foundation.ts';

const support = z.enum(['yes', 'no', 'unknown']);

export const settings = z
  .strictObject({
    provider: z.enum(['ollama', 'openai-compatible']).default('ollama'),
    baseUrl: z.url().default('http://127.0.0.1:11434'),
    /** The model to use. Empty means that the application must ask. */
    model: z.string().default(''),
    /** Allow an endpoint that is not on this machine. It sees every prompt, and may charge for use. */
    allowRemote: z.boolean().default(false),
    /** A reference such as env:API_KEY, never the key itself. */
    apiKey: secretReference().optional(),
    /** What you have checked about models whose endpoint does not report it. */
    declared: z
      .record(z.string(), z.strictObject({ tools: support.optional(), structuredOutput: support.optional(), vision: support.optional(), reasoning: support.optional(), contextTokens: z.number().int().positive().optional() }))
      .default({}),
  })
  .prefault({});

export function create(all: { models: z.output<typeof settings> }): Capability<ModelProvider> {
  const { provider, baseUrl, allowRemote, apiKey, declared } = all.models;
  return modelsCapability({
    provider: async () => {
      if (provider === 'ollama') return new OllamaProvider({ baseUrl, allowRemote });
      return new OpenAICompatibleProvider({
        baseUrl, allowRemote, models: declared,
        ...(apiKey === undefined ? {} : { apiKey: await resolveSecret(apiKey, { baseDir: projectRoot }) }),
      });
    },
  });
}
