import { ForgeError, abortError, sleep } from '@forge-foundation/core';
import type { ChatEvent, ChatRequest, FinishReason, ModelInfo, ModelProvider, ProviderHealth, ToolCallRequest } from './types.ts';

export type FixtureReply =
  | { text: string; toolCalls?: Array<Omit<ToolCallRequest, 'id'>>; finishReason?: FinishReason }
  | { toolCalls: Array<Omit<ToolCallRequest, 'id'>>; finishReason?: FinishReason }
  | { error: ForgeError };

export type FixtureScript = FixtureReply[] | ((request: ChatRequest, turn: number) => FixtureReply);

/**
 * Scripted answers for tests. It performs no inference, and says so in its id and its models,
 * so that its output cannot be mistaken for a model's.
 */
export class FixtureProvider implements ModelProvider {
  readonly id = 'fixture';
  readonly locality = 'local' as const;
  /** Every request received, for assertions. */
  readonly requests: ChatRequest[] = [];
  readonly #script: FixtureScript;
  readonly #delayMs: number;

  constructor(script: FixtureScript, options: { delayMs?: number } = {}) {
    this.#script = script;
    this.#delayMs = options.delayMs ?? 0;
  }

  async listModels(): Promise<ModelInfo[]> {
    return [await this.describeModel('fixture')];
  }

  async describeModel(model: string): Promise<ModelInfo> {
    return { id: model, capabilities: { tools: 'yes', structuredOutput: 'yes', vision: 'no', reasoning: 'no' }, contextTokens: 8192 };
  }

  async *stream(request: ChatRequest): AsyncGenerator<ChatEvent> {
    const turn = this.requests.length;
    this.requests.push(structuredClone({ ...request, signal: undefined }) as ChatRequest);
    const reply = typeof this.#script === 'function' ? this.#script(request, turn) : this.#script[turn];
    if (!reply) throw new ForgeError('FIXTURE_EXHAUSTED', `The fixture has no answer for turn ${turn + 1}.`);
    if ('error' in reply) throw reply.error;
    const words = 'text' in reply ? reply.text.split(/(?<=\s)/) : [];
    for (const text of words) {
      if (this.#delayMs) await sleep(this.#delayMs, request.signal).catch(() => {});
      if (request.signal?.aborted) throw abortError(request.signal);
      yield { type: 'text', text };
    }
    const calls = reply.toolCalls ?? [];
    for (const [i, call] of calls.entries()) yield { type: 'tool_call', call: { ...call, id: `fixture_${turn}_${i}` } };
    yield { type: 'done', finishReason: reply.finishReason ?? (calls.length ? 'tool_calls' : 'stop'), usage: {} };
  }

  async health(): Promise<ProviderHealth> {
    return { ok: true, detail: 'Scripted answers, no inference' };
  }
}
