"""The mirror switch, in every parametric lab: the same hold, left for right.

A lab builds its hold as set and the result is reflected across the wall's
X, so a left-hand pinch becomes its right-hand twin. It wraps the lab's
engine rather than sitting among its settings, like custom mounting
(tools/custom_mounting.py), so no generator needs to know about it.

Custom holes are placed on the hold as shown: the body is mirrored first
and the holes drilled where asked. The site moves them across when the
switch is turned (mirrorSettings in src/features/hold-lab/mirror.ts).

The side profile is left as built. It is a section, whose caption names the
thumb and finger sides rather than left and right.
"""

from dataclasses import replace

import numpy as np
import trimesh

from tools import custom_mounting

KEY = "mirror"


def schema(document: dict) -> dict:
    """A lab's schema with mirror among its defaults (off), so links,
    presets and saved designs carry it like any other setting."""
    defaults = dict(document["defaults"]) | {KEY: False}
    presets = {
        name: dict(values) | {KEY: False}
        for name, values in document.get("presets", {}).items()
    }
    return document | dict(defaults=defaults, presets=presets)


def split(values):
    """The settings without mirror, for the parsers after this one, and
    whether it is on."""
    if not isinstance(values, dict):
        return values, False
    mirrored = values.get(KEY, False)
    if not isinstance(mirrored, bool):
        raise ValueError(f"{KEY} must be true or false.")
    return {key: value for key, value in values.items() if key != KEY}, mirrored


def mirror_mesh(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    """The mesh reflected in X. A reflection turns every face inside out,
    so the winding is reversed to keep the outside facing out."""
    return trimesh.Trimesh(
        vertices=np.asarray(mesh.vertices) * (-1, 1, 1),
        faces=np.asarray(mesh.faces)[:, ::-1],
        process=False,
    )


def _across(points):
    """Hole centres on the other side, still listed from left to right:
    the crimp and the jug read their span as last minus first."""
    return [(0.0 - float(x), float(y)) for x, y in reversed(points)]


def mirror_model(model):
    """Mirrors a lab's model (and the model it wraps, for the Jug Lab),
    whichever way that lab keeps its holes."""
    mesh = mirror_mesh(model.mesh)
    for target in (model, getattr(model, "_model", None)):
        if target is None:
            continue
        target.mesh = mesh
        for name in ("screws", "bolts"):
            if hasattr(target, name):
                setattr(target, name, _across(getattr(target, name) or []))
        if hasattr(target, "holes"):
            target.holes = [
                replace(hole, x=0.0 - hole.x) for hole in reversed(target.holes)
            ]
    return model


def build(engine_build, p, quality: str, spec: str, mirrored: bool):
    """custom_mounting.build, on the mirrored body when mirrored is on."""
    if not mirrored:
        return custom_mounting.build(engine_build, p, quality, spec)
    return custom_mounting.build(
        lambda parameters, detail: mirror_model(engine_build(parameters, detail)),
        p,
        quality,
        spec,
    )


def report(preview: dict, mirrored: bool) -> dict:
    """A preview with mirror back in its settings and its design."""
    if not mirrored:
        return preview
    preview = dict(preview)
    if isinstance(preview.get("parameters"), dict):
        preview["parameters"] = settings(preview["parameters"], True)
    design = preview.get("design")
    if isinstance(design, dict) and isinstance(design.get("parameters"), dict):
        preview["design"] = design | dict(
            parameters=settings(design["parameters"], True)
        )
    return preview


def settings(parameters: dict, mirrored: bool) -> dict:
    """A validate answer's settings, with mirror back in."""
    return parameters | {KEY: mirrored}
