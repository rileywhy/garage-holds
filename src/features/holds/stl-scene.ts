import { Matrix4, Vector3, type BufferGeometry } from "three";
import { prepareStlGeometry } from "./stl-geometry";
import { getStlViewFrame, uprightFrame } from "./stl-orientation";
import {
  DEFAULT_ORIENTATION,
  orientationElements,
  type Orientation,
} from "./orientation";

// An uploaded STL in the viewer's hold coordinates: the broad flat face the
// preview cameras treat as the mounting face lies on Z=0 facing down, the
// longer footprint direction runs along X, and the file's own units are
// kept so the board and grid read at true size. The creator's orientation
// turns it from there. The original bytes are never changed; only this
// copy is moved.
export function holdGeometry(
  data: ArrayBuffer,
  orientation: Orientation = DEFAULT_ORIENTATION,
  upright = false,
): BufferGeometry {
  const geometry = prepareStlGeometry(data);
  try {
    const found = getStlViewFrame(geometry);
    const frame = upright ? uprightFrame(found) : found;
    const radius = Number(geometry.userData.radius) || 1;
    geometry.applyMatrix4(
      new Matrix4().makeBasis(frame.across, frame.depth, frame.up).transpose(),
    );
    geometry.applyMatrix4(
      new Matrix4().fromArray(orientationElements(orientation)).transpose(),
    );
    geometry.scale(radius, radius, radius);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    const centre = box.getCenter(new Vector3());
    geometry.translate(-centre.x, -centre.y, -box.min.z);
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  } catch (error) {
    geometry.dispose();
    throw error;
  }
}
