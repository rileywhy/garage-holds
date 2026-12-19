import assert from "node:assert/strict";
import test from "node:test";
import {
  canPreview,
  previewSource,
  type ModelFile,
} from "../src/features/holds/types";

const file = (extension: string, url: string, previewUrl: string) =>
  ({
    id: extension,
    name: `hold.${extension}`,
    bytes: 1000,
    extension,
    url,
    previewUrl,
    orientation: "x,y,z",
  }) satisfies ModelFile;

test("an STL previews from its own bytes, a 3MF only through its STL copy", () => {
  assert.equal(canPreview(file("stl", "https://r2/a.stl", "")), true);
  assert.equal(canPreview(file("STL", "https://r2/a.stl", "")), true);
  assert.equal(canPreview(file("stl", "", "")), false);

  const fresh = file("3mf", "https://r2/a.3mf", "");
  assert.equal(canPreview(fresh), false);
  const copied = file("3mf", "https://r2/a.3mf", "https://r2/a-preview.stl");
  assert.equal(canPreview(copied), true);
  assert.equal(previewSource(copied), "https://r2/a-preview.stl");
});
