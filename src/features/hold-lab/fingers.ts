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
// How far the nail stands proud of the skin at its free edge.
const NAIL = 1.8;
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

export interface FingerShape {
  // The skin, closed, tip first round the back and along the palm side.
  body: [number, number][];
  // The same without the cut at the base, for the outline stroke.
  skin: [number, number][];
  nail: [number, number][];
  creases: [[number, number], [number, number]][];
}

// The outline of a draped finger: segments tapering from the tip, a rounded
// fingertip, knuckles rounded on the back of each bent joint, a nail on the
// back of the tip and a crease on the palm side at each joint.
export function fingerShape({ joints, angles }: DrapedFinger): FingerShape {
  const along = ahead;
  const [tipThick] = FINGER.thickness;
  const radius = tipThick / 2;
  // Round the tip: a half circle from the back of the finger, past the
  // fingertip, to the pad.
  const centre = up(along(joints[0], angles[0], radius), angles[0], radius);
  const cap: [number, number][] = [];
  for (let step = 0; step <= 12; step += 1) {
    const turn = (Math.PI * step) / 12;
    const height = radius * Math.cos(turn);
    cap.push(
      up(along(centre, angles[0], -radius * Math.sin(turn)), angles[0], height),
    );
  }
  // Along the back from the base to the tip, rounding each bent knuckle.
  const back: [number, number][] = [];
  for (let index = angles.length - 1; index >= 0; index -= 1) {
    const thick = FINGER.thickness;
    back.push(up(joints[index + 1], angles[index], thick[index + 1]));
    if (index === 0) break;
    const bend = angles[index] - angles[index - 1];
    const steps = Math.max(1, Math.ceil(Math.abs(bend) / 10));
    for (let step = 0; step <= steps; step += 1) {
      const degrees = angles[index] - (bend * step) / steps;
      back.push(up(joints[index], degrees, thick[index]));
    }
  }
  const palm = joints.slice(1);
  const skin = [...back, ...cap, ...palm];
  // The nail: from the cuticle, a little proud of the skin, to a free edge
  // just past the fingertip.
  const nail: [number, number][] = [];
  const nailLength = 12;
  for (let step = 0; step <= 6; step += 1) {
    const at = radius + ((nailLength - radius) * (6 - step)) / 6;
    const lift = NAIL * Math.sin((Math.PI * step) / 12);
    nail.push(up(along(joints[0], angles[0], at), angles[0], tipThick + lift));
  }
  for (let step = 0; step <= 4; step += 1) {
    const turn = ((Math.PI / 2) * 0.6 * step) / 4;
    nail.push(
      up(
        along(centre, angles[0], -(radius + NAIL) * Math.sin(turn)),
        angles[0],
        (radius + NAIL) * Math.cos(turn),
      ),
    );
  }
  for (let step = 4; step >= 0; step -= 1) {
    const turn = ((Math.PI / 2) * 0.6 * step) / 4;
    nail.push(
      up(
        along(centre, angles[0], -radius * Math.sin(turn)),
        angles[0],
        radius * Math.cos(turn),
      ),
    );
  }
  nail.push(up(along(joints[0], angles[0], nailLength), angles[0], tipThick));
  const creases = angles.slice(1).map((degrees, index) => {
    const joint = joints[index + 1];
    const half = (degrees + angles[index]) / 2;
    return [joint, up(joint, half, 3.5)] as [
      [number, number],
      [number, number],
    ];
  });
  return { body: skin, skin, nail, creases };
}
