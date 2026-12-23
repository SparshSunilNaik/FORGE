import { ForgeError, capabilityKey, randomId, toSafeError, type Logger } from '@forge-foundation/core';
import { fitToContext, type ChatMessage, type ModelProvider } from '@forge-foundation/models';
import type { Metrics } from '@forge-foundation/observability';
import type { SqliteDatabase } from '@forge-foundation/storage';

export interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string;
  /** `stopped` by the user, `failed` with an error, or `interrupted` by the application ending. */
  status: 'complete' | 'streaming' | 'stopped' | 'failed' | 'interrupted';
  error: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number | null;
}

export type ChatUpdate =
  | { type: 'start'; user: Message; answer: Message; dropped: number }
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'end'; answer: Message };

export interface ChatOptions {
  db: SqliteDatabase;
  provider: ModelProvider;
  metrics: Metrics;
  logger: Logger;
  defaultModel: string;
  systemPrompt: string;
  contextTokens: number;
  maxOutputTokens: number;
  reasoning?: boolean | undefined;
}

const MESSAGE = `id, role, content, reasoning, status, error, model, input_tokens AS inputTokens, output_tokens AS outputTokens, duration_ms AS durationMs`;

export class ChatService {
  readonly #o: ChatOptions;
  readonly #db: SqliteDatabase;
  readonly #busy = new Set<string>();

  constructor(options: ChatOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  /** The model from the settings. Empty when there is none. */
  get defaultModel(): string {
    return this.#o.defaultModel;
  }

  /** Answers that were being written when the application last ended will never finish. */
  recover(): void {
    const { changes } = this.#db.run("UPDATE messages SET status = 'interrupted' WHERE status = 'streaming'");
    if (changes > 0) this.#o.logger.warn('Marked unfinished answers as interrupted', { count: changes });
  }

  list(): Conversation[] {
    return this.#db
      .all<{ id: string; title: string; at: number }>('SELECT id, title, updated_at AS at FROM conversations ORDER BY updated_at DESC, rowid DESC LIMIT 500')
      .map(({ id, title, at }) => ({ id, title, updatedAt: new Date(at).toISOString() }));
  }

  create(): Conversation {
    const id = randomId('con');
    const now = Date.now();
    this.#db.run('INSERT INTO conversations VALUES (?, ?, ?, ?)', [id, 'New conversation', now, now]);
    return { id, title: 'New conversation', updatedAt: new Date(now).toISOString() };
  }

  #title(id: string): string {
    const row = this.#db.get<{ title: string }>('SELECT title FROM conversations WHERE id = ?', [id]);
    if (!row) throw new ForgeError('CONVERSATION_NOT_FOUND', 'This conversation no longer exists.', { category: 'not_found' });
    return row.title;
  }

  read(id: string): { id: string; title: string; messages: Message[] } {
    return { id, title: this.#title(id), messages: this.#db.all<Message>(`SELECT ${MESSAGE} FROM messages WHERE conversation_id = ? ORDER BY seq`, [id]) };
  }

  rename(id: string, title: string): void {
    this.#title(id);
    this.#db.run('UPDATE conversations SET title = ? WHERE id = ?', [title, id]);
  }

  delete(id: string): void {
    this.#title(id);
    if (this.#busy.has(id)) throw new ForgeError('CONVERSATION_BUSY', 'Stop the answer before deleting the conversation.', { category: 'conflict' });
    this.#db.run('DELETE FROM conversations WHERE id = ?', [id]);
  }

  #message(id: string): Message {
    return this.#db.get<Message>(`SELECT ${MESSAGE} FROM messages WHERE id = ?`, [id])!;
  }

  /**
   * Save the question, stream the answer, and save however much of it arrived. Stopping early
   * keeps the partial answer.
   */
  async *send(id: string, input: { content: string; model?: string | undefined; signal: AbortSignal }): AsyncGenerator<ChatUpdate> {
    const { provider, metrics, logger } = this.#o;
    const model = input.model || this.#o.defaultModel;
    if (!model) throw new ForgeError('MODEL_NOT_CHOSEN', 'Choose a model first.', { category: 'validation' });
    const title = this.#title(id);
    if (this.#busy.has(id)) throw new ForgeError('CONVERSATION_BUSY', 'An answer is still being written.', { category: 'conflict' });
    this.#busy.add(id);
    const began = performance.now();
    let answerId: string | undefined;
    let [text, reasoning] = ['', ''];
    const finish = (status: Message['status'], extra: { error?: string; inputTokens?: number | undefined; outputTokens?: number | undefined } = {}) => {
      const duration = Math.round(performance.now() - began);
      this.#db.run('UPDATE messages SET content = ?, reasoning = ?, status = ?, error = ?, input_tokens = ?, output_tokens = ?, duration_ms = ? WHERE id = ?', [
        text, reasoning, status, extra.error ?? null, extra.inputTokens ?? null, extra.outputTokens ?? null, duration, answerId!,
      ]);
      metrics.increment('chat_answers_total', { status });
      metrics.observe('chat_answer_duration_ms', duration);
      return this.#message(answerId!);
    };
    try {
      const info = await provider.describeModel(model, input.signal);
      const contextTokens = Math.min(this.#o.contextTokens, info.contextTokens ?? this.#o.contextTokens);
      const history = this.read(id).messages.filter((message) => message.content !== '');
      const turns: ChatMessage[] = [
        { role: 'system', content: this.#o.systemPrompt },
        ...history.map(({ role, content }) => ({ role, content })),
        { role: 'user', content: input.content },
      ];
      const room = Math.max(256, contextTokens - Math.min(this.#o.maxOutputTokens, Math.floor(contextTokens / 2)));
      const { messages, dropped } = fitToContext(turns, room);

      const userId = randomId('msg');
      answerId = randomId('msg');
      this.#db.transaction(() => {
        const now = Date.now();
        const insert = 'INSERT INTO messages (id, conversation_id, role, content, status, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)';
        this.#db.run(insert, [userId, id, 'user', input.content, 'complete', null, now]);
        this.#db.run(insert, [answerId!, id, 'assistant', '', 'streaming', model, now]);
        const first = title === 'New conversation' ? input.content.trim().replace(/\s+/g, ' ').slice(0, 60) : title;
        this.#db.run('UPDATE conversations SET updated_at = ?, title = ? WHERE id = ?', [now, first, id]);
      });
      yield { type: 'start', user: this.#message(userId), answer: this.#message(answerId), dropped };

      const stream = provider.stream({
        model, messages, signal: input.signal, contextTokens, maxOutputTokens: this.#o.maxOutputTokens,
        ...(info.capabilities.reasoning === 'yes' && this.#o.reasoning !== undefined ? { reasoning: this.#o.reasoning } : {}),
      });
      for await (const event of stream) {
        if (event.type === 'text') text += event.text;
        else if (event.type === 'reasoning') reasoning += event.text;
        if (event.type === 'text' || event.type === 'reasoning') yield { type: event.type, text: event.text };
        if (event.type === 'done') {
          const note = event.finishReason === 'length' ? { error: 'The answer reached the length limit.' } : {};
          yield { type: 'end', answer: finish('complete', { ...event.usage, ...note }) };
        }
      }
    } catch (error) {
      if (answerId === undefined) throw error;
      const safe = toSafeError(error);
      const stopped = input.signal.aborted || safe.category === 'cancelled';
      if (!stopped) logger.warn('An answer failed', { code: safe.code, error });
      yield { type: 'end', answer: finish(stopped ? 'stopped' : 'failed', stopped ? {} : { error: safe.message }) };
    } finally {
      this.#busy.delete(id);
      // The reader left without waiting for the end.
      if (answerId !== undefined && this.#message(answerId)?.status === 'streaming') finish('stopped');
    }
  }
}

export const Chat = capabilityKey<ChatService>('chat');
