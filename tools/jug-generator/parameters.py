"""Jug settings: a larger, deep, strongly incut version of the proven crimp."""

import math
from dataclasses import asdict, dataclass

if __package__:
    from .crimp_engine import parameters as crimp
else:
    from crimp_engine import parameters as crimp


@dataclass(frozen=True)
class Parameters(crimp.BodyParameters):
    width: float = 158
    edge_depth: float = 57.5
    incut: float = 56
    lip_radius: float = 10.5
    body_height: float = 125
    body_rounding: float = 25
    end_rounding: float = 19
    bow: float = 10.5
    end_wrap: float = 115
    arc_rise: float = 5
    size: float = 100
    grip_quality: float = 90
    # Screws sit as high as they fit; the arc slider can lower the inner
    # ones again.
    screw_arc: float = 0
    seat_depth: float = 6
    # Jugs are pulled on hard and from every side: four screws, five on the
    # two-handed one.
    screw_count: int = 4
    # The Handlebar shape: an oval bar arched off the wall on two feet.
    # Only it reads the bar_ settings; the jug ignores them.
    shape: str = "jug"
    bar_span: float = 100
    bar_clearance: float = 45
    bar_thickness: float = 32


SHAPES = {"jug": "Jug", "handlebar": "Handlebar"}
# The controls each shape reads. Size and the screw hardware apply to both;
# a handlebar always takes two screws per foot, so it has no count, span,
# arc or bolt.
HANDLEBAR_CONTROLS = (
    "size",
    "bar_span",
    "bar_clearance",
    "bar_thickness",
    "shank_diameter",
    "head_diameter",
    "seat_depth",
)


# A jug's row leans toward its ends, where screws can sit higher.
SCREW_COUNT_HELP = "Two to six holes across the hold, placed as high as they fit and leaning toward the ends. Turn mounting holes off for none."

CONTROLS = [
    dict(
        item,
        label=item["label"],
        max=crimp.JUG_MAXIMA.get(item["key"], item["max"]),
        help=SCREW_COUNT_HELP if item["key"] == "screw_count" else item["help"],
    )
    for item in crimp.CONTROLS
    if item["group"] != "Grip"
]
CONTROLS[:0] = [
    dict(
        key="size",
        label="Overall size",
        group="Grip",
        min=50,
        max=160,
        step=1,
        unit="%",
        help="Scales the whole hold around the selected preset. Screw hole diameters stay the same.",
    ),
    dict(
        key="grip_quality",
        label="More / less bite",
        group="Grip",
        min=0,
        max=180,
        step=1,
        unit="%",
        help="90% is the standard positive jug. Higher adds bite; lower makes it less positive. This is shape, not a problem grade.",
    ),
    dict(
        key="edge_depth",
        label="Grip reach",
        group="Grip",
        min=15,
        max=140,
        step=0.5,
        unit="mm",
        help="Lengthens the gripping section outward from the wall. Separate from the curve of the arch.",
    ),
    dict(
        key="arc_rise",
        label="Arc rise",
        group="Grip",
        min=0,
        max=40,
        step=0.5,
        unit="mm",
        help="Raises the middle of the arch farther from the wall, keeping its ends flush.",
    ),
    dict(
        key="lip_radius",
        label="Lip comfort",
        group="Grip",
        min=2,
        max=20,
        step=0.5,
        unit="mm",
        help="Rounds the contact edge. Higher is softer and uses more of the usable grip.",
    ),
]
CONTROLS.append(
    dict(
        key="end_wrap",
        label="Ends toward the wall",
        group="Shape",
        min=0,
        max=180,
        step=1,
        unit="%",
        help="Bends the whole gripping section into an arch that meets the wall at both ends. Zero keeps a straight rail.",
    )
)
CONTROLS += [
    dict(
        key="bar_span",
        label="Hand room",
        group="Grip",
        min=60,
        max=240,
        step=1,
        unit="mm",
        help="Across the opening between the feet, at the wall. About 90 mm takes four fingers; more leaves room for a second hand.",
    ),
    dict(
        key="bar_clearance",
        label="Finger gap",
        group="Grip",
        min=25,
        max=90,
        step=0.5,
        unit="mm",
        help="From the wall to the underside of the bar at its middle. 45 mm lets gloved or taped fingers wrap all the way round.",
    ),
    dict(
        key="bar_thickness",
        label="Bar thickness",
        group="Grip",
        min=20,
        max=55,
        step=0.5,
        unit="mm",
        help="Across the bar at its middle, out from the wall; it is 15% wider up the wall. Around 32 mm closes comfortably in most hands; thicker is friendlier on the skin but harder to wrap.",
    ),
]
CONTROLS.append(
    dict(
        key="screw_arc", label="Screw arc", group="Mounting",
        min=0, max=20, step=0.5, unit="mm",
        help="Zero keeps every screw as high as it fits, which holds best. More moves the inner screws down, away from the lip. Outer screws stay put; available material limits the offset.",
    )
)
# The preset the lab opens on: a full-width bucket. The Board jug's strong
# wrap leaves about 45 mm of its width deep enough to hook a finger behind;
# this keeps about 95 mm, a whole hand, under a deeper lip.
#
# It is a preset rather than new Parameters() defaults on purpose. Links and
# saved presets store only what differs from the defaults, so changing those
# would reshape every jug already shared.
START = "Bucket jug"
PRESETS = {
    START: Parameters(
        width=134,
        edge_depth=76,
        grip_quality=115,
        incut=20 + 36 + 25 * 4 / 90,
        lip_radius=13,
        body_height=157,
        body_rounding=30,
        end_rounding=28,
        bow=0,
        end_wrap=25,
        arc_rise=2,
    ),
    "Board jug": Parameters(),
    # About 12% larger than before, with a much longer reach and more bite:
    # the trough behind the lip is twice as deep. Arc rise stretches the
    # middle away from the wall, flattening its incut, so it stays low.
    # 135% bite is 58° exactly, and the body is the height the fit lands
    # on, so loading the preset reports no adjustment.
    "Deep jug": Parameters(
        width=158,
        edge_depth=87.5,
        grip_quality=135,
        incut=58,
        lip_radius=14,
        body_height=180,
        body_rounding=28,
        end_rounding=21,
        bow=12,
        end_wrap=145,
        arc_rise=5.5,
    ),
    # A comfy bar to wrap a whole hand around, standing off the wall on two
    # feet with two screws each.
    "Handlebar": Parameters(shape="handlebar"),
    # Wide enough for both hands and still 5% inside a 256 mm printer bed,
    # with a gentler arch so five screws spread across the body instead of
    # crowding the middle.
    "Two-handed jug": Parameters(
        width=253,
        end_rounding=24,
        bow=12,
        end_wrap=50,
        screw_count=5,
    ),
}


def finite_number(value) -> bool:
    """An int or float that fits a finite float; an integer too large for
    a float would make isfinite raise."""
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def parse_parameters(values):
    if not isinstance(values, dict):
        raise ValueError("Settings must be a JSON object.")
    merged = asdict(Parameters()) | values
    shape = merged.pop("shape")
    if shape not in SHAPES:
        raise ValueError("Unknown jug shape.")
    # Fit numeric controls within the shared engine's supported bounds.
    for item in CONTROLS:
        value = merged[item["key"]]
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if not finite_number(value):
                raise ValueError(f"{item['label']} must be a finite number.")
            merged[item["key"]] = min(item["max"], max(item["min"], value))
    if isinstance(merged["width"], (int, float)) and isinstance(
        merged["end_rounding"], (int, float)
    ):
        merged["end_rounding"] = min(merged["end_rounding"], merged["width"] / 2 - 0.5)
    wrap = merged.pop("end_wrap")
    rise = merged.pop("arc_rise")
    size = merged.pop("size")
    bite = merged.pop("grip_quality")
    screw_arc = merged.pop("screw_arc")
    bar = {key: merged.pop(key) for key in ("bar_span", "bar_clearance", "bar_thickness")}
    if any(
        isinstance(v, bool) or not isinstance(v, (int, float))
        for v in (wrap, rise, size, bite, screw_arc, *bar.values())
    ):
        raise ValueError("Grip controls must be numbers.")
    # Preserve the established 90% -> 56 degree bite, then ease toward
    # 60 degrees above that point instead of allowing a folded-over grip.
    merged["incut"] = 20 + bite * 0.4 if bite <= 90 else 56 + (bite - 90) * 4 / 90
    parsed = crimp.parse_parameters(merged, jug=True)
    return Parameters(
        **(asdict(parsed) | {"size": size}), end_wrap=wrap, arc_rise=rise, grip_quality=bite,
        screw_arc=screw_arc, shape=shape, **bar,
    )


def design_document(p):
    return dict(
        generator="garage-holds-jug", version=2, units="mm", parameters=asdict(p)
    )


def schema():
    return dict(
        generator="garage-holds-jug",
        version=2,
        slug="jug",
        label="Jug Lab",
        defaults=asdict(Parameters()),
        controls=[
            dict(
                c,
                shapes=(
                    ["jug", "handlebar"] if c["key"] in HANDLEBAR_CONTROLS
                    and not c["key"].startswith("bar_")
                    else ["handlebar"] if c["key"].startswith("bar_")
                    else ["jug"]
                ),
            )
            for c in CONTROLS
        ],
        presets={name: asdict(p) for name, p in PRESETS.items()},
        start=START,
        shapes=SHAPES,
        # A handlebar's middle stands off the wall: there is nothing for a
        # centre bolt to go through.
        boltless=["handlebar"],
        # Its bar is a smooth oval with no seeded folds.
        seedless=["handlebar"],
    )
