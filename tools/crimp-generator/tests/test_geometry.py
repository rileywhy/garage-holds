import io
import math
import os
import random
import sys
import unittest
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.hold_mounting import MIN_SEAT, SHALLOW_MIN_SEAT, _inside, screw_room

from geometry import (
    _solid,
    build,
    cross_section,
    estimate_material,
)

# Push CI samples each sweep with fixed seeds. The nightly deep run
# (.github/workflows/deep-tests.yml) sets HOLD_TESTS_DEEP=1 for the full
# counts and HOLD_TESTS_SEED for fresh seeds, printed in its log. Many
# random settings are refused, so a sweep only asserts more than a quarter
# build: about half do, and a tighter floor fails on unlucky fresh seeds.
DEEP = os.environ.get("HOLD_TESTS_DEEP") == "1"
SEED = int(os.environ.get("HOLD_TESTS_SEED", "0"))
from parameters import (
    CONTROLS,
    PRESETS,
    Parameters,
    design_document,
    parse_parameters,
    seat_height,
)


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
    def test_scale_changes_the_body_before_the_hardware_is_fitted(self):
        legacy = parse_parameters({"screws": False})
        original = build(legacy)
        self.assertEqual(legacy.size, 100)
        for size in (75, 125, 140):
            with self.subTest(size=size):
                plain = build(replace(legacy, size=size))
                np.testing.assert_allclose(plain.mesh.extents, original.mesh.extents * size / 100)
                requested = replace(legacy, screws=True, size=size, shank_diameter=6, head_diameter=12)
                preview = build(requested)
                stored = parse_parameters(design_document(preview.parameters)["parameters"])
                reopened = build(stored)
                exported = build(stored, "export")
                self.assertEqual((stored.size, stored.width), (size, legacy.width))
                self.assertEqual((stored.shank_diameter, stored.head_diameter), (6, 12))
                self.assertEqual(reopened.screws, preview.screws)
                self.assertEqual(exported.screws, preview.screws)
                np.testing.assert_allclose(reopened.mesh.vertices, preview.mesh.vertices)
                # The circle cut at the back face is the actual shank, in mm.
                for x, y in preview.screws:
                    back = preview.mesh.vertices[np.abs(preview.mesh.vertices[:, 2]) < 1e-6]
                    distances = np.linalg.norm(back[:, :2] - [x, y], axis=1)
                    self.assertAlmostEqual(float(distances.min()), 3, places=4)

    def test_scaled_fitted_bolt_uses_identical_coordinates_after_reopening(self):
        requested = Parameters(
            size=89, edge_depth=12, incut=38, lip_radius=5.75, width=171,
            body_height=22, body_rounding=17.5, end_rounding=17.5, bow=51.5,
            taper=-5, screw_count=4, shank_diameter=4.2, head_diameter=17.7,
            seat_depth=18, bolt_diameter=10.9, bolt_head_diameter=26,
            bolt_mount=True, auto_seat=False,
        )
        model = build(requested)
        self.assertAlmostEqual(model.parameters.body_height * 0.89, 58)
        reopened = build(parse_parameters(design_document(model.parameters)["parameters"]))
        self.assertEqual(reopened.bolts, model.bolts)
        self.assertEqual(reopened.screws, model.screws)

    def assert_solid(self, model):
        mesh = model.mesh
        self.assertTrue(mesh.is_watertight)
        self.assertTrue(mesh.is_winding_consistent)
        self.assertGreater(mesh.volume, 0)
        self.assertGreaterEqual(mesh.bounds[0, 2], -1e-6)
        self.assertEqual(len(_solid(mesh).decompose()), 1)

    def test_presets_and_stl_round_trip(self):
        for name, settings in PRESETS.items():
            with self.subTest(preset=name):
                preview = build(settings)
                exported = build(settings, "export")
                self.assert_solid(preview)
                self.assert_solid(exported)
                loaded = trimesh.load(
                    io.BytesIO(exported.mesh.export(file_type="stl")), file_type="stl"
                )
                self.assertTrue(loaded.is_watertight)
                np.testing.assert_allclose(
                    loaded.extents, exported.mesh.extents, atol=1e-4
                )
                self.assertAlmostEqual(
                    loaded.volume / exported.mesh.volume, 1, places=5
                )
                self.assertGreater(len(exported.mesh.faces), len(preview.mesh.faces))
                self.assertAlmostEqual(
                    preview.mesh.volume / exported.mesh.volume, 1, delta=0.01
                )

    def test_contact_angle_and_nominal_depth(self):
        for incut in (-60, 0, 60):
            with self.subTest(incut=incut):
                p = Parameters(incut=incut, lip_radius=2, body_height=150, screws=False)
                _, inner, outer, _ = cross_section(p)
                self.assertEqual(outer[1] - inner[1], p.edge_depth)
                slope = (outer[0] - inner[0]) / p.edge_depth
                self.assertAlmostEqual(math.degrees(math.atan(slope)), incut)
                self.assert_solid(build(p))

    def test_shape_extremes(self):
        cases = [
            Parameters(
                width=20,
                end_rounding=0.5,
                edge_depth=4,
                body_height=10,
                lip_radius=0,
                body_rounding=0,
                incut=0,
                screws=False,
            ),
            Parameters(
                width=300,
                end_rounding=60,
                edge_depth=60,
                body_height=150,
                lip_radius=20,
                body_rounding=30,
                incut=0,
                bow=60,
                character=3,
                taper=80,
                screws=False,
            ),
            Parameters(
                width=300,
                end_rounding=60,
                edge_depth=60,
                body_height=150,
                lip_radius=2,
                incut=60,
                bow=-60,
                character=3,
                taper=-80,
                screws=False,
            ),
            Parameters(width=50),
            Parameters(width=180, bow=15, taper=40, character=1),
            Parameters(edge_depth=8, lip_radius=1, body_height=30),
            Parameters(edge_depth=35, incut=35, body_height=85, screws=False),
            Parameters(incut=-25, bow=-15, end_rounding=22, screws=False),
            Parameters(
                edge_depth=8,
                lip_radius=1,
                character=1,
                taper=40,
                body_height=85,
                screws=False,
            ),
        ]
        for p in cases:
            with self.subTest(parameters=p):
                self.assert_solid(build(p))

    def test_rows_drop_to_fit_deep_edges_and_incuts(self):
        # The default row sits just below the body's midline...
        plain = build(Parameters())
        self.assertAlmostEqual(plain.screws[1][1], -Parameters().body_height * 0.02)
        # ...and a deep, steep edge that used to be refused now gets its row
        # lower down the body where the recesses fit, at the same span.
        steep = build(Parameters(edge_depth=35.5, incut=35, lip_radius=4.5))
        self.assert_solid(steep)
        self.assertEqual(len(steep.screws), 3)
        self.assertAlmostEqual(steep.screws[-1][0] - steep.screws[0][0], 60)
        self.assertLessEqual(steep.screws[1][1], plain.screws[1][1])
        # With the seat set low by hand the top of the body is thin there,
        # and the row has to come well down.
        low_seat = build(
            Parameters(
                edge_depth=35.5, incut=35, lip_radius=4.5, auto_seat=False, seat_depth=4
            )
        )
        self.assertLess(low_seat.screws[1][1], plain.screws[1][1] - 5)
        exported = build(Parameters(edge_depth=35.5, incut=35, lip_radius=4.5), "export")
        self.assertEqual(exported.screws, steep.screws)

    def test_seat_follows_the_depth_unless_set_by_hand(self):
        # 40% of the projection (edge depth + 6), at most 20 mm (RIL-136).
        self.assertEqual(seat_height(Parameters()), 11)
        self.assertEqual(seat_height(Parameters(edge_depth=10)), 6.5)
        self.assertEqual(seat_height(Parameters(edge_depth=60)), 20)
        self.assertEqual(seat_height(Parameters(auto_seat=False, seat_depth=4)), 4)
        self.assertEqual(build(Parameters()).seat_depth, 11)
        self.assertEqual(build(Parameters()).preview()["seat_depth"], 11)
        by_hand = build(Parameters(auto_seat=False, seat_depth=4))
        self.assertEqual(by_hand.seat_depth, 4)
        # A higher seat leaves more body under the head: the drilled solid
        # with the seat at 11 keeps more volume than with it at 4.
        self.assertGreater(build(Parameters()).mesh.volume, by_hand.mesh.volume)
        for name, preset in PRESETS.items():
            with self.subTest(preset=name):
                self.assert_solid(build(preset))
        # Where the recesses cannot fit that high, the automatic seat comes
        # down to the highest point they do, and says so.
        deep = Parameters(edge_depth=40, incut=40, lip_radius=20, body_height=70)
        lowered = build(deep)
        self.assert_solid(lowered)
        self.assertLess(lowered.seat_depth, seat_height(deep))
        self.assertGreaterEqual(lowered.seat_depth, 0.5)
        self.assertEqual(build(deep, "export").seat_depth, lowered.seat_depth)

    def test_body_grows_instead_of_failing(self):
        self.assertEqual(build(Parameters()).adjusted, {})
        # A deep, steep, rounded edge on the default body had no room for
        # the screws at any seat: the body grows until they fit.
        tall = build(Parameters(edge_depth=40, incut=40, lip_radius=20))
        self.assert_solid(tall)
        self.assertGreater(tall.adjusted["body_height"], 48)
        self.assertEqual(tall.parameters.body_height, tall.adjusted["body_height"])
        self.assertEqual(
            build(Parameters(edge_depth=40, incut=40, lip_radius=20), "export").adjusted,
            tall.adjusted,
        )
        # An incut that would fold the shelf below the body raises it first.
        folded = build(Parameters(edge_depth=30, incut=60, screws=False))
        self.assert_solid(folded)
        self.assertGreaterEqual(
            folded.parameters.body_height, 36 * math.tan(math.radians(60)) + 8
        )
        self.assertEqual(folded.preview()["adjusted"], folded.adjusted)

    def test_holes_always_come_out_through_the_back(self):
        # Steep incuts leave only a strip of flat back; the holes must still
        # reach it, so the body grows until the whole row goes through.
        for p in (
            Parameters(edge_depth=49, incut=60, lip_radius=19.5),
            Parameters(edge_depth=56.5, incut=50, lip_radius=9.25),
            Parameters(edge_depth=30, incut=55, screw_count=4),
        ):
            with self.subTest(parameters=p):
                model = build(p)
                self.assert_solid(model)
                built = model.parameters
                shelf_at_wall = built.body_height / 2 - (
                    built.edge_depth + 6
                ) * math.tan(math.radians(built.incut))
                for _, y in model.screws:
                    self.assertLess(y + p.shank_diameter / 2, shelf_at_wall)
                    self.assertGreater(y - p.shank_diameter / 2, -built.body_height / 2)
                # The back face is cut by every hole.
                back = _solid(model.mesh).slice(0.1).to_polygons()
                self.assertEqual(len(back), 1 + p.screw_count)
                # And the back is a face, not a sliver.
                self.assertGreaterEqual(shelf_at_wall + built.body_height / 2, 15)

    def test_holes_cross_the_back_and_remove_volume(self):
        drilled = build(Parameters())
        undrilled = build(Parameters(screws=False))
        self.assertLess(drilled.mesh.volume, undrilled.mesh.volume)
        self.assertEqual(len(_solid(drilled.mesh).slice(0.1).to_polygons()), 4)
        self.assertEqual(len(drilled.screws), 3)
        self.assertAlmostEqual(drilled.screws[-1][0] - drilled.screws[0][0], 60)

    def test_deep_rounded_incuts_have_no_corner_wings_above_the_shelf(self):
        cases = [
            Parameters(edge_depth=31, incut=40, lip_radius=7.25),
            Parameters(
                edge_depth=40,
                incut=40,
                lip_radius=20,
                body_height=70,
                end_rounding=20,
            ),
            Parameters(
                edge_depth=60,
                incut=40,
                lip_radius=15,
                body_height=100,
                end_rounding=25,
            ),
        ]
        for p in cases:
            slope = math.tan(math.radians(p.incut))
            for quality in ("preview", "export"):
                for screws in (False, True):
                    with self.subTest(parameters=p, quality=quality, screws=screws):
                        model = build(replace(p, screws=screws), quality)
                        self.assert_solid(model)
                        # The body may have grown to seat the screws.
                        built = model.parameters
                        shelf_at_wall = (
                            built.body_height / 2 - (built.edge_depth + 6) * slope
                        )
                        vertices = model.mesh.vertices
                        # The shelf plane bounds the entire hold. The old end
                        # tips rose above it, creating the pointed corner wings.
                        above_shelf = vertices[:, 1] - slope * vertices[:, 2]
                        self.assertLessEqual(above_shelf.max(), shelf_at_wall + 1e-5)
                        back = vertices[np.isclose(vertices[:, 2], 0)]
                        self.assertGreaterEqual(
                            back[:, 1].min(), -built.body_height / 2 - 1e-5
                        )
                        self.assertLessEqual(back[:, 1].max(), shelf_at_wall + 1e-5)
                        if screws:
                            self.assertEqual(len(model.screws), 3)
            preview, exported = build(p), build(p, "export")
            self.assertEqual(preview.screws, exported.screws)
            self.assertAlmostEqual(
                preview.mesh.volume / exported.mesh.volume, 1, delta=0.01
            )

    def test_automatic_spacing_does_not_shift_between_preview_and_export(self):
        p = Parameters(width=50, end_rounding=15, taper=25, edge_depth=13, lip_radius=2)
        # The old edge accepted this row only with the thinner screw margin.
        # It now gives up a screw instead.
        self.assertEqual(build(replace(p, edge_depth=12)).adjusted["screw_count"], 2)
        preview, exported = build(p), build(p, "export")
        self.assertEqual(preview.screws, exported.screws)
        self.assertLess(preview.screws[-1][0] - preview.screws[0][0], p.width * 0.6)
        self.assert_solid(exported)

    def test_random_settings_export_closed_solids(self):
        # A seeded sweep across the control ranges. The schema may reject a
        # setting and the mounting solver may find no room, both in words
        # for the person; anything else must export. The final closed-solid
        # check used to refuse 1-4% of valid shapes after a vertex merge
        # opened pinholes in them.
        rng = random.Random(2026 + SEED)
        count = 60 if DEEP else 3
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
                self.assert_solid(model)
                exported += 1
        self.assertGreater(exported, count // 4)

    def test_designs_reopen_and_rebuild_the_same_hold(self):
        # The exported design carries the settings actually built. Parsing
        # it back and building again must give the same mesh, screws and
        # seat: links, presets and settings files depend on it. A bolt
        # mount with a manual span used to write span 0, a manual span the
        # fit narrowed used to reopen at a different seat, and a manual
        # seat below the automatic one used to be refused (RIL-70).
        cases = [
            {"bolt_mount": True, "auto_spacing": False},
            {"bolt_mount": True, "auto_seat": False, "seat_depth": 30},
            {"width": 100, "screw_spacing": 85, "end_rounding": 20, "screw_count": 2, "auto_spacing": False},
            {"edge_depth": 7.5, "lip_radius": 14.75, "width": 78, "taper": -46, "auto_seat": False, "seat_depth": 2},
        ]
        rng = random.Random(70 + SEED)
        while len(cases) < (80 if DEEP else 7):
            cases.append(random_settings(rng, CONTROLS))
        rebuilt = 0
        for values in cases:
            try:
                p = parse_parameters(values)
                model = build(p)
            except ValueError:
                continue
            with self.subTest(values=values):
                design = design_document(model.parameters)["parameters"]
                again = build(parse_parameters(design))
                self.assertEqual(again.screws, model.screws)
                self.assertEqual(again.bolts, model.bolts)
                self.assertAlmostEqual(again.seat_depth, model.seat_depth)
                self.assertEqual(again.parameters, model.parameters)
                self.assertEqual(again.mesh.vertices.shape, model.mesh.vertices.shape)
                self.assertTrue(np.allclose(again.mesh.vertices, model.mesh.vertices))
                rebuilt += 1
        self.assertGreater(rebuilt, len(cases) // 4)

    def test_reopening_a_grown_crimp_keeps_its_shallow_seat_and_screw_row(self):
        # RIL-115: the first build grows to 32 mm with a 3 mm seat.
        # Reopening that body used to grow it again to 56 mm with a 5 mm seat.
        requested = Parameters(
            edge_depth=7, incut=-7, lip_radius=17.5, width=171, body_height=11,
            body_rounding=27.5, end_rounding=49, bow=17.5, taper=8,
            character=1.35, seed=7768, screw_count=6, shank_diameter=5.8,
            head_diameter=11,
        )
        preview = build(requested)
        self.assertGreater(preview.parameters.body_height, requested.body_height)
        self.assertLess(preview.seat_depth, MIN_SEAT)
        settings = parse_parameters(design_document(preview.parameters)["parameters"])
        reopened = build(settings)
        self.assertEqual(reopened.parameters, preview.parameters)
        self.assertEqual(reopened.screws, preview.screws)
        np.testing.assert_allclose(reopened.mesh.vertices, preview.mesh.vertices)
        exported = build(settings, "export")
        self.assertEqual(exported.parameters, preview.parameters)
        self.assertEqual(exported.screws, preview.screws)

    def test_bolt_mount_keeps_a_manual_span_and_reports_its_seat(self):
        model = build(Parameters(bolt_mount=True, auto_spacing=False, screw_spacing=60))
        self.assertEqual(model.parameters.screw_spacing, 60)
        self.assertIsNone(model.preview()["screw_spacing"])
        high = build(Parameters(bolt_mount=True, auto_seat=False, seat_depth=30))
        self.assertAlmostEqual(high.parameters.seat_depth, high.seat_depth)
        self.assertLess(high.seat_depth, 30)
        self.assertIn("seat_depth", high.adjusted)

    def test_a_narrowed_manual_span_is_reported_as_adjusted(self):
        model = build(
            Parameters(width=100, screw_spacing=85, end_rounding=20, screw_count=2, auto_spacing=False)
        )
        self.assertLess(model.parameters.screw_spacing, 85)
        self.assertEqual(model.adjusted, {"screw_spacing": model.parameters.screw_spacing})
        self.assertAlmostEqual(
            model.screws[-1][0] - model.screws[0][0], model.parameters.screw_spacing
        )

    def test_an_automatic_seat_never_leaves_a_thin_floor(self):
        # Printed holds had too little plastic under their screw heads. This
        # edge only takes its screws on a 3.5 mm seat: it used to be built
        # that way, and now keeps fewer screws on a proper seat, or all of
        # them on a seat set by hand.
        thin = dict(edge_depth=7.5, lip_radius=14.75, width=78, taper=-46)
        try:
            fewer = build(Parameters(**thin))
        except ValueError as error:
            self.assertIn("does not fit", str(error))
        else:
            self.assertEqual(fewer.adjusted["screw_count"], 2)
            self.assertGreaterEqual(fewer.seat_depth, 5)
        self.assertEqual(build(Parameters(**thin, auto_seat=False, seat_depth=3.5)).seat_depth, 3.5)
        for name, preset in PRESETS.items():
            with self.subTest(preset=name):
                self.assertGreaterEqual(build(preset).seat_depth, MIN_SEAT)

    def test_every_small_edge_the_slider_allows_takes_its_screws(self):
        # An edge too shallow for a 5 mm seat keeps its own and may come
        # down to 3 mm; a deeper one keeps 5 mm and grows the body if it
        # must. With 5 mm required of every edge, the defaults refused all
        # of 2 to 6 mm and no test noticed.
        (edge,) = [c for c in CONTROLS if c["key"] == "edge_depth"]
        for depth in np.arange(edge["min"], 10.01, 0.5):
            with self.subTest(edge_depth=float(depth)):
                p = Parameters(edge_depth=float(depth))
                model = build(p)
                least = MIN_SEAT if seat_height(p) > MIN_SEAT else SHALLOW_MIN_SEAT
                self.assertGreaterEqual(model.seat_depth, least)

    def test_a_manual_seat_below_the_automatic_one_is_drilled_where_asked(self):
        shape = dict(edge_depth=11, lip_radius=12, width=78, taper=-46)
        automatic = build(Parameters(**shape))
        low = build(Parameters(**shape, auto_seat=False, seat_depth=2))
        self.assertEqual(low.seat_depth, 2)
        self.assertEqual(low.parameters.body_height, automatic.parameters.body_height)
        self.assertEqual(low.adjusted, {})

    def test_preview_reports_the_outer_span(self):
        model = build(Parameters())
        self.assertEqual(len(model.screws), 3)
        self.assertEqual(
            model.preview()["screw_spacing"], round(model.screws[-1][0] - model.screws[0][0], 2)
        )
        self.assertEqual(model.preview()["screw_spacing"], model.parameters.screw_spacing)

    def test_point_containment_matches_the_edge_by_edge_test(self):
        # The vectorised even/odd test must agree with the plain one on a
        # concave contour with a hole, including points on the bounding
        # box and far outside it.
        outer = [(-10, -10), (10, -10), (10, 10), (0, 2), (-10, 10)]
        hole = [(-3, -6), (3, -6), (3, -2), (-3, -2)]
        rng = np.random.default_rng(71)
        points = np.vstack(
            [rng.uniform(-14, 14, (400, 2)), [[-10, 0], [10, 0], [0, -10], [0, 9]]]
        )

        def plain(x, y):
            inside = False
            for contour in (outer, hole):
                for (ax, ay), (bx, by) in zip(contour, contour[-1:] + contour[:-1]):
                    if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
                        inside = not inside
            return inside

        expected = np.array([plain(x, y) for x, y in points])
        self.assertTrue((_inside(points, [outer, hole]) == expected).all())
        self.assertTrue(expected.any() and not expected.all())

    def test_wide_six_screw_rows_fit_inside_the_budget(self):
        # This preview took 33 s locally and timed out on Vercel; the
        # vectorised containment test brings it to a few seconds. A
        # budget of 12 s turns a regression into a failure here.
        p = parse_parameters(
            dict(
                width=260,
                edge_depth=60,
                incut=0,
                lip_radius=20,
                body_height=20,
                body_rounding=30,
                end_rounding=60,
                bow=-60,
                screw_count=6,
                head_diameter=14,
                shank_diameter=4,
                # The row only fits on about 1 mm of seat, which an
                # automatic seat no longer accepts; asked for by hand, it
                # is still the slow fit this test is about.
                auto_seat=False,
                seat_depth=1,
            )
        )
        model = build(p, budget_s=12)
        self.assertEqual(len(model.screws), 6)
        with self.assertRaisesRegex(ValueError, "too long"):
            build(p, budget_s=0)

    def test_manual_seat_recess_stays_inside_the_body(self):
        # The row is fitted at the automatic seat, then drilled at the seat
        # the person asked for. On a steep rail a high manual seat used to put
        # the countersink rim outside the body (measured 7 mm outside on this
        # preset). Now the seat comes down to the highest height at which every
        # recess is enclosed, the screws stay where the automatic fit put
        # them, and the change is reported.
        from geometry import _loft

        rail = replace(PRESETS["Sloping rail"], auto_seat=False, seat_depth=30)
        automatic = build(replace(rail, auto_seat=True))
        model = build(rail)
        self.assertLess(model.seat_depth, 30)
        self.assertEqual(model.screws, automatic.screws)
        self.assertAlmostEqual(model.adjusted["seat_depth"], model.seat_depth)
        self.assertAlmostEqual(model.parameters.seat_depth, model.seat_depth)
        p = model.parameters
        undrilled = _solid(_loft(p, "preview")[0])
        room = screw_room(p, undrilled, model.seat_depth, shallow_row=True)
        self.assertTrue(_inside(np.asarray(model.screws), room).all())
        # Half a millimetre higher no longer fits: the seat is the highest safe one.
        higher = screw_room(p, undrilled, model.seat_depth + 0.5, shallow_row=True)
        self.assertFalse(_inside(np.asarray(model.screws), higher).all())
        # A manual seat that does fit is used exactly, with nothing reported.
        low = build(replace(rail, seat_depth=6))
        self.assertEqual(low.seat_depth, 6)
        self.assertNotIn("seat_depth", low.adjusted)
        # The bolt-and-screw mount follows the same rule.
        bolted = build(replace(rail, bolt_mount=True))
        self.assertLess(bolted.seat_depth, 30)
        self.assertTrue(bolted.mesh.is_watertight)
        self.assertEqual(len(bolted.bolts), 1)

    def test_manual_seat_survives_turning_screws_off(self):
        # The seat slider turns auto_seat off; the mounting checkbox then only
        # flips screws. Both qualities must build with no seat limit to clamp
        # to (this used to be a TypeError shown to the person as-is).
        for quality in ("preview", "export"):
            model = build(
                Parameters(screws=False, auto_seat=False, seat_depth=12), quality
            )
            self.assert_solid(model)
            self.assertEqual(model.screws, [])
            self.assertIsNone(model.preview()["seat_depth_limit"])

    def test_manual_mounting_is_respected_or_rejected(self):
        manual = build(Parameters(auto_spacing=False, screw_spacing=40))
        self.assertEqual(manual.screws[-1][0] - manual.screws[0][0], 40)
        high = build(Parameters(auto_seat=False, seat_depth=30))
        self.assertLess(high.parameters.seat_depth, high.preview()["seat_depth_limit"])
        self.assertEqual(high.parameters.seat_depth, high.adjusted["seat_depth"])
        with self.assertRaisesRegex(ValueError, "screws closer"):
            build(Parameters(width=50, auto_spacing=False))

    def test_oversized_lip_rounding_shrinks_to_fit(self):
        # A radius the grip face cannot hold rounds as far as it can instead
        # of refusing, so slopey edges are reachable; the preview says so.
        p = Parameters(edge_depth=35, incut=35, body_height=30, screws=False)
        model = build(p)
        self.assert_solid(model)
        # (The body grows to keep the shelf above it, which also makes room
        # for the lip; the rounding is never more than asked.)
        self.assertGreater(model.parameters.body_height, 30)
        self.assertLessEqual(model.lip_radius, p.lip_radius)
        self.assertGreater(model.lip_radius, 0)
        self.assertEqual(model.preview()["lip_radius"], model.lip_radius)
        small = build(Parameters(edge_depth=4, lip_radius=20, screws=False))
        self.assert_solid(small)
        self.assertLess(small.lip_radius, 4 + 6)
        self.assertEqual(build(Parameters()).lip_radius, Parameters().lip_radius)
        # A sloping edge has room for the full rounding: a 20 mm sloper.
        sloper = build(Parameters(lip_radius=20, incut=-30, screws=False))
        self.assert_solid(sloper)
        self.assertEqual(sloper.lip_radius, 20)

    def test_seeded_character_and_profile_match_the_mesh(self):
        p = Parameters(character=0.7, bow=7, screws=False)
        first, again = build(p), build(p)
        np.testing.assert_array_equal(first.mesh.vertices, again.mesh.vertices)
        changed = build(replace(p, seed=22))
        self.assertFalse(np.allclose(first.mesh.vertices, changed.mesh.vertices))
        plain = build(replace(p, character=0))
        np.testing.assert_array_equal(
            plain.mesh.vertices, build(replace(p, character=0, seed=22)).mesh.vertices
        )
        np.testing.assert_allclose(first.grip_inner, plain.grip_inner)
        np.testing.assert_allclose(first.grip_outer, plain.grip_outer)
        centre = first.mesh.vertices[np.abs(first.mesh.vertices[:, 0]) < 1e-6, 1:]
        for point in first.profile:
            self.assertLess(np.linalg.norm(centre - point, axis=1).min(), 1e-6)

    def test_material_estimate_includes_shell_and_caps_thin_models(self):
        cube = trimesh.creation.box(extents=[100, 100, 100])
        self.assertEqual(estimate_material(cube), [409, 581])
        thin = trimesh.creation.box(extents=[100, 100, 1])
        self.assertEqual(estimate_material(thin), [13, 13])
        low, high = build(Parameters()).preview()["material_grams"]
        self.assertGreater(low, 0)
        self.assertGreater(high, low)

    def test_maximum_rounding_has_one_shelf_and_no_recess_in_the_lip(self):
        p = Parameters(lip_radius=20)
        profile, inner, outer, radius = cross_section(p)
        wall_y = inner[0] - 6 * math.tan(math.radians(p.incut))
        self.assertTrue(np.any(np.all(np.isclose(profile, [wall_y, 0]), axis=1)))
        shelf = profile[(profile[:, 0] > 0) & (profile[:, 1] > 0) & (profile[:, 1] < 1)]
        self.assertGreater(len(shelf), 0)
        np.testing.assert_allclose(
            shelf[:, 0],
            outer[0] + (shelf[:, 1] - outer[1]) * math.tan(math.radians(p.incut)),
        )
        incoming = np.array([p.body_height * 0.84, (p.edge_depth + 6) * 0.47])
        incoming /= np.linalg.norm(incoming)
        outgoing = np.array(
            [-math.sin(math.radians(p.incut)), -math.cos(math.radians(p.incut))]
        )
        turn = math.acos(float(incoming @ outgoing))
        lip_start = outer[0] - incoming[0] * radius * math.tan(turn / 2)
        for quality in ("preview", "export"):
            with self.subTest(quality=quality):
                plain = build(replace(p, screws=False), quality)
                drilled = build(p, quality)
                self.assert_solid(drilled)
                self.assertEqual(len(drilled.screws), 3)
                self.assertLess(drilled.screws[0][1], build(Parameters()).screws[0][1])
                # Screw cutters must remove no material from the gripping lip.
                plain_lip = _solid(plain.mesh).trim_by_plane((0, 1, 0), lip_start)
                drilled_lip = _solid(drilled.mesh).trim_by_plane((0, 1, 0), lip_start)
                self.assertAlmostEqual(
                    plain_lip.volume(), drilled_lip.volume(), delta=0.01
                )

    def test_variations_are_visible_and_preserve_contact_and_back(self):
        p = Parameters(character=1.4, screws=False)
        plain = build(replace(p, character=0))
        first, second = build(p), build(replace(p, seed=22))
        # Millimetre-scale differences, not just floating-point inequality.
        # The default seed moves the profile by about 2.9 mm.
        self.assertGreater(np.max(np.abs(first.profile - plain.profile)), 2.5)
        self.assertGreater(np.max(np.abs(first.profile - second.profile)), 5)
        angle = math.radians(p.incut)
        below_grip = (plain.grip_outer[0] - plain.profile[:, 0]) * math.cos(angle) + (
            plain.profile[:, 1] - plain.grip_outer[1]
        ) * math.sin(angle)
        protected = (below_grip <= 2 * p.lip_radius) | (plain.profile[:, 1] == 0)
        for model in (first, second):
            np.testing.assert_allclose(
                model.profile[protected], plain.profile[protected]
            )
            back = model.mesh.vertices[model.mesh.vertices[:, 2] == 0]
            np.testing.assert_array_equal(
                back, plain.mesh.vertices[plain.mesh.vertices[:, 2] == 0]
            )

    def test_strong_variations_keep_mounting_and_export_valid(self):
        for seed in (0, 1, 5, 13, 21, 22, 999999):
            with self.subTest(seed=seed):
                p = Parameters(character=3, seed=seed)
                preview, exported = build(p), build(p, "export")
                self.assert_solid(preview)
                self.assert_solid(exported)
                self.assertEqual(len(preview.screws), 3)
                self.assertEqual(preview.screws, exported.screws)
                self.assertAlmostEqual(
                    preview.mesh.volume / exported.mesh.volume, 1, delta=0.01
                )

    def test_expanded_mounting_ranges_and_through_recesses(self):
        # The smallest and largest screw every lab offers (hold_hardware.json).
        shank, head = (
            next(c for c in CONTROLS if c["key"] == key)
            for key in ("shank_diameter", "head_diameter")
        )
        smallest = dict(shank_diameter=shank["min"], head_diameter=head["min"])
        largest = dict(shank_diameter=shank["max"], head_diameter=head["max"])
        small = build(
            Parameters(
                auto_spacing=False,
                screw_spacing=7,
                screw_count=2,
                **smallest,
                auto_seat=False, seat_depth=0.5,
            )
        )
        large = build(
            Parameters(
                width=300,
                end_rounding=0.5,
                edge_depth=60,
                body_height=150,
                incut=0,
                lip_radius=20,
                auto_spacing=False,
                screw_spacing=260,
                **largest,
                auto_seat=False, seat_depth=30,
            )
        )
        self.assert_solid(small)
        self.assert_solid(large)
        # The deep tapered end exceeds the old hard-coded 100 mm cutter.
        deep = build(
            Parameters(
                width=300,
                end_rounding=0.5,
                edge_depth=60,
                body_height=150,
                incut=0,
                lip_radius=0,
                taper=80,
                auto_spacing=False,
                screw_spacing=260,
                **smallest,
                auto_seat=False, seat_depth=0.5,
            )
        )
        self.assert_solid(deep)
        self.assertGreater(deep.mesh.bounds[1, 2], 100)
        x, y = deep.screws[0]
        contours = _solid(deep.mesh).slice(102).to_polygons()
        self.assertGreater(len(contours), 0)
        self.assertFalse(_inside(np.array([[x, y]]), contours)[0])

    def test_requested_hole_counts_are_present_in_preview_and_export(self):
        for count in range(2, 7):
            with self.subTest(count=count):
                p = Parameters(screw_count=count)
                preview, exported = build(p), build(p, "export")
                self.assert_solid(preview)
                self.assert_solid(exported)
                self.assertEqual(len(preview.screws), count)
                self.assertEqual(preview.screws, exported.screws)
                self.assertEqual(
                    len(_solid(exported.mesh).slice(0.1).to_polygons()), count + 1
                )
                differences = np.diff([point[0] for point in preview.screws])
                np.testing.assert_allclose(differences, differences[0])
                self.assertGreaterEqual(differences[0], p.head_diameter + 1.5)
        self.assertEqual(build(Parameters(screws=False, screw_count=6)).screws, [])

    def test_crowded_rows_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "further apart"):
            build(Parameters(screw_count=6, auto_spacing=False, screw_spacing=20))
        with self.assertRaisesRegex(ValueError, "Use fewer holes"):
            build(Parameters(width=20, end_rounding=0.5, screw_count=6))


class ParameterTests(unittest.TestCase):
    def test_defaults_and_document_round_trip(self):
        p = parse_parameters({})
        self.assertEqual(p, Parameters())
        self.assertEqual(p.screw_count, 3)
        self.assertIsInstance(parse_parameters({"screw_count": 3.0}).screw_count, int)
        self.assertEqual(parse_parameters(design_document(p)["parameters"]), p)

    def test_huge_numbers_are_refused_in_words(self):
        # 400 digits overflow a float; math.isfinite raised and the hosted
        # handlers answered 500 instead of 400.
        with self.assertRaisesRegex(ValueError, "finite number"):
            parse_parameters({"width": 10**400})
        with self.assertRaises(ValueError):
            parse_parameters({"seed": 10**400})

    def test_sliders_that_disagree_give_way(self):
        # Each is in range on its own slider, so the page can ask for it.
        p = parse_parameters({"width": 20, "end_rounding": 10})
        self.assertEqual((p.width, p.end_rounding), (20, 9.5))
        p = parse_parameters({"shank_diameter": 7, "head_diameter": 7})
        self.assertEqual((p.shank_diameter, p.head_diameter), (7, 9))
        # A narrow hold keeps the screws it has room for and reports it.
        model = build(replace(PRESETS["Curved incut"], width=40))
        self.assertEqual(len(model.screws), 2)
        self.assertEqual(model.adjusted["screw_count"], 2)
        # A row placed by hand is not thinned out behind its maker's back.
        with self.assertRaises(ValueError):
            build(Parameters(width=30, auto_spacing=False, screw_spacing=26))

    def test_invalid_values(self):
        cases = [
            {"width": float("nan")},
            {"width": float("inf")},
            {"width": True},
            {"width": "100"},
            {"unknown": 1},
            {"screws": 1},
            {"auto_spacing": 0},
            {"auto_seat": "yes"},
            {"screw_count": 0},
            {"screw_count": 1},
            {"screw_count": 7},
            {"screw_count": 2.5},
            {"screw_count": True},
            {"screw_count": "3"},
            {"seed": 1.5},
            {"seed": True},
            {"seed": -1},
            {"edge_depth": 1},
            {"lip_radius": 31},
        ]
        for values in cases:
            with self.subTest(values=values), self.assertRaises(ValueError):
                parse_parameters(values)
        with self.assertRaises(ValueError):
            parse_parameters([])
        self.assertEqual(parse_parameters(asdict(Parameters())), Parameters())


if __name__ == "__main__":
    unittest.main()
