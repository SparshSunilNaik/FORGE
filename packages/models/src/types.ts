import { ForgeError } from '@forge-foundation/core';

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: unknown;
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCallRequest[] }
  | { role: 'tool'; toolCallId: string; toolName: string; content: string };

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  /** Ask for JSON that matches this JSON Schema. Validate the result yourself: models can ignore it. */
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
  /** Context window to use. Ollama loads the model with this size. */
  contextTokens?: number;
  /** Ask a reasoning model to think, or not to. Ignored when unset. */
  reasoning?: boolean;
  signal?: AbortSignal;
  /** Longest wait for the first token, which includes loading the model. Default 2 minutes. */
  firstTokenTimeoutMs?: number;
  /** Longest pause between tokens. Default 60 s. */
  idleTimeoutMs?: number;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
}

export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'other';

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_call'; call: ToolCallRequest }
  | { type: 'done'; finishReason: FinishReason; usage: Usage };

export interface ChatResult {
  text: string;
  reasoning: string;
  toolCalls: ToolCallRequest[];
  finishReason: FinishReason;
  usage: Usage;
}

/** `unknown` means that nobody has said. Treat it as "do not rely on this". */
export type Support = 'yes' | 'no' | 'unknown';

export interface ModelInfo {
  id: string;
  capabilities: { tools: Support; structuredOutput: Support; vision: Support; reasoning: Support };
  contextTokens?: number;
  sizeBytes?: number;
}

export interface ProviderHealth {
  ok: boolean;
  detail?: string;
  version?: string;
}

/**
 * One inference endpoint. There is no router and no fallback: a request goes to the provider it
 * was given, or fails. FORGE never moves work from a local model to a remote one.
 */
export interface ModelProvider {
  readonly id: string;
  /** Whether prompts stay on this machine. */
  readonly locality: 'local' | 'remote';
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  describeModel(model: string, signal?: AbortSignal): Promise<ModelInfo>;
  stream(request: ChatRequest): AsyncIterable<ChatEvent>;
  health(signal?: AbortSignal): Promise<ProviderHealth>;
}

/** Collect a stream into one result. */
export async function complete(provider: ModelProvider, request: ChatRequest): Promise<ChatResult> {
  const result: ChatResult = { text: '', reasoning: '', toolCalls: [], finishReason: 'other', usage: {} };
  for await (const event of provider.stream(request)) {
    if (event.type === 'text') result.text += event.text;
    else if (event.type === 'reasoning') result.reasoning += event.text;
    else if (event.type === 'tool_call') result.toolCalls.push(event.call);
    else Object.assign(result, { finishReason: event.finishReason, usage: event.usage });
  }
  return result;
}

/** Refuse early when a request needs something the model is known to lack, or has never claimed. */
export function requireCapability(model: ModelInfo, capability: keyof ModelInfo['capabilities'], options: { allowUnknown?: boolean } = {}): void {
  const support = model.capabilities[capability];
  if (support === 'yes' || (support === 'unknown' && options.allowUnknown)) return;
  throw new ForgeError(
    'MODEL_CAPABILITY',
    support === 'no' ? `Model "${model.id}" does not support ${capability}.` : `Nothing says whether model "${model.id}" supports ${capability}.`,
    { category: 'validation', ...(support === 'unknown' ? { hint: 'Declare it in the provider configuration once you have checked.' } : {}) },
  );
}

/**
 * A rough size for budgeting, at about four characters per token. Real counts vary by model and
 * language, so leave a margin and trust the provider's usage numbers over this.
 */
export function estimateTokens(messages: readonly ChatMessage[]): number {
  return messages.reduce((sum, message) => {
    const calls = message.role === 'assistant' && message.toolCalls ? JSON.stringify(message.toolCalls).length : 0;
    return sum + Math.ceil((message.content.length + calls) / 4) + 4;
  }, 0);
}

/**
 * Drop the oldest turns until the estimate fits. System messages and the latest user turn stay.
 * Cuts only before user messages, so tool results are never separated from their calls.
 */
export function fitToContext(messages: readonly ChatMessage[], maxTokens: number): { messages: ChatMessage[]; dropped: number } {
  const system = messages.filter((message) => message.role === 'system');
  const rest = messages.filter((message) => message.role !== 'system');
  const starts = rest.flatMap((message, i) => (message.role === 'user' ? [i] : []));
  let from = 0;
  for (const start of [0, ...starts]) {
    from = start;
    if (estimateTokens([...system, ...rest.slice(start)]) <= maxTokens) break;
  }
  return { messages: [...system, ...rest.slice(from)], dropped: from };
}
