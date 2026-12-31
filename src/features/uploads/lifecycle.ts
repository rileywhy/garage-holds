import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import {
  fileObjectKeys,
  INBOX_KEY_PREFIX,
  OBJECT_KEY_PREFIX,
  photoObjectKeys,
} from "@/features/holds/rows";
import { MAX_STL_PREVIEW_BYTES } from "@/features/holds/stl-limits";
import { alwaysNeedsPreview } from "./model-preview";

// Preview copies one sweep makes at most (see below).
export const MAX_MODEL_PREVIEWS_PER_SWEEP = 5;

// A 3MF's copy stored before this still shows parts that do not print, so
// the sweep makes it again. Move it on when what a copy shows changes.
export const REMAKE_3MF_PREVIEWS_BEFORE = new Date("2026-12-28T15:30:00Z");

// Up to `size` of `items`, starting further along each day and wrapping, so
// files that fail every night cannot hold the ones behind them back
// forever. Sorted by id first, since the database promises no order.
export function nightlyBatch<T extends { id: string }>(
  items: T[],
  now: Date,
  size: number,
): T[] {
  if (items.length <= size) return items;
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
  const day = Math.floor(now.getTime() / 86_400_000);
  const start = (day * size) % sorted.length;
  return [...sorted.slice(start), ...sorted.slice(0, start)].slice(0, size);
}

// The storage sweep: reconciles the database with the bucket. Three things
// can be left behind by an upload that never finished: a draft whose files
// never arrived, a phone session whose photos were never attached, and an
// object whose rows are gone (a signed PUT used after its draft was
// abandoned, or a delete that failed halfway). All are removed once they are
// old enough that no upload can still be in progress. It also makes the
// display sizes of any photo that lacks them (see photo-sizes.ts).
//
// The clients are passed in so the integration tests can run the sweep on
// the local stack with a fake bucket; sweep.ts binds the real ones.

// Nothing in the app keeps a draft on purpose: every upload publishes in the
// same sitting, and signed upload URLs expire after 30 minutes. Revisit this
// if "save as draft" ever exists.
export const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

export interface StoredObject {
  key: string;
  lastModified: Date;
}

export interface ObjectStore {
  listObjects(prefix: string): Promise<StoredObject[]>;
  deleteObject(key: string): Promise<void>;
  // The original's new size when making the sizes rewrote it (photo-sizes.ts).
  createPhotoSizes(
    objectKey: string,
    extension: string,
  ): Promise<number | null>;
  // The preview copy's key, or null when the model needs none (RIL-87).
  createModelPreview(file: {
    object_key: string;
    name: string;
    bytes: number;
    extension: string;
  }): Promise<string | null>;
}

export interface SweepReport {
  dryRun: boolean;
  abandonedDrafts: number;
  draftObjects: number;
  stalePhoneSessions: number;
  phoneObjects: number;
  orphanedObjects: number;
  // Photos whose display sizes were missing and have been (or would be) made.
  photoSizes: number;
  // Of those, the ones that could not be made: an object that is not a
  // readable image, or a transient failure. Logged, and tried again next
  // night; a sweep never fails because of one photo.
  photoSizeFailures: number;
  // Models over the preview size limit with no simplified copy yet, and
  // how many of those could not be made this time.
  modelPreviews: number;
  modelPreviewFailures: number;
}

export function isAbandonedDraft(
  design: { status: string; created_at: string },
  now: Date,
) {
  return design.status === "draft" && isStale(design.created_at, now);
}

// Phone sessions expire after minutes, but their photos stay usable by the
// desktop that started them until the design is submitted, so they are
// kept for the same day as drafts.
export function isStaleSession(session: { created_at: string }, now: Date) {
  return isStale(session.created_at, now);
}

function isStale(createdAt: string, now: Date) {
  return now.getTime() - Date.parse(createdAt) >= ABANDONED_AFTER_MS;
}

// An object no row refers to, old enough that no signed upload can still
// be writing it.
export function orphanedObjects(
  objects: StoredObject[],
  knownKeys: ReadonlySet<string>,
  now: Date,
) {
  return objects.filter(
    (object) =>
      !knownKeys.has(object.key) &&
      now.getTime() - object.lastModified.getTime() >= ABANDONED_AFTER_MS,
  );
}

const BEFORE_EVERY_ID = "00000000-0000-0000-0000-000000000000";

// Every row of a query, a page at a time. The database answers with at most
// max_rows (1,000) and does not say when it left some out, and to the sweep
// an object whose row is missing is an orphan to delete. `page` returns the
// rows after an id, in id order, so rows removed meanwhile skip nothing.
async function everyRow<T extends { id: string }>(
  what: string,
  page: (after: string) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.at(-1)?.id ?? BEFORE_EVERY_ID);
    if (error || !data)
      throw new Error(`Could not list ${what}: ${error?.message}`);
    if (!data.length) return rows;
    rows.push(...data);
  }
}

export async function sweep(
  admin: SupabaseClient<Database>,
  store: ObjectStore,
  { dryRun = false, now = new Date() }: { dryRun?: boolean; now?: Date } = {},
): Promise<SweepReport> {
  const { data: drafts, error: draftsError } = await admin
    .from("designs")
    .select("id, status, created_at, design_files(object_key, kind)")
    .eq("status", "draft");
  if (draftsError)
    throw new Error(`Could not list drafts: ${draftsError.message}`);
  const abandoned = drafts.filter((draft) => isAbandonedDraft(draft, now));
  const keysOf = (draft: (typeof drafts)[number]) =>
    draft.design_files.flatMap((file) => fileObjectKeys(file));
  const draftKeys = abandoned.flatMap(keysOf);
  if (!dryRun)
    for (const draft of abandoned) {
      // The row goes first, and only while it is still a draft: a draft
      // published between the listing above and this delete keeps both
      // its rows and its objects. Deleting the design cascades to its file
      // rows; an object whose delete then fails has no row left and is
      // removed as an orphan by a later sweep.
      const { data: removed, error } = await admin
        .from("designs")
        .delete()
        .eq("id", draft.id)
        .eq("status", "draft")
        .select("id");
      if (error) throw new Error(`Could not delete drafts: ${error.message}`);
      if (!removed?.length) continue;
      for (const key of keysOf(draft)) await store.deleteObject(key);
    }

  const { data: sessions, error: sessionsError } = await admin
    .from("phone_sessions")
    .select("id, created_at, phone_photos(object_key)");
  if (sessionsError)
    throw new Error(`Could not list phone sessions: ${sessionsError.message}`);
  const stale = sessions.filter((session) => isStaleSession(session, now));
  const phoneKeys = stale.flatMap((session) =>
    session.phone_photos.map((photo) => photo.object_key),
  );
  if (!dryRun && stale.length) {
    for (const key of phoneKeys) await store.deleteObject(key);
    const { error } = await admin
      .from("phone_sessions")
      .delete()
      .in(
        "id",
        stale.map((session) => session.id),
      );
    if (error)
      throw new Error(`Could not delete phone sessions: ${error.message}`);
  }

  // Photos before files: a phone photo gets its file row before its own row
  // goes, so read in this order it is always seen in one or the other.
  const photos = await everyRow("phone photos", (after) =>
    admin
      .from("phone_photos")
      .select("id, object_key")
      .gt("id", after)
      .order("id"),
  );
  const files = await everyRow("files", (after) =>
    admin
      .from("design_files")
      .select(
        "id, object_key, kind, extension, status, name, bytes, preview_object_key",
      )
      .gt("id", after)
      .order("id"),
  );
  // After a real pass the removed rows and objects are both gone; in a dry
  // run both remain, so their keys stay "known" and are not counted a second
  // time as orphans.
  const known = new Set([
    ...files.flatMap((file) => fileObjectKeys(file)),
    ...photos.map((row) => row.object_key),
  ]);
  const stored = await store.listObjects(OBJECT_KEY_PREFIX);
  const orphans = orphanedObjects(
    [...stored, ...(await store.listObjects(INBOX_KEY_PREFIX))],
    known,
    now,
  );
  if (!dryRun)
    for (const object of orphans) await store.deleteObject(object.key);

  // Display sizes for photos that lack them: those stored before sizes
  // existed, or whose generation failed after the upload.
  const storedKeys = new Set(stored.map((object) => object.key));
  const unsized = files.filter(
    (file) =>
      file.kind === "photo" &&
      file.status === "ready" &&
      storedKeys.has(file.object_key) &&
      photoObjectKeys(file.object_key).some((key) => !storedKeys.has(key)),
  );
  let photoSizeFailures = 0;
  if (!dryRun)
    for (const file of unsized)
      try {
        const bytes = await store.createPhotoSizes(
          file.object_key,
          file.extension,
        );
        if (bytes !== null) {
          const { error } = await admin
            .from("design_files")
            .update({ bytes })
            .eq("id", file.id);
          if (error) throw new Error(error.message);
        }
      } catch (error) {
        photoSizeFailures += 1;
        console.error("sweep: photo sizes failed", { file, error });
      }

  // Preview copies for big STLs and for 3MFs that have none: a publish
  // whose copy failed or timed out, or a model from before copies existed.
  // The size check is the cheap one; createModelPreview reads the header too.
  // An outdated 3MF copy is made again in place, and stays until then.
  // Each copy can take most of a minute, one after another, so a run makes
  // only a few and the rest wait (see nightlyBatch).
  const outdated = new Set(
    stored
      .filter((object) => object.lastModified < REMAKE_3MF_PREVIEWS_BEFORE)
      .map((object) => object.key),
  );
  const unpreviewed = nightlyBatch(
    files.filter(
      (file) =>
        file.kind === "model" &&
        file.status === "ready" &&
        ((file.extension === "stl" && file.bytes > MAX_STL_PREVIEW_BYTES) ||
          alwaysNeedsPreview(file.extension)) &&
        (!file.preview_object_key ||
          (file.extension === "3mf" &&
            outdated.has(file.preview_object_key))) &&
        storedKeys.has(file.object_key),
    ),
    now,
    MAX_MODEL_PREVIEWS_PER_SWEEP,
  );
  let modelPreviewFailures = 0;
  if (!dryRun)
    for (const file of unpreviewed)
      try {
        const previewKey = await store.createModelPreview(file);
        if (previewKey) {
          const { error } = await admin
            .from("design_files")
            .update({ preview_object_key: previewKey })
            .eq("id", file.id);
          if (error) throw new Error(error.message);
        }
      } catch (error) {
        modelPreviewFailures += 1;
        console.error("sweep: model preview failed", { file, error });
      }

  return {
    dryRun,
    abandonedDrafts: abandoned.length,
    draftObjects: draftKeys.length,
    stalePhoneSessions: stale.length,
    phoneObjects: phoneKeys.length,
    orphanedObjects: orphans.length,
    photoSizes: unsized.length,
    photoSizeFailures,
    modelPreviews: unpreviewed.length,
    modelPreviewFailures,
  };
}
