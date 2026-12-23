import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceTools } from '@forge-foundation/tools';
import type { ToolFactory } from './forge/tools.ts';

/** Your tools. High-risk tools wait for approval unless you say otherwise. */
export const createTools: ToolFactory = ({ dataDir }) => {
  const root = join(dataDir, 'workspace');
  mkdirSync(root, { recursive: true });
  return [...workspaceTools({ root })];
};
