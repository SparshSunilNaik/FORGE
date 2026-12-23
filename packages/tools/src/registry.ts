import { ForgeError, sha256, canonicalJson } from '@forge-foundation/core';
import type { RiskLevel } from '@forge-foundation/approvals';
import type { Principal } from '@forge-foundation/permissions';
import { z } from 'zod';

export interface ToolContext {
  /** Aborts on timeout, cancellation or shutdown. Pass it to everything that can take it. */
  signal: AbortSignal;
  principal: Principal;
  correlationId: string;
  /** Stable for one logical call, so a tool can make its own effects idempotent. */
  callId: string;
}

export type ApprovalRule<A> = 'never' | 'always' | ((args: A) => boolean);

export interface ToolDefinition<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  /** Lowercase dotted name, for example `workspace.write_file`. */
  id: string;
  description: string;
  input: I;
  output: O;
  /** All are required. An empty list must be stated, so that it is a decision and not an oversight. */
  permissions: readonly string[];
  risk: RiskLevel;
  timeoutMs: number;
  /** Whether `execute` really stops when its signal aborts. */
  cancellable: boolean;
  /** How arguments and results appear in the audit log. */
  audit: { args: 'redacted' | 'digest' | 'none'; result: 'redacted' | 'digest' | 'none' };
  /** Defaults to `always` for high and critical risk, otherwise `never`. */
  approval?: ApprovalRule<z.output<I>>;
  /** Names what the call affects, for approvers and the audit log. */
  resource?(args: z.output<I>): string;
  /** Where the definition came from. Anything but `local` is outside this application's code. */
  origin?: string;
  execute(args: z.output<I>, context: ToolContext): Promise<z.input<O>>;
}

export const ToolDescriptorSchema = z
  .object({
    id: z.string(),
    description: z.string(),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.record(z.string(), z.unknown()),
    permissions: z.array(z.string()),
    risk: z.enum(['low', 'medium', 'high', 'critical']),
    timeoutMs: z.number(),
    cancellable: z.boolean(),
    approval: z.enum(['never', 'always', 'conditional']),
    origin: z.string(),
  })
  .meta({ id: 'ToolDescriptor', title: 'FORGE tool descriptor' });
export type ToolDescriptor = z.infer<typeof ToolDescriptorSchema>;

export type AnyTool = ToolDefinition<z.ZodType, z.ZodType>;

export function defineTool<I extends z.ZodType, O extends z.ZodType>(definition: ToolDefinition<I, O>): ToolDefinition<I, O> {
  return definition;
}

export function approvalRule(tool: AnyTool): ApprovalRule<unknown> {
  return (tool.approval as ApprovalRule<unknown> | undefined) ?? (tool.risk === 'high' || tool.risk === 'critical' ? 'always' : 'never');
}

const ID = /^[a-z][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*)+$/;

export class ToolRegistry {
  readonly #tools = new Map<string, AnyTool>();

  register<I extends z.ZodType, O extends z.ZodType>(tool: ToolDefinition<I, O>): this {
    const bad = (why: string) => new ForgeError('TOOL_INVALID', `Tool "${tool.id}": ${why}`, { category: 'validation' });
    if (!ID.test(tool.id)) throw bad('the id must look like "area.action".');
    if (this.#tools.has(tool.id)) throw new ForgeError('TOOL_DUPLICATE', `Tool "${tool.id}" is already registered.`, { category: 'conflict' });
    if (!tool.description.trim()) throw bad('a description is required.');
    if (!(tool.timeoutMs > 0)) throw bad('a positive timeout is required.');
    if (tool.risk === 'critical' && approvalRule(tool as unknown as AnyTool) !== 'always') throw bad('critical tools must always require approval.');
    this.#tools.set(tool.id, Object.freeze({ ...tool }) as unknown as AnyTool);
    return this;
  }

  get(id: string): AnyTool {
    const tool = this.#tools.get(id);
    if (!tool) throw new ForgeError('TOOL_NOT_FOUND', 'There is no such tool.', { category: 'not_found', details: { tool: id.slice(0, 100) } });
    return tool;
  }

  has(id: string): boolean {
    return this.#tools.has(id);
  }

  list(): AnyTool[] {
    return [...this.#tools.values()];
  }

  describe(id: string): ToolDescriptor {
    const tool = this.get(id);
    const rule = approvalRule(tool);
    const schema = (type: z.ZodType, io: 'input' | 'output') => z.toJSONSchema(type, { io, unrepresentable: 'any' }) as Record<string, unknown>;
    return {
      id: tool.id,
      description: tool.description,
      inputSchema: schema(tool.input, 'input'),
      outputSchema: schema(tool.output, 'output'),
      permissions: [...tool.permissions],
      risk: tool.risk,
      timeoutMs: tool.timeoutMs,
      cancellable: tool.cancellable,
      approval: typeof rule === 'string' ? rule : 'conditional',
      origin: tool.origin ?? 'local',
    };
  }

  /** Changes whenever a tool's contract does, so an approval cannot carry over to a redefined tool. */
  fingerprint(id: string): string {
    return sha256(canonicalJson(JSON.parse(JSON.stringify(this.describe(id)))));
  }
}
