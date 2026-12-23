import { z } from 'zod';

export const ownSettings = {
  chat: z
    .strictObject({
      systemPrompt: z.string().default('You are a helpful assistant. Answer clearly and briefly.'),
      /** Context window to ask for. More needs more memory. Limited by what the model supports. */
      contextTokens: z.number().int().min(1024).default(8192),
      /** Longest answer, thoughts included. It is taken from the context window. */
      maxOutputTokens: z.number().int().min(16).default(3072),
      /** Tell a model that can think to do so, or not to. Unset, the model decides. Some models think anyway, and then false mixes their thoughts into the answer. */
      reasoning: z.boolean().optional(),
    })
    .prefault({}),
};
