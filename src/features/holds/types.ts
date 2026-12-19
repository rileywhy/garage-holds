import type { License } from "./licenses";
import type { Orientation } from "./orientation";

export const HOLD_TYPES = [
  "Jug",
  "Crimp",
  "Sloper",
  "Pinch",
  "Pocket",
  "Foothold",
] as const;
export const HOLD_SIZES = ["Small", "Medium", "Large"] as const;
export const MOUNT_TYPES = ["Bolt-on", "Screw-on", "Dual mount"] as const;
export const MATERIALS = ["PETG", "PETG-CF", "PLA", "ASA", "Nylon"] as const;
export const SPECIAL_PROCESSES = [
  "Salt annealing (heat treatment in salt)",
  "Printing with liquid resin",
  "Making a pattern to cast holds",
  "Other (describe in notes)",
] as const;
export type HoldType = (typeof HOLD_TYPES)[number];
export const DESIGN_METHODS = ["human-shaped", "generated"] as const;
export type DesignMethod = (typeof DESIGN_METHODS)[number];
export type HoldSize = (typeof HOLD_SIZES)[number];
export type MountType = (typeof MOUNT_TYPES)[number];
export type SpecialProcess = (typeof SPECIAL_PROCESSES)[number];

export interface ModelFile {
  id: string;
  name: string;
  bytes: number;
  extension: string;
  // Short-lived signed download URL; empty when storage is unavailable.
  url: string;
  // A simplified copy for the 3D preview, when the original is over the
  // browser's limits; empty when the original is small enough or no copy
  // has been made yet. Downloads always use `url`.
  previewUrl: string;
  // How previews turn the model (see orientation.ts).
  orientation: Orientation;
}

// What the 3D preview and the card thumbnail should load.
export function previewSource(file: ModelFile) {
  return file.previewUrl || file.url;
}

// Whether the browser can draw this file: an STL, or any other model (a
// 3MF) once the server has made its STL copy. The original of a non-STL
// is never handed to the STL reader.
export function canPreview(file: ModelFile) {
  return file.extension.toLowerCase() === "stl"
    ? Boolean(file.url)
    : Boolean(file.previewUrl);
}

export interface Photo {
  id: string;
  // The original, for cropping and as a fallback.
  url: string;
  // Resampled copies for cards and the design page (see photo-sizes.ts).
  cardUrl: string;
  largeUrl: string;
}

export interface PrintRecipe {
  material: string;
  specialProcess: SpecialProcess | null;
  notes: string;
  textureNotes: string;
  postProcessing: string;
}

// What a creator supplies when uploading or editing. Everything else on a
// Hold is derived by the server.
export interface DesignInput {
  title: string;
  description: string;
  type: HoldType;
  size: HoldSize;
  mount: MountType;
  problemGrade: number | null;
  recipes: PrintRecipe[];
  tags: string[];
  license: License;
  designMethod: DesignMethod;
}

// How a design's reviews add up, for the card and the detail page.
export interface RatingSummary {
  count: number;
  average: number | null;
}

export interface Hold extends DesignInput {
  id: string;
  ownerId: string | null;
  creator: string;
  status: "draft" | "published";
  // The print colour its previews are shown in (see colors.ts).
  color: string;
  photos: Photo[];
  files: ModelFile[];
  rating: RatingSummary;
  createdAt: string;
}

export interface Review {
  id: string;
  holdId: string;
  authorId: string;
  author: string;
  rating: number;
  text: string;
  material: string;
  printSettings: string;
  postProcessing: string;
  problemGrade: number | null;
  createdAt: string;
}

export interface HoldFilters {
  query: string;
  designMethod: DesignMethod | "";
  types: HoldType[];
  sizes: HoldSize[];
  mounts: MountType[];
  materials: string[];
  specialProcesses: SpecialProcess[];
  targetGrade: number | null;
  sort: "featured" | "newest" | "title";
}

export const DEFAULT_FILTERS: HoldFilters = {
  query: "",
  designMethod: "",
  types: [],
  sizes: [],
  mounts: [],
  materials: [],
  specialProcesses: [],
  targetGrade: null,
  sort: "featured",
};
