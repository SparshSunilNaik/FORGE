import { z } from 'zod';

export const ownSettings = {
  agent: z
    .strictObject({
      systemPrompt: z
        .string()
        .default('You are a careful assistant that completes tasks with the tools you are given. Use a tool when you need facts or must change something. When you are done, answer in plain text and say what you did.'),
      /** Most model turns in one run. */
      maxSteps: z.number().int().min(1).max(200).default(12),
      contextTokens: z.number().int().min(1024).default(8192),
      /** Longest turn, thoughts included. It is taken from the context window. */
      maxOutputTokens: z.number().int().min(16).default(3072),
      /** Tell a model that can think to do so, or not to. Unset, the model decides. Some models think anyway, and then false mixes their thoughts into the answer. */
      reasoning: z.boolean().optional(),
      /** The most an agent may ever do, whoever it works for. */
      scope: z.array(z.string()).default(['workspace:*', 'time:read']),
    })
    .prefault({}),
};
