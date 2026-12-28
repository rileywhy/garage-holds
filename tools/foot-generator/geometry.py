"""Rounded edge profiles swept across a tapered footprint, then drilled.

X runs across the hold, Y up the wall, Z out of the wall. Hardware fitting
uses the same preview body for both output qualities, so exports agree.
"""

import math
from dataclasses import asdict, replace

import manifold3d as manifold
import numpy as np
import trimesh

if __package__:
    from .crimp_engine import geometry as crimp
    from .parameters import parse_parameters
else:
    from crimp_engine import geometry as crimp
    from parameters import parse_parameters

from tools.hold_mounting import (
    FOOT_SEAT_FLOOR,
    automatic_seat,
    closed_mesh,
    drill,
    fit_bolt_and_screw,
    screw_layout,
    seat_floors,
)


def _ball_points(centre, radii, segments):
    """Surface points of a sphere or an ellipsoid, for hulls."""
    unit = manifold.Manifold.sphere(1.0, segments).to_mesh().vert_properties[:, :3]
    return unit * np.asarray(radii, dtype=float) + np.asarray(centre, dtype=float)


def horn_parts(p, quality):
    """A horn foothold in two parts: a rounded oval pad on the wall that
    takes the screws, and a horn that leaves the pad's middle on a narrow
    neck and swells into a round knob raised above the neck, so the top of
    the horn dips between the pad and the knob into a scoop the toe hooks
    back into. Toe depth sets how far the knob stands off the wall, Width
    the knob's width, Body height the pad's height, Bite / slope how far
    the knob curls up above the neck (negative droops it), and Asymmetry
    leans the knob to one side. Returns the pad, the horn and the pad's
    corner radius."""
    scale = p.size / 100
    width, height, depth = np.array([p.width, p.body_height, p.edge_depth]) * scale
    segments = 24 if quality == "preview" else 40
    # The pad: thick enough everywhere to seat a screw, rounded all round.
    pad_depth = max(11.0, 0.3 * depth)
    corner = max(1.0, min(5.0, pad_depth - 1.0, width / 2 - 0.5, height / 2 - 0.5))
    t = np.linspace(0, 2 * math.pi, 32, endpoint=False)
    ring = np.column_stack(
        (np.cos(t) * (width / 2 - corner), np.sin(t) * (height / 2 - corner))
    )
    sphere = _ball_points((0, 0, 0), (corner, corner, corner), 12 if quality == "preview" else 20)
    pad = manifold.Manifold.hull_points(
        np.vstack(
            [sphere + (x, y, z) for x, y in ring for z in (0.0, pad_depth - corner)]
        )
    ).trim_by_plane((0, 0, 1), 0)
    # The horn: root flaring out of the pad, a narrow neck, a round knob.
    knob = 0.42 * width
    knob_radii = np.array([knob, 0.85 * knob, 0.8 * knob])
    neck = 0.2 * width
    root = 0.3 * width
    root_at = np.array([0.0, -0.12 * width, 0.5 * pad_depth])
    knob_z = max(depth - knob_radii[2], pad_depth + 0.5 * knob_radii[2])
    reach = knob_z - root_at[2]
    lift = math.tan(math.radians(p.incut)) * reach * 0.6
    lift = min(0.9 * reach, max(-0.3 * reach, lift))
    rng = np.random.default_rng(p.seed)
    lean = rng.choice((-1.0, 1.0)) * 0.15 * width * p.character
    neck_at = root_at + (0.4 * lean, 0.2 * lift, 0.55 * reach)
    knob_at = np.array([lean, root_at[1] + lift, knob_z])
    root_points = _ball_points(root_at, (root, root, root), segments)
    neck_points = _ball_points(neck_at, (neck, neck, neck), segments)
    knob_points = _ball_points(knob_at, knob_radii, segments)
    horn = manifold.Manifold.hull_points(
        np.vstack((root_points, neck_points))
    ) + manifold.Manifold.hull_points(np.vstack((neck_points, knob_points)))
    return pad, horn.trim_by_plane((0, 0, 1), 0), corner


def mounting_body(p, solid):
    """The body the hardware is fitted to. A horn's screws stay on its pad,
    clear of the horn's shadow, so no recess bores down through the horn."""
    if p.shape != "horn":
        return solid
    _, horn, _ = horn_parts(p, "preview")
    column = manifold.Manifold.extrude(horn.project(), 400).translate((0, 0, -100))
    return solid - column


def horn_targets(p, solid):
    """Where a horn's screws belong: above the horn, below it, and a third
    beside it."""
    lo, hi = np.array(solid.bounding_box()).reshape(2, 3)
    targets = [(0.0, hi[1] * 0.75), (0.0, lo[1] * 0.75), (lo[0] * 0.75, 0.0)]
    return targets[: p.screw_count]


def shaped_body(p, quality):
    scale = p.size / 100
    width, height, depth = np.array([p.width, p.body_height, p.edge_depth]) * scale
    segments = 64 if quality == "preview" else 112
    if p.shape == "dish":
        # Low, convex dish: a broad spherical dome compressed in projection.
        # No positive rim or scoop; the surface slopes away in every direction.
        radius = width / 2
        solid = (
            manifold.Manifold.sphere(radius, segments)
            .scale((1, 1, depth / radius))
            .trim_by_plane((0, 0, 1), 0)
        )
        used_radius = radius
    elif p.shape == "ball":
        # A spherical cap, with a genuinely circular section. Toe depth sets
        # the cut through the sphere; width is the sphere's full diameter.
        radius = width / 2
        depth = min(depth, radius * 1.7)
        solid = (
            manifold.Manifold.sphere(radius, segments)
            .translate((0, 0, depth - radius))
            .trim_by_plane((0, 0, 1), 0)
        )
        used_radius = radius
    elif p.shape == "horn":
        pad, horn, used_radius = horn_parts(p, quality)
        solid = pad + horn
    elif p.shape == "rectangle":
        # A plain block: flat back, vertical sides, and every standing edge
        # and top edge rounded by the lip radius, so there is no sharp arris
        # to grab or snap. The hull of eight spheres: four at the top corners
        # and four centred on the back plane, so the trim at z=0 leaves a
        # crisp back face of the full footprint.
        used_radius = max(
            0.5,
            min(p.lip_radius * scale, width / 2 - 0.5, height / 2 - 0.5, depth - 0.5),
        )
        sphere = (
            manifold.Manifold.sphere(used_radius, 16 if quality == "preview" else 24)
            .to_mesh()
            .vert_properties[:, :3]
        )
        corners = [
            (sx * (width / 2 - used_radius), sy * (height / 2 - used_radius), z)
            for sx in (-1, 1)
            for sy in (-1, 1)
            for z in (0.0, depth - used_radius)
        ]
        solid = manifold.Manifold.hull_points(
            np.vstack([sphere + corner for corner in corners])
        ).trim_by_plane((0, 0, 1), 0)
    else:
        # Uneven rock footprint with an off-centre tooth and a second ledge.
        # Hulls of small spheres bevel the ridge without losing broad facets.
        rise = math.tan(math.radians(p.incut)) * depth * 0.35
        rng = np.random.default_rng(p.seed)
        points = np.array(
            [
                [-0.48, -0.35, 0],
                [-0.30, -0.52, 0],
                [0.34, -0.43, 0],
                [0.49, 0.08, 0],
                [0.22, 0.48, 0],
                [-0.38, 0.39, 0],
                [-0.32, -0.20, 0.60],
                [0.28, -0.27, 0.48],
                [-0.24, 0.17, 0.72],
                [0.12, 0.30, 1.0],
                [0.37, 0.10, 0.68],
                [-0.04, -0.10, 0.82],
            ]
        ) * [width, height, depth]
        points[6:, 0] += rng.uniform(-0.06, 0.06, 6) * width * p.character
        points[6:, 1] += rng.uniform(-0.06, 0.06, 6) * height * p.character
        points[9, 1] += rise
        used_radius = min(p.lip_radius * scale, min(width, height, depth) * 0.12)
        sphere = (
            manifold.Manifold.sphere(used_radius, 16 if quality == "preview" else 24)
            .to_mesh()
            .vert_properties[:, :3]
        )
        solid = manifold.Manifold.hull_points(
            np.vstack([sphere + point for point in points])
        ).trim_by_plane((0, 0, 1), 0)
    contours = solid.rotate((0, 90, 0)).slice(0).to_polygons()
    profile = np.asarray(max(contours, key=len))[:, ::-1]
    return solid, profile, used_radius


def body(p, quality):
    if p.shape != "edge":
        return shaped_body(p, quality)
    factor = p.size / 100
    width, height, depth, radius = (
        np.array([p.width, p.body_height, p.edge_depth, p.lip_radius]) * factor
    )
    # Angle stays independent of body size. Steep slope presets grow a back
    # face instead of folding the profile over itself.
    rise = depth * math.tan(math.radians(p.incut))
    height = max(height, abs(rise) + 12 * factor)
    points = np.array(
        [
            [-height / 2, 0],
            [height / 2 - max(rise, 0), 0],
            [height / 2 + min(rise, 0), depth],
            [-height / 2 + height * 0.16, depth * 0.65],
        ]
    )
    profile, radii = crimp._rounded_outline(
        points,
        [0, radius * 0.6, radius, radius * 1.8],
        12 if quality == "preview" else 22,
    )
    # Clockwise/anticlockwise is normalized by trimesh after capping.
    rings = []
    count = 41 if quality == "preview" else 73
    lean = np.random.default_rng(p.seed).uniform(-1, 1) * p.character
    for theta in np.linspace(-math.pi / 2, math.pi / 2, count):
        u = math.sin(theta)
        rounding = p.end_rounding / 100
        end = 1 - rounding * (1 - max(0.02, math.cos(theta)))
        yz = profile.copy()
        yz[:, 0] *= end
        yz[:, 1] *= end * (1 - p.crown / 100 * u * u)
        x = width / 2 * u * (1 - p.taper / 100 * (yz[:, 0] / height + 0.5))
        yz[:, 0] += lean * height * 0.12 * u
        rings.append(np.column_stack((x, yz)))
    vertices = np.vstack(rings)
    n = len(profile)
    faces = []
    for i in range(count - 1):
        for j in range(n):
            a, b, c, d = (
                i * n + j,
                i * n + (j + 1) % n,
                (i + 1) * n + (j + 1) % n,
                (i + 1) * n + j,
            )
            faces.extend([(a, b, c), (a, c, d)])
    # End profiles are convex rounded quadrilaterals; fan caps stay on their plane.
    for i in (0, count - 1):
        center = len(vertices)
        vertices = np.vstack((vertices, rings[i].mean(axis=0)))
        for j in range(n):
            faces.append(
                (center, i * n + j, i * n + (j + 1) % n)
                if i != 0
                else (center, i * n + (j + 1) % n, i * n + j)
            )
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=True)
    if mesh.volume < 0:
        mesh.invert()
    solid = manifold.Manifold(
        manifold.Mesh(
            np.asarray(mesh.vertices, dtype=np.float32),
            np.asarray(mesh.faces, dtype=np.uint32),
        )
    )
    if solid.status() != manifold.Error.NoError:
        raise ValueError("Could not close the foothold body.")
    return solid, profile, radii[2]


class Model:
    def __init__(self, mesh, p, requested, profile, radius, holes):
        self.mesh, self.parameters, self.profile = mesh, p, profile
        self.radius, self.holes = radius, holes
        # Only report changes the person did not ask for: an automatic seat
        # or screw count landing somewhere is the feature, not an adjustment.
        skipped = {"seat_depth"} if p.auto_seat else set()
        if p.auto_screw_count:
            skipped.add("screw_count")
        self.adjusted = {
            k: v
            for k, v in asdict(p).items()
            if k not in skipped and v != asdict(requested)[k]
        }

    def preview(self):
        return dict(
            vertices=np.round(self.mesh.vertices, 5).tolist(),
            faces=self.mesh.faces.tolist(),
            profile=self.profile.tolist(),
            parameters=asdict(self.parameters),
            adjusted=self.adjusted,
            screws=[(h.x, h.y) for h in self.holes if not h.bolt],
            bolts=[(h.x, h.y) for h in self.holes if h.bolt],
            dimensions=np.round(self.mesh.extents, 2).tolist(),
            material_grams=crimp.estimate_material(self.mesh),
            triangles=len(self.mesh.faces),
            watertight=bool(self.mesh.is_watertight),
            lip_radius=round(self.radius, 2),
        )


# How far a foothold may grow for its hardware, before scale.
GROWTH = {"width": 110, "body_height": 240, "edge_depth": 45}


def _seat_target(p):
    """The seat a foothold aims for: 40% of its scaled edge, or the seat
    set by hand."""
    return automatic_seat(p.edge_depth * p.size / 100) if p.auto_seat else p.seat_depth


def _with_chosen_count(p):
    """The screw count chosen from the size: two from 50 mm across after
    scale, one below. It follows the body as it grows for its hardware, so a
    design that grew past 50 mm has the count it gets when reopened."""
    if not p.auto_screw_count or p.bolt_mount:
        return p
    return replace(p, screw_count=2 if p.width * p.size / 100 >= 50 else 1)


def build(requested, quality="preview"):
    if quality not in ("preview", "export"):
        raise ValueError("Unknown mesh quality.")
    requested = parse_parameters(asdict(requested))
    p = replace(
        requested,
        body_height=max(
            requested.body_height,
            abs(requested.edge_depth * math.tan(math.radians(requested.incut))) + 12,
        ),
    )
    if p.shape != "edge":
        p = replace(p, body_height=requested.body_height)
    p = _with_chosen_count(p)
    holes = []
    # An automatic seat comes down no lower than a foothold's floor before
    # the body grows; only once the body has grown as far as it will does
    # the hold start again, as designed, with the seat as low as it fits
    # (RIL-136).
    start, relaxed = p, False
    # The body may grow for the hardware, but never past what the sliders
    # allow: the design carries the settings built, and a reopened design
    # is clamped to the sliders, so growth past them would export a
    # different hold from the one previewed (RIL-78).
    # Nor past GROWTH, however far the sliders go: a hold that grew to its
    # cap must reopen as the same hold.
    limits = {key: max(cap, getattr(p, key)) for key, cap in GROWTH.items()}
    for attempt in range(240):
        solid, profile, radius = body(p, "preview")
        if not p.screws:
            break
        fit_to = mounting_body(p, solid)
        target = _seat_target(p)
        floors = seat_floors(target, auto=p.auto_seat, floor=FOOT_SEAT_FLOOR)
        lowest = floors[-1] if relaxed else floors[0]
        holes = (
            fit_bolt_and_screw(
                p,
                fit_to,
                np.array(solid.bounding_box()).reshape(2, 3),
                target,
                floor=lowest,
            )
            if p.bolt_mount
            else screw_layout(
                p,
                fit_to,
                target,
                horn_targets(p, solid) if p.shape == "horn" else None,
                floor=lowest,
            )
        )
        if holes:
            p = replace(p, seat_depth=holes[0].seat)
            break
        # Hardware doesn't shrink. Grow the body explicitly and echo that change.
        grown = replace(
            p,
            width=min(limits["width"], p.width + 2),
            body_height=min(limits["body_height"], p.body_height + 4),
            edge_depth=min(limits["edge_depth"], p.edge_depth + 0.5),
        )
        # Starting again only helps when the seat may now come lower than
        # it was allowed to here; otherwise it would fail the same way.
        if (
            grown == p
            and not relaxed
            and seat_floors(
                _seat_target(start), auto=p.auto_seat, floor=FOOT_SEAT_FLOOR
            )[-1]
            < lowest
        ):
            p, relaxed = start, True
            continue
        if grown == p:
            raise ValueError(
                "Hardware could not fit this body, even at the largest size the sliders allow. Use fewer holes or smaller recesses, or turn holes off."
            )
        p = _with_chosen_count(grown)
    else:
        raise ValueError("Hardware could not fit this body.")
    if quality == "export":
        solid, profile, radius = body(p, quality)
    if holes:
        solid = drill(solid, holes, solid.bounding_box()[5])
    # Every foothold body is a Manifold solid, so the shared check reads it
    # back as is: no vertex merge, no triangle removal (see RIL-31).
    message = "Foothold must remain one closed body."
    if len(solid.decompose()) != 1:
        raise ValueError(message)
    mesh = closed_mesh(solid, message)
    return Model(mesh, p, requested, profile, radius, holes)
