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
import { holeWords } from "../../src/features/stl-lab/holes";
import { unpackMesh } from "../../src/features/stl-lab/mesh-codec";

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
    } catch (error) {
      // What the page was saying when it went wrong.
      console.log(
        name,
        errors,
        await page
          .locator('[role="status"], [role="alert"], aside')
          .allInnerTexts()
          .catch(() => []),
      );
      throw error;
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

// The STL Lab. Its status line says when what is on screen is what a
// download gives.
const ready = (page: Page, words: RegExp | string = "") =>
  page
    .getByRole("status")
    .filter({ hasText: /^Ready to download/ })
    .filter({ hasText: words })
    .waitFor();
const openTab = (page: Page, name: string) =>
  page.getByRole("tab", { name, exact: true }).click();
const mirrorSwitch = (page: Page) =>
  page.getByRole("checkbox", { name: "Mirror left to right" });
const saveHold = (page: Page, button = "Download STL") =>
  download(page, page.getByRole("button", { name: button, exact: true }));

async function openStl(page: Page, name: string, path: string) {
  await openTab(page, "Hold");
  await page.getByLabel("Open an STL").setInputFiles({
    name,
    mimeType: "model/stl",
    buffer: await readFile(path),
  });
}

// The holes of the newest answer from the drill, as custom_holes text.
function watchDrill(page: Page) {
  let answer = Promise.resolve({ holes: "", notes: [] as string[] });
  page.on("response", (response) => {
    if (new URL(response.url()).pathname !== "/api/drill" || !response.ok())
      return;
    const before = answer;
    answer = response
      .body()
      .then(async (body) => {
        const { settings } = await unpackMesh(new Uint8Array(body).buffer);
        return settings as { holes: string; notes: string[] };
      })
      .catch(() => before);
  });
  return () => answer;
}

async function fillHole(page: Page, number: number, text: string) {
  const [kind, x, y, depth, angle = "0", lean = "0"] = text.split(",");
  await page
    .getByLabel(`Hole ${number} kind`)
    .selectOption(kind === "b" ? "b" : "s");
  for (const [name, value] of [
    ["x (mm)", x],
    ["y (mm)", y],
    ["depth (mm)", depth],
    ...(angle === "0" ? [] : [["angle (degrees)", angle]]),
  ]) {
    const field = page.getByLabel(`Hole ${number} ${name}`);
    await field.fill(value);
    await field.press("Enter");
  }
  if (angle !== "0")
    await page.getByLabel(`Hole ${number} lean`).selectOption(lean);
}

// Real holds from the labs, in the states STLs turn up in, each drilled,
// textured and mirrored. Every one lands with its back on the wall, centred
// on it, and the way up its file has it.
const FOREIGN: {
  lab: string;
  search: string;
  state: string;
  // The holes placed by hand, or how many of each are fitted.
  holes: string | { bolts: number; screws: number } | "best";
}[] = [
  // Standing on end, far from the origin, saved as text. Two bolts, a screw
  // leaning right and one leaning down.
  {
    lab: "sloper",
    search: "screws=false",
    state: "text",
    holes: "s,-5,-32,16,30,90;b,-38,15,20;b,38,15,20;s,-35,-28,16,20",
  },
  // Every face inside out, small, and too nearly its own mirror image to
  // tell a mirrored file by.
  {
    lab: "foot",
    search: "screws=false",
    state: "inside-out",
    holes: "best",
  },
  // A block pushed into it and never joined.
  {
    lab: "crimp",
    search: "screws=false",
    state: "overlapping",
    holes: { bolts: 0, screws: 3 },
  },
  // Lopsided, with holes of its own already.
  {
    lab: "roundpinch",
    search: "offset=35&bend=14&screw_count=2&auto_screw_count=false",
    state: "plain",
    holes: { bolts: 1, screws: 0 },
  },
];

for (const { lab, search, state, holes } of FOREIGN)
  browserTest(
    `STL Lab: drills, textures and mirrors a ${lab} hold, ${state}`,
    async (page) => {
      const folder = await mkdtemp(join(tmpdir(), "stl-lab-"));
      try {
        const built = JSON.parse(
          String(
            await previewAfter(page, `/api/${lab}`, () =>
              page.goto(`/make/${lab}?${search}`),
            ),
          ),
        );
        const made = await saveHold(page, "Export STL");
        const upload = join(folder, "upload.stl");
        await python("foreign-stl.py", state, made.path, upload);

        const drilled = watchDrill(page);
        await page.goto("/make/texture");
        await openStl(page, "found.stl", upload);
        await page.getByText("found.stl", { exact: true }).waitFor();
        await openTab(page, "Holes");
        if (typeof holes === "string" && holes !== "best") {
          await page.getByRole("button", { name: "By hand" }).click();
          const list = holes.split(";");
          for (const hole of list.slice(1))
            await page
              .getByRole("button", {
                name: hole.startsWith("b") ? "Add bolt" : "Add screw",
              })
              .click();
          for (const [i, hole] of list.entries())
            await fillHole(page, i + 1, hole);
          await ready(page, "2 bolts and 2 screws");
        } else {
          await page.getByRole("button", { name: "Automatic" }).click();
          await ready(page, /bolt|screw/);
          if (holes !== "best") {
            const { bolts, screws } = holes;
            await page.getByLabel("Screws").selectOption(String(screws || 1));
            await page.getByLabel("Bolts").selectOption(String(bolts));
            await page.getByLabel("Screws").selectOption(String(screws));
            await ready(page, `: ${holeWords(holes)}, `);
          }
        }
        const answer = await drilled();
        assert.ok(answer.holes, "Nothing was drilled");
        assert.deepEqual(answer.notes, []);
        if (typeof holes === "string" && holes !== "best")
          assert.equal(answer.holes, holes);

        const textured = await saveHold(page);
        assert.match(textured.name, /^found-drilled--.+\.stl$/);
        const plain = await saveHold(page, "Download without texture");
        assert.equal(plain.name, "found-drilled.stl");
        await mirrorSwitch(page).check();
        await ready(page, "mirrored");
        const mirrored = await saveHold(page);
        assert.match(mirrored.name, /^found-mirrored-drilled--.+\.stl$/);
        const spec = join(folder, "spec.json");
        await writeFile(
          spec,
          JSON.stringify({
            plain: plain.path,
            textured: textured.path,
            clean: made.path,
            whole: state !== "overlapping",
            holes: answer.holes,
            own: [...built.screws, ...(built.bolts ?? [])],
            relief: 40,
          }),
        );
        console.log(
          lab,
          state,
          await python("finished-stl.py", spec),
          lab === "foot"
            ? ""
            : await python("mirrored-pair.py", textured.path, mirrored.path),
        );
      } finally {
        await rm(folder, { recursive: true });
      }
    },
  );

browserTest("STL Lab: depth slider, preview and STL", async (page) => {
  assert.ok((await page.goto("/make/texture"))?.ok());
  await page.getByLabel("Interactive hold preview").locator("canvas").waitFor();
  await openTab(page, "Texture");
  const depth = await changeSlider(
    page.getByRole("slider", { name: /^Relief depth ·/ }),
  );
  const file = await saveHold(page);
  assert.match(file.name, /^sample-hold--.+\.stl$/);
  assert.ok(
    file.name.includes(`-depth${depth}mm`),
    "STL should use the edited texture depth",
  );
  await python("closed-stl.py", file.path);
  const png = await saveHold(page, "Download PNG for Orca");
  assert.match(png.name, /^font-sandstone--.+\.png$/);

  // Without a texture the hold comes back as it went in, and mirrored its
  // name says so.
  await page.getByRole("checkbox", { name: "Texture this hold" }).uncheck();
  assert.equal((await saveHold(page)).name, "sample-hold.stl");
  await mirrorSwitch(page).check();
  assert.equal((await saveHold(page)).name, "sample-hold-mirrored.stl");
});

browserTest("STL Lab: mirrors a hold drawn lopsided", async (page) => {
  await page.goto("/make/texture");
  // An uploaded hold, narrowed on one side each way across. Exported with
  // Mirror off and on.
  const upload = await readFile(
    new URL("../fixtures/preview-shape.stl", import.meta.url),
  );
  for (const corner of cornersOf(upload))
    for (const at of [corner, corner + 4]) {
      const value = upload.readFloatLE(at);
      upload.writeFloatLE(Math.min(value, value / 4), at);
    }
  await page.getByLabel("Open an STL").setInputFiles({
    name: "lopsided.stl",
    mimeType: "model/stl",
    buffer: upload,
  });
  await page.getByText("lopsided.stl", { exact: true }).waitFor();
  const original = await saveHold(page);
  await mirrorSwitch(page).check();
  const mirrored = await saveHold(page);
  assert.match(original.name, /^lopsided--/);
  assert.match(mirrored.name, /^lopsided-mirrored--/);
  const [was, now] = [await lean(original.path), await lean(mirrored.path)];
  assert.ok(
    Math.abs(was) > 1 && Math.abs(was + now) < 0.001,
    `The mirrored hold leans ${now} mm, and the original ${was} mm`,
  );
});

browserTest("STL Lab: paint survives new holes", async (page) => {
  const drilled = watchDrill(page);
  await page.goto("/make/texture");
  const viewer = page.getByLabel("Interactive hold preview");
  await viewer.locator("canvas").waitFor();
  await page.getByRole("button", { name: "Front", exact: true }).click();
  await openTab(page, "Paint");
  await page.getByRole("button", { name: "Paint", exact: true }).click();
  const box = (await viewer.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x - 60, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 12 });
  await page.mouse.up();
  const painted = await saveHold(page);
  assert.match(painted.name, /-painted-/);

  // A bolt right through the painted band, and a screw.
  await openTab(page, "Holes");
  await page.getByRole("button", { name: "Automatic" }).click();
  await ready(page, "1 bolt and 1 screw");
  const both = await saveHold(page);
  assert.match(both.name, /^sample-hold-drilled--.+-painted-/);
  const plain = await saveHold(page, "Download without texture");
  const folder = await mkdtemp(join(tmpdir(), "painted-"));
  try {
    const spec = join(folder, "spec.json");
    await writeFile(
      spec,
      JSON.stringify({
        plain: plain.path,
        textured: both.path,
        clean: "",
        holes: (await drilled()).holes,
        own: [],
        // Some of the hold, not none and not all of it.
        relief: 50,
      }),
    );
    console.log("painted", await python("finished-stl.py", spec));
  } finally {
    await rm(folder, { recursive: true });
  }
});

browserTest(
  "STL Lab: holes by hand, seen in the mirror and dragged",
  async (page) => {
    await page.goto("/make/texture");
    await openTab(page, "Holes");
    await page.getByRole("button", { name: "Automatic" }).click();
    await ready(page, "1 bolt and 1 screw");
    // By hand takes over the holes on screen.
    await page.getByRole("button", { name: "By hand" }).click();
    await ready(page, "1 bolt and 1 screw");
    assert.equal(await page.getByLabel("Hole 1 kind").inputValue(), "b");
    await fillHole(page, 2, "s,20,-5,8,20,90");
    await ready(page, "1 bolt and 1 screw");
    await mirrorSwitch(page).check();
    const field = (name: string) => page.getByLabel(`Hole 2 ${name}`);
    assert.equal(await field("x (mm)").inputValue(), "-20");
    assert.equal(await field("lean").inputValue(), "270");
    await mirrorSwitch(page).uncheck();
    assert.equal(await field("x (mm)").inputValue(), "20");
    assert.equal(await field("lean").inputValue(), "90");

    // The drawing shows the hold with 8 mm round it: drag the screw left.
    const drawing = page.getByRole("img", { name: /^Front view of the hold/ });
    await drawing.scrollIntoViewIfNeeded();
    const box = (await drawing.boundingBox())!;
    const middle = [box.x + box.width / 2, box.y + box.height / 2];
    const scale = box.width / (110.4 + 16);
    await page.mouse.move(middle[0] + 20 * scale, middle[1] + 5 * scale);
    await page.mouse.down();
    await page.mouse.move(middle[0] - 25 * scale, middle[1], { steps: 5 });
    await page.mouse.up();
    const moved = Number(await field("x (mm)").inputValue());
    assert.ok(Math.abs(moved + 25) < 1.5, `Dragged to ${moved}`);
    await ready(page, "1 bolt and 1 screw");
    await page.getByLabel("Remove hole 1").click();
    await ready(page, /: 1 screw, /);

    // A look at the hold without holes does not lose the ones placed.
    await page.getByRole("button", { name: "None", exact: true }).click();
    await page.getByLabel("Hole 1 kind").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "By hand" }).click();
    await ready(page, /: 1 screw, /);
    assert.equal(
      Number(await page.getByLabel("Hole 1 x (mm)").inputValue()),
      moved,
    );
  },
);

browserTest("STL Lab: starts from a link or a saved preset", async (page) => {
  // A preset kept in this browser, saved the way anyone would.
  await previewAfter(page, "/api/sloper", () => page.goto("/make/sloper"));
  await page.getByRole("button", { name: "Save as preset" }).click();
  await page.goto("/make/texture");
  await page.getByText(/to pick from the holds and presets/).waitFor();
  const saved = page.getByLabel("Or pick from your saved holds");
  const option = saved.locator('optgroup[label="This browser"] option').first();
  await saved.selectOption((await option.getAttribute("value"))!);
  const name = (await option.innerText()).replace(/ · [^·]+$/, "");
  await page
    .locator("aside")
    .getByText(name, { exact: true })
    .first()
    .waitFor();
  await ready(page);
  // It brought its own three screws.
  await openTab(page, "Holes");
  await page.getByText(/came with 3 screw or bolt holes/).waitFor();

  await openTab(page, "Hold");
  const link = page.getByLabel("Or paste a Garage Holds link");
  await link.fill("https://www.printables.com/model/1-jug");
  await link.press("Enter");
  await page
    .getByRole("alert")
    .filter({ hasText: /^Only Garage Holds links open here/ })
    .waitFor();
  await link.fill("garageholds.com/make/foot?screws=false&mirror=true");
  await link.press("Enter");
  await page.getByText("Foot Lab hold", { exact: true }).waitFor();
  await openTab(page, "Holes");
  await page.getByText("has no screw or bolt holes yet").waitFor();
});

browserTest(
  "STL Lab: says why a file cannot be used",
  async (page) => {
    const folder = await mkdtemp(join(tmpdir(), "stl-lab-"));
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
      await page.goto("/make/texture");
      await openStl(page, "torn.stl", torn);
      await page.getByText("torn.stl", { exact: true }).waitFor();
      await openTab(page, "Holes");
      await page.getByRole("button", { name: "Automatic" }).click();
      await page.getByText(/^This STL is not one closed shape/).waitFor();
      // No download that would leave the holes out without a word.
      const save = page.getByRole("button", { name: "Download STL" });
      assert.equal(await save.isDisabled(), true);
      await page.getByRole("button", { name: "None", exact: true }).click();
      await ready(page);
      assert.equal(await save.isDisabled(), false);

      // Not an STL at all: said at once, and the hold on screen stays.
      const text = join(folder, "text.stl");
      await writeFile(text, "This is not a model.");
      await openStl(page, "text.stl", text);
      await page
        .getByRole("alert")
        .filter({ hasText: "This file could not be read as an STL." })
        .waitFor();
      await openStl(page, "hold.3mf", text);
      await page
        .getByRole("alert")
        .filter({ hasText: /^Only STL files open here/ })
        .waitFor();
      await page.getByText("torn.stl", { exact: true }).waitFor();

      // More than fits: the reason, and the way back.
      await page.getByRole("button", { name: "Use sample hold" }).click();
      await openTab(page, "Holes");
      await page.getByRole("button", { name: "Automatic" }).click();
      await ready(page, "1 bolt and 1 screw");
      await page.getByLabel("Bolts").selectOption("4");
      const recess = page.getByLabel("Bolt head recess", { exact: true });
      await recess.fill("30");
      await recess.press("Enter");
      await page.getByText(/^4 bolts and 1 screw will not fit/).waitFor();
      await page.getByRole("button", { name: "Choose for me" }).click();
      await ready(page, "1 bolt and 1 screw");
    } finally {
      await rm(folder, { recursive: true });
    }
  },
  /status of 400/,
);

// The page as someone sees it, in both themes and on a phone. Pictures are
// kept when LAB_PICTURES names a folder for them.
browserTest(
  "STL Lab: fits a desk and a phone, light and dark",
  async (page) => {
    const folder = process.env.LAB_PICTURES;
    for (const [name, width, height] of [
      ["desk", 1280, 900],
      ["phone", 390, 844],
    ] as const)
      for (const colorScheme of ["light", "dark"] as const) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.goto("/make/texture");
        await page
          .getByLabel("Interactive hold preview")
          .locator("canvas")
          .waitFor();
        for (const tab of ["Hold", "Holes", "Texture", "Paint"]) {
          await openTab(page, tab);
          if (tab === "Holes") {
            await page.getByRole("button", { name: "Automatic" }).click();
            await ready(page, "1 bolt and 1 screw");
            if (folder)
              await page.screenshot({
                path: join(folder, `${name}-${colorScheme}-Automatic.jpg`),
                type: "jpeg",
                quality: 55,
                fullPage: true,
              });
            await page.getByRole("button", { name: "By hand" }).click();
            await fillHole(page, 2, "s,24,-4,8,25,90");
            await ready(page, "1 bolt and 1 screw");
          }
          if (folder)
            await page.screenshot({
              path: join(folder, `${name}-${colorScheme}-${tab}.jpg`),
              type: "jpeg",
              quality: 55,
              fullPage: name === "phone",
            });
          const wide = await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          );
          assert.ok(wide <= 0, `${tab} is ${wide} px too wide on a ${name}`);
        }
      }
  },
);
