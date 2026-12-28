"""A saved hold reopens as it was saved, in every parametric lab.

A hold is kept two ways. A settings file holds every setting as built. A
link, which is also what the Saved list and a person's presets keep, leaves
out what the generator fits by itself and rounds the rest (linkSearch in
src/features/lab-link/lab-link.ts). Both run through the lab's parser and
its build on opening, so building what was built must change nothing: not
the body, not the holes, and nothing reported as adjusted.
"""

import importlib.util
import json
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from tools import custom_mounting, mirror  # noqa: E402

LABS = ("crimp", "jug", "foot", "pinch", "roundpinch", "pocket", "sloper", "crack")
# As DERIVED in lab-link.ts: the fitted value a link drops while its switch
# is on.
DERIVED = {
    "auto_spacing": "screw_spacing",
    "auto_seat": "seat_depth",
    "auto_screw_count": "screw_count",
}
# Settings whose hold used to come back different.
CHANGED = {
    # Grew 4 mm for two screws, and took a third once reopened at that
    # height (the nightly deep run of 27 December 2026).
    "pinch": [
        dict(
            width=46, depth=36, thumb_angle=40, finger_angle=-39, offset=14,
            swoop=0.0, edge_radius=19.5, top_rise=24.5, size=153, height=91,
            end_rounding=64, hourglass=29, taper=20, base_flare=7.5,
            character=0.5, seat_depth=3.5, shank_diameter=6.6,
            head_diameter=10.9, bolt_diameter=8.0, bolt_head_diameter=26.0,
            shape="flat", auto_seat=False, seed=421692,
        )
    ],
    # Grew past 50 mm across with one screw, and took a second on reopening.
    "foot": [
        dict(
            size=71, incut=9, edge_depth=6.5, lip_radius=20.0, width=23,
            body_height=140, end_rounding=42, taper=52, crown=58,
            character=0.75, shank_diameter=3.2, head_diameter=16.2,
            auto_screw_count=True, seed=674406,
        ),
        dict(
            size=57, incut=19, edge_depth=21.0, lip_radius=2.5, width=85,
            body_height=146, end_rounding=30, taper=19, crown=59,
            character=0.95, shank_diameter=6.1, head_diameter=19.1,
            auto_screw_count=True, seed=82089,
        ),
    ],
    # The fit takes the body past the slider, which used to clamp it on
    # reopening (RIL-197).
    "jug": [
        dict(
            size=79, grip_quality=165, edge_depth=17.5, arc_rise=3.0,
            lip_radius=4.0, width=239, body_height=281, body_rounding=5.5,
            end_rounding=25.0, bow=5.0, taper=-26, character=0.4, screw_count=3,
            screw_spacing=338, shank_diameter=8.0, head_diameter=17, end_wrap=93,
            screw_arc=16.5, auto_spacing=False, seed=657670,
        ),
        dict(
            size=58, juggier=29, grip_quality=147, edge_depth=137.5,
            arc_rise=24.5, lip_radius=6.5, width=160, body_height=267,
            body_rounding=2.5, end_rounding=15.5, bow=19.0, taper=-31,
            character=2.15, screw_count=2, screw_spacing=111,
            shank_diameter=5.7, head_diameter=14.4, bolt_diameter=13.2,
            bolt_head_diameter=29.0, end_wrap=73, screw_arc=1.0,
            bolt_mount=True, auto_spacing=False, seed=229255,
        ),
    ],
}


def api(name):
    spec = importlib.util.spec_from_file_location(
        f"reopening_api_{name}", ROOT / "api" / f"{name}.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Lab:
    def __init__(self, name):
        self.name, self.module = name, api(name)
        self.contract = getattr(self.module, "contract", self.module)
        self.defaults = mirror.schema(
            custom_mounting.schema(self.contract.schema())
        )["defaults"]

    def open(self, values):
        """The model a request builds, and the design its answer carries."""
        values, mirrored = mirror.split(self.defaults | values)
        values, holes = custom_mounting.split(values)
        p = self.contract.parse_parameters(values)
        model = self.module.cached_model(p, "preview", holes, mirrored)
        design = self.contract.design_document(model.parameters)
        answer = mirror.report(
            custom_mounting.report(model.preview() | dict(design=design), model, holes),
            mirrored,
        )
        return model, answer

    def file(self, answer):
        return json.loads(json.dumps(answer["design"]))["parameters"]

    def link(self, answer, asked):
        settings = self.file(answer)
        # The Jug Lab's slider keeps the body height it was set to, and the
        # link with it (followPreview in kinds.ts).
        if self.name == "jug":
            settings["body_height"] = asked.get(
                "body_height", self.defaults["body_height"]
            )
        dropped = {key for flag, key in DERIVED.items() if settings.get(flag) is True}
        return {
            key: round(value, 4) if isinstance(value, float) else value
            for key, value in settings.items()
            if key not in dropped
        }


class ReopeningTests(unittest.TestCase):
    def assert_same_hold(self, first, again):
        (a, before), (b, after) = first, again
        np.testing.assert_allclose(b.mesh.extents, a.mesh.extents, atol=0.002)
        self.assertEqual(b.mesh.vertices.shape, a.mesh.vertices.shape)
        for kind in ("screws", "bolts"):
            was, now = before.get(kind) or [], after.get(kind) or []
            self.assertEqual(len(now), len(was), kind)
            np.testing.assert_allclose(
                np.reshape(now, (-1, 2)), np.reshape(was, (-1, 2)), atol=0.002
            )
        self.assertAlmostEqual(
            b.parameters.seat_depth, a.parameters.seat_depth, delta=0.002
        )

    def check(self, lab, values):
        first = lab.open(values)
        reopened = lab.open(lab.file(first[1]))
        self.assert_same_hold(first, reopened)
        # A file holds the settings as built: there is nothing to adjust.
        self.assertEqual(reopened[1]["adjusted"], {})
        self.assert_same_hold(first, lab.open(lab.link(first[1], values)))
        # And once more: opening it may not walk away a step at a time.
        self.assert_same_hold(first, lab.open(lab.file(reopened[1])))

    def test_holds_that_used_to_change(self):
        for name, cases in CHANGED.items():
            lab = Lab(name)
            for values in cases:
                with self.subTest(lab=name, values=values):
                    self.check(lab, values)

    def test_every_lab_from_its_smallest_scale_to_its_largest(self):
        for name in LABS:
            lab = Lab(name)
            size = next(c for c in lab.contract.schema()["controls"] if c["key"] == "size")
            built = 0
            for scale in (size["min"], 87, size["max"]):
                # The usual screw, and a head wide enough that a small hold
                # has to grow for it.
                for head in ({}, dict(head_diameter=17)):
                    values = dict(size=scale, **head)
                    with self.subTest(lab=name, **values):
                        try:
                            self.check(lab, values)
                        except ValueError:
                            continue  # Refused, in words, on the way in.
                        built += 1
            self.assertGreaterEqual(built, 3, name)

    def test_every_lab_mirrored_and_with_holes_placed_by_hand(self):
        for name in LABS:
            lab = Lab(name)
            with self.subTest(lab=name):
                x, y = lab.open(dict(mirror=True))[1]["screws"][0]
                hole = custom_mounting.format_holes([(False, x, y, 6)])
                for values in (dict(mirror=True), dict(mirror=True, custom_holes=hole)):
                    first = lab.open(values)
                    saved = lab.file(first[1])
                    self.assertIs(saved["mirror"], True)
                    self.assertEqual(saved.get("custom_holes", ""), values.get("custom_holes", ""))
                    self.assert_same_hold(first, lab.open(saved))


if __name__ == "__main__":
    unittest.main()
