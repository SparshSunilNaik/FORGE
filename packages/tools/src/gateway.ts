import {
  ForgeError,
  canonicalJson,
  correlationId as currentCorrelationId,
  isForgeError,
  parseWith,
  randomId,
  runWithContext,
  sha256,
  silentLogger,
  toSafeError,
  withTimeout,
  type IdSource,
  type Logger,
  type SafeError,
} from '@forge-foundation/core';
import type { Approval, ApprovalEngine } from '@forge-foundation/approvals';
import type { AuditSink } from '@forge-foundation/audit';
import { describePrincipal, type Policy, type Principal } from '@forge-foundation/permissions';
import { approvalRule, type AnyTool, type ToolRegistry } from './registry.ts';

export type ToolOutcome =
  | { status: 'ok'; tool: string; callId: string; output: unknown; durationMs: number }
  | { status: 'approval_required'; tool: string; callId: string; approval: Approval }
  | { status: 'error'; tool: string; callId: string; error: SafeError };

export interface ToolCall {
  principal: Principal;
  tool: string;
  args: unknown;
  signal?: AbortSignal;
  correlationId?: string;
  /** Repeating a call that needs approval returns the same request. */
  idempotencyKey?: string;
  /** Shown to the approver. */
  reason?: string;
}

export interface ToolGatewayOptions {
  registry: ToolRegistry;
  policy: Policy;
  /** Without an engine, calls that need approval fail. They are never waved through. */
  approvals?: ApprovalEngine;
  audit?: AuditSink;
  logger?: Logger;
  ids?: IdSource;
}

/**
 * The only path from a request to a tool's code: permissions, then arguments, then approval,
 * then execution with a deadline, then output validation and audit.
 *
 * Authority comes from the `principal` argument alone. Nothing a tool returns is read as
 * permission, and results should be given to models as data (see `renderToolResult`).
 */
export class ToolGateway {
  readonly registry: ToolRegistry;
  readonly #o: ToolGatewayOptions;
  readonly #logger: Logger;
  readonly #ids: IdSource;
  readonly #active = new Set<Promise<unknown>>();
  readonly #shutdown = new AbortController();

  constructor(options: ToolGatewayOptions) {
    this.registry = options.registry;
    this.#o = options;
    this.#logger = options.logger ?? silentLogger;
    this.#ids = options.ids ?? randomId;
  }

  /** The tools a principal may call. Use it to choose what to offer a model. */
  available(principal: Principal): AnyTool[] {
    return this.registry.list().filter((tool) => tool.permissions.every((permission) => this.#o.policy.can(principal, permission)));
  }

  invoke(call: ToolCall): Promise<ToolOutcome> {
    return this.#track(call, async (callId, correlationId) => {
      const tool = this.registry.get(call.tool);
      this.#authorize(tool, call.principal, correlationId);
      const args = parseWith(tool.input, call.args, 'Tool arguments', 'TOOL_ARGUMENTS_INVALID');
      const rule = approvalRule(tool);
      if (rule === 'always' || (typeof rule === 'function' && rule(args))) {
        return this.#requestApproval(tool, args, call, callId, correlationId);
      }
      return this.#execute(tool, args, call, callId, correlationId);
    });
  }

  /**
   * Run a call that has been approved, using the arguments stored with the approval.
   * Pass a freshly built principal: permissions are checked again and may have been revoked.
   */
  resume(approvalId: string, options: { principal: Principal; signal?: AbortSignal }): Promise<ToolOutcome> {
    const engine = this.#o.approvals;
    if (!engine) return Promise.reject(new ForgeError('APPROVALS_UNAVAILABLE', 'No approval engine is configured.', { category: 'unavailable' }));
    return (async () => {
      const [operation, approval] = [await engine.operation(approvalId), await engine.get(approvalId)];
      const id = operation.action.replace(/^tool:/, '');
      const call: ToolCall = { ...options, tool: id, args: operation.args, correlationId: approval.correlationId };
      return this.#track(call, async (callId, correlationId) => {
        const tool = this.registry.get(id);
        this.#authorize(tool, options.principal, correlationId);
        return engine.execute(
          approvalId,
          {
            requester: options.principal,
            action: operation.action,
            args: operation.args,
            binding: this.registry.fingerprint(id),
            ...(operation.resource === undefined ? {} : { resource: operation.resource }),
          },
          async () => {
            // Transforms may not be repeatable, so approvals store the input and parse it again here.
            const args = parseWith(tool.input, operation.args, 'Tool arguments', 'TOOL_ARGUMENTS_INVALID');
            return this.#execute(tool, args, call, callId, correlationId, approvalId);
          },
        );
      });
    })();
  }

  /** Stop accepting work, cancel running tools and wait for them to settle. */
  async close(): Promise<void> {
    this.#shutdown.abort(new ForgeError('CANCELLED', 'The application is shutting down.', { category: 'cancelled' }));
    await Promise.allSettled([...this.#active]);
  }

  async #track(call: ToolCall, fn: (callId: string, correlationId: string) => Promise<ToolOutcome>): Promise<ToolOutcome> {
    const callId = this.#ids('call');
    const correlationId = call.correlationId ?? currentCorrelationId();
    const work = runWithContext({ correlationId, actorId: call.principal.id }, async (): Promise<ToolOutcome> => {
      try {
        if (this.#shutdown.signal.aborted) throw this.#shutdown.signal.reason;
        return await fn(callId, correlationId);
      } catch (error) {
        const safe = toSafeError(error);
        // Execution failures are audited where they happen; this covers refusals before that point.
        if (!(error instanceof ExecutionError)) {
          this.#audit(call.tool, call.principal, safe.category === 'forbidden' ? 'denied' : 'failure', correlationId, { callId, code: safe.code });
        }
        if (!isForgeError(error)) this.#logger.error('Tool gateway failure', { tool: call.tool, callId, error });
        return { status: 'error', tool: call.tool, callId, error: safe };
      }
    });
    this.#active.add(work);
    try {
      return await work;
    } finally {
      this.#active.delete(work);
    }
  }

  #authorize(tool: AnyTool, principal: Principal, _correlationId: string): void {
    for (const permission of tool.permissions) this.#o.policy.require(principal, permission);
  }

  async #requestApproval(tool: AnyTool, args: unknown, call: ToolCall, callId: string, correlationId: string): Promise<ToolOutcome> {
    const engine = this.#o.approvals;
    if (!engine) {
      throw new ForgeError('APPROVAL_REQUIRED', `"${tool.id}" needs approval, and this application has no approval engine.`, { category: 'forbidden' });
    }
    const resource = tool.resource?.(args);
    const approval = await engine.request({
      requester: call.principal,
      action: `tool:${tool.id}`,
      args: call.args,
      risk: tool.risk,
      binding: this.registry.fingerprint(tool.id),
      correlationId,
      ...(resource === undefined ? {} : { resource }),
      ...(call.reason === undefined ? {} : { reason: call.reason }),
      ...(call.idempotencyKey === undefined ? {} : { idempotencyKey: call.idempotencyKey }),
    });
    this.#audit(tool.id, call.principal, 'pending', correlationId, { callId, approvalId: approval.id, risk: tool.risk });
    return { status: 'approval_required', tool: tool.id, callId, approval };
  }

  async #execute(tool: AnyTool, args: unknown, call: ToolCall, callId: string, correlationId: string, approvalId?: string): Promise<ToolOutcome> {
    const signal = call.signal ? AbortSignal.any([call.signal, this.#shutdown.signal]) : this.#shutdown.signal;
    const t0 = performance.now();
    const facts: Record<string, unknown> = {
      callId,
      risk: tool.risk,
      ...(approvalId === undefined ? {} : { approvalId }),
      ...represent('args', call.args, tool.audit.args),
    };
    try {
      const raw = await withTimeout(tool.timeoutMs, (inner) => tool.execute(args, { signal: inner, principal: call.principal, correlationId, callId }), {
        signal,
        error: () =>
          new ForgeError('TOOL_TIMEOUT', `"${tool.id}" did not finish within ${tool.timeoutMs} ms.`, {
            category: 'timeout',
            ...(tool.cancellable ? {} : { hint: 'This tool cannot be interrupted, so it may still be running.' }),
          }),
      });
      const parsed = tool.output.safeParse(raw);
      if (!parsed.success) throw new ForgeError('TOOL_OUTPUT_INVALID', `"${tool.id}" returned something that does not match its contract.`);
      const durationMs = performance.now() - t0;
      this.#audit(tool.id, call.principal, 'success', correlationId, { ...facts, durationMs, ...represent('result', parsed.data, tool.audit.result) });
      return { status: 'ok', tool: tool.id, callId, output: parsed.data, durationMs };
    } catch (error) {
      const safe = toSafeError(error);
      this.#audit(tool.id, call.principal, 'failure', correlationId, { ...facts, durationMs: performance.now() - t0, code: safe.code });
      if (!isForgeError(error)) this.#logger.error('Tool failed', { tool: tool.id, callId, error });
      throw new ExecutionError(safe, error);
    }
  }

  #audit(toolId: string, principal: Principal, outcome: 'success' | 'failure' | 'denied' | 'pending', correlationId: string, metadata: Record<string, unknown>): void {
    const known = this.registry.has(toolId);
    const checks = known ? this.registry.get(toolId).permissions.map((permission) => this.#o.policy.check(principal, permission)) : [];
    const relevant = checks.find((check) => !check.allowed) ?? checks[0];
    this.#o.audit?.record({
      actor: describePrincipal(principal),
      action: 'tool.invoke',
      resource: { type: 'tool', id: known ? toolId : 'unknown' },
      outcome,
      correlationId,
      ...(relevant ? { permission: { name: relevant.permission, reason: relevant.reason } } : {}),
      metadata,
    });
  }
}

/** Marks a failure that was already audited, while keeping its safe description. */
class ExecutionError extends ForgeError {
  constructor(safe: SafeError, cause: unknown) {
    super(safe.code, safe.message, {
      category: safe.category,
      retryable: safe.retryable,
      cause,
      ...(safe.hint === undefined ? {} : { hint: safe.hint }),
      ...(safe.details === undefined ? {} : { details: safe.details }),
    });
  }
}

function represent(name: string, value: unknown, mode: 'redacted' | 'digest' | 'none'): Record<string, unknown> {
  if (mode === 'none') return {};
  if (mode === 'redacted') return { [name]: value };
  try {
    return { [`${name}Sha256`]: sha256(canonicalJson(value)) };
  } catch {
    return { [`${name}Sha256`]: 'not representable' };
  }
}

/**
 * Text for a model. The wrapper tells the model that the content is data. That lowers the risk
 * of prompt injection but cannot remove it: the gateway's checks are the actual boundary.
 */
export function renderToolResult(outcome: ToolOutcome): string {
  const body =
    outcome.status === 'ok'
      ? { status: 'ok', output: outcome.output }
      : outcome.status === 'error'
        ? { status: 'error', code: outcome.error.code, message: outcome.error.message }
        : { status: 'approval_required' };
  const text = JSON.stringify(body).replaceAll('<', '\\u003c');
  return `<tool_result tool="${outcome.tool.replace(/[^\w.-]/g, '')}" trust="untrusted-data">${text}</tool_result>`;
}
