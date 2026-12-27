import assert from "node:assert/strict";
import test from "node:test";
import { BufferGeometry, Float32BufferAttribute } from "three";
import { exampleHold } from "../src/features/textures/example-hold";
import { OTHER_SITES, parseHoldLink } from "../src/features/textures/hold-link";
import {
  clearances,
  countHoles,
  drillSettings,
  holeWords,
} from "../src/features/stl-lab/holes";
import {
  packMesh,
  rows,
  unpackMesh,
  weld,
  withoutPinched,
} from "../src/features/stl-lab/mesh-codec";

// A unit cube as an STL has it: twelve triangles, every corner repeated.
const CORNERS = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];
const FACES = [
  [0, 2, 1],
  [0, 3, 2],
  [4, 5, 6],
  [4, 6, 7],
  [0, 1, 5],
  [0, 5, 4],
  [1, 2, 6],
  [1, 6, 5],
  [2, 3, 7],
  [2, 7, 6],
  [3, 0, 4],
  [3, 4, 7],
];
const SOUP = FACES.flat().flatMap((corner) => CORNERS[corner]);

test("an STL's repeated corners become shared ones", () => {
  const { positions, indices } = weld(SOUP);
  assert.equal(positions.length / 3, 8);
  assert.equal(indices.length / 3, 12);
  // The same triangles, in the same order and winding.
  assert.deepEqual(
    Array.from(indices).flatMap((i) =>
      Array.from(positions.slice(i * 3, i * 3 + 3)),
    ),
    SOUP,
  );
});

test("minus zero is zero, and a triangle with no area is dropped", () => {
  const { positions, indices } = weld([
    ...[0, 0, 0, 1, 0, 0, 0, 1, 0],
    ...[-0, -0, 0, 1, 0, 0, 0, 0, 1],
    ...[1, 0, 0, 1, 0, 0, 0, 0, 1],
  ]);
  assert.equal(positions.length / 3, 4);
  assert.deepEqual(Array.from(indices), [0, 1, 2, 0, 1, 3]);
});

test("a packed hold comes back as it went, with its settings", async () => {
  const mesh = weld(SOUP);
  // Text of every length, some of it more than a byte to a letter.
  for (const note of ["", "a", "ab", "abc", "Ø 5½ mm"]) {
    const back = await unpackMesh(await packMesh(mesh, { note }));
    assert.deepEqual(back.settings, { note });
    assert.deepEqual(back.positions, mesh.positions);
    assert.deepEqual(back.indices, mesh.indices);
  }
});

test("a large scan fits in one request", async () => {
  // A bumpy sheet of 300,000 triangles: 15 MB as an STL.
  const across = 500;
  const down = 300;
  const soup = new Float32Array(across * down * 18);
  const at = (i: number, j: number) => [
    i * 0.31,
    j * 0.29,
    10 + Math.sin(i * 0.13) * Math.cos(j * 0.17) + Math.sin(i * j) * 0.05,
  ];
  let end = 0;
  for (let i = 0; i < across; i++)
    for (let j = 0; j < down; j++)
      for (const [u, v] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
        [1, 1],
        [0, 1],
      ]) {
        soup.set(at(i + u, j + v), end);
        end += 3;
      }
  const mesh = weld(soup);
  assert.equal(mesh.positions.length / 3, (across + 1) * (down + 1));
  const packed = await packMesh(mesh, {});
  assert.ok(packed.byteLength < 4_300_000, `${packed.byteLength} bytes`);
});

test("a cut-off answer is refused, not drawn", async () => {
  const packed = await packMesh(weld(SOUP), {});
  await assert.rejects(unpackMesh(packed.slice(0, packed.byteLength - 10)));
  await assert.rejects(unpackMesh(new ArrayBuffer(0)));
});

test("the hole editor gets rows of three", () => {
  assert.deepEqual(rows(new Uint32Array([1, 2, 3, 4, 5, 6])), [
    [1, 2, 3],
    [4, 5, 6],
  ]);
});

test("the sample hold is one closed shape, so it can be drilled", () => {
  const { indices } = weld(exampleHold().getAttribute("position").array);
  const edges = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const [a, b] = [indices[i + j], indices[i + ((j + 1) % 3)]];
      const [key, way] = a < b ? [`${a},${b}`, 1] : [`${b},${a}`, -1];
      edges.set(key, (edges.get(key) ?? 0) + way);
    }
  assert.ok(edges.size > 1000);
  // Three sides to every triangle, none of them pinched to nothing.
  assert.equal(
    indices.length * 3,
    exampleHold().getAttribute("position").array.length,
  );
  assert.ok([...edges.values()].every((sum) => sum === 0));
});

const SIZES = {
  shank_diameter: 5.5,
  head_diameter: 11,
  bolt_diameter: 10.5,
  bolt_head_diameter: 20,
};

test("holes are asked for by count, by size or by place", () => {
  assert.equal(drillSettings("none", null, "s,0,0,8", SIZES), null);
  assert.equal(drillSettings("hand", null, "", SIZES), null);
  assert.deepEqual(drillSettings("hand", null, "s,0,0,8", SIZES), {
    ...SIZES,
    custom_holes: "s,0,0,8",
  });
  assert.equal(drillSettings("auto", null, "", SIZES)?.auto, "best");
  assert.deepEqual(
    drillSettings("auto", { bolts: 2, screws: 1 }, "", SIZES)?.auto,
    [2, 1],
  );
  assert.equal(
    holeWords(countHoles("b,0,0,8;b,9,0,8;s,1,2,3,30")),
    "2 bolts and 1 screw",
  );
  assert.equal(holeWords(countHoles("s,1,2,3")), "1 screw");
});

test("the texture keeps off a recess as wide as it is drilled", () => {
  const [bolt, screw] = clearances("b,1,2,8;s,3,4,8,30,90", {
    ...SIZES,
    // Narrower than its own hole: the drill widens it, so the texture must.
    head_diameter: 5,
  });
  assert.deepEqual(bolt, { x: 1, y: 2, radius: 10 });
  assert.equal(screw.radius, 3.75);
  assert.ok(Math.abs(screw.axis!.x - 0.5) < 1e-9);
});

test("the lab opens Garage Holds links, however they were copied", () => {
  const origin = "https://garage-holds-preview.vercel.app";
  const id = "0a1b2c3d-0000-4000-8000-0123456789ab";
  for (const link of [
    `https://garageholds.com/holds/${id}`,
    `  www.garageholds.com/holds/${id}/ `,
    `garageholds.com/holds/${id}?design=2#top`,
    `${origin}/holds/${id}`,
    `/holds/${id}`,
    `https://garageholds.com/make/texture?hold=${id}`,
  ])
    assert.deepEqual(parseHoldLink(link, origin), { id }, link);
  assert.deepEqual(
    parseHoldLink("garageholds.com/make/sloper?width=120", origin),
    { kind: "sloper", search: "?width=120" },
  );
});

test("a link it cannot open says why", () => {
  const origin = "https://garageholds.com";
  for (const link of [
    "https://www.printables.com/model/123-jug",
    "thingiverse.com/thing:42",
    "http://garageholds.com.example.net/holds/1",
    "javascript:alert(1)",
  ])
    assert.throws(
      () => parseHoldLink(link, origin),
      { message: OTHER_SITES },
      link,
    );
  for (const link of ["/", "/make/texture", "/holds/abc", "/make/nothing"])
    assert.throws(() => parseHoldLink(link, origin), /no hold to open/, link);
  assert.throws(
    () => parseHoldLink("/make/custom-shape?x=1", origin),
    /Custom Shape Lab links/,
  );
});

test("triangles pinched to nothing are left out of a file", () => {
  const geometry = (corners: number[]) =>
    new BufferGeometry().setAttribute(
      "position",
      new Float32BufferAttribute(corners, 3),
    );
  const whole = geometry(SOUP);
  assert.equal(withoutPinched(whole), whole);
  const pinched = [1, 0, 0, 1, 0, 0, 1, 1, 0];
  assert.deepEqual(
    Array.from(
      withoutPinched(geometry([...pinched, ...SOUP])).getAttribute("position")
        .array,
    ),
    SOUP,
  );
});
