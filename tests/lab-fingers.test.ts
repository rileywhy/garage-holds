import assert from "node:assert/strict";
import test from "node:test";
import {
  drapeFinger,
  fingerRest,
  fingerShape,
  placeFinger,
} from "../src/features/hold-lab/fingers";

// Outlines are [y, z]: y up the wall, z out from it.
type Outline = [number, number][];
const block: Outline = [
  [-20, 0],
  [20, 0],
  [20, 30],
  [-20, 30],
];
// A closed pocket: a 30 mm tall mouth in a 60 mm deep body, cut 40 mm in.
const closed: Outline = [
  [-50, 0],
  [50, 0],
  [50, 60],
  [15, 60],
  [15, 20],
  [-15, 20],
  [-15, 60],
  [-50, 60],
];

test("a finger rests on top of a hold with its tip at the wall", () => {
  const rest = fingerRest("crimp", [block], {});
  assert.equal(rest, 20);
  assert.deepEqual(placeFinger([block], rest, 16), { rest: 20, tip: 0 });
});

test("in a pocket the finger rests on the lower lip of the opening", () => {
  assert.equal(fingerRest("pocket", [closed], { opening_height: 30 }), -15);
  // Without the opening's height, the top of the hold is the fallback.
  assert.equal(fingerRest("pocket", [closed], {}), 50);
});

test("a closed pocket stops the fingertip at its back wall", () => {
  assert.equal(placeFinger([closed], -15, 13).tip, 20);
});

test("an open pocket lets the fingertip reach the wall", () => {
  const upper: Outline = [
    [15, 0],
    [50, 0],
    [50, 60],
    [15, 60],
  ];
  const lower: Outline = [
    [-50, 0],
    [-15, 0],
    [-15, 60],
    [-50, 60],
  ];
  assert.equal(placeFinger([upper, lower], -15, 16).tip, 0);
});

test("a finger too thick for the opening stops at the face", () => {
  assert.equal(placeFinger([closed], -15, 40).tip, 60);
});

// A 15 mm edge, a block deep enough for every pad, and a jug whose lip
// stands 20 mm proud of an incut that runs down to the wall.
const edge: Outline = [
  [-20, 0],
  [20, 0],
  [20, 15],
  [-20, 15],
];
const deep: Outline = [
  [-20, 0],
  [20, 0],
  [20, 90],
  [-20, 90],
];
const jug: Outline = [
  [-40, 0],
  [-10, 0],
  [20, 30],
  [20, 40],
  [-40, 40],
];

function drape(outline: Outline) {
  const parts = [outline];
  return drapeFinger(
    parts,
    placeFinger(parts, fingerRest("jug", parts, {}), 14),
  );
}

test("a small edge takes part of the first pad and the rest hangs off", () => {
  const finger = drape(edge);
  assert.ok(finger.pads > 0.4 && finger.pads < 0.7, `${finger.pads}`);
  assert.equal(finger.angles[0], 0);
  // The middle and last segments bend down over the edge.
  assert.ok(finger.angles[1] > 60);
  assert.ok(finger.angles[2] >= finger.angles[1]);
});

test("a deep flat hold takes all three pads, lying straight", () => {
  const finger = drape(deep);
  assert.equal(finger.pads, 3);
  assert.deepEqual(finger.angles, [0, 0, 0]);
});

test("on a jug the finger hooks the lip and its tip curls into the incut", () => {
  const finger = drape(jug);
  const [tip, middle] = finger.angles;
  assert.ok(tip < middle, `tip ${tip}, middle ${middle}`);
  // The tip sits below the lip, inside the incut and clear of the wall.
  const [tipY, tipZ] = finger.joints[0];
  assert.ok(tipY < 40 && tipZ >= 0, `${tipY}, ${tipZ}`);
  assert.ok(finger.pads >= 1);
});

// Whether a point is inside a closed outline.
function within(outline: Outline, [y, z]: [number, number]) {
  let odd = false;
  outline.forEach(([y1, z1], index) => {
    const [y2, z2] = outline[(index + 1) % outline.length];
    if (y1 > y !== y2 > y && z1 + ((z2 - z1) * (y - y1)) / (y2 - y1) < z)
      odd = !odd;
  });
  return odd;
}

test("the X-ray has three bones, inside the flesh and apart at the joints", () => {
  for (const hold of [edge, deep, jug]) {
    const { body, bones } = fingerShape(drape(hold));
    assert.equal(bones.length, 3);
    bones.forEach(({ outline, marrow }, index) => {
      assert.ok(marrow.every((point) => within(outline, point)));
      // The last bone runs on into the hand.
      if (index < 2) assert.ok(outline.every((point) => within(body, point)));
      const next = bones[index + 1];
      if (next)
        assert.ok(!outline.some((point) => within(next.outline, point)));
    });
  }
});
