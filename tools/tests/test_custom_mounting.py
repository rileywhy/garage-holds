"""Custom mounting: holes placed by hand, through each lab's API."""

import importlib.util
import io
import sys
import unittest
from dataclasses import asdict
from pathlib import Path

import numpy as np
import trimesh

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from tools import custom_mounting as cm  # noqa: E402
from tools.custom_mounting import _inside, _solid  # noqa: E402

LABS = ("crimp", "jug", "foot", "pinch", "roundpinch", "pocket", "sloper", "crack")


def api(name):
    spec = importlib.util.spec_from_file_location(
        f"custom_api_{name}", ROOT / "api" / f"{name}.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def parse(module, values):
    contract = getattr(module, "contract", module)
    return contract.parse_parameters(values)


def schema(module):
    contract = getattr(module, "contract", module)
    return cm.schema(contract.schema())


class TextTests(unittest.TestCase):
    def test_round_trip_and_canonical_text(self):
        text = "s,-40.54,8,6;b,0,-0.01,12.25"
        self.assertEqual(
            cm.parse(text),
            [(False, -40.54, 8.0, 6.0, 0, 0), (True, 0.0, -0.01, 12.25, 0, 0)],
        )
        self.assertEqual(cm.format_holes(cm.parse(text)), "s,-40.5,8,6;b,0,0,12.2")
        self.assertEqual(cm.parse(""), [])

    def test_refusals_say_which_hole(self):
        for text, words in (
            ("s,1,2", "hole 1 must be"),
            ("s,1,2,3;x,1,2,3", "hole 2 must be"),
            ("s,a,2,3", "must use numbers"),
            ("s,nan,2,3", "finite"),
            ("s,900,2,3", "too far"),
            ("s,1,2,-1", "depth"),
            (";".join(["s,0,0,5"] * 13), "at most 12"),
            ("s,0,0,5,30,90,1", "hole 1 must be"),
            ("s,0,0,5,nan", "finite"),
            ("s,0,0,5,5", "10 to 45 degrees"),
            ("s,0,0,5,50", "10 to 45 degrees"),
            ("s,0,0,5,-20", "10 to 45 degrees"),
            ("b,0,0,5,20", "goes in straight"),
        ):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, words):
                cm.parse(text)

    def test_a_depth_under_the_floor_is_raised_to_it(self):
        # A recess starting at the wall leaves the head nothing to pull on.
        self.assertEqual(cm.MIN_SEAT, 2.0)
        self.assertEqual(cm.parse("s,1,2,0;b,1,2,1.5;s,1,2,2.5"), [
            (False, 1.0, 2.0, 2.0, 0, 0),
            (True, 1.0, 2.0, 2.0, 0, 0),
            (False, 1.0, 2.0, 2.5, 0, 0),
        ])
        self.assertEqual(cm.split({cm.KEY: "s,1,2,0"})[1], "s,1,2,2")

    def test_a_lean_is_kept_and_a_straight_hole_reads_as_it_always_did(self):
        for text, canonical in (
            ("s,0,-20,8,30", "s,0,-20,8,30"),
            ("s,0,-20,8,30,90", "s,0,-20,8,30,90"),
            ("s,0,-20,8,30,-90", "s,0,-20,8,30,270"),
            ("s,0,-20,8,30,360", "s,0,-20,8,30"),
            ("s,0,-20,8,0,90", "s,0,-20,8"),
            ("b,0,-20,8,0", "b,0,-20,8"),
        ):
            with self.subTest(text=text):
                self.assertEqual(cm.format_holes(cm.parse(text)), canonical)
                self.assertEqual(cm.parse(canonical), cm.parse(text))

    def test_split_keeps_other_settings(self):
        values, holes = cm.split({"width": 4, cm.KEY: "s,1.04,2,3"})
        self.assertEqual(values, {"width": 4})
        self.assertEqual(holes, "s,1,2,3")


class LabTests(unittest.TestCase):
    def test_every_lab_drills_the_holes_where_asked(self):
        for name in LABS:
            with self.subTest(lab=name):
                module = api(name)
                defaults = schema(module)["defaults"]
                self.assertEqual(defaults[cm.KEY], "")
                values, _ = cm.split(defaults | {"screws": True})
                p = parse(module, values)
                automatic = module.cached_model(p, "preview", "").preview()
                points = (automatic.get("screws") or []) + (
                    automatic.get("bolts") or []
                )
                self.assertTrue(points)
                # Every automatic hole, as a screw 3 mm higher.
                text = cm.format_holes([(False, x, y + 3, 5) for x, y in points])
                model = module.cached_model(p, "preview", text)
                preview = cm.report(
                    model.preview() | {"design": {"parameters": {}}}, model, text
                )
                self.assertEqual(preview["design"]["parameters"][cm.KEY], text)
                self.assertTrue(preview["design"]["parameters"]["screws"])
                self.assertIn("mounting_notes", preview)
                asked = [(x, y + 3) for x, y in points]
                self.assertEqual(len(preview["screws"]), len(asked))
                for got, want in zip(preview["screws"], asked):
                    self.assertTrue(np.allclose(got, want, atol=0.06), (got, want))
                # The hole really is there: no plastic at its centre on the
                # back, and the mesh is one closed body.
                back = _solid(model.mesh).slice(0.5).to_polygons()
                for x, y in preview["screws"]:
                    self.assertFalse(_inside((x, y), back), (x, y))
                self.assertTrue(model.mesh.is_watertight)

    def test_holes_off_leaves_the_automatic_build(self):
        module = api("pinch")
        values, _ = cm.split(schema(module)["defaults"] | {"screws": False})
        p = parse(module, values)
        model = module.cached_model(p, "preview", "s,0,0,5")
        preview = cm.report(model.preview(), model, "s,0,0,5")
        self.assertEqual(preview["screws"], [])
        self.assertEqual(preview["parameters"][cm.KEY], "s,0,0,5")
        self.assertNotIn("mounting_notes", preview)

    def test_a_hole_off_the_back_is_refused(self):
        module = api("crimp")
        values, _ = cm.split(schema(module)["defaults"])
        p = parse(module, values)
        with self.assertRaisesRegex(ValueError, "misses the hold"):
            module.cached_model(p, "preview", "s,0,300,5")

    def test_a_breakout_and_an_overlap_are_noted_not_refused(self):
        module = api("jug")
        values, _ = cm.split(schema(module)["defaults"])
        p = parse(module, values)
        # High on the jug's wings, where the automatic row would not go,
        # and two holes on top of each other.
        model = module.cached_model(
            p, "preview", "s,-50,6,3;s,50,6,3;s,0,-32,8;s,2,-32,8"
        )
        notes = model.custom_mounting["notes"]
        self.assertIn("holes 3 and 4 overlap", notes)
        self.assertTrue(model.mesh.is_watertight)
        back = _solid(model.mesh).slice(0.5).to_polygons()
        self.assertFalse(_inside((-50, 6), back))

    def test_a_hole_deeper_than_the_hold_is_named_as_too_deep(self):
        module = api("sloper")
        values, _ = cm.split(schema(module)["defaults"])
        p = parse(module, values)
        thick = float(module.cached_model(p, "preview", "").mesh.bounds[1, 2])
        fine = module.cached_model(p, "preview", "s,0,0,10")
        self.assertEqual(fine.custom_mounting["notes"], [])
        # Deeper than the sloper stands at its middle, and wholly above it:
        # both too deep, neither a breakout through the side.
        for seat in (thick - 8, thick + 10):
            with self.subTest(seat=seat):
                model = module.cached_model(p, "preview", f"s,0,0,{seat:g}")
                notes = model.custom_mounting["notes"]
                self.assertEqual(len(notes), 1, notes)
                self.assertIn("hole 1 is deeper than the hold is thick there", notes[0])

    def test_a_leaning_screw_is_drilled_in_a_lab(self):
        module = api("sloper")
        values, _ = cm.split(schema(module)["defaults"])
        p = parse(module, values)
        text = "s,0,0,12,20,90"
        model = module.cached_model(p, "preview", text)
        self.assertEqual(model.custom_mounting["notes"], [])
        self.assertTrue(model.mesh.is_watertight)
        solid = _solid(model.mesh)
        # Open along the lean, and closed straight above where it starts.
        for z in (1, 8, 14):
            section = solid.slice(z).to_polygons()
            self.assertFalse(_inside((z * np.tan(np.radians(20)), 0), section))
        self.assertTrue(_inside((-2, 0), solid.slice(14).to_polygons()))

    def test_leaning_holes_survive_being_written_to_an_stl(self):
        # An STL rounds every corner and repeats it, so corners a hair apart
        # become one: the file has to be as closed as the solid was.
        module = api("sloper")
        values, _ = cm.split(schema(module)["defaults"])
        p = parse(module, values)
        for text in (
            "s,-5,-32,16,30,90;b,-38,15,20;b,38,15,20;s,-35,-28,16,20",
            "s,10,-20,14,45,135;s,-20,10,18,10,300;s,30,5,16,33,200",
        ):
            with self.subTest(text=text):
                mesh = module.cached_model(p, "preview", text).mesh
                again = trimesh.load_mesh(
                    io.BytesIO(mesh.export(file_type="stl")), file_type="stl"
                )
                self.assertTrue(again.is_watertight)
                self.assertTrue(again.is_winding_consistent)
                self.assertAlmostEqual(again.volume, mesh.volume, delta=1)

    def test_a_lean_that_brings_the_head_to_the_wall_is_noted(self):
        module = api("sloper")
        values, _ = cm.split(schema(module)["defaults"])
        p = parse(module, values)
        notes = module.cached_model(p, "preview", "s,0,0,4,45").custom_mounting[
            "notes"
        ]
        self.assertTrue(any("low side" in note for note in notes), notes)

    def test_bolts_and_depths_are_drilled_as_asked(self):
        module = api("pinch")
        values, _ = cm.split(schema(module)["defaults"])
        p = parse(module, values)
        shallow = module.cached_model(p, "preview", "b,0,0,6")
        deep = module.cached_model(p, "preview", "b,0,0,14")
        self.assertEqual(shallow.preview()["bolts"], [(0.0, 0.0)])
        # The deeper seat leaves more plastic under the bolt head.
        self.assertGreater(deep.mesh.volume, shallow.mesh.volume)
        solid = _solid(deep.mesh)
        ring = solid.slice(10).to_polygons()
        head = p.bolt_head_diameter / 2
        self.assertFalse(
            _inside((head - 1, 0), _solid(shallow.mesh).slice(10).to_polygons())
        )
        self.assertTrue(_inside((head - 1, 0), ring) or not np.any(ring))


if __name__ == "__main__":
    unittest.main()
