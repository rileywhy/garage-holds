"""STL Lab: screw and bolt holes in any hold, from its STL.

The page (src/features/stl-lab) lays the hold's back on the wall plane, as
the parametric labs build theirs. Its holes are placed by hand, in the same
editor the other labs use, or fitted here (automatic_holes). Either way they
ride in the same short text and are drilled by the same code
(tools/custom_mounting.py), so a hole behaves the same here as in every
other lab. What this module adds is taking in a mesh someone else made:
reading it, and turning it into one closed solid or saying why not.

A mesh crosses the wire packed and deflated, both ways, because Vercel caps
a request and a response at 4.5 MB and an STL repeats every corner. Little
endian, before deflating:

    uint32 vertices, uint32 triangles, uint32 length of the settings
    the settings, as JSON padded with spaces to a multiple of four
    float32 x, y, z per vertex
    uint32 a, b, c per triangle

src/features/stl-lab/mesh-codec.ts is the other end.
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
from tools.hold_mounting import (
    BACK_SLICE,
    Hole,
    _inside,
    _room,
    automatic_seat,
    back_centre,
    closed_mesh,
    seat_floors,
)

MAX_BODY = 4_300_000
MAX_TRIANGLES = 500_000
MAX_SETTINGS = 4096
HEADER = struct.Struct("<III")
# Room for the most triangles there may be, with a vertex to every corner.
MAX_UNPACKED = HEADER.size + MAX_SETTINGS + MAX_TRIANGLES * (36 + 12)

# How many holes the automatic layout will fit: [bolts, screws], or "best" to
# let it choose from the hold's size.
AUTO = "auto"
BEST = "best"
MAX_AUTO_BOLTS = 4
MAX_AUTO_SCREWS = 6
# A hold this long (mm) is given two bolts and two screws; a shorter one a
# bolt and the screw that stops it turning.
LONG = 180.0
# How far along the hold, as a share of half its length, the outermost of a
# row of holes sits.
ROW_REACH = {1: 0.0, 2: 0.6, 3: 0.7, 4: 0.75}

# A closed space inside a hold smaller than this, in mm³, is not worth keeping.
BUBBLE = 100.0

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
    """The hardware sizes, held to the sliders' ranges, and either the holes
    placed by hand (a list) or the counts to fit (a pair, or BEST)."""
    unknown = settings.keys() - {custom_mounting.KEY, AUTO, *hardware.CONTROLS}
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
    p = SimpleNamespace(**sizes)
    if settings.get(AUTO) is not None:
        return p, _counts(settings[AUTO])
    holes = custom_mounting.holes_for(p, settings.get(custom_mounting.KEY, ""))
    if not holes:
        raise ValueError("Place at least one hole.")
    return p, holes


def _counts(auto):
    if auto == BEST:
        return BEST
    if (
        not isinstance(auto, list)
        or len(auto) != 2
        or any(isinstance(n, bool) or not isinstance(n, int) for n in auto)
    ):
        raise ValueError("Say how many bolts and screws to fit.")
    bolts, screws = auto
    if not (0 <= bolts <= MAX_AUTO_BOLTS and 0 <= screws <= MAX_AUTO_SCREWS):
        raise ValueError(
            f"Fit at most {MAX_AUTO_BOLTS} bolts and {MAX_AUTO_SCREWS} screws."
        )
    if not bolts + screws:
        raise ValueError("Fit at least one hole.")
    return bolts, screws


def automatic_holes(p, solid, counts) -> list[Hole]:
    """Bolts spread along the hold, and screws as far from them and from
    each other as they fit, all at one depth: the highest, from the labs'
    own automatic seat down to their floors, that every recess fits inside
    the hold at. ValueError when that many do not fit."""
    points, centre, along, reach = _places(solid)
    choices = [counts]
    if counts == BEST:
        long = reach[1] - reach[0] >= LONG
        choices = [(2, 2)] * long + [(1, 1), (0, 2), (0, 1)]
    top = float(np.array(solid.bounding_box())[5])
    target = automatic_seat(top)
    least = seat_floors(target)[-1]
    # Fitted seats share slices of the one solid.
    sections = {}
    for bolts, screws in choices:
        for seat in np.arange(max(least, target), least - 0.1, -0.5):
            holes = _layout(
                p, solid, float(seat), bolts, screws, points, centre, along, reach, sections
            )
            if holes:
                return holes
    if counts == BEST:
        raise ValueError(
            "No screw or bolt fits inside this hold. Try smaller hardware, or place the holes by hand."
        )
    raise ValueError(
        f"{_words(*counts)} will not fit inside this hold. Try fewer or smaller ones, or place them by hand."
    )


def _words(bolts, screws):
    parts = [
        f"{n} {word}{'' if n == 1 else 's'}"
        for n, word in ((bolts, "bolt"), (screws, "screw"))
        if n
    ]
    return " and ".join(parts)


def _places(solid):
    """Points across the hold's back to try, its centre, the direction it
    runs in, and how far it reaches either way of the centre along that."""
    low, high = np.array(solid.bounding_box()).reshape(2, 3)[:, :2]
    centre = back_centre(solid)
    xs = np.unique(np.append(np.linspace(low[0], high[0], 61), centre[0]))
    ys = np.unique(np.append(np.linspace(low[1], high[1], 61), centre[1]))
    xx, yy = np.meshgrid(xs, ys)
    points = np.column_stack((xx.ravel(), yy.ravel()))
    points = points[_inside(points, solid.slice(BACK_SLICE).to_polygons())]
    if len(points) < 3:
        raise ValueError(
            "This hold has no flat back on the wall to drill from. Turn it until its back faces down."
        )
    spread, axes = np.linalg.eigh(np.cov((points - centre).T))
    along = axes[:, 1]
    # Near enough round, or near enough straight: keep the row level or
    # plumb instead of a few degrees off.
    if spread[1] < 1.3 * spread[0]:
        along = np.array([1.0, 0.0])
    for axis in np.eye(2):
        if abs(along @ axis) > math.cos(math.radians(10)):
            along = axis
    if along[0] < -1e-9:
        along = -along
    t = (points - centre) @ along
    return points, centre, along, (float(t.min()), float(t.max()))


def _layout(p, solid, seat, bolts, screws, points, centre, along, reach, sections):
    def room(bolt):
        shank, head = (
            (p.bolt_diameter, p.bolt_head_diameter)
            if bolt
            else (p.shank_diameter, p.head_diameter)
        )
        contours = _room(solid, shank, head, seat, bolt, sections=sections)
        return points[_inside(points, contours)] if contours else points[:0]

    holes = []

    def place(bolt, spot):
        x, y = map(float, spot)
        holes.append(
            Hole(x, y, p.bolt_diameter, p.bolt_head_diameter, seat, True)
            if bolt
            else Hole(x, y, p.shank_diameter, p.head_diameter, seat, False)
        )

    def clear(spots, bolt):
        """The distance from each spot to the nearest hole's recess, and
        the spots that leave 3 mm between the two."""
        head = p.bolt_head_diameter if bolt else p.head_diameter
        gaps = np.full(len(spots), np.inf)
        for hole in holes:
            away = np.hypot(spots[:, 0] - hole.x, spots[:, 1] - hole.y)
            gaps = np.minimum(gaps, away - (hole.head + head) / 2)
        return gaps, gaps >= 3

    def row(bolt, count, spots):
        share = ROW_REACH[count]
        for t in np.linspace(share * reach[0], share * reach[1], count):
            _, free = clear(spots, bolt)
            if not free.any():
                return False
            aim = centre + t * along
            left = spots[free]
            place(bolt, left[np.argmin(np.sum((left - aim) ** 2, axis=1))])
        return True

    if bolts and not row(True, bolts, room(True)):
        return []
    if screws:
        spots = room(False)
        # Screws on their own start as a pair along the hold; past that,
        # and beside bolts, each goes where it is furthest from the rest.
        first = min(screws, 2) if not bolts else 0
        if first and not row(False, first, spots):
            return []
        for _ in range(screws - first):
            gaps, free = clear(spots, False)
            if not free.any():
                return []
            # Between equally far spots, the lower one, then the right one.
            score = gaps - 0.02 * spots[:, 1] + 0.01 * spots[:, 0]
            place(False, spots[np.argmax(np.where(free, score, -np.inf))])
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
    # Shapes pushed into each other in CAD and never joined become one. A
    # shell facing in is the wall of a hollow when it is inside the rest,
    # and otherwise a shape saved inside out. A scan's bubbles are
    # filled, and crumbs beside the hold left out.
    parts = solid.decompose()
    if len(parts) > 1:
        bodies = [part for part in parts if part.volume() > 0]
        solid = manifold.Manifold.batch_boolean(bodies, manifold.OpType.Add)
        hollows = []
        for part in parts:
            if part.volume() > -BUBBLE:
                continue
            shell = part.to_mesh()
            shape = _manifold(shell.vert_properties[:, :3], shell.tri_verts[:, ::-1])
            if (shape - solid).volume() < 1e-3 * shape.volume():
                hollows.append(shape)
            else:
                solid += shape
        solid = custom_mounting.without_crumbs(solid)
        count = custom_mounting.pieces(solid)
        if count != 1:
            raise ValueError(
                f"This STL holds {count} separate parts. Open one hold at a time."
            )
        for shape in hollows:
            solid -= shape
    return closed_mesh(solid, NOT_CLOSED)


def drill(body: bytes) -> bytes:
    """A packed hold and its settings in; out, the drilled hold with the
    holes it was given or fitted, and any notes on them."""
    vertices, faces, settings = unpack(body)
    p, holes = parse_settings(settings)
    whole = closed_body(vertices, faces)
    if not isinstance(holes, list):
        fitted = automatic_holes(p, custom_mounting._solid(whole), holes)
        # Drilled from the text the page gets, to the tenth of a millimetre,
        # so taking the same holes over by hand changes nothing.
        settings[custom_mounting.KEY] = custom_mounting.format_holes(
            (h.bolt, h.x, h.y, h.seat) for h in fitted
        )
        holes = custom_mounting.holes_for(p, settings[custom_mounting.KEY])
    mesh, notes = custom_mounting.drill_custom(whole, holes)
    text = custom_mounting.format_holes(
        custom_mounting.parse(settings[custom_mounting.KEY])
    )
    packed = pack(mesh.vertices, mesh.faces, dict(notes=notes, holes=text))
    if len(packed) > MAX_BODY:
        raise ValueError(
            "This hold is too detailed to send back. Simplify it in your slicer to about 300,000 triangles."
        )
    return packed
