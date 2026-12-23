import { createApp, defineCapability, type Capability } from '@forge-foundation/core';
import { Models } from '@forge-foundation/models';
import { Observability } from '@forge-foundation/observability';
import { Storage } from '@forge-foundation/storage';
import { Chat, ChatService } from './chat.ts';
import { appLogger, forgeCapabilities, type CapabilityName, type Settings } from './forge/index.ts';

export const NAME = '__FORGE_NAME__';
export const APP_VERSION = '0.1.0';

function chatCapability(settings: Settings): Capability<ChatService> {
  return defineCapability({
    key: Chat,
    version: APP_VERSION,
    description: 'Conversations',
    requires: [Storage, Models, Observability],
    setup: ({ get, logger }) =>
      new ChatService({ db: get(Storage), provider: get(Models), metrics: get(Observability).metrics, logger, defaultModel: settings.models.model, ...settings.chat }),
    start: (chat) => chat.recover(),
  });
}

/** Tests build the same application with other settings and a scripted model. */
export function buildApp(settings: Settings, replace: Partial<Record<CapabilityName, Capability<any>>> = {}) {
  return createApp({
    name: NAME,
    version: APP_VERSION,
    logger: appLogger(settings),
    capabilities: [...forgeCapabilities(settings, replace), chatCapability(settings)],
  });
}
