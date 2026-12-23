import type { Capability } from '@forge-foundation/core';
import { approvalMigrations, approvalsCapability, type ApprovalEngine } from '@forge-foundation/approvals';
import { z } from 'zod';
import { policy } from '../policy.ts';

export const settings = z
  .strictObject({
    /** Time allowed for a decision. */
    decisionMinutes: z.number().positive().default(60),
    /** Time allowed between approval and execution. */
    executionMinutes: z.number().positive().default(15),
    /** Refuse approval by the person an agent works for. */
    requireSecondPerson: z.boolean().default(false),
  })
  .prefault({});

export const migrations = [approvalMigrations];

export function create(all: { approvals: z.output<typeof settings> }): Capability<ApprovalEngine> {
  const { decisionMinutes, executionMinutes, requireSecondPerson } = all.approvals;
  return approvalsCapability({ policy, decisionTtlMs: decisionMinutes * 60_000, executionTtlMs: executionMinutes * 60_000, requireSecondPerson });
}
