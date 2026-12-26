import assert from "node:assert/strict";
import test from "node:test";
import {
  packMesh,
  rows,
  unpackMesh,
  weld,
} from "../src/features/screw-lab/mesh-codec";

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
