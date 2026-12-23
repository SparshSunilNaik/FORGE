// Real inference against a running Ollama. Never downloads a model, and is not part of "npm test".
// Run: node scripts/test.mjs models --live
// FORGE_OLLAMA_URL and FORGE_OLLAMA_MODEL override the defaults.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OllamaProvider, OpenAICompatibleProvider, complete, requireCapability, type ModelProvider } from '@forge-foundation/models';

const baseUrl = process.env['FORGE_OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
const model = process.env['FORGE_OLLAMA_MODEL'] ?? 'qwen3:4b';
const ollama = new OllamaProvider({ baseUrl });
const compatible = new OpenAICompatibleProvider({ baseUrl: `${baseUrl}/v1`, models: { [model]: { tools: 'yes', structuredOutput: 'yes', reasoning: 'yes' } } });
const user = (content: string) => [{ role: 'user' as const, content }];
const weather = {
  name: 'get_weather', description: 'The current weather in a city.',
  parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false },
};

test('reports its version, its models and what they can do', async (t) => {
  const health = await ollama.health();
  assert.equal(health.ok, true, health.detail);
  t.diagnostic(`Ollama ${health.version}, ${model}`);
  const models = await ollama.listModels();
  assert.ok(models.some((item) => item.id === model), `${model} is not installed; found ${models.map((item) => item.id).join(', ')}`);
  const info = await ollama.describeModel(model);
  requireCapability(info, 'tools');
  assert.ok(info.contextTokens! > 4096);
});

for (const [name, provider] of [['Ollama API', ollama], ['OpenAI-compatible API', compatible]] as Array<[string, ModelProvider]>) {
  const quick = { model, contextTokens: 4096, temperature: 0, reasoning: false };

  test(`${name}: streams an answer in parts and counts tokens`, async () => {
    let parts = 0;
    let text = '';
    let usage;
    for await (const event of provider.stream({ ...quick, messages: user('Count from one to ten in words, separated by commas.'), maxOutputTokens: 200 })) {
      if (event.type === 'text') {
        parts++;
        text += event.text;
      }
      if (event.type === 'done') usage = event.usage;
    }
    assert.match(text, /three/i);
    assert.ok(parts > 3, `${parts} parts`);
    assert.ok(usage?.outputTokens! > 0 && usage?.inputTokens! > 0);
  });

  test(`${name}: asks for a tool, and uses its result`, async () => {
    const messages = user('What is the weather in Oslo? Use the tool.');
    const first = await complete(provider, { ...quick, messages, tools: [weather], maxOutputTokens: 1500 });
    assert.equal(first.toolCalls[0]?.name, 'get_weather');
    assert.match(String((first.toolCalls[0]!.arguments as { city: string }).city), /oslo/i);
    const second = await complete(provider, {
      ...quick, tools: [weather], maxOutputTokens: 1500,
      messages: [...messages, { role: 'assistant', content: first.text, toolCalls: first.toolCalls }, { role: 'tool', toolCallId: first.toolCalls[0]!.id, toolName: 'get_weather', content: '{"celsius": -7, "sky": "snow"}' }],
    });
    assert.match(second.text, /snow|7/i);
  });

  test(`${name}: gives JSON that matches a schema`, async () => {
    const result = await complete(provider, {
      ...quick, messages: user('Oslo is the capital of Norway. Give the country and its capital.'), maxOutputTokens: 1500,
      responseSchema: { type: 'object', properties: { country: { type: 'string' }, capital: { type: 'string' } }, required: ['country', 'capital'], additionalProperties: false },
    });
    assert.deepEqual(JSON.parse(result.text), { country: 'Norway', capital: 'Oslo' });
  });

  test(`${name}: stops when asked`, async () => {
    const controller = new AbortController();
    const t0 = performance.now();
    await assert.rejects(async () => {
      for await (const event of provider.stream({ ...quick, messages: user('Write a long story about a lighthouse.'), maxOutputTokens: 4000, signal: controller.signal })) {
        if (event.type === 'text' || event.type === 'reasoning') controller.abort();
      }
    }, { category: 'cancelled' });
    assert.ok(performance.now() - t0 < 20_000);
  });

  test(`${name}: names a model that is not installed`, async () => {
    await assert.rejects(complete(provider, { model: 'not-a-model:none', messages: user('Hi') }), { category: 'not_found' });
  });
}
