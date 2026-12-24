"""Independent, versioned pocket controls. All lengths are millimetres."""

import math
from dataclasses import asdict, dataclass, replace

from tools import hold_hardware as hardware


@dataclass(frozen=True)
class Parameters:
    # The pocket. Width and height are the opening at the face; depth runs
    # into the hold along the floor; the floor angle tilts that axis.
    opening_width: float = 42
    opening_height: float = 28
    pocket_depth: float = 46
    incut: float = 14
    lip_radius: float = 12
    # Where the pocket sits on the face: turned about the wall's normal,
    # and moved up or down the hold.
    pocket_angle: float = 0
    pocket_offset: float = 0
    through: bool = True
    # The body, before overall scale.
    size: float = 100
    width: float = 104
    height: float = 104
    depth: float = 53
    roundness: float = 100
    edge_rounding: float = 10
    crown: float = 15
    taper: float = 15
    character: float = 0
    seed: int = 0
    # Mounting, shared with the other labs.
    screws: bool = True
    screw_count: int = 3
    auto_seat: bool = True
    seat_depth: float = 3
    shank_diameter: float = hardware.SHANK_DIAMETER
    head_diameter: float = hardware.HEAD_DIAMETER
    bolt_mount: bool = False
    bolt_diameter: float = hardware.BOLT_DIAMETER
    bolt_head_diameter: float = hardware.BOLT_HEAD_DIAMETER


def control(key, label, group, low, high, step, unit, help, **extra):
    return dict(
        key=key,
        label=label,
        group=group,
        min=low,
        max=high,
        step=step,
        unit=unit,
        help=help,
        **extra,
    )


CONTROLS = [
    control(
        "opening_width",
        "Opening width",
        "Grip",
        16,
        110,
        1,
        "mm",
        "About 20 mm per finger: 23 for a mono, 42 for two fingers, 61 for three.",
    ),
    control(
        "opening_height",
        "Opening height",
        "Grip",
        14,
        80,
        1,
        "mm",
        "Room for your fingers to curl. Equal to the width gives a round hole.",
    ),
    control(
        "pocket_depth",
        "Pocket depth",
        "Grip",
        12,
        120,
        1,
        "mm",
        "Measured into the hold along the floor. One finger pad is about 20 mm, two pads about 40.",
        hidden_by="through",
    ),
    control(
        "incut",
        "Incut",
        "Grip",
        -15,
        35,
        1,
        "mm",
        "How far the inside drops below the lower lip. Positive hooks your fingers behind the lip; zero runs straight in; negative lifts the floor away.",
    ),
    control(
        "lip_radius",
        "Lip rounding",
        "Grip",
        2,
        30,
        0.5,
        "mm",
        "Rounds the mouth where your fingers rest. A bigger radius is kinder on the skin and needs more body around the opening.",
    ),
    control(
        "pocket_angle",
        "Pocket angle",
        "Grip",
        -90,
        90,
        1,
        "°",
        "Turns the pocket on the face. Zero is level; positive tips its right end up, for a slanted or diagonal pocket.",
    ),
    control(
        "pocket_offset",
        "Pocket position",
        "Grip",
        -20,
        20,
        1,
        "mm",
        "Moves the pocket up (positive) or down the hold from the middle. The body grows to keep face around it.",
    ),
    control(
        "size",
        "Overall scale",
        "Shape",
        50,
        200,
        1,
        "%",
        "Scales the body together. The opening and hardware stay as set.",
    ),
    control(
        "width",
        "Width",
        "Shape",
        40,
        200,
        1,
        "mm",
        "Across the wall, before overall scale. Grows when the pocket or hardware needs room.",
    ),
    control(
        "height",
        "Height",
        "Shape",
        40,
        200,
        1,
        "mm",
        "Up the wall, before overall scale. Grows when the pocket or hardware needs room.",
    ),
    control(
        "depth",
        "Depth",
        "Shape",
        20,
        130,
        1,
        "mm",
        "Stand-off from the wall at the middle, before overall scale. Open to the wall, this is how deep the pocket runs; closed, it grows to keep a 6 mm floor behind the pocket.",
    ),
    control(
        "roundness",
        "Roundness",
        "Shape",
        0,
        100,
        1,
        "%",
        "A circle or oval at 100. Lower values square the body off with rounded corners.",
    ),
    control(
        "edge_rounding",
        "Edge rounding",
        "Shape",
        2,
        40,
        0.5,
        "mm",
        "Radius of the rim.",
    ),
    control(
        "crown",
        "Crown",
        "Shape",
        0,
        60,
        1,
        "%",
        "Domes the front: the rim sits lower than the middle.",
    ),
    control(
        "taper",
        "Taper",
        "Shape",
        0,
        50,
        1,
        "%",
        "Slopes the sides in toward the front.",
    ),
    control(
        "character",
        "Asymmetry",
        "Shape",
        0,
        1,
        0.05,
        "",
        "Seeded wobble of the rim and crown for a less uniform body. Zero is symmetrical.",
    ),
    control(
        "screw_count",
        "Screw count",
        "Mounting",
        1,
        3,
        1,
        "",
        "Two screws sit beside the pocket and a third below it. Two or one suit smaller bodies.",
    ),
    control(
        "seat_depth",
        "Screw seat",
        "Mounting",
        2,
        30,
        0.5,
        "mm",
        "Material beneath the screw head. Automatic follows the depth; reduced to fit when necessary.",
    ),
    *hardware.SCREW_CONTROLS,
    *hardware.BOLT_CONTROLS,
]

# Switches the lab shows as checkboxes above the sliders of their tab.
TOGGLES = [
    dict(
        key="through",
        label="Open to the wall",
        group="Grip",
        help="The pocket runs back to the wall, which is its floor: the roof and floor curl onto it, and the Depth slider under Shape sets how deep it runs. Off, the pocket is closed behind with at least 6 mm of floor.",
    ),
]

BASE = Parameters()
# Open to the wall by default, and about 2.3 finger pads (46 mm) deep at
# the mouth, where a crowned face sits lower than the depth slider; the
# deep and slopey presets go further and less far. Openings are about 20 mm
# a finger, and each body is sized to its opening and to screws either side
# of it. The default and the three-finger pocket add a third centred below.
PRESETS = {
    "Two-finger pocket": BASE,
    "Mono": replace(
        BASE,
        opening_width=24,
        opening_height=24,
        pocket_depth=46,
        incut=12,
        width=79,
        height=79,
        depth=54,
        screw_count=2,
    ),
    "Three-finger pocket": replace(
        BASE,
        opening_width=61,
        opening_height=30,
        pocket_depth=46,
        incut=14,
        width=124,
        height=102,
        depth=54,
    ),
    "Deep two-finger": replace(
        BASE,
        pocket_depth=60,
        incut=10,
        width=104,
        height=104,
        depth=68,
        screw_count=2,
    ),
    # A shallow, wide scoop rather than a slot: a thin body, so the open
    # pocket is shallow, the floor rising out to the lip as far as the
    # slider goes, the lip rounded about as far as this depth allows and
    # the face falling away around it.
    "Slopey pocket": replace(
        BASE,
        opening_width=64,
        opening_height=36,
        incut=-10,
        lip_radius=14,
        crown=30,
        width=130,
        height=106,
        depth=32,
        screw_count=2,
    ),
    "Pocket rail": replace(
        BASE,
        roundness=25,
        width=115,
        height=81,
        depth=55,
        opening_height=26,
        pocket_depth=46,
        incut=12,
        screw_count=2,
    ),
}


def finite_number(value) -> bool:
    """An int or float that fits a finite float; a bool is not a number,
    and an integer too large for a float would make isfinite raise."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def parse_parameters(values):
    if not isinstance(values, dict):
        raise ValueError("Settings must be an object.")
    unknown = values.keys() - asdict(BASE).keys()
    if unknown:
        raise ValueError("Unknown settings: " + ", ".join(sorted(unknown)))
    data = asdict(BASE) | values
    for key in ("screws", "bolt_mount", "auto_seat", "through"):
        if not isinstance(data[key], bool):
            raise ValueError(f"{key} must be true or false.")
    for item in CONTROLS + [dict(key="seed", min=0, max=999999)]:
        key = item["key"]
        value = data[key]
        if not finite_number(value):
            raise ValueError(f"{key} must be a finite number.")
        data[key] = max(item["min"], min(item["max"], value))
    for key in ("seed", "screw_count"):
        if int(data[key]) != data[key]:
            raise ValueError(f"{key} must be a whole number.")
        data[key] = int(data[key])
    data["head_diameter"] = max(
        data["head_diameter"], data["shank_diameter"] + hardware.HEAD_OVER_SHANK
    )
    return Parameters(**data)


def schema():
    return dict(
        generator="garage-holds-pocket",
        version=1,
        slug="pocket",
        label="Pocket Lab",
        defaults=asdict(BASE),
        presets={key: asdict(value) for key, value in PRESETS.items()},
        controls=CONTROLS,
        toggles=TOGGLES,
    )


def design_document(p):
    return dict(
        generator="garage-holds-pocket", version=1, units="mm", parameters=asdict(p)
    )
