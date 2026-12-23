// Where each capability sits in the assembly. Pure geometry, so that a test can hold it against the registry.
import type { Capability } from './api.ts';

export interface Footprint { x: number; y: number; w: number; d: number; side: 'left' | 'right' }

/** The plan of the assembly, seen from above, is a square with this edge. */
export const EDGE = 6;
/**
 * Seen from above. A block lies over exactly those blocks that it needs, directly or through others,
 * and over no other: the picture cannot show a relation that the registry does not have.
 */
export const PLAN: Record<string, Footprint> = {
  foundation: { x: 0, y: 0, w: 6, d: 6, side: 'left' },
  storage: { x: 0, y: 0, w: 4, d: 4, side: 'left' },
  permissions: { x: 4, y: 0, w: 2, d: 4, side: 'right' },
  http: { x: 0, y: 4, w: 2, d: 2, side: 'left' },
  models: { x: 2, y: 4, w: 2, d: 2, side: 'left' },
  'local-access': { x: 4, y: 4, w: 2, d: 2, side: 'right' },
  backup: { x: 0, y: 2, w: 1, d: 2, side: 'left' },
  audit: { x: 0, y: 0, w: 3, d: 2, side: 'left' },
  jobs: { x: 1, y: 2, w: 2, d: 2, side: 'left' },
  approvals: { x: 3, y: 0, w: 2, d: 2, side: 'right' },
  auth: { x: 3, y: 2, w: 2, d: 2, side: 'right' },
  tools: { x: 2, y: 0, w: 3, d: 2, side: 'right' },
  mcp: { x: 2.5, y: 0.25, w: 2, d: 1.5, side: 'right' },
};

/** Everything a capability rests on, itself not included. */
export function needsOf(catalog: readonly Capability[], id: string): Set<string> {
  const found = new Set<string>(id === 'foundation' ? [] : ['foundation']);
  const visit = (name: string) => {
    for (const next of catalog.find((item) => item.id === name)?.requires ?? []) if (!found.has(next)) visit((found.add(next), next));
  };
  visit(id);
  return found;
}

/** Everything that rests on a capability, itself not included. */
export const usersOf = (catalog: readonly Capability[], id: string) => new Set(catalog.filter((item) => item.id !== id && needsOf(catalog, item.id).has(id)).map((item) => item.id));

/** One above the highest thing it needs. The foundation is 0. */
export function levelOf(catalog: readonly Capability[], id: string): number {
  if (id === 'foundation') return 0;
  const requires = catalog.find((item) => item.id === id)?.requires ?? [];
  return 1 + Math.max(0, ...requires.map((name) => levelOf(catalog, name)));
}

/** The levels, highest first, each with its capabilities. */
export function levels(catalog: readonly Capability[], ids: readonly string[]): Capability[][] {
  const rows: Capability[][] = [];
  for (const item of catalog) if (item.id === 'foundation' || ids.includes(item.id)) (rows[levelOf(catalog, item.id)] ??= []).push(item);
  return rows.filter(Boolean).reverse();
}

export function overlap(a: Footprint, b: Footprint): { x: number; y: number } | undefined {
  const [left, right] = [Math.max(a.x, b.x), Math.min(a.x + a.w, b.x + b.w)];
  const [back, front] = [Math.max(a.y, b.y), Math.min(a.y + a.d, b.y + b.d)];
  return left < right && back < front ? { x: (left + right) / 2, y: (back + front) / 2 } : undefined;
}

export type Point = [number, number];
const ACROSS = 0.866;
const DOWN = 0.4;
/** From the plan, with a height, to the picture. One plan unit is `unit` pixels. */
export const project = (unit: number, x: number, y: number, z: number): Point => [(x - y) * ACROSS * unit, ((x + y) * DOWN - z) * unit];
/** Lays a flat drawing onto a horizontal face. */
export const faceMatrix = (unit: number, x: number, y: number, z: number, scale: number) => {
  const [e, f] = project(unit, x, y, z);
  const [a, b] = [ACROSS * unit * scale, DOWN * unit * scale];
  return `matrix(${[a, b, -a, b, e, f].map((value) => value.toFixed(3)).join(' ')})`;
};

const path = (points: Point[]) => `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`;

export interface Solid { top: string; body: string; /** Where along the body its front corner is, from 0 to 1. */ corner: number; left: Point; right: Point; centre: Point }

/** A block with rounded corners: its top face, and the part of its side that can be seen. */
export function solid(unit: number, { x, y, w, d }: Footprint, z: number, height: number, radius = 0.2, gap = 0.06): Solid {
  const [x0, x1, y0, y1] = [x + gap, x + w - gap, y + gap, y + d - gap];
  const outline: Point[] = [];
  for (const [cx, cy, from] of [[x1 - radius, y1 - radius, 0], [x0 + radius, y1 - radius, 1], [x0 + radius, y0 + radius, 2], [x1 - radius, y0 + radius, 3]] as const) {
    for (let step = 0; step <= 6; step++) {
      const angle = ((from + step / 6) * Math.PI) / 2;
      outline.push(project(unit, cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), z + height));
    }
  }
  let [left, right] = [0, 0];
  outline.forEach(([px], i) => {
    if (px < outline[left]![0]) left = i;
    if (px > outline[right]![0]) right = i;
  });
  // The outline runs from the right-hand side over the front to the left-hand side.
  const front: Point[] = [];
  for (let i = right; ; i = (i + 1) % outline.length) {
    front.push(outline[i]!);
    if (i === left) break;
  }
  const drop = height * unit;
  const [lx, rx] = [outline[left]![0], outline[right]![0]];
  return {
    top: `${path(outline)}Z`,
    body: `${path([...front, ...front.map(([px, py]): Point => [px, py + drop]).reverse()])}Z`,
    corner: (project(unit, x1, y1, z)[0] - lx) / (rx - lx),
    left: outline[left]!, right: outline[right]!, centre: project(unit, x + w / 2, y + d / 2, z + height),
  };
}
