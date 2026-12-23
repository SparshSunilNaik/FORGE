import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import type { ModelProvider } from './types.ts';
import { VERSION } from './version.ts';

export * from './fixture.ts';
export * from './ollama.ts';
export * from './openai.ts';
export * from './types.ts';
export { VERSION };

export const Models = capabilityKey<ModelProvider>('models');

/** An unreachable model degrades the application but does not stop it from starting. */
export function modelsCapability(options: { provider: ModelProvider | (() => ModelProvider | Promise<ModelProvider>) }): Capability<ModelProvider> {
  return defineCapability({
    key: Models,
    version: VERSION,
    description: 'Model provider',
    setup: async ({ logger }) => {
      const provider = typeof options.provider === 'function' ? await options.provider() : options.provider;
      logger.info('Model provider', { provider: provider.id, locality: provider.locality });
      return provider;
    },
    health: async (provider) => {
      const { ok, detail, version } = await provider.health();
      return {
        status: ok ? 'ok' : 'degraded',
        ...(detail ? { detail } : {}),
        data: { provider: provider.id, locality: provider.locality, ...(version ? { version } : {}) },
      };
    },
  });
}
