import assert from "node:assert/strict";
import test from "node:test";
import {
  plainStlFilename,
  texturePngFilename,
  texturedStlFilename,
} from "../src/features/textures/export-name";
import { BufferGeometry, Float32BufferAttribute } from "three";
import {
  flipHeightMap,
  makeHeightMap,
  rotateHeightMap,
  sampleHeight,
  seamlessTurn,
} from "../src/features/textures/height-map";
import {
  displaceSurface,
  refineSurface,
} from "../src/features/textures/displacement";
import {
  createPaintMask,
  paintSegment,
  sampleCoverage,
} from "../src/features/textures/paint-mask";
import {
  ROCK_PATTERNS,
  makeRockSampler,
} from "../src/features/textures/rock-patterns";

test("texture exports identify the hold and recipe with portable filenames", () => {
  assert.equal(
    texturedStlFilename({
      hold: "Crête / nº 2: FINAL.STL",
      pattern: "granite-crystals",
      tileMm: 60,
      depthMm: 1.25,
      reverse: true,
      painted: true,
      seed: 73,
    }),
    "crete-no-2-final--granite-crystals--tile60mm-depth1.25mm-reversed-painted-seed73.stl",
  );
  assert.equal(
    texturePngFilename({
      pattern: "granite-crystals",
      seed: 73,
      density: 3,
      contrast: 1.25,
      detail: 0.5,
    }),
    "granite-crystals--seed73-density3-contrast1.25-grain0.5.png",
  );
  assert.equal(
    texturePngFilename({
      pattern: "strata",
      seed: 5,
      density: 4,
      contrast: 1,
      rotation: 26.56505,
    }),
    "strata--seed5-density4-contrast1-rot26.6.png",
  );
});

test("rotation snaps to angles whose PNG still tiles", () => {
  assert.equal(seamlessTurn(0).repeats, 1);
  assert.equal(seamlessTurn(2).degrees, 0);
  assert.equal(seamlessTurn(90).repeats, 1);
  assert.equal(seamlessTurn(-180).repeats, 1);
  assert.equal(seamlessTurn(45).repeats, Math.SQRT2);
  const turn = seamlessTurn(27);
  assert.ok(Math.abs(turn.degrees - 26.565) < 0.01);
  assert.ok(Math.abs(turn.repeats - Math.sqrt(5)) < 1e-12);
  for (let degrees = -180; degrees <= 180; degrees++)
    assert.ok(
      Math.abs(seamlessTurn(degrees).degrees - degrees) <= 7.2 ||
        Math.abs(Math.abs(seamlessTurn(degrees).degrees) - 180) < 1e-9,
      `${degrees}°`,
    );
});

test("rotated height maps keep the pattern and wrap seamlessly", () => {
  const tile = makeHeightMap({ pattern: "strata", seed: 9, density: 5 }, 64);
  assert.equal(rotateHeightMap(tile, seamlessTurn(0)), tile);
  const quarter = rotateHeightMap(tile, seamlessTurn(90));
  assert.equal(quarter.size, 64);
  assert.notDeepEqual(quarter.pixels, tile.pixels);
  assert.deepEqual(
    [...quarter.pixels].sort((a, b) => a - b),
    [...tile.pixels].sort((a, b) => a - b),
  );
  const smooth = { size: 64, pixels: new Uint8Array(64 * 64) };
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++)
      smooth.pixels[y * 64 + x] = Math.round(
        127.5 +
          127.5 *
            Math.sin((2 * Math.PI * x) / 64) *
            Math.cos((4 * Math.PI * y) / 64),
      );
  for (const degrees of [27, 45, -34]) {
    const rotated = rotateHeightMap(smooth, seamlessTurn(degrees), 96);
    // Wrapping across an edge steps no further than one pixel inside.
    let inside = 0,
      seam = 0;
    for (let i = 0; i < 96; i++) {
      const at = (x: number, y: number) => rotated.pixels[y * 96 + x];
      for (let x = 1; x < 96; x++)
        inside = Math.max(
          inside,
          Math.abs(at(x, i) - at(x - 1, i)),
          Math.abs(at(i, x) - at(i, x - 1)),
        );
      seam = Math.max(
        seam,
        Math.abs(at(0, i) - at(95, i)),
        Math.abs(at(i, 0) - at(i, 95)),
      );
    }
    assert.ok(seam <= inside + 2, `${degrees}°: ${seam} > ${inside}`);
  }
});

test("rock presets are distinct, seeded and continuous across tile seams", () => {
  const maps = new Set<string>();
  for (const pattern of Object.keys(
    ROCK_PATTERNS,
  ) as (keyof typeof ROCK_PATTERNS)[]) {
    const recipe = { pattern, seed: 73, density: 5 };
    const tile = makeHeightMap(recipe, 64);
    assert.deepEqual(tile, makeHeightMap(recipe, 64));
    assert.notDeepEqual(tile, makeHeightMap({ ...recipe, detail: 0 }, 64));
    maps.add(Buffer.from(tile.pixels).toString("base64"));
    const height = makeRockSampler(pattern, 73, 5, 0.5);
    assert.ok(Math.abs(height(0, 0.37) - height(1, 0.37)) < 1e-9);
    assert.ok(Math.abs(height(0.42, 0) - height(0.42, 1)) < 1e-9);
  }
  assert.equal(maps.size, Object.keys(ROCK_PATTERNS).length);
});

test("a fast stroke paints a continuous path with feathered edges and can be erased", () => {
  const mask = createPaintMask({ x: -20, y: -20 }, { x: 20, y: 20 }, false);
  const start = { x: -10, y: 0 },
    end = { x: 10, y: 0 };
  paintSegment(mask, start, end, { radius: 7, softness: 0.7, erase: false });
  assert.equal(sampleCoverage(mask, 0, 0), 1);
  const feather = sampleCoverage(mask, 0, 5);
  assert.ok(feather > 0 && feather < 1);
  assert.equal(sampleCoverage(mask, 0, 9), 0);
  paintSegment(mask, start, end, { radius: 3, softness: 0.4, erase: true });
  assert.equal(sampleCoverage(mask, 0, 0), 0);
  assert.equal(sampleCoverage(mask, 0, 5), feather);
});

test("sweeping strata is deterministic, sparse, and samples periodically", () => {
  const recipe = { pattern: "sweeping-strata", density: 2, seed: 73 } as const;
  const tile = makeHeightMap(recipe, 128);
  assert.deepEqual(tile, makeHeightMap(recipe, 128));
  assert.notDeepEqual(tile, makeHeightMap({ ...recipe, seed: 74 }, 128));
  const covered = tile.pixels.reduce(
    (count, value) => count + Number(value > 0),
    0,
  );
  assert.ok(covered > 0 && covered < tile.pixels.length / 10);
  assert.equal(sampleHeight(tile, -1e-18, -1e-18), sampleHeight(tile, 0, 0));
  for (let row = 0; row < 128; row++) {
    assert.equal(
      sampleHeight(tile, -0.125, row / 128),
      sampleHeight(tile, 0.875, row / 128),
    );
  }
});

test("displacement preserves the back and keeps shared edges together", () => {
  const source = new BufferGeometry();
  source.setAttribute(
    "position",
    new Float32BufferAttribute(
      [
        0, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 8, 4, 0, 8, 0, 4, 8, 4, 0, 8, 4, 4, 8,
        0, 4, 8,
      ],
      3,
    ),
  );
  const surface = refineSurface(source, 3.9);
  const tile = { size: 2, pixels: new Uint8Array([255, 255, 255, 255]) };
  const result = displaceSurface(surface, tile, {
    depthMm: 0.5,
    tileMm: 20,
    direction: -1,
    baseline: 0,
  });
  const points = result.getAttribute("position");
  const original = surface.getAttribute("position");
  assert.equal(points.count, 36);
  let shared = 0;
  for (let i = 0; i < points.count; i++) {
    assert.equal(points.getZ(i), original.getZ(i) === 0 ? 0 : 7.5);
    if (points.getX(i) === 2 && points.getY(i) === 2 && points.getZ(i) === 7.5)
      shared++;
  }
  assert.ok(shared > 1);
  assert.equal(source.getAttribute("position").getZ(3), 8);
});

test("texture scale spaces the relief across the same hold footprint", () => {
  const surface = new BufferGeometry();
  surface.setAttribute(
    "position",
    new Float32BufferAttribute([0, 0, 0, 10, 0, 8, 0, 10, 8], 3),
  );
  const tile = { size: 2, pixels: new Uint8Array([0, 255, 0, 255]) };
  for (const [tileMm, expectedZ] of [
    [20, 9],
    [40, 8.5],
  ]) {
    const textured = displaceSurface(surface, tile, {
      tileMm,
      depthMm: 1,
      direction: 1,
      baseline: 0,
    });
    const points = textured.getAttribute("position");
    assert.deepEqual([points.getX(1), points.getY(2)], [10, 10]);
    assert.equal(points.getZ(1), expectedZ);
    assert.equal(points.getZ(0), 0);
  }
  assert.equal(surface.getAttribute("position").getZ(1), 8);
});

test("a mirrored hold's PNG is the same tile the other way round", () => {
  const map = makeHeightMap(
    { pattern: "sweeping-strata", seed: 3, density: 2 },
    64,
  );
  const flipped = flipHeightMap(map);
  assert.notDeepEqual(flipped.pixels, map.pixels);
  assert.deepEqual(flipHeightMap(flipped).pixels, map.pixels);
  for (const [u, v] of [
    [0, 0],
    [0.13, 0.7],
    [2.49, -0.31],
  ])
    assert.ok(
      Math.abs(sampleHeight(map, u, v) - sampleHeight(flipped, -u, v)) < 1e-9,
    );
});

test("a file's name says what was done to the hold", () => {
  const hold = "jug.stl";
  assert.equal(plainStlFilename({ hold }), "jug.stl");
  assert.equal(
    plainStlFilename({ hold, mirrored: true, drilled: true }),
    "jug-mirrored-drilled.stl",
  );
});

test("fine drilled detail does not cost a flat face its texture", () => {
  // A 160 x 80 mm face, half of it one triangle and the other half a fan of
  // 100 slivers from one corner, as cutting a round hole leaves them.
  const corners = [0, 0, 0, 160, 0, 0, 160, 80, 0];
  for (let i = 0; i < 100; i++) {
    const [y, z] = [0.8 * i, 0.8 * (i + 1)];
    corners.push(0, 80, 0, 2 * y, y, 0, 2 * z, z, 0);
  }
  const source = new BufferGeometry();
  source.setAttribute("position", new Float32BufferAttribute(corners, 3));
  const budget = 120_000;
  const surface = refineSurface(source, 1.6, budget).getAttribute("position");
  assert.ok(surface.count / 3 <= budget);
  // Every triangle is small and still faces its way, and together they cover
  // what they did.
  let area = 0;
  for (let i = 0; i < surface.count; i += 3) {
    const [a, b, c] = [i, i + 1, i + 2].map((v) => [
      surface.getX(v),
      surface.getY(v),
    ]);
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ])
      assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 2.5);
    area +=
      Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) /
      2;
  }
  assert.ok(Math.abs(area - 160 * 80) < 1);
});

test("a refined solid has no cracks, however unevenly it was meshed", () => {
  // A long box with one corner nicked by a tiny triangle fan.
  const v = [
    [0, 0, 0],
    [97, 0, 0],
    [97, 13, 0],
    [0, 13, 0],
    [0, 0, 7],
    [97, 0, 7],
    [97, 13, 7],
    [0, 13, 7],
    [0.3, 0.2, 7.1],
  ];
  const faces = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 8],
    [5, 6, 8],
    [6, 7, 8],
    [7, 4, 8],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ];
  const source = new BufferGeometry();
  source.setAttribute(
    "position",
    new Float32BufferAttribute(
      faces.flat().flatMap((i) => v[i]),
      3,
    ),
  );
  for (const budget of [500, 20_000]) {
    const points = refineSurface(source, 0.9, budget).getAttribute("position");
    assert.ok(points.count / 3 <= budget && points.count / 3 > budget / 4);
    const edges = new Map<string, number>();
    const key = (i: number) =>
      `${points.getX(i)},${points.getY(i)},${points.getZ(i)}`;
    for (let i = 0; i < points.count; i += 3)
      for (let j = 0; j < 3; j++) {
        const [a, b] = [key(i + j), key(i + ((j + 1) % 3))];
        const way = a < b ? 1 : -1;
        const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
        edges.set(edge, (edges.get(edge) ?? 0) + way);
      }
    assert.ok([...edges.values()].every((sum) => sum === 0));
  }
});
