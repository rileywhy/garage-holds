import { useId } from "react";
import { GENERATORS } from "@/features/labs/labs";
import type { Kind, Parameters, Preview } from "./api";
import {
  type DrapedFinger,
  FINGER,
  drapeFinger,
  fingerRest,
  fingerShape,
  placeFinger,
} from "./fingers";

// The centre cross-section with the wall on the left, as a plain SVG. The
// crimp's drawing marks the edge depth between the grip points its
// generator reports; the others show the body with a caption. The pinch's
// section runs across the hold, so its two gripping sides are the top and
// bottom of the drawing. Every drawing carries a finger to scale (see
// fingers.ts), its tip toward the wall and its segments bent over the hold.
export function Profile({
  data,
  kind,
  parameters,
}: {
  data: Preview;
  kind: Kind;
  parameters: Parameters;
}) {
  const parts = data.profiles ?? [data.profile];
  const finger = fingerOn(
    kind,
    parts,
    kind === "crimp" ? parameters : (data.parameters ?? {}),
  );
  const [pad, middle] = FINGER.pads;
  return (
    <>
      {kind === "crimp" ? (
        <CrimpProfile data={data} finger={finger} parameters={parameters} />
      ) : (
        <HoldProfile data={data} finger={finger} kind={kind} />
      )}
      <p className="small-note">
        The finger touches about {finger.pads}{" "}
        {finger.pads === 1 ? "pad" : "pads"} of the hold. It is to scale, about
        median size: {pad} mm to the first crease and {pad + middle} mm to the
        second.
      </p>
    </>
  );
}

type Finger = DrapedFinger & {
  shape: ReturnType<typeof fingerShape>;
  bounds: { low: number; high: number; depth: number };
};

// The finger on a drawing, and the room it needs there.
function fingerOn(
  kind: Kind,
  parts: [number, number][][],
  p: Parameters,
): Finger {
  const placed = placeFinger(
    parts,
    fingerRest(kind, parts, p),
    FINGER.thickness[1],
  );
  const draped = drapeFinger(parts, placed);
  const shape = fingerShape(draped);
  return {
    ...draped,
    shape,
    bounds: {
      low: Math.min(...shape.body.map(([y]) => y)),
      high: Math.max(...shape.body.map(([y]) => y)),
      depth: Math.max(...shape.body.map(([, z]) => z)),
    },
  };
}

// The finger as an X-ray: its bones showing pale through the flesh.
function FingerDrawing({
  finger: { shape },
  px,
  py,
}: {
  finger: Finger;
  px: (z: number) => number;
  py: (y: number) => number;
}) {
  const clip = useId();
  const flesh = outline(shape.body, px, py);
  return (
    <g className="lab-profile-finger">
      <clipPath id={clip}>
        <path d={flesh} />
      </clipPath>
      <path d={flesh} className="lab-profile-flesh" />
      <g clipPath={`url(#${clip})`}>
        {shape.bones.map((bone, index) => (
          <g key={index}>
            <path
              d={outline(bone.outline, px, py)}
              className="lab-profile-bone"
            />
            <path
              d={outline(bone.marrow, px, py)}
              className="lab-profile-marrow"
            />
          </g>
        ))}
      </g>
    </g>
  );
}

function outline(
  profile: [number, number][],
  px: (z: number) => number,
  py: (y: number) => number,
) {
  return (
    profile
      .map(([y, z], index) => `${index ? "L" : "M"}${px(z)},${py(y)}`)
      .join(" ") + " Z"
  );
}

function CrimpProfile({
  data,
  finger,
  parameters,
}: {
  data: Preview;
  finger: Finger;
  parameters: Parameters;
}) {
  const physical = data.design?.parameters ?? parameters;
  const factor = Number(physical.size ?? 100) / 100;
  const edgeDepth = Number((Number(physical.edge_depth) * factor).toFixed(2));
  const lipRadius = Number((Number(physical.lip_radius) * factor).toFixed(2));
  const ys = data.profile.map(([y]) => y);
  const zs = data.profile.map(([, z]) => z);
  // Room above for the finger and the dimension line over them, and in
  // front for the gridlines.
  const low = Math.min(...ys, finger.bounds.low) - 8;
  const high = finger.bounds.high + 22;
  const depth = Math.max(Math.max(...zs) + 15, finger.bounds.depth);
  const scale = Math.min(350 / depth, 190 / (high - low));
  const originX = (480 - Math.max(...zs) * scale) / 2;
  const px = (z: number) => originX + z * scale;
  const py = (y: number) => 24 + (high - y) * scale;
  const [innerY, innerZ] = data.grip_inner ?? [0, 0];
  const [outerY, outerZ] = data.grip_outer ?? [0, 0];
  const dimensionY = py(Math.max(innerY, outerY, finger.bounds.high) + 8);
  const gridlines: number[] = [];
  for (let z = 10; z < depth; z += 10) gridlines.push(z);
  const wallLabelY = (py(high) + py(low)) / 2;
  return (
    <svg
      className="lab-profile"
      viewBox="0 0 480 230"
      role="img"
      aria-label={`Centre cross-section of the ${GENERATORS.crimp.profileNoun}, with the wall on the left`}
    >
      {gridlines.map((z) => (
        <line
          key={z}
          x1={px(z)}
          x2={px(z)}
          y1={py(high)}
          y2={py(low)}
          className="lab-profile-grid"
        />
      ))}
      <path d={outline(data.profile, px, py)} className="lab-profile-body" />
      <FingerDrawing finger={finger} px={px} py={py} />
      <line
        x1={px(0)}
        x2={px(0)}
        y1={py(high)}
        y2={py(low)}
        className="lab-profile-wall"
      />
      <text
        x={px(0) - 16}
        y={wallLabelY}
        textAnchor="middle"
        transform={`rotate(-90 ${px(0) - 16} ${wallLabelY})`}
      >
        wall
      </text>
      <line
        x1={px(innerZ)}
        x2={px(outerZ)}
        y1={dimensionY}
        y2={dimensionY}
        className="lab-profile-dimension"
      />
      {[innerZ, outerZ].map((z) => (
        <line
          key={z}
          x1={px(z)}
          x2={px(z)}
          y1={dimensionY - 4}
          y2={dimensionY + 4}
          className="lab-profile-dimension"
        />
      ))}
      <text
        x={(px(innerZ) + px(outerZ)) / 2}
        y={dimensionY - 8}
        textAnchor="middle"
        className="lab-profile-label"
      >
        {edgeDepth} mm nominal
      </text>
      <text x={240} y={222} textAnchor="middle">
        {physical.incut}° incut · {lipRadius} mm lip radius
        {data.lip_radius != null &&
          data.lip_radius < lipRadius - 0.005 &&
          ` (${data.lip_radius} mm fits)`}
      </text>
    </svg>
  );
}

function caption(kind: Kind, p: Parameters) {
  const mm = (value: number | string | boolean, max = Infinity) =>
    Number(
      Math.min(max, (Number(value) * Number(p.size ?? 100)) / 100).toFixed(2),
    );
  if (kind === "jug" && p.shape === "handlebar")
    return `${mm(p.bar_thickness)} mm bar · ${mm(p.bar_clearance)} mm finger gap · ${mm(p.bar_span)} mm hand room`;
  if (kind === "jug")
    return `${mm(p.edge_depth, 140)} mm reach · ${Number(Number(p.incut).toFixed(1))}° incut`;
  if (kind === "foot")
    return `${mm(p.edge_depth)} mm toe depth · ${p.incut}° bite`;
  if (kind === "pocket")
    return `${p.opening_width} mm opening · ${
      p.through ? "open to the wall" : `${p.pocket_depth} mm deep`
    } · ${p.incut} mm incut`;
  if (kind === "roundpinch")
    return `${mm(p.width)} mm span · ${mm(p.rounding)} mm rounding · incut ${mm(p.thumb_incut)} mm thumb side below, ${mm(p.finger_incut)} mm finger side above`;
  if (kind === "pinch")
    return `${mm(p.width)} mm span · thumb side ${p.thumb_angle}° below · finger side ${p.finger_angle}° above`;
  if (kind === "crack") {
    const flare = Number(p.flare);
    return `${p.shape === "half" ? "One side" : `${mm(p.width)} mm crack`} · ${mm(p.depth)} mm deep · ${
      flare === 0
        ? "parallel"
        : `flared ${flare > 0 ? "out" : "in"} ${Math.abs(flare)}°`
    }`;
  }
  return `${p.incut}° lift · ${p.arc_wrap}° wrap · ${mm(p.projection)} mm depth`;
}

function HoldProfile({
  data,
  finger,
  kind,
}: {
  data: Preview;
  finger: Finger;
  kind: Kind;
}) {
  // An open pocket splits the section in two: draw every outline.
  const parts = data.profiles ?? [data.profile];
  const ys = parts.flat().map(([y]) => y);
  const zs = parts.flat().map(([, z]) => z);
  const low = Math.min(...ys, finger.bounds.low);
  const high = Math.max(...ys, finger.bounds.high);
  const depth = Math.max(...zs, finger.bounds.depth);
  const scale = Math.min(330 / depth, 170 / (high - low));
  const px = (z: number) => 100 + z * scale;
  const py = (y: number) => 25 + (high - y) * scale;
  return (
    <svg
      className="lab-profile"
      viewBox="0 0 480 230"
      role="img"
      aria-label={`Centre cross-section of the ${GENERATORS[kind].profileNoun}, with the wall on the left`}
    >
      <path
        d={parts.map((part) => outline(part, px, py)).join(" ")}
        className="lab-profile-body"
      />
      <FingerDrawing finger={finger} px={px} py={py} />
      <line
        x1={px(0)}
        x2={px(0)}
        y1={py(high) - 8}
        y2={py(low) + 8}
        className="lab-profile-wall"
      />
      <text x={80} y={120} textAnchor="middle" transform="rotate(-90 80 120)">
        wall
      </text>
      <text x={240} y={222} textAnchor="middle">
        {caption(kind, data.parameters ?? {})}
      </text>
    </svg>
  );
}
