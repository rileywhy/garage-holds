"""The decimation, and the hosted handler against a stand-in bucket."""

import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
import zlib
from unittest import mock
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import decimate
from decimate import simplify_stl
from serve_api import load_handler


def big_stl(subdivisions=6):
    """A binary STL of an icosphere: 5 subdivisions is 20k faces, 6 is 82k."""
    return trimesh.creation.icosphere(subdivisions=subdivisions).export(file_type="stl")


CORE = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
PRODUCTION = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06"


def object_xml(object_id, mesh, kind="model"):
    vertices = "".join(f'<vertex x="{x}" y="{y}" z="{z}"/>' for x, y, z in mesh.vertices)
    triangles = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in mesh.faces)
    return (
        f'<object id="{object_id}" type="{kind}"><mesh><vertices>{vertices}</vertices>'
        f"<triangles>{triangles}</triangles></mesh></object>"
    )


def model_xml(resources, build):
    return (
        f'<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="{CORE}" '
        f'xmlns:p="{PRODUCTION}"><resources>{resources}</resources><build>{build}</build></model>'
    )


def make_3mf(parts):
    """A 3MF zip holding the given parts, written by hand as slicers do."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns='
            '"http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type='
            '"http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
        )
        for name, text in parts.items():
            archive.writestr(name, text)
    return out.getvalue()


def understated_3mf():
    """A box whose packed file goes on for a gigabyte past the size that the
    zip's directory gives for it."""
    name = b"3D/3dmodel.model"
    xml = model_xml(
        object_xml("1", trimesh.creation.box(extents=(1, 1, 1))), '<item objectid="1"/>'
    ).encode()
    packer = zlib.compressobj(9, zlib.DEFLATED, -15)
    packed = b"".join(
        [packer.compress(xml), *(packer.compress(b" " * 2**20) for _ in range(1024)), packer.flush()]
    )
    sizes = struct.pack("<IIIHH", zlib.crc32(xml), len(packed), len(xml), len(name), 0)
    file = b"PK\x03\x04" + struct.pack("<HHHHH", 20, 0, 8, 0, 33) + sizes + name + packed
    record = (
        b"PK\x01\x02"
        + struct.pack("<HHHHHH", 20, 20, 0, 8, 0, 33)
        + sizes
        + struct.pack("<HHHII", 0, 0, 0, 0, 0)
        + name
    )
    end = b"PK\x05\x06" + struct.pack("<HHHHIIH", 0, 0, 1, 1, len(record), len(file), 0)
    return file + record + end


class DecimateTests(unittest.TestCase):
    def test_simplifies_to_the_target_and_stays_closed(self):
        source = big_stl(6)
        copy, count = simplify_stl(source, 20_000)
        self.assertLessEqual(count, 20_000)
        self.assertGreater(count, 15_000)
        mesh = trimesh.load(io.BytesIO(copy), file_type="stl")
        self.assertEqual(len(mesh.faces), count)
        self.assertTrue(mesh.is_watertight)
        # The shape survives: a unit sphere's extents stay about 2.
        for extent in mesh.extents:
            self.assertAlmostEqual(extent, 2.0, delta=0.05)
        self.assertLess(len(copy), len(source) / 3)

    def test_a_3mf_becomes_one_binary_stl_of_all_its_objects(self):
        # Two build items in one part: a sphere at the origin and a box
        # 5 mm along x.
        sphere = trimesh.creation.icosphere(subdivisions=3)
        box = trimesh.creation.box(extents=(1, 1, 1))
        root = model_xml(
            object_xml("1", sphere) + object_xml("2", box),
            '<item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>',
        )
        source = make_3mf({"3D/3dmodel.model": root})
        copy, count = simplify_stl(source, 150_000)
        self.assertEqual(count, 1280 + 12)
        self.assertEqual(len(copy), 84 + 50 * count)
        mesh = trimesh.load(io.BytesIO(copy), file_type="stl")
        self.assertAlmostEqual(mesh.bounds[0][0], -1.0, delta=0.05)
        self.assertAlmostEqual(mesh.bounds[1][0], 5.5, delta=0.05)

    def test_a_bambu_project_draws_its_part_once_without_negative_parts(self):
        # Bambu and Orca keep meshes in a second part reached through
        # p:path, with negative parts as type "other" instanced several
        # times. Only the hold itself is drawn, once, rotated and scaled
        # as the component says (3MF transforms are row-vector matrices).
        hold = trimesh.creation.box(extents=(10, 20, 30))
        cylinder = trimesh.creation.cylinder(radius=1, height=50, sections=16)
        objects = model_xml(
            object_xml("1", hold) + object_xml("2", cylinder, kind="other"),
            "",
        )
        components = "".join(
            f'<component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 {x} 0 0"/>'
            for x in (1, 2, 3, 4, 5, 6)
        )
        root = model_xml(
            '<object id="3" type="model"><components>'
            # A quarter turn about z that stretches unevenly: x goes to 2y
            # and y to -3x, so a transposed reading would give other extents.
            '<component p:path="/3D/Objects/object_1.model" objectid="1" transform="0 2 0 -3 0 0 0 0 1 0 0 0"/>'
            f"{components}</components></object>",
            '<item objectid="3" transform="1 0 0 0 1 0 0 0 1 100 100 15"/>',
        )
        source = make_3mf(
            {"3D/3dmodel.model": root, "3D/Objects/object_1.model": objects}
        )
        mesh = decimate.load_3mf(source)
        self.assertEqual(len(mesh.faces), 12)
        for got, want in zip(mesh.extents, (60, 20, 30)):
            self.assertAlmostEqual(got, want, places=6)
        for got, want in zip(mesh.bounds.mean(axis=0), (100, 100, 15)):
            self.assertAlmostEqual(got, want, places=6)

    def test_a_broken_oversized_or_overfull_3mf_is_refused_cleanly(self):
        with self.assertRaises(ValueError):
            simplify_stl(b"PK not really a zip")
        with self.assertRaises(ValueError):
            simplify_stl(make_3mf({"3D/3dmodel.model": "<model/>"}))
        with self.assertRaises(ValueError):
            simplify_stl(make_3mf({"3D/3dmodel.model": "<model"}))
        missing = model_xml(
            '<object id="1"><components><component p:path="/3D/x.model" objectid="1"/></components></object>',
            '<item objectid="1"/>',
        )
        with self.assertRaises(ValueError):
            simplify_stl(make_3mf({"3D/3dmodel.model": missing}))
        # A component that contains itself would recurse forever.
        loop = model_xml(
            '<object id="1"><components><component objectid="1"/></components></object>',
            '<item objectid="1"/>',
        )
        with self.assertRaises(ValueError):
            simplify_stl(make_3mf({"3D/3dmodel.model": loop}))

        box = trimesh.creation.box(extents=(1, 1, 1))
        fine = make_3mf(
            {"3D/3dmodel.model": model_xml(object_xml("1", box), '<item objectid="1"/>')}
        )
        with mock.patch.object(decimate, "MAX_3MF_MODEL_BYTES", 100):
            with self.assertRaises(ValueError) as caught:
                simplify_stl(fine)
            self.assertIn("too large", str(caught.exception))
        # The budget counts every placed instance, not just stored triangles.
        many = model_xml(
            object_xml("1", box),
            '<item objectid="1"/>' * 3,
        )
        with mock.patch.object(decimate, "MAX_3MF_TRIANGLES", 30):
            with self.assertRaises(ValueError) as caught:
                simplify_stl(make_3mf({"3D/3dmodel.model": many}))
            self.assertIn("too many triangles", str(caught.exception))

    def test_a_mirrored_3mf_part_keeps_its_outside_facing_out(self):
        box = trimesh.creation.box(extents=(1, 2, 3))
        root = model_xml(
            object_xml("1", box),
            '<item objectid="1" transform="-1 0 0 0 1 0 0 0 1 0 0 0"/>',
        )
        mesh = decimate.load_3mf(make_3mf({"3D/3dmodel.model": root}))
        self.assertAlmostEqual(mesh.volume, 6, places=6)

    def test_a_hostile_or_damaged_3mf_is_a_value_error(self):
        # The endpoint answers 400 for a ValueError and 500 for the rest.
        box = object_xml("1", trimesh.creation.box(extents=(1, 1, 1)))
        root = model_xml(box, '<item objectid="1"/>')
        fine = make_3mf({"3D/3dmodel.model": root})

        encrypted = bytearray(fine)
        for signature, flags in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
            at = encrypted.find(signature)
            while at >= 0:
                encrypted[at + flags] |= 1
                at = encrypted.find(signature, at + 1)
        damaged = bytearray(fine)
        body = damaged.find(b"3D/3dmodel.model") + 60
        damaged[body : body + 20] = b"\xff" * 20
        # Six levels of twelve components each: three million placements of
        # an object with no triangles, which the triangle cap never sees.
        fan = "".join(
            f'<object id="{level}"><components>'
            + f'<component objectid="{level + 1}"/>' * 12
            + "</components></object>"
            for level in range(6)
        )
        cases = {
            "encrypted": bytes(encrypted),
            "damaged": bytes(damaged),
            "fan-out": make_3mf(
                {
                    "3D/3dmodel.model": model_xml(
                        fan + '<object id="6"/>', '<item objectid="0"/>'
                    )
                }
            ),
            "not a number": make_3mf(
                {"3D/3dmodel.model": root.replace('x="-0.5"', 'x="nan"')}
            ),
            "huge index": make_3mf(
                {"3D/3dmodel.model": root.replace('v1="1"', f'v1="{10**20}"')}
            ),
            # A part under another name would slip past the size cap.
            "odd part name": make_3mf(
                {
                    "3D/3dmodel.model": model_xml(
                        '<object id="1"><components><component p:path="/x.bin" '
                        'objectid="1"/></components></object>',
                        '<item objectid="1"/>',
                    ),
                    "x.bin": root,
                }
            ),
        }
        for name, source in cases.items():
            with self.subTest(name), self.assertRaises(ValueError):
                simplify_stl(source)

    def test_only_the_parts_of_a_3mf_that_print_are_drawn(self):
        hold = trimesh.creation.box(extents=(10, 10, 10))
        both = object_xml("1", hold) + object_xml("2", hold)
        away = 'transform="1 0 0 0 1 0 0 0 1 50 0 0"'
        group = (
            '<object id="3"><components><component objectid="1"/>'
            f'<component objectid="2" {away}/></components></object>'
        )
        # PrusaSlicer writes an object's parts as one mesh and says in its
        # settings which of the triangles are what.
        joined = trimesh.Trimesh(
            [*hold.vertices, *(hold.vertices + (50, 0, 0))],
            [*hold.faces, *(hold.faces + len(hold.vertices))],
            process=False,
        )

        def prusa(*metadata):
            return (
                '<config><object id="1"><volume firstid="0" lastid="11">'
                '<metadata type="volume" key="volume_type" value="ModelPart"/>'
                '</volume><volume firstid="12" lastid="23">'
                + "".join(
                    f'<metadata type="volume" key="{key}" value="{value}"/>'
                    for key, value in metadata
                )
                + "</volume></object></config>"
            )

        def bambu(subtype):
            return (
                '<config><object id="3"><part id="1" subtype="normal_part"/>'
                f'<part id="2" subtype="{subtype}"/></object></config>'
            )

        root, item = "3D/3dmodel.model", '<item objectid="1"/>'
        one_mesh = model_xml(object_xml("1", joined), item)
        grouped = model_xml(both + group, '<item objectid="3"/>')
        cases = {
            "switched off": {
                root: model_xml(both, f'{item}<item objectid="2" {away} printable="0"/>')
            },
            "Bambu modifier": {
                root: grouped,
                decimate.BAMBU_SETTINGS: bambu("modifier_part"),
            },
            "Prusa modifier": {
                root: one_mesh,
                decimate.PRUSA_SETTINGS: prusa(("volume_type", "ParameterModifier")),
            },
            "older Prusa modifier": {
                root: one_mesh,
                decimate.PRUSA_SETTINGS: prusa(("modifier", "1")),
            },
        }
        for name, parts in cases.items():
            with self.subTest(name):
                mesh = decimate.load_3mf(make_3mf(parts))
                self.assertEqual(len(mesh.faces), 12)
                self.assertAlmostEqual(mesh.extents[0], 10, places=6)

        # Ordinary parts are all drawn, whatever the settings are like.
        for name, parts in {
            "printable": {
                root: model_xml(both, f'{item}<item objectid="2" {away} printable="1"/>')
            },
            "Bambu parts": {root: grouped, decimate.BAMBU_SETTINGS: bambu("normal_part")},
            "Prusa parts": {
                root: one_mesh,
                decimate.PRUSA_SETTINGS: prusa(("volume_type", "ModelPart"), ("modifier", "0")),
            },
            "broken settings": {root: grouped, decimate.BAMBU_SETTINGS: "<config"},
        }.items():
            with self.subTest(name):
                self.assertEqual(len(decimate.load_3mf(make_3mf(parts)).faces), 24)

        with self.assertRaises(ValueError) as caught:
            decimate.load_3mf(
                make_3mf({root: model_xml(both, '<item objectid="1" printable="0"/>')})
            )
        self.assertIn("nothing that prints", str(caught.exception))

    def test_a_small_upload_cannot_unpack_into_something_huge(self):
        box = object_xml("1", trimesh.creation.box(extents=(1, 1, 1)))
        item = '<item objectid="1"/>'
        fine = model_xml(box, item)
        root = "3D/3dmodel.model"
        many = decimate.MAX_3MF_OBJECTS + 1

        def padded(xml):
            return make_3mf({root: fine.replace("<resources>", f"{xml}<resources>", 1)})

        cases = {
            "vertices nothing uses": make_3mf(
                {
                    root: model_xml(
                        '<object id="2"><mesh><vertices>'
                        + '<vertex x="0" y="0" z="0"/>' * 5_000
                        + f"</vertices></mesh></object>{box}",
                        item,
                    )
                }
            ),
            "objects": make_3mf(
                {root: model_xml(box + "".join(f'<object id="{i}"/>' for i in range(2, many + 2)), item)}
            ),
            "items": make_3mf({root: model_xml(box, item * many)}),
            "components": make_3mf(
                {
                    root: model_xml(
                        f'{box}<object id="2"><components>'
                        + '<component objectid="1"/>' * many
                        + "</components></object>",
                        item,
                    )
                }
            ),
            "names": padded("".join(f"<n{i}/>" for i in range(200_000))),
            "prefixes": padded("".join(f'<a xmlns:p{i}="u"/>' for i in range(many))),
            "nesting": padded("<a>" * 100),
            "one tag": padded(f'<a b="{" " * 4_000_000}"/>'),
            "entities": make_3mf({root: '<!DOCTYPE m [<!ENTITY b "0">]>' + fine}),
            "files": make_3mf({root: fine, **{f"{i}.txt": "" for i in range(many)}}),
            "settings": make_3mf(
                {
                    root: fine,
                    decimate.BAMBU_SETTINGS: "<config>"
                    + "".join(f'<part id="{i}" subtype="other"/>' for i in range(many))
                    + "</config>",
                }
            ),
        }
        with mock.patch.object(decimate, "MAX_3MF_VERTICES", 4_000):
            for name, source in cases.items():
                with self.subTest(name), self.assertRaises(ValueError):
                    simplify_stl(source)
        self.assertEqual(simplify_stl(make_3mf({root: fine}))[1], 12)

        squeezed = io.BytesIO()
        with zipfile.ZipFile(squeezed, "w", zipfile.ZIP_BZIP2) as archive:
            archive.writestr(root, fine)
        with self.assertRaises(ValueError):
            simplify_stl(squeezed.getvalue())

    @unittest.skipUnless(sys.platform == "linux", "reads the peak from /proc")
    def test_the_largest_3mfs_let_through_fit_the_functions_memory(self):
        # A sheet at the triangle limit, with shared corners and with every
        # triangle bringing its own, and a file whose directory says 1 KB
        # of what unpacks to a gigabyte.
        side = 774
        self.assertGreater(2 * side * side, 0.99 * decimate.MAX_3MF_TRIANGLES)
        point = [
            f'<vertex x="{x * 0.31:.2f}" y="{y * 0.29:.2f}" z="{x * y % 7 * 0.05:.2f}"/>'
            for x in range(side + 1)
            for y in range(side + 1)
        ]
        corners = []
        for x in range(side):
            for at in range(x * (side + 1), x * (side + 1) + side):
                corners.append((at, at + side + 1, at + 1))
                corners.append((at + 1, at + side + 1, at + side + 2))

        def sheet(vertices, triangles):
            return make_3mf(
                {
                    "3D/3dmodel.model": model_xml(
                        f'<object id="1"><mesh><vertices>{"".join(vertices)}</vertices><triangles>'
                        + "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in triangles)
                        + "</triangles></mesh></object>",
                        '<item objectid="1"/>',
                    )
                }
            )

        sources = {
            "shared corners": sheet(point, corners),
            "own corners": sheet(
                (point[at] for triangle in corners for at in triangle),
                ((at, at + 1, at + 2) for at in range(0, 3 * len(corners), 3)),
            ),
            "understated": understated_3mf(),
        }
        del point, corners
        run = (
            "import sys; sys.path.insert(0, sys.argv[1]); import decimate\n"
            "print(decimate.simplify_stl(open(sys.argv[2], 'rb').read())[1])\n"
            "print(open('/proc/self/status').read().split('VmHWM:')[1].split()[0])"
        )
        for name, source in sources.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "model.3mf"
                path.write_bytes(source)
                done = subprocess.run(
                    [sys.executable, "-c", run, str(Path(decimate.__file__).parent), str(path)],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(done.returncode, 0, done.stderr)
                count, peak = map(int, done.stdout.split())
                self.assertGreater(count, 0)
                self.assertLess(peak / 1024, 950, "MB at the peak, of the function's 1024")

    def test_a_small_mesh_is_kept_and_an_empty_one_refused(self):
        source = big_stl(3)
        copy, count = simplify_stl(source, 150_000)
        self.assertEqual(count, 1280)
        self.assertEqual(len(copy), 84 + 50 * 1280)
        with self.assertRaises(ValueError):
            simplify_stl(b"solid nothing\nendsolid nothing\n")


class Bucket(BaseHTTPRequestHandler):
    """Serves one object at /source and takes one PUT at /target."""

    source = b""
    stored = {}

    def do_GET(self):
        if self.path != "/source":
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(self.source)))
        self.end_headers()
        self.wfile.write(self.source)

    def do_PUT(self):
        length = int(self.headers.get("Content-Length", "0"))
        Bucket.stored[self.path] = (self.rfile.read(length), self.headers.get("Content-Type"))
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, format, *args):
        pass


class QuietHandler(load_handler()):
    def log_message(self, format, *args):
        pass


class HostedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["PREVIEW_SECRET"] = "test-secret"
        Bucket.source = big_stl(6)
        cls.bucket = ThreadingHTTPServer(("127.0.0.1", 0), Bucket)
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        for server in (cls.bucket, cls.server):
            threading.Thread(target=server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        for server in (cls.bucket, cls.server):
            server.shutdown()
            server.server_close()

    def request(self, body, secret="test-secret"):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=60)
        headers = {"Content-Type": "application/json"}
        if secret is not None:
            headers["Authorization"] = f"Bearer {secret}"
        connection.request("POST", "/api/preview_mesh", body, headers)
        response = connection.getresponse()
        result = response.status, json.loads(response.read())
        connection.close()
        return result

    def bucket_url(self, path):
        return f"http://127.0.0.1:{self.bucket.server_port}{path}"

    def test_downloads_simplifies_and_uploads(self):
        status, body = self.request(
            json.dumps(
                dict(source=self.bucket_url("/source"), target=self.bucket_url("/target"), triangles=20_000)
            )
        )
        self.assertEqual(status, 200, body)
        self.assertLessEqual(body["triangles"], 20_000)
        data, content_type = Bucket.stored["/target"]
        self.assertEqual(len(data), body["bytes"])
        self.assertEqual(content_type, "application/octet-stream")
        self.assertEqual(len(trimesh.load(io.BytesIO(data), file_type="stl").faces), body["triangles"])

    def test_refusals(self):
        good = dict(source=self.bucket_url("/source"), target=self.bucket_url("/target"))
        self.assertEqual(self.request(json.dumps(good), secret="wrong")[0], 401)
        self.assertEqual(self.request(json.dumps(good), secret=None)[0], 401)
        self.assertEqual(self.request("{")[0], 400)
        self.assertEqual(self.request(json.dumps(dict(good, triangles="many")))[0], 400)
        self.assertEqual(self.request(json.dumps(dict(good, source="ftp://x/y")))[0], 400)
        self.assertEqual(self.request(json.dumps(dict(good, source=self.bucket_url("/missing"))))[0], 502)


if __name__ == "__main__":
    unittest.main()
