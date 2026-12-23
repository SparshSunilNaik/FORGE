import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import { Tools } from '@forge-foundation/tools';
import { McpConnection, type McpServerConfig } from './client.ts';
import { VERSION } from './version.ts';

export * from './client.ts';
export * from './server.ts';
export { VERSION };

export const Mcp = capabilityKey<McpConnection[]>('mcp');

/** Connect to external MCP servers and register their allowed tools. One failing server does not stop the rest. */
export function mcpCapability(options: { servers: readonly McpServerConfig[] }): Capability<McpConnection[]> {
  return defineCapability({
    key: Mcp,
    version: VERSION,
    description: 'External MCP servers',
    requires: [Tools],
    setup: async ({ get, logger }) => {
      const { registry } = get(Tools);
      const connections = options.servers.map((server) => new McpConnection(server, { logger }));
      await Promise.all(
        connections.map(async (connection) => {
          try {
            await connection.connect();
            connection.registerInto(registry);
          } catch (error) {
            logger.error('MCP server unavailable; its tools are not registered', { mcpServer: connection.name, error });
          }
        }),
      );
      return connections;
    },
    stop: async (connections) => void (await Promise.allSettled(connections.map((connection) => connection.close()))),
    health: (connections) => {
      const down = connections.filter((connection) => !connection.connected).map((connection) => connection.name);
      return down.length ? { status: 'degraded', detail: `Not connected: ${down.join(', ')}` } : { status: 'ok', data: { servers: connections.length } };
    },
  });
}
