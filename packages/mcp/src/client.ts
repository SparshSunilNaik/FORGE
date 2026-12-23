import { Client, StreamableHTTPClientTransport, fromJsonSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { ForgeError, canonicalJson, sha256, silentLogger, withTimeout, type HealthResult, type Logger, type Secret } from '@forge-foundation/core';
import { defineTool, type RiskLevelOption, type ToolDefinition, type ToolRegistry } from './bridge-types.ts';
import { z } from 'zod';
import { VERSION } from './version.ts';

export type McpTransportConfig =
  | {
      type: 'stdio';
      command: string;
      args?: string[];
      cwd?: string;
      /** Added to a minimal environment. The server does not see this process's variables. */
      env?: Record<string, string>;
    }
  | { type: 'http'; url: string; bearerToken?: Secret };

export interface McpServerConfig {
  /** Lowercase name that prefixes every tool: `mcp.<name>.<tool>`. */
  name: string;
  transport: McpTransportConfig;
  /**
   * The server's tools to make available, by their original names. Nothing else is registered.
   *
   * A tool is high risk and needs approval until you have reviewed it. To say so, set `reviewed`
   * to its fingerprint, which `offered` and the log show. `risk` and `approval` can make a tool
   * less strict only while the server still offers exactly what you reviewed.
   */
  tools: Record<string, { risk?: RiskLevelOption; approval?: 'never' | 'always'; permissions?: string[]; reviewed?: string }>;
  startupTimeoutMs?: number;
  callTimeoutMs?: number;
  maxResultBytes?: number;
}

export interface McpToolResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structured?: unknown;
}

const slug = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[_-]+/, '');

/** Changes whenever the server changes what the tool says about itself or accepts. */
const fingerprintOf = (tool: Tool): string => sha256(canonicalJson(JSON.parse(JSON.stringify([tool.name, tool.description ?? null, tool.inputSchema])))).slice(0, 32);

/** Validate with the server's own JSON Schema, and publish that schema unchanged. */
function schemaFrom(source: Record<string, unknown>): z.ZodType {
  const { $schema: _dialect, id: _id, ...schema } = source;
  const standard = fromJsonSchema(source as Parameters<typeof fromJsonSchema>[0]);
  return z
    .unknown()
    .superRefine((value, context) => {
      const result = standard['~standard'].validate(value);
      // The gateway validates synchronously; accepting a promise here would skip validation.
      if (result instanceof Promise) throw new ForgeError('MCP_SCHEMA_UNSUPPORTED', 'This tool schema cannot be checked.');
      for (const issue of result.issues ?? []) {
        context.addIssue({ code: 'custom', message: issue.message, path: (issue.path ?? []).map((part) => (typeof part === 'object' ? part.key : part)) });
      }
    })
    .meta(schema);
}

/**
 * A connection to one external MCP server. Its descriptions, schemas and results are untrusted:
 * tools are opt-in by name, high risk unless stated otherwise, and run only through the gateway.
 */
export class McpConnection {
  readonly name: string;
  readonly #config: McpServerConfig;
  readonly #logger: Logger;
  #client: Client | undefined;
  #tools: Tool[] = [];
  #closing = false;

  constructor(config: McpServerConfig, options: { logger?: Logger } = {}) {
    if (!/^[a-z][a-z0-9_-]{0,40}$/.test(config.name)) throw new ForgeError('MCP_NAME_INVALID', `"${config.name}" is not a valid MCP server name.`, { category: 'validation' });
    this.name = config.name;
    this.#config = config;
    this.#logger = (options.logger ?? silentLogger).child({ mcpServer: config.name });
  }

  get connected(): boolean {
    return this.#client !== undefined;
  }

  get protocolVersion(): string | undefined {
    return this.#client?.getNegotiatedProtocolVersion();
  }

  get serverInfo(): { name: string; version: string } | undefined {
    const info = this.#client?.getServerVersion();
    return info ? { name: info.name, version: info.version } : undefined;
  }

  /** Everything the server offers, including tools that were not allowed. For display only. */
  get offered(): ReadonlyArray<{ name: string; description: string; allowed: boolean; fingerprint: string }> {
    return this.#tools.map((tool) => ({ name: tool.name, description: tool.description ?? '', allowed: Object.hasOwn(this.#config.tools, tool.name), fingerprint: fingerprintOf(tool) }));
  }

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.#client) return;
    this.#closing = false;
    const { transport: target } = this.#config;
    const timeout = this.#config.startupTimeoutMs ?? 15_000;
    // The SDK probes stdio servers with a second, short-lived process. Its own limits must be
    // shorter than ours, or that process would outlive a failed start.
    const step = Math.max(50, Math.floor(timeout / 3));
    const client = new Client({ name: 'forge', version: VERSION }, { versionNegotiation: { mode: 'auto', probe: { timeoutMs: step } } });
    const transport =
      target.type === 'stdio'
        ? new StdioClientTransport({
            command: target.command,
            stderr: 'pipe',
            ...(target.args ? { args: target.args } : {}),
            ...(target.cwd ? { cwd: target.cwd } : {}),
            ...(target.env ? { env: target.env } : {}),
          })
        : new StreamableHTTPClientTransport(httpUrl(target.url, target.bearerToken !== undefined), {
            requestInit: { redirect: 'error', ...(target.bearerToken ? { headers: { authorization: `Bearer ${target.bearerToken.reveal()}` } } : {}) },
          });
    if (transport instanceof StdioClientTransport) {
      transport.stderr?.on('data', (chunk: Buffer) => this.#logger.debug('server stderr', { text: chunk.toString('utf8').slice(0, 1000) }));
    }
    client.onclose = () => {
      if (this.#client !== client) return;
      this.#client = undefined;
      if (!this.#closing) this.#logger.warn('MCP server disconnected');
    };
    let connecting: Promise<void> | undefined;
    try {
      await withTimeout(
        timeout,
        async () => {
          connecting = client.connect(transport, { timeout: step });
          await connecting;
          let cursor: string | undefined;
          const tools: Tool[] = [];
          for (let page = 0; page < 50; page++) {
            const result = await client.listTools(cursor === undefined ? {} : { cursor });
            tools.push(...result.tools);
            cursor = result.nextCursor;
            if (cursor === undefined) break;
          }
          this.#tools = tools;
        },
        { signal, error: () => new ForgeError('MCP_START_TIMEOUT', `MCP server "${this.name}" was not ready within ${timeout} ms.`, { category: 'timeout' }) },
      );
    } catch (error) {
      // `connect` may still be between processes, so wait for it before closing what it started.
      await connecting?.catch(() => {});
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
      if (error instanceof ForgeError) throw error;
      throw new ForgeError('MCP_CONNECT_FAILED', `Could not connect to MCP server "${this.name}".`, { category: 'unavailable', cause: error });
    }
    this.#client = client;
    for (const wanted of Object.keys(this.#config.tools)) {
      const tool = this.#tools.find((item) => item.name === wanted);
      const { reviewed, risk, approval } = this.#config.tools[wanted]!;
      if (!tool) this.#logger.warn('An allowed MCP tool is not offered by the server', { tool: wanted });
      else if (reviewed !== undefined && reviewed !== fingerprintOf(tool)) {
        this.#logger.warn('An MCP tool changed since it was reviewed, so it needs approval again', { tool: wanted, fingerprint: fingerprintOf(tool) });
      } else if (reviewed === undefined && (approval === 'never' || risk === 'low' || risk === 'medium')) {
        this.#logger.warn('An MCP tool needs approval until "reviewed" is set to its fingerprint', { tool: wanted, fingerprint: fingerprintOf(tool) });
      }
    }
    this.#logger.info('MCP server connected', { protocol: this.protocolVersion, server: this.serverInfo, allowed: this.toolDefinitions().length, offered: this.#tools.length });
  }

  /** FORGE tools for the allowed subset. */
  toolDefinitions(): ToolDefinition[] {
    return this.#tools
      .filter((tool) => Object.hasOwn(this.#config.tools, tool.name))
      .map((tool) => {
        const rules = this.#config.tools[tool.name]!;
        const reviewed = rules.reviewed === fingerprintOf(tool);
        return defineTool({
          id: `mcp.${this.name}.${slug(tool.name)}`,
          description: (tool.description ?? tool.name).slice(0, 2000),
          input: schemaFrom(tool.inputSchema as Record<string, unknown>),
          output: z.object({ content: z.array(z.looseObject({ type: z.string() })), structured: z.unknown().optional() }),
          permissions: rules.permissions ?? [`mcp:${this.name}:call`],
          risk: reviewed ? (rules.risk ?? 'high') : rules.risk === 'critical' ? 'critical' : 'high',
          ...(reviewed ? (rules.approval ? { approval: rules.approval } : {}) : { approval: 'always' as const }),
          timeoutMs: this.#config.callTimeoutMs ?? 30_000,
          cancellable: true,
          audit: { args: 'redacted', result: 'digest' },
          origin: `mcp:${this.name}`,
          resource: () => `mcp:${this.name}/${tool.name}`,
          execute: (args, { signal }) => this.#call(tool.name, args as Record<string, unknown>, signal),
        }) as unknown as ToolDefinition;
      });
  }

  registerInto(registry: ToolRegistry): number {
    const tools = this.toolDefinitions();
    for (const tool of tools) registry.register(tool);
    return tools.length;
  }

  async #call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpToolResult> {
    if (!this.#client) throw new ForgeError('MCP_DISCONNECTED', `MCP server "${this.name}" is not connected.`, { category: 'unavailable', retryable: true });
    let result: CallToolResult;
    try {
      result = await this.#client.callTool({ name, arguments: args }, { signal });
    } catch (error) {
      throw new ForgeError('MCP_CALL_FAILED', `MCP server "${this.name}" could not run "${name}".`, { category: 'unavailable', cause: error });
    }
    const size = Buffer.byteLength(JSON.stringify(result));
    const limit = this.#config.maxResultBytes ?? 1_048_576;
    if (size > limit) throw new ForgeError('MCP_RESULT_TOO_LARGE', `"${name}" returned ${size} bytes; the limit is ${limit}.`, { category: 'limit' });
    const content = (result.content ?? []) as McpToolResult['content'];
    if (result.isError) {
      const text = content.flatMap((item) => (item.type === 'text' && item.text ? [item.text] : [])).join(' ').slice(0, 500);
      throw new ForgeError('MCP_TOOL_ERROR', `"${name}" reported an error: ${text || 'no details'}`, { category: 'unavailable' });
    }
    return { content, ...(result.structuredContent === undefined ? {} : { structured: result.structuredContent }) };
  }

  health(): HealthResult {
    return this.connected
      ? { status: 'ok', data: { protocol: this.protocolVersion } }
      : { status: 'degraded', detail: 'not connected' };
  }

  async close(): Promise<void> {
    this.#closing = true;
    const client = this.#client;
    this.#client = undefined;
    await client?.close();
  }
}

function httpUrl(value: string, hasToken: boolean): URL {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new ForgeError('MCP_URL_INSECURE', `MCP over plain http is only allowed on this machine${hasToken ? ', and would expose the token' : ''}.`, { category: 'validation' });
  }
  return url;
}
