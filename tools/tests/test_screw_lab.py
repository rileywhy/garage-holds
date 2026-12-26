"""Screw Lab: holes in a mesh from anywhere."""

import json
import sys
import unittest
import zlib
from pathlib import Path

import numpy as np
import trimesh

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from tools import screw_lab  # noqa: E402
from tools.custom_mounting import _inside, _solid  # noqa: E402


def block(size=(80, 50, 30), at=(0, 0)):
    """A block with its back on the wall plane."""
    mesh = trimesh.creation.box(extents=size)
    mesh.apply_translation((*at, size[2] / 2))
    return mesh


def drill(mesh, **settings):
    body = screw_lab.pack(mesh.vertices, mesh.faces, settings)
    vertices, faces, answer = screw_lab.unpack(screw_lab.drill(body))
    return trimesh.Trimesh(vertices, faces, process=False), answer["notes"]


class WireTests(unittest.TestCase):
    def test_round_trip(self):
        mesh = block()
        for settings in ({}, {"a": "x"}, {"custom_holes": "s,0,0,6"}):
            with self.subTest(settings=settings):
                vertices, faces, back = screw_lab.unpack(
                    screw_lab.pack(mesh.vertices, mesh.faces, settings)
                )
                np.testing.assert_allclose(vertices, mesh.vertices)
                np.testing.assert_array_equal(faces, mesh.faces)
                self.assertEqual(back, settings)

    def test_damaged_or_oversized_bodies_are_refused(self):
        mesh = block()
        good = screw_lab.pack(mesh.vertices, mesh.faces, {})
        raw = zlib.decompress(good)
        for body, words in (
            (b"", "one piece"),
            (b"not a hold", "one piece"),
            (good[:-8], "one piece"),
            (zlib.compress(raw[:-4]), "one piece"),
            (zlib.compress(raw[:4]), "one piece"),
            (zlib.compress(screw_lab.HEADER.pack(3, 0, 0)), "at most"),
            (zlib.compress(screw_lab.HEADER.pack(3, 10**9, 0)), "at most"),
            (zlib.compress(bytes(screw_lab.MAX_UNPACKED + 100)), "one piece"),
            (screw_lab.pack(mesh.vertices, mesh.faces + 1, {}), "cannot be read"),
            (screw_lab.pack(mesh.vertices * np.nan, mesh.faces, {}), "cannot be read"),
        ):
            with self.subTest(body=body[:12]), self.assertRaisesRegex(ValueError, words):
                screw_lab.unpack(body)

    def test_settings_are_checked(self):
        for settings, words in (
            ({}, "at least one hole"),
            ({"custom_holes": "s,0,0,6", "width": 3}, "Unknown settings: width"),
            ({"custom_holes": "s,0,0,6", "shank_diameter": "5"}, "must be a number"),
            ({"custom_holes": "s,0,0,6", "shank_diameter": True}, "must be a number"),
            ({"custom_holes": "s,0,0,6", "shank_diameter": float("nan")}, "finite"),
            ({"custom_holes": "s,0,0"}, "hole 1 must be"),
        ):
            with self.subTest(settings=settings), self.assertRaisesRegex(ValueError, words):
                screw_lab.parse_settings(settings)
        # Sizes keep to the sliders, and the head clears its screw.
        (hole,) = screw_lab.parse_settings(
            {"custom_holes": "s,1,2,6", "shank_diameter": 50, "head_diameter": 1}
        )
        self.assertEqual((hole.shank, hole.head), (8, 10))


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


if __name__ == "__main__":
    unittest.main()
