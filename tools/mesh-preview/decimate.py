"""Simplify an STL, or convert a 3MF, for the browser preview.

The site's 3D preview refuses models over 25 MB or 500k triangles, so a
big upload gets a smaller copy made once, server-side (RIL-87). Quadric
edge collapse through fast_simplification keeps the surface smooth at a
fraction of the triangles; the download always serves the original.

The preview only reads STL, so every 3MF gets a copy too: its objects
merged into one binary STL, simplified the same way when big.
"""

import io
import zipfile

import fast_simplification
import numpy as np
import trimesh

# Well inside the browser limits, with the surface still smooth: 150k
# triangles is a 7.5 MB binary STL.
DEFAULT_TARGET_TRIANGLES = 150_000
MAX_TARGET_TRIANGLES = 400_000
MIN_TARGET_TRIANGLES = 1_000

# A 3MF is a zip of XML, so a small upload can unpack to far more than the
# function's memory: refuse it from the zip's directory before parsing.
# Real slicer projects of holds unpack to under 100 MB.
MAX_3MF_UNPACKED_BYTES = 400 * 1024 * 1024


def load_stl(data: bytes) -> trimesh.Trimesh:
    """One mesh from binary or ASCII STL bytes; a scene collapses to one."""
    loaded = trimesh.load(io.BytesIO(data), file_type="stl", force="mesh")
    if not isinstance(loaded, trimesh.Trimesh) or len(loaded.faces) == 0:
        raise ValueError("This STL has no usable triangles.")
    return loaded


def load_3mf(data: bytes) -> trimesh.Trimesh:
    """Every object in a 3MF merged into one mesh, placed as built."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            unpacked = sum(entry.file_size for entry in archive.infolist())
    except zipfile.BadZipFile as error:
        raise ValueError("This 3MF is not a readable zip.") from error
    if unpacked > MAX_3MF_UNPACKED_BYTES:
        raise ValueError("This 3MF is too large to preview.")
    try:
        loaded = trimesh.load(io.BytesIO(data), file_type="3mf", force="mesh")
    except Exception as error:  # trimesh raises many kinds on a bad 3MF
        raise ValueError(f"This 3MF could not be read: {error}") from error
    if not isinstance(loaded, trimesh.Trimesh) or len(loaded.faces) == 0:
        raise ValueError("This 3MF has no usable triangles.")
    return loaded


def load_model(data: bytes) -> trimesh.Trimesh:
    """A mesh from STL or 3MF bytes, told apart by content: a 3MF is a zip,
    and no STL starts with the zip signature."""
    return load_3mf(data) if data[:4] == b"PK" else load_stl(data)


def simplify_stl(data: bytes, target_triangles: int = DEFAULT_TARGET_TRIANGLES):
    """Binary STL bytes with at most target_triangles faces, and the count,
    from an STL or a 3MF.

    A mesh already at or under the target comes back re-encoded as binary
    STL, so the copy is always the compact form.
    """
    target = int(min(MAX_TARGET_TRIANGLES, max(MIN_TARGET_TRIANGLES, target_triangles)))
    mesh = load_model(data)
    if len(mesh.faces) > target:
        vertices, faces = fast_simplification.simplify(
            np.asarray(mesh.vertices, dtype=np.float64),
            np.asarray(mesh.faces, dtype=np.int64),
            target_count=target,
        )
        mesh = trimesh.Trimesh(vertices, faces, process=True)
        if len(mesh.faces) == 0:
            raise ValueError("The mesh collapsed while simplifying.")
    return mesh.export(file_type="stl"), int(len(mesh.faces))
