/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines";
import { Scene } from "core/scene";
import { WebXRCamera } from "core/XR/webXRCamera";
import { WebXRTrackingState } from "core/XR/webXRTypes";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { Vector3, Quaternion, Matrix } from "core/Maths/math.vector";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Camera } from "core/Cameras/camera";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";

describe("WebXRCamera", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    let xrCamera: WebXRCamera;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
        xrCamera = new WebXRCamera("testXRCamera", scene, sessionManager);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    describe("construction", () => {
        it("creates a camera with the given name", () => {
            expect(xrCamera.name).toBe("testXRCamera");
        });

        it("is a FreeCamera", () => {
            expect(xrCamera).toBeInstanceOf(FreeCamera);
        });

        it("has a rotationQuaternion", () => {
            expect(xrCamera.rotationQuaternion).toBeDefined();
            expect(xrCamera.rotationQuaternion).toBeInstanceOf(Quaternion);
        });

        it("starts at the origin", () => {
            expect(xrCamera.position.x).toBe(0);
            expect(xrCamera.position.y).toBe(0);
            expect(xrCamera.position.z).toBe(0);
        });

        it("has minZ set to 0.1", () => {
            expect(xrCamera.minZ).toBeCloseTo(0.1);
        });

        it("has custom rig mode", () => {
            expect(xrCamera.cameraRigMode).toBe(Camera.RIG_MODE_CUSTOM);
        });

        it("has updateUpVectorFromRotation enabled", () => {
            expect(xrCamera.updateUpVectorFromRotation).toBe(true);
        });

        it("has compensateOnFirstFrame enabled by default", () => {
            expect(xrCamera.compensateOnFirstFrame).toBe(true);
        });
    });

    describe("getClassName", () => {
        it("returns 'WebXRCamera'", () => {
            expect(xrCamera.getClassName()).toBe("WebXRCamera");
        });
    });

    describe("observables", () => {
        it("has onXRCameraInitializedObservable", () => {
            expect(xrCamera.onXRCameraInitializedObservable).toBeDefined();
        });

        it("has onBeforeCameraTeleport", () => {
            expect(xrCamera.onBeforeCameraTeleport).toBeDefined();
        });

        it("has onAfterCameraTeleport", () => {
            expect(xrCamera.onAfterCameraTeleport).toBeDefined();
        });

        it("has onTrackingStateChanged", () => {
            expect(xrCamera.onTrackingStateChanged).toBeDefined();
        });
    });

    describe("trackingState", () => {
        it("starts with NOT_TRACKING state", () => {
            // WebXRTrackingState.NOT_TRACKING = 0
            expect(xrCamera.trackingState).toBe(0);
        });
    });

    describe("realWorldHeight", () => {
        it("returns 0 when no XR frame is available", () => {
            expect(xrCamera.realWorldHeight).toBe(0);
        });
    });

    describe("setTransformationFromNonVRCamera", () => {
        it("copies rotation from another camera (Y-axis only)", () => {
            const otherCamera = new FreeCamera("other", new Vector3(5, 3, 10), scene);
            otherCamera.rotationQuaternion = Quaternion.FromEulerAngles(0, Math.PI / 4, 0);

            xrCamera.setTransformationFromNonVRCamera(otherCamera);

            // Y position is reset to 0
            expect(xrCamera.position.y).toBe(0);
        });

        it("does nothing when called with the same camera", () => {
            const initialPos = xrCamera.position.clone();
            xrCamera.setTransformationFromNonVRCamera(xrCamera);
            expect(xrCamera.position.x).toBe(initialPos.x);
            expect(xrCamera.position.y).toBe(initialPos.y);
            expect(xrCamera.position.z).toBe(initialPos.z);
        });
    });

    describe("rigCameras", () => {
        it("starts with at least one rig camera", () => {
            expect(xrCamera.rigCameras.length).toBeGreaterThanOrEqual(1);
        });
    });

    describe("_updateForDualEyeDebugging", () => {
        it("sets up two rig cameras with split viewports", () => {
            xrCamera._updateForDualEyeDebugging();

            expect(xrCamera.rigCameras.length).toBe(2);
            // Left eye: 0-50%
            expect(xrCamera.rigCameras[0].viewport.x).toBe(0);
            expect(xrCamera.rigCameras[0].viewport.width).toBe(0.5);
            // Right eye: 50-100%
            expect(xrCamera.rigCameras[1].viewport.x).toBe(0.5);
            expect(xrCamera.rigCameras[1].viewport.width).toBe(0.5);
        });

        it("clears output render targets for debug rig cameras", () => {
            xrCamera._updateForDualEyeDebugging();

            expect(xrCamera.rigCameras[0].outputRenderTarget).toBeNull();
            expect(xrCamera.rigCameras[1].outputRenderTarget).toBeNull();
        });
    });

    describe("XR projection depth range", () => {
        let renderState: { depthNear: number };
        const updateRenderState = vi.fn<XRSession["updateRenderState"]>();

        beforeEach(() => {
            Object.defineProperty(engine, "isNDCHalfZRange", { value: true });
            renderState = { depthNear: 0.1 };
            updateRenderState.mockClear();
            sessionManager.session = { renderState, updateRenderState } as unknown as XRSession;
        });

        afterEach(() => {
            // Restore the NullEngine capability before disposal, which would otherwise access a WebGL context.
            Object.defineProperty(engine, "isNDCHalfZRange", { value: false });
        });

        // Builds a synthetic right-handed XR projection matrix (as an XR binding would provide it) in the requested
        // NDC depth convention. halfZRange === false => WebGL/OpenGL [-1, 1]; true => WebGPU/D3D [0, 1].
        function buildXRProjection(halfZRange: boolean, near = 0.1, far = 1000): Float32Array {
            const m = new Matrix();
            Matrix.PerspectiveFovRHToRef(Math.PI / 2, 1, near, far, m, true, halfZRange);
            return Float32Array.from(m.asArray());
        }

        // Drives one XR view update with the given raw binding projection matrix and returns the resulting frozen
        // rig-camera projection matrix. Tests set scene.useRightHandedSystem to control whether the LH hand-toggle runs.
        function driveViewUpdate(projectionMatrix: Float32Array): Matrix {
            const pose = {
                emulatedPosition: false,
                transform: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
                views: [
                    {
                        eye: "left",
                        transform: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
                        projectionMatrix,
                    },
                ],
            };
            const frame = { getViewerPose: () => pose } as unknown as XRFrame;
            sessionManager.currentFrame = frame;
            sessionManager.onXRFrameObservable.notifyObservers(frame);
            return xrCamera.rigCameras[0].getProjectionMatrix();
        }

        it("reads the pose, each view, the render state and each view's target once per update and uses the next frame's values", () => {
            scene.useRightHandedSystem = true;
            const getRenderState = vi.fn(() => renderState);
            sessionManager.session = Object.defineProperty({ updateRenderState }, "renderState", { get: getRenderState }) as unknown as XRSession;
            const getRenderTarget = vi.spyOn(sessionManager, "getRenderTargetTextureForView");
            for (const displacement of [0, 2]) {
                getRenderState.mockClear();
                getRenderTarget.mockClear();
                const inputs = (["left", "right"] as const).map((eye, index) => {
                    const projection = buildXRProjection(true);
                    projection[5] = 1 + displacement + index;
                    const transform = { position: { x: displacement + index, y: 0, z: 0 }, orientation: Quaternion.Identity() };
                    const getTransform = vi.fn(() => transform);
                    const getProjection = vi.fn(() => projection);
                    const view = Object.defineProperties({ eye }, { transform: { get: getTransform }, projectionMatrix: { get: getProjection } });
                    return { view, getTransform, getProjection };
                });
                const views = inputs.map(({ view }) => view);
                const getViews = vi.fn(() => views);
                const getOrientationX = vi.fn(() => 0);
                const orientation = Object.defineProperty({ y: 0, z: 0, w: 1 }, "x", { get: getOrientationX });
                const getOrientation = vi.fn(() => orientation);
                const head = Object.defineProperty({ position: Vector3.Zero() }, "orientation", { get: getOrientation });
                const getHead = vi.fn(() => head);
                const pose = Object.defineProperties({ emulatedPosition: false }, { views: { get: getViews }, transform: { get: getHead } });
                const frame = { getViewerPose: () => pose } as unknown as XRFrame;
                sessionManager.currentFrame = frame;
                sessionManager.onXRFrameObservable.notifyObservers(frame);
                expect(getHead).toHaveBeenCalledTimes(1);
                expect(getOrientation).toHaveBeenCalledTimes(1);
                expect(getOrientationX).toHaveBeenCalledTimes(1);
                expect(getViews).toHaveBeenCalledTimes(1);
                expect(getRenderState).toHaveBeenCalledTimes(1);
                expect(getRenderTarget).toHaveBeenCalledTimes(2);
                inputs.forEach(({ getTransform, getProjection }, index) => {
                    expect(getTransform).toHaveBeenCalledTimes(1);
                    expect(getProjection).toHaveBeenCalledTimes(1);
                    expect(xrCamera.rigCameras[index].position.x).toBe(displacement + index);
                    expect(xrCamera.rigCameras[index].fov).toBeCloseTo(2 * Math.atan2(1, 1 + displacement + index));
                });
            }
        });

        it("still skips the update while a native runtime reports no orientation yet", () => {
            const projectionMatrix = buildXRProjection(true);
            const view = { eye: "left", transform: { position: { x: 1, y: 2, z: 3 }, orientation: { x: 0, y: 0, z: 0, w: 1 } }, projectionMatrix };
            const pose = { emulatedPosition: false, transform: { position: { x: 4, y: 5, z: 6 }, orientation: {} }, views: [view] };
            const frame = { getViewerPose: () => pose } as unknown as XRFrame;
            const rigPosition = xrCamera.rigCameras[0].position.clone();
            sessionManager.currentFrame = frame;
            sessionManager.onXRFrameObservable.notifyObservers(frame);
            expect(xrCamera.trackingState).toBe(WebXRTrackingState.TRACKING);
            expect(xrCamera.position.asArray()).toEqual([0, 0, 0]);
            expect(xrCamera.rigCameras[0].position.asArray()).toEqual(rigPosition.asArray());
        });

        // NDC z of the right-handed view-space point (0, 0, z) after the perspective divide.
        function ndcZ(matrix: Matrix, z: number): number {
            return Vector3.TransformCoordinatesFromFloatsToRef(0, 0, z, matrix, new Vector3()).z;
        }

        it("converts a [-1, 1] XR projection to [0, 1] on a half-Z engine", () => {
            scene.useRightHandedSystem = true; // isolate the depth-range conversion from the LH hand-toggle

            const result = driveViewUpdate(buildXRProjection(false, 0.1, 1000));

            expect(ndcZ(result, -0.1)).toBeCloseTo(0, 4); // near plane -> 0
            expect(ndcZ(result, -1000)).toBeCloseTo(1, 4); // far plane -> 1
        });

        it("uses the frame's active near plane while a camera minZ update is pending", () => {
            scene.useRightHandedSystem = true;
            const activeNear = renderState.depthNear;
            xrCamera.minZ = 1;

            const current = driveViewUpdate(buildXRProjection(false, activeNear));

            expect(updateRenderState).toHaveBeenCalledWith(expect.objectContaining({ depthNear: xrCamera.minZ }));
            expect(ndcZ(current, -activeNear)).toBeCloseTo(0, 4);

            renderState.depthNear = xrCamera.minZ;
            const next = driveViewUpdate(buildXRProjection(false, renderState.depthNear));

            expect(ndcZ(next, -renderState.depthNear)).toBeCloseTo(0, 4);
        });

        it("leaves an already [0, 1] XR projection unchanged on a half-Z engine (no double conversion)", () => {
            scene.useRightHandedSystem = true;

            const raw = buildXRProjection(true, 0.1, 1000);
            const result = driveViewUpdate(raw);

            // Still maps near -> 0 / far -> 1 (would be ~0.25 / ~1 if double-converted).
            expect(ndcZ(result, -0.1)).toBeCloseTo(0, 4);
            expect(ndcZ(result, -1000)).toBeCloseTo(1, 4);
            // And it is numerically the raw matrix (conversion skipped entirely).
            const rawMatrix = Matrix.FromArray(raw);
            for (let k = 0; k < 16; k++) {
                expect(result.m[k]).toBeCloseTo(rawMatrix.m[k], 6);
            }
        });

        it("never touches the projection on a non-half-Z (WebGL2) engine - byte identical", () => {
            Object.defineProperty(engine, "isNDCHalfZRange", { value: false });

            const raw = buildXRProjection(false, 0.1, 1000); // WebGL [-1, 1] convention
            const result = driveViewUpdate(raw); // default LH scene => hand-toggle applies

            // The projection only needs the handedness toggle.
            const expected = Matrix.FromArray(raw);
            expected.toggleProjectionMatrixHandInPlace();
            for (let k = 0; k < 16; k++) {
                expect(result.m[k]).toBe(expected.m[k]); // exact / byte-identical
            }
        });

        it("converts an asymmetric (off-center) [-1, 1] XR projection - real XR eye frusta", () => {
            scene.useRightHandedSystem = true;

            // Start from a symmetric [-1, 1] projection and introduce off-center x/y projection-plane offsets
            // (m[8], m[9]) to mimic a real, asymmetric XR eye frustum. These do not affect the depth mapping.
            const raw = buildXRProjection(false, 0.1, 1000);
            raw[8] = 0.2;
            raw[9] = -0.15;
            const result = driveViewUpdate(raw);

            // Depth still maps to [0, 1] despite the asymmetry...
            expect(ndcZ(result, -0.1)).toBeCloseTo(0, 4);
            expect(ndcZ(result, -1000)).toBeCloseTo(1, 4);
            // ...and the asymmetry (x/y offset columns) is preserved by the conversion (it only remaps the z column).
            expect(result.m[8]).toBeCloseTo(0.2, 6);
            expect(result.m[9]).toBeCloseTo(-0.15, 6);
        });

        it("guards depthNear <= 0: defaults to converting without producing NaN", () => {
            scene.useRightHandedSystem = true;
            renderState.depthNear = 0;

            const raw = buildXRProjection(false, 0.1, 1000);
            const result = driveViewUpdate(raw);

            for (let k = 0; k < 16; k++) {
                expect(Number.isNaN(result.m[k])).toBe(false);
            }
            // Guard forces conversion; result equals the raw matrix with the half-Z conversion applied.
            const expected = Matrix.FromArray(raw)._convertProjectionToHalfZRangeInPlace();
            for (let k = 0; k < 16; k++) {
                expect(result.m[k]).toBeCloseTo(expected.m[k], 6);
            }
        });

        it("_convertProjectionToHalfZRangeInPlace matches the engine's own half-Z builder", () => {
            // The @internal converter must reproduce exactly what PerspectiveFovRHToRef bakes in when halfZRange is set.
            const converted = new Matrix();
            Matrix.PerspectiveFovRHToRef(1.2, 1.5, 0.2, 500, converted, true, false); // [-1, 1]
            converted._convertProjectionToHalfZRangeInPlace();

            const reference = new Matrix();
            Matrix.PerspectiveFovRHToRef(1.2, 1.5, 0.2, 500, reference, true, true); // [0, 1]

            for (let k = 0; k < 16; k++) {
                expect(converted.m[k]).toBeCloseTo(reference.m[k], 6);
            }
        });

        it("disables multiview rendering when the XR pose only exposes a single view", () => {
            const multiviewTarget = { _texture: { isMultiview: true } } as unknown as ReturnType<WebXRSessionManager["getRenderTargetTextureForView"]>;
            vi.spyOn(sessionManager, "getRenderTargetTextureForView").mockReturnValue(multiviewTarget);

            driveViewUpdate(buildXRProjection(true));

            expect((xrCamera as any)._renderingMultiview).toBe(false);
            expect(xrCamera.rigCameras[0].outputRenderTarget).toBe(multiviewTarget);
            expect(xrCamera.outputRenderTarget).toBeNull();
        });
    });
});
