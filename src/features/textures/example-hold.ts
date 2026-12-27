import { LatheGeometry, Vector2 } from "three";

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
  // land it on it, so the sample is one closed shape and can be drilled.
  const points = hold.getAttribute("position");
  for (let i = 0; i < points.count; i++)
    points.setXYZ(
      i,
      ...([points.getX(i), points.getY(i), points.getZ(i)].map(
        (value) => Math.round(value * 1e4) / 1e4 + 0,
      ) as [number, number, number]),
    );
  return hold;
}
