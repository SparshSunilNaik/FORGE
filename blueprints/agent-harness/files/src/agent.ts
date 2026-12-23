import type { Approval, ApprovalEngine } from '@forge-foundation/approvals';
import type { AuditLog } from '@forge-foundation/audit';
import type { AuthService } from '@forge-foundation/auth';
import { ForgeError, capabilityKey, correlationId, isForgeError, randomId, runWithContext, toSafeError, type Logger, type SafeError } from '@forge-foundation/core';
import type { JobQueue } from '@forge-foundation/jobs';
import { complete, fitToContext, requireCapability, type ChatMessage, type ModelProvider, type ToolCallRequest } from '@forge-foundation/models';
import type { Metrics } from '@forge-foundation/observability';
import { delegate, describePrincipal, type Policy, type Principal } from '@forge-foundation/permissions';
import type { SqliteDatabase } from '@forge-foundation/storage';
import { approvalRule, renderToolResult, type ToolGateway, type ToolOutcome } from '@forge-foundation/tools';

export type RunStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';

export interface Run {
  id: string;
  ownerId: string;
  goal: string;
  model: string;
  status: RunStatus;
  /** Model turns so far. */
  steps: number;
  answer: string | null;
  error: { code: string; message: string } | null;
  correlationId: string;
  createdAt: string;
  finishedAt: string | null;
}

/** What became of one tool call. `unknown` means that a crash hid the result. */
export type CallOutcome =
  | { status: 'ok'; output: unknown }
  | { status: 'error'; error: SafeError }
  | { status: 'refused'; reason: string }
  | { status: 'unknown'; reason: string };

export interface RunCall {
  id: string;
  tool: string;
  args: unknown;
  status: 'new' | 'started' | 'waiting' | 'done';
  approvalId: string | null;
  outcome: CallOutcome | null;
}

export interface AgentOptions {
  db: SqliteDatabase;
  auth: AuthService;
  audit: AuditLog;
  approvals: ApprovalEngine;
  queue: JobQueue;
  tools: ToolGateway;
  provider: ModelProvider;
  metrics: Metrics;
  policy: Policy;
  logger: Logger;
  defaultModel: string;
  systemPrompt: string;
  maxSteps: number;
  contextTokens: number;
  maxOutputTokens: number;
  reasoning?: boolean | undefined;
  scope: string[];
}

interface RunRow {
  id: string; owner_id: string; owner_token: string | null; goal: string; model: string; status: RunStatus; steps: number; answer: string | null; error_code: string | null; error_message: string | null;
  job_id: string | null; correlation_id: string; created_at: number; finished_at: number | null;
}
interface CallRow {
  id: string; run_id: string; model_call_id: string; tool: string; args: string; status: RunCall['status']; approval_id: string | null; outcome: string | null;
}

const ACTIVE = "('queued', 'running', 'waiting')";
const iso = (ms: number) => new Date(ms).toISOString();
const toRun = (row: RunRow): Run => ({
  id: row.id, ownerId: row.owner_id, goal: row.goal, model: row.model, status: row.status, steps: row.steps, answer: row.answer,
  error: row.error_code === null ? null : { code: row.error_code, message: row.error_message ?? '' },
  correlationId: row.correlation_id, createdAt: iso(row.created_at), finishedAt: row.finished_at === null ? null : iso(row.finished_at),
});
const toCall = (row: CallRow): RunCall => ({
  id: row.id, tool: row.tool, args: JSON.parse(row.args), status: row.status, approvalId: row.approval_id, outcome: row.outcome === null ? null : (JSON.parse(row.outcome) as CallOutcome),
});
/** Many model APIs do not accept dots in function names. */
const toModelName = (tool: string) => tool.replaceAll('.', '__');

/**
 * Runs an agent as a series of small saved steps, so that a run survives restarts and can wait
 * for a person for as long as it takes.
 *
 * Every tool call starts at most once. If the application dies while a tool runs, the outcome is
 * recorded as unknown and the model is told so, because repeating the call could repeat its effect.
 */
export class AgentService {
  readonly #o: AgentOptions;
  readonly #db: SqliteDatabase;
  /** One advance at a time per run. The instance lock makes this process the only one. */
  readonly #busy = new Map<string, Promise<unknown>>();
  /** Stops the work on a run at once, whichever job is doing it. */
  readonly #stops = new Map<string, AbortController>();
  #offApprovals: (() => void) | undefined;

  constructor(options: AgentOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  async start(): Promise<void> {
    this.#offApprovals = this.#o.approvals.events.on('changed', async ({ payload }) => {
      if (['executing', 'pending', 'executed', 'failed'].includes(payload.status)) return;
      const call = this.#db.get<{ run_id: string }>("SELECT run_id FROM run_calls WHERE approval_id = ? AND status = 'waiting'", [payload.id]);
      if (call) await this.#wake(call.run_id);
    });
    await this.#o.queue.schedule('agent.reconcile', { type: 'agent.reconcile', payload: {}, everyMs: 15_000 });
    await this.#o.queue.schedule('maintenance.backup', { type: 'maintenance.backup', payload: {}, everyMs: 24 * 3_600_000 });
    await this.reconcile();
  }

  stop(): void {
    this.#offApprovals?.();
  }

  #row(id: string): RunRow {
    const row = this.#db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [id]);
    if (!row) throw new ForgeError('RUN_NOT_FOUND', 'There is no such run.', { category: 'not_found' });
    return row;
  }

  async create(principal: Principal, input: { goal: string; model?: string | undefined; idempotencyKey?: string | undefined }): Promise<Run> {
    this.#o.policy.require(principal, 'runs:create');
    const model = input.model || this.#o.defaultModel;
    if (!model) throw new ForgeError('MODEL_NOT_CHOSEN', 'Name a model, or set models.model in the configuration.', { category: 'validation' });
    const id = randomId('run');
    const key = input.idempotencyKey ?? null;
    const created = this.#db.transaction(() => {
      const existing = key === null ? undefined : this.#db.get<RunRow>('SELECT * FROM runs WHERE owner_id = ? AND idempotency_key = ?', [principal.id, key]);
      if (existing) {
        if (existing.goal !== input.goal) throw new ForgeError('IDEMPOTENCY_CONFLICT', 'This idempotency key was used for a different goal.', { category: 'conflict' });
        return existing;
      }
      const now = Date.now();
      this.#db.run("INSERT INTO runs (id, owner_id, owner_token, goal, model, status, correlation_id, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?)", [
        id, principal.id, principal.token ?? null, input.goal, model, correlationId(), key, now,
      ]);
      this.#addMessage(id, { role: 'user', content: input.goal });
      this.#o.audit.record({ actor: describePrincipal(principal), action: 'run.created', resource: { type: 'run', id }, outcome: 'success', metadata: { model } });
      return undefined;
    });
    if (created) return toRun(created);
    await this.#wake(id);
    return this.get(id);
  }

  get(id: string): Run {
    return toRun(this.#row(id));
  }

  list(filter: { ownerId?: string; limit?: number } = {}): Run[] {
    return this.#db
      .all<RunRow>(`SELECT * FROM runs ${filter.ownerId === undefined ? '' : 'WHERE owner_id = ?'} ORDER BY seq DESC LIMIT ?`, [...(filter.ownerId === undefined ? [] : [filter.ownerId]), Math.min(filter.limit ?? 50, 200)])
      .map(toRun);
  }

  /** Everything the model said and every tool call, oldest first. */
  transcript(id: string): { messages: ChatMessage[]; calls: RunCall[] } {
    this.#row(id);
    return {
      messages: this.#messages(id),
      calls: this.#db.all<CallRow>('SELECT * FROM run_calls WHERE run_id = ? ORDER BY seq', [id]).map(toCall),
    };
  }

  /** Stop a run and withdraw what it was waiting for. A tool that is already running is asked to stop. */
  async cancel(id: string, by: Principal): Promise<Run> {
    const row = this.#row(id);
    this.#o.policy.require(by, 'runs:cancel', { ownerId: row.owner_id });
    const { changes } = this.#db.run(`UPDATE runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ${ACTIVE}`, [Date.now(), id]);
    if (changes === 0) throw new ForgeError('RUN_STATE', `This run is already ${row.status}.`, { category: 'conflict' });
    this.#o.audit.record({ actor: describePrincipal(by), action: 'run.cancelled', resource: { type: 'run', id }, outcome: 'success', correlationId: row.correlation_id });
    this.#o.metrics.increment('agent_runs_total', { status: 'cancelled' });
    this.#stops.get(id)?.abort(new ForgeError('CANCELLED', 'The run was cancelled.', { category: 'cancelled' }));
    if (row.job_id) await this.#o.queue.cancel(row.job_id).catch(() => {});
    await this.#withdraw(id, by);
    return this.get(id);
  }

  /** Requests of a run that has ended must not stay open for approval. */
  async #withdraw(id: string, by: Principal): Promise<void> {
    for (const { approval_id } of this.#db.all<{ approval_id: string }>("SELECT approval_id FROM run_calls WHERE run_id = ? AND status = 'waiting'", [id])) {
      await this.#o.approvals.cancel(approval_id, { by, note: 'The run ended.' }).catch(() => {});
    }
  }

  async #wake(id: string): Promise<void> {
    const row = this.#row(id);
    if (!['queued', 'running', 'waiting'].includes(row.status)) return;
    const { job } = await this.#o.queue.enqueue('agent.run', { runId: id }, { correlationId: row.correlation_id });
    this.#db.run('UPDATE runs SET job_id = ? WHERE id = ?', [job.id, id]);
  }

  /**
   * Compare runs with their jobs and approvals and restart what got stuck: after a crash between
   * two writes, a decision made by another process, or an approval that ran out of time.
   */
  async reconcile(): Promise<{ woken: number }> {
    await this.#o.approvals.expireDue();
    let woken = 0;
    for (const row of this.#db.all<RunRow>(`SELECT * FROM runs WHERE status IN ${ACTIVE} ORDER BY seq LIMIT 1000`)) {
      const job = row.job_id === null ? undefined : await this.#o.queue.get(row.job_id).catch(() => undefined);
      if (job?.status === 'queued' || job?.status === 'running') continue;
      if (job?.status === 'dead') {
        this.#finish(row.id, 'failed', { error: job.lastError ?? { code: 'JOB_FAILED', message: 'The run could not continue.' } });
        continue;
      }
      if (row.status === 'waiting' && !(await this.#hasDecision(row.id))) continue;
      await this.#wake(row.id);
      woken++;
    }
    return { woken };
  }

  async #hasDecision(id: string): Promise<boolean> {
    const waiting = this.#db.all<{ approval_id: string }>("SELECT approval_id FROM run_calls WHERE run_id = ? AND status = 'waiting'", [id]);
    for (const { approval_id } of waiting) if ((await this.#o.approvals.get(approval_id)).status !== 'pending') return true;
    return waiting.length === 0;
  }

  /** Continue a run until it ends or has to wait. Called by the `agent.run` job. */
  async advance(id: string, context: { signal: AbortSignal; attempt: number; log(message: string): void }): Promise<{ status: RunStatus }> {
    const previous = this.#busy.get(id);
    const work = (async () => {
      await previous?.catch(() => {});
      return this.#advance(id, context);
    })();
    this.#busy.set(id, work);
    try {
      return await work;
    } finally {
      if (this.#busy.get(id) === work) this.#busy.delete(id);
    }
  }

  async #advance(id: string, { signal: jobSignal, attempt, log }: { signal: AbortSignal; attempt: number; log(message: string): void }): Promise<{ status: RunStatus }> {
    const row = this.#row(id);
    if (!['queued', 'running', 'waiting'].includes(row.status)) return { status: row.status };
    const stop = new AbortController();
    const signal = AbortSignal.any([jobSignal, stop.signal]);
    this.#stops.set(id, stop);
    try {
      this.#db.run(`UPDATE runs SET status = 'running' WHERE id = ? AND status IN ${ACTIVE}`, [id]);
      const { provider } = this.#o;
      const info = await provider.describeModel(row.model, signal);
      requireCapability(info, 'tools', { allowUnknown: true });
      while (true) {
        signal.throwIfAborted();
        const waiting = await this.#settleCalls(row, signal, log);
        if (waiting) {
          this.#db.run("UPDATE runs SET status = 'waiting' WHERE id = ? AND status = 'running'", [id]);
          return { status: this.#row(id).status };
        }
        const { steps } = this.#row(id);
        if (steps >= this.#o.maxSteps) throw new ForgeError('STEP_LIMIT', `The run used all of its ${this.#o.maxSteps} steps without finishing.`, { category: 'limit' });

        const contextTokens = Math.min(this.#o.contextTokens, info.contextTokens ?? this.#o.contextTokens);
        const { messages } = fitToContext([{ role: 'system', content: this.#o.systemPrompt }, ...this.#messages(id)], Math.max(512, contextTokens - this.#o.maxOutputTokens));
        const reply = await complete(provider, {
          model: row.model, messages, signal, contextTokens, maxOutputTokens: this.#o.maxOutputTokens,
          tools: this.#o.tools.available(await this.#agentOf(row)).map((tool) => {
            const { description, inputSchema } = this.#o.tools.registry.describe(tool.id);
            return { name: toModelName(tool.id), description, parameters: inputSchema };
          }),
          ...(info.capabilities.reasoning === 'yes' && this.#o.reasoning !== undefined ? { reasoning: this.#o.reasoning } : {}),
        });
        signal.throwIfAborted();
        // Half an answer is not an answer, and half a tool call must not run.
        if (reply.finishReason === 'length') {
          throw new ForgeError('OUTPUT_LIMIT', `The model was cut off after ${this.#o.maxOutputTokens} tokens. Raise "agent.maxOutputTokens", or give it a smaller task.`, { category: 'limit' });
        }
        if (reply.toolCalls.length === 0 && !reply.text.trim()) {
          throw new ForgeError('EMPTY_ANSWER', 'The model returned neither an answer nor a tool call.', { category: 'unavailable', retryable: true });
        }
        this.#saveTurn(id, reply.text, reply.toolCalls);
        log(`Step ${steps + 1}: ${reply.toolCalls.length ? `asked for ${reply.toolCalls.map((call) => this.#toolId(call.name)).join(', ')}` : 'answered'}`);
        if (reply.toolCalls.length === 0) return { status: this.#finish(id, 'succeeded', { answer: reply.text }) };
      }
    } catch (error) {
      if (stop.signal.aborted) return { status: this.#row(id).status };
      // Stopped by a shutdown: progress is saved, and the run's status is already right.
      if (signal.aborted) throw error;
      const safe = toSafeError(error);
      if (safe.retryable && attempt < 4) throw error;
      if (!isForgeError(error)) this.#o.logger.error('A run failed unexpectedly', { run: id, error });
      const status = this.#finish(id, 'failed', { error: safe });
      await this.#withdraw(id, { id: row.owner_id, kind: 'system', roles: [] });
      return { status };
    } finally {
      this.#stops.delete(id);
    }
  }

  /** The agent with the authority its owner has right now, which may have been reduced since the run began. */
  async #agentOf(run: RunRow): Promise<Principal> {
    const owner = await this.#o.auth.currentPrincipal({ id: run.owner_id, token: run.owner_token });
    if (!owner) throw new ForgeError('OWNER_INACTIVE', 'The person or token that started this run is no longer active.', { category: 'forbidden' });
    return delegate(owner, { id: `agent:${run.id}`, scope: this.#o.scope });
  }

  /** The model can ask for a tool that does not exist. The gateway refuses it, and the model is told. */
  #toolId(modelName: string): string {
    return this.#o.tools.registry.list().find((tool) => toModelName(tool.id) === modelName)?.id ?? modelName.slice(0, 200);
  }

  #messages(id: string): ChatMessage[] {
    return this.#db.all<{ message: string }>('SELECT message FROM run_messages WHERE run_id = ? ORDER BY seq', [id]).map((row) => JSON.parse(row.message) as ChatMessage);
  }

  #addMessage(id: string, message: ChatMessage): void {
    this.#db.run('INSERT INTO run_messages (run_id, message, created_at) VALUES (?, ?, ?)', [id, JSON.stringify(message), Date.now()]);
  }

  /** The answer, its tool calls and the step count are saved together or not at all. */
  #saveTurn(id: string, text: string, toolCalls: ToolCallRequest[]): void {
    this.#db.transaction(() => {
      // Models may repeat call ids, or leave them out, so each call gets one of ours.
      const calls = toolCalls.map((call) => ({ ...call, id: randomId('tc') }));
      this.#addMessage(id, { role: 'assistant', content: text, ...(calls.length ? { toolCalls: calls } : {}) });
      for (const call of calls) {
        this.#db.run("INSERT INTO run_calls (id, run_id, model_call_id, tool, args, status, created_at) VALUES (?, ?, ?, ?, ?, 'new', ?)", [
          randomId('rc'), id, call.id, this.#toolId(call.name), JSON.stringify(call.arguments ?? null), Date.now(),
        ]);
      }
      this.#db.run('UPDATE runs SET steps = steps + 1 WHERE id = ?', [id]);
    });
  }

  /** Bring every open tool call as far as it can go. Returns whether any still waits for a person. */
  async #settleCalls(run: RunRow, signal: AbortSignal, log: (message: string) => void): Promise<boolean> {
    let waiting = false;
    const open = this.#db.all<CallRow>("SELECT * FROM run_calls WHERE run_id = ? AND status <> 'done' ORDER BY seq", [run.id]);
    for (const call of open) {
      const agent = await this.#agentOf(run);
      signal.throwIfAborted();
      const outcome = call.status === 'waiting' ? await this.#afterApproval(call, agent, signal) : await this.#invoke(call, agent, signal);
      if (outcome === 'waiting') waiting = true;
      else {
        this.#complete(call, outcome);
        log(`${call.tool}: ${outcome.status}`);
      }
    }
    return waiting;
  }

  async #invoke(call: CallRow, agent: Principal, signal: AbortSignal): Promise<CallOutcome | 'waiting'> {
    const { tools } = this.#o;
    // Asking for approval again is safe, since the key finds the first request. Running a tool again is not.
    const asksFirst = tools.registry.has(call.tool) && approvalRule(tools.registry.get(call.tool)) === 'always';
    if (call.status === 'started' && !asksFirst) {
      return { status: 'unknown', reason: 'The application stopped while this tool was running. It may or may not have taken effect. Check before you repeat it.' };
    }
    this.#db.run("UPDATE run_calls SET status = 'started' WHERE id = ?", [call.id]);
    const run = this.#row(call.run_id);
    const outcome = await tools.invoke({
      principal: agent, tool: call.tool, args: JSON.parse(call.args), signal, correlationId: run.correlation_id, idempotencyKey: call.id, reason: `For the run “${run.goal.slice(0, 200)}”`,
    });
    if (outcome.status !== 'approval_required') return this.#outcome(outcome);
    this.#db.run("UPDATE run_calls SET status = 'waiting', approval_id = ? WHERE id = ?", [outcome.approval.id, call.id]);
    // The decision may have been made before this call was linked to its request.
    return outcome.approval.status === 'pending' ? 'waiting' : this.#afterApproval({ ...call, approval_id: outcome.approval.id }, agent, signal);
  }

  async #afterApproval(call: CallRow, agent: Principal, signal: AbortSignal): Promise<CallOutcome | 'waiting'> {
    const approval: Approval = await this.#o.approvals.get(call.approval_id!);
    switch (approval.status) {
      case 'pending':
        return 'waiting';
      case 'approved':
        return this.#outcome(await this.#o.tools.resume(approval.id, { principal: agent, signal }));
      case 'denied':
        return { status: 'refused', reason: `A person refused this call.${approval.decision?.note ? ` They said: ${approval.decision.note}` : ''} Do not try it again.` };
      case 'expired':
        return { status: 'refused', reason: 'Nobody approved this call in time.' };
      case 'cancelled':
        return { status: 'refused', reason: 'The request was withdrawn.' };
      case 'executed':
        return { status: 'unknown', reason: 'The tool finished, but the application stopped before its result was saved.' };
      default:
        return { status: 'unknown', reason: 'The application stopped while this tool was running. It may or may not have taken effect.' };
    }
  }

  #outcome(outcome: ToolOutcome): CallOutcome {
    if (outcome.status === 'ok') return { status: 'ok', output: outcome.output };
    if (outcome.status === 'error') return { status: 'error', error: outcome.error };
    return { status: 'unknown', reason: 'The call asked for approval again.' };
  }

  /** Save a result and tell the model, together. */
  #complete(call: CallRow, outcome: CallOutcome): void {
    const about = { tool: call.tool, callId: call.id };
    const content =
      outcome.status === 'ok'
        ? renderToolResult({ ...about, status: 'ok', output: outcome.output, durationMs: 0 })
        : outcome.status === 'error'
          ? renderToolResult({ ...about, status: 'error', error: outcome.error })
          : renderToolResult({ ...about, status: 'error', error: { code: outcome.status === 'refused' ? 'REFUSED' : 'OUTCOME_UNKNOWN', message: outcome.reason, category: 'forbidden', retryable: false } });
    this.#db.transaction(() => {
      this.#db.run("UPDATE run_calls SET status = 'done', outcome = ?, finished_at = ? WHERE id = ?", [JSON.stringify(outcome), Date.now(), call.id]);
      this.#addMessage(call.run_id, { role: 'tool', toolCallId: call.model_call_id, toolName: toModelName(call.tool), content });
    });
    this.#o.metrics.increment('agent_tool_calls_total', { tool: this.#o.tools.registry.has(call.tool) ? call.tool : 'unknown', status: outcome.status });
  }

  #finish(id: string, status: 'succeeded' | 'failed', result: { answer?: string; error?: { code: string; message: string } }): RunStatus {
    const row = this.#row(id);
    return this.#db.transaction(() => {
      const { changes } = this.#db.run(`UPDATE runs SET status = ?, answer = ?, error_code = ?, error_message = ?, finished_at = ? WHERE id = ? AND status IN ${ACTIVE}`, [
        status, result.answer ?? null, result.error?.code ?? null, result.error?.message ?? null, Date.now(), id,
      ]);
      // It was cancelled in the meantime, and stays cancelled.
      if (changes === 0) return this.#row(id).status;
      runWithContext({ correlationId: row.correlation_id }, () =>
        this.#o.audit.record({
          actor: { id: `agent:${id}`, kind: 'agent', onBehalfOf: row.owner_id }, action: 'run.finished', resource: { type: 'run', id },
          outcome: status === 'succeeded' ? 'success' : 'failure', metadata: { steps: row.steps, ...(result.error ? { code: result.error.code } : {}) },
        }),
      );
      this.#o.metrics.increment('agent_runs_total', { status });
      return status;
    });
  }
}

export const Agent = capabilityKey<AgentService>('agent');
