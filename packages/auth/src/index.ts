import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import { Storage } from '@forge-foundation/storage';
import { AuthService, type AuthServiceOptions } from './service.ts';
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
    setup: ({ get, clock }) => new AuthService({ ...options, db: get(Storage), clock }),
  });
}
