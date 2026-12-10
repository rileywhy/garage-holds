"""Independent, versioned foothold controls. All lengths are millimetres."""

import math
from dataclasses import asdict, dataclass, replace

from tools import hold_hardware as hardware


@dataclass(frozen=True)
class Parameters:
    shape: str = "edge"
    auto_screw_count: bool = False
    size: float = 100
    width: float = 48
    body_height: float = 36
    edge_depth: float = 18
    incut: float = 30
    lip_radius: float = 5
    end_rounding: float = 90
    taper: float = 15
    crown: float = 0
    character: float = 0
    seed: int = 0
    screws: bool = True
    screw_count: int = 2
    auto_seat: bool = True
    seat_depth: float = 3
    shank_diameter: float = hardware.SHANK_DIAMETER
    head_diameter: float = hardware.HEAD_DIAMETER
    bolt_mount: bool = False
    bolt_diameter: float = hardware.BOLT_DIAMETER
    bolt_head_diameter: float = hardware.BOLT_HEAD_DIAMETER


def control(key, label, group, low, high, step, unit, help):
    return dict(
        key=key,
        label=label,
        group=group,
        min=low,
        max=high,
        step=step,
        unit=unit,
        help=help,
    )


CONTROLS = [
    control(
        "size",
        "Overall scale",
        "Grip",
        50,
        250,
        1,
        "%",
        "Scales every body dimension together. Hardware stays the same size; tiny bodies grow only if needed to fit it.",
    ),
    control(
        "incut",
        "Bite / slope",
        "Grip",
        -50,
        60,
        1,
        "°",
        "Positive angles give your toe an edge to pull into. Zero is neutral; negative angles slope away. Relative to the wall, not a grade.",
    ),
    control(
        "edge_depth",
        "Toe depth",
        "Grip",
        6,
        45,
        0.5,
        "mm",
        "How far the toe surface projects from the wall before rounding.",
    ),
    control(
        "lip_radius",
        "Edge rounding",
        "Grip",
        0.5,
        14,
        0.5,
        "mm",
        "A small radius gives a precise edge. More rounding makes it softer and less defined.",
    ),
    control("width", "Width", "Shape", 22, 110, 1, "mm", "Width before overall scale."),
    control(
        "body_height",
        "Body height",
        "Shape",
        20,
        240,
        1,
        "mm",
        "Height along the wall before scale. Grows when hardware needs room.",
    ),
    control(
        "end_rounding",
        "Rounded ends",
        "Shape",
        0,
        100,
        1,
        "%",
        "Square-ended edge through to an oval button.",
    ),
    control(
        "taper",
        "Toe surface taper",
        "Shape",
        -40,
        60,
        1,
        "%",
        "Positive narrows the top; negative makes a wider toe platform.",
    ),
    control(
        "crown",
        "Surface crown",
        "Shape",
        0,
        70,
        1,
        "%",
        "Rounds the toe surface across its width for a button or smear.",
    ),
    control(
        "character",
        "Asymmetry",
        "Shape",
        0,
        1,
        0.05,
        "",
        "Seeded sideways lean for less uniform feet. Zero is symmetrical.",
    ),
    control(
        "screw_count",
        "Screw count",
        "Mounting",
        1,
        3,
        1,
        "",
        "One screw is available for small chips. Two or three spread across larger feet.",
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
BASE = Parameters()
PRESETS = {
    "Board edge": BASE,
    "Horn": replace(
        BASE,
        shape="horn",
        width=50,
        body_height=86,
        edge_depth=42,
        incut=35,
        screw_count=2,
        auto_screw_count=True,
    ),
    "Neutral chip": replace(
        BASE,
        width=40,
        body_height=32,
        edge_depth=12.5,
        incut=0,
        lip_radius=3.5,
        screw_count=1,
        end_rounding=85,
    ),
    "Slopey wedge": replace(
        BASE, incut=-30, edge_depth=20, lip_radius=6, end_rounding=85, taper=40
    ),
    "Ball": replace(
        BASE,
        shape="ball",
        width=36,
        body_height=36,
        edge_depth=22,
        incut=0,
        lip_radius=5,
        screw_count=1,
        auto_screw_count=True,
    ),
    "Rounded dish": replace(
        BASE,
        shape="dish",
        width=48,
        body_height=48,
        edge_depth=14,
        incut=0,
        screw_count=1,
        auto_screw_count=True,
    ),
    "Flat rail": replace(
        BASE,
        shape="rectangle",
        width=70,
        body_height=20,
        edge_depth=10,
        incut=0,
        lip_radius=3,
        screw_count=2,
    ),
    "Rock tooth": replace(
        BASE,
        shape="rock",
        width=50,
        body_height=40,
        edge_depth=24,
        incut=25,
        lip_radius=1.5,
        character=0.65,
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
    if data["shape"] not in ("edge", "ball", "rock", "dish", "rectangle", "horn"):
        raise ValueError("Unknown foothold shape.")
    for key in ("screws", "bolt_mount", "auto_seat", "auto_screw_count"):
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
        generator="garage-holds-foot",
        version=2,
        slug="foot",
        label="Foot Lab",
        defaults=asdict(BASE),
        presets={key: asdict(value) for key, value in PRESETS.items()},
        shapes={
            "edge": "Edge",
            "ball": "Ball",
            "rock": "Rock tooth",
            "dish": "Dish",
            "rectangle": "Rectangle",
            "horn": "Horn",
        },
        autoScrewCount=True,
        controls=[
            dict(
                c,
                shapes=(
                    ["edge"]
                    if c["key"] in ("end_rounding", "taper", "crown")
                    else ["edge", "rock", "horn"]
                    if c["key"] in ("incut", "character")
                    else ["edge", "rock", "rectangle"]
                    if c["key"] == "lip_radius"
                    else ["edge", "rock", "rectangle", "horn"]
                    if c["key"] == "body_height"
                    else ["edge", "ball", "rock", "dish", "rectangle", "horn"]
                ),
            )
            for c in CONTROLS
        ],
    )


def design_document(p):
    return dict(
        generator="garage-holds-foot", version=2, units="mm", parameters=asdict(p)
    )
