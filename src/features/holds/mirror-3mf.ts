// A 3MF mirrored the way a slicer's own mirror tool does it: the objects
// stay as they are and each one's placement in the build is reflected. A
// reader keeps the outside facing out when a placement reflects (3MF core
// specification, 3.3). Meshes, paint and print settings are not touched.
import { openZip, readEntry, repack, writeZip } from "./zip";

const START_PART =
  "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel";
const IDENTITY = "1 0 0 0 1 0 0 0 1 0 0 0";

export async function mirror3mf(data: ArrayBuffer): Promise<ArrayBuffer> {
  const entries = openZip(data);
  const named = (name: string) =>
    entries.findIndex(
      (entry) => entry.name.toLowerCase() === name.toLowerCase(),
    );
  // A sliced file also carries the printer's moves, for the hold as it was.
  if (entries.some(({ name }) => /\.gcode$/i.test(name)))
    throw new Error("This 3MF is already sliced.");
  const text = async (at: number) =>
    new TextDecoder().decode(await readEntry(entries[at]));
  const rels = named("_rels/.rels");
  const root = named(
    (rels >= 0 && startPart(await text(rels))) || "3D/3dmodel.model",
  );
  if (root < 0) throw new Error("This 3MF has no model.");
  // Bambu Studio and Orca lay several plates out side by side, so there each
  // object flips where it lies. Elsewhere the build may be one arrangement.
  const plates = named("Metadata/model_settings.config") >= 0;
  const model = mirrorBuild(await text(root), plates);
  entries[root] = await repack(entries[root], new TextEncoder().encode(model));
  return writeZip(entries);
}

function startPart(rels: string) {
  for (const [tag] of rels.matchAll(/<(?:[\w-]+:)?Relationship\b[^>]*>/g))
    if (attribute(tag, "Type") === START_PART)
      return attribute(tag, "Target")?.replace(/^\/+/, "");
}

const attribute = (tag: string, name: string) =>
  tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`))?.[2];

const ITEM = /<(?:[\w-]+:)?item\b[^>]*>/g;

// The model part's XML with every build item reflected in X, each across
// its own origin (in place) or all across the middle of them.
export function mirrorBuild(model: string, inPlace: boolean): string {
  // The build comes last, after what can be a hundred megabytes of mesh.
  const start = Math.max(
    model.lastIndexOf("<build"),
    model.lastIndexOf(":build>") < 0 ? -1 : model.search(/<[\w-]+:build\b/),
  );
  const build = start < 0 ? "" : model.slice(start);
  const placements = [...build.matchAll(ITEM)].map(([tag]) => {
    const values = (attribute(tag, "transform") ?? IDENTITY)
      .trim()
      .split(/\s+/)
      .map(Number);
    if (values.length !== 12 || !values.every(Number.isFinite))
      throw new Error("This 3MF has a malformed placement.");
    return values;
  });
  if (!placements.length) throw new Error("This 3MF prints nothing.");
  const middle =
    placements.reduce((sum, values) => sum + values[9], 0) / placements.length;
  let item = 0;
  return (
    model.slice(0, start) +
    build.replace(ITEM, (tag) => {
      // Rows of a matrix a point is multiplied onto from the left, so the
      // first of every three numbers is what ends up in X.
      const transform = placements[item++]
        .map((value, at) =>
          at === 9
            ? inPlace
              ? value
              : 2 * middle - value
            : at % 3
              ? value
              : 0 - value,
        )
        .join(" ");
      return attribute(tag, "transform") === undefined
        ? tag.replace(
            /\s*\/?>$/,
            (close) => ` transform="${transform}"${close.trim()}`,
          )
        : tag.replace(
            /(\stransform\s*=\s*)(["']).*?\2/,
            (_, name: string) => `${name}"${transform}"`,
          );
    })
  );
}
