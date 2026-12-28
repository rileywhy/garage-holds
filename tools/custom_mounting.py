"""Custom mounting: holes the maker places by hand, in every parametric lab.

A design normally fits its own bolt and screws. With custom_holes set, the
lab builds the hold without them and drills exactly the holes listed, each
where it was put and to its own depth. The setting is one short string so
it rides in a shared link and a saved design like any other value:

    s,-40.5,8,6;b,0,-10,12

Holes are separated by semicolons; each is its kind (s for a countersunk
screw, b for a bolt with a flat counterbore), then x and y on the wall and
the seat, all in mm. x and y are in the preview's own frame (the frame the
automatic holes are reported in), and the seat is how far off the wall the
recess starts, as the Seat depth slider measures it.

A screw may lean, like a pocket hole: two more numbers give its angle off
straight out from the wall (MIN_ANGLE to MAX_ANGLE degrees) and which way its head
tips on the wall (degrees: 0 down, the default, 90 right, 180 up, 270
left). It still starts at x, y on the wall, its seat is measured along the
screw, and its head pocket runs on along the screw until it leaves the
hold. A straight hole keeps its four values, so older links read the same:

    s,0,-20,8,30      (leans 30 degrees, head down)
    s,12,0,8,20,90    (leans 20 degrees, head to the right)

A bolt always goes straight into its T-nut.

A hole only has to come out through the flat back. Anything else is the
maker's call, so a recess that breaks out of the side, one set deeper than
the hold is thick there, or one that crowds another hole is built and
noted rather than refused. A hole that would leave the hold in pieces is
refused. A depth under MIN_SEAT (the floor a hand-set seat may come down
to anywhere else) is raised to it: with less, the head has nothing under it
to pull against.
"""

import math
from dataclasses import replace

import manifold3d as manifold
import numpy as np
import trimesh

from tools.hold_mounting import (
    MANUAL_MIN_SEAT,
    Hole,
    _onto,
    closed_mesh,
    drill,
    hole_axis,
)

KEY = "custom_holes"
MAX_HOLES = 12
REACH = 400.0  # mm either way of the hold's origin
MAX_SEAT = 150.0
MIN_SEAT = MANUAL_MIN_SEAT
# A leaning screw leans at least MIN_ANGLE: less gains nothing over a
# straight one, and the STL Lab finds a lean in an opened file by how oval
# its opening is, which is too slight to read below that.
MIN_ANGLE = 10.0
MAX_ANGLE = 45.0
# How far (mm) a surface may move to get rid of slivers a cut leaves.
SPECK = 0.002
# A loose bit smaller than this, in mm³, prints as nothing or as a blob: it is
# left out rather than counted as a part of the hold.
CRUMB = 1.0
# The tiny inset that keeps a check off the exact edge of a slice.
BACK = 0.5


def schema(document: dict) -> dict:
    """A lab's schema with custom_holes among its defaults (empty: off),
    so links, presets and saved designs carry it like any other setting."""
    defaults = dict(document["defaults"]) | {KEY: ""}
    presets = {
        name: dict(values) | {KEY: ""}
        for name, values in document.get("presets", {}).items()
    }
    return document | dict(defaults=defaults, presets=presets)


def split(values):
    """The settings without custom_holes, for the lab's own parser, and the
    holes, normalised to their canonical text ("" when there are none)."""
    if not isinstance(values, dict):
        return values, ""
    rest = {key: value for key, value in values.items() if key != KEY}
    return rest, format_holes(parse(values.get(KEY, "")))


def parse(text) -> list[tuple[bool, float, float, float, float, float]]:
    """(bolt, x, y, seat, angle, lean) per hole, or ValueError in words."""
    if text is None or text == "":
        return []
    if not isinstance(text, str):
        raise ValueError("Custom holes must be text.")
    holes = []
    for number, item in enumerate(filter(None, text.split(";")), 1):
        fields = item.split(",")
        if not 4 <= len(fields) <= 6 or fields[0] not in ("s", "b"):
            raise ValueError(
                f"Custom hole {number} must be a kind (s or b), x, y and depth."
            )
        try:
            x, y, seat, *tilt = (float(value) for value in fields[1:])
        except ValueError:
            raise ValueError(f"Custom hole {number} must use numbers.") from None
        angle, lean = (tilt + [0.0, 0.0])[:2]
        if not all(map(math.isfinite, (x, y, seat, angle, lean))):
            raise ValueError(f"Custom hole {number} must use finite numbers.")
        if abs(x) > REACH or abs(y) > REACH:
            raise ValueError(f"Custom hole {number} is too far from the hold.")
        if not 0 <= seat <= MAX_SEAT:
            raise ValueError(
                f"Custom hole {number}'s depth must be between 0 and {MAX_SEAT:g} mm."
            )
        if angle and not MIN_ANGLE <= angle <= MAX_ANGLE:
            raise ValueError(
                f"Custom hole {number}'s angle must be 0 (straight) or"
                f" {MIN_ANGLE:g} to {MAX_ANGLE:g} degrees."
            )
        bolt = fields[0] == "b"
        if bolt and angle:
            raise ValueError(
                f"Custom hole {number} is a bolt, which goes in straight: set its angle to 0."
            )
        lean = lean % 360 if angle else 0.0
        holes.append((bolt, x, y, max(seat, MIN_SEAT), angle, lean + 0.0))
    if len(holes) > MAX_HOLES:
        raise ValueError(f"Use at most {MAX_HOLES} custom holes.")
    return holes


def format_holes(holes) -> str:
    def number(value):
        # To the tenth of a millimetre, and never "-0".
        return f"{round(float(value), 1) + 0.0:g}"

    def text(bolt, x, y, seat, angle=0.0, lean=0.0):
        fields = ["b" if bolt else "s", number(x), number(y), number(seat)]
        if number(angle) != "0":
            fields.append(number(angle))
            lean = number(round(float(lean), 1) % 360)
            if lean != "0":
                fields.append(lean)
        return ",".join(fields)

    return ";".join(text(*hole) for hole in holes)


def _solid(mesh: trimesh.Trimesh) -> manifold.Manifold:
    return manifold.Manifold(
        manifold.Mesh(
            vert_properties=np.asarray(mesh.vertices, dtype=np.float32),
            tri_verts=np.asarray(mesh.faces, dtype=np.uint32),
        )
    )


def _inside(point, polygons) -> bool:
    x, y = point
    inside = False
    for contour in polygons:
        a = np.asarray(contour)
        for (ax, ay), (bx, by) in zip(a, np.roll(a, 1, axis=0)):
            if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
                inside = not inside
    return inside


def _fit(solid, hole: Hole):
    """None when the hole's shank and recess have plastic all round them, as
    the automatic fitting requires (with a thinner wall: 1 mm); "deep" when
    the hold is thinner there than the head's seat, so the head would sit
    in the air; "side" when the recess breaks out of the side."""
    cone = 0 if hole.bolt else (hole.head - hole.shank) / 2
    seated = hole.seat + cone + 0.5
    section = solid.slice(seated)
    if section.is_empty() or not _inside(
        (hole.x, hole.y), section.to_polygons()
    ):
        return "deep"
    for z, radius in (
        (BACK, hole.shank / 2 + 1),
        (hole.seat / 2, hole.shank / 2 + 1),
        (hole.seat + 0.5, hole.head / 2 + 1),
        (seated, hole.head / 2 + 1),
    ):
        room = solid.slice(z).offset(-radius, manifold.JoinType.Round, 2, 32)
        if not _inside((hole.x, hole.y), room.to_polygons()):
            return "side"
    return None


def _point_inside(solid, point) -> bool:
    section = solid.slice(float(point[2]))
    return not section.is_empty() and _inside(
        (float(point[0]), float(point[1])), section.to_polygons()
    )


def _fit_angled(solid, hole: Hole):
    """The same answers as _fit for a leaning screw, read along its axis:
    "deep" when the point just past the countersink is not in the hold;
    "side" when the shank or recess, 1 mm wider all round, pokes out of the
    hold anywhere off the wall."""
    axis = hole_axis(hole)
    cone = (hole.head - hole.shank) / 2
    wall = np.array([hole.x, hole.y, 0.0])
    if not _point_inside(solid, wall + axis * (hole.seat + cone + 0.5)):
        return "deep"
    sleeve = manifold.Manifold.cylinder(
        hole.seat + 1, hole.shank / 2 + 1, circular_segments=32
    ).translate((0, 0, -1))
    sleeve += manifold.Manifold.cylinder(
        cone + 0.5, hole.head / 2 + 1, circular_segments=32
    ).translate((0, 0, hole.seat))
    sleeve = sleeve.transform(_onto(axis, hole.x, hole.y))
    lo, hi = np.array(sleeve.bounding_box()).reshape(2, 3)
    above = manifold.Manifold.cube(
        (hi[0] - lo[0] + 2, hi[1] - lo[1] + 2, max(hi[2] - BACK, 0.1) + 1)
    ).translate((lo[0] - 1, lo[1] - 1, BACK))
    outside = (sleeve ^ above) - solid
    return "side" if outside.volume() > 0.5 else None


def _low_side(hole: Hole) -> float:
    """How far off the wall the bottom of a leaning screw's recess comes,
    on the side its head tips toward."""
    a = math.radians(hole.angle)
    return hole.seat * math.cos(a) - hole.head / 2 * math.sin(a)


def _apart(a: Hole, b: Hole) -> float:
    """The least distance between two holes' head pockets, or between where
    they meet the wall. For two straight holes both are the distance
    between them on the wall."""
    on_wall = math.dist((a.x, a.y), (b.x, b.y))
    if not (a.angle or b.angle):
        return on_wall
    reach = REACH * 2
    starts = [np.array([h.x, h.y, 0.0]) + hole_axis(h) * h.seat for h in (a, b)]
    ends = [s + hole_axis(h) * reach for s, h in zip(starts, (a, b))]
    return min(on_wall, _segments(starts[0], ends[0], starts[1], ends[1]))


def _segments(p1, q1, p2, q2) -> float:
    """The least distance between segments p1-q1 and p2-q2."""
    d1, d2, r = q1 - p1, q2 - p2, p1 - p2
    a, e, f = d1 @ d1, d2 @ d2, d2 @ r
    c, b = d1 @ r, d1 @ d2
    denominator = a * e - b * b
    s = np.clip((b * f - c * e) / denominator, 0, 1) if denominator > 1e-12 else 0.0
    t = (b * s + f) / e
    if t < 0:
        t, s = 0.0, np.clip(-c / a, 0, 1)
    elif t > 1:
        t, s = 1.0, np.clip((b - c) / a, 0, 1)
    return float(np.linalg.norm(p1 + d1 * s - (p2 + d2 * t)))


def holes_for(p, spec: str) -> list[Hole]:
    return [
        Hole(
            x,
            y,
            p.bolt_diameter if bolt else p.shank_diameter,
            p.bolt_head_diameter if bolt else p.head_diameter,
            seat,
            bolt,
            angle,
            lean,
        )
        for bolt, x, y, seat, angle, lean in parse(spec)
    ]


def drill_custom(mesh: trimesh.Trimesh, holes: list[Hole]):
    """The mesh with the holes drilled, and notes on any the maker may want
    to look at again. Refuses a hole off the back or one that splits the
    hold."""
    solid = _solid(mesh)
    if solid.status() != manifold.Error.NoError or solid.is_empty():
        raise ValueError("The hold could not form a closed solid for custom holes.")
    back = solid.slice(BACK).to_polygons()
    notes = []
    for number, hole in enumerate(holes, 1):
        if not _inside((hole.x, hole.y), back):
            raise ValueError(
                f"Custom hole {number} misses the hold: move it onto the flat back."
            )
        fit = _fit_angled(solid, hole) if hole.angle else _fit(solid, hole)
        if hole.angle and _low_side(hole) < MIN_SEAT:
            low = _low_side(hole)
            notes.append(
                f"hole {number}'s head recess cuts into the back on its low side; set it deeper"
                if low <= 0
                else f"hole {number}'s head sits only {low:.1f} mm off the wall on its low side; set it deeper"
            )
        if fit == "deep":
            notes.append(
                f"hole {number} is deeper than the hold is thick there, so its head has nothing to sit on"
            )
        elif fit == "side":
            notes.append(f"hole {number}'s recess breaks out of the side")
        for other_number, other in enumerate(holes[: number - 1], 1):
            if _apart(hole, other) < (hole.head + other.head) / 2:
                notes.append(f"holes {other_number} and {number} overlap")
    top = float(mesh.bounds[1, 2])
    drilled = without_crumbs(drill(solid, holes, top))
    if pieces(drilled) != 1:
        raise ValueError(
            "The custom holes cut the hold into pieces. Move them apart or onto thicker plastic."
        )
    return _for_a_file(drilled), notes


def pieces(solid) -> int:
    """How many separate bodies a solid is. The walls of a hollow inside one
    are a surface of their own too, facing in, and are not another body."""
    return sum(part.volume() > 0 for part in solid.decompose())


def without_crumbs(solid):
    """The solid without its loose bits too small to print: a speck a scan
    or a CAD program left beside the hold, a sliver a hole cut free. A solid
    that has none comes back as it was."""
    parts = solid.decompose()
    sizes = [abs(part.volume()) for part in parts]
    # Tiny next to the hold too, or a hold drawn in meters would be a crumb.
    crumb = min(CRUMB, max(sizes, default=0) / 1000)
    kept = [part for part, size in zip(parts, sizes) if size >= crumb]
    if len(kept) == len(parts):
        return solid
    vertices, faces, count = [], [], 0
    for part in kept:
        mesh = part.to_mesh()
        vertices.append(mesh.vert_properties[:, :3])
        faces.append(mesh.tri_verts + count)
        count += len(mesh.vert_properties)
    return manifold.Manifold(
        manifold.Mesh(
            vert_properties=np.vstack(vertices).astype(np.float32),
            tri_verts=np.vstack(faces).astype(np.uint32),
        )
    )


def _for_a_file(solid) -> trimesh.Trimesh:
    """The drilled solid as a mesh that is still closed once an STL has
    rounded it. A leaning cut can leave corners closer together than the
    file's numbers can tell apart: written out, they are one corner, and the
    triangles between them are pinched to nothing, which a slicer reads as a
    gap. Those corners are joined here and their triangles dropped."""
    message = "The custom holes left an open mesh."
    drilled = closed_mesh(solid, message)
    for attempt in (
        lambda: drilled,
        lambda: closed_mesh(solid.as_original().simplify(SPECK), message),
    ):
        mesh = _joined(attempt())
        if mesh.is_watertight and mesh.is_winding_consistent and mesh.volume > 0:
            return mesh
    # Closed as Manifold has it, with corners only a slicer's own repair
    # will join.
    return drilled


def _joined(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    # Adding zero makes -0 and 0 the same corner.
    points = np.asarray(mesh.vertices, dtype=np.float32) + 0.0
    corners, at = np.unique(points, axis=0, return_inverse=True)
    if len(corners) == len(points):
        return mesh
    faces = at.reshape(-1)[mesh.faces]
    a, b, c = faces.T
    return trimesh.Trimesh(
        corners, faces[(a != b) & (b != c) & (c != a)], process=False
    )


def _point(hole: Hole):
    return (float(hole.x), float(hole.y))


def _install(model, mesh, holes: list[Hole]):
    """Puts the drilled mesh and the holes on a lab's model (and the model
    it wraps, for the Jug Lab), whichever way that lab keeps them."""
    for target in (model, getattr(model, "_model", None)):
        if target is None:
            continue
        target.mesh = mesh
        if hasattr(target, "holes"):
            target.holes = list(holes)
        if hasattr(target, "screws"):
            target.screws = [_point(h) for h in holes if not h.bolt]
        if hasattr(target, "bolts"):
            target.bolts = [_point(h) for h in holes if h.bolt]


def build(engine_build, p, quality: str, spec: str):
    """The lab's own build, with custom holes in place of its automatic
    ones when spec lists any and holes are on. The model carries the
    notes, if any."""
    if not spec or not p.screws:
        return engine_build(p, quality)
    holes = holes_for(p, spec)
    model = engine_build(replace(p, screws=False), quality)
    mesh, notes = drill_custom(model.mesh, holes)
    _install(model, mesh, holes)
    model.custom_mounting = dict(spec=spec, notes=notes)
    return model


def report(preview: dict, model, spec: str) -> dict:
    """A preview with custom_holes back in its settings and design, and,
    when they were drilled, holes on and any notes on them. (The lab built
    with its own holes off, and reports that.)"""
    if not spec:
        return preview
    custom = getattr(model, "custom_mounting", None)
    extra = {KEY: spec} | ({"screws": True} if custom else {})
    preview = dict(preview)
    if isinstance(preview.get("parameters"), dict):
        preview["parameters"] = preview["parameters"] | extra
    design = preview.get("design")
    if isinstance(design, dict) and isinstance(design.get("parameters"), dict):
        preview["design"] = design | dict(parameters=design["parameters"] | extra)
    if custom:
        preview["mounting_notes"] = custom["notes"]
    return preview


def settings(parameters: dict, spec: str) -> dict:
    """A validate answer's settings, with the holes back in."""
    return parameters | {KEY: spec}
