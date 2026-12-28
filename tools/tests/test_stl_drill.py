"""STL Lab: holes in a mesh from anywhere."""

import json
import sys
import time
import unittest
import zlib
from pathlib import Path

import manifold3d as manifold
import numpy as np
import trimesh

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from tools import stl_drill  # noqa: E402
from tools import custom_mounting  # noqa: E402
from tools.custom_mounting import _inside, _solid  # noqa: E402
from tools.hold_mounting import hole_axis  # noqa: E402


def block(size=(80, 50, 30), at=(0, 0)):
    """A block with its back on the wall plane."""
    mesh = trimesh.creation.box(extents=size)
    mesh.apply_translation((*at, size[2] / 2))
    return mesh


def answer(mesh, **settings):
    """The drilled mesh and what came back with it."""
    body = stl_drill.pack(mesh.vertices, mesh.faces, settings)
    vertices, faces, back = stl_drill.unpack(stl_drill.drill(body))
    return trimesh.Trimesh(vertices, faces, process=False), back


def drill(mesh, **settings):
    drilled, back = answer(mesh, **settings)
    return drilled, back["notes"]


def dome(width=90, height=60, depth=35, segments=96):
    """Half an ellipsoid on the wall: nowhere flat but its back."""
    solid = (
        manifold.Manifold.sphere(1, segments)
        .scale((width / 2, height / 2, depth))
        .trim_by_plane((0, 0, 1), 0)
        .to_mesh()
    )
    return trimesh.Trimesh(solid.vert_properties[:, :3], solid.tri_verts, process=False)


class WireTests(unittest.TestCase):
    def test_round_trip(self):
        mesh = block()
        for settings in ({}, {"a": "x"}, {"custom_holes": "s,0,0,6"}):
            with self.subTest(settings=settings):
                vertices, faces, back = stl_drill.unpack(
                    stl_drill.pack(mesh.vertices, mesh.faces, settings)
                )
                np.testing.assert_allclose(vertices, mesh.vertices)
                np.testing.assert_array_equal(faces, mesh.faces)
                self.assertEqual(back, settings)

    def test_damaged_or_oversized_bodies_are_refused(self):
        mesh = block()
        good = stl_drill.pack(mesh.vertices, mesh.faces, {})
        raw = zlib.decompress(good)
        for body, words in (
            (b"", "one piece"),
            (b"not a hold", "one piece"),
            (good[:-8], "one piece"),
            (zlib.compress(raw[:-4]), "one piece"),
            (zlib.compress(raw[:4]), "one piece"),
            (zlib.compress(stl_drill.HEADER.pack(3, 0, 0)), "at most"),
            (zlib.compress(stl_drill.HEADER.pack(3, 10**9, 0)), "at most"),
            (zlib.compress(bytes(stl_drill.MAX_UNPACKED + 100)), "one piece"),
            (stl_drill.pack(mesh.vertices, mesh.faces + 1, {}), "cannot be read"),
            (stl_drill.pack(mesh.vertices * np.nan, mesh.faces, {}), "cannot be read"),
        ):
            with self.subTest(body=body[:12]), self.assertRaisesRegex(ValueError, words):
                stl_drill.unpack(body)

    def test_settings_are_checked(self):
        for settings, words in (
            ({}, "at least one hole"),
            ({"custom_holes": "s,0,0,6", "width": 3}, "Unknown settings: width"),
            ({"custom_holes": "s,0,0,6", "shank_diameter": "5"}, "must be a number"),
            ({"custom_holes": "s,0,0,6", "shank_diameter": True}, "must be a number"),
            ({"custom_holes": "s,0,0,6", "shank_diameter": float("nan")}, "finite"),
            ({"custom_holes": "s,0,0"}, "hole 1 must be"),
            ({"auto": "all"}, "how many"),
            ({"auto": [1]}, "how many"),
            ({"auto": [1, True]}, "how many"),
            ({"auto": [1, 1.5]}, "how many"),
            ({"auto": [0, 0]}, "at least one hole"),
            ({"auto": [5, 0]}, "at most 4 bolts and 6 screws"),
        ):
            with self.subTest(settings=settings), self.assertRaisesRegex(ValueError, words):
                stl_drill.parse_settings(settings)
        # Sizes keep to the sliders, and the head clears its screw.
        p, (hole,) = stl_drill.parse_settings(
            {"custom_holes": "s,1,2,6", "shank_diameter": 50, "head_diameter": 1}
        )
        self.assertEqual((hole.shank, hole.head), (8, 10))
        self.assertEqual((p.shank_diameter, p.head_diameter), (8, 10))


class DrillTests(unittest.TestCase):
    def test_a_screw_and_a_bolt_are_cut_where_placed(self):
        plain = block()
        mesh, notes = drill(plain, custom_holes="s,-20,5,8;b,15,0,10")
        self.assertEqual(notes, [])
        self.assertTrue(mesh.is_watertight)
        np.testing.assert_allclose(mesh.bounds, plain.bounds, atol=1e-4)
        self.assertLess(mesh.volume, plain.volume)
        back = _solid(mesh).slice(0.5).to_polygons()
        front = _solid(mesh).slice(29).to_polygons()
        for x, y in ((-20, 5), (15, 0)):
            self.assertFalse(_inside((x, y), back))
            self.assertFalse(_inside((x, y), front))
        self.assertTrue(_inside((0, 0), back))

    def test_a_file_turned_inside_out_still_drills(self):
        mesh = block()
        mesh.faces = mesh.faces[:, ::-1]
        drilled, _ = drill(mesh, custom_holes="s,0,0,8")
        self.assertGreater(drilled.volume, 0)
        self.assertTrue(drilled.is_watertight)

    def test_overlapping_shapes_are_joined(self):
        pair = trimesh.util.concatenate([block(), block((40, 40, 45), (30, 0))])
        drilled, _ = drill(pair, custom_holes="s,0,0,8")
        self.assertTrue(drilled.is_watertight)
        self.assertEqual(len(_solid(drilled).decompose()), 1)

    def test_a_hollow_stays_hollow(self):
        inner = trimesh.creation.box(extents=(40, 20, 10))
        inner.apply_translation((-15, 0, 15))
        inner.faces = inner.faces[:, ::-1]
        hollow = trimesh.util.concatenate([block(), inner])
        drilled, _ = drill(hollow, custom_holes="s,25,0,8")
        solid_too, _ = drill(block(), custom_holes="s,25,0,8")
        self.assertTrue(drilled.is_watertight)
        self.assertAlmostEqual(solid_too.volume - drilled.volume, 8000, delta=1)

    def test_a_part_saved_inside_out_is_still_a_part(self):
        extra = block((40, 40, 45), (30, 0))
        extra.faces = extra.faces[:, ::-1]
        pair = trimesh.util.concatenate([block(), extra])
        drilled, _ = drill(pair, custom_holes="s,-20,0,8")
        self.assertAlmostEqual(drilled.bounds[1][2], 45, places=3)
        self.assertTrue(drilled.is_watertight)

    def test_a_crumb_beside_the_hold_is_left_out(self):
        for size in (0.05, 0.5):
            with self.subTest(size=size):
                crumb = block((size, size, size), (60, 0))
                crumb.apply_translation((0, 0, 10))
                drilled, _ = drill(
                    trimesh.util.concatenate([block(), crumb]),
                    custom_holes="s,0,0,8",
                )
                self.assertTrue(drilled.is_watertight)
                self.assertEqual(len(_solid(drilled).decompose()), 1)
                self.assertAlmostEqual(drilled.bounds[1][0], 40, places=3)

    def test_a_chip_a_hole_cuts_free_is_left_out(self):
        # An arm over the block's front, held up only by a post that stands
        # where the head goes. Drilled, what is left of it is loose.
        def armed(thick):
            post = trimesh.creation.box(extents=(1, thick, 3))
            post.apply_translation((4, 0, 31))
            arm = trimesh.creation.box(extents=(4, thick, thick))
            arm.apply_translation((5.5, 0, 32))
            return trimesh.util.concatenate([block(), post, arm])

        drilled, _ = drill(armed(0.4), custom_holes="s,0,0,8")
        self.assertTrue(drilled.is_watertight)
        self.assertEqual(len(_solid(drilled).decompose()), 1)
        self.assertAlmostEqual(drilled.bounds[1][2], 30, places=3)
        # One big enough to print still is a piece cut off the hold.
        with self.assertRaisesRegex(ValueError, "into pieces"):
            drill(armed(1.5), custom_holes="s,0,0,8")

    def test_what_cannot_be_drilled_says_why(self):
        opened = block()
        opened.update_faces(np.arange(len(opened.faces)) > 0)
        apart = trimesh.util.concatenate([block(), block(at=(200, 0))])
        for mesh, holes, words in (
            (opened, "s,0,0,8", "not one closed shape"),
            (apart, "s,0,0,8", "2 separate parts"),
            (block(), "s,300,0,8", "misses the hold"),
        ):
            with self.subTest(words=words), self.assertRaisesRegex(ValueError, words):
                drill(mesh, custom_holes=holes)

    def test_a_breakout_is_noted(self):
        _, notes = drill(block(), custom_holes="s,38,0,8")
        self.assertTrue(any("breaks out of the side" in note for note in notes), notes)
        json.dumps(notes)


class DenseTests(unittest.TestCase):
    def test_a_detailed_scan_is_drilled_well_inside_the_time_it_has(self):
        # Vercel stops the function after 30 seconds and at 4.5 MB.
        scan = dome(170, 120, 50, segments=1000)
        self.assertGreater(len(scan.faces), 200_000)
        body = stl_drill.pack(scan.vertices, scan.faces, {"auto": [2, 2]})
        self.assertLess(len(body), stl_drill.MAX_BODY)
        started = time.monotonic()
        drilled = stl_drill.drill(body)
        took = time.monotonic() - started
        print(f"{len(scan.faces)} triangles, {len(body)} bytes: {took:.1f} s")
        self.assertLess(took, 15)
        self.assertLess(len(drilled), stl_drill.MAX_BODY)


class AngledTests(unittest.TestCase):
    def test_a_leaning_screw_is_open_all_along_its_own_axis(self):
        # Down, right, up, left and a corner between: a lean the wrong way
        # would leave plastic on the axis.
        for lean in (0, 90, 180, 270, 45):
            with self.subTest(lean=lean):
                text = f"s,2,-3,10,30,{lean}"
                mesh, back = answer(block((120, 120, 30)), custom_holes=text)
                self.assertTrue(mesh.is_watertight)
                # As closed in a file, which joins corners a hair apart.
                merged = trimesh.Trimesh(mesh.vertices, mesh.faces, process=True)
                self.assertTrue(merged.is_watertight)
                self.assertEqual(back["holes"], text if lean else "s,2,-3,10,30")
                (hole,) = custom_mounting.holes_for(
                    stl_drill.parse_settings({"custom_holes": text})[0], text
                )
                axis = hole_axis(hole)
                solid = _solid(mesh)
                for z in (0.01, 0.5, 6, 15, 29):
                    x, y, _ = (2, -3, 0) + axis * (z / axis[2])
                    section = solid.slice(z).to_polygons()
                    self.assertFalse(_inside((x, y), section), z)
                    # The shank's width below the seat, the head's above.
                    wide = hole.shank if z / axis[2] < 10 else hole.head
                    if 10 < z / axis[2] < 13:
                        continue
                    if z < 1:
                        # Clear from edge to edge where it meets the wall:
                        # an oval, longer along the lean.
                        way = axis[:2] / np.hypot(*axis[:2])
                        long = hole.shank / 2 / axis[2]
                        for end in (-1, 1):
                            rim = (x, y) + end * way * (long - 0.2)
                            self.assertFalse(_inside(tuple(rim), section), z)
                    # Across the lean, the opening is as wide as the drill.
                    level = np.array([-axis[1], axis[0]]) / np.hypot(*axis[:2])
                    for side in (-1, 1):
                        inner = (x, y) + side * level * (wide / 2 - 0.2)
                        outer = (x, y) + side * level * (wide / 2 + 0.2)
                        self.assertFalse(_inside(tuple(inner), section), z)
                        self.assertTrue(_inside(tuple(outer), section), z)

    def test_a_bolt_does_not_lean(self):
        with self.assertRaisesRegex(ValueError, "goes in straight"):
            drill(block(), custom_holes="b,0,0,10,30")


class AutomaticTests(unittest.TestCase):
    def check(self, mesh, bolts, screws, auto=None):
        drilled, back = answer(mesh, auto=auto or [bolts, screws])
        self.assertEqual(back["notes"], [])
        self.assertTrue(drilled.is_watertight)
        holes = custom_mounting.parse(back["holes"])
        self.assertEqual(sum(h[0] for h in holes), bolts)
        self.assertEqual(sum(not h[0] for h in holes), screws)
        section = _solid(drilled).slice(0.5).to_polygons()
        for _, x, y, seat, angle, _ in holes:
            self.assertFalse(_inside((x, y), section))
            self.assertGreaterEqual(seat, 5)
            self.assertEqual(angle, 0)
        # The same holes by hand cut the same hold.
        again, _ = answer(mesh, custom_holes=back["holes"])
        self.assertAlmostEqual(again.volume, drilled.volume, delta=0.01)
        return holes

    def test_every_count_that_fits_is_fitted(self):
        big = block((260, 140, 45))
        for bolts in range(stl_drill.MAX_AUTO_BOLTS + 1):
            for screws in range(stl_drill.MAX_AUTO_SCREWS + 1):
                if bolts + screws:
                    with self.subTest(bolts=bolts, screws=screws):
                        self.check(big, bolts, screws)

    def test_holes_spread_along_a_long_hold_whichever_way_it_runs(self):
        for size, axis in (((240, 60, 40), 0), ((60, 240, 40), 1)):
            with self.subTest(size=size):
                holes = self.check(block(size), 2, 0)
                a, b = (np.array(h[1:3]) for h in holes)
                self.assertGreater(abs(a - b)[axis], 100)
                self.assertLess(abs(a - b)[1 - axis], 1)
                np.testing.assert_allclose(a + b, 0, atol=5)

    def test_the_best_layout_goes_by_size(self):
        self.check(block((240, 80, 40)), 2, 2, "best")
        self.check(dome(), 1, 1, "best")
        # Too small for a bolt's 20 mm recess.
        self.check(block((60, 18, 20)), 0, 2, "best")

    def test_existing_holes_are_left_alone(self):
        once, first = answer(block((160, 80, 40)), auto=[1, 0])
        _, second = answer(once, auto=[1, 2])
        x, y = custom_mounting.parse(first["holes"])[0][1:3]
        for bolt, u, v, *_ in custom_mounting.parse(second["holes"]):
            self.assertGreater(np.hypot(u - x, v - y), 10 + (10 if bolt else 5.5))

    def test_what_does_not_fit_says_so(self):
        for mesh, auto, words in (
            (block((60, 40, 25)), [4, 6], "4 bolts and 6 screws will not fit"),
            (block((60, 18, 20)), [1, 0], "1 bolt will not fit"),
            (block((9, 9, 9)), "best", "No screw or bolt fits"),
        ):
            with self.subTest(words=words), self.assertRaisesRegex(ValueError, words):
                drill(mesh, auto=auto)


if __name__ == "__main__":
    unittest.main()
