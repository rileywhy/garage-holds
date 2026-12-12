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

from tools.hold_mounting import MANUAL_MIN_SEAT, Hole, closed_mesh, drill

KEY = "custom_holes"
MAX_HOLES = 12
REACH = 400.0  # mm either way of the hold's origin
MAX_SEAT = 150.0
MIN_SEAT = MANUAL_MIN_SEAT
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


def parse(text) -> list[tuple[bool, float, float, float]]:
    """(bolt, x, y, seat) per hole, or ValueError in words."""
    if text is None or text == "":
        return []
    if not isinstance(text, str):
        raise ValueError("Custom holes must be text.")
    holes = []
    for number, item in enumerate(filter(None, text.split(";")), 1):
        fields = item.split(",")
        if len(fields) != 4 or fields[0] not in ("s", "b"):
            raise ValueError(
                f"Custom hole {number} must be a kind (s or b), x, y and depth."
            )
        try:
            x, y, seat = (float(value) for value in fields[1:])
        except ValueError:
            raise ValueError(f"Custom hole {number} must use numbers.") from None
        if not all(map(math.isfinite, (x, y, seat))):
            raise ValueError(f"Custom hole {number} must use finite numbers.")
        if abs(x) > REACH or abs(y) > REACH:
            raise ValueError(f"Custom hole {number} is too far from the hold.")
        if not 0 <= seat <= MAX_SEAT:
            raise ValueError(
                f"Custom hole {number}'s depth must be between 0 and {MAX_SEAT:g} mm."
            )
        holes.append((fields[0] == "b", x, y, max(seat, MIN_SEAT)))
    if len(holes) > MAX_HOLES:
        raise ValueError(f"Use at most {MAX_HOLES} custom holes.")
    return holes


def format_holes(holes) -> str:
    def number(value):
        # To the tenth of a millimetre, and never "-0".
        return f"{round(float(value), 1) + 0.0:g}"

    return ";".join(
        f"{'b' if bolt else 's'},{number(x)},{number(y)},{number(seat)}"
        for bolt, x, y, seat in holes
    )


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


def holes_for(p, spec: str) -> list[Hole]:
    return [
        Hole(
            x,
            y,
            p.bolt_diameter if bolt else p.shank_diameter,
            p.bolt_head_diameter if bolt else p.head_diameter,
            seat,
            bolt,
        )
        for bolt, x, y, seat in parse(spec)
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
        fit = _fit(solid, hole)
        if fit == "deep":
            notes.append(
                f"hole {number} is deeper than the hold is thick there, so its head has nothing to sit on"
            )
        elif fit == "side":
            notes.append(f"hole {number}'s recess breaks out of the side")
        for other_number, other in enumerate(holes[: number - 1], 1):
            gap = math.dist((hole.x, hole.y), (other.x, other.y))
            if gap < (hole.head + other.head) / 2:
                notes.append(f"holes {other_number} and {number} overlap")
    top = float(mesh.bounds[1, 2])
    drilled = drill(solid, holes, top)
    if len(drilled.decompose()) != 1:
        raise ValueError(
            "The custom holes cut the hold into pieces. Move them apart or onto thicker plastic."
        )
    return closed_mesh(drilled, "The custom holes left an open mesh."), notes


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
