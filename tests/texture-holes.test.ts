import assert from "node:assert/strict";
import test from "node:test";
import {
  BufferGeometry,
  Float32BufferAttribute,
  LatheGeometry,
  Vector2,
} from "three";
import {
  displaceSurface,
  refineSurface,
} from "../src/features/textures/displacement";
import { makeHeightMap } from "../src/features/textures/height-map";
import { findMountingHoles } from "../src/features/textures/mounting-holes";

// A round hold drilled the way the labs drill (tools/hold_mounting.py): a
// shank up from the back, a countersink cone for a screw, then the head
// recess straight out through the top. Profile points are (radius, z).
function drilledHold(shank: number, head: number, seat: number, cone = 0) {
  const profile = [new Vector2(shank, 0), new Vector2(45, 0)];
  for (let i = 1; i <= 24; i++) {
    const angle = ((i / 24) * Math.PI) / 2;
    const r = 45 * Math.cos(angle);
    if (r <= head) break;
    profile.push(new Vector2(r, 40 * Math.sin(angle)));
  }
  const rim = profile[profile.length - 1].y;
  profile.push(new Vector2(head, rim));
  profile.push(new Vector2(head, seat + cone));
  profile.push(new Vector2(shank, seat));
  profile.push(new Vector2(shank, 0));
  return new LatheGeometry(profile, 64)
    .rotateX(Math.PI / 2)
    .translate(12, -7, 0);
}

test("finds a bolt's counterbore and a screw's countersunk recess", () => {
  const [bolt] = findMountingHoles(drilledHold(5, 10, 25));
  assert.ok(bolt);
  assert.ok(Math.abs(bolt.x - 12) < 0.2 && Math.abs(bolt.y + 7) < 0.2);
  assert.ok(Math.abs(bolt.radius - 10) < 0.3, `bolt radius ${bolt.radius}`);

  const [screw] = findMountingHoles(drilledHold(2.5, 5, 20, 2.5));
  assert.ok(Math.abs(screw.radius - 5) < 0.3, `screw radius ${screw.radius}`);
});

test("a hole on the origin is found the same as one off it", () => {
  const [hole] = findMountingHoles(drilledHold(5, 10, 25).translate(-12, 7, 0));
  assert.ok(Math.abs(hole.radius - 10) < 0.3, `radius ${hole.radius}`);
});

test("a hold with no holes has none, round footprint or not", () => {
  const solid = new LatheGeometry(
    [new Vector2(0, 0), new Vector2(40, 0), new Vector2(0, 30)],
    64,
  ).rotateX(Math.PI / 2);
  assert.deepEqual(findMountingHoles(solid), []);
});

test("texture leaves the bolt recess smooth and still textures the hold", () => {
  const source = drilledHold(5, 10, 25);
  const holes = findMountingHoles(source);
  const surface = refineSurface(source, 2);
  const tile = makeHeightMap(
    { pattern: "granite-crystals", seed: 4, density: 1 },
    256,
  );
  const settings = {
    tileMm: 30,
    depthMm: 1.5,
    direction: 1 as const,
    baseline: 0,
  };
  const plain = displaceSurface(surface, tile, settings);
  const kept = displaceSurface(surface, tile, { ...settings, holes });
  const before = surface.getAttribute("position");
  const after = kept.getAttribute("position");
  const naive = plain.getAttribute("position");
  let recessMoved = 0,
    recessNaive = 0,
    outsideMoved = 0;
  for (let i = 0; i < before.count; i++) {
    const d = Math.hypot(before.getX(i) - 12, before.getY(i) + 7);
    const moved = Math.abs(after.getZ(i) - before.getZ(i));
    if (d <= 10.01 && before.getZ(i) > 5) {
      recessMoved = Math.max(recessMoved, moved);
      recessNaive = Math.max(
        recessNaive,
        Math.abs(naive.getZ(i) - before.getZ(i)),
      );
    } else if (d > 15) outsideMoved = Math.max(outsideMoved, moved);
  }
  assert.ok(recessNaive > 0.1, "without holes the recess floor was textured");
  assert.equal(recessMoved, 0);
  assert.ok(outsideMoved > 0.1);
});

// A dome with a blind hole up its middle: a pocket from the back that
// stops under the top, as an insert pocket does.
function blindHold(radius: number, ceiling: number, sides = 64) {
  const profile = [new Vector2(radius, 0), new Vector2(25, 0)];
  for (let i = 1; i < 24; i++) {
    const angle = ((i / 24) * Math.PI) / 2;
    profile.push(new Vector2(25 * Math.cos(angle), 25 * Math.sin(angle)));
  }
  profile.push(new Vector2(0, 25));
  profile.push(new Vector2(0, ceiling));
  profile.push(new Vector2(radius, ceiling));
  profile.push(new Vector2(radius, 0));
  return new LatheGeometry(profile, sides).rotateX(Math.PI / 2);
}

test("a blind hole is left out, so a round hold keeps its texture on top", () => {
  // Probing past the ceiling used to read the dome itself as the cavity
  // and leave most of the top smooth.
  assert.deepEqual(findMountingHoles(blindHold(5, 12)), []);
});

test("a coarse STL's six-sided hole is still found", () => {
  const profile = [new Vector2(2.5, 0), new Vector2(30, 0)];
  for (let i = 1; i <= 24; i++) {
    const angle = ((i / 24) * Math.PI) / 2;
    const r = 30 * Math.cos(angle);
    if (r <= 5) break;
    profile.push(new Vector2(r, 25 * Math.sin(angle)));
  }
  const rim = profile[profile.length - 1].y;
  profile.push(new Vector2(5, rim), new Vector2(5, 10), new Vector2(2.5, 10));
  profile.push(new Vector2(2.5, 0));
  const holes = findMountingHoles(
    new LatheGeometry(profile, 6).rotateX(Math.PI / 2),
  );
  assert.equal(holes.length, 1);
  assert.ok(holes[0].radius >= 4.3, `radius ${holes[0].radius}`);
});

test("a bolt recess opening into a round dish keeps to the recess", () => {
  // Counterbore r 10 up to 20 mm, where it opens into a dish that widens
  // to 25 mm at the rim. The dish is round about the bolt, so a probe that
  // kept climbing read it as the recess and left the dish smooth.
  const profile = [
    new Vector2(5, 0),
    new Vector2(45, 0),
    new Vector2(40, 15),
    new Vector2(25, 30),
    new Vector2(18, 24),
    new Vector2(10, 20),
    new Vector2(10, 15),
    new Vector2(5, 15),
    new Vector2(5, 0),
  ];
  const [hole] = findMountingHoles(
    new LatheGeometry(profile, 64).rotateX(Math.PI / 2),
  );
  assert.ok(hole);
  assert.ok(Math.abs(hole.radius - 10) < 0.3, `radius ${hole.radius}`);
});

test("a donut's finger hole is not a fastener", () => {
  const profile = [
    new Vector2(12, 0),
    new Vector2(40, 0),
    new Vector2(40, 10),
    new Vector2(30, 20),
    new Vector2(16, 20),
    new Vector2(12, 10),
    new Vector2(12, 0),
  ];
  assert.deepEqual(
    findMountingHoles(new LatheGeometry(profile, 64).rotateX(Math.PI / 2)),
    [],
  );
});

test("a back tilted off level still has its holes, where they are", () => {
  for (const degrees of [0.2, 1]) {
    const tilted = drilledHold(5, 10, 25).rotateX((degrees * Math.PI) / 180);
    const [hole] = findMountingHoles(tilted);
    assert.ok(hole, `${degrees} degrees`);
    assert.ok(Math.abs(hole.radius - 10) < 0.3, `radius ${hole.radius}`);
    assert.ok(Math.abs(hole.x - 12) < 0.2 && Math.abs(hole.y + 7) < 0.3);
  }
});

test("a scan with a huge outline does not throw", () => {
  // A disc whose rim has 150,000 points: spreading them into Math.max
  // overflowed the call stack.
  const rim = 150_000;
  const positions: number[] = [];
  for (let i = 0; i < rim; i++) {
    const a = (i / rim) * 2 * Math.PI,
      b = ((i + 1) / rim) * 2 * Math.PI;
    positions.push(0, 0, 10, 50 * Math.cos(a), 50 * Math.sin(a), 0);
    positions.push(50 * Math.cos(b), 50 * Math.sin(b), 0);
    positions.push(0, 0, 0, 50 * Math.cos(b), 50 * Math.sin(b), 0);
    positions.push(50 * Math.cos(a), 50 * Math.sin(a), 0);
  }
  const disc = new BufferGeometry();
  disc.setAttribute("position", new Float32BufferAttribute(positions, 3));
  assert.deepEqual(findMountingHoles(disc), []);
});
