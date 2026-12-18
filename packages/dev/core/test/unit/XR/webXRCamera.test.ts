/**
 * @vitest-environment happy-dom
 */

import "core/Engines/Extensions/engine.multiview";
import { Engine, NullEngine } from "core/Engines";
import { ThinEngine } from "core/Engines/thinEngine";
import { WebGLHardwareTexture } from "core/Engines/WebGL/webGLHardwareTexture";
import { WebGLRenderTargetWrapper } from "core/Engines/WebGL/webGLRenderTargetWrapper";
import { PrepareDefinesForMultiview } from "core/Materials/materialHelper.functions";
import { MaterialDefines } from "core/Materials/materialDefines";
import { Scene } from "core/scene";
import { WebXRCamera } from "core/XR/webXRCamera";
import { WebXRLayers } from "core/XR/features/WebXRLayers.pure";
import { WebXRTrackingState } from "core/XR/webXRTypes";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { type Nullable } from "core/types";
import { Vector3, Quaternion, Matrix } from "core/Maths/math.vector";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Camera } from "core/Cameras/camera";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { PostProcessRenderPipeline } from "core/PostProcesses/RenderPipeline/postProcessRenderPipeline";
import { PostProcessRenderEffect } from "core/PostProcesses/RenderPipeline/postProcessRenderEffect";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { MultiviewPostProcessing } from "core/PostProcesses/multiviewPostProcessing";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import "core/Engines/Extensions/engine.multiview";
import "core/Shaders/pass.fragment";
import "core/Shaders/vrMultiviewToSingleview.fragment";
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

    describe("post-processes of the views", () => {
        beforeEach(() => {
            sessionManager.session = { renderState: { depthNear: 0.1 }, updateRenderState: vi.fn() } as unknown as XRSession;
        });

        // an XR frame whose viewer pose has this number of views (the session reports the views of the device in its first frames)
        function xrFrameWithViews(count: number) {
            const transform = { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } };
            const projectionMatrix = Float32Array.from(Matrix.PerspectiveFovRH(Math.PI / 2, 1, 0.1, 100).asArray());
            const eyes = ["left", "right", "none"];
            const pose = {
                emulatedPosition: false,
                transform,
                views: Array.from({ length: count }, (_, i) => ({ eye: eyes[i], transform, projectionMatrix })),
            };
            const frame = { getViewerPose: () => pose } as unknown as XRFrame;
            sessionManager.currentFrame = frame;
            sessionManager.onXRFrameObservable.notifyObservers(frame);
        }

        it("gives the post-processes attached to the camera to the rig cameras of the views reported after they were attached", () => {
            const postProcess = new PassPostProcess("pass", 1, xrCamera);
            expect(xrCamera.rigCameras.length).toBe(1);

            xrFrameWithViews(2);

            expect(xrCamera.rigCameras.length).toBe(2);
            for (const rigCamera of xrCamera.rigCameras) {
                expect(rigCamera._postProcesses).toEqual([postProcess]);
            }
        });

        it("gives the post-processes of a rendering pipeline attached to the camera to the rig cameras of the views reported after it was attached", () => {
            RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
            const postProcess = new PassPostProcess("pass", 1, null, undefined, engine);
            const pipeline = new PostProcessRenderPipeline(engine, "pipeline");
            pipeline.addEffect(new PostProcessRenderEffect(engine, "effect", () => postProcess));
            scene.postProcessRenderPipelineManager.addPipeline(pipeline);
            scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline("pipeline", xrCamera);

            xrFrameWithViews(2);

            for (const rigCamera of xrCamera.rigCameras) {
                expect(rigCamera._postProcesses).toEqual([postProcess]);
            }

            // and detaching the pipeline takes them from all the views
            scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline("pipeline", xrCamera);
            for (const rigCamera of xrCamera.rigCameras) {
                expect(rigCamera._getFirstPostProcess()).toBeNull();
            }
        });

        it("releases the targets in which the eyes rendered at once ran their post-processes when the session ends", () => {
            const postProcessing = new MultiviewPostProcessing(xrCamera);
            xrCamera._multiviewPostProcessing = postProcessing;
            const dispose = vi.spyOn(postProcessing, "dispose");

            sessionManager.onXRSessionEnded.notifyObservers(null);

            expect(dispose).toHaveBeenCalledTimes(1);
            expect(xrCamera._multiviewPostProcessing).toBeNull();
        });

        it("keeps the post-processes of the camera when the session removes a view", () => {
            xrFrameWithViews(2);
            const postProcess = new PassPostProcess("pass", 1, xrCamera);
            const dispose = vi.spyOn(postProcess, "dispose");
            const removedRigCamera = xrCamera.rigCameras[1];

            xrFrameWithViews(1);

            expect(removedRigCamera.isDisposed()).toBe(true);
            expect(dispose).not.toHaveBeenCalled();
            expect(xrCamera._postProcesses).toEqual([postProcess]);
            expect(xrCamera.rigCameras[0]._postProcesses).toEqual([postProcess]);

            // and a view added again gets them back
            xrFrameWithViews(2);
            expect(xrCamera.rigCameras[1]._postProcesses).toEqual([postProcess]);
        });

        it("keeps the post-processes attached to an eye itself when the views change, and disposes them with their eye", () => {
            xrFrameWithViews(2);
            const shared = new PassPostProcess("shared", 1, xrCamera);
            const [left, right] = xrCamera.rigCameras;
            // attached to the eyes themselves, by the application
            const leftOwn = new PassPostProcess("leftOwn", 1, left);
            const rightOwn = new PassPostProcess("rightOwn", 1, right);
            const disposed: string[] = [];
            for (const postProcess of [shared, leftOwn, rightOwn]) {
                postProcess.onDisposeObservable.add(() => disposed.push(postProcess.name));
            }
            expect(left._postProcesses).toEqual([shared, leftOwn]);

            // a view is added: the eyes are given the post-processes of the camera again, and keep their own
            xrFrameWithViews(3);
            expect(left._postProcesses).toEqual([shared, leftOwn]);
            expect(right._postProcesses).toEqual([shared, rightOwn]);
            expect(xrCamera.rigCameras[2]._postProcesses).toEqual([shared]);
            // and when the camera attaches or detaches a post-process
            const added = new PassPostProcess("added", 1, xrCamera);
            expect(right._postProcesses).toEqual([shared, added, rightOwn]);
            xrCamera.detachPostProcess(added);
            expect(right._postProcesses.filter((postProcess) => !!postProcess)).toEqual([shared, rightOwn]);

            // the right eye goes: its own post-process goes with it, the camera's stays
            xrFrameWithViews(1);
            expect(right.isDisposed()).toBe(true);
            expect(disposed).toEqual(["rightOwn"]);
            expect(xrCamera._postProcesses.filter((postProcess) => !!postProcess)).toEqual([shared]);
            expect(left._postProcesses.filter((postProcess) => !!postProcess)).toEqual([shared, leftOwn]);
        });

        it("runs the post-processes of each eye from a multiview layer, and releases their targets when the session renders the eyes one at a time", async () => {
            engine.getCaps().multiview = { framebufferTextureMultiviewOVR: () => {} } as any;
            // the session's layer: multiview, then one texture per view
            const multiviewLayer = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
            const viewTextures = [new RenderTargetTexture("left", 64, scene), new RenderTargetTexture("right", 64, scene)];
            let multiview = true;
            vi.spyOn(sessionManager, "getRenderTargetTextureForView").mockImplementation((view: XRView) =>
                multiview ? multiviewLayer : viewTextures[view.eye === "right" ? 1 : 0]
            );
            vi.spyOn(sessionManager, "trySetViewportForView").mockReturnValue(true);
            new PassPostProcess("pass", 1, xrCamera);
            scene.activeCamera = xrCamera;
            const finalizeFrame = vi.spyOn(scene.postProcessManager, "_finalizeFrame");

            // one view (the first frames of a session), then both
            xrFrameWithViews(1);
            xrFrameWithViews(2);
            expect(xrCamera._renderingMultiview).toBe(true);
            await scene.whenReadyAsync();
            finalizeFrame.mockClear();
            scene.render(false);

            const postProcessing = xrCamera._multiviewPostProcessing as any;
            expect(postProcessing._sceneColors.length).toBe(1);
            expect(finalizeFrame.mock.calls.map((call) => call[5])).toEqual([0, 1]);

            // the session renders the eyes one at a time
            multiview = false;
            xrFrameWithViews(2);
            scene.render(false);
            expect(xrCamera._renderingMultiview).toBe(false);
            expect(xrCamera._multiviewPostProcessing).toBeNull();
            expect(postProcessing._sceneColors.length).toBe(0);
        });

        it("gives the post-processes of the camera to the rig cameras of the dual eye debugging", () => {
            const postProcess = new PassPostProcess("pass", 1, xrCamera);

            xrCamera._updateForDualEyeDebugging();

            expect(xrCamera.rigCameras[1]._postProcesses).toEqual([postProcess]);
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
    });

    describe("multiview projection layer mono / one-view pose fallback", () => {
        const testGlobals = globalThis as typeof globalThis & { XRWebGLBinding?: unknown };
        let savedXRWebGLBinding: unknown;

        beforeEach(() => {
            savedXRWebGLBinding = testGlobals.XRWebGLBinding;
        });

        afterEach(() => {
            if (savedXRWebGLBinding === undefined) {
                delete testGlobals.XRWebGLBinding;
            } else {
                testGlobals.XRWebGLBinding = savedXRWebGLBinding;
            }
            vi.restoreAllMocks();
        });

        function setupWebGLMultiviewXRSession(textureArrayLength: number) {
            const multiviewExt = {
                framebufferTextureMultiviewOVR: vi.fn(),
                framebufferTextureMultisampleMultiviewOVR: vi.fn(),
            };
            const gl = {
                FRAMEBUFFER: 0x8d40,
                DRAW_FRAMEBUFFER: 0x8ca9,
                COLOR_ATTACHMENT0: 0x8ce0,
                DEPTH_ATTACHMENT: 0x8d00,
                DEPTH_STENCIL_ATTACHMENT: 0x821a,
                TEXTURE_2D: 0x0de1,
                TEXTURE_2D_ARRAY: 0x8c1a,
                RGBA8: 0x8058,
                DEPTH24_STENCIL8: 0x88f0,
                bindFramebuffer: vi.fn(),
                createFramebuffer: vi.fn(() => ({ name: "shellFb" }) as WebGLFramebuffer),
                deleteFramebuffer: vi.fn(),
                createTexture: vi.fn(() => ({ name: "shellTex" }) as WebGLTexture),
                deleteTexture: vi.fn(),
                bindTexture: vi.fn(),
                texStorage3D: vi.fn(),
                framebufferTexture2D: vi.fn(),
                framebufferTextureLayer: vi.fn(),
                viewport: vi.fn(),
            };

            const mvEngine = new NullEngine({
                renderHeight: 256,
                renderWidth: 256,
                textureSize: 256,
                deterministicLockstep: false,
                lockstepMaxSteps: 1,
                enableMultiview: true,
            });
            mvEngine._webGLVersion = 2.0;
            (mvEngine as any)._gl = gl;
            mvEngine.getCaps().multiview = multiviewExt;
            mvEngine.getCaps().oculusMultiview = null;
            mvEngine.getCaps().maxSamples = 1;
            vi.spyOn(mvEngine, "_releaseTexture").mockImplementation((texture) => (texture._hardwareTexture as Nullable<WebGLHardwareTexture>)?.release());
            vi.spyOn(mvEngine, "_createHardwareRenderTargetWrapper").mockImplementation(
                (multi, cube, size) => new WebGLRenderTargetWrapper(multi, cube, size, mvEngine, gl as unknown as WebGLRenderingContext)
            );
            // Exercise the real ThinEngine/Engine WebGL framebuffer binding paths.
            (mvEngine as any).bindFramebuffer = ThinEngine.prototype.bindFramebuffer.bind(mvEngine);
            (mvEngine as any).createMultiviewRenderTargetTexture = Engine.prototype.createMultiviewRenderTargetTexture.bind(mvEngine);
            (mvEngine as any).bindMultiviewFramebuffer = Engine.prototype.bindMultiviewFramebuffer.bind(mvEngine);
            (mvEngine as any)._bindUnboundFramebuffer = vi.fn((fb: Nullable<WebGLFramebuffer>) => {
                (mvEngine as any)._currentFramebuffer = fb;
                gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
            });
            (mvEngine as any)._viewport = vi.fn();

            const mvScene = new Scene(mvEngine);
            const mvSessionManager = new WebXRSessionManager(mvScene);
            vi.spyOn(mvSessionManager, "isNative", "get").mockReturnValue(false);
            const mvCamera = new WebXRCamera("mvXRCamera", mvScene, mvSessionManager);

            let currentSubImage: any = null;
            const projLayer = {
                textureWidth: 1170,
                textureHeight: 2532,
                textureArrayLength,
                destroy: vi.fn(),
            } as unknown as XRProjectionLayer;
            const createProjectionLayer = vi.fn(() => projLayer);
            const getViewSubImage = vi.fn(() => currentSubImage);
            const bindingCtor = vi.fn(function (this: any) {
                this.createProjectionLayer = createProjectionLayer;
                this.getViewSubImage = getViewSubImage;
            });
            bindingCtor.prototype.createProjectionLayer = createProjectionLayer;
            testGlobals.XRWebGLBinding = bindingCtor;

            const renderState: any = { depthNear: 0.1, depthFar: 1000 };
            mvSessionManager.session = Object.assign(new EventTarget(), {
                enabledFeatures: ["layers"],
                renderState,
                updateRenderState: vi.fn((state: any) => Object.assign(renderState, state)),
                end: vi.fn(),
            }) as unknown as XRSession;
            mvSessionManager.inXRSession = true;
            mvSessionManager.referenceSpace = { name: "ref" } as unknown as XRReferenceSpace;
            mvSessionManager.baseReferenceSpace = mvSessionManager.referenceSpace;
            mvSessionManager.viewerReferenceSpace = { name: "viewer" } as unknown as XRReferenceSpace;

            const layersFeature = new WebXRLayers(mvSessionManager, { preferMultiviewOnInit: true });
            expect(layersFeature.attach()).toBe(true);
            expect(createProjectionLayer).toHaveBeenCalledWith(expect.objectContaining({ textureType: "texture-array" }));

            const buildView = (eye: XREye): XRView =>
                ({
                    eye,
                    projectionMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0]),
                    transform: {
                        position: { x: 0, y: 0, z: 0, w: 1 },
                        orientation: { x: 0, y: 0, z: 0, w: 1 },
                    },
                }) as unknown as XRView;

            const driveFrame = (views: XRView[], subImage: any) => {
                currentSubImage = subImage;
                const frame = {
                    getViewerPose: () => ({
                        transform: {
                            position: { x: 0, y: 0, z: 0, w: 1 },
                            orientation: { x: 0, y: 0, z: 0, w: 1 },
                        },
                        views,
                    }),
                } as unknown as XRFrame;
                mvSessionManager.currentFrame = frame;
                mvSessionManager.onXRFrameObservable.notifyObservers(frame);
            };

            return {
                gl,
                multiviewExt,
                mvEngine,
                mvScene,
                mvSessionManager,
                mvCamera,
                layersFeature,
                buildView,
                driveFrame,
                dispose: () => {
                    layersFeature.dispose();
                    mvSessionManager.dispose();
                    mvScene.dispose();
                    mvEngine.dispose();
                },
            };
        }

        it("returns a single-view texture-array target with mono shaders and framebufferTextureLayer for a mono 1-layer WebGL projection layer", () => {
            const harness = setupWebGLMultiviewXRSession(1);
            try {
                // Mono session: projection layer reports textureArrayLength = 1, so base layer is not multiview.
                expect((harness.mvSessionManager._getBaseLayerWrapper() as any).isMultiview).toBe(false);

                const xrColor0 = { name: "monoColorArray0" } as WebGLTexture;
                const xrDepth0 = { name: "monoDepthArray0" } as WebGLTexture;
                const subImage = {
                    colorTexture: xrColor0,
                    depthStencilTexture: xrDepth0,
                    imageIndex: 0,
                    colorTextureWidth: 1170,
                    colorTextureHeight: 2532,
                    viewport: { x: 0, y: 0, width: 1170, height: 2532 },
                };

                harness.driveFrame([harness.buildView("none")], subImage);

                expect((harness.mvCamera as any)._renderingMultiview).toBe(false);
                expect(harness.mvCamera.outputRenderTarget).toBeNull();
                const target = harness.mvCamera.rigCameras[0].outputRenderTarget!;
                expect(target).not.toBeNull();
                expect(target.getViewCount()).toBe(1);
                expect(target._texture!.isMultiview).toBe(false);
                expect(target.renderTarget!.is2DArray).toBe(true);

                // Shader mode agrees: MULTIVIEW define stays false for the lone rig camera.
                const defines = new MaterialDefines();
                harness.mvScene._activeCamera = harness.mvCamera.rigCameras[0];
                PrepareDefinesForMultiview(harness.mvScene, defines);
                expect(defines.MULTIVIEW).toBe(false);

                // Transform update succeeds cleanly in mono mode without accessing rigCameras[1].
                expect(() => harness.mvScene.updateTransformMatrix()).not.toThrow();

                // Framebuffer binding attaches slice 0 via framebufferTextureLayer (never multiview, never TEXTURE_2D).
                harness.gl.framebufferTextureLayer.mockClear();
                harness.gl.framebufferTexture2D.mockClear();
                target._bindFrameBuffer();
                expect(harness.multiviewExt.framebufferTextureMultiviewOVR).not.toHaveBeenCalled();
                expect(harness.multiviewExt.framebufferTextureMultisampleMultiviewOVR).not.toHaveBeenCalled();
                expect(harness.gl.framebufferTexture2D).not.toHaveBeenCalled();
                expect(harness.gl.framebufferTextureLayer).toHaveBeenCalledWith(harness.gl.FRAMEBUFFER, harness.gl.COLOR_ATTACHMENT0, xrColor0, 0, 0);
                expect(harness.gl.framebufferTextureLayer).toHaveBeenCalledWith(harness.gl.FRAMEBUFFER, harness.gl.DEPTH_ATTACHMENT, xrDepth0, 0, 0);

                // Swapchain rotation reuses the target and re-attaches via framebufferTextureLayer without deleting XR textures.
                const xrColor1 = { name: "monoColorArray1" } as WebGLTexture;
                const xrDepth1 = { name: "monoDepthArray1" } as WebGLTexture;
                harness.gl.framebufferTextureLayer.mockClear();
                harness.driveFrame([harness.buildView("none")], { ...subImage, colorTexture: xrColor1, depthStencilTexture: xrDepth1 });
                expect(harness.mvCamera.rigCameras[0].outputRenderTarget).toBe(target);
                expect(harness.gl.framebufferTextureLayer).toHaveBeenCalledWith(harness.gl.FRAMEBUFFER, harness.gl.COLOR_ATTACHMENT0, xrColor1, 0, 0);
                expect(harness.gl.framebufferTexture2D).not.toHaveBeenCalled();

                harness.dispose();
                const deleted = harness.gl.deleteTexture.mock.calls.map((c) => c[0]);
                expect(deleted).not.toContain(xrColor0);
                expect(deleted).not.toContain(xrDepth0);
                expect(deleted).not.toContain(xrColor1);
                expect(deleted).not.toContain(xrDepth1);
            } finally {
                if (!harness.mvEngine.isDisposed) {
                    harness.dispose();
                }
            }
        });

        it("switches a 2-layer multiview WebGL projection layer cleanly between 1-view single-view and 2-view multiview poses", () => {
            const harness = setupWebGLMultiviewXRSession(2);
            try {
                expect((harness.mvSessionManager._getBaseLayerWrapper() as any).isMultiview).toBe(true);

                const xrColor = { name: "stereoColorArray" } as WebGLTexture;
                const xrDepth = { name: "stereoDepthArray" } as WebGLTexture;
                const subImage = {
                    colorTexture: xrColor,
                    depthStencilTexture: xrDepth,
                    imageIndex: 0,
                    colorTextureWidth: 1170,
                    colorTextureHeight: 2532,
                    viewport: { x: 0, y: 0, width: 1170, height: 2532 },
                };

                // Frame 1: one-view pose (even with eye === "left") gets a genuinely single-view target.
                harness.driveFrame([harness.buildView("left")], subImage);
                expect((harness.mvCamera as any)._renderingMultiview).toBe(false);
                expect(harness.mvCamera.outputRenderTarget).toBeNull();
                const singleTarget = harness.mvCamera.rigCameras[0].outputRenderTarget!;
                expect(singleTarget.getViewCount()).toBe(1);
                expect(singleTarget._texture!.isMultiview).toBe(false);

                const defines = new MaterialDefines();
                harness.mvScene._activeCamera = harness.mvCamera.rigCameras[0];
                PrepareDefinesForMultiview(harness.mvScene, defines);
                expect(defines.MULTIVIEW).toBe(false);

                harness.gl.framebufferTextureLayer.mockClear();
                singleTarget._bindFrameBuffer();
                expect(harness.multiviewExt.framebufferTextureMultiviewOVR).not.toHaveBeenCalled();
                expect(harness.gl.framebufferTextureLayer).toHaveBeenCalledWith(harness.gl.FRAMEBUFFER, harness.gl.COLOR_ATTACHMENT0, xrColor, 0, 0);
                expect(harness.gl.framebufferTextureLayer).toHaveBeenCalledWith(harness.gl.FRAMEBUFFER, harness.gl.DEPTH_ATTACHMENT, xrDepth, 0, 0);

                // Frame 2: two-view stereo pose upgrades to a real 2-view MultiviewRenderTarget.
                harness.driveFrame([harness.buildView("left"), harness.buildView("right")], subImage);
                expect((harness.mvCamera as any)._renderingMultiview).toBe(true);
                const stereoTarget = harness.mvCamera.outputRenderTarget!;
                expect(stereoTarget).not.toBeNull();
                expect(stereoTarget.getViewCount()).toBe(2);
                expect(stereoTarget._texture!.isMultiview).toBe(true);
                expect(harness.mvCamera.rigCameras[0].outputRenderTarget).toBeNull();

                harness.mvScene._activeCamera = harness.mvCamera;
                PrepareDefinesForMultiview(harness.mvScene, defines);
                expect(defines.MULTIVIEW).toBe(true);

                stereoTarget._bindFrameBuffer();
                expect(harness.multiviewExt.framebufferTextureMultiviewOVR).toHaveBeenCalledWith(harness.gl.DRAW_FRAMEBUFFER, harness.gl.COLOR_ATTACHMENT0, xrColor, 0, 0, 2);
                expect(harness.multiviewExt.framebufferTextureMultiviewOVR).toHaveBeenCalledWith(
                    harness.gl.DRAW_FRAMEBUFFER,
                    harness.gl.DEPTH_STENCIL_ATTACHMENT,
                    xrDepth,
                    0,
                    0,
                    2
                );

                // Frame 3: returning to a 1-view pose clears parent outputRenderTarget and binds slice imageIndex = 1 via single-view attachment.
                harness.multiviewExt.framebufferTextureMultiviewOVR.mockClear();
                harness.gl.framebufferTextureLayer.mockClear();
                harness.driveFrame([harness.buildView("left")], { ...subImage, imageIndex: 1 });
                expect((harness.mvCamera as any)._renderingMultiview).toBe(false);
                expect(harness.mvCamera.outputRenderTarget).toBeNull();
                const singleTargetSlice1 = harness.mvCamera.rigCameras[0].outputRenderTarget!;
                expect(singleTargetSlice1.getViewCount()).toBe(1);
                expect(singleTargetSlice1._texture!.isMultiview).toBe(false);

                harness.mvScene._activeCamera = harness.mvCamera.rigCameras[0];
                PrepareDefinesForMultiview(harness.mvScene, defines);
                expect(defines.MULTIVIEW).toBe(false);

                harness.gl.framebufferTextureLayer.mockClear();
                singleTargetSlice1._bindFrameBuffer();
                expect(harness.multiviewExt.framebufferTextureMultiviewOVR).not.toHaveBeenCalled();
                expect(harness.gl.framebufferTextureLayer).toHaveBeenCalledWith(harness.gl.FRAMEBUFFER, harness.gl.COLOR_ATTACHMENT0, xrColor, 0, 1);
                expect(harness.gl.framebufferTextureLayer).toHaveBeenCalledWith(harness.gl.FRAMEBUFFER, harness.gl.DEPTH_ATTACHMENT, xrDepth, 0, 1);
            } finally {
                harness.dispose();
            }
        });
    });
});
