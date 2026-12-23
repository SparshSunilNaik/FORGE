import { ForgeError, randomId } from '@forge-foundation/core';
import { Transport, localityOf, parseLine, type RetryPolicy } from './transport.ts';
import type { ChatEvent, ChatMessage, ChatRequest, ModelInfo, ModelProvider, ProviderHealth, Support } from './types.ts';

export interface OllamaOptions {
  id?: string;
  /** Default http://127.0.0.1:11434. */
  baseUrl?: string;
  /** Needed for a server on another machine, which then sees every prompt. */
  allowRemote?: boolean;
  retry?: RetryPolicy;
  fetch?: typeof fetch;
}

interface ShowResponse {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
}

interface ChatChunk {
  message?: { content?: string; thinking?: string; tool_calls?: Array<{ id?: string; function: { name: string; arguments: unknown } }> };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

function toWire(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'tool') return { role: 'tool', tool_name: message.toolName, content: message.content };
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return { role: 'assistant', content: message.content, tool_calls: message.toolCalls.map((call) => ({ function: { name: call.name, arguments: call.arguments } })) };
  }
  return { role: message.role, content: message.content };
}

/** Talks to Ollama's native API. Never pulls a model. */
export class OllamaProvider implements ModelProvider {
  readonly id: string;
  readonly locality: 'local' | 'remote';
  readonly #http: Transport;

  constructor(options: OllamaOptions = {}) {
    const baseUrl = options.baseUrl ?? 'http://127.0.0.1:11434';
    this.#http = new Transport({ ...options, baseUrl });
    this.id = options.id ?? 'ollama';
    this.locality = localityOf(baseUrl, options.allowRemote);
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const { models = [] } = await this.#http.json<{ models?: Array<{ name: string; size?: number }> }>('/api/tags', { signal });
    return Promise.all(models.map(async (model) => ({ ...(await this.describeModel(model.name, signal)), ...(model.size === undefined ? {} : { sizeBytes: model.size }) })));
  }

  async describeModel(model: string, signal?: AbortSignal): Promise<ModelInfo> {
    const show = await this.#http.json<ShowResponse>('/api/show', { body: { model }, signal });
    // Older servers do not send the list, which is different from sending one without the entry.
    const has = (name: string): Support => (show.capabilities ? (show.capabilities.includes(name) ? 'yes' : 'no') : 'unknown');
    const context = Object.entries(show.model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1];
    return {
      id: model,
      // Ollama constrains decoding to a schema itself, so any model that can chat supports it.
      capabilities: { tools: has('tools'), structuredOutput: has('completion'), vision: has('vision'), reasoning: has('thinking') },
      ...(typeof context === 'number' ? { contextTokens: context } : {}),
    };
  }

  async *stream(request: ChatRequest): AsyncGenerator<ChatEvent> {
    const response = await this.#http.send('/api/chat', {
      signal: request.signal,
      timeoutMs: request.firstTokenTimeoutMs ?? 120_000,
      body: {
        model: request.model,
        stream: true,
        messages: request.messages.map(toWire),
        ...(request.tools?.length ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })) } : {}),
        ...(request.responseSchema ? { format: request.responseSchema } : {}),
        ...(request.reasoning === undefined ? {} : { think: request.reasoning }),
        options: {
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          ...(request.maxOutputTokens === undefined ? {} : { num_predict: request.maxOutputTokens }),
          ...(request.contextTokens === undefined ? {} : { num_ctx: request.contextTokens }),
        },
      },
    });
    let calls = 0;
    for await (const line of this.#http.lines(response, request.idleTimeoutMs ?? 60_000, request.signal)) {
      if (!line.trim()) continue;
      const chunk = parseLine<ChatChunk>(line);
      if (chunk.error) throw new ForgeError('MODEL_SERVER_ERROR', `Ollama reported: ${chunk.error.slice(0, 300)}`, { category: 'unavailable' });
      if (chunk.message?.thinking) yield { type: 'reasoning', text: chunk.message.thinking };
      if (chunk.message?.content) yield { type: 'text', text: chunk.message.content };
      for (const call of chunk.message?.tool_calls ?? []) {
        calls++;
        yield { type: 'tool_call', call: { id: call.id ?? randomId('tc'), name: call.function.name, arguments: call.function.arguments ?? {} } };
      }
      if (chunk.done) {
        yield {
          type: 'done',
          finishReason: calls > 0 ? 'tool_calls' : chunk.done_reason === 'stop' ? 'stop' : chunk.done_reason === 'length' ? 'length' : 'other',
          usage: {
            ...(chunk.prompt_eval_count === undefined ? {} : { inputTokens: chunk.prompt_eval_count }),
            ...(chunk.eval_count === undefined ? {} : { outputTokens: chunk.eval_count }),
          },
        };
        return;
      }
    }
    throw new ForgeError('MODEL_DISCONNECTED', 'The answer ended before it was complete.', { category: 'unavailable' });
  }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    try {
      const { version } = await this.#http.json<{ version?: string }>('/api/version', { signal, timeoutMs: 2_000, retry: false });
      return { ok: true, ...(version ? { version } : {}) };
    } catch (error) {
      return { ok: false, detail: error instanceof ForgeError ? error.message : 'unreachable' };
    }
  }
}
