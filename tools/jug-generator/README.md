# Jug Lab — local demo

Run `./tools/jug-generator/run.ps1` in PowerShell, then open http://127.0.0.1:8780/.
The launcher reuses the Crimp Lab Python environment. The site version is at
`/make/jug`, backed by the same engine through `api/jug.py`.

For local site development, run `python tools/jug-generator/serve_api.py` and
set `JUG_API_URL=http://127.0.0.1:8781` when running Next.js. Omit this variable
on Vercel; the Python function serves `/api/jug` directly.

The jug is a larger, deep, strongly incut crimp with a smooth rounded contact
edge. The default uses a 158 mm sweep span, 57.5 mm edge depth, 90% bite (56° incut) and a
10.5 mm lip radius and a 100 mm nominal mounting-base height along the wall.
The whole gripping section follows an arch into the wall,
then is trimmed flush at Z=0; the finished width is smaller than the sweep span.
The centre section stays unchanged instead of being squeezed at the shoulders.
The lab opens on the Bucket jug (`START`), a preset rather than new
`Parameters()` defaults: links and saved presets store what differs from the
defaults, so changing those would reshape jugs people already have.

| Preset         | Size (mm)      | Bucket behind the lip | Top screws        |
| -------------- | -------------- | --------------------- | ----------------- |
| Bucket jug     | 140 × 99 × 56  | 36 mm                 | 72% of the way up |
| Board jug      | 125 × 91 × 52  | 28 mm                 | 75%               |
| Deep jug       | 136 × 116 × 69 | 50 mm                 | 78%               |
| Two-handed jug | 229 × 109 × 63 | 46 mm                 | 86%, six screws   |

The bucket is how far a 16 mm finger laid against the wall drops below the lip.
A deep one leaves no back behind it, so the ends sweep in to the wall to give
the outer screws somewhere high to go, and the body reaches well below the
grip. The Juggier slider (0–100%) deepens any of them: up to 24 mm more reach
and 48 mm more body, which keeps the calculated pull on the top screws about
level.

The Handlebar preset switches the Shape tab's body shape to Handlebar: an oval
bar (32 mm thick, 15% wider up the wall) arched 45 mm off the wall over 100 mm
of hand room, on two flared feet. Each foot takes two countersunk screws, one
above the other, as far apart as the foot allows, drilled straight in and opening out of the foot's outer
shoulder, so the hold never pivots on one screw per end; there is no bolt
option, since the middle stands clear of the wall. Its controls are overall
size, hand room, finger gap and bar thickness, plus the screw hardware and
seat (automatic seats follow the shared rule, 20 mm on the preset). Print it
on its wall face with supports under the bar. Saved jugs without a shape load
as jugs.

Grip controls are overall size (50–160%), more/less bite, grip reach, arc rise,
and lip comfort. Size scales geometry before hole fitting, leaving hardware
diameters unchanged. The bite slider maps 0–180% to 20–60° incut; 90% is the midpoint and maps to 56°. It is not a grade. Grip reach spans 15–140 mm. Width goes up to 400 mm.
Millimeter lengths include inch equivalents. Jugs start with four screws, six on
the two-handed one. Automatic mounting tries every span out to the ends, takes
the one that puts the outer screws highest, and puts every screw as high as it fits, at the top of the back face it can
come out through: a jug is levered off the wall about its bottom edge, and on
weak plywood screws lower down were pulled out. That back face reaches higher
toward the ends than at the middle, so the inner screws lean outward as well
(the inner pair of four sits 65% of the way to the outer pair, not a third),
unless their recesses would then crowd each other. The mounting tab's screw
arc slider (0 by default) lowers the inner screws again by up to 20 mm at the
center, tapering to zero at the outer screws; available material limits
it. Odd counts have one deepest center screw,
and even counts have a matched inner pair.
The preview limits the arc slider to the offset that fits and returns the
applied value, so values beyond the available material do not silently produce
identical models.
Automatic span is never narrower than the hole count's own share of the mounting width (60%, plus 2% for each hole past two). Editing manual screw span switches off
automatic span. Span follows the finished mounting width, with additional
spread as holes are added. The loop-arrow reset beside span or seat restores
automatic fitting; double-clicking either slider does the same. Other sliders
reset to their defaults.
Body-height inputs keep your requested value. The preview reports a fitted
height when the requested base cannot contain the grip and mounting holes.
The outside shape is resolved independently of the screw seat. Automatic
fitting aims for 40% of the projection (at most 20 mm) and comes down to fit,
preferring at least 8 mm and never leaving less than 5 mm under the screw
heads. Among the seats down to that 8 mm, the row takes the one that puts the
outer screws highest (a shallower seat lets the head recesses reach further
into the wings, where the back rises), and the deeper seat whenever the
heights are within a quarter of a millimetre. A jug too small for its screw row at that seat (a Deep jug below about
90%, a Board jug below about 85%) closes the row up toward the middle, where
the body is thick, and keeps its size; only when even the closest row does not
fit does the body grow below the grip, by up to 30 mm of body height, reported
like any other adjusted setting. A seat set by hand drills the same holes at
its own depth. Reset restores
automatic fitting. Adjusting seat selects a manual
depth while preserving body dimensions
and hole centers. Its range reaches the top of the hold profile. Where the
chosen seat is above the local surface, the countersink no longer intersects
the hold, leaving only the through-hole.
Head recesses and shanks retain at least 2 mm of material to the body edges at
the fitting slices; bolt mode keeps 5 mm for both. The body itself is still
sized with 5 mm around each head, so saved jugs keep their outside while their
screws sit higher. This geometric clearance is not a strength rating.

`crimp_engine.py` loads the existing Crimp Lab as an isolated Python package.
`geometry.py` delegates mesh generation, fitting, screw holes and material
estimates to that engine. There is no separate scoop or cavity geometry.
`parameters.py` owns the jug defaults and exposes the shared control schema.

The browser offers 3D and 40° board previews, settings files and STL export.
Settings use `garage-holds-jug`, version 2; version 1 scoop settings are not
compatible with this replacement and are rejected rather than misinterpreted.

Run tests with:

```powershell
& './tools/crimp-generator/.venv/Scripts/python.exe' -m unittest discover -s tools/jug-generator/tests
& './tools/crimp-generator/.venv/Scripts/python.exe' -m unittest discover -s tools/crimp-generator/tests
```

A closed mesh does not establish printed hold strength.

Mounting offers screw-only or a centred M10 bolt plus one off-centre anti-rotation screw. Bolt clearance defaults to 10.5 mm with a 20 mm flat-bottom counterbore; both are adjustable. The bolt never moves sideways to fit.
