import type { Capability } from '@forge-foundation/core';
import { toolsCapability, type ToolDefinition, type ToolGateway } from '@forge-foundation/tools';
import { policy } from '../policy.ts';
import { createTools } from '../tools.ts';
import { inData, projectRoot, type FoundationSettings } from './foundation.ts';

/** What `src/tools.ts` receives. */
export interface ToolSetup {
  projectRoot: string;
  dataDir: string;
}
export type ToolFactory = (setup: ToolSetup) => ToolDefinition[];

export function create(all: FoundationSettings): Capability<ToolGateway> {
  return toolsCapability({ policy, tools: createTools({ projectRoot, dataDir: inData(all) }) });
}
