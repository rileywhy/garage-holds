// A model reflected left for right, for a hold wanted for the other hand. A
// reflection turns every triangle inside out, so each one's winding is
// reversed to keep the outside facing out.
import type { BufferGeometry } from "three";
import { mirror3mf } from "./mirror-3mf";

// An STL's geometry (three vertices to a triangle, no index), in place.
export function mirrorGeometry(geometry: BufferGeometry): BufferGeometry {
  const positions = geometry.getAttribute("position");
  const [x, y, z] = [
    new Float64Array(3),
    new Float64Array(3),
    new Float64Array(3),
  ];
  for (let i = 0; i + 2 < positions.count; i += 3) {
    for (let corner = 0; corner < 3; corner++) {
      x[corner] = 0 - positions.getX(i + corner);
      y[corner] = positions.getY(i + corner);
      z[corner] = positions.getZ(i + corner);
    }
    // First, third, second.
    positions.setXYZ(i, x[0], y[0], z[0]);
    positions.setXYZ(i + 1, x[2], y[2], z[2]);
    positions.setXYZ(i + 2, x[1], y[1], z[1]);
  }
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

const HEADER = 84;
const TRIANGLE = 50;

// A whole STL file, mirrored in its own X. The file keeps its detail, units
// and place on the bed; which axis is crossed does not matter to the shape,
// since every reflection of a solid is the same solid turned.
export function mirrorStl(data: ArrayBuffer): ArrayBuffer {
  const view = new DataView(data);
  const triangles = data.byteLength < HEADER ? 0 : view.getUint32(80, true);
  const length = HEADER + triangles * TRIANGLE;
  // Some binary files also start with "solid", so the size decides first.
  if (length !== data.byteLength && startsWithSolid(data))
    return mirrorAscii(data);
  if (!triangles || length > data.byteLength)
    throw new Error("This STL could not be read.");
  const result = data.slice(0);
  const out = new DataView(result);
  for (let i = 0; i < triangles; i++) {
    const start = HEADER + i * TRIANGLE;
    // The normal, then the corners: first, third, second.
    [0, 12, 36, 24].forEach((from, slot) => {
      const to = start + slot * 12;
      out.setFloat32(to, 0 - view.getFloat32(start + from, true), true);
      for (const axis of [4, 8])
        out.setUint32(
          to + axis,
          view.getUint32(start + from + axis, true),
          true,
        );
    });
  }
  return result;
}

function startsWithSolid(data: ArrayBuffer) {
  const start = new TextDecoder().decode(data.slice(0, 80));
  return /^\s*solid\b/i.test(start);
}

const negated = (x: string) =>
  x.startsWith("-") ? x.slice(1) : `-${x.replace(/^\+/, "")}`;

function mirrorAscii(data: ArrayBuffer): ArrayBuffer {
  let triangles = 0;
  const text = new TextDecoder()
    .decode(data)
    .replace(
      /(facet\s+normal\s+)(\S+)/gi,
      (_, words: string, x: string) => words + negated(x),
    )
    .replace(
      /(vertex\s+)(\S+)(\s+\S+\s+\S+)(\s+)(vertex\s+)(\S+)(\s+\S+\s+\S+)(\s+)(vertex\s+)(\S+)(\s+\S+\s+\S+)/gi,
      (_, ...part: string[]) => {
        triangles++;
        const corner = (at: number) =>
          part[at] + negated(part[at + 1]) + part[at + 2];
        return corner(0) + part[3] + corner(8) + part[7] + corner(4);
      },
    );
  if (!triangles) throw new Error("This STL could not be read.");
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

// The files that can be mirrored. A STEP or a CAD project holds curves and
// sketches that only a CAD program can reflect.
const MIRROR_FILE: Record<
  string,
  (data: ArrayBuffer) => ArrayBuffer | Promise<ArrayBuffer>
> = { stl: mirrorStl, "3mf": mirror3mf };

export function canMirror(extension: string) {
  return Object.hasOwn(MIRROR_FILE, extension.toLowerCase());
}

// A copy of a model file left for right; the one passed in is untouched.
export async function mirrorFile(data: ArrayBuffer, extension: string) {
  return MIRROR_FILE[extension.toLowerCase()](data);
}

// jug.stl → jug-mirrored.stl
export function mirroredName(name: string) {
  return name.replace(/(\.[^.]*)?$/, "-mirrored$1");
}
