"use server";

import { getCurrentUser } from "@/features/auth/current-user";
import { getHold } from "@/features/holds/repository";
import { canImportStl } from "./source-options";

export async function textureHoldFile(id: string) {
  if (typeof id !== "string") return null;
  const hold = await getHold(id);
  if (!hold) return null;
  // A draft opens for its owner alone.
  if (
    hold.status !== "published" &&
    (!hold.ownerId || hold.ownerId !== (await getCurrentUser())?.id)
  )
    return null;
  const file = hold.files.find(canImportStl);
  if (!file) return null;
  return { title: hold.title, url: file.url, orientation: file.orientation };
}
