import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import type { Principal } from '@forge-foundation/permissions';
import type { ToolGateway } from '@forge-foundation/tools';

export interface McpServerOptions {
  gateway: ToolGateway;
  name: string;
  version: string;
  /** Who the connected client acts as. The protocol client cannot choose or change this. */
  principal: Principal;
  /** Tool ids to publish. There is no "all". */
  expose: readonly string[];
}

/** MCP names allow fewer characters than FORGE ids in some clients, so dots become underscores. */
export const mcpToolName = (id: string) => id.replaceAll('.', '_');

/** Publish selected tools over MCP. Calls pass through the gateway like any other. */
export function createMcpServer(options: McpServerOptions): McpServer {
  const { gateway, principal } = options;
  const server = new McpServer({ name: options.name, version: options.version });
  for (const id of options.expose) {
    const tool = gateway.registry.get(id);
    server.registerTool(
      mcpToolName(id),
      {
        description: tool.description,
        inputSchema: tool.input as never,
        annotations: { readOnlyHint: tool.risk === 'low', destructiveHint: tool.risk === 'high' || tool.risk === 'critical' },
      },
      (async (args: unknown, context: { mcpReq?: { signal?: AbortSignal } }) => {
        const signal = context?.mcpReq?.signal;
        const outcome = await gateway.invoke({ principal, tool: id, args, ...(signal ? { signal } : {}) });
        if (outcome.status === 'ok') return { content: [{ type: 'text', text: JSON.stringify(outcome.output) }] };
        const text =
          outcome.status === 'approval_required'
            ? `Approval ${outcome.approval.id} is needed before this can run. Nothing has been changed.`
            : `${outcome.error.code}: ${outcome.error.message}`;
        return { isError: true, content: [{ type: 'text', text }] };
      }) as never,
    );
  }
  return server;
}

/**
 * Serve over this process's standard input and output. Nothing else may write to stdout.
 * Speaks both the current protocol and the older handshake.
 */
export function serveMcpOverStdio(options: McpServerOptions): StdioServerHandle {
  return serveStdio(() => createMcpServer(options));
}
