import { ForgeError, errorMessage, toSafeError } from './errors.ts';
import { EventBus } from './events.ts';
import { silentLogger, type Logger } from './logger.ts';
import { systemClock, withTimeout, type Clock } from './runtime.ts';
import { satisfies } from './version-range.ts';

/** A typed name for a service. Two keys with the same id refer to the same service. */
export interface CapabilityKey<T> {
  readonly id: string;
  /** Type carrier only; never set at runtime. */
  readonly __type?: T;
}

export function capabilityKey<T>(id: string): CapabilityKey<T> {
  return { id };
}

export interface HealthResult {
  status: 'ok' | 'degraded' | 'failed';
  detail?: string;
  data?: Record<string, unknown>;
}

export interface CapabilityContext {
  readonly app: { name: string; version: string };
  readonly logger: Logger;
  readonly clock: Clock;
  readonly events: EventBus<AppEvents>;
  get<T>(key: CapabilityKey<T>): T;
  find<T>(key: CapabilityKey<T>): T | undefined;
  /** The state and health of the whole application, for readiness endpoints. */
  health(): Promise<HealthReport>;
}

export interface Capability<T = unknown> {
  readonly key: CapabilityKey<T>;
  readonly version: string;
  readonly description?: string;
  /** Capabilities that must be present, each with an optional version range. */
  readonly requires?: ReadonlyArray<CapabilityKey<unknown> | { key: CapabilityKey<unknown>; range: string }>;
  /** Started first when present, ignored when absent. */
  readonly after?: ReadonlyArray<CapabilityKey<unknown>>;
  /** Build the service. Acquire resources here; begin background work in `start`. */
  setup(context: CapabilityContext): T | Promise<T>;
  start?(service: T, context: CapabilityContext): void | Promise<void>;
  /** Called in reverse order, also when a later capability failed to start. */
  stop?(service: T, context: CapabilityContext): void | Promise<void>;
  health?(service: T): HealthResult | Promise<HealthResult>;
}

/** Preserves the service type while letting capabilities live in one array. */
export function defineCapability<T>(capability: Capability<T>): Capability<T> {
  return capability;
}

export type AppState = 'created' | 'starting' | 'ready' | 'stopping' | 'stopped' | 'failed';

export interface AppEvents {
  'app.starting': { name: string; version: string };
  'app.ready': { durationMs: number };
  'app.stopping': { reason: string };
  'app.stopped': { reason: string; errors: number };
  'app.failed': { capability: string; code: string };
  'capability.started': { id: string; durationMs: number };
  'capability.stopped': { id: string };
}

export interface AppHooks {
  beforeStart?(app: App): void | Promise<void>;
  afterStart?(app: App): void | Promise<void>;
  beforeStop?(app: App, reason: string): void | Promise<void>;
}

export interface AppOptions {
  name: string;
  version: string;
  capabilities: ReadonlyArray<Capability<any>>;
  logger?: Logger;
  clock?: Clock;
  hooks?: AppHooks;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  healthTimeoutMs?: number;
}

export interface CapabilityDescription {
  id: string;
  version: string;
  description?: string;
  requires: string[];
}

export interface HealthReport {
  status: 'ok' | 'degraded' | 'failed';
  state: AppState;
  checks: Record<string, HealthResult>;
}

const RANK = { ok: 0, degraded: 1, failed: 2 } as const;

const requirement = (item: CapabilityKey<unknown> | { key: CapabilityKey<unknown>; range: string }) =>
  'key' in item ? { id: item.key.id, range: item.range } : { id: item.id, range: '*' };

/** Dependency order, stable with respect to the declared order. Fails on gaps, duplicates and cycles. */
function order(capabilities: ReadonlyArray<Capability>): Capability[] {
  const byId = new Map<string, Capability>();
  for (const capability of capabilities) {
    if (byId.has(capability.key.id)) {
      throw new ForgeError('CAPABILITY_DUPLICATE', `Capability "${capability.key.id}" is registered twice.`, { category: 'conflict' });
    }
    byId.set(capability.key.id, capability);
  }
  const sorted: Capability[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (capability: Capability, trail: string[]) => {
    const id = capability.key.id;
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') {
      throw new ForgeError('CAPABILITY_CYCLE', `Capabilities depend on each other: ${[...trail, id].join(' → ')}.`, { category: 'conflict' });
    }
    state.set(id, 'visiting');
    for (const { id: needed, range } of (capability.requires ?? []).map(requirement)) {
      const dependency = byId.get(needed);
      if (!dependency) {
        throw new ForgeError('CAPABILITY_MISSING', `Capability "${id}" requires "${needed}", which is not registered.`, {
          category: 'validation',
          hint: `Add the "${needed}" capability to this application.`,
        });
      }
      if (!satisfies(dependency.version, range)) {
        throw new ForgeError(
          'CAPABILITY_INCOMPATIBLE',
          `Capability "${id}" requires "${needed}" ${range}, but ${dependency.version} is installed.`,
          { category: 'conflict' },
        );
      }
      visit(dependency, [...trail, id]);
    }
    for (const key of capability.after ?? []) {
      const dependency = byId.get(key.id);
      if (dependency) visit(dependency, [...trail, id]);
    }
    state.set(id, 'done');
    sorted.push(capability);
  };
  for (const capability of capabilities) visit(capability, []);
  return sorted;
}

/** Owns a set of capabilities: starts them in dependency order and always unwinds what it started. */
export class App {
  readonly name: string;
  readonly version: string;
  readonly events: EventBus<AppEvents>;
  readonly logger: Logger;
  readonly #ordered: Capability[];
  readonly #services = new Map<string, unknown>();
  readonly #options: AppOptions;
  readonly #context: CapabilityContext;
  #state: AppState = 'created';
  #startPromise: Promise<void> | undefined;
  #stopPromise: Promise<void> | undefined;

  constructor(options: AppOptions) {
    this.#options = options;
    this.name = options.name;
    this.version = options.version;
    this.logger = options.logger ?? silentLogger;
    const clock = options.clock ?? systemClock;
    this.events = new EventBus<AppEvents>({
      clock,
      onError: (error, type) => this.logger.warn('Event listener failed', { type, error }),
    });
    this.#ordered = order(options.capabilities);
    this.#context = {
      app: { name: this.name, version: this.version },
      logger: this.logger,
      clock,
      events: this.events,
      get: (key) => this.get(key),
      find: (key) => this.find(key),
      health: () => this.health(),
    };
  }

  get state(): AppState {
    return this.#state;
  }

  get ready(): boolean {
    return this.#state === 'ready';
  }

  has(key: CapabilityKey<unknown>): boolean {
    return this.#services.has(key.id);
  }

  find<T>(key: CapabilityKey<T>): T | undefined {
    return this.#services.get(key.id) as T | undefined;
  }

  get<T>(key: CapabilityKey<T>): T {
    if (!this.#services.has(key.id)) {
      const known = this.#ordered.some((capability) => capability.key.id === key.id);
      throw new ForgeError(
        'CAPABILITY_UNAVAILABLE',
        known ? `Capability "${key.id}" has not been set up yet or was stopped.` : `Capability "${key.id}" is not registered.`,
        { category: 'unavailable', ...(known ? { hint: 'Declare it in `requires` so it is set up first.' } : {}) },
      );
    }
    return this.#services.get(key.id) as T;
  }

  describe(): CapabilityDescription[] {
    return this.#ordered.map((capability) => ({
      id: capability.key.id,
      version: capability.version,
      ...(capability.description === undefined ? {} : { description: capability.description }),
      requires: (capability.requires ?? []).map((item) => requirement(item).id),
    }));
  }

  start(): Promise<void> {
    if (this.#stopPromise) {
      return Promise.reject(new ForgeError('APP_STOPPED', 'A stopped application cannot be started again.', { category: 'conflict' }));
    }
    this.#startPromise ??= this.#start();
    return this.#startPromise;
  }

  async #start(): Promise<void> {
    this.#state = 'starting';
    const began = performance.now();
    this.events.emit('app.starting', { name: this.name, version: this.version });
    await this.#options.hooks?.beforeStart?.(this);
    const timeout = this.#options.startTimeoutMs ?? 30_000;
    for (const capability of this.#ordered) {
      const id = capability.key.id;
      if (this.#stopPromise) throw new ForgeError('APP_STOPPED', 'Stopped while starting.', { category: 'cancelled' });
      const t0 = performance.now();
      try {
        await withTimeout(
          timeout,
          async () => {
            const service = await capability.setup(this.#context);
            this.#services.set(id, service);
            await capability.start?.(service, this.#context);
          },
          { error: () => new ForgeError('START_TIMEOUT', `Capability "${id}" did not start within ${timeout} ms.`, { category: 'timeout' }) },
        );
      } catch (error) {
        this.#state = 'failed';
        this.logger.error('Capability failed to start', { capability: id, error });
        this.events.emit('app.failed', { capability: id, code: toSafeError(error).code });
        await this.#unwind('start failed');
        this.#state = 'failed';
        throw new ForgeError('START_FAILED', `Capability "${id}" failed to start: ${errorMessage(error)}`, {
          category: 'unavailable',
          cause: error,
          details: { capability: id, code: toSafeError(error).code },
          ...(error instanceof ForgeError && error.hint !== undefined ? { hint: error.hint } : {}),
        });
      }
      this.events.emit('capability.started', { id, durationMs: performance.now() - t0 });
    }
    // stop() may have been requested while the last capability was starting.
    if (this.#stopPromise) throw new ForgeError('APP_STOPPED', 'Stopped while starting.', { category: 'cancelled' });
    await this.#options.hooks?.afterStart?.(this);
    this.#state = 'ready';
    this.events.emit('app.ready', { durationMs: performance.now() - began });
  }

  /** Safe to call repeatedly and from signal handlers. Rejects only if a capability failed to stop. */
  stop(reason = 'requested'): Promise<void> {
    this.#stopPromise ??= this.#stop(reason);
    return this.#stopPromise;
  }

  async #stop(reason: string): Promise<void> {
    if (this.#state === 'failed') return;
    // Let an in-flight capability finish starting, so that it can be stopped.
    await Promise.resolve();
    await this.#startPromise?.catch(() => {});
    if ((this.#state as AppState) === 'failed') return;
    this.#state = 'stopping';
    this.events.emit('app.stopping', { reason });
    try {
      await this.#options.hooks?.beforeStop?.(this, reason);
    } catch (error) {
      this.logger.warn('beforeStop hook failed', { error });
    }
    const errors = await this.#unwind(reason);
    this.#state = 'stopped';
    this.events.emit('app.stopped', { reason, errors: errors.length });
    if (errors.length > 0) {
      throw new ForgeError('STOP_FAILED', `${errors.length} capabilities did not stop cleanly.`, {
        cause: new AggregateError(errors),
        details: { failures: errors.map((error) => errorMessage(error)) },
      });
    }
  }

  async #unwind(reason: string): Promise<unknown[]> {
    const timeout = this.#options.stopTimeoutMs ?? 10_000;
    const errors: unknown[] = [];
    for (const capability of [...this.#ordered].reverse()) {
      const id = capability.key.id;
      if (!this.#services.has(id)) continue;
      try {
        await withTimeout(timeout, async () => capability.stop?.(this.#services.get(id), this.#context), {
          error: () => new ForgeError('STOP_TIMEOUT', `Capability "${id}" did not stop within ${timeout} ms.`, { category: 'timeout' }),
        });
        this.events.emit('capability.stopped', { id });
      } catch (error) {
        this.logger.error('Capability failed to stop', { capability: id, reason, error });
        errors.push(error);
      }
      this.#services.delete(id);
    }
    return errors;
  }

  async health(): Promise<HealthReport> {
    const timeout = this.#options.healthTimeoutMs ?? 5_000;
    const checks: Record<string, HealthResult> = {};
    await Promise.all(
      this.#ordered.map(async (capability) => {
        const id = capability.key.id;
        if (!capability.health || !this.#services.has(id)) return;
        try {
          checks[id] = await withTimeout(timeout, async () => capability.health!(this.#services.get(id)));
        } catch (error) {
          checks[id] = { status: 'failed', detail: toSafeError(error).message };
        }
      }),
    );
    const worst = Object.values(checks).reduce<HealthResult['status']>(
      (acc, check) => (RANK[check.status] > RANK[acc] ? check.status : acc),
      'ok',
    );
    return { status: worst, state: this.#state, checks };
  }
}

export function createApp(options: AppOptions): App {
  return new App(options);
}
