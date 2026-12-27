# Development

How the site is built, run and tested. The [README](../README.md) is the short version for visitors.

## Run locally

Requires Node.js 20.9+ and npm.

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:3000. Browsing, the guide and the lab pages need no credentials; the labs' generators run from their Python servers (`scripts/start-sandbox.ps1` starts them with the app, see [docs/sandbox.md](sandbox.md)). Accounts, uploads, reviews and saved holds need Supabase and R2: copy `.env.example` to `.env.local` and fill in the values it describes, or run the local stack in [docs/local-stack.md](local-stack.md); [docs/hosted-setup.md](hosted-setup.md) lists every dashboard setting involved.

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run test:smoke
```

`npm run test:smoke` starts the build with `next start` and requests every page, failing on any server error; most pages render per request, so `next build` alone never runs them. Without a `.env.local` it checks the "not configured" paths, as CI does; `SMOKE_URL=<address>` points it at a running site instead.

GitHub Actions runs the same six commands on every pull request and on pushes to `main` ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)), plus each generator's Python tests (a fixed sample on push, in full every night; see [docs/hosted-setup.md](hosted-setup.md#generator-tests-a-sample-on-push-in-full-every-night)) and the two-user ownership tests in `tests/integration` against a local Supabase stack in Docker; [docs/local-stack.md](local-stack.md) walks through running that stack and `npm run test:integration` on a laptop. `.nvmrc` pins the Node major version CI uses; keep it equal to the Node.js version in the Vercel project's settings, which is what production runs. Lint uses `eslint-config-next` with the TypeScript rules and treats warnings as failures.

`npm run test:browser` draws the 3D previews (a card's thumbnail and the design page's viewer) in Chromium, WebKit and Firefox, the last also with fingerprinting resistance on and with WebGL off, and checks what reached the screen; CI runs it on every pull request. `npm run test:browser:install` downloads the three browsers once. On Linux without a screen, Firefox has no WebGL unless a display exists: `xvfb-run -a npm run test:browser`.

With the lab generators running (see [docs/sandbox.md](sandbox.md)), `npm run test:e2e` checks each parametric lab's default output end to end: the first preview, the settings the sliders hold, the link and the exported STL, against `tests/fixtures/lab-defaults.json`.

## What works

- Search and combined filters for hold type, size, mounting, material, optional special process, and an optional suggested problem grade at 40°. Grades use V0–V1, V2, V3, … V17.
- Model pages with size, mounting, grade suggestions at 40°, printing recipes, optional fuzzy skin / texture notes, and licensing. Normal prints leave special process blank; unusual steps use plain-language labels.
- Upload model files with optional photos and publish them for anyone to download. Skipping photos asks for one friendly confirmation.
- Photos from the computer or a phone: the upload and edit pages take files from the computer (drag and drop or browse, for phones that sync to it) and also show a QR code that opens a page on the phone to take a photo or pick one, with the photos appearing on the computer within seconds. The edit page also removes a photo you no longer want, and a quiet "Crop" link on any photo, before or after upload, opens an optional cropper (library cards show a centred 4:3; the design page shows the whole photo).
- Browse multiple photos using arrows on library cards before opening a design's detail page.
- Photo-free designs show an automatically generated STL thumbnail in the library and on detail pages. Photos take priority when provided.
- STL covers start with a low side angle to show the lip and incut. Detail pages offer Side, Other side, End, Other end, and Overview angles. A broad flat outer face is used as a likely mounting surface; irregular meshes fall back to Z-up. Orientation is a best-effort guess, and alternate views help when it guesses incorrectly.
- Save designs to your account and leave one editable review per design with printing settings, material, post-processing, and a suggested problem grade at 40°.
- A feedback dialog in the footer and a "Report this design" link on every design page, both stored and forwarded to the site owner.
- Edit or delete your own designs. Each account has an upload allowance (20 designs, 2 GB by default) that the site owner can raise; "My designs" shows your usage.
- Responsive layouts and keyboard-accessible forms. A generated sitemap and robots file, and Open Graph link previews with the design's first photo.
- Uploaded STL files get a live 3D preview on the design page, with a mounted-on-a-board view, and a side thumbnail on cards. A model over the preview limits (25 MB or 500,000 triangles) gets a simplified copy for the preview, made server-side after publishing; the download is always the original file. A creator can set which way a model faces at upload or later from the edit page; the file itself is never changed.
- Light and dark themes follow your system initially; the header toggle remembers your choice in this browser.
- Uploads finish with an in-place confirmation and explicit actions to view the design or add another. Saving never silently redirects or clears the form on failure, and a failed upload leaves no half-finished draft behind.
- Upload validation explains missing fields beside the submit button, including the 20-character description minimum. It preserves the form and avoids the browser's automatic jump to an invalid field.

## Crimp Lab

[Crimp Lab](../tools/crimp-generator/README.md) is a parametric crimp generator: edge depth, incut, lip rounding, body shape, seeded variation, and screw holes, with a live 3D preview, a centre profile, and STL plus editable JSON export. The geometry is Python (`tools/crimp-generator`); on the site it runs as a Vercel Python function (`api/crimp.py`) behind `/make/crimp`, and locally the same engine has its own browser GUI (`server.py`) or serves the hosted route for `next dev` (`serve_api.py`). Generated holds reach the library only when someone uploads them.

The [Sloper](../tools/sloper-generator/README.md), [Jug](../tools/jug-generator/README.md), [Foot](../tools/foot-generator/README.md), [Pocket](../tools/pocket-generator/README.md), [Pinch](../tools/pinch-generator/README.md) and [Round Pinch](../tools/round-pinch-generator/README.md) Labs (`/make/sloper`, `/make/jug`, `/make/foot`, `/make/pocket`, `/make/pinch`) share the crimp engine underneath, and all six parametric labs share one React shell (`src/features/hold-lab`); the Foot, Pocket and Pinch Labs are labelled experimental. The [Custom Shape Lab](../tools/custom-shape-generator/README.md) (`/make/custom-shape`) turns a painted silhouette into a hold. Every lab keeps the settings on screen in the address bar (`/make/crimp?edge_depth=22&incut=35`, or `?preset=rock+tooth`) and has a Copy link button, so a shape can be sent to a friend or linked from a Printables listing; the Custom Shape Lab packs its drawing into the link too (`src/features/lab-link`).

## Adding a hold lab

1. Add the lab to [`LABS`](../src/features/labs/labs.ts) in the order it
   should appear on the cards and in the switcher. Supply its artwork and
   framing, and decide whether it supports account presets. If it does,
   add a migration updating the `lab_presets_lab` check constraint.
2. Add `src/app/make/<slug>/page.tsx` and the Open Graph image and alt text
   alongside it. Put the artwork referenced by `LABS` under `public/`.
   Update the lab table in the README.
3. For a parametric generator, set its tool directory, local port, design
   version and viewer options in `LABS`. Add its `api/<slug>.py` handler,
   matching function in `vercel.json`, local URL in `.env.example`, and tool
   entries in the CI and deep geometry matrices. The rewrite and sandbox
   pick up the generator from `LABS`.
4. Run `npm test` for the conventions checks, then run the local generators
   and update the end-to-end defaults fixture for the new lab with
   `UPDATE_LAB_DEFAULTS=1 npm run test:e2e`. Review the fixture diff.

## Shared library

Designs, reviews, and saved holds live in Supabase Postgres; model files and photos live in a private Cloudflare R2 bucket. Browsing and downloads are open to everyone; uploading, reviewing, and saving need an account. Uploads go from the browser straight to R2 with signed URLs, and a design is published only after the server has confirmed every file exists with its declared size. Download and photo links are signed and expire after an hour. A 3D preview whose link has expired, on a page left open, asks the server for a fresh one and draws anyway; download links still need a reload.

Ownership is enforced in the database with row-level security keyed on the immutable user id. Drafts are visible only to their owner. Each person can leave one review per design and edit it. The `crux-theme` preference key is retained so existing theme choices survive.

Supported model uploads: STL, 3MF, STEP/STP, OBJ, PLY, glTF/GLB, IGES/IGS, F3D, BLEND, SCAD, and ZIP. Up to 10 files, 100 MB per file; optionally up to 6 JPG/PNG/WebP photos, 10 MB per photo; 200 MB total. Files are stored and downloaded unchanged, always as attachments with the creator's filename. ASCII and binary STLs up to 25 MB and 500,000 triangles can produce static previews, using the first STL when a design has several files. Other formats, invalid STLs, and unavailable browser graphics show a placeholder while downloads remain available. Previews load near the viewport and additional angles render only when selected. Jobs run one at a time and cache up to 32 images by file and angle. Cameras fit each visible silhouette; choosing an orientation never changes the geometry or the original file. Geometry and graphics resources are released after each render.

## Code map

- `src/app`: thin Next.js routes, page metadata, global styles.
- `src/features/holds`: domain types, filtering, validation, row mapping, the server-side repository, catalog and detail UI.
- `src/features/uploads`: upload form, file picker, the three-step upload pipeline (draft → signed PUT to R2 → verify and publish), the phone photo hand-off behind `/phone/<session>`, and the storage sweep behind `/api/sweep`.
- `src/features/reviews`: review UI.
- `src/features/auth`: sign-in, sign-out, account menu, and display-name editing.
- `src/features/feedback`: the bug report, feedback, and design report dialog.
- `src/features/profiles`: display-name rules shared by the form and the server.
- `src/components`: shared UI and library state.
- `src/lib/r2.ts`: signed URLs and object checks against Cloudflare R2; credentials never leave the server.
- `src/lib/supabase`: request-bound Supabase clients for Server Components, Server Functions, and the proxy, plus the server-only admin client used to record verified files.
- `src/features/hold-lab`: the one shell behind the Crimp, Sloper, Jug, Foot, Pocket, Pinch and Round Pinch Labs (controls from each Python schema, the Three.js viewer, the profile drawing), with what differs between them in `kinds.ts`; `src/features/custom-shape-lab`: the painted-silhouette lab; `src/features/lab-link`: the shareable settings links every lab reads and writes.
- `api/crimp.py`, `api/sloper.py`, `api/jug.py`, `api/foot.py`, `api/pocket.py`, `api/pinch.py`, `api/roundpinch.py`, `api/custom_shape.py`: the hosted generators, Vercel Python functions sharing the engines under `tools/`.
- `src/features/stl-lab`: the STL Lab at `/make/texture` (it grew out of the Texture Lab, whose maths is still in `src/features/textures`). It opens any STL, a Garage Holds link or a saved hold, and drills, textures, paints and mirrors it. Everything is kept on the hold as it was opened; Mirror turns only what is shown and downloaded.
- `api/drill.py`: drills the STL Lab's holes, placed by hand or fitted (`tools/stl_drill.py`). It takes and returns a packed, deflated mesh, because Vercel caps a request and a response at 4.5 MB. Run it locally with `python api/drill.py` and set `DRILL_API_URL=http://127.0.0.1:8800`.
- `tests`: domain behavior tests; `tests/integration` runs the row-level security policies with two users on the local Supabase stack.
- `supabase/migrations`: the schema, applied in order by the Supabase CLI. `supabase/config.toml` configures the local stack; `src/lib/supabase/database.types.ts` is generated from it with `npm run db:types`.

## Accounts

Sign-in uses Supabase Auth with email one-time codes and Google. `src/features/auth` holds the server functions, forms, and the header menu; `src/lib/supabase` holds the request-bound clients; `src/proxy.ts` refreshes sessions on each navigation. Every user gets one profile (`supabase/migrations/`) keyed by their immutable user id, with a unique display name and optional bio. The first sign-in lands on `/welcome` to confirm the name; `/account` edits it later. Uploading, reviewing, and saving require a signed-in account with a finished profile.

## Hosted integration next

The intended hosted stack is Next.js, Supabase Postgres/Auth, and Cloudflare R2. Do not add service credentials to browser code.

See [the implementation plan](next-milestone.md) for the first complete hosted flow, focused cleanup, and ownership tests, and [docs/hosted-setup.md](hosted-setup.md) for the external configuration.

1. Replace a design's model files.
2. Moderation/reporting, pagination, and search in the database before public launch.
3. Extend static STL previews with interactive viewing and more formats when needed. Geometry processing can use a Python worker when justified.
4. Introduce Stripe Connect/Billing and access entitlements when bundles and subscriptions are in scope.

The schema has not had a production security audit. Edits, deletion, revisions, paid downloads, subscriptions, and interactive 3D viewing are not implemented.

Recipes and grades are creator/community reports. They are not certifications of hold strength.

## Implementation conventions

Keep business rules in ordinary TypeScript, validate inputs at the trusted boundary, and put database changes in migrations. Prefer small feature modules and explicit data flow. Add abstractions and dependencies only for current requirements. Test permissions, filters, uploads, and other consequential behavior rather than component internals.
