import raw from '../data/forge.json' with { type: 'json' };

export interface Guide { plain: string; usefulFor: string[]; skipWhen: string; technical: string }
export interface Capability {
  id: string; title: string; description: string; guide: Guide; requires: string[]; migrations: boolean; brings: string[]; packages: string[];
  files: Array<{ path: string; owner: 'forge' | 'you' }>; settings: Array<{ path: string; allowed: string; default: unknown; description?: string }>; blueprints: string[]; face: string;
}
export interface Blueprint {
  id: string; title: string; description: string; version: string; capabilities: string[]; chosen: string[];
  guide: { plain: string; forWhom: string; usefulFor: string[]; needs: string[]; notIncluded: string[] };
  files: Array<{ path: string; owner: 'forge' | 'you'; bytes: number; from: { kind: string; id: string } }>; scripts: Record<string, string>;
}
export interface Package { id: string; name: string; description: string; requires: string[]; external: string[]; shipped: boolean; exports: Array<{ name: string; kind: string; purpose: string }> }
export interface Release { tag: string; version: string; date: string; node: string; archive: string; sha256: string; bytes: number; commit: string }

/** The facts of the published release. `website/data.mjs` wrote them. */
export const { release, blueprints, capabilities, packages, commands } = raw as unknown as { release: Release; blueprints: Blueprint[]; capabilities: Capability[]; packages: Package[]; commands: Array<{ name: string; purpose: string }> };
