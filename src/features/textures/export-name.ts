import type { TexturePattern } from "./height-map";

function filenamePart(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

export function texturePngFilename(settings: {
  pattern: TexturePattern;
  seed: number;
  density: number;
  contrast: number;
  detail?: number;
  rotation?: number;
  mirrored?: boolean;
}) {
  const { pattern, seed, density, contrast, detail, rotation = 0 } = settings;
  const grain = detail === undefined ? "" : `-grain${detail}`;
  const turn = rotation ? `-rot${Math.round(rotation * 10) / 10}` : "";
  const side = settings.mirrored ? "-mirrored" : "";
  return `${pattern}--seed${seed}-density${density}-contrast${contrast}${grain}${turn}${side}.png`;
}

// What a hold's file has had done to it: jug.stl drilled and mirrored is
// jug-mirrored-drilled.stl.
function holdName({ hold, mirrored, drilled }: HoldExport) {
  const name = filenamePart(hold.replace(/\.stl$/i, "")) || "hold";
  return `${name}${mirrored ? "-mirrored" : ""}${drilled ? "-drilled" : ""}`;
}

interface HoldExport {
  hold: string;
  mirrored?: boolean;
  drilled?: boolean;
}

export function plainStlFilename(settings: HoldExport) {
  return `${holdName(settings)}.stl`;
}

export function texturedStlFilename(
  settings: HoldExport & {
    pattern: TexturePattern;
    tileMm: number;
    depthMm: number;
    reverse: boolean;
    painted: boolean;
    seed: number;
  },
) {
  const { pattern, tileMm, depthMm, reverse, painted, seed } = settings;
  const mode = `${reverse ? "-reversed" : ""}${painted ? "-painted" : ""}`;
  return `${holdName(settings)}--${pattern}--tile${tileMm}mm-depth${depthMm}mm${mode}-seed${seed}.stl`;
}
