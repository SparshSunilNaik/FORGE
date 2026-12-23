# Tools, access and approvals

## Who acts

Everything that acts is a `Principal`: a user, a service with an API token, an agent or the system.
Roles in `src/policy.ts` grant permissions. What no role grants is refused.

| Permission | Covers |
| --- | --- |
| `runs:read` | One action |
| `runs:*` | Every action in one area |
| `runs:read@own` | Only what the caller owns |

An agent is a delegate of the person it works for. It can do what that person may do *and* what its
scope allows, never more than either. Both are checked at every call, so taking a role away stops a
running agent.

## Accounts

`agent-harness` manages accounts on the command line: `npm run admin -- create-user ann --role operator`.
Passwords are stored as scrypt hashes. There is no cookie: browsers send cookies to every port of
`127.0.0.1`, so another local server could take the session and act as you. The page keeps its session in
its own tab and sends it in a header. Each tab signs in for itself. API tokens are shown once, stored as hashes, and
can expire or be revoked. A token made for a person (`createToken({ userId })`) never has more than that
person has at the time. No token can decide an approval. Work that continues later must keep both `id`
and `token` of whoever started it, and ask `currentPrincipal` for what they may do now.

`local-access` is for an application with one user on one computer. It has no accounts: a printed link
signs in the tab where you open it.

## Tools

A tool states its input, output, permissions, risk, time limit and what the audit log may keep. The
gateway checks all of that, so no tool can forget it.

<!-- example: tools.ts -->
```ts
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
```
<!-- /example -->

| Risk | Without another rule |
| --- | --- |
| `low`, `medium` | Runs when permitted |
| `high`, `critical` | Waits for approval |

A tool can set `approval` to `never`, `always` or a function of its arguments. Results reach a model
marked as untrusted data. Text in them never adds permission.

## Approvals

An approval belongs to one operation: the action, its exact arguments, the agent and the person behind
it. A digest binds them. Change anything and the approval no longer fits.

| State | Meaning |
| --- | --- |
| `pending` | Waits for a person, for 60 minutes by default |
| `approved` | May run once, within 15 minutes by default |
| `denied`, `expired`, `cancelled` | Will never run |
| `executed` | Ran, with success or failure |
| `interrupted` | The application stopped while it ran. Whether it took effect is unknown, so a person must look |

Only people who signed in can decide. Agents and API tokens cannot, whatever their role. A person may
approve what their own agent asks for. Set `approvals.requireSecondPerson` to rule that out.

## MCP servers

`forge add mcp` connects tools from [MCP](https://modelcontextprotocol.io) servers:

```json
{
  "schemaVersion": 1,
  "mcp": {
    "servers": {
      "files": { "type": "stdio", "command": "node", "args": ["./my-server.js"], "tools": { "read": { "risk": "low", "reviewed": "<fingerprint>", "permissions": ["mcp:read"] } } }
    }
  }
}
```

Only the tools you list are available, and at first each one is high risk and needs approval. To ask for
less, read what the tool says about itself, and set `reviewed` to its fingerprint. The application logs
the fingerprint when it connects. If the server changes the tool later, it needs approval again. A local
server does not receive this application's environment variables.

**Scope.** FORGE supports listing and calling tools over stdio and streamable HTTP, and can offer its
own tools over stdio. It was tested with its own server and with the protocol project's reference
server. Resources, prompts, sampling, elicitation and OAuth sign-in are not supported.
