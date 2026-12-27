import { KIND_LABELS, type Kind } from "@/features/hold-lab/api";
import type { ModelFile } from "@/features/holds/types";
import { MAX_STL_PREVIEW_BYTES } from "@/features/holds/stl-limits";

// In the order the menu lists them.
export const SOURCE_GROUPS = [
  "Lab presets",
  "Saved holds",
  "My uploads",
  "This browser",
] as const;
export type SourceGroup = (typeof SOURCE_GROUPS)[number];

export interface HoldSourceOption {
  id: string;
  label: string;
  link: string;
  group: SourceGroup;
  lab?: Kind;
}

export function canImportPreset(lab: string): lab is Kind {
  return Object.hasOwn(KIND_LABELS, lab);
}

export function canImportStl(file: ModelFile) {
  return (
    file.extension.replace(/^\./, "").toLowerCase() === "stl" &&
    file.bytes <= MAX_STL_PREVIEW_BYTES &&
    Boolean(file.url)
  );
}

// The STL Lab, opened on a saved hold or preset.
export function stlLabHref(source: "hold" | "preset", id: string) {
  return `/make/texture?${new URLSearchParams({ [source]: id })}`;
}
