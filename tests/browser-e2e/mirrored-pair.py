"""Check that one exported file is the other left for right.

    mirrored-pair.py original.stl mirrored.stl|mirrored.3mf [...]

Reads the files themselves, with the reader the site's previews use. The
original must be lopsided, or a file that was never mirrored would pass."""
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/mesh-preview"))

from decimate import load_model  # noqa: E402


def corners(mesh, across=1):
    """Every triangle corner, wherever on a print bed the hold lies."""
    points = np.asarray(mesh.vertices) * (across, 1, 1)
    return points - (points.min(0) + points.max(0)) / 2


def farthest(points, others):
    """How far the worst of the points, some 2,000 spread over the hold, is
    from its nearest among the others."""
    points = points[:: len(points) // 2000 + 1]
    worst = 0.0
    for start in range(0, len(points), 100):
        block = points[start : start + 100, None]
        worst = max(worst, np.sqrt(((block - others) ** 2).sum(2)).min(1).max())
    return worst


def main(original_path, *mirrored_paths):
    original = load_model(Path(original_path).read_bytes())
    lopsided = farthest(corners(original, -1), corners(original))
    assert lopsided > 0.5, f"The original is its own mirror image ({lopsided} mm)"
    for path in mirrored_paths:
        mirrored = load_model(Path(path).read_bytes())
        assert mirrored.is_watertight, "The mirrored hold is not closed"
        assert mirrored.is_winding_consistent, "Its faces disagree on what is out"
        assert mirrored.volume > 0, "The mirrored hold is inside out"
        assert np.isclose(mirrored.volume, original.volume, rtol=1e-4)
        # As many holes run through it, and its points, their rims included,
        # are the original's on the other side.
        assert mirrored.euler_number == original.euler_number
        away = max(
            farthest(corners(mirrored, -1), corners(original)),
            farthest(corners(original), corners(mirrored, -1)),
        )
        assert away < 0.02, f"The mirrored hold is off by {away} mm"
        print(
            f"mirrored: {len(mirrored.faces)} triangles, "
            f"{mirrored.volume / 1000:.1f} cm3, "
            f"{1 - mirrored.euler_number // 2} holes through, off by "
            f"{away:.4f} mm at most (unmirrored, {lopsided:.1f} mm)"
        )


main(*sys.argv[1:])
