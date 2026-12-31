// The mirror switch: the same hold, left for right. The generator reflects
// the finished body (see tools/mirror.py), so every lab has it.
import type { Parameters } from "./api";
import { CUSTOM_HOLES, mirrorHoles } from "./custom-mounting";

export const MIRROR = "mirror";

export function mirrorOn(parameters: Parameters) {
  return parameters[MIRROR] === true;
}

// Turns the switch. Holes placed by hand are kept as shown on the hold, so
// they cross over with it.
export function mirrorSettings(parameters: Parameters): Parameters {
  const next: Parameters = { ...parameters, [MIRROR]: !mirrorOn(parameters) };
  if (parameters[CUSTOM_HOLES])
    next[CUSTOM_HOLES] = mirrorHoles(parameters[CUSTOM_HOLES]);
  return next;
}
