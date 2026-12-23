import { FixtureProvider, complete, type ModelProvider } from '@forge-foundation/models';

/** Works with any provider: Ollama, an OpenAI-compatible endpoint, or a script in tests. */
export async function summarise(provider: ModelProvider, text: string): Promise<string> {
  const result = await complete(provider, {
    model: 'qwen3:4b',
    messages: [{ role: 'system', content: 'Summarise in one sentence.' }, { role: 'user', content: text }],
    maxOutputTokens: 2000,
  });
  if (result.finishReason === 'length') throw new Error('The answer was cut off.');
  return result.text;
}

// In an application: new OllamaProvider({ baseUrl: 'http://127.0.0.1:11434' })
const provider = new FixtureProvider([{ text: 'A short summary.' }]);
console.log(await summarise(provider, 'A long text.'));

// Output:
// A short summary.
