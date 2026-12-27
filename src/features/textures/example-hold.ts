import {
  BufferGeometry,
  Float32BufferAttribute,
  LatheGeometry,
  Vector2,
} from "three";

// A sloper's worth of dome, closed, as loose triangles like any STL.
export function exampleHold() {
  const profile = [new Vector2(0, 0)];
  for (let i = 0; i <= 36; i++) {
    const angle = ((i / 36) * Math.PI) / 2;
    profile.push(
      new Vector2(i === 36 ? 0 : 48 * Math.cos(angle), 26 * Math.sin(angle)),
    );
  }
  const hold = new LatheGeometry(profile, 144)
    .rotateX(Math.PI / 2)
    .scale(1.15, 0.78, 1);
  // The last turn of the lathe lands a rounding error away from the first:
  // land it on it. The triangles pinched to nothing at the poles go, so the
  // sample is one closed shape and can be drilled.
  const loose = hold.toNonIndexed().getAttribute("position");
  const kept: number[] = [];
  for (let i = 0; i < loose.count; i += 3) {
    const corners = [i, i + 1, i + 2].map((vertex) =>
      [loose.getX(vertex), loose.getY(vertex), loose.getZ(vertex)].map(
        (value) => Math.round(value * 1e4) / 1e4 + 0,
      ),
    );
    if (new Set(corners.map(String)).size === 3) kept.push(...corners.flat());
  }
  const sample = new BufferGeometry();
  sample.setAttribute("position", new Float32BufferAttribute(kept, 3));
  return sample;
}
