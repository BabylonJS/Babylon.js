/** This file must only contain pure code and pure imports */

import { type Nullable } from "../types";
import { type IViewportLike } from "../Maths/math.like";
import { type Matrix } from "../Maths/math.vector.pure";
import { Constants } from "../Engines/constants";
import { type Camera } from "./camera.pure";

/**
 * Gets the eyes (rig cameras) rendering the views of a camera one at a time, each one in its viewport of the render target of the camera
 * (the side-by-side viewports of the framebuffer of a WebXR layer for e.g.), as the object renderer of a frame graph renders them.
 * @param camera defines the camera
 * @returns the eyes of the camera, or null if the camera renders its views itself (no rig, or a multiview render target)
 * @internal
 */
export function GetCameraEyes(camera: Nullable<Camera> | undefined): Nullable<Camera[]> {
    if (!camera || camera.cameraRigMode === Constants.RIG_MODE_NONE || camera._renderingMultiview || camera._rigCameras.length === 0) {
        return null;
    }
    return camera._rigCameras;
}

/**
 * Computes the rectangle in pixels of a viewport of a render target, rounded as the engines round viewports
 * @param viewport defines the viewport, relative to the size of the render target
 * @param width defines the width of the render target
 * @param height defines the height of the render target
 * @param result defines the rectangle receiving the result
 * @returns the result
 * @internal
 */
export function GetViewportRectToRef<T extends IViewportLike>(viewport: IViewportLike, width: number, height: number, result: T): T {
    result.x = Math.floor((viewport.x || 0) * width);
    result.y = Math.floor((viewport.y || 0) * height);
    result.width = Math.floor(viewport.width * width);
    result.height = Math.floor(viewport.height * height);
    return result;
}

/**
 * Computes the transformation from the clip space of a viewport to the clip space of its whole render target.
 * A projection followed by this transformation projects to the normalized device coordinates of the render target, so the shaders
 * reconstructing positions from the coordinates of the render target (gl_FragCoord / size, uv) reconstruct them in the viewport.
 * It is the identity for a viewport covering the render target.
 * @param viewport defines the viewport, relative to the size of the render target
 * @param width defines the width of the render target
 * @param height defines the height of the render target
 * @param result defines the matrix receiving the transformation
 * @returns the result
 * @internal
 */
export function ComputeViewportClipToTargetClipToRef(viewport: IViewportLike, width: number, height: number, result: Matrix): Matrix {
    const rect = GetViewportRectToRef(viewport, width, height, TmpRect);
    const sx = rect.width / width;
    const sy = rect.height / height;
    // ndc' = ndc * s + (2 * offset + s - 1), applied in clip space (scaled by w)
    result.setRowFromFloats(0, sx, 0, 0, 0);
    result.setRowFromFloats(1, 0, sy, 0, 0);
    result.setRowFromFloats(2, 0, 0, 1, 0);
    result.setRowFromFloats(3, (2 * rect.x) / width + sx - 1, (2 * rect.y) / height + sy - 1, 0, 1);
    return result;
}

const TmpRect: IViewportLike = { x: 0, y: 0, width: 0, height: 0 };
