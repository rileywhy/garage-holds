import type { BufferGeometry } from "three";

// Mounting holes found in a hold mesh, so texture can leave them clear.
// Every lab drills its bolts and screws up from the flat back
// (tools/hold_mounting.py: shank, optional countersink cone, then the head
// recess on out of the hold), so each one shows as an opening in the back
// with a round cavity along its axis. Most go straight up and show a round
// opening; a screw placed by hand may lean, like a pocket hole, and then its
// opening is an ellipse stretched the way it leans. Working from the mesh
// alone covers lab links, published holds and uploaded STLs the same way.
export interface MountingHole {
  x: number;
  y: number;
  // The widest the hole gets: the head recess, or the shank if it has none.
  radius: number;
  // The unit direction from the back out along the hole, for one that
  // leans; absent for a straight one.
  axis?: Axis;
}

const ON_BACK = 0.05; // mm above the lowest Z that still counts as the back
// The back of an uploaded STL is often a little off level, and a tilt of a
// fraction of a degree lifts the far side of a big hold more than ON_BACK.
// So the mesh is first turned to lie on its back (the plane of the flat
// faces at its lowest point, up to MAX_TILT off level), and the back is the
// faces then lying flat within BACK_BAND of it.
const MAX_TILT = Math.cos((5 * Math.PI) / 180);
const BACK_BAND = 0.1;
const FLAT = Math.cos((2 * Math.PI) / 180);
// The widest a fastener's shank hole is (radius, mm): an M12 bolt's
// clearance with room to spare. A wider opening is a finger hole or other
// shape, not a fastener.
const MAX_OPENING = 8;
// The widest a head recess is: no more than this many times its shank
// hole, nor more than MAX_RECESS mm. Past that the probe is reading the
// hold's own shape (a dish the recess opens into), not the recess.
const RECESS_RATIO = 2.5;
const MAX_RECESS = 15;
// The fewest sides an opening may have: a coarse STL can cut a screw hole
// as a hexagon, and a hex nut's pocket is one.
const MIN_SIDES = 6;
const PROBE = 40; // mm around a hole's axis that the probe looks at
const STEP = 0.25; // mm between probe slices
const RAYS = 16;
// Between two slices, growth up to STILL is a wall running straight (mesh
// noise); more than WIDENING is the cavity widening.
const STILL = 0.05;
const WIDENING = 0.1;
// An opening this much longer than it is wide is a leaning hole's
// (the labs let a screw lean 10° or more: 1.5% longer).
const LEANING = 1.008;

type Point = [number, number, number];
type Axis = { x: number; y: number; z: number };

export function findMountingHoles(geometry: BufferGeometry): MountingHole[] {
  const read = readTriangles(geometry);
  if (!read.length) return [];
  const { triangles, onWall, outward } = levelled(read);
  let back = Infinity;
  for (const t of triangles) for (const p of t) back = Math.min(back, p[2]);
  const flat = triangles.filter(
    (t) => t.every((p) => p[2] - back < BACK_BAND) && facesStraightDown(t),
  );
  const holes: MountingHole[] = [];
  for (const loop of boundaryLoops(flat)) {
    const round = roundOpening(loop);
    const oval = ovalOpening(loop);
    const at = round ?? oval;
    if (!at || coveredBy(flat, at.x, at.y)) continue;
    // A coarse hole's facets put the rays at uneven distances: allow for
    // them, as much as a polygon of its sides is out of round.
    const facets = loop.length < 32 ? 1 - Math.cos(Math.PI / loop.length) : 0;
    const limits = {
      facets,
      cap: Math.min(MAX_RECESS, RECESS_RATIO * at.radius),
    };
    // A slightly oval opening may be a straight hole roughly cut or one
    // that leans a little: whichever way the cavity runs wider is right.
    const leaning = oval && leaningHole(triangles, oval, back, limits);
    const straight =
      round && !closedOver(triangles, round.x, round.y, back)
        ? Math.max(
            round.radius,
            cavityRadius(triangles, round.x, round.y, back, limits),
          )
        : 0;
    if (leaning && leaning.radius > straight + WIDENING)
      holes.push({
        ...onWall(oval.x, oval.y),
        radius: leaning.radius,
        axis: outward(leaning.axis),
      });
    else if (straight)
      holes.push({ ...onWall(round!.x, round!.y), radius: straight });
    // Oval, but no round cavity either way along it: keep the texture off
    // the opening itself.
    else if (oval && !round && !closedOver(triangles, oval.x, oval.y, back))
      holes.push({ ...onWall(oval.x, oval.y), radius: oval.long });
  }
  return holes;
}

// The triangles turned so the back lies level at Z = 0, and a way back from
// a point on that back to the mesh's own X and Y. The back's plane is read
// off the flat faces at the lowest point, which is always on the back; a
// mesh whose faces there tilt more than MAX_TILT is left as it is.
function levelled(triangles: Point[][]) {
  let low: Point = triangles[0][0];
  for (const t of triangles) for (const p of t) if (p[2] < low[2]) low = p;
  let nx = 0,
    ny = 0,
    nz = 0;
  for (const t of triangles) {
    if (!t.some((p) => p[0] === low[0] && p[1] === low[1] && p[2] === low[2]))
      continue;
    const n = normal(t);
    const length = Math.hypot(n[0], n[1], n[2]);
    if (!length || Math.abs(n[2]) / length < MAX_TILT) continue;
    // Area-weighted, all turned to face up whichever way they are wound.
    const sign = n[2] < 0 ? -1 : 1;
    nx += sign * n[0];
    ny += sign * n[1];
    nz += sign * n[2];
  }
  const length = Math.hypot(nx, ny, nz);
  const identity = {
    triangles,
    onWall: (x: number, y: number) => ({ x, y }),
    outward: (axis: Axis) => axis,
  };
  if (!length) return identity;
  nx /= length;
  ny /= length;
  nz /= length;
  const run = Math.hypot(nx, ny);
  if (run < 1e-9) return identity;
  // Rodrigues: turn the back's normal onto +Z about the level line across it.
  const kx = ny / run,
    ky = -nx / run;
  const sin = run,
    cos = nz;
  const turn = (p: Point, back = 1): Point => {
    const s = sin * back;
    const dot = kx * p[0] + ky * p[1];
    return [
      p[0] * cos + ky * p[2] * s + kx * dot * (1 - cos),
      p[1] * cos - kx * p[2] * s + ky * dot * (1 - cos),
      p[2] * cos + (kx * p[1] - ky * p[0]) * s,
    ];
  };
  return {
    triangles: triangles.map((t) =>
      t.map((p) => turn([p[0] - low[0], p[1] - low[1], p[2] - low[2]])),
    ),
    onWall: (x: number, y: number) => {
      const [wx, wy] = turn([x, y, 0], -1);
      return { x: wx + low[0], y: wy + low[1] };
    },
    outward: (axis: Axis) => {
      const [x, y, z] = turn([axis.x, axis.y, axis.z], -1);
      return { x, y, z };
    },
  };
}

function normal([a, b, c]: Point[]): Point {
  const ux = b[0] - a[0],
    uy = b[1] - a[1],
    uz = b[2] - a[2];
  const vx = c[0] - a[0],
    vy = c[1] - a[1],
    vz = c[2] - a[2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

// How much of the relief a point keeps: none inside a hole's column, rising
// smoothly to full over `fade` mm outside it. The recess runs straight out
// through the top, so no other surface lies inside that column.
// A leaning hole's column runs along its axis instead; z is the point's
// height off the back.
export function holeClearance(
  holes: MountingHole[],
  x: number,
  y: number,
  fade: number,
  z = 0,
) {
  let keep = 1;
  for (const hole of holes) {
    const t = (offAxis(hole, x, y, z) - hole.radius) / fade;
    if (t <= 0) return 0;
    if (t < 1) keep *= t * t * (3 - 2 * t);
  }
  return keep;
}

function facesStraightDown(t: Point[]) {
  const [nx, ny, nz] = normal(t);
  const length = Math.hypot(nx, ny, nz);
  // A sliver with no area of its own lies in the back if its points do.
  return !length || Math.abs(nz) / length > FLAT;
}

function offAxis(hole: MountingHole, x: number, y: number, z: number) {
  const dx = x - hole.x,
    dy = y - hole.y;
  const a = hole.axis;
  if (!a) return Math.hypot(dx, dy);
  const along = Math.max(0, dx * a.x + dy * a.y + z * a.z);
  return Math.hypot(dx - along * a.x, dy - along * a.y, z - along * a.z);
}

// The triangles in a frame whose origin is (x, y) on the back and whose Z
// runs along axis.
function alongAxis(
  triangles: Point[][],
  x: number,
  y: number,
  back: number,
  axis: Axis,
): Point[][] {
  // Rodrigues: turn axis onto +Z about the horizontal line across it.
  const run = Math.hypot(axis.x, axis.y);
  const kx = axis.y / run,
    ky = -axis.x / run;
  const s = run,
    c = axis.z;
  const turn = (p: Point): Point => {
    const px = p[0] - x,
      py = p[1] - y,
      pz = p[2] - back;
    const dot = kx * px + ky * py;
    const cx = ky * pz,
      cy = -kx * pz,
      cz = kx * py - ky * px;
    return [
      px * c + cx * s + kx * dot * (1 - c),
      py * c + cy * s + ky * dot * (1 - c),
      pz * c + cz * s,
    ];
  };
  return triangles.map((t) => t.map(turn));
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
  if (loop.length < MIN_SIDES) return null;
  let x = 0,
    y = 0;
  for (const p of loop) {
    x += p[0] / loop.length;
    y += p[1] / loop.length;
  }
  // A loop, not Math.max(...radii): a big scan's outline can have more
  // points than a call may take arguments, and that throws.
  let sum = 0,
    least = Infinity,
    most = 0;
  for (const p of loop) {
    const r = Math.hypot(p[0] - x, p[1] - y);
    sum += r;
    least = Math.min(least, r);
    most = Math.max(most, r);
  }
  const radius = sum / loop.length;
  const spread = most - least;
  if (radius > MAX_OPENING || spread > 0.1 * radius + 0.05) return null;
  return { x, y, radius };
}

// Every lab's hole runs open out of the hold. One with plastic somewhere
// above it on its axis is blind (an insert pocket from the back, say):
// texture over it is harmless, and probing past its ceiling would read the
// hold's own outside as the cavity on a round hold, smoothing its top.
function closedOver(triangles: Point[][], x: number, y: number, back: number) {
  return triangles.some((t) => {
    if (Math.max(t[0][2], t[1][2], t[2][2]) - back < ON_BACK) return false;
    const [a, b, c] = t;
    const d1 = side(x, y, a, b),
      d2 = side(x, y, b, c),
      d3 = side(x, y, c, a);
    if ((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))
      return false;
    // Where the axis meets the triangle's plane: above the back, not on a
    // wall standing along the axis.
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2];
    const vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    if (Math.abs(nz) < 1e-9) return false;
    const z = a[2] - (nx * (x - a[0]) + ny * (y - a[1])) / nz;
    return z - back > ON_BACK;
  });
}

// An oval opening's centre, its half-width (radius) and half-length (long)
// with the long side's direction. A circle, or a loop that is neither, is
// null.
function ovalOpening(loop: Point[]) {
  if (loop.length < 8) return null;
  let x = 0,
    y = 0;
  for (const p of loop) {
    x += p[0] / loop.length;
    y += p[1] / loop.length;
  }
  let radius = Infinity,
    long = 0,
    dx = 0,
    dy = 0;
  for (const p of loop) {
    const r = Math.hypot(p[0] - x, p[1] - y);
    radius = Math.min(radius, r);
    if (r <= long) continue;
    long = r;
    dx = (p[0] - x) / r;
    dy = (p[1] - y) / r;
  }
  // No more than a 45° lean's worth (1.41) longer, with room for meshing.
  if (!radius || radius > MAX_OPENING) return null;
  if (long < LEANING * radius || long > 1.5 * radius) return null;
  // Every point must lie on that ellipse, as on a circle every point lies
  // at the radius.
  const tolerance = 0.1 + 0.05 / radius;
  for (const p of loop) {
    const along = (p[0] - x) * dx + (p[1] - y) * dy;
    const across = -(p[0] - x) * dy + (p[1] - y) * dx;
    const r = Math.hypot(along / long, across / radius);
    if (Math.abs(r - 1) > tolerance) return null;
  }
  return { x, y, radius, long, dx, dy };
}

// The oval says how far a hole leans, not which of the two ways along its
// long side. Probe both, each in a frame turned so the axis runs up Z, and
// keep the one with the wider round cavity.
function leaningHole(
  triangles: Point[][],
  oval: NonNullable<ReturnType<typeof ovalOpening>>,
  back: number,
  limits: { facets: number; cap: number },
) {
  const tilt = Math.acos(oval.radius / oval.long);
  let best: { radius: number; axis: Axis } | null = null;
  for (const sign of [1, -1]) {
    const axis = {
      x: sign * Math.sin(tilt) * oval.dx,
      y: sign * Math.sin(tilt) * oval.dy,
      z: Math.cos(tilt),
    };
    const at = { x: oval.x, y: oval.y, radius: 0, axis };
    const near = triangles.filter((t) =>
      t.some((p) => offAxis(at, p[0], p[1], p[2] - back) < PROBE),
    );
    const turned = alongAxis(near, oval.x, oval.y, back, axis);
    if (closedOver(turned, 0, 0, 0)) continue;
    const radius = cavityRadius(turned, 0, 0, 0, limits);
    if (radius && (!best || radius > best.radius)) best = { radius, axis };
  }
  return best;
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
//
// A fastener's cavity widens at most once: a countersink cone or a
// counterbore step up from the shank to the head recess, which then runs
// straight. So once the head recess has run straight, any widening is the
// hold's own shape around it (a round dish the recess opens into, or a
// rounded rim), and the climb stops there; so does a round slice wider
// than `cap`, the most a fastener's recess could be. `facets` loosens
// "round" for a coarse polygon hole.
function cavityRadius(
  triangles: Point[][],
  x: number,
  y: number,
  back: number,
  { facets = 0, cap = MAX_RECESS }: { facets?: number; cap?: number } = {},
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
  // shank, then widening (cone or step), then head (running straight).
  let phase: "shank" | "widening" | "head" = "shank";
  let previous = 0;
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
      Math.max(...hits) - Math.min(...hits) <= (0.08 + facets) * mean + 0.15;
    if (!round) {
      if (widest) break;
      continue;
    }
    const radius = Math.max(...hits);
    if (radius > cap) break;
    if (widest) {
      const grew = radius - previous;
      if (phase === "head" && grew > WIDENING) break;
      if (phase === "shank" && grew > WIDENING) phase = "widening";
      else if (phase === "widening" && grew <= STILL) phase = "head";
    }
    previous = radius;
    widest = Math.max(widest, radius);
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
