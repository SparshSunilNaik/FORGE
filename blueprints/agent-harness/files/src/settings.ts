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
      maxOutputTokens: z.number().int().min(16).default(1024),
      reasoning: z.boolean().default(false),
      /** The most an agent may ever do, whoever it works for. */
      scope: z.array(z.string()).default(['workspace:*', 'time:read']),
    })
    .prefault({}),
};
