import { ApprovalEngine, approvalMigrations } from '@forge-foundation/approvals';
import { AuditLog, auditMigrations } from '@forge-foundation/audit';
import { Policy, delegate, type Principal } from '@forge-foundation/permissions';
import { migrate, openDatabase } from '@forge-foundation/storage';
import { ToolGateway, ToolRegistry, defineTool } from '@forge-foundation/tools';
import { z } from 'zod';

const policy = new Policy({ editor: { permissions: ['pages:publish', 'approvals:decide'] } });
const db = openDatabase({ path: ':memory:' });
migrate(db, [approvalMigrations, auditMigrations]);
const approvals = new ApprovalEngine({ db, policy });
const audit = new AuditLog({ db });

const registry = new ToolRegistry();
registry.register(
  defineTool({
    id: 'pages.publish',
    description: 'Publish a page.',
    input: z.strictObject({ page: z.string() }),
    output: z.strictObject({ url: z.string() }),
    permissions: ['pages:publish'],
    risk: 'high', // High risk waits for a person, unless the tool says otherwise.
    timeoutMs: 5_000,
    cancellable: false,
    audit: { args: 'redacted', result: 'redacted' },
    execute: async ({ page }) => ({ url: `https://example.com/${page}` }),
  }),
);
const gateway = new ToolGateway({ registry, policy, approvals, audit });

const ann: Principal = { id: 'ann', kind: 'user', roles: ['editor'] };
// The agent can do what Ann can do, and only within this scope.
const agent = delegate(ann, { id: 'agent:1', scope: ['pages:*'] });

const asked = await gateway.invoke({ principal: agent, tool: 'pages.publish', args: { page: 'news' }, correlationId: 'cor_example' });
if (asked.status !== 'approval_required') throw new Error(asked.status);
console.log(asked.status, asked.approval.display);

await approvals.decide(asked.approval.id, { decision: 'approve', approver: ann });
const result = await gateway.resume(asked.approval.id, { principal: agent });
console.log(result.status === 'ok' && result.output);

const replay = await gateway.resume(asked.approval.id, { principal: agent });
console.log('a second time:', replay.status);
const { events } = await audit.query({ correlationId: 'cor_example' });
console.log('audited:', events.length > 0);
db.close();

// Output:
// approval_required { page: 'news' }
// { url: 'https://example.com/news' }
// a second time: error
// audited: true
