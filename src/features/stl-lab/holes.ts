// The STL Lab's screw and bolt holes: how they are asked for, and where the
// texture has to keep off them.
import {
  CUSTOM_HOLES,
  holeAxis,
  holeDiameters,
  parseHoles,
} from "@/features/hold-lab/custom-mounting";
import type { Parameters } from "@/features/hold-lab/api";
import type { MountingHole } from "@/features/textures/mounting-holes";
import hardware from "../../../tools/hold_hardware.json";

export type HoleMode = "none" | "auto" | "hand";

// How many to fit, or null to let the hold's size decide.
export type HoleCounts = { bolts: number; screws: number };

// The most the generator fits (MAX_AUTO_* in tools/stl_drill.py).
export const MAX_AUTO = { bolts: 4, screws: 6 } as const;

// The labs' own sliders, less what their help says of a lab's one bolt.
const HELP: Record<string, string> = {
  bolt_diameter: "The default clears an M10 bolt.",
  bolt_head_diameter: "Flat at the bottom, for the bolt's head or its washer.",
};
export const HARDWARE = {
  defaults: hardware.defaults,
  controls: hardware.controls.map((control) => ({
    ...control,
    help: HELP[control.key] ?? control.help,
  })),
};

// The sizes as they will be drilled: a head's recess always clears its
// screw's hole (parse_settings in tools/stl_drill.py).
export function drilledSizes(sizes: Parameters): Parameters {
  return {
    ...sizes,
    head_diameter: Math.max(
      Number(sizes.head_diameter),
      Number(sizes.shank_diameter) + hardware.head_over_shank,
    ),
  };
}

// What /api/drill is asked for, or null for a hold left as it is.
export function drillSettings(
  mode: HoleMode,
  counts: HoleCounts | null,
  placed: string,
  sizes: Parameters,
): Record<string, unknown> | null {
  const drill = drilledSizes(sizes);
  if (mode === "auto")
    return { ...drill, auto: counts ? [counts.bolts, counts.screws] : "best" };
  return mode === "hand" && placed
    ? { ...drill, [CUSTOM_HOLES]: placed }
    : null;
}

// Each hole as the texture sees it: a column as wide as its recess, along
// the way it runs.
export function clearances(text: string, sizes: Parameters): MountingHole[] {
  const drill = drilledSizes(sizes);
  return parseHoles(text).map((hole) => ({
    x: hole.x,
    y: hole.y,
    radius: holeDiameters(drill, hole).head / 2,
    ...(hole.angle && { axis: holeAxis(hole) }),
  }));
}

export function countHoles(text: string): HoleCounts {
  const holes = parseHoles(text);
  const bolts = holes.filter(({ bolt }) => bolt).length;
  return { bolts, screws: holes.length - bolts };
}

// "2 bolts and 1 screw"
export function holeWords({ bolts, screws }: HoleCounts) {
  return [[bolts, "bolt"] as const, [screws, "screw"] as const]
    .filter(([count]) => count)
    .map(([count, word]) => `${count} ${word}${count === 1 ? "" : "s"}`)
    .join(" and ");
}
