"""Rounded profiles lofted into a crimp; exact Boolean screw cutters.

Coordinates: X across the hold, Y up the wall, Z out from the wall.
The mounting/print face stays on Z=0. No GUI, filesystem, or server state.
"""

import math

# Standalone GUI entry points also need the repository's shared hardware code.
import sys
import time
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path

import manifold3d as manifold
import numpy as np
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.hold_scale import restore_dimensions, scale_body
from tools.hold_mounting import (
    MANUAL_MIN_SEAT,
    Hole,
    _inside,
    assert_closed,
    closed_mesh,
    drill,
    first_fitting_row,
    fit_bolt_and_screw,
    screw_room,
    seat_floors,
)

if __package__:
    from .parameters import Parameters, parse_parameters, projection, seat_height
else:
    from parameters import Parameters, parse_parameters, projection, seat_height


@dataclass
class Model:
    mesh: trimesh.Trimesh
    profile: np.ndarray
    screws: list[tuple[float, float]]
    grip_inner: tuple[float, float]
    grip_outer: tuple[float, float]
    lip_radius: float
    seat_depth: float
    # The settings actually built, and the ones the generator changed to
    # make the shape work (see build): the exported design carries these.
    parameters: Parameters
    adjusted: dict = field(default_factory=dict)
    bolts: list[tuple[float, float]] = field(default_factory=list)
    screw_arc_limit: float | None = None
    seat_depth_limit: float | None = None
    screw_spacing_limit: float | None = None
    screw_spacing_minimum: float | None = None

    def preview(self) -> dict:
        return dict(
            material_grams=estimate_material(self.mesh),
            lip_radius=self.lip_radius,
            seat_depth=self.seat_depth,
            adjusted=self.adjusted,
            vertices=np.round(self.mesh.vertices, 5).tolist(),
            faces=self.mesh.faces.tolist(),
            profile=np.round(self.profile, 5).tolist(),
            screws=self.screws,
            bolts=self.bolts,
            screw_arc_limit=self.screw_arc_limit,
            seat_depth_limit=self.seat_depth_limit,
            control_limits={
                key: value
                for key, value in {
                    "screw_arc": self.screw_arc_limit,
                    "seat_depth": self.seat_depth_limit,
                    "screw_spacing": self.screw_spacing_limit,
                }.items()
                if value is not None
            },
            control_ranges={
                "screw_spacing": {
                    "min": self.screw_spacing_minimum,
                    "max": self.screw_spacing_limit,
                }
            }
            if self.screw_spacing_minimum is not None
            else {},
            grip_inner=self.grip_inner,
            grip_outer=self.grip_outer,
            dimensions=np.round(self.mesh.extents, 2).tolist(),
            volume_cm3=round(self.mesh.volume / 1000, 2),
            triangles=len(self.mesh.faces),
            # The outer span, first screw to last: the same quantity as the
            # screw_spacing setting, so the lab can show it on the slider.
            screw_spacing=round(self.screws[-1][0] - self.screws[0][0], 2)
            if len(self.screws) > 1
            else None,
            watertight=bool(self.mesh.is_watertight),
        )


def estimate_material(mesh: trimesh.Trimesh) -> list[int]:
    """Rough PETG mass: 1.6 mm solid shell plus 25–40% of the remaining core.

    Area × thickness is a first-order shell allowance, capped at solid volume
    for thin models. This is not slicing; no supports, brim or purge is included.
    PETG density: Prusament TDS, 1.27 g/cm³.
    """
    volume = float(mesh.volume)
    shell = min(volume, float(mesh.area) * 1.6)
    core = volume - shell
    return [round((shell + core * infill) / 1000 * 1.27) for infill in (0.25, 0.4)]


def _rounded_outline(
    points: np.ndarray, radii: list[float], segments: int
) -> tuple[np.ndarray, list[float]]:
    """Circular corner fillets and subdivided connecting lines, in Y/Z.

    Fillets that would overrun a side shrink to fit: each side keeps a sliver
    of straight line, shared in proportion by the two corners on it, so a
    big lip fillet can use nearly the whole grip face when the shelf fillet
    beside it is small. The radii actually used are returned.
    """
    count = len(points)
    incomings, outgoings, turns, wanted = [], [], [], []
    for index, point in enumerate(points):
        before, after = points[index - 1], points[(index + 1) % count]
        incoming, outgoing = point - before, after - point
        incoming = incoming / np.linalg.norm(incoming)
        outgoing = outgoing / np.linalg.norm(outgoing)
        turn = math.atan2(
            incoming[0] * outgoing[1] - incoming[1] * outgoing[0], incoming @ outgoing
        )
        incomings.append(incoming)
        outgoings.append(outgoing)
        turns.append(turn)
        wanted.append(
            0
            if radii[index] == 0 or abs(turn) < 1e-8
            else radii[index] * math.tan(abs(turn) / 2)
        )
    scale = [1.0] * count
    for index in range(count):
        following = (index + 1) % count
        room = 0.96 * np.linalg.norm(points[following] - points[index])
        total = wanted[index] + wanted[following]
        if total > room:
            scale[index] = min(scale[index], room / total)
            scale[following] = min(scale[following], room / total)
    starts, ends, arcs, used = [], [], [], []
    for index, point in enumerate(points):
        incoming, outgoing, turn = incomings[index], outgoings[index], turns[index]
        radius, distance = radii[index] * scale[index], wanted[index] * scale[index]
        if distance == 0:
            start = end = point
            arc = point[None, :]
        else:
            start, end = point - incoming * distance, point + outgoing * distance
            normal = np.array([-incoming[1], incoming[0]]) * np.sign(turn)
            center = start + normal * radius
            angle = math.atan2(*(start - center)[::-1])
            # A broad lip needs more samples than a small body fillet. Bound
            # angular steps as well as keeping the minimum sample count.
            arc_segments = max(
                segments, math.ceil(abs(turn) / (math.pi / (6 * segments)))
            )
            angles = angle + np.linspace(0, turn, arc_segments + 1)
            arc = center + radius * np.column_stack((np.cos(angles), np.sin(angles)))
        starts.append(start)
        ends.append(end)
        arcs.append(arc)
        used.append(radius)
    contour = []
    for index, arc in enumerate(arcs):
        contour.extend(arc)
        end, following = ends[index], starts[(index + 1) % count]
        if np.linalg.norm(end - following) > 1e-8:
            contour.extend(
                end + (following - end) * t
                for t in np.linspace(0, 1, segments + 1)[1:-1]
            )
    return np.asarray(contour), used


def cross_section(
    p: Parameters, segments: int = 12
) -> tuple[np.ndarray, tuple, tuple, float]:
    """The centre outline plus the grip corners and the lip radius that fit."""
    support = 6.0 * (p.size / 100)
    projection = p.edge_depth + support
    outer = (p.body_height / 2, projection)
    inner = (outer[0] - p.edge_depth * math.tan(math.radians(p.incut)), support)
    shelf_at_wall = inner[0] - support * math.tan(math.radians(p.incut))
    if shelf_at_wall <= -p.body_height / 2:
        raise ValueError(
            "This depth and incut fold the grip below the body. Increase body height, or reduce depth or incut."
        )
    points = np.array(
        [
            (-p.body_height / 2, 0),
            (-p.body_height * 0.34, projection * 0.53),
            outer,
            (shelf_at_wall, 0),
        ]
    )
    # One continuous shelf plane reaches the wall. The former bend/fillet at
    # the 6 mm root made a second raised edge behind a heavily rounded lip.
    profile, used = _rounded_outline(
        points, [0, p.body_rounding, p.lip_radius, 0], segments
    )
    # The lip rounds as far as the edge and body allow. A radius larger than
    # the grip face can hold is reported back rather than refused, so very
    # rounded, slopey edges are reachable from any starting point.
    return profile, inner, outer, round(used[2], 2)


def _end_center_y(p: Parameters) -> float:
    """Round each end towards the midpoint of the actual mounting face.

    With a deep incut, the shelf reaches the wall below Y=0. Collapsing the
    ends to the origin then pulls them above the shelf into pointed wings.
    The back-face midpoint stays inside the body for every valid profile.
    """
    return -projection(p) * math.tan(math.radians(p.incut)) / 2


def _loft(
    p: Parameters, quality: str, end_wrap: float = 0, arc_rise: float = 0
) -> tuple[trimesh.Trimesh, np.ndarray, tuple, tuple, float]:
    if quality not in {"preview", "export"}:
        raise ValueError("Unknown mesh quality.")
    segments, along = (6, 40) if quality == "preview" else (16, 100)
    profile, inner, outer, lip_radius = cross_section(p, segments)
    half, rounding = p.width / 2, p.end_rounding
    end_center = _end_center_y(p)
    core = half - rounding
    cap_angles = np.linspace(0, math.pi / 2, 2 * segments + 2)[1:-1]
    x_values = np.concatenate(
        (
            -core - rounding * np.sin(cap_angles[::-1]),
            np.linspace(-core, core, along + 1),
            core + rounding * np.sin(cap_angles),
        )
    )
    random = np.random.default_rng(p.seed)
    phase = random.uniform(0, 2 * math.pi, 2)
    frequency = random.uniform([2.5, 7], [6.5, 12])
    secondary = random.uniform(0.2, 0.6)
    # Fade out before the contact face/rounded lip, including extreme incuts.
    # Multiplicative depth changes keep the back flat at every character level.
    angle = math.radians(p.incut)
    below_grip = (outer[0] - profile[:, 0]) * math.cos(angle) + (
        profile[:, 1] - outer[1]
    ) * math.sin(angle)
    weight = np.clip((below_grip - 2 * p.lip_radius) / (p.body_height * 0.3), 0, 1)
    weight *= np.sin(np.pi * np.clip(profile[:, 1] / projection(p), 0, 1))
    rings = []
    for x in x_values:
        u = x / half
        cap = math.sqrt(max(0, 1 - (max(0, abs(x) - core) / rounding) ** 2))
        yz = profile.copy()
        yz[:, 0] = end_center + (yz[:, 0] - end_center) * cap
        yz[:, 1] *= cap * (1 - p.taper / 100 * u)
        yz[:, 0] += p.bow * (1 - u * u)
        # Seeds vary the number, position and balance of broad body folds.
        fold = (
            math.sin(frequency[0] * u + phase[0])
            + secondary * math.sin(frequency[1] * u + phase[1])
        ) / (1 + secondary)
        # Recessed folds are shallower than raised ones, retaining body depth
        # for screw seats even with strong character.
        strength = 0.3 if fold >= 0 else 0.15
        yz[:, 1] *= 1 + p.character * strength * fold * weight
        # Sweep the entire grip toward the board without squeezing or
        # changing its incut. The wall cuts the curved body at its ends.
        yz[:, 1] *= 1 + arc_rise * (1 - u * u) / max(profile[:, 1])
        yz[:, 1] -= end_wrap * projection(p) * u * u
        rings.append(np.column_stack((np.full(len(profile), x), yz)))
    tip_z = -end_wrap * projection(p)
    vertices = np.vstack(
        ([[-half, end_center, tip_z]], *rings, [[half, end_center, tip_z]])
    )
    count, ring_count = len(profile), len(rings)
    # Each column j: a triangle at the first tip, two for every pair of
    # rings, then one at the last tip.
    j = np.arange(count)
    after = (j + 1) % count
    a = 1 + np.arange(ring_count - 1)[None, :] * count + j[:, None]
    b = 1 + np.arange(ring_count - 1)[None, :] * count + after[:, None]
    walls = np.stack((a, b, b + count, a, b + count, a + count), axis=-1)
    last = 1 + (ring_count - 1) * count
    faces = np.hstack(
        (
            np.column_stack((np.zeros(count, dtype=int), 1 + after, 1 + j)),
            walls.reshape(count, -1),
            np.column_stack(
                (last + j, last + after, np.full(count, len(vertices) - 1))
            ),
        )
    ).reshape(-1, 3)
    mesh = trimesh.Trimesh(vertices, faces, process=True)
    if mesh.volume < 0:
        mesh.invert()
    if end_wrap:
        # Plane trim makes a broad, coplanar mounting face rather than a
        # collapsed pole or a separately added foot.
        # Read back as is (see closed_mesh): where the centre ring touches
        # the plane, merging nearly coincident vertices joins edges in threes.
        solid = _solid(mesh).trim_by_plane((0, 0, 1), 0)
        result = solid.to_mesh()
        mesh = trimesh.Trimesh(
            result.vert_properties[:, :3], result.tri_verts, process=False
        )
    # The displayed section must include the same bow and seeded folds as
    # the centre ring of the mesh, rather than showing its unmodified profile.
    profile = rings[len(rings) // 2][:, 1:]
    return (
        mesh,
        profile,
        (inner[0] + p.bow, inner[1]),
        (outer[0] + p.bow, outer[1]),
        lip_radius,
    )


def _solid(mesh: trimesh.Trimesh) -> manifold.Manifold:
    solid = manifold.Manifold(
        manifold.Mesh(
            vert_properties=np.asarray(mesh.vertices, dtype=np.float32),
            tri_verts=np.asarray(mesh.faces, dtype=np.uint32),
        )
    )
    if solid.status() != manifold.Error.NoError or solid.is_empty():
        raise ValueError(
            "The shape could not form a closed solid. Try less extreme shape settings."
        )
    return solid


# Body height grows by this much per attempt when the screws need room,
# by at most BODY_GROWTH before the seat is allowed to drop further.
BODY_STEP = 3.0
BODY_GROWTH = 30.0
BODY_MAX = 150.0


# The least height of flat back a hold keeps against the wall, so a steep
# incut still mounts on a real face rather than a sliver. The screw check
# grows the body further when the shanks need more.
MIN_BACK_FACE = 15.0


def minimum_body_height(p: Parameters) -> float:
    """The least body height that keeps a MIN_BACK_FACE tall back below
    where the shelf meets the wall, for this depth and incut."""
    if p.incut <= 0:
        return 0.0
    # The shelf runs on to the wall, 6 mm behind the inner grip corner.
    return math.ceil(
        projection(p) * math.tan(math.radians(p.incut)) + MIN_BACK_FACE
    )


class _NoRoomForScrews(ValueError):
    pass


class HardwareDoesNotFit(ValueError):
    """No seat, body or row takes the hardware asked for."""


# The screw fit searches seats, body heights and rows. A few in-range
# shapes used to run past Vercel's 30 s function limit; the search now
# gives up in words well inside it, leaving time for the mesh itself.
FIT_BUDGET_S = 15.0
TOO_SLOW = (
    "Fitting the screws is taking too long for this shape. Use fewer screw "
    "holes, a smaller head recess or a less extreme body, or turn holes off."
)


def _check_deadline(deadline: float | None) -> None:
    if deadline is not None and time.monotonic() > deadline:
        raise ValueError(TOO_SLOW)


# The Jug Lab sizes its body once, test-fitting the hardware at the seat it
# has always used there, so the seat rule (RIL-136) leaves every jug's
# outside, and the time it takes to find, as it was.
JUG_BODY_SEAT = 12.0
# A jug's screw row keeps 2 mm of plastic beside each shank, as every other
# lab does, and 5 mm around each head recess. The back of a jug tapers in
# toward the wall, so a 5 mm shank margin there held the outer screws well
# below the wings, where they lever best against a pull (see build).
#
# These margins only decide whether a body takes the row, and so how tall it
# must be: changing them would change the outside of saved jugs. The holes
# are then drilled as high as JUG_LIFT_CLEARANCE lets them go. Its 2 mm
# around a head is still more than the 1.5 mm the other labs keep; the 5 mm
# held a wrapped jug's outer screws up to 10 mm lower.
JUG_ROW_CLEARANCE = (2.0, 5.0)
JUG_LIFT_CLEARANCE = (2.0, 2.0)


def automatic_seat(p: Parameters) -> float:
    """The automatic seat on this body, the Jug Lab's included (RIL-136)."""
    return seat_height(replace(p, auto_seat=True))


def build(
    p: Parameters,
    quality: str = "preview",
    *,
    end_wrap: float = 0,
    arc_rise: float = 0,
    jug: bool = False,
    screw_arc: float = 6.0,
    budget_s: float | None = FIT_BUDGET_S,
) -> Model:
    """Builds the shape, as _fit does. A hold with no room for its row at
    any seat or height gives up a screw at a time, down to two, and says so
    on the model, rather than being refused; all tries share budget_s."""
    deadline = time.monotonic() + budget_s if budget_s is not None else None
    asked = p.screw_count
    fixed = p.bolt_mount or not p.screws or not p.auto_spacing
    while True:
        try:
            model = _fit(
                p, quality, deadline,
                end_wrap=end_wrap, arc_rise=arc_rise, jug=jug, screw_arc=screw_arc,
            )
        except HardwareDoesNotFit:
            if fixed or p.screw_count <= 2:
                raise
            p = replace(p, screw_count=int(p.screw_count) - 1)
            continue
        if p.screw_count != asked:
            model.adjusted["screw_count"] = p.screw_count
        return model


def _fit(
    p: Parameters,
    quality: str,
    deadline: float | None,
    *,
    end_wrap: float,
    arc_rise: float,
    jug: bool,
    screw_arc: float,
) -> Model:
    """Builds the shape, growing the body height when that is what it takes:
    first to keep the shelf above the body, then until the screw recesses
    fit. The settings used come back on the model, with what changed. Past
    the deadline it fails in words."""
    p = parse_parameters(asdict(p), jug=jug or end_wrap > 0)
    original = p
    dimensions = ("width", "edge_depth", "body_height", "body_rounding", "end_rounding", "bow", "lip_radius")
    p = scale_body(p, dimensions)
    requested = p.body_height
    body_max = 300 if jug or end_wrap > 0 else BODY_MAX * (p.size / 100)
    start = max(p.body_height, min(body_max, minimum_body_height(p)))
    heights = np.arange(start, min(body_max, start + BODY_GROWTH) + 1e-9, BODY_STEP)
    if p.size != 100:
        heights = np.round(heights, 10)
    if jug:
        # Resolve the body from shape and hardware clearance once. Changing
        # a recess depth must never grow the outside of the hold.
        mounting_base = math.ceil(
            projection(p) * max(0, math.tan(math.radians(p.incut)))
            + max(MIN_BACK_FACE, p.shank_diameter + 16, p.bolt_head_diameter + 10)
        )
        start = max(start, mounting_base)
        # Complex arches can need more base than the center profile alone
        # predicts. Resolve that using a standard automatic mount, without
        # consulting the requested recess depth or screw span.
        reference = replace(p, auto_seat=True, auto_spacing=True)
        for height in np.arange(start, min(body_max, start + BODY_GROWTH) + 1e-9, BODY_STEP):
            reference = replace(reference, body_height=float(height))
            reference_mesh = _loft(reference, "preview", end_wrap, arc_rise)[0]
            if fit_bolt_and_screw(
                reference, _solid(reference_mesh), reference_mesh.bounds,
                JUG_BODY_SEAT, edge_clearance=5.0, floor=MANUAL_MIN_SEAT,
            ):
                start = float(height)
                break
        heights = np.array([start])
    # A taller body is preferred to a shallow seat: the seat may drop to
    # its floor first, and only once the body has grown as far as it will
    # may it go lower still, so unusually compact profiles stay printable.
    # A jug's row is fitted the same way whatever seat was asked for (a
    # manual seat only changes how deep its recesses are drilled), so it
    # keeps the automatic floors.
    floors = seat_floors(automatic_seat(p), auto=p.auto_seat or jug)
    if (
        not jug and p.screws and not p.bolt_mount and p.auto_seat
        and start == requested and floors[-1] <= p.seat_depth < floors[0]
    ):
        # Saved settings include the fitted body and seat. Starting another
        # 30 mm growth window at that body can shift a perfectly valid row.
        # Refit this body from the automatic target down, so a stale seat
        # from another design never forces a recess that no longer fits.
        try:
            saved = _build(p, quality, floors[-1], end_wrap, arc_rise, jug, screw_arc, deadline)
        except _NoRoomForScrews:
            pass
        else:
            if saved.parameters == p:
                return restore_dimensions(saved, original, dimensions)
    model = None
    # A later, lower floor revisits every height; the seats above the
    # earlier floor failed there already and are not tried again.
    tried: dict[float, float] = {}
    for floor in floors:
        for height in heights:
            _check_deadline(deadline)
            p = replace(p, body_height=float(height))
            try:
                model = _build(
                    p, quality, floor, end_wrap, arc_rise, jug, screw_arc, deadline,
                    tried.get(float(height)),
                )
                break
            except _NoRoomForScrews:
                tried[float(height)] = floor
                continue
        if model:
            break
    if model is None and jug and p.auto_spacing:
        # A jug too small for its row at a proper seat: first the row closes
        # up on the body as it is, and only then does the body grow.
        for floor in floors:
            try:
                model = _build(
                    p, quality, floor, end_wrap, arc_rise, jug, screw_arc,
                    deadline, narrow=True,
                )
                break
            except _NoRoomForScrews:
                continue
    if model is None and jug:
        model, p = _grown_jug(
            p, quality, start, body_max, end_wrap, arc_rise, screw_arc, deadline
        )
    if model is None:
        raise HardwareDoesNotFit(
            "The screw recess does not fit inside this body. Use fewer holes or smaller recesses, lower the seat, adjust the span, widen or deepen the body, or turn holes off."
        )
    if p.body_height != requested:
        model.adjusted["body_height"] = p.body_height
    # A manual seat that had to come down (to the body's limit, or to keep
    # the recesses inside the body) is reported like any other change.
    if not p.auto_seat and model.seat_depth < p.seat_depth - 1e-9:
        model.adjusted["seat_depth"] = model.seat_depth
    # So is a manual span the fit had to change.
    if not p.auto_spacing and not math.isclose(
        model.parameters.screw_spacing, p.screw_spacing
    ):
        model.adjusted["screw_spacing"] = model.parameters.screw_spacing
    return restore_dimensions(model, original, dimensions)


def _grown_jug(p, quality, start, body_max, end_wrap, arc_rise, screw_arc, deadline):
    """A jug whose screw row does not fit at its resolved height, on a
    taller body: the model and the settings it was built from, or no model.

    A small jug with a deep trough can have too little back for its row
    even closed up, so material is added below the grip, as the other labs
    add it. The height is found with an automatic
    seat and span, so a requested recess depth or span still never changes
    the outside of the hold, and a taller body is preferred to a seat below
    its floor."""
    reference = replace(p, auto_seat=True, auto_spacing=True)
    heights = np.arange(
        start + BODY_STEP, min(body_max, start + BODY_GROWTH) + 1e-9, BODY_STEP
    )
    for floor in seat_floors(automatic_seat(reference)):
        for height in heights:
            _check_deadline(deadline)
            try:
                fitted = _build(
                    replace(reference, body_height=float(height)), "preview",
                    floor, end_wrap, arc_rise, True, screw_arc, deadline,
                    narrow=True,
                )
            except _NoRoomForScrews:
                continue
            p = replace(p, body_height=float(height))
            if p.auto_seat and p.auto_spacing and quality == "preview":
                return fitted, p
            # Mounting is resolved on the preview mesh at both qualities, so
            # an automatic export fits here as its preview did. A requested
            # seat or span that does not fit is refused at this height, in
            # preview and export alike: it may not grow the hold further.
            try:
                return _build(
                    p, quality, floor, end_wrap, arc_rise, True, screw_arc,
                    deadline, narrow=p.auto_spacing,
                ), p
            except _NoRoomForScrews:
                return None, p
    return None, p


def _mounting_body(p: Parameters, end_wrap: float, arc_rise: float):
    """The preview mesh and solid an export resolves its mounting on."""
    mesh = _loft(p, "preview", end_wrap, arc_rise)[0]
    return mesh, _solid(mesh)


def _build(
    p: Parameters,
    quality: str,
    seat_floor: float,
    end_wrap: float = 0,
    arc_rise: float = 0,
    jug: bool = False,
    screw_arc: float = 6.0,
    deadline: float | None = None,
    tried_down_to: float | None = None,
    narrow: bool = False,
) -> Model:
    mesh, profile, inner, outer, lip_radius = _loft(p, quality, end_wrap, arc_rise)
    solid = _solid(mesh)
    if mesh.bounds[0, 2] < -1e-6:
        raise ValueError(
            "Body character crosses the flat back. Reduce body character or taper, or deepen the edge."
        )
    screws = []
    bolts = []
    arc_limit = None
    spacing_limit = None
    spacing_minimum = (
        (p.screw_count - 1) * (p.head_diameter + 1.5)
        if p.screws and not p.bolt_mount
        else None
    )
    # Mounting is resolved on the preview mesh at both qualities, so an
    # export drills the holes its preview showed: a finer rounded end or lip
    # must not shift the seat limit or the span, and an export must never be
    # refused for screws its preview fitted.
    mounting_mesh, mounting_solid = (
        (mesh, solid)
        if quality == "preview" or not p.screws
        else _mounting_body(p, end_wrap, arc_rise)
    )
    seat_limit = (
        max(0.5, float(mounting_mesh.bounds[1, 2]) - p.head_diameter)
        if p.screws
        else None
    )
    seat = automatic_seat(p) if p.auto_seat else seat_height(p)
    # With mounting holes off there is no limit to clamp to; the seat slider
    # may still have turned auto_seat off before the holes were removed.
    if not p.auto_seat and seat_limit is not None:
        seat = min(seat, seat_limit)
    if p.screws and p.bolt_mount:
        holes = fit_bolt_and_screw(
            p, mounting_solid, mounting_mesh.bounds, seat,
            edge_clearance=5.0 if jug else None,
            enclose_requested=not jug,
            layout_target=(
                min(automatic_seat(p), seat_limit)
                if not p.auto_seat
                else None
            ),
            floor=seat_floors(automatic_seat(p), auto=p.auto_seat)[-1],
        )
        if not holes:
            raise _NoRoomForScrews()
        seat = holes[0].seat
        # The design carries the seat actually drilled, as the screw branch
        # does, so the slider and a reopened file show the real recess.
        p = replace(p, seat_depth=seat)
        bolts = [(h.x, h.y) for h in holes if h.bolt]
        screws = [(h.x, h.y) for h in holes if not h.bolt]
        solid = drill(solid, holes, float(mesh.bounds[1, 2]))
    elif p.screws:
        requested_seat = seat
        if jug or not p.auto_seat:
            seat = min(automatic_seat(p), seat_limit)
        mounting_width = float(mounting_mesh.extents[0])
        maximum_span = math.floor(min(mounting_width, 360.0 if jug else 260.0))
        minimum_span = max(0.0, (p.screw_count - 1) * (p.head_diameter + 1.5))
        # Search broadly in 8 mm increments, then refine the first fitting
        # interval to the slider's 1 mm precision.
        limit_spans = np.unique(
            np.append(
                np.arange(maximum_span, minimum_span - 1e-9, -8.0),
                math.ceil(minimum_span),
            )
        )[::-1]
        limit_candidates = _screw_candidates(
            p, jug=jug or end_wrap > 0, mounting_width=mounting_width,
            spans=limit_spans,
        )
        candidates = _screw_candidates(p, jug=jug or end_wrap > 0, mounting_width=mounting_width)
        # An automatic seat is as high as the recesses allow: start at the
        # share of the depth and come down until the row fits. A manual
        # seat below the automatic target is searched the same way, down
        # to the request, so a low seat is drilled where it was asked for
        # instead of the body growing or the shape being refused.
        seats = (
            np.arange(seat, seat_floor - 1e-9, -0.5)
            if p.auto_seat or jug
            else np.arange(seat, min(seat, requested_seat) - 1e-9, -0.5)
        )
        if not len(seats):
            # A shallow jug with a wide head: the recess tops out
            # (seat_limit) below this floor, so the floor has no seat to
            # try. That is no room here, like any other; the next, lower
            # floor may still fit (RIL-196).
            raise _NoRoomForScrews()
        arc_passes = (True, False) if jug else (False,)
        selected_room = None
        rooms: dict[tuple, list] = {}
        sections: dict = {}
        lifted = JUG_LIFT_CLEARANCE if jug else None
        fitting = JUG_ROW_CLEARANCE if jug else None

        def room_at(seat: float, clearance=fitting) -> list:
            key = (round(float(seat), 6), clearance)
            if key not in rooms:
                rooms[key] = screw_room(
                    p,
                    mounting_solid,
                    float(seat),
                    edge_clearance=clearance,
                    shallow_row=True,
                    sections=sections,
                )
            return rooms[key]

        def widest_span(seat: float) -> float | None:
            """The widest span with a row that fits at this seat, to the
            slider's 1 mm: a coarse search in 8 mm steps, then the first
            fitting interval refined."""
            room_polygons = room_at(seat)
            widest = _screw_positions(
                p, mounting_solid, float(seat), limit_candidates,
                edge_clearance=fitting,
                arc_bias=screw_arc if jug else 6.0,
                room_polygons=room_polygons,
            )
            if not widest:
                return None
            coarse_span = round(widest[-1][0] - widest[0][0], 6)
            refine_spans = np.arange(
                min(maximum_span, coarse_span + 7), coarse_span - 1e-9, -1.0
            )
            refined = _screw_positions(
                p, mounting_solid, float(seat),
                _screw_candidates(
                    p, jug=jug or end_wrap > 0,
                    mounting_width=mounting_width, spans=refine_spans,
                ),
                edge_clearance=fitting,
                arc_bias=screw_arc if jug else 6.0,
                room_polygons=room_polygons,
            )
            return round(
                refined[-1][0] - refined[0][0] if refined else coarse_span, 6
            )

        def fit_row(rows: np.ndarray, seats: np.ndarray = seats):
            """The first seat, from the top down, with a row from `rows`
            that fits: the row, the seat and the room it was fitted in."""
            for require_arc in arc_passes:
                for seat in seats:
                    _check_deadline(deadline)
                    room_polygons = room_at(seat)
                    screws = _screw_positions(
                        p, mounting_solid, float(seat), rows,
                        edge_clearance=fitting,
                        arc_bias=6.0 if jug else screw_arc,
                        require_arc=require_arc,
                        room_polygons=room_polygons,
                    )
                    if screws:
                        return screws, float(seat), room_polygons
            return [], None, None

        # Seats an earlier pass at this height already found no row at
        # (see build) would fail the same way, so only the new ones are
        # tried; the span fallback below is new to this pass and keeps
        # every seat.
        untried = (
            seats[seats < tried_down_to - 1e-9] if tried_down_to is not None else seats
        )
        screws, seat, selected_room = fit_row(candidates, untried)
        narrowed = False
        if not screws and narrow and jug and p.auto_spacing:
            # The count-dependent span has no seat this high anywhere. A
            # jug's row then closes up: the widest span that fits at the
            # lowest seat allowed, searched from the top seat down like a
            # request for that span. Holes nearer the middle of a small jug
            # have more plastic under them than holes out at its thin ends.
            narrow_limit = widest_span(seats[-1])
            if narrow_limit is not None:
                narrow_candidates = _screw_candidates(
                    replace(p, auto_spacing=False, screw_spacing=narrow_limit),
                    jug=True, mounting_width=mounting_width,
                )
                screws, seat, selected_room = fit_row(narrow_candidates)
                if screws:
                    candidates, narrowed = narrow_candidates, True
        if not screws and not p.auto_spacing:
            # The manual span may be wider than the body allows at any
            # seat. The widest span that does fit, at the lowest seat, is
            # then searched from the top seat down, like a request for that
            # span, so the design that comes back builds the same hold when
            # it is reopened.
            spacing_limit = widest_span(seats[-1])
            if spacing_limit is not None and p.screw_spacing > spacing_limit:
                fitted_candidates = _screw_candidates(
                    replace(p, screw_spacing=spacing_limit),
                    jug=jug or end_wrap > 0,
                    mounting_width=mounting_width,
                )
                screws, seat, selected_room = fit_row(fitted_candidates)
                if screws:
                    candidates = fitted_candidates
        if not screws:
            raise _NoRoomForScrews()
        if jug:
            # A jug is levered off the wall about its bottom edge, so the
            # outer holes go as high as they can. How high the back reaches
            # changes along the hold, and a lower seat lets the recesses
            # further into the wings, so every seat down to the floor and,
            # unless the span was set by hand, every span from the fitted
            # one out to the ends is tried.
            span = round(screws[-1][0] - screws[0][0], 6)
            limit = max(span, _widest_row(
                p, np.arange(maximum_span, minimum_span, -1.0), seats,
                lambda z: room_at(z, lifted),
            ))
            if p.auto_spacing:
                spans = np.arange(span, mounting_width, 1.0)
            else:
                # A span the body was too small for may still be reached, or
                # come closer, with the margins the row is lifted by.
                spans = np.unique([span, max(span, min(p.screw_spacing, limit))])[::-1]
            for tried in (spans,) if p.auto_spacing else spans[:, None]:
                highest = _highest_row(p, tried, seats, lambda z: room_at(z, lifted))
                if highest is not None:
                    seat, row = highest
                    selected_room = room_at(seat, lifted)
                    drops = np.arange(0, p.body_height, 0.25)
                    candidates = row - np.stack((np.zeros_like(drops), drops), 1)[:, None]
                    break
        # The span the slider may reach: for a jug, at whichever seat takes
        # the widest row, as a request for it would find; otherwise once, at
        # the seat used, rather than at every seat visited on the way down.
        spacing_limit = limit if jug else widest_span(seat)
        if not p.auto_spacing:
            spacing_limit = max(
                spacing_limit or 0.0, round(screws[-1][0] - screws[0][0], 6)
            )
        if jug:
            # Resolve one mounting section for every arc setting, then apply
            # the requested inner-hole offset without moving outer holes.
            neutral = _screw_positions(
                p, mounting_solid, seat, candidates,
                edge_clearance=lifted, arc_bias=0,
                room_polygons=selected_room,
            )
            deepest = _screw_positions(
                p, mounting_solid, seat, candidates,
                edge_clearance=lifted, arc_bias=1e6,
                room_polygons=selected_room,
            )
            half_span = max(abs(neutral[0][0]), 1)
            limits = []
            for a, b in zip(neutral, deepest):
                weight = max(0, 1 - (a[0] / half_span) ** 2)
                if weight > 1e-8:
                    limits.append((a[1] - b[1]) / weight)
            arc_limit = math.floor((min(limits, default=0) + 1e-6) * 2) / 2
            screws = _screw_positions(
                p, mounting_solid, seat, candidates,
                edge_clearance=lifted, arc_bias=min(screw_arc, arc_limit),
                room_polygons=selected_room,
            )
        if not p.auto_seat and jug:
            # Jug Lab lets the seat climb to the top of the body on purpose:
            # a seat above the profile simply removes the recess.
            seat = requested_seat
        elif not p.auto_seat:
            # The row was fitted at the automatic seat. A manual seat above
            # it is only drilled where every recess still sits inside the
            # body; otherwise the seat comes down to the highest height that
            # does. Before this check a high seat on a steep rail could put
            # the countersink rim outside the body (RIL-37).
            seat = _highest_enclosed_seat(
                p, mounting_solid, screws, requested_seat, seat
            )
        p = replace(p, seat_depth=seat)
        holes = [
            Hole(x, y, p.shank_diameter, p.head_diameter, seat, False)
            for x, y in screws
        ]
        solid = drill(solid, holes, float(mesh.bounds[1, 2]), segments=48)
    # A drilled hold is read back from Manifold as is; an undrilled one
    # keeps the loft mesh exactly as built. Either way the closed-solid
    # check no longer removes zero-area triangles first, which opened
    # pinholes in valid meshes (see closed_mesh).
    message = "The generated mesh did not pass the closed-solid checks."
    if screws or bolts:
        mesh = closed_mesh(solid, message)
    else:
        assert_closed(mesh, message)
    # A manual span is replaced by the span actually drilled. A bolt mount
    # has one anti-rotation screw, so its "span" is 0 and the setting is
    # left alone; otherwise the exported design could not be reopened.
    if len(screws) > 1 and not p.auto_spacing and not p.bolt_mount:
        actual_span = round(screws[-1][0] - screws[0][0], 6)
        if not math.isclose(p.screw_spacing, actual_span):
            p = replace(p, screw_spacing=actual_span)
    return Model(mesh, profile, screws, inner, outer, lip_radius, seat, p, bolts=bolts, screw_arc_limit=arc_limit, seat_depth_limit=seat_limit, screw_spacing_limit=spacing_limit, screw_spacing_minimum=spacing_minimum)


def _highest_enclosed_seat(
    p: Parameters,
    solid: manifold.Manifold,
    screws,
    requested: float,
    fitted: float,
) -> float:
    """The highest seat, from the requested one down to the fitted one in
    half-millimetre steps, at which every chosen hole still has body around
    its shank and head recess. A request below the fitted seat is used as
    is: a lower recess only has more body around it."""
    if requested <= fitted + 1e-9:
        return float(requested)
    sections = {}
    for candidate in np.arange(requested, fitted - 1e-9, -0.5):
        room = screw_room(
            p, solid, float(candidate), shallow_row=True, sections=sections
        )
        if _inside(np.asarray(screws), room).all():
            return float(candidate)
    return float(fitted)


# Jug Lab's row. A jug is levered off the wall about its bottom edge, so a
# screw holds best high up, near the lip: on weak plywood, screws lower down
# were pulled out. Every hole therefore sits at the top of its usable
# section, and the back face a screw can come out through reaches higher
# toward a jug's ends than at its middle, so the row reaches for the ends
# (_highest_row) and the inner holes lean outward too: JUG_SPREAD below 1
# moves them off an even spacing toward the ends (0.55 puts the inner pair
# of four at 55% of the way out, not a third). The lifted row leans further,
# where its recesses have the room.
JUG_SPREAD = 0.55
JUG_LIFT_SPREAD = 0.65


def _spread_outward(
    xs: np.ndarray, least_gap: float, lean: float = JUG_SPREAD
) -> np.ndarray:
    """An even row with its inner holes moved toward the ends, where a
    jug's back face reaches higher. The outer holes stay put; a row whose
    recesses would then crowd each other stays even."""
    half = xs[-1]
    if half <= 0:
        return xs
    share = np.log(lean) / np.log(1 / 3)
    spread = np.sign(xs) * half * (np.abs(xs) / half) ** share
    return spread if np.diff(spread).min() >= least_gap else xs


def _row(p: Parameters, span: float, jug: bool, lift: bool = False) -> np.ndarray:
    """Where the holes of a row this wide sit across the hold."""
    even = np.linspace(-span / 2, span / 2, p.screw_count)
    gap = p.head_diameter + 1.5
    if lift:
        leaning = _spread_outward(even, gap + 2, JUG_LIFT_SPREAD)
        if leaning is not even:
            return leaning
    return _spread_outward(even, gap) if jug else even


def _tops(polygons, xs: np.ndarray, caps: np.ndarray) -> np.ndarray:
    """The highest point inside the polygons at each x, at or below its
    cap; minus infinity where there is none."""
    if not polygons:
        return np.full(len(xs), -np.inf)
    a = np.vstack(polygons)
    b = np.vstack([np.roll(contour, -1, axis=0) for contour in polygons])
    ax, ay, bx, by = (v[:, None] for v in (*a.T, *b.T))
    over = (ax > xs) != (bx > xs)
    share = (xs - ax) / np.where(over, bx - ax, 1)
    # Sorted, the crossings pair up into the stretches that are inside. A
    # hair below the top, so the point tests as inside too.
    count = int(over.sum(axis=0).max())
    ys = np.sort(np.where(over, ay + share * (by - ay), np.inf), axis=0)[:count]
    highest = np.minimum(ys[1::2], caps) - 0.01
    return np.where(ys[::2] < highest, highest, -np.inf).max(axis=0, initial=-np.inf)


def _widest_row(p: Parameters, spans, seats, room_at) -> float:
    """The widest of these spans that takes a row at any seat, or zero."""
    rows = np.array([_row(p, span, True, lift=True) for span in spans])
    if not len(rows):
        return 0.0
    height = _height_limit(p, lift=True)
    caps = np.array([height(x) for x in rows.ravel()])
    fits = np.zeros(len(rows), dtype=bool)
    for seat in seats:
        tops = _tops(room_at(float(seat)), rows.ravel(), caps).reshape(rows.shape)
        fits |= np.isfinite(tops).all(axis=1)
    return float(np.max(spans[fits], initial=0.0))


def _highest_row(p: Parameters, spans, seats, room_at):
    """The seat and the row, each hole at its highest, whose outer holes sit
    highest; None if no such row fits. The deeper seat wins anything within
    a quarter of a millimetre, for more plastic under the heads."""
    height = _height_limit(p, lift=True)
    # Inner holes that lean all the way out may miss a narrow body.
    for lift in (True, False):
        rows = np.array([_row(p, span, True, lift=lift) for span in spans])
        caps = np.array([height(x) for x in rows.ravel()])
        best = None
        for seat in sorted(map(float, seats), reverse=True):
            tops = _tops(room_at(seat), rows.ravel(), caps).reshape(rows.shape)
            fits = np.isfinite(tops).all(axis=1)
            if not fits.any():
                continue
            # Mirrored holes on a symmetric hold differ only by mesh noise.
            mirrored = tops[:, ::-1]
            tops = np.where(
                np.isclose(tops, mirrored, atol=0.02),
                np.minimum(tops, mirrored),
                tops,
            )
            outer = np.where(fits, np.minimum(tops[:, 0], tops[:, -1]), -np.inf)
            index = int(outer.argmax())
            if best is None or outer[index] > best[0] + 0.25:
                row = np.stack((rows[index], tops[index]), axis=1)
                best = (outer[index], seat, row)
        if best is not None:
            return best[1], best[2]
    return None


def _height_limit(p: Parameters, lift: bool = False):
    """The highest a hole may sit at each x. A row is first fitted under
    the lip's rounding and just below mid-body, as jugs and crimps always
    were. A jug's is then lifted past both, until its recess has only the
    lift clearance left below the crest of the lip: out at the ends, where
    the back reaches that high, nobody hooks a finger."""
    # This pad sets candidate heights relative to the lip fillet tangent.
    # The shared room applies the separate recess-to-body margin.
    radius = p.head_diameter / 2 + 0.75
    # Large lip fillets reach lower down the front. Keep the entire head
    # recess below the fillet tangent, rather than cutting into the grip.
    profile, _, outer, lip_radius = cross_section(p)
    incoming = np.array([p.body_height * 0.84, projection(p) * 0.47])
    incoming /= np.linalg.norm(incoming)
    outgoing = np.array([-math.tan(math.radians(p.incut)), -1.0])
    outgoing /= np.linalg.norm(outgoing)
    turn = math.atan2(
        incoming[0] * outgoing[1] - incoming[1] * outgoing[0], incoming @ outgoing
    )
    lip_start = outer[0] - incoming[0] * lip_radius * math.tan(abs(turn) / 2)
    end_center = _end_center_y(p)
    if lift:
        radius = p.head_diameter / 2 + JUG_LIFT_CLEARANCE[1]
        lip_start = float(profile[:, 0].max())

    def hole_height(x):
        """The highest the row may sit at this x, following bow and ends."""
        half = p.width / 2
        # Check the head's full horizontal span, including the rounded ends.
        edge_x = abs(x) + radius if lip_start >= end_center else max(0, abs(x) - radius)
        cap = math.sqrt(
            max(0, 1 - (max(0, edge_x - (half - p.end_rounding)) / p.end_rounding) ** 2)
        )
        bow = p.bow * (1 - (x / half) ** 2)
        lip_y = end_center + (lip_start - end_center) * cap
        top = lip_y - radius
        return (top if lift else min(-p.body_height * 0.02, top)) + bow

    return hole_height


def _screw_candidates(
    p: Parameters,
    jug: bool = False,
    mounting_width: float | None = None,
    spans: np.ndarray | None = None,
) -> np.ndarray:
    """Every row worth trying, in order of preference: wider spans first,
    then the smallest drop below the lip-limited height. Shape (rows,
    holes, 2) of x and y centres."""
    hole_height = _height_limit(p)
    minimum_span = (p.screw_count - 1) * (p.head_diameter + 1.5)
    if jug and p.auto_spacing:
        minimum_span = max(minimum_span, p.width * (0.20 + 0.06 * (p.screw_count - 2)))
    preferred_span = max(p.width * 0.6, minimum_span)
    if jug and p.auto_spacing:
        preferred_span = max((mounting_width or p.width) * (0.60 + 0.02 * (p.screw_count - 2)), minimum_span)
    supplied_spans = spans is not None
    if spans is None:
        spans = (
            np.arange(preferred_span, minimum_span - 1e-9, -1)
            if p.auto_spacing
            else np.array([float(p.screw_spacing)])
        )
    if jug and p.auto_spacing and not supplied_spans:
        # Fit the count-dependent span by lowering the seat first, rather
        # than silently packing extra holes into a narrower row.
        spans = np.array([preferred_span])
    drops = np.arange(0, p.body_height + 1e-9, 0.5)
    rows = []
    for span in spans:
        xs = _row(p, span, jug)
        tops = np.array([hole_height(x) for x in xs])
        ys = tops[None, :] - drops[:, None]
        rows.append(np.stack((np.broadcast_to(xs, ys.shape), ys), axis=2))
    return np.concatenate(rows) if rows else np.zeros((0, p.screw_count, 2))


def _screw_positions(
    p: Parameters, solid: manifold.Manifold, seat: float, candidates: np.ndarray,
    *, edge_clearance: float | None = None, arc_bias: float = 6.0,
    require_arc: bool = False,
    room_polygons=None,
) -> list[tuple[float, float]]:
    """Fit holes within inset body slices, or return an empty list.

    Crimps use the first valid row. Jug mounting follows the usable sections
    with an additional rearward arc, strongest at the center.
    """
    polygons = (
        room_polygons
        if room_polygons is not None
        else screw_room(
            p,
            solid,
            seat,
            edge_clearance=edge_clearance,
            shallow_row=True,
        )
    )
    if not polygons or not len(candidates):
        return []
    if edge_clearance is None:
        return first_fitting_row(candidates, polygons)
    centres = candidates.reshape(-1, 2)
    inside = _inside(centres, polygons).reshape(len(candidates), -1)
    # Jug shoulders sweep back into the wall. Fit each screw in its
    # own usable section, then deepen the mounting arc toward the base.
    # Keep the widest span that fits every hole; all centers still pass
    # the same shank and head clearance checks.
    starts = np.r_[0, np.flatnonzero(np.diff(candidates[:, 0, 0])) + 1]
    ends = np.r_[starts[1:], len(candidates)]
    for start, end in zip(starts, ends):
        allowed = inside[start:end]
        if not allowed.any(axis=0).all():
            continue
        row = []
        half_span = max(abs(float(candidates[start, 0, 0])), 1.0)
        for index in range(p.screw_count):
            options = candidates[start:end, index][allowed[:, index]]
            # Every hole starts from the top of its section, nearest
            # the lip (see JUG_SPREAD). The arc can then bring the
            # inner holes down from there, progressively toward the
            # middle; outer holes stay put, and even counts get a
            # matched inner pair.
            top = options[0]
            weight = max(0.0, 1.0 - (top[0] / half_span) ** 2)
            if require_arc and top[1] - options[-1, 1] < min(3.0, arc_bias * weight):
                return []
            target = top.copy()
            target[1] = max(options[-1, 1], top[1] - arc_bias * weight)
            if not _inside(target[None, :], polygons)[0]:
                target = options[np.argmin(abs(options[:, 1] - target[1]))]
            row.append(tuple(map(float, target)))
        if len(row) == p.screw_count:
            return row
    return []
