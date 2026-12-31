"""Regression checks for Jug Lab's shared crimp geometry."""

import io
import os
import random
import sys
import unittest
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.hold_mounting import MIN_SEAT, _inside, screw_room

from crimp_engine import geometry as crimp
from geometry import build, engine_parameters
from parameters import CONTROLS, PRESETS, START, Parameters, design_document, parse_parameters

# The jug-shaped presets; the Handlebar has its own tests (test_handlebar.py).
JUGS = {name: p for name, p in PRESETS.items() if p.shape == "jug"}

# Push CI samples each sweep with fixed seeds. The nightly deep run
# (.github/workflows/deep-tests.yml) sets HOLD_TESTS_DEEP=1 for the full
# counts and HOLD_TESTS_SEED for fresh seeds, printed in its log. Many
# random settings are refused, so a sweep only asserts more than a quarter
# build: about half do, and a tighter floor fails on unlucky fresh seeds.
DEEP = os.environ.get("HOLD_TESTS_DEEP") == "1"
SEED = int(os.environ.get("HOLD_TESTS_SEED", "0"))

# Sampled settings whose export used to fail the closed-solid check even
# though the solid was fine: the finer export loft made a pair of sliver
# triangles that a vertex merge turned into pinholes. One has screws, one
# does not, so the screw bore was never the cause.
PINHOLE_JUGS = [
    dict(
        width=61, edge_depth=84.5, incut=58.4444, lip_radius=4.5, body_height=175,
        body_rounding=7.5, end_rounding=30.0, bow=-3.5, taper=-57, character=0.6,
        seed=636817, screws=True, bolt_mount=False, bolt_diameter=8.4,
        bolt_head_diameter=28.5, screw_count=2, auto_spacing=True, screw_spacing=231,
        shank_diameter=2.6, head_diameter=5.5, auto_seat=True, seat_depth=121.0,
        end_wrap=12, arc_rise=2.5, size=120, grip_quality=145, screw_arc=4.5,
    ),
    dict(
        width=68, edge_depth=46.0, incut=56.8444, lip_radius=9.5, body_height=190,
        body_rounding=7.5, end_rounding=33.5, bow=-52.0, taper=13, character=3,
        seed=2340, screws=False, bolt_mount=False, bolt_diameter=8.2,
        bolt_head_diameter=30, screw_count=6, auto_spacing=True, screw_spacing=345,
        shank_diameter=9.4, head_diameter=24.5, auto_seat=True, seat_depth=80.0,
        end_wrap=145, arc_rise=22.0, size=86, grip_quality=109, screw_arc=11.0,
    ),
    # Undrilled, where the wrapped centre ring touches the trim plane
    # (nightly seed 42387351262).
    dict(
        width=61, edge_depth=67.0, lip_radius=8.0, body_height=124,
        body_rounding=30.0, end_rounding=51.5, bow=-23.5, taper=-10, character=2.9,
        seed=277870, screws=False, bolt_mount=False, bolt_diameter=13.8,
        bolt_head_diameter=23.5, screw_count=6, auto_spacing=True, screw_spacing=258,
        shank_diameter=6.2, head_diameter=8.7, auto_seat=False, seat_depth=2.0,
        end_wrap=8, arc_rise=10.5, size=131, grip_quality=56, screw_arc=4.5,
    ),
]

# Shallow jugs with a wide screw head (RIL-196, nightly seeds 45880067136
# and 46527415652). The head recess tops out below the 8 mm seat floor
# (6.8 and 6.0 mm), so that floor has no seat to try; with a manual span
# the fit then indexed the empty seat list and the build died with an
# IndexError, in preview and export alike. Each is listed with the seat
# and the span it is fitted to.
SHALLOW_WIDE_HEAD_JUGS = [
    (
        dict(
            size=81, grip_quality=50, edge_depth=21.5, arc_rise=2.5, lip_radius=8.5,
            width=353, body_height=249, body_rounding=19.0, end_rounding=51.0,
            bow=-30.5, taper=-50, character=1.4, screw_count=2, screw_spacing=319,
            shank_diameter=3.3, head_diameter=18.5, seat_depth=21.0,
            bolt_diameter=13.7, bolt_head_diameter=20.0, end_wrap=172, bar_span=145,
            bar_clearance=53.5, bar_thickness=33.0, screw_arc=15.5, screws=True,
            bolt_mount=False, auto_spacing=False, auto_seat=True, seed=346665,
        ),
        5.286,
        31.0,
    ),
    (
        dict(
            size=79, grip_quality=165, edge_depth=17.5, arc_rise=3.0, lip_radius=4.0,
            width=239, body_height=281, body_rounding=5.5, end_rounding=25.0,
            bow=5.0, taper=-26, character=0.4, screw_count=3, screw_spacing=338,
            shank_diameter=8.0, head_diameter=15.9, seat_depth=96.0,
            bolt_diameter=10.6, bolt_head_diameter=26.0, end_wrap=93, bar_span=132,
            bar_clearance=56.0, bar_thickness=36.0, screw_arc=16.5, screws=True,
            bolt_mount=False, auto_spacing=False, auto_seat=True, seed=657670,
        ),
        5.031,
        61.0,
    ),
]


def random_settings(rng, controls):
    """One setting per control, on its step, anywhere in its range."""
    values = {}
    for control in controls:
        steps = int(round((control["max"] - control["min"]) / control["step"]))
        value = control["min"] + rng.randint(0, steps) * control["step"]
        values[control["key"]] = int(value) if control["key"] == "screw_count" else round(value, 4)
    values.update(
        screws=rng.random() < 0.85,
        bolt_mount=rng.random() < 0.3,
        auto_spacing=rng.random() < 0.6,
        auto_seat=rng.random() < 0.6,
        seed=rng.randint(0, 999999),
    )
    return values


class GeometryTests(unittest.TestCase):
    def test_default_controls_are_centered_and_maximum_jug_fits(self):
        from parameters import CONTROLS

        controls = {c["key"]: c for c in CONTROLS}
        c = controls["grip_quality"]
        self.assertEqual(Parameters().grip_quality, (c["min"] + c["max"]) / 2)
        model = build(
            Parameters(size=140, edge_depth=100, grip_quality=180, bolt_mount=True)
        )
        self.assertTrue(model.mesh.is_watertight)
        self.assertEqual(model.bolts[0][0], 0)
        np.testing.assert_allclose(
            build(model.parameters).mesh.vertices, model.mesh.vertices
        )

    def test_random_settings_export_closed_solids(self):
        # A seeded sweep across the control ranges, plus the settings that
        # used to be refused at export. The mounting solver may say
        # there is no room, in words; anything else must export closed.
        rng = random.Random(2026 + SEED)
        count = 40 if DEEP else 3
        exported = 0
        for _ in range(count):
            values = random_settings(rng, CONTROLS)
            try:
                p = parse_parameters(values)
            except ValueError:
                continue
            with self.subTest(values=values):
                try:
                    model = build(p, "export")
                except ValueError as error:
                    self.assertNotIn("closed-solid", str(error))
                    continue
                self.assertTrue(model.mesh.is_watertight)
                self.assertTrue(model.mesh.is_winding_consistent)
                self.assertGreater(model.mesh.volume, 0)
                exported += 1
        self.assertGreater(exported, count // 4)
        for values in PINHOLE_JUGS:
            with self.subTest(values=values):
                model = build(Parameters(**values), "export")
                self.assertTrue(model.mesh.is_watertight)
                self.assertGreater(model.mesh.volume, 0)

    def test_designs_reopen_and_rebuild_the_same_hold(self):
        # The exported design carries the settings actually built, so
        # parsing it back and building again gives the same hold: settings
        # files depend on it, at any size and with any hardware.
        rng = random.Random(78 + SEED)
        rebuilt = 0
        for _ in range(40 if DEEP else 3):
            values = random_settings(rng, CONTROLS)
            with self.subTest(values=values):
                try:
                    model = build(parse_parameters(values))
                except ValueError:
                    continue
                again = build(
                    parse_parameters(design_document(model.parameters)["parameters"])
                )
                self.assertEqual(again.adjusted, {})
                self.assertEqual(len(again.screws), len(model.screws))
                np.testing.assert_allclose(
                    np.reshape(again.screws + again.bolts, (-1, 2)),
                    np.reshape(model.screws + model.bolts, (-1, 2)),
                    atol=1e-6,
                )
                self.assertAlmostEqual(
                    again.parameters.seat_depth, model.parameters.seat_depth
                )
                np.testing.assert_allclose(
                    again.mesh.extents, model.mesh.extents, atol=1e-6
                )
                rebuilt += 1
        self.assertGreater(rebuilt, 0)

    def test_shallow_jugs_with_wide_heads_fit_on_the_lower_seat_floor(self):
        for values, seat, span in SHALLOW_WIDE_HEAD_JUGS:
            for quality in ("preview", "export"):
                with self.subTest(seed=values["seed"], quality=quality):
                    model = build(parse_parameters(values), quality)
                    self.assertTrue(model.mesh.is_watertight)
                    self.assertTrue(model.mesh.is_winding_consistent)
                    self.assertGreater(model.mesh.volume, 0)
                    self.assertEqual(len(model.screws), values["screw_count"])
                    # Below the first floor, never below the least seat.
                    self.assertGreaterEqual(model.parameters.seat_depth, seat - 0.01)
                    self.assertLess(model.parameters.seat_depth, 8)
                    self.assertGreaterEqual(model.parameters.seat_depth, MIN_SEAT)
                    # The span it closed up to when the row kept 5 mm
                    # around its heads, or wider now that it keeps 2.
                    self.assertGreaterEqual(model.adjusted["screw_spacing"], span)
                    # The saved design reopens as the same hold.
                    again = build(
                        parse_parameters(design_document(model.parameters)["parameters"]),
                        quality,
                    )
                    self.assertEqual(again.adjusted, {})
                    self.assertEqual(again.screws, model.screws)
                    np.testing.assert_allclose(again.mesh.vertices, model.mesh.vertices)
        # An automatic span takes the same road and builds the same row.
        values, seat, span = SHALLOW_WIDE_HEAD_JUGS[1]
        model = build(parse_parameters(values | dict(auto_spacing=True)))
        self.assertTrue(model.mesh.is_watertight)
        self.assertGreaterEqual(model.parameters.seat_depth, seat - 0.01)
        self.assertLess(model.parameters.seat_depth, 8)
        # A head too wide to leave even the least seat is refused in words,
        # whichever way the span is chosen.
        for auto_spacing in (False, True):
            with self.subTest(auto_spacing=auto_spacing):
                with self.assertRaisesRegex(ValueError, "screw recess does not fit"):
                    build(
                        parse_parameters(
                            values
                            | dict(
                                head_diameter=20,
                                screw_count=2,
                                auto_spacing=auto_spacing,
                            )
                        )
                    )

    def test_manual_seat_survives_turning_screws_off(self):
        # Dragging the seat slider sets auto_seat off; turning the mounting
        # holes off afterwards must still build a closed body.
        for quality in ("preview", "export"):
            model = build(
                Parameters(screws=False, auto_seat=False, seat_depth=12), quality
            )
            self.assertTrue(model.mesh.is_watertight)
            self.assertEqual(model.screws, [])

    def test_calibrated_controls_change_the_intended_geometry(self):
        p = Parameters()
        small, large = build(replace(p, size=80)), build(replace(p, size=125))
        self.assertGreater(large.mesh.extents[0], small.mesh.extents[0] * 1.3)
        self.assertGreater(large.mesh.volume, small.mesh.volume)
        self.assertEqual(
            engine_parameters(replace(p, size=125)).shank_diameter, p.shank_diameter
        )
        self.assertGreater(
            engine_parameters(parse_parameters({"grip_quality": 80})).incut,
            engine_parameters(parse_parameters({"grip_quality": 20})).incut,
        )
        near, far = build(replace(p, arc_rise=0)), build(replace(p, arc_rise=15))
        self.assertGreater(far.mesh.extents[2], near.mesh.extents[2] + 10)
        short, long = build(replace(p, edge_depth=30)), build(replace(p, edge_depth=55))
        self.assertGreater(long.mesh.extents[2], short.mesh.extents[2] + 5)
        for model in (small, large, near, far, short, long):
            self.assertTrue(model.mesh.is_watertight)
            again = build(model.parameters)
            np.testing.assert_allclose(model.mesh.vertices, again.mesh.vertices)

    def test_one_handed_mounting_is_spread_and_staggered(self):
        for name in ("Board jug", "Deep jug"):
            p = PRESETS[name]
            model = build(p)
            left, *inner, right = model.screws
            self.assertEqual(len(inner), 2)
            self.assertGreaterEqual(right[0] - left[0], p.width * 0.32)
            for middle in inner:
                self.assertLess(middle[1], min(left[1], right[1]) - 5)

    def test_mounting_clearance_from_body_edges(self):
        def boundary_distance(point, contours):
            distances = []
            for contour in contours:
                a = np.asarray(contour)
                edges = np.roll(a, -1, axis=0) - a
                t = np.clip(((point - a) * edges).sum(axis=1) / (edges * edges).sum(axis=1), 0, 1)
                distances.extend(np.linalg.norm(point - (a + t[:, None] * edges), axis=1))
            return min(distances)

        for preset in JUGS.values():
            for bolt in (False, True):
                for wrap in (0, preset.end_wrap):
                    with self.subTest(width=preset.width, bolt=bolt, wrap=wrap):
                        model = build(replace(preset, bolt_mount=bolt, end_wrap=wrap))
                        p = engine_parameters(model.parameters)
                        uncut = build(replace(model.parameters, screws=False))
                        solid = crimp._solid(uncut.mesh)
                        for centers, shank, head, is_bolt in (
                            (model.screws, p.shank_diameter, p.head_diameter, False),
                            (model.bolts, p.bolt_diameter, p.bolt_head_diameter, True),
                        ):
                            seat = model.parameters.seat_depth
                            cone = 0 if is_bolt else (head - shank) / 2
                            # A screw keeps 2 mm beside its shank and
                            # around its head; a bolt keeps 5 mm throughout.
                            shank_margin, head_margin = (
                                (5.0, 5.0) if is_bolt else crimp.JUG_LIFT_CLEARANCE
                            )
                            for z, diameter, margin in (
                                (0.5, shank, shank_margin),
                                (seat / 2, shank, shank_margin),
                                (seat + cone + 0.5, head, head_margin),
                            ):
                                contours = solid.slice(z).to_polygons()
                                for center in centers:
                                    self.assertTrue(
                                        _inside(np.asarray([center]), contours)[0]
                                    )
                                    self.assertGreaterEqual(
                                        boundary_distance(np.array(center), contours) - diameter / 2,
                                        margin - 0.1,
                                    )

    def test_deeper_mounting_arc_for_odd_and_even_hole_counts(self):
        for count in range(2, 7):
            with self.subTest(count=count):
                p = Parameters(screw_count=count, width=240, body_height=125, screw_arc=6)
                model, exported = build(p), build(p, "export")
                neutral = build(replace(model.parameters, auto_seat=False, screw_arc=0))
                self.assertEqual(model.screws, exported.screws)
                self.assertTrue(model.mesh.is_watertight)
                self.assertTrue(exported.mesh.is_watertight)
                a, b = np.array(neutral.screws), np.array(model.screws)
                np.testing.assert_allclose(a[:, 0], b[:, 0])
                np.testing.assert_allclose(a[[0, -1]], b[[0, -1]])
                np.testing.assert_allclose(b[:, 1], b[::-1, 1], atol=1e-7)
                if count > 2:
                    self.assertTrue((b[1:-1, 1] < a[1:-1, 1]).all())
                    self.assertTrue((a[:, 1] - b[:, 1] <= 6.001).all())
                else:
                    np.testing.assert_allclose(a, b)

    def test_jug_uses_the_crimp_engine_exactly(self):
        for p in JUGS.values():
            jug, original = (
                build(p),
                crimp.build(
                    engine_parameters(p),
                    end_wrap=p.end_wrap / 100,
                    arc_rise=p.arc_rise * p.size / 100,
                    jug=True,
                    screw_arc=p.screw_arc,
                ),
            )
            np.testing.assert_array_equal(jug.mesh.vertices, original.mesh.vertices)
            np.testing.assert_array_equal(jug.mesh.faces, original.mesh.faces)

    def test_shoulders_sweep_to_wall(self):
        p = Parameters(screws=False)
        wrapped, straight = build(p), build(replace(p, end_wrap=0))
        # The centre grip stays identical; the whole section sweeps into
        # the board, producing broad flat mounting faces at both ends.
        np.testing.assert_allclose(wrapped.profile, straight.profile)
        back = wrapped.mesh.vertices[np.isclose(wrapped.mesh.vertices[:, 2], 0)]
        for sign in (-1, 1):
            end = back[sign * back[:, 0] > p.width * 0.25]
            self.assertGreater(np.ptp(end[:, 1]), 10)

    def test_arch_preserves_grip_section_before_wall_intersection(self):
        p = Parameters(screws=False, bow=0, end_wrap=100, arc_rise=0)
        straight, arch = build(replace(p, end_wrap=0)), build(p)
        source = straight.mesh.vertices
        # Interior rings retain every profile point above the wall after
        # translation. This catches squeezing or reshaping the contact lip.
        selected = source[
            (np.abs(source[:, 0]) > 20) & (np.abs(source[:, 0]) < 40)
        ].copy()
        selected[:, 2] -= (p.edge_depth + 6) * (selected[:, 0] / (p.width / 2)) ** 2
        selected = selected[selected[:, 2] > 1]
        self.assertGreater(len(selected), 20)
        for vertex in selected:
            self.assertLess(
                np.linalg.norm(arch.mesh.vertices - vertex, axis=1).min(), 1e-4
            )

    def test_presets_export_closed_solids_with_consistent_mounting(self):
        for name, p in JUGS.items():
            with self.subTest(preset=name):
                a, b = build(p), build(p, "export")
                self.assertTrue(a.mesh.is_watertight)
                self.assertTrue(b.mesh.is_watertight)
                self.assertTrue(b.mesh.is_winding_consistent)
                self.assertGreater(b.mesh.volume, 0)
                self.assertEqual(a.parameters, b.parameters)
                self.assertEqual(a.screws, b.screws)
                loaded = trimesh.load(
                    io.BytesIO(b.mesh.export(file_type="stl")), file_type="stl"
                )
                self.assertTrue(loaded.is_watertight)
                np.testing.assert_allclose(loaded.extents, b.mesh.extents, atol=1e-4)

    def test_the_lab_opens_on_a_jug_a_whole_hand_can_hook(self):
        # Across how much of its width a 16 mm finger, laid against the
        # wall, drops at least 15 mm behind the lip.
        def hooked(p):
            mesh = build(replace(p, screws=False)).mesh
            solid = crimp._solid(mesh).rotate((0, 90, 0))
            width = 0
            for x in np.arange(mesh.bounds[0, 0] + 1, mesh.bounds[1, 0], 3):
                a = np.vstack(solid.slice(-x).to_polygons())
                b = np.roll(a, -1, axis=0)
                rest = -np.inf
                for z in np.linspace(0.5, 16, 8):
                    over = (a[:, 0] - z) * (b[:, 0] - z) < 0
                    t = (z - a[over, 0]) / (b[over, 0] - a[over, 0])
                    ys = a[over, 1] + t * (b[over, 1] - a[over, 1])
                    rest = max(rest, ys.max(initial=-np.inf))
                width += 3 * (a[:, 1].max() - rest >= 15)
            return width

        opening = PRESETS[START]
        self.assertEqual(next(iter(PRESETS)), START)
        self.assertGreaterEqual(hooked(opening), 80)
        self.assertLess(hooked(Parameters()), 60)
        model = build(opening)
        self.assertEqual(model.adjusted, {})
        self.assertEqual(len(model.screws), 4)

    def test_every_preset_holds_its_top_screws_high(self):
        # Jugs were levered out of cheap plywood. The top pair sits well up
        # the hold, on 8 mm of plastic, whatever the Juggier slider adds.
        for name, preset in JUGS.items():
            for juggier in (0, 50, 100):
                with self.subTest(preset=name, juggier=juggier):
                    model = build(replace(preset, juggier=juggier))
                    self.assertEqual(model.adjusted, {})
                    low, high = model.mesh.bounds[:, 1]
                    for screw in (model.screws[0], model.screws[-1]):
                        self.assertGreater((screw[1] - low) / (high - low), 0.65)
                    self.assertGreaterEqual(model.parameters.seat_depth, 8)

    def test_the_screws_go_past_the_margins_the_body_is_sized_by(self):
        # The first jug's outer pair sat at y = -0.7, held down by 5 mm
        # around each head and a rule keeping it under the lip's rounding.
        model = build(Parameters())
        self.assertGreater(model.screws[0][1], 5)
        np.testing.assert_allclose(model.mesh.extents, [126.59, 75.07, 50.91], atol=0.01)

    def test_juggier_deepens_every_jug_and_resets_to_the_same_one(self):
        for name, preset in JUGS.items():
            with self.subTest(preset=name):
                plain, deep = build(preset), build(replace(preset, juggier=100))
                for a, b in zip(plain.mesh.extents[1:], deep.mesh.extents[1:]):
                    self.assertGreater(b, a + 15)
                # The person's own settings are not rewritten by it.
                self.assertEqual(deep.parameters.edge_depth, preset.edge_depth)
                again = build(deep.parameters)
                np.testing.assert_allclose(again.mesh.vertices, deep.mesh.vertices)
        # A body that has to grow reopens as the same hold too.
        grown = build(Parameters(edge_depth=100, juggier=60, size=90))
        self.assertIn("body_height", grown.adjusted)
        again = build(grown.parameters)
        self.assertEqual(again.adjusted, {})
        np.testing.assert_allclose(again.mesh.extents, grown.mesh.extents)

    def test_saved_jugs_are_measured_against_unchanged_defaults(self):
        # Links and saved presets store only what differs from these, so a
        # new value here reshapes every jug that never touched that slider.
        # Change the START preset instead.
        frozen = dict(
            width=158, edge_depth=57.5, incut=56, lip_radius=10.5, body_height=125,
            body_rounding=25, end_rounding=19, bow=10.5, taper=0, character=0,
            end_wrap=115, arc_rise=5, size=100, grip_quality=90, juggier=0, screw_arc=0,
            screw_count=4, shape="jug", bar_span=100, bar_clearance=45,
            bar_thickness=32,
        )
        self.assertLessEqual(frozen.items(), asdict(Parameters()).items())

    def test_default_is_deep_incut_rounded_and_low_projection(self):
        model = build(Parameters())
        self.assertLessEqual(model.mesh.extents[2], 66.01)
        self.assertEqual(model.parameters.edge_depth, 57.5)
        self.assertEqual(Parameters().body_height, 125)
        self.assertGreaterEqual(model.parameters.body_height, 100)
        self.assertLessEqual(model.parameters.body_height, 130)
        self.assertEqual(model.parameters.grip_quality, 90)
        self.assertEqual(model.parameters.incut, 56)
        self.assertGreaterEqual(model._model.lip_radius, 7)
        self.assertEqual(len(model.screws), 4)
        self.assertAlmostEqual(model.mesh.bounds[0, 2], 0)

    def test_deep_jug_is_deeper_than_the_board_jug(self):
        def grip(name):
            # Measured on the built centre section: the lip rounding and arc
            # rise both change what the reach and bite settings promise.
            model = build(PRESETS[name])
            y, z = model.profile.T
            top = int(np.argmax(y))
            wall = top + int(np.argmax(z[top:] < 1e-6))
            return y[top] - y[wall], model.mesh.extents[2], model.adjusted

        board, deep = grip("Board jug"), grip("Deep jug")
        # The trough behind the lip and the projection.
        self.assertGreater(deep[0], 1.35 * board[0])
        self.assertGreater(deep[1], board[1] + 15)
        self.assertEqual(deep[2], {})

    def test_two_handed_jug_is_much_wider_and_fits_a_bed(self):
        widths = {name: build(p).mesh.extents[0] for name, p in JUGS.items()}
        for name in ("Board jug", "Deep jug"):
            self.assertGreater(widths["Two-handed jug"], 1.6 * widths[name])
        self.assertLessEqual(widths["Two-handed jug"], 256 * 0.95)
        model = build(PRESETS["Two-handed jug"])
        self.assertEqual(len(model.screws), 6)
        xs = sorted(x for x, _ in model.screws)
        # The row reaches toward both ends, and the end holes sit above
        # the four between them, near the hold's top corners.
        self.assertGreater(xs[-1] - xs[0], widths["Two-handed jug"] * 0.78)
        ys = [y for _, y in sorted(model.screws)]
        self.assertGreater(min(ys[0], ys[-1]), max(ys[1:-1]) + 8)

    def test_body_height_changes_geometry_and_manual_span_is_exact(self):
        low = build(Parameters(body_height=130))
        high = build(Parameters(body_height=150))
        self.assertEqual(low.parameters.body_height, 130)
        self.assertEqual(high.parameters.body_height, 150)
        self.assertGreater(high.mesh.extents[1], low.mesh.extents[1] + 10)
        for span in (40, 60, 80):
            p = Parameters(auto_spacing=False, screw_spacing=span)
            preview, exported = build(p), build(p, "export")
            self.assertAlmostEqual(preview.screws[-1][0] - preview.screws[0][0], span)
            self.assertEqual(preview.screws, exported.screws)
            self.assertFalse(preview.parameters.auto_spacing)

    def test_automatic_span_is_at_least_the_span_for_its_hole_count(self):
        # Each count has its own share of the mounting width, growing with
        # the count; the row is then spread as far past it as still fits.
        for width in (158, 240):
            for count in range(2, 7):
                model = build(Parameters(width=width, screw_count=count))
                self.assertEqual(len(model.screws), count)
                span = model.screws[-1][0] - model.screws[0][0]
                share = 0.60 + 0.02 * (count - 2)
                self.assertGreaterEqual(span, model.mesh.extents[0] * share - 0.01)
                self.assertLessEqual(span, model.mesh.extents[0])

    def test_a_small_jug_closes_its_row_to_keep_plastic_under_the_heads(self):
        # At 75% the Deep jug's ends are too thin for a screw. Four screws
        # were refused there, and three sat on 1.5 mm of plastic; the row
        # now closes up toward the middle, where the body is thick, and the
        # hold stays the size it was asked to be.
        small = replace(PRESETS["Deep jug"], size=75)
        full = build(PRESETS["Deep jug"])
        model, exported = build(small), build(small, "export")
        self.assertEqual(len(model.screws), 4)
        self.assertEqual(model.screws, exported.screws)
        self.assertTrue(exported.mesh.is_watertight)
        self.assertGreaterEqual(model.parameters.seat_depth, MIN_SEAT)

        def share(m):
            return (m.screws[-1][0] - m.screws[0][0]) / m.mesh.extents[0]

        self.assertLess(share(model), share(full) - 0.05)
        self.assertLess(model.mesh.extents[1], full.mesh.extents[1])
        # A seat set by hand drills the same holes at its own depth.
        manual = build(replace(small, auto_seat=False, seat_depth=6))
        self.assertEqual(manual.screws, model.screws)
        np.testing.assert_allclose(manual.mesh.bounds, model.mesh.bounds)
        # A jug that already fits keeps its full row and its height.
        self.assertEqual(full.adjusted, {})

    def test_no_preset_at_any_size_leaves_a_thin_seat(self):
        for name, preset in JUGS.items():
            for size in (75, 85, 100, 140):
                with self.subTest(name=name, size=size):
                    model = build(replace(preset, size=size))
                    self.assertGreaterEqual(model.parameters.seat_depth, MIN_SEAT)

    def test_every_screw_sits_as_high_as_it_fits(self):
        # A jug is levered off the wall about its bottom edge, and on weak
        # plywood screws low on the hold were pulled out. Each hole sits at
        # the top of the back face it can come out through: a millimetre
        # higher and it would no longer have its clearance.
        for name, preset in JUGS.items():
            with self.subTest(preset=name):
                model = build(preset)
                # The same body without its holes, and where a hole centre
                # may sit in it at the seat the model used.
                blank = build(replace(preset, screws=False))
                np.testing.assert_allclose(blank.mesh.extents, model.mesh.extents, atol=1e-6)
                engine = replace(
                    engine_parameters(parse_parameters(asdict(preset))),
                    body_height=model._model.parameters.body_height,
                )
                room = screw_room(
                    engine,
                    crimp._solid(blank.mesh),
                    float(model.parameters.seat_depth),
                    edge_clearance=crimp.JUG_LIFT_CLEARANCE,
                    shallow_row=True,
                )
                screws = np.array(model.screws)
                self.assertTrue(_inside(screws, room).all())
                self.assertFalse(_inside(screws + [0, 1.0], room).any())

    def test_inner_screws_lean_toward_the_ends(self):
        # The back face reaches higher toward a jug's ends, so the inner
        # pair of four sits 65% of the way out instead of a third.
        left, inner, _, right = build(Parameters()).screws
        self.assertAlmostEqual(inner[0] / left[0], crimp.JUG_LIFT_SPREAD, places=2)
        # The Board jug's inner pair used to sit at y = -32; it is now well
        # above that, and the outer pair higher still.
        self.assertGreater(inner[1], -25)
        self.assertGreater(left[1], inner[1] + 8)
        # A row whose recesses would crowd each other stays evenly spaced.
        crowded = np.array(build(Parameters(screw_count=6)).screws)[:, 0]
        np.testing.assert_allclose(np.diff(crowded), np.diff(crowded)[0], atol=1e-6)

    def test_manual_span_limit_is_the_largest_slider_value_that_fits(self):
        oversized = build(Parameters(auto_spacing=False, screw_spacing=360))
        self.assertEqual(
            oversized.preview()["control_ranges"]["screw_spacing"]["min"],
            (oversized.parameters.screw_count - 1)
            * (oversized.parameters.head_diameter + 1.5),
        )
        limit = oversized.preview()["control_limits"]["screw_spacing"]
        self.assertEqual(oversized.parameters.screw_spacing, limit)
        self.assertEqual(oversized.screws[-1][0] - oversized.screws[0][0], limit)
        self.assertEqual(
            build(Parameters(auto_spacing=False, screw_spacing=limit)).screws,
            oversized.screws,
        )

    def test_screw_arc_control_and_saved_settings(self):
        self.assertEqual(parse_parameters({}).screw_arc, 0)
        self.assertEqual(parse_parameters({"screw_arc": 30}).screw_arc, 20)
        for invalid in (True, "6", float("nan")):
            with self.assertRaises(ValueError):
                parse_parameters({"screw_arc": invalid})
        flat = build(Parameters(body_height=150, screw_arc=0))
        curved = build(Parameters(body_height=150, screw_arc=12))
        self.assertLess(curved.screws[1][1], flat.screws[1][1] - 5)
        self.assertEqual(curved.screws[0], flat.screws[0])
        self.assertEqual(curved.screws[-1], flat.screws[-1])
        saved = parse_parameters(design_document(curved.parameters)["parameters"])
        self.assertEqual(saved.screw_arc, curved.parameters.screw_arc)
        self.assertGreater(saved.screw_arc, 5)
        self.assertLessEqual(saved.screw_arc, 12)
        self.assertEqual(build(saved, "export").screws, curved.screws)

    def test_arc_limit_prevents_silent_slider_plateau(self):
        model = build(Parameters(screw_count=5, screw_arc=20))
        limit = model.preview()["screw_arc_limit"]
        self.assertEqual(model.parameters.screw_arc, limit)
        self.assertGreater(limit, 0)
        self.assertLess(limit, 20)
        flat = build(Parameters(screw_count=5, screw_arc=0))
        self.assertLess(model.screws[2][1], flat.screws[2][1])

    def test_seat_only_changes_recess_depth(self):
        for bolt in (False, True):
            models = [build(Parameters(body_height=150, bolt_mount=bolt, auto_seat=False, seat_depth=seat)) for seat in (6, 10)]
            np.testing.assert_allclose(models[0].mesh.bounds, models[1].mesh.bounds)
            np.testing.assert_allclose(models[0].profile, models[1].profile)
            self.assertEqual(models[0].parameters.body_height, models[1].parameters.body_height)
            self.assertEqual([m.parameters.seat_depth for m in models], [6, 10])
            self.assertEqual(models[0].screws, models[1].screws)
            self.assertEqual(models[0].bolts, models[1].bolts)
        high = build(Parameters(auto_seat=False, seat_depth=60))
        self.assertEqual(high.parameters.seat_depth, high.preview()["seat_depth_limit"])
        self.assertEqual(high.screws, build(Parameters()).screws)
        self.assertTrue(high.mesh.is_watertight)

    def test_seat_above_profile_removes_the_recess(self):
        shallow = build(Parameters(auto_seat=False, seat_depth=6))
        above = build(Parameters(auto_seat=False, seat_depth=60))
        beyond = build(Parameters(auto_seat=False, seat_depth=140))
        np.testing.assert_allclose(shallow.mesh.bounds, above.mesh.bounds)
        self.assertEqual(above.screws, shallow.screws)
        self.assertEqual(above.parameters.seat_depth, above.preview()["seat_depth_limit"])
        np.testing.assert_allclose(above.mesh.vertices, beyond.mesh.vertices)
        np.testing.assert_array_equal(above.mesh.faces, beyond.mesh.faces)
        self.assertGreater(above.mesh.volume, shallow.mesh.volume)

    def test_automatic_span_uses_finished_width(self):
        for preset in JUGS.values():
            model = build(preset)
            self.assertGreaterEqual(model.parameters.screw_spacing / model.mesh.extents[0], 0.59)

    def test_saved_parameters_reproduce_adjusted_mesh(self):
        model = build(Parameters(body_height=20, lip_radius=20))
        again = build(parse_parameters(design_document(model.parameters)["parameters"]))
        np.testing.assert_array_equal(model.mesh.vertices, again.mesh.vertices)
        self.assertEqual(design_document(model.parameters)["version"], 2)

    def test_screw_counts_and_seed(self):
        for count in range(2, 7):
            model = build(Parameters(screw_count=count, width=240))
            self.assertEqual(len(model.screws), count)
            self.assertTrue(model.mesh.is_watertight)
        a = build(Parameters(character=1.5, screws=False))
        b = build(Parameters(character=1.5, screws=False, seed=22))
        self.assertGreater(np.max(np.abs(a.profile - b.profile)), 0.1)

    def test_old_scoop_settings_are_rejected(self):
        with self.assertRaises(ValueError):
            parse_parameters({"well_depth": 45})


if __name__ == "__main__":
    unittest.main()
