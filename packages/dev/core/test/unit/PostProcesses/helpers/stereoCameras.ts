import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { type Scene } from "core/scene";

import "core/Cameras/RigModes/stereoscopicRigMode";

/**
 * Off-axis (asymmetric) perspective projection, left handed, like the projection of an eye of an XR headset:
 * the frustum spans [left, right] x [bottom, top] on the plane at the distance 1
 * @param left defines the left of the frustum on the plane at the distance 1
 * @param right defines the right of the frustum on the plane at the distance 1
 * @param bottom defines the bottom of the frustum on the plane at the distance 1
 * @param top defines the top of the frustum on the plane at the distance 1
 * @param near defines the near plane
 * @param far defines the far plane
 * @returns the projection matrix
 */
export function OffAxisProjection(left: number, right: number, bottom: number, top: number, near = 0.1, far = 100): Matrix {
    const matrix = Matrix.PerspectiveFovLH(Math.PI / 2, 1, near, far);
    const m = matrix.asArray();
    // clip.x = x * m0 + z * m8: x / z = left -> ndc -1, x / z = right -> ndc 1
    return Matrix.FromValues(
        2 / (right - left),
        0,
        0,
        0,
        0,
        2 / (top - bottom),
        0,
        0,
        -(right + left) / (right - left),
        -(top + bottom) / (top - bottom),
        m[10],
        m[11],
        0,
        0,
        m[14],
        m[15]
    );
}

/**
 * A stereo camera whose two eyes (rig cameras) render with their own off-axis projections and views, as the eyes of an XR headset
 * @param scene defines the scene of the camera
 * @returns the camera and its eyes
 */
export function CreateOffAxisStereoCamera(scene: Scene): { camera: FreeCamera; left: Camera; right: Camera } {
    const camera = new FreeCamera("stereo", new Vector3(0, 1.6, -5), scene);
    camera.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
    const [left, right] = camera.rigCameras;
    // the frustum of each eye extends further to the outside (temporal side) than to the nose
    left.freezeProjectionMatrix(OffAxisProjection(-1.2, 0.8, -1.1, 0.9));
    right.freezeProjectionMatrix(OffAxisProjection(-0.8, 1.2, -1.1, 0.9));
    return { camera, left, right };
}
