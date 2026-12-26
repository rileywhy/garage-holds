"""Check the holds the Screw Lab gives back, against the one it was given.

    drilled-stl.py uploaded.stl clean.stl drilled.stl mirrored.stl x y

The screw is the lab's default, 5 mm deep at (x, y) from the middle of the
back, and at (-x, y) in the mirrored one. `clean` is the uploaded hold
before it was turned or damaged, lying on its back."""
import json
import math
import sys
from pathlib import Path

import numpy as np
import trimesh

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from tools.custom_mounting import _solid  # noqa: E402

DEFAULTS = json.loads((ROOT / "tools/hold_hardware.json").read_text())["defaults"]
SHANK, HEAD = DEFAULTS["shank_diameter"], DEFAULTS["head_diameter"]
SEAT = 5


def load(path):
    return trimesh.load_mesh(path, file_type="stl")


def ring(solid, z, x, y):
    """The radius of the hole round (x, y) at a height, and how far its
    middle is from there."""
    for contour in solid.slice(z).to_polygons():
        points = np.asarray(contour)
        away = np.linalg.norm(points - (x, y), axis=1)
        if away.max() < HEAD:
            middle = (points.min(0) + points.max(0)) / 2
            return away.max(), np.linalg.norm(middle - (x, y))
    raise AssertionError(f"No hole round ({x}, {y}) at {z} mm")


uploaded, clean, *drilled = map(load, sys.argv[1:5])
x, y = map(float, sys.argv[5:])
whole = abs(uploaded.volume)
for mesh, at in zip(drilled, (x, -x), strict=True):
    assert mesh.is_watertight and mesh.is_winding_consistent, "Not closed"
    assert mesh.volume > 0, "Inside out"
    solid = _solid(mesh)
    assert len(solid.decompose()) == 1, "In pieces"
    # As wide, high and thick as it was, back on the wall, in the middle.
    if len(_solid(clean).decompose()) == 1 and np.isclose(whole, clean.volume, rtol=1e-3):
        np.testing.assert_allclose(mesh.extents, clean.extents, atol=0.05)
        removed = clean.volume - mesh.volume
        bore = math.pi * (SHANK / 2) ** 2 * SEAT
        most = math.pi * (HEAD / 2) ** 2 * clean.extents[2]
        assert 0.9 * bore < removed < most, f"{removed} mm3 removed"
    low, high = mesh.bounds
    assert abs(low[2]) < 0.05 and np.abs(low[:2] + high[:2]).max() < 0.1
    # A screw's width through the back, then its head's above the seat.
    recess = SEAT + (HEAD - SHANK) / 2 + 0.1
    for z, width in ((0.5, SHANK), (SEAT - 0.5, SHANK), (recess, HEAD)):
        radius, off = ring(solid, z, at, y)
        assert abs(radius - width / 2) < 0.06, f"{2 * radius} mm wide at {z} mm"
        assert off < 0.06, f"{off} mm out of place at {z} mm"
    print(f"drilled: {len(mesh.faces)} triangles, a {SHANK} mm hole and {HEAD} mm recess at ({at:g}, {y:g})")
