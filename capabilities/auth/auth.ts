import type { Capability } from '@forge-foundation/core';
import { authCapability, authMigrations, type AuthService } from '@forge-foundation/auth';
import { z } from 'zod';
import { policy } from '../policy.ts';

export const settings = z
  .strictObject({
    sessionHours: z.number().positive().default(168),
    idleHours: z.number().positive().default(12),
  })
  .prefault({});

export const migrations = [authMigrations];

export function create(all: { auth: z.output<typeof settings> }): Capability<AuthService> {
  return authCapability({ policy, sessionTtlMs: all.auth.sessionHours * 3_600_000, sessionIdleMs: all.auth.idleHours * 3_600_000 });
}
