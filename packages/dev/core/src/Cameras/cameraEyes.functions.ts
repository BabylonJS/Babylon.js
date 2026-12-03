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
 * Gets the index of a camera among the eyes of its rig: the slot of what is kept from frame to frame for the view it renders (the previous
 * matrices of the velocity, for e.g.), so that each eye of a rig reads its own previous frame, not the other eye's. 0 for the first eye and
 * for a camera that is not an eye (a single view keeps the slot it always had).
 * @param camera defines the camera rendering the view
 * @returns the index of the eye, or 0
 * @internal
 */
export function GetEyeIndex(camera: Nullable<Camera> | undefined): number {
    const rigParent = camera?.rigParent;
    if (!camera || !rigParent) {
        return 0;
    }
    const index = rigParent._rigCameras.indexOf(camera);
    return index > 0 ? index : 0;
}

/**
 * Tells whether a camera renders the last view of a frame for what is kept from frame to frame for all the views at once (the previous world
 * matrices of thin instances, for e.g.): a camera that is not an eye, or the last eye of its rig. The eyes before it then read what the
 * previous frame kept, as the last eye does.
 * @param camera defines the camera rendering the view
 * @returns true if the camera is not an eye or is the last eye of its rig
 * @internal
 */
export function IsLastEyeOrView(camera: Nullable<Camera> | undefined): boolean {
    const rigCameras = camera?.rigParent?._rigCameras;
    return !rigCameras || rigCameras.length === 0 || rigCameras[rigCameras.length - 1] === camera;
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
 * Gets whether the viewports of the eyes of a camera cover their whole render target. The pixels outside the viewports are not written when
 * each eye renders in its viewport (a rig with gaps between the viewports of its eyes, or not reaching the edges).
 * @param eyes defines the eyes (see GetCameraEyes)
 * @param width defines the width of the render target
 * @param height defines the height of the render target
 * @returns true if the viewports of the eyes cover the render target (false for more than two eyes)
 * @internal
 */
export function EyesCoverTarget(eyes: Camera[], width: number, height: number): boolean {
    if (eyes.length === 0 || eyes.length > 2) {
        return false;
    }
    const first = ClampRect(GetViewportRectToRef(eyes[0].viewport, width, height, TmpCoverRects[0]), width, height);
    let covered = first.width * first.height;
    if (eyes.length === 2) {
        const second = ClampRect(GetViewportRectToRef(eyes[1].viewport, width, height, TmpCoverRects[1]), width, height);
        // the area of their union: both areas, less the area they share
        const sharedWidth = Math.max(0, Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x));
        const sharedHeight = Math.max(0, Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y));
        covered += second.width * second.height - sharedWidth * sharedHeight;
    }
    return covered >= width * height;
}

/**
 * Gets the rectangles of a render target outside the viewports of the eyes of a camera: the pixels the eyes do not write when each one
 * renders in its viewport (see EyesCoverTarget). The rectangles do not overlap, and cover every pixel outside the viewports.
 * @param eyes defines the eyes (see GetCameraEyes)
 * @param width defines the width of the render target
 * @param height defines the height of the render target
 * @param result defines the array receiving the rectangles, in pixels (its rectangles are reused, and created when it has too few)
 * @returns the number of rectangles (0 if the viewports cover the render target)
 * @internal
 */
export function GetRectsOutsideEyesToRef(eyes: Camera[], width: number, height: number, result: IViewportLike[]): number {
    let count = 0;
    // horizontal bands between the edges of the eyes: an eye covers the whole height of a band, or none of it
    let bandStart = 0;
    while (bandStart < height) {
        let bandEnd = height;
        for (let index = 0; index < eyes.length; index++) {
            const rect = ClampRect(GetViewportRectToRef(eyes[index].viewport, width, height, TmpRect), width, height);
            if (rect.y > bandStart && rect.y < bandEnd) {
                bandEnd = rect.y;
            }
            const top = rect.y + rect.height;
            if (top > bandStart && top < bandEnd) {
                bandEnd = top;
            }
        }
        // the runs of pixels of the band no eye covers, from left to right
        let x = 0;
        while (x < width) {
            // skips the pixels the eyes cover from x, then finds where the next eye starts
            let runEnd = width;
            let covered = true;
            while (covered) {
                covered = false;
                runEnd = width;
                for (let index = 0; index < eyes.length; index++) {
                    const rect = ClampRect(GetViewportRectToRef(eyes[index].viewport, width, height, TmpRect), width, height);
                    if (rect.width === 0 || rect.y > bandStart || rect.y + rect.height < bandEnd) {
                        continue;
                    }
                    if (rect.x <= x && rect.x + rect.width > x) {
                        x = rect.x + rect.width;
                        covered = true;
                    } else if (rect.x > x && rect.x < runEnd) {
                        runEnd = rect.x;
                    }
                }
            }
            if (x >= width) {
                break;
            }
            const outside = (result[count] ??= { x: 0, y: 0, width: 0, height: 0 });
            outside.x = x;
            outside.y = bandStart;
            outside.width = runEnd - x;
            outside.height = bandEnd - bandStart;
            count++;
            x = runEnd;
        }
        bandStart = bandEnd;
    }
    return count;
}

// restricts a rectangle in pixels to the render target
function ClampRect(rect: IViewportLike, width: number, height: number): IViewportLike {
    const x = Math.max(0, rect.x);
    const y = Math.max(0, rect.y);
    rect.width = Math.max(0, Math.min(width, rect.x + rect.width) - x);
    rect.height = Math.max(0, Math.min(height, rect.y + rect.height) - y);
    rect.x = x;
    rect.y = y;
    return rect;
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
const TmpCoverRects: IViewportLike[] = [
    { x: 0, y: 0, width: 0, height: 0 },
    { x: 0, y: 0, width: 0, height: 0 },
];
