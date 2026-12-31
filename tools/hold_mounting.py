"""Mounting fit, drilling, and closed-solid checks shared by the hold generators."""

from dataclasses import dataclass

import manifold3d as manifold
import numpy as np
import trimesh

# An automatic seat (where the countersink starts, above the wall) stands
# this share of the hold's depth off the wall, up to SEAT_MAX. To fit, it
# steps down no lower than SEAT_FLOOR (FOOT_SEAT_FLOOR on a foothold), or
# not at all on a hold too shallow for the floor; past that the body grows
# instead. Only a body that cannot take it even at its largest seats lower,
# and then no lower than MIN_SEAT (RIL-136). A floor this thick
# resists the head pulling through about as well as a #10 screw grips 3/4 in
# ply, and at SEAT_MAX a 2 in screw still bites the whole sheet.
#
# MIN_SEAT was 2 mm (0.5 in the Crimp and Jug Labs, 3 on a sloper) until
# November 2026: printed holds had too little plastic under their screw
# heads. No automatic seat now leaves less than 5 mm; a hold that cannot
# take that grows, or is refused. A hold too shallow for that (its own
# automatic seat is MIN_SEAT or less: a 6 mm crimp, a small foothold)
# keeps its own seat first and may come down to SHALLOW_MIN_SEAT, never
# lower; growing it to carry 5 mm made small footholds half as big again
# and refused every crimp under 7 mm. A seat set by hand is the maker's
# own choice and may still go down to MANUAL_MIN_SEAT. seat_floors() is
# the one place every lab takes these floors from.
# Where a hold's back face is read: just off the wall.
BACK_SLICE = 0.5
# A back whose centre is this close to x = 0 is a symmetric hold whose
# seeded surface moved it a little: its bolt stays on its own axis.
SYMMETRIC = 1.5
SEAT_SHARE = 0.4
SEAT_MAX = 20.0
SEAT_FLOOR = 8.0
FOOT_SEAT_FLOOR = 5.0
SHALLOW_MIN_SEAT = 3.0
MIN_SEAT = 5.0
MANUAL_MIN_SEAT = 2.0


def automatic_seat(depth: float) -> float:
    """The automatic seat, to the half millimetre, for a hold standing
    depth mm off the wall."""
    return min(SEAT_MAX, max(0.5, round(SEAT_SHARE * depth * 2) / 2))


def lowest_seat(target: float, floor: float = SEAT_FLOOR) -> float:
    """How far an automatic seat may come down to fit before the body has
    to grow: to the floor, or nowhere when the target is already below it."""
    return min(target, floor)


def seat_floors(
    target: float, *, auto: bool = True, floor: float = SEAT_FLOOR
) -> tuple[float, ...]:
    """The floors a seat aimed at target may step down to, in the order a
    lab tries them: the first before the body grows, the second (only when
    lower) once it has grown as far as it will.

    An automatic seat comes down to floor, or not at all when the target is
    already below it, and then to MIN_SEAT; on a hold too shallow for
    MIN_SEAT, to SHALLOW_MIN_SEAT. A hand-set seat (auto False) may come
    down to MANUAL_MIN_SEAT at once to fit, and one set lower than that
    stays where it was set."""
    if not auto:
        return (min(target, MANUAL_MIN_SEAT),)
    least = MIN_SEAT if target > MIN_SEAT else SHALLOW_MIN_SEAT
    first = max(least, lowest_seat(target, floor))
    return (first,) if first <= least else (first, least)


def closed_mesh(solid: manifold.Manifold, message: str) -> trimesh.Trimesh:
    """A drilled solid as a trimesh, after confirming it is a closed body.

    Manifold is the authority on whether a solid is closed. Its output
    already shares vertices by index, so the trimesh keeps that topology as
    is (process=False). Merging nearly coincident vertices and then dropping
    the zero-area triangles that creates used to open pinholes in valid
    meshes, and the export was refused for nothing."""
    if solid.status() != manifold.Error.NoError or solid.is_empty():
        raise ValueError(message)
    result = solid.to_mesh()
    mesh = trimesh.Trimesh(
        result.vert_properties[:, :3], result.tri_verts, process=False
    )
    assert_closed(mesh, message)
    return mesh


def assert_closed(mesh: trimesh.Trimesh, message: str) -> None:
    """The same closed-body check for a mesh that was never drilled, kept
    exactly as the loft built it. A zero-area triangle between distinct
    vertices is harmless here and must not be removed: that opens a hole."""
    if not mesh.is_watertight or not mesh.is_winding_consistent or mesh.volume <= 0:
        raise ValueError(message)


@dataclass(frozen=True)
class Hole:
    x: float
    y: float
    shank: float
    head: float
    seat: float
    bolt: bool
    # A screw placed by hand may lean (tools/custom_mounting.py): angle is
    # its tilt off straight out from the wall, lean the way its head tips on
    # the wall (0 down, 90 right, 180 up, 270 left), both in degrees. The
    # hole still starts at (x, y) on the wall, and seat is measured along
    # the screw. Every fitted hole is straight.
    angle: float = 0.0
    lean: float = 0.0


def hole_axis(hole: Hole) -> np.ndarray:
    """The unit vector from where a hole meets the wall out toward its head."""
    a, l = np.radians(hole.angle), np.radians(hole.lean)
    return np.array([np.sin(a) * np.sin(l), -np.sin(a) * np.cos(l), np.cos(a)])


def _onto(axis: np.ndarray, x: float, y: float) -> np.ndarray:
    """A 3 x 4 transform turning +Z onto axis, then moving the origin to
    (x, y, 0) on the wall."""
    z = np.array([0.0, 0.0, 1.0])
    k = np.cross(z, axis)
    s, c = np.linalg.norm(k), float(axis[2])
    if s < 1e-12:
        r = np.eye(3)
    else:
        k = k / s
        kx = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
        r = np.eye(3) + s * kx + (1 - c) * kx @ kx
    return np.hstack((r, np.array([[x], [y], [0.0]])))


def _inside(points: np.ndarray, contours) -> np.ndarray:
    """Even/odd containment of many points in Manifold's slice polygons.

    Every edge is tested against a block of points at once; a loop over
    edges in Python took 85% of a slow build. Points outside the contours'
    bounding box are outside without a test, which drops most candidate
    rows below the body."""
    x, y = points[:, 0], points[:, 1]
    inside = np.zeros(len(points), dtype=bool)
    edges = [
        np.hstack((a, np.roll(a, 1, axis=0)))
        for a in (np.asarray(contour, dtype=float) for contour in contours)
        if len(a)
    ]
    if not edges or not len(points):
        return inside
    ax, ay, bx, by = np.concatenate(edges).T[:, :, None]
    low, high = np.minimum(ax, bx).min(), np.maximum(ax, bx).max()
    bottom, top = np.minimum(ay, by).min(), np.maximum(ay, by).max()
    within = np.flatnonzero((x >= low) & (x <= high) & (y >= bottom) & (y <= top))
    # Blocks keep the edges × points work arrays to a few megabytes.
    for start in range(0, len(within), 2048):
        block = within[start : start + 2048]
        px, py = x[block][None, :], y[block][None, :]
        crosses = (ay > py) != (by > py)
        with np.errstate(divide="ignore", invalid="ignore"):
            crossing = (bx - ax) * (py - ay) / (by - ay) + ax
        hits = crosses & (px < crossing)
        inside[block] = (hits.sum(axis=0) & 1).astype(bool)
    return inside


SCREW_HEAD_MARGIN = 1.5


def _room(
    solid,
    shank,
    head,
    seat,
    bolt,
    edge_clearance=None,
    *,
    above_head=2.0,
    check_mid_shank=True,
    sections=None,
):
    cone = 0 if bolt else (head - shank) / 2
    # One clearance for the shank and head alike, or a (shank, head) pair.
    if edge_clearance is None:
        shank_margin, head_margin = 2, SCREW_HEAD_MARGIN
    elif isinstance(edge_clearance, tuple):
        shank_margin, head_margin = edge_clearance
    else:
        shank_margin = head_margin = edge_clearance
    shank_inset = shank / 2 + shank_margin
    head_inset = head / 2 + head_margin
    checks = [(0.5, shank_inset)]
    if check_mid_shank:
        checks.append((seat / 2, shank_inset))
    checks.extend(((seat + 0.5, head_inset), (seat + cone + above_head, head_inset)))
    # A search tries many seats on one solid, and they share slices: a
    # caller keeps them in sections, a dict used with that solid only.
    if sections is None:
        sections = {}
    region = None
    for z, margin in checks:
        z = float(z)
        section = sections.get((z, margin))
        if section is None:
            whole = sections.get(z)
            if whole is None:
                whole = sections[z] = solid.slice(z)
            section = whole.offset(-margin, manifold.JoinType.Round, 2, 32)
            sections[(z, margin)] = section
        region = section if region is None else region ^ section
        if region.is_empty():
            return []
    return region.to_polygons()


def screw_room(
    p, solid, seat, *, edge_clearance=None, shallow_row=False, sections=None
):
    # Crimp and jug rows have historically sampled just above the mouth
    # of the recess, so shallow rails can still mount at their usable seat.
    return _room(
        solid,
        p.shank_diameter,
        p.head_diameter,
        seat,
        False,
        edge_clearance,
        above_head=0.5 if shallow_row else 2.0,
        check_mid_shank=not shallow_row or edge_clearance is not None,
        sections=sections,
    )


def first_fitting_row(candidates, polygons):
    """Return the first candidate row with every center in the fitted room."""
    if not polygons or not len(candidates):
        return []
    low = np.min([np.min(contour, axis=0) for contour in polygons], axis=0)
    high = np.max([np.max(contour, axis=0) for contour in polygons], axis=0)
    possible = np.flatnonzero(
        ((candidates >= low) & (candidates <= high)).all(axis=(1, 2))
    )
    if not len(possible):
        return []
    fits = _inside(candidates[possible].reshape(-1, 2), polygons)
    fits = fits.reshape(len(possible), -1).all(axis=1)
    if not fits.any():
        return []
    return [tuple(map(float, point)) for point in candidates[possible[np.argmax(fits)]]]


def back_centre(solid) -> np.ndarray:
    """The centre of the hold's footprint on the wall: the area centroid of
    its back face, with a hold symmetric about x = 0 kept exactly on it."""
    area = 0.0
    moment = np.zeros(2)
    for contour in solid.slice(BACK_SLICE).to_polygons():
        a = np.asarray(contour, dtype=float)
        b = np.roll(a, -1, axis=0)
        cross = a[:, 0] * b[:, 1] - b[:, 0] * a[:, 1]
        area += cross.sum() / 2
        moment += ((a + b) * cross[:, None]).sum(axis=0) / 6
    if abs(area) < 1e-9:
        lo, hi = np.array(solid.bounding_box()).reshape(2, 3)[:, :2]
        return (lo + hi) / 2
    centre = moment / area
    if abs(centre[0]) < SYMMETRIC:
        centre[0] = 0.0
    return centre


def fit_bolt_and_screw(
    p,
    solid,
    bounds,
    target,
    *,
    edge_clearance=None,
    layout_target=None,
    enclose_requested=True,
    screw_target=None,
    bolt_target=None,
    floor,
):
    """Require a centreline M10 counterbore and a separated anti-rotation screw.

    Every recess and shank is checked in inset slices before drilling. Manual
    seats can lower to fit, matching the existing lab fitting behavior; no
    seat comes below floor. A caller can name where the screw belongs
    (screw_target); it then takes the eligible spot nearest there instead of
    the longest lever arm.

    The bolt is centred on the hold: on the upright line through the centre
    of its back (back_centre), or through where the caller says it belongs
    (bolt_target, a bent pinch's own middle), at the spot on that line
    nearest the centre, the seat coming down until one fits; a hold with
    no room on that line at any seat gets no layout, and the lab grows its
    body as it would for any hardware that does not fit. The bolt used to
    be sought on x = 0, nearest the middle of the bounding box, which put
    a bent pinch's bolt at one end.
    """
    if bolt_target is None:
        bolt_target = back_centre(solid)
    bolt_target = np.asarray(bolt_target, dtype=float)[:2]
    lo, hi = bounds
    xs = np.unique(np.append(np.linspace(lo[0], hi[0], 41), bolt_target[0]))
    xx, yy = np.meshgrid(xs, np.linspace(lo[1], hi[1], 45))
    points = np.column_stack((xx.ravel(), yy.ravel()))
    points = np.vstack((points, bolt_target[None, :]))
    line = points[np.abs(points[:, 0] - bolt_target[0]) < 1e-6]
    sections = {}
    requested_seat = target
    if layout_target is not None:
        target = layout_target
    seats = np.arange(max(floor, min(target, hi[2] - 3)), floor - 0.1, -0.5)
    for seat in seats:
        # The bolt is the harder one to place: without a spot for it on its
        # line, this seat needs no look at the screw.
        bolts = line[
            _inside(
                line,
                _room(
                    solid,
                    p.bolt_diameter,
                    p.bolt_head_diameter,
                    seat,
                    True,
                    edge_clearance,
                    sections=sections,
                ),
            )
        ]
        if not len(bolts):
            continue
        screws = points[
            _inside(
                points,
                _room(
                    solid,
                    p.shank_diameter,
                    p.head_diameter,
                    seat,
                    False,
                    edge_clearance,
                    sections=sections,
                ),
            )
        ]
        if not len(screws):
            continue
        # Up or down the line, nearest the centre.
        order = np.argsort(np.abs(bolts[:, 1] - bolt_target[1]))
        separation = (p.bolt_head_diameter + p.head_diameter) / 2 + 3
        for bolt in bolts[order[:30]]:
            distances = np.linalg.norm(screws - bolt, axis=1)
            eligible = screws[distances >= separation]
            if not len(eligible):
                continue
            if screw_target is not None:
                screw = eligible[
                    np.argmin(np.sum((eligible - screw_target) ** 2, axis=1))
                ]
            else:
                # Favor a right-hand screw and a long lever arm, below the
                # bolt when the body has room. This is a layout, not a
                # strength rating.
                score = (
                    np.linalg.norm(eligible - bolt, axis=1)
                    + (eligible[:, 0] > bolt[0]) * 5
                    - np.maximum(0, eligible[:, 1] - bolt[1]) * 0.5
                )
                screw = eligible[np.argmax(score)]
            if layout_target is not None and not p.auto_seat:
                # The layout was found at the automatic seat; the requested
                # seat is used only as high as both recesses stay enclosed,
                # unless the caller lets a seat run above the body (jug).
                seat = (
                    _highest_enclosed_seat(
                        p,
                        solid,
                        bolt,
                        screw,
                        requested_seat,
                        float(seat),
                        edge_clearance,
                    )
                    if enclose_requested
                    else requested_seat
                )
            return [
                Hole(
                    *map(float, bolt),
                    p.bolt_diameter,
                    p.bolt_head_diameter,
                    float(seat),
                    True,
                ),
                Hole(
                    *map(float, screw),
                    p.shank_diameter,
                    p.head_diameter,
                    float(seat),
                    False,
                ),
            ]
    return []


def screw_layout(p, solid, target, targets=None, *, floor):
    """One to three countersunk screws, each at the eligible spot nearest its
    target: centred for one, spread toward the sides for two, with a third
    below the middle, unless the caller places the targets itself; a
    caller's targets are candidates too, so each lands exactly where it was
    asked when it fits there. The seat lowers in steps until every recess
    fits, but never below floor."""
    bounds = np.array(solid.bounding_box()).reshape(2, 3)
    lo, hi = bounds
    xx, yy = np.meshgrid(np.linspace(lo[0], hi[0], 51), np.linspace(lo[1], hi[1], 51))
    points = np.column_stack((xx.ravel(), yy.ravel()))
    if targets is not None:
        points = np.vstack((points, np.asarray(targets, dtype=float)))
    else:
        targets = (
            [(0, 0)] if p.screw_count == 1 else [(lo[0] * 0.65, 0), (hi[0] * 0.65, 0)]
        )
        if p.screw_count == 3:
            targets.append((0, lo[1] * 0.55))
    sections = {}
    for seat in np.arange(max(floor, target), floor - 0.1, -0.5):
        eligible = points[
            _inside(
                points,
                _room(
                    solid,
                    p.shank_diameter,
                    p.head_diameter,
                    seat,
                    False,
                    sections=sections,
                ),
            )
        ]
        if not len(eligible):
            continue
        chosen = []
        for x, y in targets:
            candidates = eligible
            for hole in chosen:
                candidates = candidates[
                    np.linalg.norm(candidates - np.array([hole.x, hole.y]), axis=1)
                    >= p.head_diameter + 3
                ]
            if not len(candidates):
                break
            point = candidates[np.argmin(np.sum((candidates - [x, y]) ** 2, axis=1))]
            chosen.append(
                Hole(
                    *map(float, point),
                    p.shank_diameter,
                    p.head_diameter,
                    float(seat),
                    False,
                )
            )
        if len(chosen) == p.screw_count:
            return chosen
    return []


def _highest_enclosed_seat(
    p, solid, bolt, screw, requested, fitted, edge_clearance=None
):
    """From the requested seat down to the fitted one, the first height at
    which the bolt counterbore and the screw recess both sit inside the
    body. A request at or below the fitted seat is used as is."""
    if requested <= fitted + 1e-9:
        return float(requested)
    for candidate in np.arange(requested, fitted - 1e-9, -0.5):
        bolt_room = _room(
            solid,
            p.bolt_diameter,
            p.bolt_head_diameter,
            float(candidate),
            True,
            edge_clearance,
        )
        screw_room = _room(
            solid,
            p.shank_diameter,
            p.head_diameter,
            float(candidate),
            False,
            edge_clearance,
        )
        if (
            bolt_room
            and screw_room
            and _inside(np.array([bolt]), bolt_room)[0]
            and _inside(np.array([screw]), screw_room)[0]
        ):
            return float(candidate)
    return float(fitted)


def drill(solid, holes, top, *, segments=64):
    for hole in holes:
        if hole.angle:
            solid -= _angled_cutter(solid, hole, segments)
            continue
        shank = manifold.Manifold.cylinder(
            hole.seat + 1, hole.shank / 2, circular_segments=segments
        ).translate((hole.x, hole.y, -1))
        cone_height = 0 if hole.bolt else (hole.head - hole.shank) / 2
        cutter = shank
        if cone_height:
            cutter += manifold.Manifold.cylinder(
                cone_height, hole.shank / 2, hole.head / 2, segments
            ).translate((hole.x, hole.y, hole.seat))
        cutter += manifold.Manifold.cylinder(
            top + 1, hole.head / 2, circular_segments=segments
        ).translate((hole.x, hole.y, hole.seat + cone_height))
        solid -= cutter
    return solid


def _angled_cutter(solid, hole: Hole, segments: int):
    """A leaning screw's shank, countersink and head pocket, built along
    its own axis: the shank from the wall to the seat, measured along the
    screw, then the cone, then the head pocket on out until it leaves the
    hold, the way a driver comes in."""
    lo, hi = np.array(solid.bounding_box()).reshape(2, 3)
    reach = float(np.linalg.norm(hi - lo)) + hole.seat + 2
    cone = (hole.head - hole.shank) / 2
    # Its lower end is square to the screw, so it starts far enough back for
    # all of that end to be behind the wall, or a sliver of the hold would be
    # left across the hole.
    behind = 1 + hole.shank / 2 * float(np.tan(np.radians(hole.angle)))
    cutter = _turned(
        [
            (hole.shank / 2, -behind),
            (hole.shank / 2, hole.seat),
            (hole.head / 2, hole.seat + cone),
            (hole.head / 2, hole.seat + cone + reach),
        ],
        segments,
    )
    return cutter.transform(_onto(hole_axis(hole), hole.x, hole.y))


def _turned(profile, segments: int) -> manifold.Manifold:
    """The solid a profile of (radius, height) points, lowest first, sweeps
    round the Z axis. One solid from the start: cylinders joined end to end
    and then turned part by a rounding error where they met, and left slivers
    round every seat."""
    turns = 2 * np.pi * np.arange(segments) / segments
    rings = [
        np.column_stack((r * np.cos(turns), r * np.sin(turns), np.full(segments, z)))
        for r, z in profile
    ]
    ends = [(0, 0, profile[0][1]), (0, 0, profile[-1][1])]
    last = segments * (len(profile) - 1)
    foot = segments * len(profile)
    faces = []
    for i in range(segments):
        j = (i + 1) % segments
        for ring in range(0, last, segments):
            a, b, c, d = ring + i, ring + j, ring + segments + j, ring + segments + i
            faces += [(a, b, c), (a, c, d)]
        faces += [(foot, j, i), (foot + 1, last + i, last + j)]
    return manifold.Manifold(
        manifold.Mesh(
            vert_properties=np.vstack((*rings, ends)).astype(np.float32),
            tri_verts=np.array(faces, dtype=np.uint32),
        )
    )
