// A hold on its way to and from the drill: corners shared, then deflated,
// because an STL repeats every corner and Vercel caps a request at 4.5 MB.
// The layout is described in tools/stl_drill.py, the other end.
import { BufferGeometry, Float32BufferAttribute } from "three";
import { pipeBytes } from "@/lib/pipe-bytes";

export interface PackedMesh {
  positions: Float32Array;
  indices: Uint32Array;
}

// What the function accepts (MAX_BODY in tools/stl_drill.py).
export const MAX_PACKED_BYTES = 4_300_000;

// An STL's loose triangles as shared corners. Only identical corners are
// joined; a triangle left with two the same has no area and is dropped.
export function weld(corners: ArrayLike<number>): PackedMesh {
  const count = Math.floor(corners.length / 9) * 3;
  const points = new Float32Array(count * 3);
  // Adding zero turns -0 into 0, which would otherwise not match it.
  for (let i = 0; i < points.length; i++) points[i] = corners[i] + 0;
  const bits = new Uint32Array(points.buffer);
  // Open addressing: slot -> vertex + 1. A Map keyed by text is far slower
  // on a scan of a million corners.
  let size = 1024;
  while (size < count * 2) size *= 2;
  const table = new Uint32Array(size);
  const positions = new Float32Array(points.length);
  const kept = new Uint32Array(positions.buffer);
  const indices = new Uint32Array(count);
  let vertices = 0;
  for (let i = 0; i < count; i++) {
    const [x, y, z] = [bits[i * 3], bits[i * 3 + 1], bits[i * 3 + 2]];
    let hash = Math.imul(x, 73856093) ^ Math.imul(y, 19349663);
    hash = Math.imul(hash ^ Math.imul(z, 83492791), 0x9e3779b1);
    let slot = (hash ^ (hash >>> 15)) & (size - 1);
    for (;;) {
      const at = table[slot] - 1;
      if (at < 0) {
        kept.set([x, y, z], vertices * 3);
        table[slot] = ++vertices;
        indices[i] = vertices - 1;
        break;
      }
      if (
        kept[at * 3] === x &&
        kept[at * 3 + 1] === y &&
        kept[at * 3 + 2] === z
      ) {
        indices[i] = at;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }
  let end = 0;
  for (let i = 0; i < count; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
    if (a === b || b === c || c === a) continue;
    indices[end] = a;
    indices[end + 1] = b;
    indices[end + 2] = c;
    end += 3;
  }
  return {
    positions: positions.slice(0, vertices * 3),
    indices: indices.slice(0, end),
  };
}

const through = async (
  bytes: ArrayBuffer,
  stream: CompressionStream | DecompressionStream,
) => (await pipeBytes(new Uint8Array(bytes), stream)).buffer;

const HEADER = 12;

export async function packMesh(
  { positions, indices }: PackedMesh,
  settings: object,
): Promise<ArrayBuffer> {
  let text = JSON.stringify(settings);
  while (new TextEncoder().encode(text).length % 4) text += " ";
  const words = new TextEncoder().encode(text);
  const data = new ArrayBuffer(
    HEADER + words.length + positions.byteLength + indices.byteLength,
  );
  const header = new DataView(data);
  header.setUint32(0, positions.length / 3, true);
  header.setUint32(4, indices.length / 3, true);
  header.setUint32(8, words.length, true);
  new Uint8Array(data).set(words, HEADER);
  const start = HEADER + words.length;
  new Float32Array(data, start, positions.length).set(positions);
  new Uint32Array(data, start + positions.byteLength, indices.length).set(
    indices,
  );
  return through(data, new CompressionStream("deflate"));
}

export async function unpackMesh(
  packed: ArrayBuffer,
): Promise<PackedMesh & { settings: Record<string, unknown> }> {
  const data = await through(packed, new DecompressionStream("deflate"));
  const incomplete = "The drilled hold did not arrive in one piece. Try again.";
  if (data.byteLength < HEADER) throw new Error(incomplete);
  const header = new DataView(data);
  const vertices = header.getUint32(0, true);
  const triangles = header.getUint32(4, true);
  const start = HEADER + header.getUint32(8, true);
  if (data.byteLength !== start + 12 * (vertices + triangles))
    throw new Error(incomplete);
  return {
    settings: JSON.parse(
      new TextDecoder().decode(new Uint8Array(data, HEADER, start - HEADER)),
    ),
    positions: new Float32Array(data, start, vertices * 3),
    indices: new Uint32Array(data, start + vertices * 12, triangles * 3),
  };
}

// Rows of three, as the hole editor reads a mesh.
export function rows(values: ArrayLike<number>): number[][] {
  return Array.from({ length: values.length / 3 }, (_, i) => [
    values[i * 3],
    values[i * 3 + 1],
    values[i * 3 + 2],
  ]);
}

// Loose triangles less any with two corners the same, which have no area
// but read as a gap in the file. Splitting a triangle a hair wide makes
// them. The two either side of a pinched edge go together, so a closed hold
// stays closed.
export function withoutPinched(geometry: BufferGeometry): BufferGeometry {
  const points = geometry.getAttribute("position").array;
  const same = (a: number, b: number) =>
    points[a] === points[b] &&
    points[a + 1] === points[b + 1] &&
    points[a + 2] === points[b + 2];
  const kept = new Float32Array(points.length);
  let end = 0;
  for (let i = 0; i < points.length; i += 9) {
    if (same(i, i + 3) || same(i + 3, i + 6) || same(i + 6, i)) continue;
    for (let j = 0; j < 9; j++) kept[end++] = points[i + j];
  }
  if (end === points.length) return geometry;
  const clean = new BufferGeometry();
  clean.setAttribute(
    "position",
    new Float32BufferAttribute(kept.subarray(0, end), 3),
  );
  clean.computeVertexNormals();
  return clean;
}
