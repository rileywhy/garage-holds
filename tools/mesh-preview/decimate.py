"""Simplify an STL, or convert a 3MF, for the browser preview.

The site's 3D preview refuses models over 25 MB or 500k triangles, so a
big upload gets a smaller copy made once, server-side (RIL-87). Quadric
edge collapse through fast_simplification keeps the surface smooth at a
fraction of the triangles; the download always serves the original.

The preview only reads STL, so every 3MF gets a copy too: its objects
merged into one binary STL, simplified the same way when big.
"""

import io
import zipfile
import zlib
from array import array
from xml.parsers import expat

import fast_simplification
import numpy as np
import trimesh

# Well inside the browser limits, with the surface still smooth: 150k
# triangles is a 7.5 MB binary STL.
DEFAULT_TARGET_TRIANGLES = 150_000
MAX_TARGET_TRIANGLES = 400_000
MIN_TARGET_TRIANGLES = 1_000

# A 3MF is a zip of XML. What is read of it is refused past this size from
# the zip's directory, before any parsing; the largest real hold project
# seen (first good hold.3mf) has 84 MB of model XML. zipfile never unpacks
# more of a file than the directory says it holds.
MAX_3MF_MODEL_BYTES = 200 * 1024 * 1024
# Triangles a 3MF may hold, and place counting every instance, so the
# copy fits the function's 1024 MB: 1.31M peaked at 871 MB and first good
# hold's 931k at 660 MB (Windows working set, December 2026). Measure
# before raising it.
MAX_3MF_TRIANGLES = 1_200_000
# Vertices are bounded apart from triangles (a closed mesh has half as many),
# and so are placements, since components that nest can multiply without
# drawing anything.
MAX_3MF_VERTICES = 3 * MAX_3MF_TRIANGLES
MAX_3MF_PLACEMENTS = 10_000
MAX_3MF_DEPTH = 16
# XML squeezes a thousandfold, so a small upload can still name millions of
# things that each take memory once read. Real projects stay far below these.
MAX_3MF_ENTRIES = 10_000  # files in the zip
MAX_3MF_OBJECTS = 10_000  # objects, and separately items plus components
MAX_XML_NAMES = 10_000  # different element and attribute names, or prefixes
MAX_XML_NESTING = 64
MAX_XML_TAG_BYTES = 1024 * 1024
XML_CHUNK_BYTES = 256 * 1024

CORE_NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
PRODUCTION_NS = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06"
START_PART_TYPE = "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"
# Where slicers keep what the model itself does not say about its parts.
BAMBU_SETTINGS = "Metadata/model_settings.config"
PRUSA_SETTINGS = "Metadata/Slic3r_PE_model.config"
UNIT_MM = {
    "micron": 0.001,
    "millimeter": 1.0,
    "centimeter": 10.0,
    "inch": 25.4,
    "foot": 304.8,
    "meter": 1000.0,
}


def load_stl(data: bytes) -> trimesh.Trimesh:
    """One mesh from binary or ASCII STL bytes; a scene collapses to one."""
    loaded = trimesh.load(io.BytesIO(data), file_type="stl", force="mesh")
    if not isinstance(loaded, trimesh.Trimesh) or len(loaded.faces) == 0:
        raise ValueError("This STL has no usable triangles.")
    return loaded


class _TooBig(ValueError):
    """A 3MF past one of the limits above, as opposed to a broken one."""


class _Counts:
    """What has been read of one 3MF so far, over all of its parts."""

    def __init__(self):
        self.triangles = self.vertices = self.objects = 0
        self.references = self.settings = 0

    def add(self, what, limit):
        count = getattr(self, what) + 1
        if count > limit:
            raise _TooBig(f"This 3MF has too many {what} to preview.")
        setattr(self, what, count)


def _read_xml(archive: zipfile.ZipFile, path: str, start, end=None):
    """Feed one XML file of the zip to expat a chunk at a time, so neither
    its text nor anything a hostile one piles up is ever held whole."""
    parser = expat.ParserCreate(namespace_separator=" ")
    nesting = prefixes = fed = 0

    def opened(name, attrs):
        nonlocal nesting
        nesting += 1
        if nesting > MAX_XML_NESTING:
            raise _TooBig("This 3MF nests its XML too deeply.")
        start(name, attrs)

    def closed(name):
        nonlocal nesting
        nesting -= 1
        if end:
            end(name)

    def prefix(*_):
        nonlocal prefixes
        prefixes += 1
        if prefixes > MAX_XML_NAMES:
            raise _TooBig("This 3MF uses too many XML prefixes.")

    def doctype(*_):
        # Not allowed in a 3MF, and entities can grow without limit.
        raise ValueError("a document type")

    parser.StartElementHandler = opened
    parser.EndElementHandler = closed
    parser.StartNamespaceDeclHandler = prefix
    parser.StartDoctypeDeclHandler = doctype
    try:
        with archive.open(path) as file:
            while chunk := file.read(XML_CHUNK_BYTES):
                parser.Parse(chunk, False)
                fed += len(chunk)
                # expat keeps an unfinished tag, and every name it has met.
                if fed - parser.CurrentByteIndex > MAX_XML_TAG_BYTES + len(chunk):
                    raise _TooBig("This 3MF has an oversized XML tag.")
                if len(parser.intern) > MAX_XML_NAMES:
                    raise _TooBig("This 3MF uses too many XML names.")
        parser.Parse(b"", True)
    except _TooBig:
        raise
    except (expat.ExpatError, KeyError, ValueError, OverflowError) as error:
        raise ValueError(f"This 3MF could not be read: {error!r}") from error


class _Part:
    """The objects of one 3MF model part, read with expat into flat arrays
    (trimesh's reader builds an element tree, needs lxml and networkx, and
    on Bambu and Orca projects multiplies the triangles of parts that share
    a file)."""

    def __init__(self, archive: zipfile.ZipFile, path: str, counts: _Counts):
        self.objects = {}
        self.build = []
        self.unit = "millimeter"
        current = None

        def start(name, attrs):
            nonlocal current
            ns, _, tag = name.rpartition(" ")
            if ns != CORE_NS:
                return
            if tag == "vertex" and current is not None:
                counts.add("vertices", MAX_3MF_VERTICES)
                current["vertices"].extend(
                    (float(attrs["x"]), float(attrs["y"]), float(attrs["z"]))
                )
            elif tag == "triangle" and current is not None:
                counts.add("triangles", MAX_3MF_TRIANGLES)
                current["faces"].extend(
                    (int(attrs["v1"]), int(attrs["v2"]), int(attrs["v3"]))
                )
            elif tag == "object":
                counts.add("objects", MAX_3MF_OBJECTS)
                current = {
                    "type": attrs.get("type", "model"),
                    "vertices": array("d"),
                    "faces": array("q"),
                    "components": [],
                }
                self.objects[attrs["id"]] = current
            elif tag == "component" and current is not None:
                counts.add("references", MAX_3MF_OBJECTS)
                current["components"].append(_reference(attrs))
            elif tag == "item":
                counts.add("references", MAX_3MF_OBJECTS)
                # Slicers mark an object switched off for printing this way.
                if attrs.get("printable", "1").strip().lower() not in ("0", "false"):
                    self.build.append(_reference(attrs))
            elif tag == "model":
                self.unit = attrs.get("unit", "millimeter")

        def end(name):
            nonlocal current
            if name == f"{CORE_NS} object":
                current = None

        _read_xml(archive, path, start, end)


class _Skipped:
    """The parts a slicer's own settings say are not printed: modifiers,
    negative parts, support blockers and enforcers. Bambu Studio and Orca
    name them by (object, component); PrusaSlicer keeps every part of an
    object in one mesh and names a range of its triangles."""

    def __init__(self, archive: zipfile.ZipFile, names, counts: _Counts):
        self.components = set()
        self.triangles = {}
        current = None
        volume = None

        def bambu(name, attrs):
            nonlocal current
            if name == "object":
                current = attrs.get("id")
            elif name == "part" and attrs.get("subtype", "normal_part") != "normal_part":
                counts.add("settings", MAX_3MF_OBJECTS)
                self.components.add((current, attrs.get("id")))

        def prusa(name, attrs):
            nonlocal current, volume
            if name == "object":
                current = attrs.get("id")
            elif name == "volume":
                volume = (int(attrs["firstid"]), int(attrs["lastid"]) + 1)
            elif name == "metadata" and volume and attrs.get("type") == "volume":
                key, value = attrs.get("key"), attrs.get("value")
                if (key == "volume_type" and value != "ModelPart") or (
                    key == "modifier" and value == "1"
                ):
                    counts.add("settings", MAX_3MF_OBJECTS)
                    self.triangles.setdefault(current, set()).add(volume)

        for path, start in ((BAMBU_SETTINGS, bambu), (PRUSA_SETTINGS, prusa)):
            if path in names:
                try:
                    _read_xml(archive, path, start)
                except _TooBig:
                    raise
                except ValueError:
                    pass  # Settings that cannot be read hide nothing.


def _drop(found, ranges):
    """Take ranges of triangles, each (first, past the last), out of an object."""
    triangles = np.array(found["faces"], dtype=np.int64).reshape(-1, 3)
    prints = np.ones(len(triangles), dtype=bool)
    for first, last in ranges:
        prints[max(first, 0) : max(last, 0)] = False
    found["faces"] = array("q", triangles[prints].tobytes())


def _reference(attrs):
    """(part path or None, object id, 4x4 transform) of a component or item."""
    values = attrs.get("transform")
    transform = np.eye(4)
    if values:
        m = [float(value) for value in values.split()]
        if len(m) != 12:
            raise ValueError("This 3MF has a malformed transform.")
        # 3MF rows are m00 m01 m02 / m10 .. / m20 .. / m30 m31 m32 for a row
        # vector times the matrix; transposed here for column vectors.
        transform[:3, :3] = np.array(m[:9]).reshape(3, 3).T
        transform[:3, 3] = m[9:]
    path = attrs.get(f"{PRODUCTION_NS} path")
    return (path.lstrip("/") if path else None, attrs["objectid"], transform)


def _start_part(archive: zipfile.ZipFile, names) -> str:
    """The root model part named by _rels/.rels, or the usual one."""
    found = []

    def start(name, attrs):
        if name.endswith(" Relationship") and attrs.get("Type") == START_PART_TYPE:
            found.append(attrs.get("Target", "").lstrip("/"))

    if "_rels/.rels" in names:
        _read_xml(archive, "_rels/.rels", start)
    return found[0] if found else "3D/3dmodel.model"


def load_3mf(data: bytes) -> trimesh.Trimesh:
    """The printed objects of a 3MF merged into one mesh, placed as built.

    Only what prints is drawn: build items not switched off, objects of type
    "model" (Bambu and Orca store negative parts, modifiers and support
    blockers as type "other"), and no part a slicer's settings rule out.
    Components are followed into other model parts (the production
    extension's p:path).
    """
    try:
        return _read_3mf(data)
    except (
        zipfile.BadZipFile,
        zlib.error,
        EOFError,
        NotImplementedError,  # a compression method zipfile lacks
        RuntimeError,  # an encrypted entry
    ) as error:
        raise ValueError("This 3MF is not a readable zip.") from error


def _read_3mf(data: bytes) -> trimesh.Trimesh:
    # Every file in the zip has one of these, and zipfile reads them all.
    if data.count(b"PK\x01\x02") > MAX_3MF_ENTRIES:
        raise ValueError("This 3MF holds too many files to preview.")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = {entry.filename: entry for entry in archive.infolist()}
        # Everything read below counts: part() refuses any other name, which
        # a relationship or component could use to slip past this cap.
        read = [
            entry
            for name, entry in names.items()
            if name.lower().endswith((".model", ".rels"))
            or name in (BAMBU_SETTINGS, PRUSA_SETTINGS)
        ]
        if sum(entry.file_size for entry in read) > MAX_3MF_MODEL_BYTES:
            raise ValueError("This 3MF is too large to preview.")
        # The only two packings a 3MF may use, and the ones zipfile unpacks
        # a chunk at a time in every version of Python.
        if any(
            entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
            for entry in read
        ):
            raise ValueError("This 3MF is packed in a way it may not be.")
        root = _start_part(archive, names)
        counts = _Counts()
        skipped = _Skipped(archive, names, counts)
        parts = {}

        def part(path):
            if path not in parts:
                if path not in names or not path.lower().endswith(".model"):
                    raise ValueError(f"This 3MF is missing its part {path}.")
                parts[path] = _Part(archive, path, counts)
                if path == root:
                    for object_id, ranges in skipped.triangles.items():
                        if object_id in parts[path].objects:
                            _drop(parts[path].objects[object_id], ranges)
            return parts[path]

        top = part(root)
        vertices, faces = [], []
        placed = 0
        placements = 0
        offset = 0

        def place(path, object_id, transform, depth):
            nonlocal placed, placements, offset
            placements += 1
            if placements > MAX_3MF_PLACEMENTS:
                raise ValueError("This 3MF places too many components to preview.")
            if depth > MAX_3MF_DEPTH:
                raise ValueError("This 3MF nests its components too deeply.")
            found = part(path).objects.get(object_id)
            if found is None:
                raise ValueError(f"This 3MF refers to a missing object {object_id}.")
            for child_path, child_id, child in found["components"]:
                if path == root and (object_id, child_id) in skipped.components:
                    continue
                place(child_path or path, child_id, transform @ child, depth + 1)
            if found["type"] != "model" or not found["faces"]:
                return
            local = np.frombuffer(found["vertices"], dtype=np.float64).reshape(-1, 3)
            triangles = np.frombuffer(found["faces"], dtype=np.int64).reshape(-1, 3)
            if triangles.min() < 0 or triangles.max() >= len(local):
                raise ValueError("This 3MF has a triangle with a missing vertex.")
            placed += len(triangles)
            if placed > MAX_3MF_TRIANGLES:
                raise ValueError("This 3MF has too many triangles to preview.")
            if offset + len(local) > MAX_3MF_VERTICES:
                raise ValueError("This 3MF has too many vertices to preview.")
            moved = local @ transform[:3, :3].T + transform[:3, 3]
            if not np.isfinite(moved).all():
                raise ValueError("This 3MF has a vertex that is not a number.")
            # A mirrored part keeps its outside facing out.
            if np.linalg.det(transform[:3, :3]) < 0:
                triangles = triangles[:, ::-1]
            vertices.append(moved)
            faces.append(triangles + offset)
            offset += len(local)

        for path, object_id, transform in top.build:
            place(path or root, object_id, transform, 0)
    if not faces:
        raise ValueError("This 3MF has nothing that prints.")
    # place() holds on to all of these, so they are emptied by hand to leave
    # their memory to building and simplifying the mesh.
    parts.clear()
    top.objects.clear()
    points = np.concatenate(vertices)
    vertices.clear()
    points *= UNIT_MM.get(top.unit, 1.0)
    corners = np.concatenate(faces)
    faces.clear()
    return trimesh.Trimesh(points, corners)


def load_model(data: bytes) -> trimesh.Trimesh:
    """A mesh from STL or 3MF bytes, told apart by content: a 3MF is a zip,
    and no STL starts with the zip signature."""
    return load_3mf(data) if data[:4] == b"PK" else load_stl(data)


def simplify_stl(data: bytes, target_triangles: int = DEFAULT_TARGET_TRIANGLES):
    """Binary STL bytes with at most target_triangles faces, and the count,
    from an STL or a 3MF.

    A mesh already at or under the target comes back re-encoded as binary
    STL, so the copy is always the compact form.
    """
    target = int(min(MAX_TARGET_TRIANGLES, max(MIN_TARGET_TRIANGLES, target_triangles)))
    mesh = load_model(data)
    if len(mesh.faces) > target:
        vertices, faces = fast_simplification.simplify(
            np.asarray(mesh.vertices, dtype=np.float64),
            np.asarray(mesh.faces, dtype=np.int64),
            target_count=target,
        )
        mesh = trimesh.Trimesh(vertices, faces, process=True)
        if len(mesh.faces) == 0:
            raise ValueError("The mesh collapsed while simplifying.")
    return mesh.export(file_type="stl"), int(len(mesh.faces))
