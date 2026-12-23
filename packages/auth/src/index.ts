import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import { Storage } from '@forge-foundation/storage';
import { AuthService, type AuthServiceOptions } from './service.ts';
import { LocalAccess } from './web.ts';
import { VERSION } from './version.ts';

export * from './password.ts';
export * from './service.ts';
export * from './web.ts';
export { VERSION };

export const Auth = capabilityKey<AuthService>('auth');

export function authCapability(options: Omit<AuthServiceOptions, 'db' | 'clock'>): Capability<AuthService> {
  return defineCapability({
    key: Auth,
    version: VERSION,
    description: 'Users, sessions and API tokens',
    requires: [Storage],
    setup: ({ get, clock, logger }) => {
      const auth = new AuthService({ ...options, db: get(Storage), clock });
      auth.events.on('auth', ({ payload }) => logger.info(payload.type, { principal: payload.principalId, credential: payload.tokenId }));
      return auth;
    },
  });
}

export const Local = capabilityKey<LocalAccess>('local-access');

/** Access for the one person who runs the application on this machine. Needs no database. */
export function localAccessCapability(options: { file: string }): Capability<LocalAccess> {
  return defineCapability({
    key: Local,
    version: VERSION,
    description: 'Single-user local access',
    setup: ({ app }) => new LocalAccess({ file: options.file, app: app.name }),
  });
}
