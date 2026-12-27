import {
  KIND_LABELS,
  loadSchema,
  post,
  type Kind,
} from "@/features/hold-lab/api";
import {
  hasPinchSettings,
  openingShape,
  readLink,
} from "@/features/lab-link/lab-link";
import { MAX_STL_PREVIEW_BYTES } from "@/features/holds/stl-limits";
import type { BufferGeometry } from "three";
import {
  DEFAULT_ORIENTATION,
  type Orientation,
} from "@/features/holds/orientation";
import { holdGeometry } from "@/features/holds/stl-scene";
import { prepareStlGeometry } from "@/features/holds/stl-geometry";
import { textureHoldFile } from "./hold-action";

export const OTHER_SITES =
  "Only Garage Holds links open here. For a hold on another site, download its STL there and open the file.";

export function parseHoldLink(input: string, origin: string) {
  const text = input.trim();
  // An address copied without its https://.
  const bare = /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(text);
  let url: URL;
  try {
    url = new URL(bare ? `https://${text}` : text, origin);
  } catch {
    throw new Error("That is not a link. Paste a Garage Holds link.");
  }
  if (
    url.origin !== origin &&
    !["https://garageholds.com", "https://www.garageholds.com"].includes(
      url.origin,
    )
  )
    throw new Error(OTHER_SITES);
  const path = url.pathname.replace(/\/$/, "");
  const kind = path.match(/^\/make\/([a-z]+)$/)?.[1];
  if (kind === "pinch" && !hasPinchSettings(url.searchParams.keys()))
    return { kind: "roundpinch" as const, search: "" };
  if (kind && Object.hasOwn(KIND_LABELS, kind))
    return { kind: kind as Kind, search: url.search };
  // A hold's own page, or this lab opened on that hold.
  const hold =
    path === "/make/texture" ? `/holds/${url.searchParams.get("hold")}` : path;
  const id = hold.match(
    /^\/holds\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/i,
  )?.[1];
  if (id) return { id };
  if (path === "/make/custom-shape")
    throw new Error(
      "Custom Shape Lab links do not open here. Download its STL there and open the file.",
    );
  throw new Error(
    "That page has no hold to open. Paste a hold's link, or one copied in a lab.",
  );
}

async function readModel(response: Response) {
  if (!response.ok) throw new Error("Could not download the STL.");
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_STL_PREVIEW_BYTES)
    throw new Error("Choose an STL under 25 MB.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The STL download was empty.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_STL_PREVIEW_BYTES)
        throw new Error("Choose an STL under 25 MB.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const result = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result.buffer;
}

export interface HoldSource {
  label: string;
  // The hold on its back on Z = 0, in millimetres.
  geometry: BufferGeometry;
  // The file it was read from, so it can be laid on another face. A lab
  // builds its holds the right way round already.
  file?: HoldFile;
}
export interface HoldFile {
  data: ArrayBuffer;
  orientation: Orientation;
  // Whether the file's own up is kept (uprightFrame), or the hold is squared
  // to its footprint as the pile's previews are.
  upright: boolean;
}

// A file laid on its flat back. One its creator has turned keeps their
// choice, which they made in the pile's own frame.
export function readHoldFile(
  data: ArrayBuffer,
  label: string,
  orientation: Orientation = DEFAULT_ORIENTATION,
  upright = orientation === DEFAULT_ORIENTATION,
): HoldSource {
  try {
    return {
      label,
      geometry: holdGeometry(data, orientation, upright),
      file: { data, orientation, upright },
    };
  } catch (error) {
    // Our own refusals say what is wrong; the parser's do not.
    if (error instanceof Error && error.message.startsWith("This STL"))
      throw error;
    throw new Error("This file could not be read as an STL.");
  }
}

export async function openHoldFile(file: File): Promise<HoldSource> {
  if (!/\.stl$/i.test(file.name))
    throw new Error(
      "Only STL files open here. Export the hold as an STL from your slicer or CAD first.",
    );
  if (file.size > MAX_STL_PREVIEW_BYTES)
    throw new Error("Choose an STL under 25 MB.");
  return readHoldFile(await file.arrayBuffer(), file.name);
}

export async function loadHoldLink(
  input: string,
  signal: AbortSignal,
): Promise<HoldSource> {
  const link = parseHoldLink(input, window.location.origin);
  if (link.kind) {
    const schema = await loadSchema(link.kind);
    signal.throwIfAborted();
    const design = readLink(link.search, schema.defaults, schema.presets);
    const settings = design?.parameters ?? openingShape(schema).parameters;
    const data = await readModel(
      await post(link.kind, "stl", settings, signal),
    );
    // Generator exports already put the back in the XY plane.
    const geometry = prepareStlGeometry(data);
    const radius = Number(geometry.userData.radius);
    geometry.scale(radius, radius, radius);
    geometry.computeBoundingBox();
    geometry.translate(0, 0, -geometry.boundingBox!.min.z);
    return {
      geometry,
      label: design?.preset ?? `${KIND_LABELS[link.kind]} Lab hold`,
    };
  }
  const model = await textureHoldFile(link.id);
  signal.throwIfAborted();
  if (!model)
    throw new Error(
      "This hold has no STL to open here. If you have one, open the file instead.",
    );
  const data = await readModel(
    await fetch(model.url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    }),
  );
  return readHoldFile(data, model.title, model.orientation);
}
