import type { Capability } from '@forge-foundation/core';
import { localAccessCapability, type LocalAccess } from '@forge-foundation/auth';
import { inData, type FoundationSettings } from './foundation.ts';

export function create(all: FoundationSettings): Capability<LocalAccess> {
  return localAccessCapability({ file: inData(all, 'access.key') });
}
