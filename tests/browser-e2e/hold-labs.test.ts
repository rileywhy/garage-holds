import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { mirrorFile } from "../../src/features/holds/mirror";
import { GENERATOR_LABS, LABS } from "../../src/features/labs/labs";

const baseURL = process.env.LAB_E2E_URL;
assert.ok(
  baseURL,
  "Run bash scripts/test-lab-e2e.sh to start the local stack.",
);
const run = promisify(execFile);
const python = async (script: string, ...paths: string[]) =>
  (
    await run(process.env.PYTHON ?? "python3", [
      fileURLToPath(new URL(script, import.meta.url)),
      ...paths,
    ])
  ).stdout;
let browser: Browser;

before(async () => {
  browser = await chromium.launch({
    args: ["--enable-webgl", "--enable-unsafe-swiftshader"],
  });
});
after(async () => browser?.close());

function browserTest(
  name: string,
  body: (page: Page) => Promise<void>,
  expected?: RegExp,
) {
  test(name, { timeout: 85_000 }, async () => {
    const page = await browser.newPage({ baseURL, reducedMotion: "reduce" });
    page.setDefaultTimeout(25_000);
    // Vercel injects this asset on its platform. Keep analytics out of the
    // local browser run while collecting all application console errors.
    await page.route("**/_vercel/insights/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: "",
      }),
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !expected?.test(message.text()))
        errors.push(message.text());
    });
    try {
      await body(page);
      assert.deepEqual(errors, [], "Browser errors");
    } finally {
      await page.close();
    }
  });
}

async function download(page: Page, button: Locator) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    button.click(),
  ]);
  return { name: file.suggestedFilename(), path: await file.path() };
}

async function closedStl(page: Page, button: string, filename: RegExp) {
  const file = await download(
    page,
    page.getByRole("button", { name: button, exact: true }),
  );
  assert.match(file.name, filename);
  await python("closed-stl.py", file.path);
}

function previewResponse(page: Page, endpoint: string) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === endpoint &&
      response.request().method() === "POST" &&
      response.request().postDataJSON().action === "preview",
  );
}

async function previewAfter(
  page: Page,
  endpoint: string,
  action: () => Promise<unknown>,
) {
  const [response] = await Promise.all([
    previewResponse(page, endpoint),
    action(),
  ]);
  assert.ok(
    response.ok(),
    `Preview returned ${response.status()}: ${response.ok() ? "" : await response.text()}`,
  );
  const stage = page.getByRole("region", {
    name: /Model preview|Generated hold/,
  });
  await stage
    .getByRole("status")
    .filter({ hasText: /^Preview is current/ })
    .waitFor();
  await stage.locator("canvas").waitFor();
  return response.body();
}

async function changeSlider(slider: Locator) {
  const original = await slider.inputValue();
  const max = await slider.getAttribute("max");
  await slider.press(
    Number(original) === Number(max) ? "ArrowLeft" : "ArrowRight",
  );
  const changed = await slider.inputValue();
  assert.notEqual(changed, original, "Slider should accept keyboard input");
  return changed;
}

browserTest("home carousel works without Element.scrollTo", async (page) => {
  // Some browsers lack it; the call used to take the whole homepage down.
  await page.addInitScript(() => {
    Reflect.deleteProperty(Element.prototype, "scrollTo");
  });
  await page.goto("/");
  const carousel = page.getByRole("region", { name: "Explore Hold Labs" });
  await carousel.getByRole("button", { name: `Show ${LABS[2].name}` }).click();
  await page.waitForFunction(() => {
    const track = document.querySelector(".lab-carousel-track");
    return track && Math.abs(track.scrollLeft - 2 * track.clientWidth) < 2;
  });
});

browserTest("home carousel dots, arrows and lab links", async (page) => {
  assert.ok((await page.goto("/"))?.ok());
  const carousel = page.getByRole("region", { name: "Explore Hold Labs" });
  const button = (name: string) =>
    carousel.getByRole("button", { name, exact: true });
  const card = (name: string) =>
    carousel.getByRole("link", { name: `Open ${name}`, exact: true });
  await card(LABS[0].name).waitFor();
  await button("Previous lab").click();
  await card(LABS.at(-1)!.name).waitFor();
  await button("Next lab").click();
  await card(LABS[0].name).waitFor();
  for (const lab of LABS) {
    await button(`Show ${lab.name}`).click();
    const link = card(lab.name);
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), lab.href);
    assert.equal(
      await link.evaluate((element) => {
        const track = element.closest(".lab-carousel-track")!;
        const slide = element.closest("figure")!;
        return (
          Math.abs(
            track.getBoundingClientRect().left -
              slide.getBoundingClientRect().left,
          ) < 2
        );
      }),
      true,
      `${lab.name} should be in the carousel viewport`,
    );
  }
  const last = LABS.at(-1)!;
  await card(last.name).click();
  await page.waitForURL(`**${last.href}`);
});

browserTest("Hold Labs hub and printing guide render", async (page) => {
  assert.ok((await page.goto("/make"))?.ok());
  await page.getByRole("heading", { level: 1, name: "Hold Labs" }).waitFor();
  for (const lab of LABS) {
    assert.ok(
      await page.locator(`main a[href="${lab.href}"]`).count(),
      lab.name,
    );
  }
  assert.ok((await page.goto("/how-to-3d-print-climbing-holds"))?.ok());
  await page
    .getByRole("heading", { level: 1, name: "How to 3D print climbing holds" })
    .waitFor();
});

// Every listed generator lab. Pinch is unlisted: its page only opens a
// saved Pinch Lab design, and lab-defaults.test.ts covers its generator.
for (const lab of GENERATOR_LABS) {
  if (lab.listed === false) continue;

  browserTest(
    `${lab.name}: preview, slider, settings, STL, link and preset`,
    async (page) => {
      const endpoint = `/api/${lab.slug}`;
      const initial = await previewAfter(page, endpoint, () =>
        page.goto(lab.href),
      );
      const metrics = page.getByText(/^[\d,]+ triangles · closed$/);
      await metrics.waitFor();

      // Scale comes first in every lab, above the Grip, Shape and Mounting
      // tabs (RIL-94).
      const controls = page.getByRole("complementary", {
        name: /controls$/,
      });
      assert.equal(
        await controls.getByRole("slider").first().getAttribute("aria-label"),
        "Scale slider",
      );

      const slider = page
        .getByRole("tabpanel", { name: "Grip" })
        .getByRole("slider")
        .first();
      let value = "";
      const edited = await previewAfter(page, endpoint, async () => {
        value = await changeSlider(slider);
      });
      assert.notDeepEqual(
        edited,
        initial,
        "Slider should produce a new preview",
      );
      await metrics.waitFor();
      await page.waitForURL(
        (url) => url.pathname === lab.href && url.search.length > 0,
      );
      const settingsUrl = page.url();

      const settings = await download(
        page,
        page.getByRole("button", { name: "Save settings", exact: true }),
      );
      const stem = new RegExp(`^${lab.slug}-\\d+x\\d+x\\d+mm\\.json$`);
      assert.match(settings.name, stem);
      const design = JSON.parse(await readFile(settings.path, "utf8"));
      assert.equal(design.generator, `garage-holds-${lab.slug}`);
      assert.ok(Object.keys(design.parameters).length > 0);
      await closedStl(
        page,
        "Export STL",
        new RegExp(`^${settings.name.replace(/\.json$/, "")}\\.stl$`),
      );

      const reopened = await previewAfter(page, endpoint, () =>
        page.goto(settingsUrl),
      );
      assert.equal(await slider.inputValue(), value);
      assert.ok(
        reopened.equals(edited),
        "Shared link should reproduce the edited preview",
      );

      const presets = page.getByLabel("Starting point");
      const preset =
        (await presets
          .locator("option:not(:disabled)")
          .first()
          .getAttribute("value")) ??
        (await presets.locator("option:not(:disabled)").first().innerText());
      const presetPreview = await previewAfter(page, endpoint, () =>
        presets.selectOption(preset),
      );
      assert.equal(await presets.inputValue(), preset);
      assert.notDeepEqual(
        presetPreview,
        reopened,
        "Preset should change the preview",
      );
    },
  );
}

// Settings that make a lab's hold differ from its mirror image: a shape that
// leans, or a screw off to one side of an even one.
const oneSide = (x: number) =>
  `custom_holes=${encodeURIComponent(`s,${x},0,5`)}`;
const LOPSIDED: Record<string, string> = {
  crimp: oneSide(20),
  sloper: oneSide(35),
  jug: "mirror=false",
  foot: oneSide(10),
  pocket: oneSide(35),
  roundpinch: "offset=35&bend=14",
  crack: "character=1&seed=7",
};

// The files a maker would print, with Mirror off and on.
for (const lab of GENERATOR_LABS) {
  if (lab.listed === false) continue;

  browserTest(`${lab.name}: Mirror flips the exported file`, async (page) => {
    const endpoint = `/api/${lab.slug}`;
    const switched = page.getByRole("checkbox", {
      name: "Mirror left to right",
    });
    const save = () =>
      download(
        page,
        page.getByRole("button", { name: "Export STL", exact: true }),
      );
    await previewAfter(page, endpoint, () =>
      page.goto(`${lab.href}?${LOPSIDED[lab.slug]}`),
    );
    assert.equal(await switched.isChecked(), false);
    const original = await save();
    assert.doesNotMatch(original.name, /mirrored/);
    await previewAfter(page, endpoint, () => switched.check());
    const mirrored = await save();
    assert.equal(
      mirrored.name,
      original.name.replace(/\.stl$/, "-mirrored.stl"),
    );

    // The same hold as a design in the pile, as an STL and as a 3MF: what
    // its page gives with Mirror on.
    const folder = await mkdtemp(join(tmpdir(), "mirrored-"));
    try {
      const packed = join(folder, "hold.3mf");
      await python("stl-to-3mf.py", original.path, packed);
      const copies = [mirrored.path];
      for (const [path, type] of [
        [original.path, "stl"],
        [packed, "3mf"],
      ]) {
        const copy = join(folder, `copy.${type}`);
        const data = new Uint8Array(await readFile(path));
        await writeFile(copy, Buffer.from(await mirrorFile(data.buffer, type)));
        copies.push(copy);
      }
      console.log(
        lab.name,
        await python("mirrored-pair.py", original.path, ...copies),
      );
    } finally {
      await rm(folder, { recursive: true });
    }
  });
}

browserTest("Custom Shape Lab: preview, slider and STL", async (page) => {
  const endpoint = "/api/custom_shape";
  const initial = await previewAfter(page, endpoint, () =>
    page.goto("/make/custom-shape"),
  );
  const edited = await previewAfter(page, endpoint, () =>
    changeSlider(
      page.getByRole("slider", { name: "Scale slider", exact: true }),
    ),
  );
  assert.ok(!edited.equals(initial), "Scale should change the mesh");
  await closedStl(page, "Download STL", /^custom-shape\.stl$/);
});

browserTest("Texture Lab: depth slider, preview and STL", async (page) => {
  assert.ok((await page.goto("/make/texture"))?.ok());
  const preview = page.getByLabel("Interactive hold preview").locator("canvas");
  await preview.waitFor();
  const slider = page.getByRole("slider", { name: /^Relief depth ·/ });
  const depth = await changeSlider(slider);
  await slider.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const file = await download(
    page,
    page.getByRole("button", { name: "Download approximate STL", exact: true }),
  );
  assert.match(file.name, /^sample-hold--.+\.stl$/);
  assert.ok(
    file.name.includes(`-depth${depth}mm`),
    "STL should use the edited texture depth",
  );
  // This companion lab labels its output approximate. Test the binary
  // download here, and require a closed solid from the hold generators.
  await lean(file.path);

  // An uploaded hold, narrowed on one side each way across, since the lab
  // turns an upload to suit its back. Exported with Mirror off and on.
  const upload = await readFile(
    new URL("../fixtures/preview-shape.stl", import.meta.url),
  );
  for (const corner of cornersOf(upload))
    for (const at of [corner, corner + 4]) {
      const value = upload.readFloatLE(at);
      upload.writeFloatLE(Math.min(value, value / 4), at);
    }
  await page.locator('input[type="file"][accept=".stl"]').setInputFiles({
    name: "lopsided.stl",
    mimeType: "model/stl",
    buffer: upload,
  });
  const switched = page.getByRole("checkbox", { name: "Mirror left to right" });
  await switched.waitFor();
  const save = () =>
    download(
      page,
      page.getByRole("button", {
        name: "Download approximate STL",
        exact: true,
      }),
    );
  const original = await save();
  await switched.check();
  const mirrored = await save();
  assert.match(original.name, /^lopsided--/);
  assert.match(mirrored.name, /^lopsided-mirrored--/);
  const [was, now] = [await lean(original.path), await lean(mirrored.path)];
  assert.ok(
    Math.abs(was) > 2 && Math.abs(was + now) < 0.5,
    `The mirrored hold leans ${now} mm, and the original ${was} mm`,
  );
});

// Where each corner of a binary STL starts, X first.
const cornersOf = (stl: Buffer) =>
  Array.from(
    { length: stl.readUInt32LE(80) * 3 },
    (_, i) => 84 + Math.floor(i / 3) * 50 + 12 + (i % 3) * 12,
  );

// How far a solid's centre of mass lies to the right of the middle of its
// width: a mirror image leans as far to the left.
async function lean(path: string) {
  const stl = await readFile(path);
  const corners = cornersOf(stl).map((at) =>
    [0, 4, 8].map((axis) => stl.readFloatLE(at + axis)),
  );
  assert.ok(corners.length > 0);
  assert.equal(stl.length, 84 + (50 * corners.length) / 3);
  let [volume, moment, low, high] = [0, 0, Infinity, -Infinity];
  for (let i = 0; i < corners.length; i += 3) {
    const [a, b, c] = corners.slice(i, i + 3);
    const part =
      a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
    volume += part;
    moment += (part * (a[0] + b[0] + c[0])) / 4;
    low = Math.min(low, a[0], b[0], c[0]);
    high = Math.max(high, a[0], b[0], c[0]);
  }
  assert.ok(volume > 0, "The outside should face out");
  return moment / volume - (low + high) / 2;
}

// Real holds from the labs, put through the Screw Lab in the states STLs
// turn up in. Each lands with its back on the wall, centred on it, and the
// way up its file has it.
const FOREIGN: { lab: string; search: string; state: string; at: number[] }[] =
  [
    // Standing on end, far from the origin, saved as text.
    { lab: "sloper", search: "screws=false", state: "text", at: [30, 10] },
    // Every face inside out.
    { lab: "foot", search: "screws=false", state: "inside-out", at: [6, 0] },
    // A block pushed into it and never joined.
    { lab: "crimp", search: "screws=false", state: "overlapping", at: [20, 0] },
    // Lopsided, with holes of its own already.
    {
      lab: "roundpinch",
      search: "offset=35&bend=14",
      state: "plain",
      at: [0, 18],
    },
  ];

async function openStl(page: Page, name: string, path: string) {
  await page.getByLabel(/^Open (an|another) STL$/).setInputFiles({
    name,
    mimeType: "model/stl",
    buffer: await readFile(path),
  });
}

for (const { lab, search, state, at } of FOREIGN)
  browserTest(`Screw Lab: drills a ${lab} hold, ${state}`, async (page) => {
    const folder = await mkdtemp(join(tmpdir(), "screw-"));
    try {
      await previewAfter(page, `/api/${lab}`, () =>
        page.goto(`/make/${lab}?${search}`),
      );
      const made = await download(
        page,
        page.getByRole("button", { name: "Export STL", exact: true }),
      );
      const upload = join(folder, "upload.stl");
      await python("foreign-stl.py", state, made.path, upload);

      await page.goto("/make/screw");
      await openStl(page, "found.stl", upload);
      await page.getByText("Drill the holes to cut them.").waitFor();
      const [x, y] = at;
      for (const [name, value] of [
        ["x", x],
        ["y", y],
        ["depth", 5],
      ]) {
        const field = page.getByLabel(`Hole 1 ${name} (mm)`);
        await field.fill(String(value));
        await field.press("Enter");
      }
      const drill = async (name: string) => {
        await page
          .getByRole("button", { name: "Drill holes", exact: true })
          .click();
        await page.getByText("Drilled and ready to download.").waitFor();
        const file = await download(
          page,
          page.getByRole("button", { name: "Download STL", exact: true }),
        );
        assert.equal(file.name, name);
        return file.path;
      };
      const drilled = await drill("found-drilled.stl");
      await page
        .getByRole("checkbox", { name: "Mirror left to right" })
        .check();
      const mirrored = await drill("found-mirrored-drilled.stl");
      console.log(
        lab,
        state,
        await python(
          "drilled-stl.py",
          upload,
          made.path,
          drilled,
          mirrored,
          String(x),
          String(y),
        ),
        await python("mirrored-pair.py", drilled, mirrored),
      );
    } finally {
      await rm(folder, { recursive: true });
    }
  });

browserTest(
  "Screw Lab: says why a file cannot be drilled",
  async (page) => {
    const folder = await mkdtemp(join(tmpdir(), "screw-"));
    try {
      const torn = join(folder, "torn.stl");
      await python(
        "foreign-stl.py",
        "torn",
        fileURLToPath(
          new URL("../fixtures/preview-shape.stl", import.meta.url),
        ),
        torn,
      );
      await page.goto("/make/screw");
      await openStl(page, "torn.stl", torn);
      await page
        .getByRole("button", { name: "Drill holes", exact: true })
        .click();
      await page.getByText(/^This STL is not one closed shape/).waitFor();
      assert.equal(
        await page.getByRole("button", { name: "Download STL" }).count(),
        0,
      );
      // Not an STL at all: said at once, and the page still works.
      const text = join(folder, "text.stl");
      await writeFile(text, "This is not a model.");
      await openStl(page, "text.stl", text);
      await page.locator(".lab-stage-error").waitFor();
    } finally {
      await rm(folder, { recursive: true });
    }
  },
  /status of 400/,
);
