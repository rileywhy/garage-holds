import type { BufferGeometry } from "three";

// Mounting holes found in a hold mesh, so texture can leave them clear.
// Every lab drills its bolts and screws straight up from the flat back
// (tools/hold_mounting.py: shank, optional countersink cone, then the head
// recess out through the top), so each one shows as a round opening in the
// back with a round cavity above it. Working from the mesh alone covers lab
// links, published holds and uploaded STLs the same way.
export interface MountingHole {
  x: number;
  y: number;
  // The widest the hole gets: the head recess, or the shank if it has none.
  radius: number;
}

const ON_BACK = 0.05; // mm above the lowest Z that still counts as the back
const MAX_OPENING = 15; // mm: anything wider is not a fastener
const PROBE = 40; // mm around a hole's axis that the probe looks at
const STEP = 0.25; // mm between probe slices
const RAYS = 16;

type Point = [number, number, number];

export function findMountingHoles(geometry: BufferGeometry): MountingHole[] {
  const triangles = readTriangles(geometry);
  if (!triangles.length) return [];
  let back = Infinity;
  for (const t of triangles) for (const p of t) back = Math.min(back, p[2]);
  const flat = triangles.filter((t) => t.every((p) => p[2] - back < ON_BACK));
  const holes: MountingHole[] = [];
  for (const loop of boundaryLoops(flat)) {
    const opening = roundOpening(loop);
    if (!opening || coveredBy(flat, opening.x, opening.y)) continue;
    const radius = cavityRadius(triangles, opening.x, opening.y, back);
    holes.push({ ...opening, radius: Math.max(opening.radius, radius) });
  }
  return holes;
}

// How much of the relief a point keeps: none inside a hole's column, rising
// smoothly to full over `fade` mm outside it. The recess runs straight out
// through the top, so no other surface lies inside that column.
export function holeClearance(
  holes: MountingHole[],
  x: number,
  y: number,
  fade: number,
) {
  let keep = 1;
  for (const hole of holes) {
    const t = (Math.hypot(x - hole.x, y - hole.y) - hole.radius) / fade;
    if (t <= 0) return 0;
    if (t < 1) keep *= t * t * (3 - 2 * t);
  }
  return keep;
}

function readTriangles(geometry: BufferGeometry): Point[][] {
  const positions = geometry.getAttribute("position");
  if (!positions) return [];
  const index = geometry.getIndex();
  const count = index?.count ?? positions.count;
  const point = (i: number): Point => {
    const v = index ? index.getX(i) : i;
    return [positions.getX(v), positions.getY(v), positions.getZ(v)];
  };
  const triangles: Point[][] = [];
  for (let i = 0; i + 2 < count; i += 3)
    triangles.push([point(i), point(i + 1), point(i + 2)]);
  return triangles;
}

// The edges of the back face that only one back triangle uses, chained into
// loops: the outline of the footprint and one loop per opening.
function boundaryLoops(flat: Point[][]) {
  // Rounded to the micron; a template literal prints -0 as 0, so a point
  // on an axis keys the same from either side.
  const key = (p: Point) =>
    `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
  const points = new Map<string, Point>();
  const uses = new Map<string, number>();
  for (const t of flat)
    for (let i = 0; i < 3; i++) {
      const a = key(t[i]),
        b = key(t[(i + 1) % 3]);
      if (a === b) continue;
      points.set(a, t[i]);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      uses.set(edge, (uses.get(edge) ?? 0) + 1);
    }
  const next = new Map<string, string[]>();
  for (const [edge, count] of uses) {
    if (count !== 1) continue;
    const [a, b] = edge.split("|");
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  const seen = new Set<string>();
  const loops: Point[][] = [];
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: Point[] = [];
    let current: string | undefined = start;
    while (current && !seen.has(current)) {
      seen.add(current);
      loop.push(points.get(current)!);
      current = next.get(current)!.find((n) => !seen.has(n));
    }
    loops.push(loop);
  }
  return loops;
}

function roundOpening(loop: Point[]) {
  if (loop.length < 8) return null;
  let x = 0,
    y = 0;
  for (const p of loop) {
    x += p[0] / loop.length;
    y += p[1] / loop.length;
  }
  const radii = loop.map((p) => Math.hypot(p[0] - x, p[1] - y));
  const radius = radii.reduce((sum, r) => sum + r, 0) / radii.length;
  const spread = Math.max(...radii) - Math.min(...radii);
  if (radius > MAX_OPENING || spread > 0.1 * radius + 0.05) return null;
  return { x, y, radius };
}

// The footprint's own outline can be round too; an opening has no back
// under its centre.
function coveredBy(flat: Point[][], x: number, y: number) {
  return flat.some(([a, b, c]) => {
    const d1 = side(x, y, a, b),
      d2 = side(x, y, b, c),
      d3 = side(x, y, c, a);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
  });
}
const side = (x: number, y: number, a: Point, b: Point) =>
  (x - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (y - b[1]);

// Climbs the axis slice by slice while the cavity around it stays round,
// and returns its widest radius. Past the rim the rays reach the outside of
// the hold at uneven distances, or nothing at all, and the climb stops.
function cavityRadius(
  triangles: Point[][],
  x: number,
  y: number,
  back: number,
) {
  const near = triangles.filter((t) =>
    t.some((p) => Math.hypot(p[0] - x, p[1] - y) < PROBE),
  );
  let top = back;
  for (const t of near) for (const p of t) top = Math.max(top, p[2]);
  const levels = Math.ceil((top - back) / STEP);
  const buckets: Point[][][] = Array.from({ length: levels + 1 }, () => []);
  for (const t of near) {
    const low = Math.min(t[0][2], t[1][2], t[2][2]);
    const high = Math.max(t[0][2], t[1][2], t[2][2]);
    // Generous at both ends: a triangle starting right on a slice must not
    // drop out of it to rounding.
    const first = Math.max(0, Math.floor((low - back) / STEP));
    const last = Math.min(levels, Math.ceil((high - back) / STEP));
    for (let i = first; i <= last; i++) buckets[i].push(t);
  }
  let widest = 0;
  for (let level = 1; level <= levels; level++) {
    const z = back + level * STEP + 1e-4;
    const segments: [number, number, number, number][] = [];
    for (const t of buckets[level]) {
      const crossing: [number, number][] = [];
      for (let i = 0; i < 3; i++) {
        const a = t[i],
          b = t[(i + 1) % 3];
        if (a[2] < z === b[2] < z) continue;
        const s = (z - a[2]) / (b[2] - a[2]);
        crossing.push([
          a[0] + s * (b[0] - a[0]) - x,
          a[1] + s * (b[1] - a[1]) - y,
        ]);
      }
      if (crossing.length === 2)
        segments.push([...crossing[0], ...crossing[1]]);
    }
    const hits: number[] = [];
    for (let r = 0; r < RAYS; r++) {
      // Half a step off the axes, where meshes tend to put their vertices.
      const angle = ((r + 0.5) / RAYS) * 2 * Math.PI;
      const hit = rayHit(segments, Math.cos(angle), Math.sin(angle));
      if (hit === Infinity) break;
      hits.push(hit);
    }
    const mean = hits.reduce((sum, h) => sum + h, 0) / hits.length;
    const round =
      hits.length === RAYS &&
      Math.max(...hits) - Math.min(...hits) <= 0.08 * mean + 0.15;
    if (!round) {
      if (widest) break;
      continue;
    }
    widest = Math.max(widest, Math.max(...hits));
  }
  return widest;
}

function rayHit(
  segments: [number, number, number, number][],
  dx: number,
  dy: number,
) {
  let nearest = Infinity;
  for (const [ax, ay, bx, by] of segments) {
    const ex = bx - ax,
      ey = by - ay;
    const denominator = dx * ey - dy * ex;
    if (Math.abs(denominator) < 1e-12) continue;
    const distance = (ax * ey - ay * ex) / denominator;
    const along = (ax * dy - ay * dx) / denominator;
    // A little past each end, so a ray through a shared vertex hits.
    if (distance > 0 && along >= -1e-6 && along <= 1 + 1e-6)
      nearest = Math.min(nearest, distance);
  }
  return nearest;
}
