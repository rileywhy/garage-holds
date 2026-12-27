import { KIND_LABELS, type Kind } from "@/features/hold-lab/api";
import { hasPinchSettings } from "@/features/lab-link/lab-link";

// What a pasted link points at: a hold in the pile, or a lab with its
// settings. Only this site's own links open. Another site's page is not an
// STL, and fetching whatever address someone pastes is not for a server to
// do, so those are told to download the file.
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
