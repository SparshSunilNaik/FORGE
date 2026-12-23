import { createApp } from '@forge-foundation/core';
import { appLogger, forgeCapabilities, type Settings } from './forge/index.ts';

export const NAME = '__FORGE_NAME__';
export const APP_VERSION = '0.1.0';

/** Tests build the same application with other settings. */
export function buildApp(settings: Settings) {
  return createApp({
    name: NAME,
    version: APP_VERSION,
    logger: appLogger(settings),
    capabilities: [
      ...forgeCapabilities(settings),
      // Add your own with defineCapability(). They start in dependency order.
    ],
  });
}
