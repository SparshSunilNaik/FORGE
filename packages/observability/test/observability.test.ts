import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Secret, runWithContext } from '@forge-foundation/core';
import { Metrics, Tracer, createLogger, jsonSink, prettySink, type LogRecord } from '@forge-foundation/observability';

test('logs are structured, levelled, correlated and redacted', () => {
  const records: LogRecord[] = [];
  const logger = createLogger({ level: 'info', sink: (record) => records.push(record), redactKeys: ['prompt'] }).child({ component: 'x' });
  runWithContext({ correlationId: 'cor_1' }, () => {
    logger.debug('hidden');
    logger.info('token is Bearer abcdefghijklmnop', { prompt: 'private', apiKey: 'k', secret: new Secret('s3cret'), n: 1, level: 'spoofed' });
  });
  assert.equal(records.length, 1);
  const [record] = records;
  assert.deepEqual([record!.level, record!.correlationId, record!['component'], record!['n']], ['info', 'cor_1', 'x', 1]);
  for (const leak of ['private', 's3cret', 'abcdefghijklmnop']) assert.ok(!JSON.stringify(record).includes(leak));
});

test('sinks write one line per record and neutralise control characters', () => {
  let out = '';
  const stream = { write: (text: string) => (out += text) };
  createLogger({ sink: jsonSink(stream) }).info('a\nb');
  createLogger({ sink: prettySink(stream) }).info('evil\u001b[2Jtext\nsecond line');
  assert.equal(out.trimEnd().split('\n').length, 2);
  assert.ok(!out.includes('\u001b'));
});

test('spans measure real work and record failures', async () => {
  const tracer = new Tracer({ capacity: 2 });
  assert.equal(await tracer.span('a', { password: 'x' }, async () => 5), 5);
  await assert.rejects(tracer.span('b', {}, () => { throw new Error('no'); }));
  await tracer.span('c', {}, () => 1);
  assert.deepEqual(tracer.recent().map((span) => [span.name, span.outcome]), [['b', 'error'], ['c', 'ok']]);
});

test('metrics render as Prometheus text and stay bounded', () => {
  const metrics = new Metrics({ maxSeriesPerMetric: 2 });
  metrics.increment('requests_total', { route: 'a"b' });
  metrics.increment('requests_total', { route: 'a"b' }, 2);
  metrics.observe('latency_ms', 30);
  metrics.gauge('depth', 4);
  for (const id of ['1', '2', '3']) metrics.increment('ids_total', { id });
  const text = metrics.render();
  for (const line of ['requests_total{route="a\\"b"} 3', 'latency_ms_bucket{le="25"} 0', 'latency_ms_bucket{le="50"} 1', 'latency_ms_count 1', 'depth 4', 'forge_metrics_dropped_series 1']) assert.ok(text.includes(line), line);
  assert.throws(() => metrics.gauge('requests_total', 1), TypeError);
});
