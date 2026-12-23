import {
  capabilityKey,
  currentContext,
  defineCapability,
  redact,
  systemClock,
  toSafeError,
  type Capability,
  type Clock,
  type LogLevel,
  type Logger,
} from '@forge-foundation/core';
import { VERSION } from './version.ts';

export { VERSION };

export interface LogRecord {
  time: string;
  level: LogLevel;
  message: string;
  correlationId?: string;
  [field: string]: unknown;
}

export type LogSink = (record: LogRecord) => void;

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LoggerOptions {
  level?: LogLevel;
  sink?: LogSink;
  clock?: Clock;
  /** Extra key names to hide, on top of the built-in secret patterns. */
  redactKeys?: string[];
}

/** One JSON object per line. */
export function jsonSink(stream: { write(text: string): unknown } = process.stderr): LogSink {
  return (record) => void stream.write(`${JSON.stringify(record)}\n`);
}

/** Compact output for a developer's terminal. */
export function prettySink(stream: { write(text: string): unknown } = process.stderr): LogSink {
  return ({ time, level, message, correlationId: _ignored, ...fields }) => {
    const rest = Object.entries(fields)
      .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(' ');
    // Control characters could rewrite the terminal, and log fields can carry untrusted text.
    const line = `${time.slice(11, 23)} ${level.toUpperCase().padEnd(5)} ${message}${rest ? `  ${rest}` : ''}`;
    stream.write(`${line.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '·').replace(/\n/g, '\\n')}\n`);
  };
}

/** Structured logger. Every field passes through redaction before it reaches a sink. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const threshold = LEVELS[options.level ?? 'info'];
  const sink = options.sink ?? jsonSink();
  const clock = options.clock ?? systemClock;
  const make = (bindings: Record<string, unknown>): Logger => {
    const write = (level: LogLevel, message: string, fields: Record<string, unknown> = {}) => {
      if (LEVELS[level] < threshold) return;
      const context = currentContext();
      sink({
        ...(redact({ ...bindings, ...fields }, { keys: options.redactKeys ?? [] }) as Record<string, unknown>),
        time: new Date(clock.now()).toISOString(),
        level,
        message: redact(message) as string,
        ...(context ? { correlationId: context.correlationId } : {}),
      });
    };
    return {
      debug: (message, fields) => write('debug', message, fields),
      info: (message, fields) => write('info', message, fields),
      warn: (message, fields) => write('warn', message, fields),
      error: (message, fields) => write('error', message, fields),
      child: (extra) => make({ ...bindings, ...extra }),
    };
  };
  return make({});
}

export interface SpanRecord {
  name: string;
  startedAt: string;
  durationMs: number;
  outcome: 'ok' | 'error';
  errorCode?: string;
  correlationId?: string;
  attributes: Record<string, unknown>;
}

/** Times real work. A span exists only because `fn` ran. */
export class Tracer {
  readonly #recent: SpanRecord[] = [];
  readonly #capacity: number;
  readonly #sink: ((span: SpanRecord) => void) | undefined;
  readonly #clock: Clock;

  constructor(options: { capacity?: number; sink?: (span: SpanRecord) => void; clock?: Clock } = {}) {
    this.#capacity = options.capacity ?? 200;
    this.#sink = options.sink;
    this.#clock = options.clock ?? systemClock;
  }

  async span<T>(name: string, attributes: Record<string, unknown>, fn: () => T | Promise<T>): Promise<T> {
    const startedAt = new Date(this.#clock.now()).toISOString();
    const t0 = performance.now();
    let errorCode: string | undefined;
    try {
      return await fn();
    } catch (error) {
      errorCode = toSafeError(error).code;
      throw error;
    } finally {
      const context = currentContext();
      const record: SpanRecord = {
        name,
        startedAt,
        durationMs: performance.now() - t0,
        outcome: errorCode === undefined ? 'ok' : 'error',
        ...(errorCode === undefined ? {} : { errorCode }),
        ...(context ? { correlationId: context.correlationId } : {}),
        attributes: redact(attributes) as Record<string, unknown>,
      };
      this.#recent.push(record);
      if (this.#recent.length > this.#capacity) this.#recent.shift();
      this.#sink?.(record);
    }
  }

  /** Newest last. */
  recent(): readonly SpanRecord[] {
    return this.#recent;
  }
}

type Labels = Record<string, string>;
const DEFAULT_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 30_000];

interface Series {
  labels: Labels;
  value: number;
  count: number;
  buckets: number[];
}

/** Counters, gauges and histograms with Prometheus text output. Holds only what was recorded. */
export class Metrics {
  readonly #metrics = new Map<string, { type: 'counter' | 'gauge' | 'histogram'; help: string; series: Map<string, Series> }>();
  readonly #maxSeries: number;
  #dropped = 0;

  constructor(options: { maxSeriesPerMetric?: number } = {}) {
    this.#maxSeries = options.maxSeriesPerMetric ?? 500;
  }

  #series(name: string, type: 'counter' | 'gauge' | 'histogram', help: string, labels: Labels): Series | undefined {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new TypeError(`Invalid metric name "${name}".`);
    let metric = this.#metrics.get(name);
    if (!metric) this.#metrics.set(name, (metric = { type, help, series: new Map() }));
    if (metric.type !== type) throw new TypeError(`Metric "${name}" is a ${metric.type}, not a ${type}.`);
    const key = JSON.stringify(Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : 1)));
    let series = metric.series.get(key);
    if (!series) {
      // Bound memory when a caller accidentally uses an unbounded label.
      if (metric.series.size >= this.#maxSeries) {
        this.#dropped++;
        return undefined;
      }
      metric.series.set(key, (series = { labels, value: 0, count: 0, buckets: DEFAULT_BUCKETS.map(() => 0) }));
    }
    return series;
  }

  increment(name: string, labels: Labels = {}, by = 1, help = ''): void {
    const series = this.#series(name, 'counter', help, labels);
    if (series) series.value += by;
  }

  gauge(name: string, value: number, labels: Labels = {}, help = ''): void {
    const series = this.#series(name, 'gauge', help, labels);
    if (series) series.value = value;
  }

  observe(name: string, value: number, labels: Labels = {}, help = ''): void {
    const series = this.#series(name, 'histogram', help, labels);
    if (!series) return;
    series.value += value;
    series.count++;
    DEFAULT_BUCKETS.forEach((bound, i) => {
      if (value <= bound) series.buckets[i]!++;
    });
  }

  render(): string {
    const lines: string[] = [];
    const format = (labels: Labels) => {
      const parts = Object.entries(labels).map(
        ([key, value]) => `${key}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`,
      );
      return parts.length ? `{${parts.join(',')}}` : '';
    };
    for (const [name, metric] of this.#metrics) {
      if (metric.help) lines.push(`# HELP ${name} ${metric.help.replace(/\n/g, ' ')}`);
      lines.push(`# TYPE ${name} ${metric.type}`);
      for (const series of metric.series.values()) {
        if (metric.type !== 'histogram') {
          lines.push(`${name}${format(series.labels)} ${series.value}`);
          continue;
        }
        DEFAULT_BUCKETS.forEach((bound, i) =>
          lines.push(`${name}_bucket${format({ ...series.labels, le: String(bound) })} ${series.buckets[i]}`),
        );
        lines.push(`${name}_bucket${format({ ...series.labels, le: '+Inf' })} ${series.count}`);
        lines.push(`${name}_sum${format(series.labels)} ${series.value}`, `${name}_count${format(series.labels)} ${series.count}`);
      }
    }
    if (this.#dropped > 0) lines.push('# TYPE forge_metrics_dropped_series counter', `forge_metrics_dropped_series ${this.#dropped}`);
    return lines.join('\n') + (lines.length ? '\n' : '');
  }
}

export interface Observability {
  tracer: Tracer;
  metrics: Metrics;
}

export const Observability = capabilityKey<Observability>('observability');

export function observabilityCapability(options: { traceCapacity?: number; logSpans?: boolean } = {}): Capability<Observability> {
  return defineCapability({
    key: Observability,
    version: VERSION,
    description: 'Spans and metrics',
    setup: ({ logger, clock }) => ({
      metrics: new Metrics(),
      tracer: new Tracer({
        clock,
        ...(options.traceCapacity === undefined ? {} : { capacity: options.traceCapacity }),
        ...(options.logSpans ? { sink: (span: SpanRecord) => logger.debug('span', { ...span }) } : {}),
      }),
    }),
  });
}
