import { Policy } from '@forge-foundation/permissions';

/**
 * Who may do what. Anything not granted here is refused.
 * `area:*` covers a whole area; `area:action@own` only what the caller owns.
 *
 * An agent acts for the person who started its run. It can do what that person can do and what
 * `agent.scope` in the settings allows, and never more than either.
 */
export const policy = new Policy({
  /** Starts runs and sees their own. */
  requester: {
    permissions: ['runs:create', 'runs:read@own', 'runs:cancel@own', 'approvals:read@own', 'tools:list', 'workspace:read', 'workspace:write', 'time:read'],
  },
  /** Decides approvals and looks after every run. */
  operator: { permissions: ['runs:read', 'runs:cancel', 'approvals:read', 'approvals:decide', 'jobs:read', 'metrics:read'], inherits: ['requester'] },
  /** Reads everything and changes nothing. */
  auditor: { permissions: ['runs:read', 'approvals:read', 'jobs:read', 'audit:read', 'metrics:read', 'tools:list'] },
  admin: { permissions: [], inherits: ['operator', 'auditor'] },
});
