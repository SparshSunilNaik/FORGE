// Contract tests against local HTTP servers that speak each wire format.
// No model runs here: see test/ollama.live.ts for real inference.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { ForgeError, Secret, sleep } from '@forge-foundation/core';
import {
  FixtureProvider, OllamaProvider, OpenAICompatibleProvider, complete, estimateTokens, fitToContext, requireCapability, type ChatMessage, type ModelProvider,
} from '@forge-foundation/models';
import { waitFor } from '@forge-foundation/testing';
import { Transport } from '../dist/transport.js';

type Handler = (request: IncomingMessage & { json: any }, response: ServerResponse) => void | Promise<void>;
async function serve(t: TestContext, handler: Handler) {
  const seen: Array<{ path: string; json: any; headers: IncomingMessage['headers'] }> = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const json = body ? JSON.parse(body) : undefined;
    seen.push({ path: request.url!, json, headers: request.headers });
    await handler(Object.assign(request, { json }), response);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen };
}
const retry = { attempts: 3, baseDelayMs: 1 };
const messages: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const ndjson = (...lines: unknown[]) => lines.map((line) => `${JSON.stringify(line)}\n`).join('');
const sse = (...lines: unknown[]) => lines.map((line) => `data: ${typeof line === 'string' ? line : JSON.stringify(line)}\n\n`).join('');

test('Ollama: discovery reports only what the server advertises', async (t) => {
  const { url, seen } = await serve(t, (request, response) => {
    if (request.url === '/api/tags') response.end(JSON.stringify({ models: [{ name: 'a', size: 5 }, { name: 'old' }] }));
    else if (request.url === '/api/version') response.end('{"version":"9.9"}');
    else response.end(JSON.stringify(request.json.model === 'a' ? { capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 4096 } } : {}));
  });
  const provider = new OllamaProvider({ baseUrl: url, retry });
  const [a, old] = await provider.listModels();
  assert.deepEqual(a, { id: 'a', sizeBytes: 5, contextTokens: 4096, capabilities: { tools: 'yes', structuredOutput: 'yes', vision: 'no', reasoning: 'no' } });
  assert.equal(old!.capabilities.tools, 'unknown');
  assert.throws(() => requireCapability(a!, 'vision'), { code: 'MODEL_CAPABILITY' });
  assert.throws(() => requireCapability(old!, 'tools'), { code: 'MODEL_CAPABILITY' });
  requireCapability(old!, 'tools', { allowUnknown: true });
  assert.deepEqual(await provider.health(), { ok: true, version: '9.9' });
  assert.ok(!seen.some((item) => /pull|create|push/.test(item.path)), 'never downloads');
});

test('Ollama: streams text, reasoning, tool calls and usage across chunk boundaries', async (t) => {
  const { url, seen } = await serve(t, async (_, response) => {
    const bytes = Buffer.from(ndjson(
      { message: { thinking: 'hmm' } }, { message: { content: 'hé' } }, { message: { content: 'llo' } },
      { message: { tool_calls: [{ function: { name: 'f', arguments: { x: 1 } } }] } }, { done: true, done_reason: 'stop', prompt_eval_count: 7, eval_count: 3 },
    ));
    for (let i = 0; i < bytes.length; i += 7) { response.write(bytes.subarray(i, i + 7)); await sleep(0); }
    response.end();
  });
  const result = await complete(new OllamaProvider({ baseUrl: url }), {
    model: 'a', temperature: 0, maxOutputTokens: 9, contextTokens: 2048, reasoning: false, responseSchema: { type: 'object' },
    messages: [...messages, { role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'f', arguments: { x: 0 } }] }, { role: 'tool', toolCallId: '1', toolName: 'f', content: 'r' }],
    tools: [{ name: 'f', description: 'd', parameters: { type: 'object' } }],
  });
  assert.equal(result.text, 'héllo');
  assert.deepEqual([result.reasoning, result.finishReason, result.usage], ['hmm', 'tool_calls', { inputTokens: 7, outputTokens: 3 }]);
  assert.deepEqual(result.toolCalls.map(({ name, arguments: args }) => ({ name, args })), [{ name: 'f', args: { x: 1 } }]);
  const body = seen[0]!.json;
  assert.deepEqual(body.options, { temperature: 0, num_predict: 9, num_ctx: 2048 });
  assert.deepEqual([body.think, body.format, body.tools[0].function.name, body.messages[2].tool_name], [false, { type: 'object' }, 'f', 'f']);
});

test('OpenAI-compatible: streams text, split tool calls and usage', async (t) => {
  const { url, seen } = await serve(t, (_, response) => void response.end(sse(
    { choices: [{ delta: { content: 'he' } }] }, { choices: [{ delta: { content: 'y' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'f', arguments: '{"x"' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':2}' } }] }, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 4, completion_tokens: 2 } }, '[DONE]',
  )));
  const provider = new OpenAICompatibleProvider({ baseUrl: `${url}/v1/`, apiKey: new Secret('k-123') });
  const result = await complete(provider, { model: 'm', messages, responseSchema: { type: 'object' } });
  assert.deepEqual(result, { text: 'hey', reasoning: '', toolCalls: [{ id: 'c1', name: 'f', arguments: { x: 2 } }], finishReason: 'tool_calls', usage: { inputTokens: 4, outputTokens: 2 } });
  assert.equal(seen[0]!.path, '/v1/chat/completions');
  assert.equal(seen[0]!.headers['authorization'], 'Bearer k-123');
  assert.equal(seen[0]!.json.response_format.json_schema.schema.type, 'object');
});

test('OpenAI-compatible: reasoning is read under both names, and controlled only where declared', async (t) => {
  const { url, seen } = await serve(t, (_, response) => void response.end(sse(
    { choices: [{ delta: { reasoning: 'a' } }] }, { choices: [{ delta: { reasoning_content: 'b' } }] }, { choices: [{ delta: { content: 'c' }, finish_reason: 'stop' }] }, '[DONE]',
  )));
  const provider = new OpenAICompatibleProvider({ baseUrl: url, models: { thinker: { reasoning: 'yes' } } });
  const { text, reasoning } = await complete(provider, { model: 'thinker', messages, reasoning: false });
  assert.deepEqual([text, reasoning, seen[0]!.json.reasoning_effort], ['c', 'ab', 'none']);
  await complete(provider, { model: 'other', messages, reasoning: false });
  assert.equal('reasoning_effort' in seen[1]!.json, false);
});

test('OpenAI-compatible: capabilities are unknown until declared', async (t) => {
  const { url } = await serve(t, (_, response) => void response.end('{"data":[{"id":"m"},{"id":"n"}]}'));
  const provider = new OpenAICompatibleProvider({ baseUrl: url, models: { m: { tools: 'yes', contextTokens: 100 } } });
  assert.equal((await provider.describeModel('m')).capabilities.tools, 'yes');
  assert.equal((await provider.describeModel('n')).capabilities.tools, 'unknown');
  await assert.rejects(provider.describeModel('gone'), { code: 'MODEL_NOT_FOUND' });
});

test('remote endpoints need explicit consent, and keys never travel in clear text', () => {
  assert.throws(() => new OpenAICompatibleProvider({ baseUrl: 'https://api.example.com/v1' }), { code: 'MODEL_REMOTE_NOT_ALLOWED' });
  assert.equal(new OpenAICompatibleProvider({ baseUrl: 'https://api.example.com/v1', allowRemote: true }).locality, 'remote');
  assert.throws(() => new OpenAICompatibleProvider({ baseUrl: 'http://api.example.com/v1', allowRemote: true, apiKey: new Secret('k') }), { code: 'MODEL_URL_INSECURE' });
  assert.throws(() => new OllamaProvider({ baseUrl: 'http://models.example.com:11434' }), { code: 'MODEL_REMOTE_NOT_ALLOWED' });
  assert.equal(new OllamaProvider({ baseUrl: 'https://models.example.com', allowRemote: true }).locality, 'remote');
  assert.throws(() => new OllamaProvider({ baseUrl: 'http://models.example.com:11434', allowRemote: true }), { code: 'MODEL_URL_INSECURE' });
  assert.throws(() => new OllamaProvider({ baseUrl: 'http://u:p@127.0.0.1' }), { code: 'MODEL_URL_INVALID' });
  assert.throws(() => new OllamaProvider({ baseUrl: 'file:///etc/passwd' }), { code: 'MODEL_URL_INVALID' });
  assert.throws(() => new OpenAICompatibleProvider({ baseUrl: 'http://127.0.0.1.evil.example' }), { code: 'MODEL_REMOTE_NOT_ALLOWED' });
});

const both: Array<[string, (url: string) => ModelProvider]> = [
  ['Ollama', (baseUrl) => new OllamaProvider({ baseUrl, retry })],
  ['OpenAI-compatible', (baseUrl) => new OpenAICompatibleProvider({ baseUrl, retry })],
];
for (const [name, make] of both) {
  const chat = (provider: ModelProvider, extra = {}) => complete(provider, { model: 'm', messages, ...extra });

  test(`${name}: failures are normalised`, async (t) => {
    let reply: [number, string, Record<string, string>?] = [500, ''];
    const { url, seen } = await serve(t, (_, response) => void response.writeHead(reply[0], reply[2]).end(reply[1]));
    const provider = make(url);
    const cases: Array<[[number, string, Record<string, string>?], string, number]> = [
      [[401, ''], 'MODEL_AUTH', 1], [[404, '{"error":"model not found"}'], 'MODEL_NOT_FOUND', 1], [[500, 'x'], 'MODEL_SERVER_ERROR', 3], [[429, ''], 'MODEL_RATE_LIMITED', 3],
      [[429, '', { 'retry-after': '3600' }], 'MODEL_RATE_LIMITED', 1], [[400, '{"error":{"message":"maximum context length is 10"}}'], 'MODEL_CONTEXT_EXCEEDED', 1], [[400, '{"error":"bad"}'], 'MODEL_REQUEST_REJECTED', 1],
      [[302, '', { location: 'http://127.0.0.1:1/' }], 'MODEL_UNREACHABLE', 3],
    ];
    for (const [response, code, tries] of cases) {
      reply = response;
      seen.length = 0;
      await assert.rejects(chat(provider), { code }, code);
      assert.equal(seen.length, tries, `${code} tries`);
    }
    const dead = make('http://127.0.0.1:9');
    await assert.rejects(chat(dead), { code: 'MODEL_UNREACHABLE', category: 'unavailable' });
    assert.equal((await dead.health()).ok, false);
  });

  test(`${name}: a redirect is not followed, because it would carry the prompt along`, async (t) => {
    const other = await serve(t, (_, response) => void response.end('{}'));
    const { url } = await serve(t, (_, response) => void response.writeHead(307, { location: other.url }).end());
    await assert.rejects(chat(make(url)), { code: 'MODEL_UNREACHABLE' });
    assert.equal(other.seen.length, 0);
  });

  test(`${name}: a broken, truncated or stalled stream is an error, never a short answer`, async (t) => {
    let mode = '';
    const start = name === 'Ollama' ? ndjson({ message: { content: 'par' } }) : sse({ choices: [{ delta: { content: 'par' } }] });
    const { url, seen } = await serve(t, (_, response) => {
      response.write(start);
      if (mode === 'truncated') response.end();
      if (mode === 'reset') setTimeout(() => response.destroy(), 5);
      if (mode === 'garbage') response.end(name === 'Ollama' ? '<html>\n' : 'data: <html>\n\n');
    });
    const provider = make(url);
    for (const [next, code] of [['truncated', 'MODEL_DISCONNECTED'], ['reset', 'MODEL_DISCONNECTED'], ['garbage', 'MODEL_BAD_RESPONSE'], ['stall', 'MODEL_STALLED']] as const) {
      mode = next;
      await assert.rejects(chat(provider, { idleTimeoutMs: 40 }), { code }, next);
    }
    assert.equal(seen.length, 4, 'a started answer is not retried');
  });

  test(`${name}: cancelling closes the connection, and a slow start times out`, async (t) => {
    let closed = 0;
    let quiet = false;
    const { url } = await serve(t, (_, response) => {
      response.on('close', () => closed++);
      if (!quiet) response.write(name === 'Ollama' ? ndjson({ message: { content: 'a' } }) : sse({ choices: [{ delta: { content: 'a' } }] }));
    });
    const provider = make(url);
    const controller = new AbortController();
    const got: string[] = [];
    await assert.rejects(async () => {
      for await (const event of provider.stream({ model: 'm', messages, signal: controller.signal })) {
        got.push(event.type);
        controller.abort();
      }
    }, { code: 'CANCELLED' });
    assert.deepEqual(got, ['text']);
    await waitFor(() => closed === 1);
    for await (const _ of provider.stream({ model: 'm', messages })) break;
    await waitFor(() => closed === 2, { what: 'the connection to close after leaving the loop' });
    quiet = true;
    await assert.rejects(chat(provider, { firstTokenTimeoutMs: 30 }), { code: 'MODEL_TIMEOUT' });
  });
}

test('the fixture follows its script and can be cancelled', async () => {
  const provider = new FixtureProvider([{ text: 'one two' }, { toolCalls: [{ name: 'f', arguments: {} }] }, { error: new ForgeError('X', 'x') }]);
  assert.equal((await complete(provider, { model: 'fixture', messages })).text, 'one two');
  assert.equal((await complete(provider, { model: 'fixture', messages })).finishReason, 'tool_calls');
  await assert.rejects(complete(provider, { model: 'fixture', messages }), { code: 'X' });
  await assert.rejects(complete(provider, { model: 'fixture', messages }), { code: 'FIXTURE_EXHAUSTED' });
  const slow = new FixtureProvider([{ text: 'a b c d' }], { delayMs: 20 });
  await assert.rejects(complete(slow, { model: 'fixture', messages, signal: AbortSignal.timeout(30) }), { category: 'cancelled' });
});

test('fitting to context keeps the system message, the last turn, and tool pairs', () => {
  const long = 'x'.repeat(400);
  const history: ChatMessage[] = [
    { role: 'system', content: 'sys' }, { role: 'user', content: long }, { role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'f', arguments: {} }] },
    { role: 'tool', toolCallId: '1', toolName: 'f', content: long }, { role: 'assistant', content: long }, { role: 'user', content: 'last' },
  ];
  assert.deepEqual(fitToContext(history, 10_000), { messages: history, dropped: 0 });
  const { messages: kept, dropped } = fitToContext(history, 100);
  assert.deepEqual([kept.map((message) => message.role), dropped], [['system', 'user'], 4]);
  assert.equal(fitToContext(history, 1).messages.at(-1)!.content, 'last');
  assert.ok(estimateTokens(history) > 300);
});

test('a body that stalls or never ends is given up', async (t) => {
  const stalled = await serve(t, (_, response) => void response.writeHead(200).write('{"models":['));
  await assert.rejects(new Transport({ baseUrl: stalled.url }).json('/x', { timeoutMs: 100, retry: false }), { code: 'MODEL_TIMEOUT' });
  let sent = 0;
  const endless = await serve(t, (_, response) => {
    const more = () => {
      while (!response.destroyed && response.write('x'.repeat(65_536))) sent += 65_536;
      sent += 65_536;
    };
    response.on('drain', more);
    more();
  });
  await assert.rejects(new Transport({ baseUrl: endless.url }).json('/x', { timeoutMs: 20_000, retry: false }), { code: 'MODEL_BAD_RESPONSE' });
  assert.ok(sent < 60_000_000, `${sent} bytes were sent`);
});
