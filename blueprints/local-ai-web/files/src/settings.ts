import { z } from 'zod';

export const ownSettings = {
  chat: z
    .strictObject({
      systemPrompt: z.string().default('You are a helpful assistant. Answer clearly and briefly.'),
      /** Context window to ask for. More needs more memory. Limited by what the model supports. */
      contextTokens: z.number().int().min(1024).default(8192),
      /** Longest answer. It is taken from the context window. */
      maxOutputTokens: z.number().int().min(16).default(2048),
      /** Let models that can think do so. Slower, and often better. */
      reasoning: z.boolean().default(false),
    })
    .prefault({}),
};
