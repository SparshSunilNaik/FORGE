import { capabilityKey, createApp, defineCapability } from '@forge-foundation/core';

interface Greeter {
  greet(name: string): string;
}

/** The key carries the type, so `app.get(Greeting)` returns a Greeter. */
export const Greeting = capabilityKey<Greeter>('greeting');

export const greeting = (options: { word: string }) =>
  defineCapability({
    key: Greeting,
    version: '1.0.0',
    description: 'Greets people',
    // Get other services from the context, and list them in `requires` so that they start first.
    setup: ({ logger }) => ({
      greet: (name) => {
        logger.debug('Greeting', { name });
        return `${options.word}, ${name}`;
      },
    }),
    start: () => console.log('started'),
    stop: () => console.log('stopped'),
    health: () => ({ status: 'ok' }),
  });

const app = createApp({ name: 'example', version: '1.0.0', capabilities: [greeting({ word: 'Hello' })] });
await app.start();
console.log(app.get(Greeting).greet('Ann'));
await app.stop();

// Output:
// started
// Hello, Ann
// stopped
