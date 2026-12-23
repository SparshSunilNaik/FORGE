import { Policy } from '@forge-foundation/permissions';

/**
 * Who may do what. Anything not granted here is refused.
 * `area:*` covers a whole area; `area:action@own` only what the caller owns.
 */
export const policy = new Policy({
  user: { permissions: ['tools:list', 'workspace:read'] },
  operator: { permissions: ['approvals:read', 'approvals:decide', 'workspace:write'], inherits: ['user'] },
});
