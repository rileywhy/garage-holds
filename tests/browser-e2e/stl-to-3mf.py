"""Pack an STL as a 3MF the way Bambu Studio does: the mesh in a part of
its own, placed on the bed by the build in the root part."""
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/mesh-preview"))

from decimate import CORE_NS, PRODUCTION_NS, START_PART_TYPE, load_model  # noqa: E402

mesh = load_model(Path(sys.argv[1]).read_bytes())
HEAD = (
    '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" '
    f'xmlns="{CORE_NS}" xmlns:p="{PRODUCTION_NS}"><resources>'
)
vertices = "".join(f'<vertex x="{x}" y="{y}" z="{z}"/>' for x, y, z in mesh.vertices)
triangles = "".join(
    f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in mesh.faces
)
parts = {
    "_rels/.rels": '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns='
    '"http://schemas.openxmlformats.org/package/2006/relationships"><Relationship '
    f'Target="/3D/3dmodel.model" Id="rel-1" Type="{START_PART_TYPE}"/></Relationships>',
    "3D/3dmodel.model": f'{HEAD}<object id="2" type="model"><components>'
    '<component p:path="/3D/Objects/hold.model" objectid="1" '
    'transform="0 1 0 -1 0 0 0 0 1 3 -4 0"/></components></object></resources>'
    '<build><item objectid="2" transform="0 -1 0 1 0 0 0 0 1 128 128 0" '
    'printable="1"/></build></model>',
    "3D/Objects/hold.model": f'{HEAD}<object id="1" type="model"><mesh>'
    f"<vertices>{vertices}</vertices><triangles>{triangles}</triangles></mesh>"
    "</object></resources><build/></model>",
    "Metadata/model_settings.config": "<config/>",
}
with zipfile.ZipFile(sys.argv[2], "w", zipfile.ZIP_DEFLATED) as archive:
    for name, text in parts.items():
        archive.writestr(name, text)
