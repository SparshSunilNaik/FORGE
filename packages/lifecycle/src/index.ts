import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import { acquireInstanceLock, type InstanceLock } from './lock.ts';
import { VERSION } from './version.ts';

export * from './lock.ts';
export * from './main.ts';
export * from './port.ts';
export * from './process.ts';
export { VERSION };

export const Instance = capabilityKey<InstanceLock>('instance');

/** Holds the single-instance lock for as long as the application runs. */
export function instanceCapability(options: { lockPath: string }): Capability<InstanceLock> {
  return defineCapability({
    key: Instance,
    version: VERSION,
    description: 'Single-instance lock',
    setup: ({ app, logger }) => {
      const lock = acquireInstanceLock(options.lockPath, { app: app.name, version: app.version });
      if (lock.previousCrash) logger.warn('The previous run did not shut down cleanly', { previousPid: lock.previousCrash.pid });
      return lock;
    },
    stop: (lock) => lock.release(),
  });
}
