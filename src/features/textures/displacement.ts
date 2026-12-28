import {
  BufferGeometry,
  Float32BufferAttribute,
  type BufferAttribute,
} from "three";
import { type HeightMap, sampleHeight } from "./height-map";
import { type MountingHole, holeClearance } from "./mounting-holes";
import { type PaintMask, sampleCoverage } from "./paint-mask";
import { clamp01, smooth } from "./rock-patterns";

export interface ReliefSettings {
  tileMm: number;
  depthMm: number;
  direction: 1 | -1;
  baseline: number;
  offsetX?: number;
  offsetY?: number;
  mask?: PaintMask | null;
  // Bolt and screw holes to leave smooth, so heads still seat flat.
  holes?: MountingHole[];
}

const TRIANGLE_BUDGET = 500_000;

// Split every edge longer than edgeMm at its midpoint, and the halves again,
// until none is. Whether an edge is split depends on that edge alone, so the
// two triangles either side of it always agree and displacement cannot open
// cracks where they meet. Going by edge, not by triangle, spends the budget
// where the surface is coarse: a plain block with a few finely cut screw
// holes still gets the detail on its big flat faces.
export function refineSurface(
  source: BufferGeometry,
  edgeMm = 1.6,
  triangleBudget = TRIANGLE_BUDGET,
) {
  const positions = source.getAttribute("position");
  const indices = source.getIndex();
  const count = indices?.count ?? positions.count;
  const corners = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    const vertex = indices?.getX(i) ?? i;
    corners[3 * i] = positions.getX(vertex);
    corners[3 * i + 1] = positions.getY(vertex);
    corners[3 * i + 2] = positions.getZ(vertex);
  }
  // A mesh split to an edge length ends up with triangles of about a third
  // of its square. Start from the shortest edge the budget has room for, and
  // allow longer ones until it all fits.
  const room = triangleBudget - count / 3;
  let limit =
    room > 0
      ? Math.max(edgeMm, Math.sqrt((3 * surfaceArea(corners)) / triangleBudget))
      : Infinity;
  let vertices = splitEdges(corners, limit, triangleBudget);
  for (let step = 1.15; !vertices; step *= 1.15) {
    limit *= step;
    vertices = splitEdges(corners, limit, triangleBudget);
  }
  const surface = new BufferGeometry();
  surface.setAttribute("position", new Float32BufferAttribute(vertices, 3));
  surface.computeBoundingBox();
  return surface;
}

function surfaceArea(corners: Float64Array) {
  let area = 0;
  for (let i = 0; i < corners.length; i += 9) {
    const [ax, ay, az] = [corners[i], corners[i + 1], corners[i + 2]];
    const ux = corners[i + 3] - ax,
      uy = corners[i + 4] - ay,
      uz = corners[i + 5] - az;
    const vx = corners[i + 6] - ax,
      vy = corners[i + 7] - ay,
      vz = corners[i + 8] - az;
    area +=
      Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return area;
}

type Corner = [number, number, number];

// The triangles with no edge over the limit, or null once there are more of
// them than the budget. An infinite limit splits nothing.
function splitEdges(corners: Float64Array, limit: number, budget: number) {
  if (limit === Infinity) return Float32Array.from(corners);
  const longest = limit * limit;
  const vertices = new Float32Array(budget * 9);
  let end = 0;
  const long = (a: Corner, b: Corner) =>
    (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > longest;
  function split(a: Corner, b: Corner, c: Corner): boolean {
    const [ab, bc, ca] = [long(a, b), long(b, c), long(c, a)];
    const marked = Number(ab) + Number(bc) + Number(ca);
    if (!marked) {
      if (end === vertices.length) return false;
      vertices.set(a, end);
      vertices.set(b, end + 3);
      vertices.set(c, end + 6);
      end += 9;
      return true;
    }
    if (marked === 3) {
      const [p, q, r] = [midpoint(a, b), midpoint(b, c), midpoint(c, a)];
      return (
        split(a, p, r) && split(p, b, q) && split(r, q, c) && split(p, q, r)
      );
    }
    // Turned so the long edge, or the short one of three, is a to b.
    if (marked === 1) {
      if (bc) return split(b, c, a);
      if (ca) return split(c, a, b);
      const p = midpoint(a, b);
      return split(a, p, c) && split(p, b, c);
    }
    if (!bc) return split(b, c, a);
    if (!ca) return split(c, a, b);
    const [q, r] = [midpoint(b, c), midpoint(c, a)];
    return split(a, b, q) && split(a, q, r) && split(r, q, c);
  }
  for (let i = 0; i < corners.length; i += 9) {
    const corner = (at: number): Corner => [
      corners[i + at],
      corners[i + at + 1],
      corners[i + at + 2],
    ];
    if (!split(corner(0), corner(3), corner(6))) return null;
  }
  return vertices.slice(0, end);
}

const midpoint = (a: Corner, b: Corner): Corner => [
  (a[0] + b[0]) / 2,
  (a[1] + b[1]) / 2,
  (a[2] + b[2]) / 2,
];

// Input is in millimetres, with the back at the lowest Z. Image rows run
// down, so +Y on the hold reads up the PNG. Planar projection
// moves Z only and fades from the back and around mounting holes, so it
// also works on triangle soup.
export function displaceSurface(
  surface: BufferGeometry,
  tile: HeightMap,
  settings: ReliefSettings,
) {
  const result = surface.clone();
  result.computeBoundingBox();
  const back = result.boundingBox!.min.z;
  // Extend the fade for deep relief so vertical displacement cannot fold
  // back on itself as the surface approaches the protected mounting plane.
  const fadeDistance = Math.max(4, 1.6 * settings.depthMm);
  const holeFade = Math.max(1.5, settings.depthMm);
  const points = result.getAttribute("position") as BufferAttribute;
  for (let i = 0; i < points.count; i++) {
    const z = points.getZ(i);
    const fade = smooth(clamp01((z - back - 1) / fadeDistance));
    if (!fade) continue;
    const x = points.getX(i),
      y = points.getY(i);
    const coverage =
      (settings.mask ? sampleCoverage(settings.mask, x, y) : 1) *
      (settings.holes?.length
        ? holeClearance(settings.holes, x, y, holeFade, z - back)
        : 1);
    if (!coverage) continue;
    const height =
      sampleHeight(
        tile,
        (x + (settings.offsetX ?? 0)) / settings.tileMm,
        (-y + (settings.offsetY ?? 0)) / settings.tileMm,
      ) - settings.baseline;
    points.setZ(
      i,
      z + settings.depthMm * settings.direction * height * fade * coverage,
    );
  }
  result.computeVertexNormals();
  result.computeBoundingBox();
  return result;
}
