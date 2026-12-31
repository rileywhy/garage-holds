import assert from "node:assert/strict";
import test from "node:test";
import { BufferGeometry, Float32BufferAttribute } from "three";
import {
  canMirror,
  mirrorFile,
  mirrorGeometry,
  mirrorStl,
  mirroredName,
} from "../src/features/holds/mirror";
import { mirrorSettings } from "../src/features/hold-lab/mirror";
import { linkSearch, readLink } from "../src/features/lab-link/lab-link";
import { labFilename } from "../src/features/labs/conventions";
import { threeMf, unzip, zip } from "./support/files";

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

// The build items' placements, as rows of numbers.
const placements = (data: ArrayBuffer) =>
  [
    ...unzip(data)
      .get("3D/hold.model")!
      .toString()
      .matchAll(/<(?:m:)?item\b[^>]*?transform="([^"]*)"/g),
  ].map(([, transform]) => transform.split(" ").map(Number));

test("a 3MF's placement is reflected and nothing else in it changes", async () => {
  const placed =
    '<item objectid="1" transform="0 1 0 -1 0 0 0 0 1 128 90 5" printable="1"/>';
  const settings = { "Metadata/print.config": "layer_height = 0.2" };
  for (const wide of [false, true]) {
    const data = threeMf(placed, settings, wide);
    const before = Buffer.from(data.slice(0));
    const mirrored = await mirrorFile(data, "3MF");
    // A point times the matrix, then X turned over where it stood: from 108
    // to 128 both times.
    assert.deepEqual(placements(mirrored), [
      [0, 1, 0, 1, 0, 0, 0, 0, 1, 108, 90, 5],
    ]);
    const plain = threeMf(placed, settings);
    const was = unzip(plain);
    const now = unzip(mirrored);
    assert.deepEqual([...now.keys()], [...was.keys()]);
    for (const [name, file] of now)
      if (name === "3D/hold.model")
        assert.equal(
          file.toString().replace(/<item.*?>/, placed),
          was.get(name)!.toString(),
        );
      else assert.deepEqual(file, was.get(name));
    // The original is untouched, and twice is where it started.
    assert.deepEqual(Buffer.from(data), before);
    assert.deepEqual(
      placements(await mirrorFile(mirrored, "3mf")),
      placements(plain),
    );
  }
});

test("a 3MF's build is mirrored as one, or object by object on plates", async () => {
  const items =
    '<item objectid="1"/><item objectid="1" transform="1 0 0 0 1 0 0 0 1 40 0 0"></item>';
  assert.deepEqual(placements(await mirrorFile(threeMf(items), "3mf")), [
    [-1, 0, 0, 0, 1, 0, 0, 0, 1, 50, 0, 0],
    [-1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 0, 0],
  ]);
  const plates = threeMf(items, { "Metadata/model_settings.config": "" });
  assert.deepEqual(placements(await mirrorFile(plates, "3mf")), [
    [-1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 0, 0],
    [-1, 0, 0, 0, 1, 0, 0, 0, 1, 50, 0, 0],
  ]);
});

test("a mirrored 3MF stays where the original lay on the bed", async () => {
  const model = (resources: string, build = "") =>
    `<m:model xmlns:m="core" xmlns:p="production"><m:resources>${resources}</m:resources><m:build>${build}</m:build></m:model>`;
  // 100 to 130 across the bed, in the mesh's own numbers.
  const mesh = `<m:object id="1"><m:mesh><m:vertices>${[
    [100, 90, 0],
    [130, 90, 0],
    [100, 120, 0],
    [100, 90, 30],
  ]
    .map(([x, y, z]) => `<m:vertex x="${x}" y="${y}" z="${z}"/>`)
    .join("")}</m:vertices></m:mesh></m:object>`;
  const xs = async (files: Record<string, string>) =>
    placements(await mirrorFile(threeMf("", files), "3mf")).map(
      (placement) => placement[9],
    );

  // No placement at all: still from 100 to 130, and not from -130 to -100.
  const bare = { "3D/hold.model": model(mesh, '<m:item objectid="1"/>') };
  assert.deepEqual(await xs(bare), [230]);

  // The mesh in a part of its own, a quarter turned inside its object: Y
  // from 90 to 120 is X from -120 to -90, moved on to 80 to 110.
  const turned = "0 1 0 -1 0 0 0 0 1 0 0 0";
  const nested = {
    "3D/hold.model": model(
      `<m:object id="7"><m:components><m:component p:path="/3D/Objects/mesh.model" objectid="1" transform="${turned}"/></m:components></m:object>`,
      '<m:item objectid="7" transform="1 0 0 0 1 0 0 0 1 200 0 0"/>',
    ),
    "3D/Objects/mesh.model": model(mesh),
  };
  assert.deepEqual(await xs(nested), [190 - 200]);

  // One that does not print, parked off the bed, moves nothing that does.
  const parked = {
    "3D/hold.model": model(
      mesh,
      '<m:item objectid="1"/><m:item objectid="1" printable="0" transform="1 0 0 0 1 0 0 0 1 300 0 0"/>',
    ),
  };
  assert.deepEqual(await xs(parked), [230, -70]);

  // Objects that are missing, or hold each other, are turned over about
  // their own placement.
  for (const resources of [
    "",
    '<m:object id="1"><m:components><m:component objectid="1"/></m:components></m:object>',
  ]) {
    const odd = {
      "3D/hold.model": model(
        resources,
        '<m:item objectid="1" transform="1 0 0 0 1 0 0 0 1 40 0 0"/>',
      ),
    };
    assert.deepEqual(await xs(odd), [40]);
  }
});

test("a part switched off for printing stays off in a mirrored 3MF", async () => {
  const off = '<item objectid="1" printable="0"/>';
  const mirrored = await mirrorFile(
    threeMf(`<item objectid="1" printable="1"/>${off}`),
    "3mf",
  );
  assert.deepEqual(
    [
      ...unzip(mirrored)
        .get("3D/hold.model")!
        .toString()
        .matchAll(/<item\b[^>]*?printable="([^"]*)"/g),
    ].map(([, printable]) => printable),
    ["1", "0"],
  );
});

test("a 3MF that would not come out mirrored is refused", async () => {
  const item = '<item objectid="1"/>';
  const refused: [ArrayBuffer, RegExp][] = [
    [threeMf(item, { "Metadata/plate_1.gcode": "G1 X10" }), /already sliced/],
    [threeMf(""), /prints nothing/],
    [threeMf('<item objectid="1" transform="1 0 0"/>'), /malformed/],
    [threeMf(item, { "3D/hold.model": "<model/>" }), /prints nothing/],
    [zip({ "readme.txt": "hi" }), /no model/],
    [
      new TextEncoder().encode("not a zip at all, whatever it is")
        .buffer as ArrayBuffer,
      /zip/,
    ],
    [threeMf(item).slice(60), /damaged|bounds|zip/i],
  ];
  for (const [data, reason] of refused)
    await assert.rejects(mirrorFile(data, "3mf"), reason);
});

test("only files that can be mirrored are offered mirrored", () => {
  for (const extension of ["stl", "STL", "3mf"])
    assert.ok(canMirror(extension), extension);
  for (const extension of ["step", "f3d", "obj", "zip", "toString"])
    assert.ok(!canMirror(extension), extension);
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
  assert.equal(mirroredName("Left Jug.STL"), "Left Jug-mirrored.STL");
  assert.equal(mirroredName("jug v1.2.3mf"), "jug v1.2-mirrored.3mf");
  assert.equal(mirroredName("jug"), "jug-mirrored");
});

test("a leaning screw leans the other way in the mirror", () => {
  const before = { mirror: false, custom_holes: "s,10,5,8,30,90;s,-4,0,8,20" };
  const after = mirrorSettings(before);
  assert.equal(after.custom_holes, "s,-10,5,8,30,270;s,4,0,8,20");
  assert.deepEqual(mirrorSettings(after), before);
});
