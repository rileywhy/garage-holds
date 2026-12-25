import assert from "node:assert/strict";
import test from "node:test";
import { BufferGeometry, Float32BufferAttribute } from "three";
import {
  mirrorGeometry,
  mirrorStl,
  mirroredName,
} from "../src/features/holds/mirror";
import { mirrorSettings } from "../src/features/hold-lab/mirror";
import { linkSearch, readLink } from "../src/features/lab-link/lab-link";
import { labFilename } from "../src/features/labs/conventions";
import {
  createPaintMask,
  mirrorPaintMask,
  paintSegment,
  sampleCoverage,
} from "../src/features/textures/paint-mask";

type Corner = [number, number, number];
type Triangle = [Corner, Corner, Corner];

// A lopsided tetrahedron, wound outward: its volume is 1 and its corner on
// X is what a mirror moves.
const TETRAHEDRON: Triangle[] = [
  [
    [0, 0, 0],
    [0, 2, 0],
    [1, 0, 0],
  ],
  [
    [0, 0, 0],
    [1, 0, 0],
    [0, 0, 3],
  ],
  [
    [0, 0, 0],
    [0, 0, 3],
    [0, 2, 0],
  ],
  [
    [1, 0, 0],
    [0, 2, 0],
    [0, 0, 3],
  ],
];

function binaryStl(triangles: Triangle[], header = "") {
  const data = new ArrayBuffer(84 + triangles.length * 50);
  new Uint8Array(data).set(new TextEncoder().encode(header));
  const view = new DataView(data);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((corners, i) => {
    const start = 84 + i * 50;
    [cross(corners), ...corners].forEach((point, slot) =>
      point.forEach((value, axis) =>
        view.setFloat32(start + slot * 12 + axis * 4, value, true),
      ),
    );
    view.setUint16(start + 48, i + 1, true);
  });
  return data;
}

function readBinary(data: ArrayBuffer) {
  const view = new DataView(data);
  return Array.from({ length: view.getUint32(80, true) }, (_, i) => {
    const point = (slot: number) =>
      [0, 4, 8].map((axis) =>
        view.getFloat32(84 + i * 50 + slot * 12 + axis, true),
      ) as Corner;
    return {
      normal: point(0),
      corners: [point(1), point(2), point(3)] as Triangle,
      extra: view.getUint16(84 + i * 50 + 48, true),
    };
  });
}

function cross([a, b, c]: Triangle): Corner {
  const u = b.map((v, i) => v - a[i]);
  const v = c.map((w, i) => w - a[i]);
  return [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
}

const volume = (triangles: Triangle[]) =>
  triangles.reduce((sum, t) => {
    const normal = cross(t);
    return (
      sum +
      (t[0][0] * normal[0] + t[0][1] * normal[1] + t[0][2] * normal[2]) / 6
    );
  }, 0);

test("a mirrored STL is the same solid left for right, still facing out", () => {
  for (const header of ["", "solid but binary"]) {
    const data = binaryStl(TETRAHEDRON, header);
    const facets = readBinary(mirrorStl(data));
    const corners = facets.map((facet) => facet.corners);
    // Inside out, the volume would come back negative.
    assert.ok(Math.abs(volume(corners) - volume(TETRAHEDRON)) < 1e-6);
    assert.ok(volume(corners) > 0);
    const xs = corners.flat().map(([x]) => x);
    assert.deepEqual([Math.min(...xs), Math.max(...xs)], [-1, 0]);
    for (const { normal, corners: triangle } of facets)
      cross(triangle).forEach((value, axis) =>
        assert.ok(Math.abs(value - normal[axis]) < 1e-6),
      );
    // Per-triangle bytes some slicers use for colour stay with it.
    assert.deepEqual(
      facets.map((facet) => facet.extra),
      [1, 2, 3, 4],
    );
    // The original is untouched, and twice is where it started.
    assert.deepEqual(
      readBinary(data).map((facet) => facet.corners),
      TETRAHEDRON,
    );
    assert.deepEqual(
      readBinary(mirrorStl(mirrorStl(data))).map((facet) => facet.corners),
      TETRAHEDRON,
    );
  }
});

test("a text STL is mirrored in place, and junk is refused", () => {
  const text = `solid hold
  facet normal -0.5 0 1
    outer loop
      vertex 1.25e+01 2 3
      vertex -4 5 6
      vertex +7 8 9
    endloop
  endfacet
endsolid hold`;
  const mirrored = new TextDecoder().decode(
    mirrorStl(new TextEncoder().encode(text).buffer as ArrayBuffer),
  );
  assert.equal(
    mirrored,
    `solid hold
  facet normal 0.5 0 1
    outer loop
      vertex -1.25e+01 2 3
      vertex -7 8 9
      vertex 4 5 6
    endloop
  endfacet
endsolid hold`,
  );
  for (const junk of ["", "solid nothing", "not a model at all"])
    assert.throws(
      () => mirrorStl(new TextEncoder().encode(junk).buffer as ArrayBuffer),
      /could not be read/,
    );
  assert.throws(
    () => mirrorStl(binaryStl(TETRAHEDRON).slice(0, 200)),
    /could not be read/,
  );
});

test("a preview geometry is mirrored the same way", () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new Float32BufferAttribute(TETRAHEDRON.flat(2), 3),
  );
  const { array } = mirrorGeometry(geometry).getAttribute("position");
  const corners = TETRAHEDRON.map((_, i) =>
    [0, 1, 2].map((corner) =>
      Array.from(array.slice(i * 9 + corner * 3, i * 9 + corner * 3 + 3)),
    ),
  ) as Triangle[];
  assert.ok(Math.abs(volume(corners) - volume(TETRAHEDRON)) < 1e-6);
  assert.equal(geometry.boundingBox?.min.x, -1);
});

test("turning the switch moves hand-placed holes across with the hold", () => {
  const start = { width: 40, custom_holes: "s,-40.5,8,6;b,0,-10,12" };
  const mirrored = mirrorSettings(start);
  assert.deepEqual(mirrored, {
    width: 40,
    custom_holes: "s,40.5,8,6;b,0,-10,12",
    mirror: true,
  });
  assert.deepEqual(mirrorSettings(mirrored), { ...start, mirror: false });
  assert.deepEqual(mirrorSettings({ width: 40, custom_holes: "" }), {
    width: 40,
    custom_holes: "",
    mirror: true,
  });
});

test("a link carries the mirror switch, and a mirrored preset is not the preset", () => {
  const defaults = { width: 40, mirror: false };
  const presets = { Wide: { width: 90, mirror: false } };
  assert.equal(linkSearch(presets.Wide, defaults, presets), "?preset=Wide");
  const search = linkSearch({ width: 90, mirror: true }, defaults, presets);
  assert.equal(search, "?width=90&mirror=true");
  assert.deepEqual(readLink(search, defaults, presets)?.parameters, {
    width: 90,
    mirror: true,
  });
  // Links from before the switch open unmirrored.
  assert.equal(readLink("?width=90", defaults)?.parameters.mirror, false);
});

test("a mirrored file's name says so", () => {
  assert.equal(
    labFilename("crimp", [120, 40, 28], "stl", true),
    "crimp-120x40x28mm-mirrored.stl",
  );
  assert.equal(
    labFilename("crimp", [120, 40, 28], "stl"),
    "crimp-120x40x28mm.stl",
  );
  assert.equal(mirroredName("Left Jug.STL"), "Left Jug-mirrored.stl");
});

test("painted coverage crosses over with the hold", () => {
  const mask = createPaintMask({ x: -50, y: -10 }, { x: 30, y: 20 }, false);
  const spot = { x: -35, y: 5 };
  paintSegment(mask, spot, spot, { radius: 8, softness: 0.5, erase: false });
  const mirrored = mirrorPaintMask(mask);
  assert.ok(sampleCoverage(mirrored, 35, 5) > 0.9);
  assert.equal(sampleCoverage(mirrored, -20, 5), 0);
  for (const x of [-42, -35, -30, 0, 20])
    assert.ok(
      Math.abs(sampleCoverage(mask, x, 7) - sampleCoverage(mirrored, -x, 7)) <
        1e-6,
      String(x),
    );
});
