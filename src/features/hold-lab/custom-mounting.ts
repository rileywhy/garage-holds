// Custom mounting: holes the maker places by hand. The generator reads one
// setting, custom_holes, as "s,-40.5,8,6;b,0,-10,12": per hole its kind
// (s: countersunk screw, b: bolt), x and y on the wall and the seat depth,
// in mm (see tools/custom_mounting.py). Empty means the lab fits its own.
import type { Parameters, Preview } from "./api";

export const CUSTOM_HOLES = "custom_holes";
export const MAX_CUSTOM_HOLES = 12;
// The least depth a hole may have: the generator raises anything lower
// (MIN_SEAT in tools/custom_mounting.py).
export const MIN_HOLE_SEAT = 2;

export interface CustomHole {
  bolt: boolean;
  x: number;
  y: number;
  seat: number;
}

// Settings that only steer the automatic layout, hidden while holes are
// placed by hand.
export const AUTOMATIC_ONLY = new Set([
  "screw_count",
  "screw_spacing",
  "screw_arc",
  "seat_depth",
]);

export function customMountingOn(parameters: Parameters) {
  return (
    typeof parameters[CUSTOM_HOLES] === "string" &&
    parameters[CUSTOM_HOLES] !== ""
  );
}

// Unreadable entries are dropped rather than refused: the generator is the
// one that validates, and says which hole is wrong.
export function parseHoles(text: unknown): CustomHole[] {
  if (typeof text !== "string" || !text) return [];
  return text
    .split(";")
    .map((item) => item.split(","))
    .filter((f) => f.length === 4 && (f[0] === "s" || f[0] === "b"))
    .map(([kind, x, y, seat]) => ({
      bolt: kind === "b",
      x: Number(x),
      y: Number(y),
      seat: Number(seat),
    }))
    .filter((h) => [h.x, h.y, h.seat].every(Number.isFinite));
}

const tenth = (value: number) => {
  const rounded = Math.round(value * 10) / 10;
  return String(rounded === 0 ? 0 : rounded);
};

export function formatHoles(holes: CustomHole[]): string {
  return holes
    .map(
      (h) =>
        `${h.bolt ? "b" : "s"},${tenth(h.x)},${tenth(h.y)},${tenth(h.seat)}`,
    )
    .join(";");
}

// Switching custom placement on starts from the holes on screen, so moving
// the automatic layout is one drag away. With nothing drilled yet, one
// screw in the middle of the back.
export function seedHoles(
  preview: Pick<Preview, "screws" | "bolts" | "vertices"> | null,
  parameters: Parameters,
): CustomHole[] {
  const seat = Math.max(MIN_HOLE_SEAT, Number(parameters.seat_depth) || 6);
  const holes = [
    ...(preview?.bolts ?? []).map(([x, y]) => ({ bolt: true, x, y, seat })),
    ...(preview?.screws ?? []).map(([x, y]) => ({ bolt: false, x, y, seat })),
  ];
  if (holes.length) return holes;
  const box = preview ? footprintBox(preview.vertices) : null;
  return [
    {
      bolt: false,
      x: box ? (box.minX + box.maxX) / 2 : 0,
      y: box ? (box.minY + box.maxY) / 2 : 0,
      seat,
    },
  ];
}

export function footprintBox(vertices: number[][]) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    maxZ = 0;
  for (const [x, y, z] of vertices) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minY, maxY, maxZ };
}

export function holeDiameters(parameters: Parameters, hole: CustomHole) {
  return hole.bolt
    ? {
        shank: Number(parameters.bolt_diameter) || 10,
        head: Number(parameters.bolt_head_diameter) || 20,
      }
    : {
        shank: Number(parameters.shank_diameter) || 5,
        head: Number(parameters.head_diameter) || 10,
      };
}

// Whether (x, y) lies on the hold's flat back, the only place a hole may
// start: on one of the triangles lying on the wall. A mesh with none
// (nothing to tell by) lets the generator decide. The preview is already
// drilled, so the back has a gap where each placed hole comes through;
// those openings (centre and radius) count as back too, or a hole nudged
// less than its own width would land in its own gap and snap back.
const ON_WALL = 0.25; // mm off the back that still counts as on it
export interface Opening {
  x: number;
  y: number;
  r: number;
}
export function openings(
  parameters: Parameters,
  holes: CustomHole[],
): Opening[] {
  return holes.map((hole) => ({
    x: hole.x,
    y: hole.y,
    r: holeDiameters(parameters, hole).shank / 2 + ON_WALL,
  }));
}
export function onBack(
  preview: Pick<Preview, "vertices" | "faces">,
  x: number,
  y: number,
  drilled: Opening[] = [],
) {
  if (drilled.some((o) => Math.hypot(o.x - x, o.y - y) <= o.r)) return true;
  const v = preview.vertices;
  let wall = Infinity;
  for (const vertex of v) wall = Math.min(wall, vertex[2]);
  let anyBack = false;
  for (const [i, j, k] of preview.faces) {
    const a = v[i],
      b = v[j],
      c = v[k];
    if (Math.max(a[2], b[2], c[2]) > wall + ON_WALL) continue;
    anyBack = true;
    const d1 = (x - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (y - b[1]);
    const d2 = (x - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (y - c[1]);
    const d3 = (x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1]);
    const negative = d1 < 0 || d2 < 0 || d3 < 0;
    const positive = d1 > 0 || d2 > 0 || d3 > 0;
    if (!(negative && positive)) return true;
  }
  return !anyBack;
}
