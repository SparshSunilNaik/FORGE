import { Approvals } from '@forge-foundation/approvals';
import { Audit, type AuditEvent } from '@forge-foundation/audit';
import { Auth } from '@forge-foundation/auth';
import { createApp, defineCapability, type Capability } from '@forge-foundation/core';
import { Jobs } from '@forge-foundation/jobs';
import { Models } from '@forge-foundation/models';
import { Observability } from '@forge-foundation/observability';
import { Storage } from '@forge-foundation/storage';
import { Tools } from '@forge-foundation/tools';
import { AgentService, Agent } from './agent.ts';
import { appLogger, forgeCapabilities, type CapabilityName, type Settings } from './forge/index.ts';
import { JobTypes } from './forge/jobs.ts';
import { policy } from './policy.ts';

export const NAME = '__FORGE_NAME__';
export const APP_VERSION = '0.1.0';

function agentCapability(settings: Settings): Capability<AgentService> {
  return defineCapability({
    key: Agent,
    version: APP_VERSION,
    description: 'Durable agent runs',
    requires: [Storage, Auth, Audit, Approvals, Jobs, JobTypes, Tools, Models, Observability],
    setup: ({ get, logger }) => {
      const audit = get(Audit);
      const approvals = get(Approvals);
      // One log answers who asked, who approved, what ran and how it ended.
      get(Auth).events.on('auth', ({ payload }) => {
        const failed = payload.type === 'auth.login_failed' || payload.type === 'auth.login_locked';
        audit.record({
          actor: payload.principalId ? { id: payload.principalId, kind: 'user' } : { id: 'anonymous', kind: 'anonymous' },
          action: payload.type, outcome: failed ? 'failure' : 'success', metadata: payload.tokenId ? { tokenId: payload.tokenId } : {},
        });
      });
      approvals.events.on('changed', ({ payload: approval }) => {
        const outcomes: Partial<Record<typeof approval.status, AuditEvent['outcome']>> = { approved: 'success', denied: 'denied', expired: 'failure', cancelled: 'failure', interrupted: 'failure' };
        const outcome = outcomes[approval.status];
        if (!outcome) return;
        const { decision } = approval;
        audit.record({
          actor: decision && (approval.status === 'approved' || approval.status === 'denied') ? { id: decision.approver.id, kind: decision.approver.kind as 'user' } : { id: 'system:approvals', kind: 'system' },
          action: `approval.${approval.status}`, resource: { type: 'approval', id: approval.id }, outcome, correlationId: approval.correlationId,
          metadata: { operation: approval.action, digest: approval.digest, risk: approval.risk, ...(decision?.note ? { note: decision.note } : {}) },
        });
      });
      return new AgentService({
        db: get(Storage), auth: get(Auth), audit, approvals, queue: get(Jobs).queue, tools: get(Tools), provider: get(Models), metrics: get(Observability).metrics,
        policy, logger, defaultModel: settings.models.model, ...settings.agent,
      });
    },
    start: (agent) => agent.start(),
    stop: (agent) => agent.stop(),
  });
}

/** Tests build the same application with other settings and a scripted model. */
export function buildApp(settings: Settings, replace: Partial<Record<CapabilityName, Capability<any>>> = {}) {
  return createApp({
    name: NAME,
    version: APP_VERSION,
    logger: appLogger(settings),
    capabilities: [...forgeCapabilities(settings, replace), agentCapability(settings)],
  });
}
