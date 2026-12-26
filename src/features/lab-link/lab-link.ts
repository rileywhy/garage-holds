import { GENERATOR_LABS } from "@/features/labs/labs";

// Shareable lab links. The settings that differ from the generator's
// defaults ride in the query string, readable and editable by hand:
//
//   /make/crimp?edge_depth=22&incut=35&screws=false
//   /make/foot?preset=rock+tooth
//
// Nothing else is stored: the link is the design. A lab reads the query once
// when it starts, runs the values through the generator's own validation,
// and rewrites the query after every preview so the address bar always
// holds the shape on screen. The defaults come from the generator's schema,
// so the same code serves every lab.

export type LinkValue = number | boolean | string;
export type LinkParameters = Record<string, LinkValue>;

export const PRESET_KEY = "preset";

// Values the generator derives while a switch is on: the fitted screw span,
// the automatic seat, the size-based screw count. They are results, not
// choices, so a link leaves them out and the generator derives them again.
const DERIVED: Record<string, string> = {
  auto_spacing: "screw_spacing",
  auto_seat: "seat_depth",
  auto_screw_count: "screw_count",
};

function same(a: LinkValue, b: LinkValue) {
  return typeof a === "number" && typeof b === "number"
    ? Math.abs(a - b) < 1e-6
    : a === b;
}

// One value from the query, typed like the default it replaces. Anything
// that does not parse is ignored, so a mangled link still opens the lab.
export function parseLinkValue(
  raw: string,
  like: LinkValue,
  key = "",
): LinkValue | null {
  if (typeof like === "boolean") {
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    return null;
  }
  if (typeof like === "number") {
    const value = Number(raw);
    return raw.trim() !== "" && Number.isFinite(value) ? value : null;
  }
  // Text is a short name, except a dozen hand-placed holes (custom_holes).
  return raw.length <= (key === "custom_holes" ? 400 : 40) ? raw : null;
}

export function formatLinkValue(value: LinkValue): string {
  return typeof value === "number"
    ? String(Number(value.toFixed(4)))
    : String(value);
}

// Preset names compare without case, and with runs of spaces, hyphens or
// underscores as one space: links shared as "?preset=rock+tooth" kept
// working when the presets moved to sentence case (RIL-73).
export function presetNamed(
  name: string,
  presets: Record<string, LinkParameters>,
): string | null {
  const wanted = looseName(name);
  return Object.keys(presets).find((key) => looseName(key) === wanted) ?? null;
}

function looseName(name: string) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ");
}

// The settings a link asks for, as a complete parameter set ready for the
// generator's validate action, or null when the query says nothing the lab
// understands. A preset is applied first; explicit values override it.
export function readLink(
  search: string,
  defaults: LinkParameters,
  presets: Record<string, LinkParameters> = {},
): { parameters: LinkParameters; preset: string | null } | null {
  const query = new URLSearchParams(search);
  const presetName = query.get(PRESET_KEY);
  const preset = presetName !== null ? presetNamed(presetName, presets) : null;
  const parameters: LinkParameters = {
    ...defaults,
    ...(preset ? presets[preset] : {}),
  };
  let found = preset !== null;
  for (const [key, raw] of query) {
    if (!(key in defaults)) continue;
    const value = parseLinkValue(raw, defaults[key], key);
    if (value === null) continue;
    parameters[key] = value;
    found = true;
  }
  return found ? { parameters, preset } : null;
}

// The shape a lab opens on, and its name in the starting-point menu. The
// defaults are what links and saved presets are written against, so they
// never change; a lab that wants a better first shape names a preset in its
// schema's start instead. Without one it opens on its defaults.
export function openingShape(schema: {
  defaults: LinkParameters;
  presets: Record<string, LinkParameters>;
  start?: string;
}): { name: string | null; parameters: LinkParameters } {
  const { defaults, presets, start } = schema;
  if (start !== undefined && presets[start])
    return { name: start, parameters: { ...defaults, ...presets[start] } };
  return {
    name: Object.keys(presets)[0] ?? null,
    parameters: { ...defaults },
  };
}

// The query for the current settings: empty when they are the shape the lab
// opens on, a preset name when they match one exactly, otherwise only the
// keys that differ from the defaults, in the schema's own order. A saved
// preset is written without presets or opening, so it names neither.
export function linkSearch(
  parameters: LinkParameters,
  defaults: LinkParameters,
  presets: Record<string, LinkParameters> = {},
  opening: LinkParameters = defaults,
): string {
  const derived = new Set(
    Object.entries(DERIVED)
      .filter(([flag]) => parameters[flag] === true)
      .map(([, key]) => key),
  );
  const keys = Object.keys(defaults).filter((key) => !derived.has(key));
  const matches = (target: LinkParameters) =>
    keys.every((key) =>
      same(parameters[key] ?? defaults[key], target[key] ?? defaults[key]),
    );
  if (matches(opening)) return "";
  for (const [name, preset] of Object.entries(presets))
    if (matches(preset))
      return `?${new URLSearchParams({ [PRESET_KEY]: name })}`;
  const query = new URLSearchParams();
  for (const key of keys) {
    const value = parameters[key];
    if (value !== undefined && !same(value, defaults[key]))
      query.set(key, formatLinkValue(value));
  }
  // The defaults themselves, in a lab that opens on something else and has
  // no preset for them: one key says so, where an empty query would not.
  if (!query.size && keys.length && opening !== defaults)
    query.set(keys[0], formatLinkValue(defaults[keys[0]]));
  const text = query.toString();
  return text ? `?${text}` : "";
}

// A saved shape's link. One saved at its lab's exact defaults has an empty
// query, but the bare page may open on something else: Round Pinch for the
// classic pinch, a preset for a lab whose schema has a start. One setting at
// its default says which was meant; size is 100 in every generator's
// defaults, and those never change (openingShape).
export function labSettingsHref(pathname: string, search: string) {
  if (search) return pathname + search;
  if (pathname === "/make/pinch") return `${pathname}?legacy=1`;
  const generated = GENERATOR_LABS.some(
    ({ slug }) => pathname === `/make/${slug}`,
  );
  return generated ? `${pathname}?size=100` : pathname;
}

// Match only keys the classic generator reads. Referral parameters and
// preview-access parameters can be present even on the plain lab entrance.
const CLASSIC_PINCH_SETTINGS = new Set([
  PRESET_KEY,
  "legacy",
  "width",
  "depth",
  "thumb_angle",
  "finger_angle",
  "offset",
  "edge_radius",
  "swoop",
  "shape",
  "top_rise",
  "size",
  "height",
  "end_rounding",
  "hourglass",
  "taper",
  "base_flare",
  "character",
  "seed",
  "auto_screw_count",
  "screws",
  "screw_count",
  "auto_seat",
  "seat_depth",
  "shank_diameter",
  "head_diameter",
  "bolt_mount",
  "bolt_diameter",
  "bolt_head_diameter",
  "custom_holes",
  "mirror",
]);

export function hasPinchSettings(keys: Iterable<string>) {
  for (const key of keys) if (CLASSIC_PINCH_SETTINGS.has(key)) return true;
  return false;
}

// Update the address bar in place, without a navigation or a history entry.
// Only while the lab's own page is showing: a preview that lands after the
// person has moved to another lab must not write its settings into that
// lab's address.
export function replaceSearch(search: string, pathname: string) {
  if (typeof window === "undefined") return;
  const { hash } = window.location;
  if (window.location.pathname !== pathname) return;
  const next = labSettingsHref(pathname, search) + hash;
  if (next !== pathname + window.location.search + hash)
    window.history.replaceState(window.history.state, "", next);
}

export function currentSearch(): string {
  return typeof window === "undefined" ? "" : window.location.search;
}

// Copy the page address. The async clipboard needs a focused, secure page;
// when it refuses, the older select-and-copy route usually still works from
// a click. False when both fail, so the lab can point at the address bar.
export async function copyCurrentLink(): Promise<boolean> {
  const href = window.location.href;
  try {
    await navigator.clipboard.writeText(href);
    return true;
  } catch {
    /* Fall through to the legacy route. */
  }
  const field = document.createElement("textarea");
  field.value = href;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  field.remove();
  return copied;
}
