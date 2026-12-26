"""Screw Lab: mounting holes in any hold, from its STL.

The page (src/features/screw-lab) lays the hold's back on the wall plane,
as the parametric labs build theirs, and the maker places the holes in the
same editor. The holes ride in the same short text and are drilled by the
same code (tools/custom_mounting.py), so a hole behaves the same here as in
every other lab. What this module adds is taking in a mesh someone else
made: reading it, and turning it into one closed solid or saying why not.

A mesh crosses the wire packed and deflated, both ways, because Vercel caps
a request and a response at 4.5 MB and an STL repeats every corner. Little
endian, before deflating:

    uint32 vertices, uint32 triangles, uint32 length of the settings
    the settings, as JSON padded with spaces to a multiple of four
    float32 x, y, z per vertex
    uint32 a, b, c per triangle

src/features/screw-lab/mesh-codec.ts is the other end.
"""

import json
import math
import struct
import zlib
from types import SimpleNamespace

import manifold3d as manifold
import numpy as np
import trimesh

from tools import custom_mounting
from tools import hold_hardware as hardware
from tools.hold_mounting import closed_mesh

MAX_BODY = 4_300_000
MAX_TRIANGLES = 500_000
MAX_SETTINGS = 4096
HEADER = struct.Struct("<III")
# Room for the most triangles there may be, with a vertex to every corner.
MAX_UNPACKED = HEADER.size + MAX_SETTINGS + MAX_TRIANGLES * (36 + 12)

NOT_CLOSED = (
    "This STL is not one closed shape, so holes cannot be cut into it. "
    "Repair it in your slicer or CAD, then open it again."
)


def pack(vertices, faces, settings: dict) -> bytes:
    text = json.dumps(settings, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    return zlib.compress(
        HEADER.pack(len(vertices), len(faces), len(text))
        + text
        + np.asarray(vertices, dtype="<f4").tobytes()
        + np.asarray(faces, dtype="<u4").tobytes(),
        6,
    )


def unpack(body: bytes):
    """(vertices, faces, settings), or ValueError in words."""
    try:
        reader = zlib.decompressobj()
        data = reader.decompress(body, MAX_UNPACKED)
    except zlib.error:
        raise ValueError("The hold did not arrive in one piece. Try again.") from None
    if reader.unconsumed_tail or not reader.eof:
        raise ValueError("The hold did not arrive in one piece. Try again.")
    if len(data) < HEADER.size:
        raise ValueError("The hold did not arrive in one piece. Try again.")
    vertices, faces, length = HEADER.unpack_from(data)
    if not 0 < faces <= MAX_TRIANGLES or not 0 < vertices <= faces * 3:
        raise ValueError(f"Use an STL of at most {MAX_TRIANGLES:,} triangles.")
    start = HEADER.size + length
    if length > MAX_SETTINGS or length % 4 or len(data) != start + 12 * (vertices + faces):
        raise ValueError("The hold did not arrive in one piece. Try again.")
    settings = json.loads(data[HEADER.size : start])
    if not isinstance(settings, dict):
        raise ValueError("Settings must be an object.")
    points = np.frombuffer(data, "<f4", vertices * 3, start).reshape(-1, 3)
    corners = np.frombuffer(data, "<u4", faces * 3, start + 12 * vertices).reshape(-1, 3)
    if not np.isfinite(points).all() or corners.max() >= vertices:
        raise ValueError("This STL has coordinates that cannot be read.")
    return points, corners, settings


def parse_settings(settings: dict):
    """The hardware sizes, held to the sliders' ranges, and the holes."""
    unknown = settings.keys() - {custom_mounting.KEY, *hardware.CONTROLS}
    if unknown:
        raise ValueError("Unknown settings: " + ", ".join(sorted(unknown)))
    sizes = {}
    for key, control in hardware.CONTROLS.items():
        value = settings.get(key, hardware.DEFAULTS[key])
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"{key} must be a number.")
        if not math.isfinite(value):
            raise ValueError(f"{key} must be a finite number.")
        sizes[key] = max(control["min"], min(control["max"], value))
    sizes["head_diameter"] = max(
        sizes["head_diameter"], sizes["shank_diameter"] + hardware.HEAD_OVER_SHANK
    )
    holes = custom_mounting.holes_for(
        SimpleNamespace(**sizes), settings.get(custom_mounting.KEY, "")
    )
    if not holes:
        raise ValueError("Place at least one hole.")
    return holes


def _manifold(vertices, faces) -> manifold.Manifold:
    mesh = manifold.Mesh(
        vert_properties=np.array(vertices, dtype=np.float32),
        tri_verts=np.array(faces, dtype=np.uint32),
    )
    solid = manifold.Manifold(mesh)
    if solid.status() != manifold.Error.NoError:
        # Corners a hair apart, as some programs export: join those along
        # open edges and look again.
        mesh.merge()
        solid = manifold.Manifold(mesh)
    return solid


def closed_body(vertices, faces) -> trimesh.Trimesh:
    """The mesh as one closed solid facing out, or ValueError in words."""
    solid = _manifold(vertices, faces)
    if solid.status() == manifold.Error.NoError and solid.volume() < 0:
        solid = _manifold(vertices, np.asarray(faces)[:, ::-1])
    if solid.status() != manifold.Error.NoError or solid.is_empty():
        raise ValueError(NOT_CLOSED)
    parts = solid.decompose()
    if len(parts) > 1:
        # Shapes pushed into each other in CAD and never joined.
        solid = manifold.Manifold.batch_boolean(parts, manifold.OpType.Add)
        parts = solid.decompose()
    if len(parts) != 1:
        raise ValueError(
            f"This STL holds {len(parts)} separate parts. Open one hold at a time."
        )
    return closed_mesh(solid, NOT_CLOSED)


def drill(body: bytes) -> bytes:
    """A packed hold and its settings in, the drilled hold and any notes
    on its holes out."""
    vertices, faces, settings = unpack(body)
    holes = parse_settings(settings)
    mesh, notes = custom_mounting.drill_custom(closed_body(vertices, faces), holes)
    packed = pack(mesh.vertices, mesh.faces, dict(notes=notes))
    if len(packed) > MAX_BODY:
        raise ValueError(
            "This hold is too detailed to send back. Simplify it in your slicer to about 300,000 triangles."
        )
    return packed
