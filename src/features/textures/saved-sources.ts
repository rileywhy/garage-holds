import "server-only";

import { getCurrentUser } from "@/features/auth/current-user";
import { labSettingsHref } from "@/features/lab-link/lab-link";
import { listAccountPresets } from "@/features/lab-presets/repository";
import { listOwnHolds, listSavedHolds } from "@/features/holds/repository";
import type { Hold } from "@/features/holds/types";
import { DEFAULT_CATALOG_QUERY } from "@/features/holds/catalog-query";
import {
  canImportPreset,
  canImportStl,
  type HoldSourceOption,
} from "./source-options";

// Everything of theirs that can be opened in the STL Lab: lab presets on the
// account, holds they saved, and holds they uploaded, drafts included.
export async function savedHoldSources() {
  const options: HoldSourceOption[] = [];
  const user = await getCurrentUser();
  if (!user) return { options, unavailable: false, signedIn: false };
  const [presets, saved, own] = await Promise.allSettled([
    listAccountPresets(),
    everySavedHold(),
    listOwnHolds(user.id),
  ]);
  if (presets.status === "fulfilled") {
    for (const { id, name, lab, search } of presets.value) {
      if (!canImportPreset(lab)) continue;
      options.push({
        id: `preset:${id}`,
        label: name,
        lab,
        link: labSettingsHref(`/make/${lab}`, search),
        group: "Lab presets",
      });
    }
  }
  const add = (holds: Hold[], group: HoldSourceOption["group"]) => {
    for (const hold of holds)
      if (hold.files.some(canImportStl))
        options.push({
          id: `${group === "My uploads" ? "own" : "hold"}:${hold.id}`,
          label: hold.title,
          link: `/holds/${hold.id}`,
          group,
        });
  };
  if (saved.status === "fulfilled")
    add(
      saved.value.filter(({ status }) => status === "published"),
      "Saved holds",
    );
  if (own.status === "fulfilled") add(own.value, "My uploads");
  return {
    options,
    unavailable: [presets, saved, own].some(
      ({ status }) => status === "rejected",
    ),
    signedIn: true,
  };
}

// The Saved page shows these a page at a time; the menu lists them all.
async function everySavedHold() {
  const query = { ...DEFAULT_CATALOG_QUERY, sort: "newest" as const };
  const first = await listSavedHolds(query);
  const rest = await Promise.all(
    Array.from({ length: Math.min(first.pageCount, 10) - 1 }, (_, i) =>
      listSavedHolds({ ...query, page: i + 2 }),
    ),
  );
  return [first, ...rest].flatMap(({ holds }) => holds);
}
