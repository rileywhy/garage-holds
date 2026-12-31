"""The mirror switch, through each lab's API."""

import importlib.util
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from tools import custom_mounting, mirror  # noqa: E402
from tools.custom_mounting import _inside, _solid  # noqa: E402

LABS = ("crimp", "jug", "foot", "pinch", "roundpinch", "pocket", "sloper", "crack")
# Settings that make a lab's hold differ from its mirror image.
LOPSIDED = {
    "pinch": {"offset": 35},
    "roundpinch": {"offset": 35, "bend": 14},
    "crack": {"character": 1, "seed": 7},
}


def api(name):
    spec = importlib.util.spec_from_file_location(
        f"mirror_api_{name}", ROOT / "api" / f"{name}.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def schema(module):
    contract = getattr(module, "contract", module)
    return mirror.schema(custom_mounting.schema(contract.schema()))


def parse(module, extra=None):
    contract = getattr(module, "contract", module)
    values, _ = mirror.split(schema(module)["defaults"] | (extra or {}))
    values, _ = custom_mounting.split(values)
    return contract.parse_parameters(values)


class SettingTests(unittest.TestCase):
    def test_split_takes_only_a_switch(self):
        self.assertEqual(mirror.split({"width": 4}), ({"width": 4}, False))
        self.assertEqual(
            mirror.split({"width": 4, "mirror": True}), ({"width": 4}, True)
        )
        for value in (1, "true", None):
            with self.subTest(value=value), self.assertRaisesRegex(
                ValueError, "true or false"
            ):
                mirror.split({"mirror": value})

    def test_report_puts_the_switch_in_the_settings_and_the_design(self):
        preview = {"parameters": {"a": 1}, "design": {"parameters": {"a": 1}}}
        self.assertIs(mirror.report(preview, False), preview)
        on = mirror.report(preview, True)
        self.assertEqual(on["parameters"], {"a": 1, "mirror": True})
        self.assertEqual(on["design"]["parameters"], {"a": 1, "mirror": True})
        self.assertEqual(preview["parameters"], {"a": 1})


class LabTests(unittest.TestCase):
    def test_every_lab_mirrors_its_hold_and_its_holes(self):
        for name in LABS:
            with self.subTest(lab=name):
                module = api(name)
                document = schema(module)
                self.assertIs(document["defaults"]["mirror"], False)
                self.assertTrue(
                    all(p["mirror"] is False for p in document["presets"].values())
                )
                p = parse(module, LOPSIDED.get(name))
                plain = module.cached_model(p, "preview", "", False)
                turned = module.cached_model(p, "preview", "", True)
                # The same solid, closed and facing out, on the other side.
                self.assertTrue(turned.mesh.is_watertight)
                self.assertGreater(turned.mesh.volume, 0)
                self.assertAlmostEqual(turned.mesh.volume, plain.mesh.volume, 3)
                low, high = plain.mesh.bounds
                np.testing.assert_allclose(
                    turned.mesh.bounds,
                    [[-high[0], *low[1:]], [-low[0], *high[1:]]],
                    atol=1e-6,
                )
                before, after = plain.preview(), turned.preview()
                back = _solid(turned.mesh).slice(0.5).to_polygons()
                for kind in ("screws", "bolts"):
                    was, now = before.get(kind) or [], after.get(kind) or []
                    np.testing.assert_allclose(
                        np.reshape(now, (-1, 2)),
                        np.reshape([(-x, y) for x, y in reversed(was)], (-1, 2)),
                        atol=1e-6,
                    )
                    for x, y in now:
                        self.assertFalse(_inside((x, y), back), (x, y))
                # Nothing measured from the holes changes with the side.
                self.assertEqual(
                    before.get("screw_spacing"), after.get("screw_spacing")
                )
                self.assertEqual(before["dimensions"], after["dimensions"])

    def test_custom_holes_are_drilled_where_the_mirrored_hold_shows_them(self):
        module = api("roundpinch")
        p = parse(module, LOPSIDED["roundpinch"])
        x, y = module.cached_model(p, "preview", "", True).preview()["screws"][0]
        text = custom_mounting.format_holes([(False, x, y, 8)])
        model = module.cached_model(p, "preview", text, True)
        np.testing.assert_allclose(model.preview()["screws"], [(x, y)], atol=0.06)
        self.assertTrue(model.mesh.is_watertight)
        back = _solid(model.mesh).slice(0.5).to_polygons()
        self.assertFalse(_inside((x, y), back))


if __name__ == "__main__":
    unittest.main()
