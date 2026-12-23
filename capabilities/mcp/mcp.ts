import { resolveSecret, secretReference } from '@forge-foundation/config';
import { mcpCapability, type McpConnection, type McpServerConfig } from '@forge-foundation/mcp';
import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import { Tools } from '@forge-foundation/tools';
import { z } from 'zod';
import { projectRoot } from './foundation.ts';

const tool = z.strictObject({
  /** Tools count as high risk, and need approval, until you have reviewed them. */
  risk: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  approval: z.enum(['never', 'always']).optional(),
  permissions: z.array(z.string()).optional(),
  /** The fingerprint of the tool as you reviewed it, from the log. Without it, a lower risk does not count. */
  reviewed: z.string().optional(),
});
const common = {
  /** The server's tools to allow, by name. Nothing else is available. */
  tools: z.record(z.string(), tool),
  startupTimeoutMs: z.number().int().positive().optional(),
  callTimeoutMs: z.number().int().positive().optional(),
};

export const settings = z
  .strictObject({
    servers: z
      .record(
        z.string(),
        z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('stdio'), command: z.string().min(1), args: z.array(z.string()).default([]), env: z.record(z.string(), secretReference()).default({}), ...common }),
          z.strictObject({ type: z.literal('http'), url: z.url(), bearerToken: secretReference().optional(), ...common }),
        ]),
      )
      .default({}),
  })
  .prefault({});

const secret = (reference: string) => resolveSecret(reference, { baseDir: projectRoot });

export function create(all: { mcp: z.output<typeof settings> }): Capability<McpConnection[]> {
  let inner: Capability<McpConnection[]> | undefined;
  return defineCapability({
    key: capabilityKey<McpConnection[]>('mcp'),
    version: '1.0.0',
    description: 'External MCP servers from the configuration',
    requires: [Tools],
    // Secrets are read here, when the application starts, and not when settings load.
    setup: async (context) => {
      const servers = await Promise.all(
        Object.entries(all.mcp.servers).map(async ([name, server]): Promise<McpServerConfig> => {
          const { type, tools, startupTimeoutMs, callTimeoutMs, ...rest } = server;
          const limits = { ...(startupTimeoutMs ? { startupTimeoutMs } : {}), ...(callTimeoutMs ? { callTimeoutMs } : {}) };
          const allowed = tools as McpServerConfig['tools'];
          if ('url' in rest) {
            return { name, tools: allowed, ...limits, transport: { type: 'http', url: rest.url, ...(rest.bearerToken ? { bearerToken: await secret(rest.bearerToken) } : {}) } };
          }
          const env = Object.fromEntries(await Promise.all(Object.entries(rest.env).map(async ([key, reference]) => [key, (await secret(reference)).reveal()] as const)));
          return { name, tools: allowed, ...limits, transport: { type: 'stdio', command: rest.command, args: rest.args, cwd: projectRoot, env } };
        }),
      );
      inner = mcpCapability({ servers });
      return inner.setup(context);
    },
    stop: (connections, context) => inner?.stop?.(connections, context),
    health: (connections) => inner?.health?.(connections) ?? { status: 'ok' },
  });
}
