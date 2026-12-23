import { ForgeError, randomId, type Secret } from '@forge-foundation/core';
import { Transport, isLoopbackUrl, parseLine, type RetryPolicy } from './transport.ts';
import type { ChatEvent, ChatMessage, ChatRequest, FinishReason, ModelInfo, ModelProvider, ProviderHealth, Support, Usage } from './types.ts';

export interface OpenAICompatibleOptions {
  id?: string;
  /** Including the version path, for example `http://127.0.0.1:1234/v1`. */
  baseUrl: string;
  apiKey?: Secret;
  /**
   * Must be true for an endpoint that is not on this machine: prompts leave the machine, and the
   * service may charge for them.
   */
  allowRemote?: boolean;
  /** The protocol does not report capabilities, so state what you have checked, per model. */
  models?: Record<string, Partial<ModelInfo['capabilities']> & { contextTokens?: number }>;
  retry?: RetryPolicy;
  fetch?: typeof fetch;
}

interface Chunk {
  choices?: Array<{
    delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }> };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string } | string;
}

function toWire(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })),
    };
  }
  return { role: message.role, content: message.content };
}

const REASONS: Record<string, FinishReason> = { stop: 'stop', length: 'length', tool_calls: 'tool_calls', function_call: 'tool_calls' };

/** Any server that implements `/models` and streaming `/chat/completions`. */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly id: string;
  readonly locality: 'local' | 'remote';
  readonly #http: Transport;
  readonly #declared: NonNullable<OpenAICompatibleOptions['models']>;

  constructor(options: OpenAICompatibleOptions) {
    this.#http = new Transport(options);
    this.locality = isLoopbackUrl(options.baseUrl) ? 'local' : 'remote';
    if (this.locality === 'remote' && !options.allowRemote) {
      throw new ForgeError('MODEL_REMOTE_NOT_ALLOWED', `${new URL(options.baseUrl).host} is not on this machine.`, {
        category: 'validation',
        hint: 'Set allowRemote to true if prompts may be sent there. The service may charge for use.',
      });
    }
    this.id = options.id ?? 'openai-compatible';
    this.#declared = options.models ?? {};
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const { data = [] } = await this.#http.json<{ data?: Array<{ id: string }> }>('/models', { signal });
    return data.map(({ id }) => this.#info(id));
  }

  async describeModel(model: string, signal?: AbortSignal): Promise<ModelInfo> {
    const found = (await this.listModels(signal)).find((item) => item.id === model);
    if (!found) throw new ForgeError('MODEL_NOT_FOUND', `The endpoint does not list "${model}".`, { category: 'not_found' });
    return found;
  }

  #info(id: string): ModelInfo {
    const known = Object.hasOwn(this.#declared, id) ? this.#declared[id]! : {};
    const say = (value: Support | undefined): Support => value ?? 'unknown';
    return {
      id,
      capabilities: { tools: say(known.tools), structuredOutput: say(known.structuredOutput), vision: say(known.vision), reasoning: say(known.reasoning) },
      ...(known.contextTokens === undefined ? {} : { contextTokens: known.contextTokens }),
    };
  }

  async *stream(request: ChatRequest): AsyncGenerator<ChatEvent> {
    const response = await this.#http.send('/chat/completions', {
      signal: request.signal,
      timeoutMs: request.firstTokenTimeoutMs ?? 120_000,
      body: {
        model: request.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: request.messages.map(toWire),
        ...(request.tools?.length ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })) } : {}),
        ...(request.responseSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'response', strict: true, schema: request.responseSchema } } } : {}),
        ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
        ...(request.maxOutputTokens === undefined ? {} : { max_tokens: request.maxOutputTokens }),
        // Many servers refuse parameters they do not know, so this goes only to models declared to reason.
        ...(request.reasoning === undefined || this.#declared[request.model]?.reasoning !== 'yes' ? {} : { reasoning_effort: request.reasoning ? 'medium' : 'none' }),
      },
    });
    const calls = new Map<number, { id: string; name: string; args: string }>();
    let finish: FinishReason | undefined;
    let usage: Usage = {};
    let ended = false;
    for await (const line of this.#http.lines(response, request.idleTimeoutMs ?? 60_000, request.signal)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        ended = true;
        break;
      }
      const chunk = parseLine<Chunk>(data);
      if (chunk.error) {
        const message = typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? 'unknown');
        throw new ForgeError('MODEL_SERVER_ERROR', `The endpoint reported: ${message.slice(0, 300)}`, { category: 'unavailable' });
      }
      if (chunk.usage) {
        usage = {
          ...(chunk.usage.prompt_tokens === undefined ? {} : { inputTokens: chunk.usage.prompt_tokens }),
          ...(chunk.usage.completion_tokens === undefined ? {} : { outputTokens: chunk.usage.completion_tokens }),
        };
      }
      const choice = chunk.choices?.[0];
      // There is no standard name: DeepSeek and vLLM use the first, Ollama and OpenRouter the second.
      const reasoning = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
      if (reasoning) yield { type: 'reasoning', text: reasoning };
      if (choice?.delta?.content) yield { type: 'text', text: choice.delta.content };
      for (const part of choice?.delta?.tool_calls ?? []) {
        const call = calls.get(part.index) ?? { id: part.id ?? randomId('tc'), name: '', args: '' };
        call.name += part.function?.name ?? '';
        call.args += part.function?.arguments ?? '';
        calls.set(part.index, call);
      }
      if (choice?.finish_reason) finish = REASONS[choice.finish_reason] ?? 'other';
    }
    // Some servers close the stream after the finish reason without sending [DONE].
    if (!ended && finish === undefined) throw new ForgeError('MODEL_DISCONNECTED', 'The answer ended before it was complete.', { category: 'unavailable' });
    for (const [, call] of [...calls].sort(([a], [b]) => a - b)) {
      let args: unknown;
      try {
        args = call.args ? JSON.parse(call.args) : {};
      } catch (error) {
        throw new ForgeError('MODEL_BAD_TOOL_CALL', `The model wrote invalid arguments for "${call.name}".`, { category: 'unavailable', cause: error });
      }
      yield { type: 'tool_call', call: { id: call.id, name: call.name, arguments: args } };
    }
    yield { type: 'done', finishReason: calls.size > 0 ? 'tool_calls' : (finish ?? 'other'), usage };
  }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    try {
      await this.#http.json('/models', { signal, timeoutMs: 2_000, retry: false });
      return { ok: true };
    } catch (error) {
      return { ok: false, detail: error instanceof ForgeError ? error.message : 'unreachable' };
    }
  }
}
