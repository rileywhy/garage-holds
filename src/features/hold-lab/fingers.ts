// A finger of about median size drawn to scale on a lab's side profile, as
// a ruler for how many pads a hold takes. It lies over the hold with its tip
// toward the wall, and its three segments drape from where it first touches:
// the hand's side bends down over the front, the tip's side curls down into
// any incut, the way a loaded finger settles onto a hold.
// Sizes are estimates in millimetres: the pads run from the fingertip to the
// first crease, the first crease to the second, and the second to the crease
// at the base of the finger. Thickness is at the tip and each crease.
import type { Kind, Parameters } from "./api";

export const FINGER = {
  pads: [27, 18, 25],
  thickness: [12, 14, 15.5, 16.5],
} as const;

// How far each joint bends, in degrees: the joints flex down and bend back
// only when the hold pushes them up, and no segment hangs past straight
// down. The segment the finger first touches with tips toward the wall at
// most this far to settle onto the hold.
const JOINT_BEND: [number, number][] = [
  [-45, 80],
  [-45, 100],
];
const STEEPEST = 95;
const SETTLE = 35;
// Material less than this far into the finger does not count as in the way,
// and within this distance of its underside counts as touching it.
const SLACK = 0.3;
const TOUCH = 1.5;

// Profile outlines are [y, z] points: y up the wall, z out from it.
type Outline = [number, number][];

export interface FingerPlacement {
  // The height of the finger's underside and how far out its tip sits.
  rest: number;
  tip: number;
}

export interface DrapedFinger {
  // The underside at the tip and each crease, as [y, z], tip first.
  joints: [number, number][];
  // Each segment's droop below level, in degrees.
  angles: number[];
  // How far along the finger it touches the hold, in pads: 1.5 is half way
  // along the second pad.
  pads: number;
}

// Where the finger rests: on the highest point of the hold, or, in a
// pocket, on the lower lip of the opening, which is centred on the hold.
export function fingerRest(
  kind: Kind,
  parts: Outline[],
  parameters: Parameters,
): number {
  const opening = Number(parameters.opening_height);
  if (kind === "pocket" && Number.isFinite(opening)) return -opening / 2;
  return Math.max(...parts.flat().map(([y]) => y));
}

// The finger slides toward the wall until it meets the hold: the tip stops
// at the furthest-out material within the finger's own height, or at the
// wall when nothing is in the way. A millimetre of slack top and bottom
// keeps the surface it rests on from counting as an obstacle.
export function placeFinger(
  parts: Outline[],
  rest: number,
  thickness: number,
): FingerPlacement {
  const low = rest + 1;
  const high = rest + thickness - 1;
  let tip = 0;
  for (const part of parts) {
    part.forEach(([y1, z1], index) => {
      const [y2, z2] = part[(index + 1) % part.length];
      if (Math.max(y1, y2) < low || Math.min(y1, y2) > high) return;
      // The stretch of this edge inside the finger's height.
      const at = (y: number) =>
        y1 === y2 ? z1 : z1 + ((z2 - z1) * (y - y1)) / (y2 - y1);
      const from = Math.max(low, Math.min(y1, y2));
      const to = Math.min(high, Math.max(y1, y2));
      tip = Math.max(tip, at(from), at(to), y1 === y2 ? z2 : 0);
    });
  }
  return { rest, tip };
}

// The outlines as points about a millimetre apart, so a long flat edge
// still meets the finger along its length.
function samples(parts: Outline[]): Outline {
  const points: Outline = [];
  for (const part of parts) {
    part.forEach(([y1, z1], index) => {
      const [y2, z2] = part[(index + 1) % part.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(y2 - y1, z2 - z1)));
      for (let step = 0; step < steps; step += 1) {
        const t = step / steps;
        points.push([y1 + (y2 - y1) * t, z1 + (z2 - z1) * t]);
      }
    });
  }
  return points;
}

// Whether a point is inside the hold, counting crossings of a ray from it
// toward the wall: an odd count is inside.
function inside(parts: Outline[], [y, z]: [number, number]) {
  let crossings = 0;
  for (const part of parts)
    part.forEach(([y1, z1], index) => {
      const [y2, z2] = part[(index + 1) % part.length];
      if (y1 > y === y2 > y) return;
      if (z1 + ((z2 - z1) * (y - y1)) / (y2 - y1) < z) crossings += 1;
    });
  return crossings % 2 === 1;
}

// A point's place in a segment's frame: how far along it, and how far up
// into the finger from its underside.
export function frame(
  [y, z]: [number, number],
  [fromY, fromZ]: [number, number],
  degrees: number,
) {
  const angle = (degrees * Math.PI) / 180;
  const dz = z - fromZ;
  const dy = y - fromY;
  return {
    along: dz * Math.cos(angle) - dy * Math.sin(angle),
    into: dz * Math.sin(angle) + dy * Math.cos(angle),
  };
}

function ahead([y, z]: [number, number], degrees: number, length: number) {
  const angle = (degrees * Math.PI) / 180;
  return [y - length * Math.sin(angle), z + length * Math.cos(angle)] as [
    number,
    number,
  ];
}

// The point `height` up into the finger from its underside.
function up(point: [number, number], degrees: number, height: number) {
  const angle = (degrees * Math.PI) / 180;
  return [
    point[0] + height * Math.cos(angle),
    point[1] + height * Math.sin(angle),
  ] as [number, number];
}

// Lay the finger on the hold. It starts level at the resting height with
// its tip where `placeFinger` stops it, and touches the hold first at the
// anchor (pulled in so the finger reaches it). When that is the fingertip's
// segment it tips toward the wall until its tip side meets the hold, as on
// an incut edge; otherwise it stays level. The segments past it droop
// over the front, and the ones before it curl down toward the wall, each as
// far as its joint allows without cutting into the hold or the wall.
export function drapeFinger(
  parts: Outline[],
  placement: FingerPlacement,
): DrapedFinger {
  const points = samples(parts);
  const lengths = FINGER.pads;
  const starts = lengths.map((_, index) =>
    lengths.slice(0, index).reduce((sum, length) => sum + length, 0),
  );
  const total = starts[2] + lengths[2];
  let anchorZ = Infinity;
  for (const [y, z] of points)
    if (Math.abs(y - placement.rest) <= TOUCH && z >= placement.tip)
      anchorZ = Math.min(anchorZ, z);
  if (!Number.isFinite(anchorZ)) anchorZ = placement.tip;
  const tipZ = Math.max(placement.tip, anchorZ - (total - 5));
  const anchor: [number, number] = [placement.rest, anchorZ];
  const anchorAlong = anchorZ - tipZ;
  const k = Math.max(
    0,
    starts.findLastIndex((start) => start <= anchorAlong),
  );
  const offset = anchorAlong - starts[k];

  // Whether a segment starting (tip side) at `from` at this droop cuts into
  // the hold: an edge inside it, the segment sunk wholly into thicker
  // material, or the wall.
  const blocked = (index: number, from: [number, number], degrees: number) => {
    const length = lengths[index];
    const thick = Math.max(
      FINGER.thickness[index],
      FINGER.thickness[index + 1],
    );
    const edge = points.some((point) => {
      const { along, into } = frame(point, from, degrees);
      return along > SLACK && along <= length && into > SLACK && into < thick;
    });
    if (edge) return true;
    for (let along = 0; along <= length; along += 2)
      for (const into of [SLACK * 2, thick / 2, thick]) {
        const point = up(ahead(from, degrees, along), degrees, into);
        if (point[1] < -SLACK) return true;
        if (into < thick && along > 0 && inside(parts, point)) return true;
      }
    return false;
  };
  const touches = (from: [number, number], degrees: number, upTo: number) =>
    points.some((point) => {
      const { along, into } = frame(point, from, degrees);
      return along >= 0 && along < upTo && Math.abs(into) <= TOUCH;
    });

  const angles: number[] = [];
  const joints: [number, number][] = [];
  // The anchor's segment, pivoting on the anchor.
  const startAt = (degrees: number) => ahead(anchor, degrees, -offset);
  let angle = 0;
  while (
    angle > -SETTLE &&
    k === 0 &&
    offset > TOUCH &&
    !touches(startAt(angle), angle, offset - TOUCH) &&
    !blocked(k, startAt(angle - 1), angle - 1)
  )
    angle -= 1;
  angles[k] = angle;
  joints[k] = startAt(angle);
  joints[k + 1] = ahead(joints[k], angle, lengths[k]);
  // Toward the hand: droop as far as the joint allows.
  for (let index = k + 1; index < lengths.length; index += 1) {
    const [least, most] = JOINT_BEND[index - 1].map(
      (bend) => angles[index - 1] + bend,
    );
    let degrees = Math.min(most, STEEPEST);
    while (degrees > least && blocked(index, joints[index], degrees))
      degrees -= 1;
    angles[index] = degrees;
    joints[index + 1] = ahead(joints[index], degrees, lengths[index]);
  }
  // Toward the tip: curl down toward the wall as far as the joint allows.
  for (let index = k - 1; index >= 0; index -= 1) {
    const end = joints[index + 1];
    const [back, most] = JOINT_BEND[index];
    const startOf = (degrees: number) => ahead(end, degrees, -lengths[index]);
    let degrees = Math.max(angles[index + 1] - most, -STEEPEST);
    while (
      degrees < angles[index + 1] - back &&
      blocked(index, startOf(degrees), degrees)
    )
      degrees += 1;
    angles[index] = degrees;
    joints[index] = startOf(degrees);
  }

  let pads = 0;
  lengths.forEach((length, index) => {
    for (const point of points) {
      const { along, into } = frame(point, joints[index], angles[index]);
      if (along >= 0 && along <= length && Math.abs(into) <= TOUCH)
        pads = Math.max(pads, index + along / length);
    }
  });
  return { joints, angles, pads: Math.round(pads * 10) / 10 };
}

type Point = [number, number];

export interface FingerShape {
  // The flesh, closed: along the back from the base, round the tip, and
  // back along the palm side.
  body: Point[];
  // The three bones, tip first, each with the marrow down its middle. The
  // last runs on into the hand, past the end of the flesh.
  bones: { outline: Point[]; marrow: Point[] }[];
}

// Each bone's half thickness in millimetres at even steps from its tip end
// to its hand end, seen from the side: the tuft of the last bone, then a
// knuckle, a narrow shaft and a wider base. Estimates, like the pads.
const BONES = [
  [1.7, 2.1, 1.7, 1.8, 2.4, 3.5],
  [3.4, 3.1, 2.5, 2.6, 3.1, 4.1],
  [4.1, 3.6, 3, 3.1, 3.5, 4],
];
// The gap a joint leaves between two bones, how far short of the fingertip
// the tuft stops, and how far the last bone runs on past the crease at the
// base of the finger.
const JOINT_GAP = 1.2;
const TIP_GAP = 4;
const INTO_HAND = 8;
// The bones lie nearer the back of the finger than the pads.
const BONE_HEIGHT = 0.56;
// The marrow: how much of the bone's thickness, and which part of its
// length.
const MARROW = { share: 0.45, from: 0.2, to: 0.8 };

// The outline of a draped finger and the bones in it, as an X-ray shows
// them: segments tapering from the tip, a rounded fingertip, and knuckles
// rounded on the back of each bent joint.
export function fingerShape({ joints, angles }: DrapedFinger): FingerShape {
  const thick = FINGER.thickness;
  const radius = thick[0] / 2;
  // Round the tip: a half circle from the back of the finger, past the
  // fingertip, to the pad.
  const centre = up(ahead(joints[0], angles[0], radius), angles[0], radius);
  const cap: Point[] = [];
  for (let step = 0; step <= 12; step += 1) {
    const turn = (Math.PI * step) / 12;
    const height = radius * Math.cos(turn);
    cap.push(
      up(ahead(centre, angles[0], -radius * Math.sin(turn)), angles[0], height),
    );
  }
  // Along the back from the base to the tip, rounding each bent knuckle.
  const back: Point[] = [];
  back.push(up(joints[3], angles[2], thick[3]));
  for (let index = angles.length - 1; index > 0; index -= 1) {
    const bend = angles[index] - angles[index - 1];
    if (bend < 0) {
      // Bent back, the two sides meet in a corner instead.
      const half = (bend * Math.PI) / 360;
      const degrees = angles[index] - bend / 2;
      back.push(up(joints[index], degrees, thick[index] / Math.cos(half)));
      continue;
    }
    const steps = Math.max(1, Math.ceil(Math.abs(bend) / 10));
    for (let step = 0; step <= steps; step += 1) {
      const degrees = angles[index] - (bend * step) / steps;
      back.push(up(joints[index], degrees, thick[index]));
    }
  }

  // Each joint turns about a point inside it, half way round its bend. The
  // bone on the hand's side ends in a round knuckle centred there, and the
  // next one's base rides round it, so they never meet however far it bends.
  const hinges = joints.map((joint, index) => {
    const before = angles[Math.max(0, index - 1)];
    const after = angles[Math.min(angles.length - 1, index)];
    return up(joint, (before + after) / 2, thick[index] * BONE_HEIGHT);
  });
  const bones = BONES.map((widths, index) => {
    const next = BONES[index + 1];
    return bone(
      hinges[index],
      hinges[index + 1],
      widths,
      index ? -widths[0] : TIP_GAP,
      next ? next[0] + JOINT_GAP : -INTO_HAND,
    );
  });
  return { body: [...back, ...cap, ...joints.slice(1)], bones };
}

// One bone between two hinges, stopping short of each by the gap given.
function bone(
  from: Point,
  to: Point,
  widths: number[],
  gapFrom: number,
  gapTo: number,
) {
  const span = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const degrees =
    (Math.atan2(from[0] - to[0], to[1] - from[1]) * 180) / Math.PI;
  const start = ahead(from, degrees, gapFrom);
  const length = span - gapFrom - gapTo;
  const halfWidth = (t: number) => {
    const at = Math.min(t * (widths.length - 1), widths.length - 1.001);
    const index = Math.floor(at);
    const ease = (1 - Math.cos((at - index) * Math.PI)) / 2;
    return widths[index] + (widths[index + 1] - widths[index]) * ease;
  };
  // Both sides of the stretch between two shares of the length, its ends
  // rounded off over the millimetres given.
  const stretch = (
    [t1, t2]: [number, number],
    share: number,
    [roundFrom, roundTo]: [number, number],
  ) => {
    const upper: Point[] = [];
    const lower: Point[] = [];
    const reach = (t2 - t1) * length;
    for (let step = 0; step <= 40; step += 1) {
      // Closer together toward the ends, where it rounds off.
      const along = ((1 - Math.cos((step / 40) * Math.PI)) / 2) * reach;
      const end = Math.min(1, along / roundFrom, (reach - along) / roundTo);
      const height =
        halfWidth(t1 + along / length) *
        share *
        Math.sqrt(Math.max(0, 1 - (1 - end) ** 2));
      const middle = ahead(start, degrees, t1 * length + along);
      upper.push(up(middle, degrees, height));
      lower.unshift(up(middle, degrees, -height));
    }
    return [...upper, ...lower];
  };
  return {
    outline: stretch([0, 1], 1, [widths[0], 1.8]),
    marrow: stretch([MARROW.from, MARROW.to], MARROW.share, [4, 4]),
  };
}
