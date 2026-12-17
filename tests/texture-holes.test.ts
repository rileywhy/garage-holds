import assert from "node:assert/strict";
import test from "node:test";
import { LatheGeometry, Vector2 } from "three";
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
