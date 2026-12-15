import assert from "node:assert/strict";
import test from "node:test";
import {
  MIN_HOLE_SEAT,
  customMountingOn,
  formatHoles,
  onBack,
  openings,
  parseHoles,
  seedHoles,
} from "../src/features/hold-lab/custom-mounting";
import { mountingControlVisible } from "../src/features/hold-lab/mounting";
import { parseLinkValue, readLink } from "../src/features/lab-link/lab-link";

test("hand-placed holes round-trip through their text", () => {
  const holes = parseHoles("s,-40.54,8,6;b,0,-0.01,12.25");
  assert.deepEqual(holes, [
    { bolt: false, x: -40.54, y: 8, seat: 6 },
    { bolt: true, x: 0, y: -0.01, seat: 12.25 },
  ]);
  assert.equal(formatHoles(holes), "s,-40.5,8,6;b,0,0,12.3");
  assert.deepEqual(parseHoles(""), []);
  // A mangled entry is dropped; the generator names a wrong one.
  assert.deepEqual(parseHoles("s,1,2;q,1,2,3;s,a,2,3;b,1,2,3"), [
    { bolt: true, x: 1, y: 2, seat: 3 },
  ]);
});

test("custom placement starts from the holes on screen", () => {
  const preview = {
    vertices: [
      [-10, -5, 0],
      [10, 5, 20],
    ],
    screws: [[12, 3]] as [number, number][],
    bolts: [[0, -1]] as [number, number][],
  };
  assert.deepEqual(seedHoles(preview, { seat_depth: 9 }), [
    { bolt: true, x: 0, y: -1, seat: 9 },
    { bolt: false, x: 12, y: 3, seat: 9 },
  ]);
  // Nothing drilled yet: one screw in the middle.
  assert.deepEqual(
    seedHoles({ ...preview, screws: [], bolts: [] }, { seat_depth: 9 }),
    [{ bolt: false, x: 0, y: 0, seat: 9 }],
  );
});

test("placing holes by hand hides the automatic layout's settings", () => {
  const custom = { screws: true, custom_holes: "s,0,0,6" };
  assert.equal(customMountingOn(custom), true);
  assert.equal(customMountingOn({ ...custom, custom_holes: "" }), false);
  for (const key of ["screw_count", "screw_spacing", "screw_arc", "seat_depth"])
    assert.equal(mountingControlVisible(key, custom), false, key);
  assert.equal(mountingControlVisible("head_diameter", custom), true);
  // The bolt's sizes show only while a hole is a bolt.
  assert.equal(mountingControlVisible("bolt_diameter", custom), false);
  assert.equal(
    mountingControlVisible("bolt_diameter", {
      ...custom,
      custom_holes: "s,0,0,6;b,1,1,8",
    }),
    true,
  );
  // With holes off, the setting is kept but changes nothing.
  assert.equal(
    mountingControlVisible("screw_count", { ...custom, screws: false }),
    true,
  );
});

test("a link carries a dozen hand-placed holes", () => {
  const twelve = formatHoles(
    Array.from({ length: 12 }, (_, i) => ({
      bolt: i % 2 === 0,
      x: -123.4 + i,
      y: 56.7 - i,
      seat: 12.5,
    })),
  );
  assert.equal(parseLinkValue(twelve, "", "custom_holes"), twelve);
  assert.equal(parseLinkValue(twelve, "", "shape"), null);
  const link = readLink(`?custom_holes=${encodeURIComponent(twelve)}`, {
    width: 50,
    custom_holes: "",
  });
  assert.equal(link?.parameters.custom_holes, twelve);
});

test("a hole starts only on the hold's flat back", () => {
  // A 20 mm square back on the wall, with a sloping face above it that
  // overhangs to x = 30.
  const preview = {
    vertices: [
      [-10, -10, 0],
      [10, -10, 0],
      [10, 10, 0],
      [-10, 10, 0],
      [30, 0, 15],
    ],
    faces: [
      [0, 1, 2],
      [0, 2, 3],
      [1, 4, 2],
    ],
  };
  assert.equal(onBack(preview, 0, 0), true);
  assert.equal(onBack(preview, 9.9, -9.9), true);
  assert.equal(onBack(preview, 20, 0), false);
  assert.equal(onBack(preview, 0, 15), false);
  // Nothing on the wall to tell by: the generator decides.
  assert.equal(onBack({ ...preview, faces: [[1, 4, 2]] }, 50, 50), true);
});

test("seeded holes start no shallower than the floor", () => {
  const preview = {
    vertices: [[0, 0, 0]],
    screws: [[1, 2]] as [number, number][],
  };
  assert.equal(MIN_HOLE_SEAT, 2);
  assert.deepEqual(seedHoles(preview, { seat_depth: 0.5 }), [
    { bolt: false, x: 1, y: 2, seat: 2 },
  ]);
});

test("a hole nudged within its own opening stays on the back", () => {
  // A 20 mm square back with a screw's opening drilled out of its middle:
  // no back triangle covers the centre.
  const preview = {
    vertices: [
      [-10, -10, 0],
      [10, -10, 0],
      [10, 10, 0],
      [-10, 10, 0],
      [-3, -3, 0],
      [3, -3, 0],
      [3, 3, 0],
      [-3, 3, 0],
    ],
    faces: [
      [0, 1, 5],
      [0, 5, 4],
      [1, 2, 6],
      [1, 6, 5],
      [2, 3, 7],
      [2, 7, 6],
      [3, 0, 4],
      [3, 4, 7],
    ],
  };
  assert.equal(onBack(preview, 1, 1), false);
  const drilled = openings({ shank_diameter: 5 }, [
    { bolt: false, x: 0, y: 0, seat: 6 },
  ]);
  assert.equal(onBack(preview, 1, 1, drilled), true);
  assert.equal(onBack(preview, 2.5, 0, drilled), true);
  // Off the hold is still off the hold.
  assert.equal(onBack(preview, 15, 0, drilled), false);
  // A bolt's opening is wider.
  const bolt = openings({ bolt_diameter: 10 }, [
    { bolt: true, x: 0, y: 0, seat: 12 },
  ]);
  assert.ok(bolt[0].r > 5);
});
