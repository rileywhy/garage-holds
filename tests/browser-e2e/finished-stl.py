"""Check what the STL Lab hands over for one hold.

    finished-stl.py spec.json

The spec names the files (plain: drilled only; textured: drilled and
textured; clean: the hold as its lab built it, lying on its back), the holes
as custom_holes text, and `own`, the centres of the holes the hold came
with. Every hole must be there, in its place, leaning its way and as wide as
its hardware, and the texture must be on the hold but not in any hole."""
import json
import math
import sys
from pathlib import Path
from types import SimpleNamespace

import manifold3d as manifold
import numpy as np
import trimesh

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from tools import hold_hardware  # noqa: E402
from tools.custom_mounting import _inside, _solid, holes_for  # noqa: E402
from tools.hold_mounting import Hole, _onto, hole_axis  # noqa: E402

spec = SimpleNamespace(**json.loads(Path(sys.argv[1]).read_text()))


def load(path):
    mesh = trimesh.load_mesh(path, file_type="stl")
    assert mesh.is_watertight and mesh.is_winding_consistent, f"{path} is not closed"
    assert mesh.volume > 0, f"{path} is inside out"
    solid = _solid(mesh)
    assert len(solid.decompose()) == 1, f"{path} is in pieces"
    return mesh, solid


def column(hole, radius, start, length):
    cutter = manifold.Manifold.cylinder(length, radius, circular_segments=64)
    return cutter.translate((0, 0, start)).transform(
        _onto(hole_axis(hole), hole.x, hole.y)
    )


holes = holes_for(SimpleNamespace(**hold_hardware.DEFAULTS), spec.holes)
plain, plain_solid = load(spec.plain)
textured, textured_solid = load(spec.textured)
low, high = plain.bounds
assert abs(low[2]) < 0.05 and np.abs(low[:2] + high[:2]).max() < 0.1, plain.bounds
own = []
if spec.clean:
    clean = trimesh.load_mesh(spec.clean, file_type="stl")
    if spec.whole:
        np.testing.assert_allclose(plain.extents, clean.extents, atol=0.05)
    middle = clean.bounds.mean(axis=0)
    d = hold_hardware.DEFAULTS
    own = [
        Hole(x - middle[0], y - middle[1], d["shank_diameter"], d["head_diameter"], 0, False)
        for x, y in spec.own
    ]
through = 1 - plain.euler_number // 2
assert through == len(holes) + len(own), f"{through} holes through, not {len(holes)} + {len(own)}"

# Each hole, on both files: empty just inside its wall and plastic just
# outside, halfway up the shank and just past the countersink. Points level
# with the axis across the lean, and either way along it.
for name, solid in (("plain", plain_solid), ("textured", textured_solid)):
    slices = {}
    for number, hole in enumerate(holes, 1):
        axis = hole_axis(hole)
        frame = np.array(_onto(axis, 0, 0))[:, :3]
        cone = 0 if hole.bolt else (hole.head - hole.shank) / 2
        for along, width in ((hole.seat / 2, hole.shank), (hole.seat + cone + 0.5, hole.head)):
            for turn in np.arange(8) * math.pi / 4:
                spoke = frame @ (math.cos(turn), math.sin(turn), 0)
                for gap, empty in ((-0.15, True), (0.15, False)):
                    point = (hole.x, hole.y, 0) + axis * along + spoke * (width / 2 + gap)
                    if point[2] < 0.2:
                        continue
                    z = round(float(point[2]), 3)
                    if z not in slices:
                        slices[z] = solid.slice(z).to_polygons()
                    assert _inside(tuple(point[:2]), slices[z]) != empty, (
                        f"{name}: hole {number} ({hole}) is off {along:.1f} mm up, {gap:+} mm from its wall"
                    )

raised = textured_solid - plain_solid
lowered = plain_solid - textured_solid
relief = raised.volume() + lowered.volume()
in_holes = 0.0
for hole in [*holes, *own]:
    column_of = column(hole, hole.head / 2 - 0.05, 0.5, 300)
    in_holes = max(in_holes, (raised ^ column_of).volume() + (lowered ^ column_of).volume())
assert relief > spec.relief, f"Only {relief:.0f} mm3 of texture"
assert in_holes < 1, f"{in_holes:.2f} mm3 of texture in a hole"
back = [solid.slice(0.5).area() for solid in (plain_solid, textured_solid)]
assert math.isclose(*back, rel_tol=1e-3), f"The back changed: {back}"
print(
    f"{len(textured.faces)} triangles, {len(holes)} holes as asked"
    f" ({sum(h.bolt for h in holes)} bolts, {sum(bool(h.angle) for h in holes)} leaning)"
    f" beside {len(own)} of its own, {relief:.0f} mm3 of texture,"
    f" {in_holes:.3f} mm3 of it in a hole"
)
