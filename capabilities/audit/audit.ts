import type { Capability } from '@forge-foundation/core';
import { auditCapability, auditMigrations, type AuditLog } from '@forge-foundation/audit';
import { z } from 'zod';

export const settings = z.strictObject({ retentionDays: z.number().positive().default(365) }).prefault({});

export const migrations = [auditMigrations];

export function create(all: { audit: z.output<typeof settings> }): Capability<AuditLog> {
  return auditCapability({ retentionDays: all.audit.retentionDays });
}
