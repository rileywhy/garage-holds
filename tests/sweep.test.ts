import test from "node:test";
import assert from "node:assert/strict";
import {
  ABANDONED_AFTER_MS,
  isAbandonedDraft,
  MAX_MODEL_PREVIEWS_PER_SWEEP,
  REMAKE_3MF_PREVIEWS_BEFORE,
  nightlyBatch,
  orphanedObjects,
  sweep,
} from "../src/features/uploads/lifecycle";
import { OBJECT_KEY_PREFIX } from "../src/features/holds/rows";

const now = new Date("2026-10-12T12:00:00.000Z");
const old = new Date(now.getTime() - ABANDONED_AFTER_MS - 1000);
const recent = new Date(now.getTime() - 10 * 60 * 1000);

test("only old drafts count as abandoned", () => {
  assert.equal(
    isAbandonedDraft({ status: "draft", created_at: old.toISOString() }, now),
    true,
  );
  assert.equal(
    isAbandonedDraft(
      { status: "draft", created_at: recent.toISOString() },
      now,
    ),
    false,
  );
  assert.equal(
    isAbandonedDraft(
      { status: "published", created_at: old.toISOString() },
      now,
    ),
    false,
  );
});

test("objects are orphaned when no row knows them and no upload can be in flight", () => {
  const known = new Set(["designs/d/kept.stl"]);
  const orphans = orphanedObjects(
    [
      { key: "designs/d/kept.stl", lastModified: old },
      { key: "designs/d/stale.stl", lastModified: old },
      { key: "designs/d/arriving.stl", lastModified: recent },
    ],
    known,
    now,
  );
  assert.deepEqual(
    orphans.map((object) => object.key),
    ["designs/d/stale.stl"],
  );
});

// A stand-in for the admin client: every table read answers with the rows
// given here, at most `cap` at a time in id order as the database does, and
// every write succeeds. Enough to run the sweep without a database.
function fakeAdmin(tables: Record<string, unknown[]>, cap = 1000) {
  const chain = (table: string) => {
    let rows = (tables[table] ?? []) as { id: string }[];
    const query: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: rows.slice(0, cap), error: null }).then(
          resolve,
        ),
      gt: (_: "id", after: string) => {
        rows = rows
          .filter((row) => row.id > after)
          .sort((a, b) => (a.id < b.id ? -1 : 1));
        return query;
      },
    };
    for (const method of ["select", "eq", "in", "order", "delete", "update"])
      query[method] = () => query;
    return query;
  };
  return { from: chain } as unknown as Parameters<typeof sweep>[0];
}

test("files past the database's row limit are not taken for orphans", async () => {
  const rows = (prefix: string) =>
    Array.from({ length: 7 }, (_, index) => ({
      id: `${prefix}${index}`,
      object_key: `designs/d/${prefix}${index}.stl`,
      kind: "model",
      extension: "stl",
      status: "ready",
      name: "hold.stl",
      bytes: 1,
      preview_object_key: null,
    }));
  const files = rows("f");
  const photos = rows("p");
  const admin = fakeAdmin({ design_files: files, phone_photos: photos }, 3);
  const deleted: string[] = [];
  const report = await sweep(
    admin,
    {
      listObjects: async (prefix) =>
        prefix === OBJECT_KEY_PREFIX
          ? [
              ...[...files, ...photos].map((row) => row.object_key),
              "designs/d/stale.stl",
            ].map((key) => ({ key, lastModified: old }))
          : [],
      deleteObject: async (key) => {
        deleted.push(key);
      },
      createPhotoSizes: async () => null,
      createModelPreview: async () => null,
    },
    { now },
  );
  assert.deepEqual(deleted, ["designs/d/stale.stl"]);
  assert.equal(report.orphanedObjects, 1);
});

test("a photo whose sizes cannot be made is counted and logged, not fatal", async () => {
  const admin = fakeAdmin({
    designs: [],
    phone_sessions: [],
    design_files: [
      {
        id: "bad",
        object_key: "designs/d/bad.jpg",
        kind: "photo",
        extension: "jpg",
        status: "ready",
      },
      {
        id: "good",
        object_key: "designs/d/good.jpg",
        kind: "photo",
        extension: "jpg",
        status: "ready",
      },
    ],
    phone_photos: [],
  });
  const made: string[] = [];
  const store = {
    listObjects: async (prefix: string) =>
      prefix === OBJECT_KEY_PREFIX
        ? [
            { key: "designs/d/bad.jpg", lastModified: old },
            { key: "designs/d/good.jpg", lastModified: old },
          ]
        : [],
    deleteObject: async () => {},
    createPhotoSizes: async (key: string) => {
      if (key.endsWith("bad.jpg")) throw new Error("not an image");
      made.push(key);
      return null;
    },
    createModelPreview: async () => null,
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    const report = await sweep(admin, store, { now });
    assert.equal(report.photoSizes, 2);
    assert.equal(report.photoSizeFailures, 1);
    assert.deepEqual(made, ["designs/d/good.jpg"]);
  } finally {
    console.error = quiet;
  }
});

test("a big STL or any 3MF with no preview copy gets one from the sweep, and a failure is counted", async () => {
  const big = 30 * 1024 * 1024;
  const admin = fakeAdmin({
    designs: [],
    phone_sessions: [],
    design_files: [
      {
        id: "m1",
        object_key: "designs/d/big.stl",
        kind: "model",
        extension: "stl",
        status: "ready",
        name: "big.stl",
        bytes: big,
        preview_object_key: null,
      },
      {
        id: "m2",
        object_key: "designs/d/done.stl",
        kind: "model",
        extension: "stl",
        status: "ready",
        name: "done.stl",
        bytes: big,
        preview_object_key: "designs/d/done-preview.stl",
      },
      {
        id: "m3",
        object_key: "designs/d/small.stl",
        kind: "model",
        extension: "stl",
        status: "ready",
        name: "small.stl",
        bytes: 1000,
        preview_object_key: null,
      },
      {
        id: "m4",
        object_key: "designs/d/bad.stl",
        kind: "model",
        extension: "stl",
        status: "ready",
        name: "bad.stl",
        bytes: big,
        preview_object_key: null,
      },
      {
        id: "m5",
        object_key: "designs/d/plate.3mf",
        kind: "model",
        extension: "3mf",
        status: "ready",
        name: "plate.3mf",
        bytes: 2000,
        preview_object_key: null,
      },
    ],
    phone_photos: [],
  });
  const asked: string[] = [];
  const store = {
    listObjects: async (prefix: string) =>
      prefix === OBJECT_KEY_PREFIX
        ? [
            ...["big", "done", "small", "bad"].map((name) => `${name}.stl`),
            "plate.3mf",
          ].map((name) => ({ key: `designs/d/${name}`, lastModified: old }))
        : [],
    deleteObject: async () => {},
    createPhotoSizes: async () => null,
    createModelPreview: async (file: { object_key: string }) => {
      asked.push(file.object_key);
      if (file.object_key.endsWith("bad.stl")) throw new Error("function down");
      return file.object_key.replace(/\.(stl|3mf)$/, "-preview.stl");
    },
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    const report = await sweep(admin, store, { now });
    assert.deepEqual(asked, [
      "designs/d/big.stl",
      "designs/d/bad.stl",
      "designs/d/plate.3mf",
    ]);
    assert.equal(report.modelPreviews, 3);
    assert.equal(report.modelPreviewFailures, 1);
  } finally {
    console.error = quiet;
  }
});

test("a 3MF's preview from before parts that do not print were left out is made again", async () => {
  const before = new Date(REMAKE_3MF_PREVIEWS_BEFORE.getTime() - 1);
  const copies = {
    "old.3mf": before,
    "new.3mf": REMAKE_3MF_PREVIEWS_BEFORE,
    "old.stl": before,
  };
  const previewOf = (key: string) =>
    key.replace(/\.(stl|3mf)$/, "-preview.stl");
  const admin = fakeAdmin({
    designs: [],
    phone_sessions: [],
    design_files: Object.keys(copies).map((name) => ({
      id: name,
      object_key: `designs/${name}/${name}`,
      kind: "model",
      extension: name.slice(-3),
      status: "ready",
      name,
      bytes: 30 * 1024 * 1024,
      preview_object_key: previewOf(`designs/${name}/${name}`),
    })),
    phone_photos: [],
  });
  const asked: string[] = [];
  const deleted: string[] = [];
  const store = {
    listObjects: async (prefix: string) =>
      prefix === OBJECT_KEY_PREFIX
        ? Object.entries(copies).flatMap(([name, lastModified]) => {
            const key = `designs/${name}/${name}`;
            return [
              { key, lastModified: before },
              { key: previewOf(key), lastModified },
            ];
          })
        : [],
    deleteObject: async (key: string) => {
      deleted.push(key);
    },
    createPhotoSizes: async () => null,
    createModelPreview: async (file: { object_key: string }) => {
      asked.push(file.object_key);
      return previewOf(file.object_key);
    },
  };
  await sweep(admin, store, { now: new Date("2027-01-15T04:00:00Z") });
  assert.deepEqual(asked, ["designs/old.3mf/old.3mf"]);
  assert.deepEqual(deleted, []);
});

test("one sweep makes only a few preview copies; the rest wait a night", async () => {
  const names = Array.from(
    { length: MAX_MODEL_PREVIEWS_PER_SWEEP + 3 },
    (_, index) => `plate${index}.3mf`,
  );
  const admin = fakeAdmin({
    designs: [],
    phone_sessions: [],
    design_files: names.map((name, index) => ({
      id: `m${index}`,
      object_key: `designs/d/${name}`,
      kind: "model",
      extension: "3mf",
      status: "ready",
      name,
      bytes: 2000,
      preview_object_key: null,
    })),
    phone_photos: [],
  });
  const asked: string[] = [];
  const store = {
    listObjects: async (prefix: string) =>
      prefix === OBJECT_KEY_PREFIX
        ? names.map((name) => ({ key: `designs/d/${name}`, lastModified: old }))
        : [],
    deleteObject: async () => {},
    createPhotoSizes: async () => null,
    createModelPreview: async (file: { object_key: string }) => {
      asked.push(file.object_key);
      return file.object_key.replace(/\.3mf$/, "-preview.stl");
    },
  };
  const report = await sweep(admin, store, { now });
  assert.equal(asked.length, MAX_MODEL_PREVIEWS_PER_SWEEP);
  assert.equal(report.modelPreviews, MAX_MODEL_PREVIEWS_PER_SWEEP);
});

test("nightly batches move along, so failing files cannot block the rest", () => {
  const items = Array.from({ length: 12 }, (_, index) => ({
    id: `f${String(index).padStart(2, "0")}`,
  }));
  const day = 86_400_000;
  const seen = new Set<string>();
  for (let night = 0; night < 3; night += 1)
    for (const item of nightlyBatch(items, new Date(night * day), 5))
      seen.add(item.id);
  assert.equal(seen.size, 12);
  assert.equal(nightlyBatch(items, new Date(0), 5).length, 5);
  assert.deepEqual(nightlyBatch(items.slice(0, 3), new Date(day), 5), [
    ...items.slice(0, 3),
  ]);
});
