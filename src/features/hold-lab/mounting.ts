import type { Parameters } from "./api";
import { AUTOMATIC_ONLY, customMountingOn } from "./custom-mounting";
export function mountingControlVisible(key: string, parameters: Parameters) {
  // Holes placed by hand: only the hardware sizes still apply, and the
  // bolt's only while a hole is a bolt.
  if (parameters.screws && customMountingOn(parameters)) {
    if (AUTOMATIC_ONLY.has(key)) return false;
    if (key.startsWith("bolt_") && key !== "bolt_mount")
      return String(parameters.custom_holes)
        .split(";")
        .some((h) => h.startsWith("b,"));
  }
  if (key.startsWith("bolt_") && key !== "bolt_mount")
    return Boolean(parameters.bolt_mount);
  if (
    parameters.bolt_mount &&
    ["screw_count", "screw_spacing", "screw_arc"].includes(key)
  )
    return false;
  return true;
}
