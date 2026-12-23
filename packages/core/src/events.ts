import { correlationId, systemClock, type Clock } from './runtime.ts';

export interface EventEnvelope<T = unknown> {
  type: string;
  at: string;
  correlationId: string;
  payload: T;
}

export type EventListener<T> = (event: EventEnvelope<T>) => void | Promise<void>;

/**
 * In-process notifications. Delivery is best effort and not persisted: use jobs for work
 * that must happen and audit for facts that must be kept.
 */
export class EventBus<Events extends object = Record<string, unknown>> {
  readonly #listeners = new Map<string, Set<EventListener<never>>>();
  readonly #clock: Clock;
  readonly #onError: (error: unknown, type: string) => void;

  constructor(options: { clock?: Clock; onError?: (error: unknown, type: string) => void } = {}) {
    this.#clock = options.clock ?? systemClock;
    this.#onError = options.onError ?? (() => {});
  }

  on<K extends keyof Events & string>(type: K, listener: EventListener<Events[K]>): () => void;
  on(type: '*', listener: EventListener<Events[keyof Events]>): () => void;
  on(type: string, listener: EventListener<never>): () => void {
    const set = this.#listeners.get(type) ?? new Set();
    this.#listeners.set(type, set);
    set.add(listener);
    return () => set.delete(listener);
  }

  emit<K extends keyof Events & string>(type: K, payload: Events[K]): void {
    const event: EventEnvelope<Events[K]> = {
      type,
      at: new Date(this.#clock.now()).toISOString(),
      correlationId: correlationId(),
      payload,
    };
    for (const listener of [...(this.#listeners.get(type) ?? []), ...(this.#listeners.get('*') ?? [])]) {
      // One broken listener must not affect the emitter or its neighbours.
      try {
        const result = (listener as EventListener<Events[K]>)(event);
        if (result instanceof Promise) result.catch((error) => this.#onError(error, type));
      } catch (error) {
        this.#onError(error, type);
      }
    }
  }
}
