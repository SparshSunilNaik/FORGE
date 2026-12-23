export interface Mesh { data: Float32Array; index: Uint16Array }

const BEVEL = 0.05;

/** A block with round corners and bevelled edges. Its lid is at height 0, and it hangs down from there. */
export function block(halfWidth: number, halfDepth: number, height: number, corner: number): Mesh {
  const outline: Array<{ cx: number; cz: number; nx: number; nz: number }> = [];
  for (const [sx, sz, from] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]] as const) {
    for (let step = 0; step <= 9; step++) {
      const angle = ((from + step / 9) * Math.PI) / 2;
      outline.push({ cx: sx * (halfWidth - corner), cz: sz * (halfDepth - corner), nx: Math.cos(angle), nz: Math.sin(angle) });
    }
  }
  const rings: Array<{ inset: number; y: number; out: number; up: number }> = [];
  for (let step = 0; step <= 5; step++) {
    const angle = ((step / 5) * Math.PI) / 2;
    rings.push({ inset: BEVEL * (1 - Math.sin(angle)), y: -BEVEL * (1 - Math.cos(angle)), out: Math.sin(angle), up: Math.cos(angle) });
  }
  for (const ring of rings.slice().reverse()) rings.push({ inset: ring.inset, y: -height - ring.y, out: ring.out, up: -ring.up });

  const data: number[] = [];
  const index: number[] = [];
  const n = outline.length;
  for (const ring of rings) for (const { cx, cz, nx, nz } of outline) data.push(cx + nx * (corner - ring.inset), ring.y, cz + nz * (corner - ring.inset), nx * ring.out, ring.up, nz * ring.out);
  for (let ring = 0; ring < rings.length - 1; ring++) for (let i = 0; i < n; i++) {
    const [a, b] = [ring * n + i, ring * n + ((i + 1) % n)];
    index.push(a, b, a + n, b, b + n, a + n);
  }
  const last = (rings.length - 1) * n;
  for (let i = 1; i < n - 1; i++) index.push(0, i + 1, i, last, last + i, last + i + 1);
  return { data: new Float32Array(data), index: new Uint16Array(index) };
}

/** An upright rod of height 1, with a collar at each end. The renderer stretches it. */
export function rod(radius: number): Mesh {
  const data: number[] = [];
  const index: number[] = [];
  const n = 14;
  for (let i = 0; i < n; i++) {
    const [x, z] = [Math.cos((i / n) * 2 * Math.PI), Math.sin((i / n) * 2 * Math.PI)];
    data.push(x * radius, 0, z * radius, x, 0, z, x * radius, 1, z * radius, x, 0, z);
    const [a, b] = [i * 2, ((i + 1) % n) * 2];
    index.push(a, a + 1, b, b, a + 1, b + 1);
  }
  return { data: new Float32Array(data), index: new Uint16Array(index) };
}

/** The outline of a block's lid, with the distance along it for dashes. */
export function outline(halfWidth: number, halfDepth: number, corner: number): Float32Array {
  const points: number[] = [];
  let [along, px, pz] = [0, NaN, NaN];
  for (const [sx, sz, from] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3], [1, 1, 0]] as const) {
    for (let step = 0; step <= (points.length && from === 0 ? 0 : 9); step++) {
      const angle = ((from + step / 9) * Math.PI) / 2;
      const [x, z] = [sx * (halfWidth - corner) + corner * Math.cos(angle), sz * (halfDepth - corner) + corner * Math.sin(angle)];
      if (!Number.isNaN(px)) along += Math.hypot(x - px, z - pz);
      points.push(x, 0, z, along);
      [px, pz] = [x, z];
    }
  }
  return new Float32Array(points);
}
