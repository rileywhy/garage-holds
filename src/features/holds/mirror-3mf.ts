// A 3MF mirrored the way a slicer's own mirror tool does it: the objects
// stay as they are and each one's placement in the build is reflected, across
// the middle of what it places, so the copy lies where the original did. A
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
  const part = async (path: string) => {
    const at = named(path.replace(/^\/+/, ""));
    return at < 0 ? "" : text(at);
  };
  const model = await mirrorBuild(await text(root), plates, part);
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

// A placement: twelve numbers, the rows of a matrix that a point is
// multiplied onto from the left. So the first of every three numbers is what
// ends up in X, and the last three are the offset.
function placementOf(tag: string) {
  const values = (attribute(tag, "transform") ?? IDENTITY)
    .trim()
    .split(/\s+/)
    .map(Number);
  if (values.length !== 12 || !values.every(Number.isFinite))
    throw new Error("This 3MF has a malformed placement.");
  return values;
}

// The model part's XML with every build item reflected in X, each across its
// own middle (in place) or all across the middle of what prints. `part`
// reads another model part, for the objects that slicers keep there.
export async function mirrorBuild(
  model: string,
  inPlace: boolean,
  part: (path: string) => Promise<string>,
): Promise<string> {
  // The build comes last, after what can be a hundred megabytes of mesh.
  const start = Math.max(
    model.lastIndexOf("<build"),
    model.lastIndexOf(":build>") < 0 ? -1 : model.search(/<[\w-]+:build\b/),
  );
  const build = start < 0 ? "" : model.slice(start);
  const items = [...build.matchAll(ITEM)].map(([tag]) => ({
    placement: placementOf(tag),
    prints: !/^(?:0|false)$/.test(attribute(tag, "printable") ?? ""),
    id: attribute(tag, "objectid") ?? "",
    path: pathOf(tag),
  }));
  if (!items.length) throw new Error("This 3MF prints nothing.");
  const measure = measurer(model, part);
  const spans: Span[] = [];
  for (const { placement, id, path } of items)
    // A shape that cannot be measured is taken to lie round its own origin.
    spans.push(
      (await measure(id, path, across(placement), placement[9]).catch(
        () => undefined,
      )) ?? [placement[9], placement[9]],
    );
  const printing = spans.filter((_, at) => items[at].prints);
  const all = joined(printing.length ? printing : spans);
  let item = 0;
  return (
    model.slice(0, start) +
    build.replace(ITEM, (tag) => {
      const [low, high] = inPlace ? spans[item] : all;
      const transform = items[item++].placement
        .map((value, at) =>
          at === 9
            ? // To a millionth of a millimetre, so that mirroring twice is
              // where it started and not a rounding error away.
              Number((low + high - value).toFixed(6))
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

type Span = [low: number, high: number];
type Direction = [number, number, number];

const joined = (spans: Span[]): Span => [
  Math.min(...spans.map(([low]) => low)),
  Math.max(...spans.map(([, high]) => high)),
];

const across = (placement: number[]): Direction => [
  placement[0],
  placement[3],
  placement[6],
];

// The part an object is kept in, under whatever name the file gives the
// production extension.
const pathOf = (tag: string) =>
  tag.match(/\s[\w-]+:path\s*=\s*(["'])(.*?)\1/)?.[2];

const VERTEX = /<(?:[\w-]+:)?vertex\b[^>]*>/g;
const COMPONENT = /<(?:[\w-]+:)?component\b[^>]*>/g;
const COORDINATES = ["x", "y", "z"].map(
  (name) => new RegExp(`\\s${name}\\s*=\\s*["']\\s*([^"'\\s]+)`),
);
// Objects made of objects, no deeper than any slicer nests them: a file
// whose objects hold each other would never end.
const DEEPEST = 8;

interface Shape {
  corners: Float64Array;
  components: { id: string; path?: string; placement: number[] }[];
}

// Measures how far an object reaches along a direction: undefined when the
// file does not say.
function measurer(model: string, part: (path: string) => Promise<string>) {
  const parts = new Map([["", objectsIn(model)]]);
  const shapes = new Map<string, Shape | undefined>();

  async function shapeOf(id: string, path: string) {
    const key = `${path}#${id}`;
    if (!shapes.has(key)) {
      if (!parts.has(path)) parts.set(path, objectsIn(await part(path)));
      shapes.set(key, readShape(parts.get(path)!.get(id)));
    }
    return shapes.get(key);
  }

  return async function measure(
    id: string,
    path = "",
    [x, y, z]: Direction,
    offset: number,
    depth = 0,
  ): Promise<Span | undefined> {
    const shape = depth > DEEPEST ? undefined : await shapeOf(id, path);
    if (!shape) return undefined;
    let low = Infinity;
    let high = -Infinity;
    const { corners } = shape;
    for (let i = 0; i < corners.length; i += 3) {
      const at =
        corners[i] * x + corners[i + 1] * y + corners[i + 2] * z + offset;
      if (at < low) low = at;
      if (at > high) high = at;
    }
    for (const component of shape.components) {
      const m = component.placement;
      const row = (at: number) => m[at] * x + m[at + 1] * y + m[at + 2] * z;
      const span = await measure(
        component.id,
        component.path ?? path,
        [row(0), row(3), row(6)],
        row(9) + offset,
        depth + 1,
      );
      if (!span) continue;
      low = Math.min(low, span[0]);
      high = Math.max(high, span[1]);
    }
    return low <= high ? [low, high] : undefined;
  };
}

// What each object in a model part holds, by the object's id. Goes from the
// end of one to the start of the next, past the mesh between.
function objectsIn(model: string) {
  const objects = new Map<string, string>();
  const open = /<((?:[\w-]+:)?)object\b[^>]*>/g;
  for (let tag = open.exec(model); tag; tag = open.exec(model)) {
    const end = model.indexOf(`</${tag[1]}object>`, open.lastIndex);
    if (end < 0) break;
    objects.set(
      attribute(tag[0], "id") ?? "",
      model.slice(open.lastIndex, end),
    );
    open.lastIndex = end;
  }
  return objects;
}

function readShape(object?: string): Shape | undefined {
  if (object === undefined) return undefined;
  const corners: number[] = [];
  for (const [tag] of object.matchAll(VERTEX))
    for (const coordinate of COORDINATES)
      corners.push(Number(tag.match(coordinate)?.[1]));
  if (!corners.every(Number.isFinite)) return undefined;
  return {
    corners: Float64Array.from(corners),
    components: [...object.matchAll(COMPONENT)].map(([tag]) => ({
      id: attribute(tag, "objectid") ?? "",
      path: pathOf(tag),
      placement: placementOf(tag),
    })),
  };
}
