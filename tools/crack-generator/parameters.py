"""Independent, versioned crack controls. All lengths are millimetres."""

import math
from dataclasses import asdict, dataclass, replace

from tools import hold_hardware as hardware
from tools.hold_scale import SCALE_CONTROL


@dataclass(frozen=True)
class Parameters:
    # The crack: its width at the mouth, how far it runs into the block,
    # each face's lean, a narrowing partway along it for locks, the angle
    # its locks are turned to for a steep wall, and the rounding of its
    # lips. By default a short finger-lock block for a 40 degree board: the
    # crack narrows from 39 mm to 16 mm near its bottom end, so fingers
    # slot in above the narrowing and pull down into it.
    width: float = 39
    depth: float = 50
    flare: float = 0
    constriction: float = 23
    constriction_height: float = 15
    jam_angle: float = 40
    edge_radius: float = 5
    # More than one lock along the crack, how long each is (0 follows the
    # crack's width) and pods that open it up between them.
    locks: int = 1
    constriction_length: float = 0
    pod: float = 0
    # The block: one piece with the crack through it, or one side of a
    # crack to print twice.
    shape: str = "block"
    length: float = 80
    side: float = 25
    back: float = 10
    character: float = 0
    seed: int = 0
    # The outside: sides that lean in from a wide foot, a rounded front and
    # rounded ends. Zero leaves the plain block every older link means.
    body_slope: float = 0
    body_rounding: float = 0
    end_rounding: float = 0
    # Mounting, shared with the other labs. Screws run in a line up each
    # side; a longer crack takes more (see SCREW_LENGTH).
    auto_screw_count: bool = True
    screws: bool = True
    screw_count: int = 2
    auto_seat: bool = True
    seat_depth: float = 16
    shank_diameter: float = hardware.SHANK_DIAMETER
    head_diameter: float = hardware.HEAD_DIAMETER
    bolt_mount: bool = False
    bolt_diameter: float = hardware.BOLT_DIAMETER
    bolt_head_diameter: float = hardware.BOLT_HEAD_DIAMETER
    size: float = 100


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
    SCALE_CONTROL,
    control(
        "width",
        "Crack width",
        "Grip",
        10,
        130,
        1,
        "mm",
        "Across the mouth of the crack. Thin fingers jam around 15 mm (a #0.3 Camalot), fingers 20–25 (#0.4 to #0.5), hands 55–70 (#2 to #3) and fists 90–110 (#4).",
        shapes=["block"],
    ),
    control(
        "depth",
        "Crack depth",
        "Grip",
        15,
        140,
        1,
        "mm",
        "How far the crack runs in from its mouth: about 50 mm takes fingers to the second knuckle, 100 mm a whole hand.",
    ),
    control(
        "flare",
        "Flare",
        "Grip",
        -20,
        25,
        0.5,
        "°",
        "Each face's lean. Positive flares the crack out, wider at its mouth than inside; negative flares it in, wider inside, so a jam locks behind the mouth, and the block widens to keep its sides. Eased when the crack would close up or the block would outgrow a 256 mm bed.",
    ),
    control(
        "constriction",
        "Constriction",
        "Grip",
        0,
        45,
        0.5,
        "mm",
        "Narrows the crack by this much over a short stretch partway along it, for locks: slot in above it and pull down into it. Two printed sides take half each. Eased when the crack would close up.",
    ),
    control(
        "constriction_height",
        "Constriction height",
        "Grip",
        0,
        100,
        1,
        "%",
        "Where each lock sits in its share of the length, from the bottom.",
        needs=["constriction", "pod"],
    ),
    control(
        "jam_angle",
        "Board angle",
        "Grip",
        0,
        90,
        1,
        "°",
        "How far your board overhangs: 40° for a standard board, 0° for a vertical wall, 90° for a roof. Turns the locks inside the crack so your weight pulls square into them, and tilts the board preview. A straight crack has nothing to turn: give it a constriction, pods or some wander.",
    ),
    control(
        "locks",
        "Locks",
        "Grip",
        1,
        4,
        1,
        "",
        "How many places the crack narrows, spread evenly along it. Two let you change hands without letting go of the lock.",
        needs=["constriction", "pod"],
    ),
    control(
        "constriction_length",
        "Lock length",
        "Grip",
        0,
        120,
        1,
        "mm",
        "How long a stretch each lock takes to narrow and open again. Short is a sharp, positive lock; long is a gentle squeeze. 0 follows the crack's width.",
        needs=["constriction"],
    ),
    control(
        "pod",
        "Pods",
        "Grip",
        0,
        30,
        0.5,
        "mm",
        "Opens the crack this much wider between the locks, so fingers or a hand drop in easily and then pull down into the lock.",
    ),
    control(
        "edge_radius",
        "Edge rounding",
        "Grip",
        1,
        15,
        0.5,
        "mm",
        "Rounds the lips of the crack, where your skin bears, and the block's front corners and ends. Smaller bites; bigger is kinder.",
    ),
    control(
        "length",
        "Length",
        "Shape",
        50,
        240,
        1,
        "mm",
        "Along the crack, up the wall. The block prints on its back, so keep it within your printer bed.",
    ),
    control(
        "side",
        "Side thickness",
        "Shape",
        10,
        60,
        0.5,
        "mm",
        "Each side of the crack, from its face to the outside, where it is thinnest: at the mouth, or at the floor of a crack flared in. The screws run through the sides.",
    ),
    control(
        "back",
        "Back",
        "Shape",
        6,
        30,
        0.5,
        "mm",
        "Material behind the crack, joining its two sides.",
        shapes=["block"],
    ),
    control(
        "body_slope",
        "Side slope",
        "Shape",
        0,
        30,
        1,
        "°",
        "Leans the outsides in from a wide foot to a slim front. The sides bend at the foot when you jam, so this stiffens them for less plastic than thicker sides.",
    ),
    control(
        "body_rounding",
        "Body rounding",
        "Shape",
        0,
        40,
        0.5,
        "mm",
        "Rounds the outside front edges and lets the front fall away at both ends. Saves plastic where it does no work, and is kinder to the back of your hand.",
    ),
    control(
        "end_rounding",
        "End rounding",
        "Shape",
        0,
        50,
        0.5,
        "mm",
        "Rounds the four corners of the outline on the wall, as far as the sides allow.",
    ),
    control(
        "character",
        "Wander",
        "Shape",
        0,
        2.5,
        0.05,
        "",
        "Seeded waviness: the crack wanders side to side along its length and keeps its width. Zero runs it straight; thin sides limit it.",
    ),
    control(
        "screw_count",
        "Screws per side",
        "Mounting",
        1,
        4,
        1,
        "",
        "Screws run in a line up each side of the crack. Chosen from the size, there are two, and three once the crack runs past 180 mm.",
    ),
    control(
        "seat_depth",
        "Screw seat",
        "Mounting",
        2,
        30,
        0.5,
        "mm",
        "Material beneath each screw head. Automatic follows the depth; reduced to fit when necessary. The recess above it is long, so use a long driver bit.",
    ),
    *hardware.SCREW_CONTROLS,
    *hardware.BOLT_CONTROLS,
]

# Chosen from the size, each side takes two screws up to 180 mm long and one
# more for every 60 mm past that: three on the longest the slider allows.
SCREW_LENGTH = 180
SCREW_STEP = 60
SHAPES = {"block": "One block", "half": "One side (print two)"}

# What links and saved presets are written against: they store only what
# differs from these, so a new value here would reshape cracks people have
# already made. The lab opens on START instead.
BASE = Parameters()
# Board climbing first: every lock is turned for a 40 degree board unless
# its name says otherwise, so your weight pulls square into it, and every
# straight run opens into a pod you can reach into from below.
#
# A crack's sides are cantilevers: a jam bends them at the foot. So they are
# broad there and slim at the front, and the plain corners are gone, which
# makes each of these lighter and stiffer than a block of the same crack.
FINGER = replace(
    BASE,
    width=32,
    depth=45,
    constriction=16,
    constriction_height=35,
    pod=6,
    edge_radius=6,
    length=88,
    side=20,
    back=9,
    body_slope=12,
    body_rounding=18,
    end_rounding=10,
)
HAND = replace(
    FINGER,
    width=62,
    depth=80,
    pod=8,
    edge_radius=9,
    length=150,
    back=10,
    body_rounding=20,
    end_rounding=9,
)
START = "Finger lock"
# Each preset fits as written: nothing has to ease.
PRESETS = {
    START: FINGER,
    "Two finger locks": replace(
        FINGER,
        locks=2,
        constriction_length=40,
        length=140,
        side=18,
        body_slope=14,
        end_rounding=8,
    ),
    "Thin finger lock": replace(
        FINGER, width=24, depth=38, constriction=11, pod=5, edge_radius=4
    ),
    "Straight fingers": replace(
        FINGER, width=22, constriction=0, pod=0, end_rounding=12
    ),
    "Hand jam": HAND,
    # Wide cracks make a big block; two printed sides, mounted apart, make
    # the same crack from less plastic and fit a smaller bed.
    "Hand jam, one side": replace(HAND, shape="half", side=30, body_slope=10, end_rounding=18),
    "Fist jam, one side": replace(
        HAND, shape="half", width=100, depth=95, length=170, side=32, body_slope=10,
        end_rounding=20,
    ),
    "Vertical finger lock": replace(FINGER, jam_angle=0),
    "Vertical hand jam": replace(HAND, jam_angle=0),
    "Roof hand jam": replace(HAND, jam_angle=90),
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
    if data["shape"] not in SHAPES:
        raise ValueError("Unknown crack form.")
    for key in ("screws", "bolt_mount", "auto_seat", "auto_screw_count"):
        if not isinstance(data[key], bool):
            raise ValueError(f"{key} must be true or false.")
    for item in CONTROLS + [dict(key="seed", min=0, max=999999)]:
        key = item["key"]
        value = data[key]
        if not finite_number(value):
            raise ValueError(f"{key} must be a finite number.")
        data[key] = max(item["min"], min(item["max"], value))
    for key in ("seed", "screw_count", "locks"):
        if int(data[key]) != data[key]:
            raise ValueError(f"{key} must be a whole number.")
        data[key] = int(data[key])
    data["head_diameter"] = max(
        data["head_diameter"], data["shank_diameter"] + hardware.HEAD_OVER_SHANK
    )
    return Parameters(**data)


def schema():
    return dict(
        generator="garage-holds-crack",
        version=1,
        slug="crack",
        label="Crack Lab",
        defaults=asdict(BASE),
        presets={key: asdict(value) for key, value in PRESETS.items()},
        start=START,
        shapes=SHAPES,
        shapeLabel="Form",
        autoScrewCount=True,
        controls=CONTROLS,
    )


def design_document(p):
    return dict(
        generator="garage-holds-crack", version=1, units="mm", parameters=asdict(p)
    )
