# Models

Applications talk to a `ModelProvider`. There are three:

| Provider | Talks to | Tested with |
| --- | --- | --- |
| `ollama` | Ollama's own API | Ollama 0.40.25 with `qwen3:4b`, real inference |
| `openai-compatible` | `/v1/chat/completions` and `/v1/models` | Ollama's compatible API, real inference. Other servers and hosted services are not tested |
| `FixtureProvider` | Nothing: it plays a script | For tests. It never appears as a real model |

The tests against simulated servers cover errors, broken streams, timeouts, retries and cancellation.

## Settings

```json
{
  "schemaVersion": 1,
  "models": { "provider": "ollama", "baseUrl": "http://127.0.0.1:11434", "model": "qwen3:4b" }
}
```

For another server on this computer, such as llama.cpp or LM Studio:

```json
{
  "schemaVersion": 1,
  "models": {
    "provider": "openai-compatible",
    "baseUrl": "http://127.0.0.1:8080/v1",
    "model": "my-model",
    "declared": { "my-model": { "tools": "yes", "contextTokens": 8192 } }
  }
}
```

These servers do not report what a model can do, so `declared` holds what you checked yourself.
Undeclared abilities count as unknown.

## What FORGE does not do

- It never downloads a model, and never changes provider or model by itself.
- It never sends anything to another computer unless `models.allowRemote` is `true`. A hosted service
  may charge you. Such an endpoint must use HTTPS. For a server in your own network that has none, such
  as Ollama, use an SSH tunnel: `ssh -L 11435:127.0.0.1:11434 server`, and the address
  `http://127.0.0.1:11435`.
- It never accepts a key in a configuration file. `models.apiKey` takes a reference, such as
  `env:API_KEY`, `file:./key.txt` or, on macOS, `keychain:service/account`.

## Use a provider

<!-- example: models.ts -->
```ts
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
```
<!-- /example -->

`stream` yields text, reasoning and tool calls as they arrive. `complete` collects them. An
interrupted stream is an error and never a short answer.

**Models that think.** Leave `agent.reasoning` and `chat.reasoning` unset, unless you tried the model.
Some models, `qwen3:4b` among them, think even when told not to, and the thoughts then end up in the
answer. Thoughts count towards `maxOutputTokens`.

Run the live tests with a model you have:

```sh
FORGE_OLLAMA_MODEL=qwen3:4b node scripts/test.mjs models --live
```
