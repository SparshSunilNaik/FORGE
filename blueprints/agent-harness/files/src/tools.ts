import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { defineTool, workspaceTools, type ToolDefinition } from '@forge-foundation/tools';
import { z } from 'zod';
import type { ToolFactory } from './forge/tools.ts';

/** A small example of a tool. Copy it to write your own. */
const now = defineTool({
  id: 'time.now',
  description: 'The current date and time in UTC and in the local time zone of this computer.',
  input: z.strictObject({}),
  output: z.strictObject({ utc: z.string(), local: z.string(), timeZone: z.string() }),
  permissions: ['time:read'],
  risk: 'low',
  timeoutMs: 1_000,
  cancellable: true,
  audit: { args: 'redacted', result: 'none' },
  execute: async () => {
    const date = new Date();
    return { utc: date.toISOString(), local: date.toLocaleString('en-GB'), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  },
});

/**
 * The tools an agent can use. File tools only reach `data/workspace`. Writing a file is high
 * risk, so it waits for approval.
 */
export const createTools: ToolFactory = ({ dataDir }) => {
  const root = join(dataDir, 'workspace');
  mkdirSync(root, { recursive: true });
  return [...workspaceTools({ root }), now] as ToolDefinition[];
};
