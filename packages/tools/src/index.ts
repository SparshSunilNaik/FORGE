import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import { Approvals } from '@forge-foundation/approvals';
import { Audit } from '@forge-foundation/audit';
import type { Policy } from '@forge-foundation/permissions';
import { ToolGateway } from './gateway.ts';
import { ToolRegistry, type ToolDefinition } from './registry.ts';
import { VERSION } from './version.ts';

export * from './files.ts';
export * from './gateway.ts';
export * from './registry.ts';
export { VERSION };

export const Tools = capabilityKey<ToolGateway>('tools');

export function toolsCapability(options: { policy: Policy; tools: readonly ToolDefinition[] }): Capability<ToolGateway> {
  return defineCapability({
    key: Tools,
    version: VERSION,
    description: 'Tool registry and execution gateway',
    after: [Approvals, Audit],
    setup: ({ find, logger }) => {
      const registry = new ToolRegistry();
      for (const tool of options.tools) registry.register(tool);
      const approvals = find(Approvals);
      const audit = find(Audit);
      return new ToolGateway({ registry, policy: options.policy, logger, ...(approvals ? { approvals } : {}), ...(audit ? { audit } : {}) });
    },
    stop: (gateway) => gateway.close(),
    health: (gateway) => ({ status: 'ok', data: { tools: gateway.registry.list().length } }),
  });
}
