"""Turn a hold's clean STL into one of the states STLs turn up in.

    foreign-stl.py state in.stl out.stl"""
import sys
from pathlib import Path

import numpy as np
import trimesh

state, source, target = sys.argv[1:]
mesh = trimesh.load_mesh(source, file_type="stl")
kind = "stl"
if state == "text":
    # Off its back and onto its end, as it would stand on a wall.
    mesh.apply_transform(trimesh.transformations.rotation_matrix(np.pi / 2, (1, 0, 0)))
    mesh.apply_translation((400, -250, 90))
    kind = "stl_ascii"
elif state == "inside-out":
    mesh.faces = mesh.faces[:, ::-1]
elif state == "overlapping":
    low, high = mesh.bounds
    middle = (low + high) / 2
    block = trimesh.creation.box(extents=(20, 20, 1.5 * (high[2] - low[2])))
    block.apply_translation((middle[0] - 25, middle[1], low[2] + 1 - block.bounds[0][2]))
    mesh = trimesh.util.concatenate([mesh, block])
elif state == "torn":
    mesh.update_faces(np.arange(len(mesh.faces)) > 5)
else:
    assert state == "plain", state
data = mesh.export(file_type=kind)
Path(target).write_bytes(data.encode() if isinstance(data, str) else data)
