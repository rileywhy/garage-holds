import os
import random
import sys
import unittest
from unittest import mock
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from geometry import build
from parameters import CONTROLS, PRESETS, design_document, parse_parameters

from tools.hold_mounting import FOOT_SEAT_FLOOR, automatic_seat, lowest_seat, seat_floors

SHAPES = ("edge", "ball", "rock", "dish", "rectangle")
# Push CI runs a fixed sample of the saved-design sweep; the nightly deep run
# (.github/workflows/deep-tests.yml) sets HOLD_TESTS_DEEP=1 for more of it
# and HOLD_TESTS_SEED for fresh seeds, printed in its log.
DEEP = os.environ.get("HOLD_TESTS_DEEP") == "1"
SEED = int(os.environ.get("HOLD_TESTS_SEED", "0"))


def random_settings(rng):
    """One setting per control, on its step, anywhere in its range."""
    values = {}
    for control in CONTROLS:
        steps = int(round((control["max"] - control["min"]) / control["step"]))
        value = control["min"] + rng.randint(0, steps) * control["step"]
        values[control["key"]] = (
            int(value) if control["key"] == "screw_count" else round(value, 4)
        )
    values.update(
        shape=rng.choice(SHAPES),
        screws=rng.random() < 0.85,
        bolt_mount=rng.random() < 0.3,
        auto_seat=rng.random() < 0.6,
        auto_screw_count=rng.random() < 0.4,
        seed=rng.randint(0, 999999),
    )
    return values


class FootTests(unittest.TestCase):
    def test_presets_and_exports(self):
        for name, p in PRESETS.items():
            with self.subTest(name=name):
                a, b = build(p), build(p, "export")
                self.assertTrue(a.mesh.is_watertight and b.mesh.is_watertight)
                self.assertTrue(a.mesh.is_winding_consistent)
                self.assertEqual(len(a.holes), p.screw_count)
                self.assertEqual(a.holes, b.holes)
                self.assertGreater(a.mesh.volume, 0)
                self.assertAlmostEqual(a.mesh.bounds[0, 2], 0, places=5)
                c = build(parse_parameters(asdict(a.parameters)))
                np.testing.assert_allclose(a.mesh.extents, c.mesh.extents)

    def test_scale_without_hardware_is_direct(self):
        p = replace(PRESETS["Board edge"], screws=False)
        small, large = build(p), build(replace(p, size=200))
        np.testing.assert_allclose(
            large.mesh.extents, small.mesh.extents * 2, rtol=1e-5
        )
        self.assertAlmostEqual(large.mesh.volume / small.mesh.volume, 8, places=4)

    def test_small_single_screws(self):
        for p in PRESETS.values():
            m = build(replace(p, size=50, screw_count=1))
            self.assertEqual(len(m.holes), 1)
            self.assertEqual(m.holes[0].shank, p.shank_diameter)
            self.assertTrue(m.mesh.is_watertight)

    def test_centered_bolt(self):
        for p in PRESETS.values():
            m = build(replace(p, bolt_mount=True))
            self.assertEqual(len(m.holes), 2)
            self.assertEqual(m.holes[0].x, 0)
            self.assertTrue(m.mesh.is_watertight)

    def test_control_extremes(self):
        for angle in (-50, 60):
            for size in (50, 250):
                m = build(
                    replace(
                        PRESETS["Board edge"],
                        incut=angle,
                        size=size,
                        screw_count=1,
                        lip_radius=14,
                    )
                )
                self.assertTrue(m.mesh.is_watertight)

    def test_ball_auto_screws_scale_both_directions(self):
        p = PRESETS["Ball"]
        small = build(p)
        large = build(replace(small.parameters, size=150))
        back = build(replace(large.parameters, size=100))
        self.assertEqual([len(m.holes) for m in (small, large, back)], [1, 2, 1])
        self.assertEqual(
            len(build(replace(p, size=150, auto_screw_count=False)).holes), 1
        )

    def test_ball_is_spherical_and_rock_is_distinct(self):
        from geometry import body

        p = replace(PRESETS["Ball"], screws=False)
        solid, _, _ = body(p, "preview")
        verts = solid.to_mesh().vert_properties[:, :3]
        outer = verts[verts[:, 2] > 0.001]
        radii = np.linalg.norm(outer - [0, 0, p.edge_depth - p.width / 2], axis=1)
        np.testing.assert_allclose(radii, p.width / 2, rtol=1e-5)
        rock = build(replace(PRESETS["Rock tooth"], screws=False))
        self.assertGreater(rock.mesh.extents[2], p.edge_depth)
        self.assertGreater(abs(rock.mesh.bounds[0, 0] + rock.mesh.bounds[1, 0]), 0.1)

    def test_random_settings_export_closed_solids(self):
        # A seeded sweep across every control, all four shapes. The fitter may
        # say hardware does not fit, in words; anything else must export as
        # one closed body.
        rng = random.Random(2026)
        exported = 0
        for _ in range(20):
            p = parse_parameters(random_settings(rng))
            with self.subTest(values=asdict(p)):
                try:
                    model = build(p, "export")
                except ValueError as error:
                    self.assertIn("could not fit", str(error))
                    continue
                self.assertTrue(model.mesh.is_watertight)
                self.assertTrue(model.mesh.is_winding_consistent)
                self.assertGreater(model.mesh.volume, 0)
                exported += 1
        self.assertGreater(exported, 8)

    def test_growth_stays_within_the_sliders(self):
        # Three screws on a small dish: the hardware needs a bigger body.
        # The body used to grow past the width slider's maximum, so the
        # exported design was clamped on reopening and built a different
        # hold from the preview (RIL-78).
        limits = {control["key"]: control["max"] for control in CONTROLS}
        model = build(
            parse_parameters(
                dict(
                    shape="dish", size=50, width=110, edge_depth=6, screw_count=3,
                    auto_screw_count=False,
                )
            )
        )
        self.assertEqual(len(model.holes), 3)
        self.assertLessEqual(model.parameters.width, limits["width"])
        self.assertLessEqual(model.parameters.body_height, limits["body_height"])
        self.assertLessEqual(model.parameters.edge_depth, limits["edge_depth"])

    def test_designs_reopen_and_rebuild_the_same_hold(self):
        # The exported design carries the settings actually built, so
        # parsing it back and building again gives the same hold: links,
        # presets and settings files depend on it.
        rng = random.Random(78 + SEED)
        cases = [
            dict(
                shape="dish", size=50, width=110, edge_depth=6, screw_count=3,
                auto_screw_count=False,
            )
        ] + [random_settings(rng) for _ in range(120 if DEEP else 30)]
        rebuilt = 0
        for values in cases:
            p = parse_parameters(values)
            try:
                model = build(p)
            except ValueError:
                continue
            with self.subTest(values=values):
                again = build(parse_parameters(design_document(model.parameters)["parameters"]))
                self.assertEqual(again.parameters, model.parameters)
                self.assertEqual(again.holes, model.holes)
                self.assertEqual(again.mesh.vertices.shape, model.mesh.vertices.shape)
                self.assertTrue(np.allclose(again.mesh.vertices, model.mesh.vertices))
                self.assertEqual(again.adjusted, {})
                rebuilt += 1
        self.assertGreater(rebuilt, 15)

    def test_rectangle_is_a_rounded_block_with_a_flat_back(self):
        # The block keeps the asked-for footprint and depth, sits flat on
        # the wall, and takes the mounting like every other shape (RIL-85).
        rail = PRESETS["Flat rail"]
        for quality in ("preview", "export"):
            model = build(rail, quality)
            self.assertTrue(model.mesh.is_watertight)
            low, high = model.mesh.bounds
            self.assertAlmostEqual(low[2], 0, places=5)
            self.assertAlmostEqual(high[0] - low[0], rail.width, delta=0.2)
            self.assertAlmostEqual(high[1] - low[1], rail.body_height, delta=0.2)
            self.assertAlmostEqual(high[2], rail.edge_depth, delta=0.2)
            self.assertEqual(len(model.holes), 2)
        # The lip radius rounds the standing edges: no vertex sits in the
        # sharp corner of the footprint.
        vertices = np.asarray(build(rail).mesh.vertices)
        in_corner = (abs(vertices[:, 0]) > rail.width / 2 - 0.3) & (
            abs(vertices[:, 1]) > rail.body_height / 2 - 0.3
        )
        self.assertFalse(in_corner.any())
        big = build(replace(rail, size=200, lip_radius=14))
        self.assertAlmostEqual(big.mesh.bounds[1][0] - big.mesh.bounds[0][0], 140, delta=0.4)

    def test_presets_seat_their_screws_at_least_5_mm_off_the_wall(self):
        # A foothold's automatic seat aims for 40% of the edge depth and
        # comes down no lower than 5 mm, or than itself on a thinner edge,
        # before the body grows (RIL-136).
        for name, p in PRESETS.items():
            with self.subTest(name=name):
                model = build(p)
                built = model.parameters
                target = automatic_seat(built.edge_depth * built.size / 100)
                self.assertGreaterEqual(
                    min(h.seat for h in model.holes),
                    lowest_seat(target, FOOT_SEAT_FLOOR),
                )

    def test_a_hold_with_no_lower_seat_to_try_is_refused_after_one_pass(self):
        # A foothold already on the 5 mm minimum has nothing to gain from
        # starting again: the second pass used to rerun the whole growth
        # loop at the same floor before refusing.
        tried = self.refused_fits(PRESETS["Board edge"])
        self.assertEqual({floor for _, floor in tried}, {5.0})
        self.assertEqual(len(tried), len(set(tried)), "a body was tried twice")

    def test_a_shallow_hold_starts_again_on_a_lower_seat(self):
        # At half size the toe is too shallow for 5 mm and keeps its own
        # seat; once the body has grown as far as it will, it starts again
        # as designed with the seat allowed down to 3 mm.
        start = replace(PRESETS["Board edge"], size=50)
        tried = self.refused_fits(start)
        self.assertEqual(seat_floors(automatic_seat(18 * 0.5), floor=FOOT_SEAT_FLOOR), (3.5, 3.0))
        self.assertEqual(tried[0][1], 3.5)
        self.assertIn((start.edge_depth, 3.0), tried)
        self.assertGreaterEqual(min(floor for _, floor in tried), 3.0)

    def refused_fits(self, p):
        """Builds p with screws that never fit; the (edge depth, floor) of
        every fit tried before it is refused."""
        import geometry

        tried = []

        def no_room(q, solid, target, targets=None, *, floor):
            tried.append((q.edge_depth, floor))
            return []

        with mock.patch.object(geometry, "screw_layout", no_room):
            with self.assertRaisesRegex(ValueError, "largest size the sliders allow"):
                build(replace(p, bolt_mount=False))
        return tried

    def test_manual_seat_survives_turning_screws_off(self):
        # Dragging the seat slider sets auto_seat off; turning the mounting
        # holes off afterwards must still build a closed body.
        for p in PRESETS.values():
            for quality in ("preview", "export"):
                model = build(
                    replace(p, screws=False, auto_seat=False, seat_depth=9), quality
                )
                self.assertTrue(model.mesh.is_watertight)
                self.assertEqual(model.holes, [])

    def test_manual_seat_is_used_when_it_fits(self):
        model = build(replace(PRESETS["Board edge"], auto_seat=False, seat_depth=5))
        self.assertEqual(model.holes[0].seat, 5)
        self.assertEqual(model.parameters.seat_depth, 5)

    def test_horn_stands_off_the_wall_with_its_screws_on_the_pad(self):
        # The horn's knob stands its toe depth off the wall, and every screw
        # head sits on the pad, clear of the horn's shadow, so no recess
        # bores down through the horn, wherever the knob curls or leans.
        from geometry import horn_parts

        from tools.hold_mounting import _inside

        base = PRESETS["Horn"]
        for p in (base, replace(base, incut=-50), replace(base, character=1, seed=3)):
            with self.subTest(values=asdict(p)):
                model = build(p)
                b = model.parameters
                self.assertEqual(len(model.holes), b.screw_count)
                self.assertGreaterEqual(
                    model.mesh.extents[2], b.edge_depth * b.size / 100 - 0.5
                )
                _, horn, _ = horn_parts(b, "preview")
                shadow = horn.project().to_polygons()
                turn = np.linspace(0, 2 * np.pi, 24, endpoint=False)
                for hole in model.holes:
                    rim = np.column_stack(
                        (
                            hole.x + np.cos(turn) * hole.head / 2,
                            hole.y + np.sin(turn) * hole.head / 2,
                        )
                    )
                    self.assertFalse(_inside(rim, shadow).any())

    def test_validation(self):
        for values in (
            {"size": float("nan")},
            {"screws": 1},
            {"screw_count": 1.5},
            {"unknown": 0},
        ):
            with self.assertRaises(ValueError):
                parse_parameters(values)


if __name__ == "__main__":
    unittest.main()
