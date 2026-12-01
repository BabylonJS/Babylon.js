import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Engines/Extensions/engine.multiRender";
import "core/Shaders/postprocess.vertex";
import "core/Shaders/pass.fragment";
import "core/Shaders/screenSpaceReflection2.fragment";
import "core/Shaders/motionBlur.fragment";
import "core/Shaders/taa.fragment";
import "core/Shaders/volumetricLightingBlendVolume.fragment";
import "core/Shaders/volumetricLightingRenderVolume.vertex";
import "core/Shaders/volumetricLightingRenderVolume.fragment";
import "core/Shaders/iblShadowVoxelTracing.fragment";
import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { ComputeViewportClipToTargetClipToRef, GetCameraEyes, GetViewportRectToRef } from "core/Cameras/cameraEyes.functions";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FrameGraphRenderContext } from "core/FrameGraph/frameGraphRenderContext";
import { type FrameGraphTextureCreationOptions, type FrameGraphTextureHandle } from "core/FrameGraph/frameGraphTypes";
import { FrameGraphMotionBlurTask } from "core/FrameGraph/Tasks/PostProcesses/motionBlurTask";
import { type FrameGraphPostProcessTask } from "core/FrameGraph/Tasks/PostProcesses/postProcessTask";
import { FrameGraphSSRTask } from "core/FrameGraph/Tasks/PostProcesses/ssrTask";
import { FrameGraphTAATask } from "core/FrameGraph/Tasks/PostProcesses/taaTask";
import { FrameGraphVolumetricLightingBlendVolumeTask } from "core/FrameGraph/Tasks/PostProcesses/volumetricLightingBlendVolumeTask";
import { FrameGraphVolumetricLightingTask } from "core/FrameGraph/Tasks/PostProcesses/volumetricLightingTask";
import { FrameGraphObjectRendererTask } from "core/FrameGraph/Tasks/Rendering/objectRendererTask";
import { FrameGraphIblShadowsTracingTask } from "core/FrameGraph/Tasks/Rendering/iblShadows/iblShadowsTracingTask";
import { type IViewportLike } from "core/Maths/math.like";
import { Matrix, Vector3, Vector4 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { Scene } from "core/scene";
import { CreateOffAxisStereoCamera } from "../PostProcesses/helpers/stereoCameras";

const Width = 256;
const Height = 128;

/** A view-space point (left handed) projected by a projection, to the normalized device coordinates */
function project(point: Vector4, projection: Matrix): Vector4 {
    const clip = Vector4.TransformCoordinates(new Vector3(point.x, point.y, point.z), projection);
    return new Vector4(clip.x / clip.w, clip.y / clip.w, clip.z / clip.w, 1);
}

/** The normalized device coordinates of the whole target where an eye renders a point of its view */
function ndcInTarget(eye: Camera, viewPoint: Vector4): { x: number; y: number } {
    const ndc = project(viewPoint, eye.getProjectionMatrix());
    const vp = eye.viewport;
    return { x: ((ndc.x * 0.5 + 0.5) * vp.width + vp.x) * 2 - 1, y: ((ndc.y * 0.5 + 0.5) * vp.height + vp.y) * 2 - 1 };
}

/** The eyes of a stereo camera rendering side by side, as the eyes of an XR camera rendering to the framebuffer of a WebXR layer */
function CreateSideBySideStereoCamera(scene: Scene) {
    const stereo = CreateOffAxisStereoCamera(scene);
    stereo.left.viewport = new Viewport(0, 0, 0.5, 1);
    stereo.right.viewport = new Viewport(0.5, 0, 0.5, 1);
    return stereo;
}

function recordingEffect() {
    const matrices: Record<string, Matrix[]> = {};
    const effect = new Proxy({} as Record<string | symbol, unknown>, {
        get: (target, property) => {
            if (property === "setMatrix") {
                return (name: string, matrix: Matrix) => {
                    (matrices[name] ??= []).push(matrix.clone());
                };
            }
            if (property === "isReady") {
                return () => true;
            }
            if (!(property in target)) {
                target[property] = vi.fn();
            }
            return target[property];
        },
    });
    return { effect, matrices };
}

describe("Camera eyes helpers", () => {
    it("map the clip space of a viewport to the clip space of the whole target", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const { left, right } = CreateSideBySideStereoCamera(scene);
        const viewPoint = new Vector4(0.3, -0.2, 2, 1);

        for (const eye of [left, right]) {
            const clipToTarget = ComputeViewportClipToTargetClipToRef(eye.viewport, Width, Height, new Matrix());
            const ndc = project(viewPoint, eye.getProjectionMatrix().multiply(clipToTarget));
            const expected = ndcInTarget(eye, viewPoint);
            expect(ndc.x).toBeCloseTo(expected.x, 5);
            expect(ndc.y).toBeCloseTo(expected.y, 5);
            // the depth is unchanged
            expect(ndc.z).toBeCloseTo(project(viewPoint, eye.getProjectionMatrix()).z, 6);
        }

        expect(ComputeViewportClipToTargetClipToRef(new Viewport(0, 0, 1, 1), Width, Height, new Matrix()).isIdentity()).toBe(true);
        expect(GetViewportRectToRef(right.viewport, 257, Height, { x: 0, y: 0, width: 0, height: 0 })).toEqual({ x: 128, y: 0, width: 128, height: Height });

        scene.dispose();
        engine.dispose();
    });

    it("give the eyes rendered one at a time only", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const mono = new FreeCamera("mono", Vector3.Zero(), scene);
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);

        expect(GetCameraEyes(mono)).toBeNull();
        expect(GetCameraEyes(null)).toBeNull();
        expect(GetCameraEyes(camera)).toEqual([left, right]);
        camera._renderingMultiview = true;
        expect(GetCameraEyes(camera)).toBeNull();
        camera._renderingMultiview = false;

        scene.dispose();
        engine.dispose();
    });
});

describe("Frame graph post-process tasks with the eyes of a stereo camera", () => {
    let engine: NullEngine;
    let scene: Scene;
    let frameGraph: FrameGraph;
    let scissors: Array<IViewportLike | null>;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: Width, renderHeight: Height, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().dualSourceBlending = true;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        scene = new Scene(engine);
        frameGraph = new FrameGraph(scene);
        scissors = [];
        vi.spyOn(FrameGraphRenderContext.prototype, "_setScissor").mockImplementation((rect) => {
            scissors.push(rect ? { ...rect } : null);
        });
        vi.spyOn(FrameGraphRenderContext.prototype, "applyFullScreenEffect").mockImplementation((_drawWrapper, customBindings) => {
            customBindings?.();
            return true;
        });
        vi.spyOn(FrameGraphRenderContext.prototype, "bindTextureHandle").mockImplementation(() => {});
        vi.spyOn(FrameGraphRenderContext.prototype, "setTextureSamplingMode").mockImplementation(() => {});
        vi.spyOn(FrameGraphRenderContext.prototype, "bindRenderTarget").mockImplementation(() => {});
        vi.spyOn(FrameGraphRenderContext.prototype, "restoreDefaultFramebuffer").mockImplementation(() => {});
        // the null engine does not create the textures of the frame graph
        vi.spyOn(frameGraph.textureManager, "_allocateTextures").mockImplementation(() => {});
        vi.spyOn(FrameGraphRenderContext.prototype, "createRenderTarget").mockImplementation(() => ({ renderTargetWrapper: undefined, dispose: () => {} }) as never);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        frameGraph.dispose();
        scene.dispose();
        engine.dispose();
    });

    function createTexture(name: string, type = Constants.TEXTURETYPE_UNSIGNED_BYTE): FrameGraphTextureHandle {
        const options: FrameGraphTextureCreationOptions = {
            size: { width: Width, height: Height },
            options: {
                createMipMaps: false,
                types: [type],
                formats: [Constants.TEXTUREFORMAT_RGBA],
                samples: 1,
                useSRGBBuffers: [false],
                creationFlags: [0],
                labels: [name],
            },
            sizeIsPercentage: false,
        };
        return frameGraph.textureManager.createRenderTargetTexture(name, options);
    }

    async function executeWithEffect(task: FrameGraphPostProcessTask) {
        frameGraph.addTask(task);
        await frameGraph.buildAsync(false);
        const recording = recordingEffect();
        task.drawWrapper.effect = recording.effect as never;
        frameGraph.execute();
        return recording.matrices;
    }

    function createSSRTask(camera: Camera) {
        const task = new FrameGraphSSRTask("ssr", frameGraph);
        task.sourceTexture = createTexture("source");
        task.normalTexture = createTexture("normal");
        task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
        task.reflectivityTexture = createTexture("reflectivity");
        task.camera = camera;
        return task;
    }

    it("reflects each eye with its matrices, projecting to the coordinates of the whole textures, in its viewport", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        const task = createSSRTask(camera);

        const matrices = await executeWithEffect(task);

        expect(matrices["projection"]).toHaveLength(2);
        expect(matrices["view"][0].equals(left.getViewMatrix())).toBe(true);
        expect(matrices["view"][1].equals(right.getViewMatrix())).toBe(true);
        const viewPoint = new Vector4(0.3, -0.2, 2, 1);
        [left, right].forEach((eye, index) => {
            const ndc = project(viewPoint, matrices["projection"][index]);
            const expected = ndcInTarget(eye, viewPoint);
            expect(ndc.x).toBeCloseTo(expected.x, 5);
            expect(ndc.y).toBeCloseTo(expected.y, 5);
            // the inverse reconstructs the view position from the coordinates of the whole textures
            const back = Vector3.TransformCoordinates(new Vector3(ndc.x, ndc.y, ndc.z), matrices["invProjectionMatrix"][index]);
            expect(back.x).toBeCloseTo(viewPoint.x, 4);
            expect(back.z).toBeCloseTo(viewPoint.z, 4);
        });
        expect(scissors).toEqual([{ x: 0, y: 0, width: 128, height: Height }, { x: 128, y: 0, width: 128, height: Height }, null]);
        // the post-process is left without eye transformation for its other users
        expect(task._currentEye).toBeNull();
    });

    it("applies the screen space reflections of a camera without rig once, as before", async () => {
        const camera = new FreeCamera("mono", new Vector3(0, 1, -5), scene);
        const task = createSSRTask(camera);

        const matrices = await executeWithEffect(task);

        expect(matrices["projection"]).toHaveLength(1);
        expect(matrices["projection"][0].equals(camera.getProjectionMatrix())).toBe(true);
        expect(scissors).toEqual([]);
        expect(task.postProcess._clipToTarget).toBeNull();
    });

    it("blurs the motion of each eye with its matrices and its own previous view-projection (screen based)", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        const task = new FrameGraphMotionBlurTask("motionBlur", frameGraph);
        task.postProcess.isObjectBased = false;
        task.sourceTexture = createTexture("source");
        task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
        task.camera = camera;

        const matrices = await executeWithEffect(task);

        expect(matrices["inverseViewProjection"]).toHaveLength(2);
        const world = new Vector3(0.4, 1.5, 1);
        [left, right].forEach((eye, index) => {
            const viewPoint = Vector3.TransformCoordinates(world, eye.getViewMatrix());
            const expected = ndcInTarget(eye, new Vector4(viewPoint.x, viewPoint.y, viewPoint.z, 1));
            const ndcDepth = project(new Vector4(viewPoint.x, viewPoint.y, viewPoint.z, 1), eye.getProjectionMatrix()).z;
            const back = Vector3.TransformCoordinates(new Vector3(expected.x, expected.y, ndcDepth), matrices["inverseViewProjection"][index]);
            expect(back.x).toBeCloseTo(world.x, 3);
            expect(back.y).toBeCloseTo(world.y, 3);
            expect(back.z).toBeCloseTo(world.z, 3);
        });

        // in the next frame, each eye reprojects with its own previous view-projection
        frameGraph.execute();
        const leftViewProjection = Matrix.Invert(matrices["inverseViewProjection"][0]);
        const rightViewProjection = Matrix.Invert(matrices["inverseViewProjection"][1]);
        expect(matrices["prevViewProjection"][2].asArray().every((v, i) => Math.abs(v - leftViewProjection.m[i]) < 1e-4)).toBe(true);
        expect(matrices["prevViewProjection"][3].asArray().every((v, i) => Math.abs(v - rightViewProjection.m[i]) < 1e-4)).toBe(true);
    });

    it.each(["a camera rendering a single view", "an eye rendering its own texture"])(
        "blurs the motion of the camera given to the task with its matrices, not the active camera's: %s",
        async (kind) => {
            const active = new FreeCamera("active", new Vector3(3, 2, -8), scene);
            scene.activeCamera = active;
            scene.updateTransformMatrix();
            const given = kind === "an eye rendering its own texture" ? CreateOffAxisStereoCamera(scene).right : new FreeCamera("given", new Vector3(-1, 1, -5), scene);
            if (kind === "an eye rendering its own texture") {
                // (its own layer of a WebXR projection layer: the whole texture)
                given.viewport = new Viewport(0, 0, 1, 1);
            }
            const task = new FrameGraphMotionBlurTask("motionBlur", frameGraph);
            task.postProcess.isObjectBased = false;
            task.sourceTexture = createTexture("source");
            task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
            task.camera = given;

            const matrices = await executeWithEffect(task);

            expect(scissors).toEqual([]);
            expect(matrices["inverseViewProjection"]).toHaveLength(1);
            const expected = Matrix.Invert(given.getViewMatrix().multiply(given.getProjectionMatrix()));
            expect(matrices["inverseViewProjection"][0].asArray().every((v, i) => Math.abs(v - expected.m[i]) < 1e-5)).toBe(true);
            expect(matrices["projection"][0].equals(given.getProjectionMatrix())).toBe(true);
        }
    );

    it("blurs the motion of the active camera when the task is given no camera, as before", async () => {
        const active = new FreeCamera("active", new Vector3(3, 2, -8), scene);
        scene.activeCamera = active;
        scene.updateTransformMatrix();
        const task = new FrameGraphMotionBlurTask("motionBlur", frameGraph);
        task.postProcess.isObjectBased = false;
        task.sourceTexture = createTexture("source");
        task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);

        const matrices = await executeWithEffect(task);

        const expected = Matrix.Invert(scene.getTransformMatrix());
        expect(matrices["inverseViewProjection"][0].asArray().every((v, i) => Math.abs(v - expected.m[i]) < 1e-5)).toBe(true);
    });

    it("computes the extinction of the volumetric lighting of each eye with its projection", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        const task = new FrameGraphVolumetricLightingBlendVolumeTask("blend", frameGraph, true);
        task.sourceTexture = createTexture("volume");
        task.targetTexture = createTexture("target");
        task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
        task.camera = camera;

        const matrices = await executeWithEffect(task);

        expect(matrices["invProjection"]).toHaveLength(2);
        const viewPoint = new Vector4(-0.5, 0.2, 3, 1);
        [left, right].forEach((eye, index) => {
            const expected = ndcInTarget(eye, viewPoint);
            const ndcDepth = project(viewPoint, eye.getProjectionMatrix()).z;
            const back = Vector3.TransformCoordinates(new Vector3(expected.x, expected.y, ndcDepth), matrices["invProjection"][index]);
            expect(back.x).toBeCloseTo(viewPoint.x, 4);
            expect(back.y).toBeCloseTo(viewPoint.y, 4);
            expect(back.z).toBeCloseTo(viewPoint.z, 4);
        });
    });

    it("blends the volumetric lighting without extinction once", async () => {
        const { camera } = CreateSideBySideStereoCamera(scene);
        const task = new FrameGraphVolumetricLightingBlendVolumeTask("blend", frameGraph, false);
        task.sourceTexture = createTexture("volume");
        task.targetTexture = createTexture("target");
        task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
        task.camera = camera;

        await executeWithEffect(task);

        expect(scissors).toEqual([]);
    });

    it("reconstructs the positions of the lighting volume of each eye with its view-projection, in its viewport", () => {
        const { left, right } = CreateSideBySideStereoCamera(scene);
        const task = new FrameGraphVolumetricLightingTask("volumetric", frameGraph);
        const internals = task as unknown as {
            _volumeTextureWidth: number;
            _volumeTextureHeight: number;
            _bindInverseViewProjection: (effect: unknown) => void;
        };
        internals._volumeTextureWidth = Width;
        internals._volumeTextureHeight = Height;
        const world = new Vector3(0.4, 1.5, 1);

        for (const eye of [left, right]) {
            // as the object renderer task renders an eye: detached from its camera, active, with its transformation
            const rigParent = eye.rigParent;
            eye.rigParent = undefined;
            scene._activeCamera = eye;
            scene.setTransformMatrix(eye.getViewMatrix(), eye.getProjectionMatrix());
            const { effect, matrices } = recordingEffect();

            internals._bindInverseViewProjection(effect);

            eye.rigParent = rigParent;
            const viewPoint = Vector3.TransformCoordinates(world, eye.getViewMatrix());
            const expected = ndcInTarget(eye, new Vector4(viewPoint.x, viewPoint.y, viewPoint.z, 1));
            const ndcDepth = project(new Vector4(viewPoint.x, viewPoint.y, viewPoint.z, 1), eye.getProjectionMatrix()).z;
            const back = Vector3.TransformCoordinates(new Vector3(expected.x, expected.y, ndcDepth), matrices["invViewProjection"][0]);
            expect(back.x).toBeCloseTo(world.x, 3);
            expect(back.y).toBeCloseTo(world.y, 3);
            expect(back.z).toBeCloseTo(world.z, 3);
        }

        task.dispose();
    });

    it("traces the IBL shadows of each eye with its matrices, in its viewport", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        const task = new FrameGraphIblShadowsTracingTask("trace", frameGraph);
        task.camera = camera;
        task.voxelGridTexture = createTexture("voxels");
        task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
        task.normalTexture = createTexture("normal");
        task.icdfTexture = createTexture("icdf");
        task.blueNoiseTexture = createTexture("noise");
        frameGraph.addTask(task);
        await frameGraph.buildAsync(false);
        const { effect, matrices } = recordingEffect();
        task.postProcess.drawWrapper.effect = effect as never;

        frameGraph.execute();

        expect(matrices["projMtx"]).toHaveLength(2);
        expect(matrices["viewMtx"][0].equals(left.getViewMatrix())).toBe(true);
        expect(matrices["viewMtx"][1].equals(right.getViewMatrix())).toBe(true);
        const world = new Vector3(0.4, 1.5, 1);
        [left, right].forEach((eye, index) => {
            const viewPoint = Vector3.TransformCoordinates(world, eye.getViewMatrix());
            const ndc = project(new Vector4(viewPoint.x, viewPoint.y, viewPoint.z, 1), matrices["projMtx"][index]);
            const expected = ndcInTarget(eye, new Vector4(viewPoint.x, viewPoint.y, viewPoint.z, 1));
            expect(ndc.x).toBeCloseTo(expected.x, 5);
            expect(ndc.y).toBeCloseTo(expected.y, 5);
            const back = Vector3.TransformCoordinates(new Vector3(ndc.x, ndc.y, ndc.z), matrices["invVPMtx"][index]);
            expect(back.x).toBeCloseTo(world.x, 3);
            expect(back.y).toBeCloseTo(world.y, 3);
            expect(back.z).toBeCloseTo(world.z, 3);
        });
        expect(scissors).toEqual([{ x: 0, y: 0, width: 128, height: Height }, { x: 128, y: 0, width: 128, height: Height }, null]);
    });

    it("traces the IBL shadows of a camera without rig once, as before", async () => {
        const camera = new FreeCamera("mono", new Vector3(0, 1, -5), scene);
        const task = new FrameGraphIblShadowsTracingTask("trace", frameGraph);
        task.camera = camera;
        task.voxelGridTexture = createTexture("voxels");
        task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
        task.normalTexture = createTexture("normal");
        task.icdfTexture = createTexture("icdf");
        task.blueNoiseTexture = createTexture("noise");
        frameGraph.addTask(task);
        await frameGraph.buildAsync(false);
        const { effect, matrices } = recordingEffect();
        task.postProcess.drawWrapper.effect = effect as never;

        frameGraph.execute();

        expect(matrices["projMtx"]).toHaveLength(1);
        expect(matrices["projMtx"][0].equals(camera.getProjectionMatrix())).toBe(true);
        expect(matrices["invVPMtx"][0].asArray().every((v, i) => Math.abs(v - Matrix.Invert(camera.getTransformationMatrix()).m[i]) < 1e-5)).toBe(true);
        expect(scissors).toEqual([]);
    });

    it("jitters both eyes with the same sample, sized to their viewport", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = camera;
        const unjittered = [left.getProjectionMatrix().clone(), right.getProjectionMatrix().clone()];
        const objectRendererTask = new FrameGraphObjectRendererTask("objects", frameGraph, scene);
        objectRendererTask.targetTexture = createTexture("color");
        objectRendererTask.camera = camera;
        objectRendererTask.objectList = { meshes: [], particleSystems: [] };
        const taaTask = new FrameGraphTAATask("taa", frameGraph);
        taaTask.sourceTexture = objectRendererTask.outputTexture;
        taaTask.objectRendererTask = objectRendererTask;
        frameGraph.addTask(objectRendererTask);
        frameGraph.addTask(taaTask);
        await frameGraph.buildAsync(false);
        taaTask.drawWrapper.effect = recordingEffect().effect as never;
        const jitters: number[][] = [];
        objectRendererTask.objectRenderer.onBeforeRenderObservable.add(() => {
            const eye = objectRendererTask.objectRenderer.activeCamera!;
            const index = eye === left ? 0 : 1;
            const m = eye.getProjectionMatrix().m;
            jitters.push([m[8] - unjittered[index].m[8], m[9] - unjittered[index].m[9]]);
        });

        frameGraph.execute();

        expect(jitters).toHaveLength(2);
        expect(jitters[0][0]).toBeCloseTo(jitters[1][0], 6);
        expect(jitters[0][1]).toBeCloseTo(jitters[1][1], 6);
        expect(Math.abs(jitters[0][0]) + Math.abs(jitters[0][1])).toBeGreaterThan(0);
        // the eyes render in halves of the texture: the jitter spans their pixels (without resetting the histories)
        const jitterSize = taaTask.postProcess as unknown as { _cameraTextureWidth: number; _cameraTextureHeight: number };
        expect(jitterSize._cameraTextureWidth).toBe(Width / 2);
        expect(jitterSize._cameraTextureHeight).toBe(Height);
        // the eyes are attached to their camera again
        expect(left.rigParent).toBe(camera);
        expect(right.rigParent).toBe(camera);
    });

    function createTAATasks(camera: Camera) {
        const objectRendererTask = new FrameGraphObjectRendererTask("objects", frameGraph, scene);
        objectRendererTask.targetTexture = createTexture("color");
        objectRendererTask.camera = camera;
        objectRendererTask.objectList = { meshes: [], particleSystems: [] };
        const taaTask = new FrameGraphTAATask("taa", frameGraph);
        taaTask.sourceTexture = objectRendererTask.outputTexture;
        taaTask.objectRendererTask = objectRendererTask;
        frameGraph.addTask(objectRendererTask);
        frameGraph.addTask(taaTask);
        return taaTask;
    }

    // the history weight of each resolve of a frame (1 drops the accumulated color), with the rectangle it is restricted to
    async function recordResolves(taaTask: FrameGraphTAATask) {
        await frameGraph.buildAsync(false);
        const recording = recordingEffect();
        taaTask.drawWrapper.effect = recording.effect as never;
        const setFloat = (recording.effect as unknown as { setFloat: ReturnType<typeof vi.fn> }).setFloat;
        return () => {
            setFloat.mockClear();
            scissors.length = 0;
            frameGraph.execute();
            const factors = setFloat.mock.calls.filter((call) => call[0] === "factor").map((call) => call[1]);
            return { factors, scissors: scissors.slice() };
        };
    }

    it("resolves the TAA of each eye in its rectangle, with the history validity and the movement of the eye", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        const execute = await recordResolves(taaTask);
        const factor = taaTask.postProcess.factor;
        const halves = [{ x: 0, y: 0, width: Width / 2, height: Height }, { x: Width / 2, y: 0, width: Width / 2, height: Height }, null];

        // each eye drops its history at its first resolve, then accumulates
        expect(execute()).toEqual({ factors: [1, 1], scissors: halves });
        expect(execute()).toEqual({ factors: [factor, factor], scissors: halves });

        // a cut in the right eye only: the left eye keeps its accumulation
        right.resetViewHistory();
        expect(execute().factors).toEqual([factor, 1]);
        expect(execute().factors).toEqual([factor, factor]);

        // the left eye moves (its history is dropped while it moves, when the TAA is disabled on camera move): the right eye keeps its own
        taaTask.postProcess.disableOnCameraMove = true;
        (left as unknown as { _hasMoved: boolean })._hasMoved = true;
        (right as unknown as { _hasMoved: boolean })._hasMoved = false;
        expect(execute().factors).toEqual([1, factor]);
        expect(left.rigParent).toBe(camera);
    });

    // the null engine allocates no texture: each build gives the history textures new objects, as the texture manager creates them again
    function allocateHistoryTexturesOnBuild() {
        vi.mocked(frameGraph.textureManager._allocateTextures).mockImplementation(() => {
            frameGraph.textureManager._historyTextures.forEach((entry) => {
                entry.textures[0] = { name: "ping" } as never;
                entry.textures[1] = { name: "pong" } as never;
            });
        });
    }

    it.each([
        ["a stereo camera", true],
        ["a camera without rig", false],
    ])("drops every history when the graph is rebuilt at the same size, or the context is restored, for %s", async (_name, stereo) => {
        const camera = stereo ? CreateSideBySideStereoCamera(scene).camera : new FreeCamera("mono", new Vector3(0, 1, -5), scene);
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        allocateHistoryTexturesOnBuild();
        let execute = await recordResolves(taaTask);
        const factor = taaTask.postProcess.factor;
        const dropped = stereo ? [1, 1] : [1];
        const accumulated = stereo ? [factor, factor] : [factor];

        expect(execute().factors).toEqual(dropped);
        // (the history textures swap in every frame: the same allocation)
        expect(execute().factors).toEqual(accumulated);
        expect(execute().factors).toEqual(accumulated);

        // the graph is rebuilt, at the same size: new history textures
        execute = await recordResolves(taaTask);
        expect(execute().factors).toEqual(dropped);
        expect(execute().factors).toEqual(accumulated);

        // a lost context loses the content of the history textures
        engine.onContextRestoredObservable.notifyObservers(engine);
        expect(execute().factors).toEqual(dropped);
        expect(execute().factors).toEqual(accumulated);
    });

    it("drops the history of an eye whose rectangle changes, and only its", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        vi.spyOn(FrameGraphRenderContext.prototype, "copyTexture").mockImplementation(() => {});
        const execute = await recordResolves(taaTask);
        const factor = taaTask.postProcess.factor;
        execute();
        expect(execute().factors).toEqual([factor, factor]);

        // the right eye moves in the texture
        right.viewport = new Viewport(0.4, 0, 0.5, 1);
        expect(execute().factors).toEqual([factor, 1]);
        expect(execute().factors).toEqual([factor, factor]);

        // both eyes are resized
        left.viewport = new Viewport(0, 0, 0.6, 1);
        right.viewport = new Viewport(0.6, 0, 0.4, 1);
        expect(execute().factors).toEqual([1, 1]);
        expect(execute().factors).toEqual([factor, factor]);
    });

    // viewports of the eyes in the textures, and whether pixels are outside them
    const EyeLayouts = [
        ["side by side", [new Viewport(0, 0, 0.5, 1), new Viewport(0.5, 0, 0.5, 1)], false],
        ["over and under", [new Viewport(0, 0.5, 1, 0.5), new Viewport(0, 0, 1, 0.5)], false],
        // (in whole pixels: the viewports are rounded down)
        ["overlapping, covering the texture", [new Viewport(0, 0, 0.625, 1), new Viewport(0.375, 0, 0.625, 1)], false],
        ["with a gap between the eyes", [new Viewport(0, 0, 0.45, 1), new Viewport(0.55, 0, 0.45, 1)], true],
        ["away from an edge", [new Viewport(0, 0, 0.5, 0.9), new Viewport(0.5, 0, 0.5, 0.9)], true],
        ["overlapping, away from an edge", [new Viewport(0, 0, 0.6, 1), new Viewport(0.3, 0, 0.6, 1)], true],
    ] as const;

    it.each(EyeLayouts)("keeps the source outside the eyes, with a copy only when there are pixels outside them (eyes %s)", async (_name, viewports, uncovered) => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = camera;
        left.viewport = viewports[0].clone();
        right.viewport = viewports[1].clone();
        const events: string[] = [];
        vi.mocked(FrameGraphRenderContext.prototype._setScissor).mockImplementation((rect) => void events.push(rect ? "eye" : "whole"));
        const copies: unknown[] = [];
        vi.spyOn(FrameGraphRenderContext.prototype, "copyTexture").mockImplementation((source) => {
            copies.push(source);
            events.push("copy");
        });
        const taaTask = createTAATasks(camera);
        const ssrTask = createSSRTask(camera);
        frameGraph.addTask(ssrTask);
        const execute = await recordResolves(taaTask);
        ssrTask.drawWrapper.effect = recordingEffect().effect as never;

        execute();

        // the copy of the source into the output, before the eyes draw (TAA, then SSR)
        const expected = uncovered ? ["copy", "eye", "eye", "whole"] : ["eye", "eye", "whole"];
        expect(events).toEqual([...expected, ...expected]);
        expect(copies).toEqual(uncovered ? [taaTask.sourceTexture, ssrTask.sourceTexture] : []);
    });

    it("resolves the TAA of a camera without rig once, over the whole texture, as before", async () => {
        const camera = new FreeCamera("mono", new Vector3(0, 1, -5), scene);
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        const execute = await recordResolves(taaTask);

        expect(execute()).toEqual({ factors: [1], scissors: [] });
        expect(execute()).toEqual({ factors: [taaTask.postProcess.factor], scissors: [] });
    });

    it("gives the frozen projections of the eyes their terms without the jitter back when the task is disabled or disposed", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = camera;
        const original = [left, right].map((eye) => eye.getProjectionMatrix().clone());
        const taaTask = createTAATasks(camera);
        const execute = await recordResolves(taaTask);
        // (the disabled task copies its source)
        vi.spyOn(FrameGraphRenderContext.prototype, "copyTexture").mockImplementation(() => {});
        const jittered = () => [left, right].some((eye, index) => !eye.getProjectionMatrix().equals(original[index]));
        const frame = () => {
            // the eyes do not move
            for (const eye of [left, right]) {
                (eye as unknown as { _hasMoved: boolean })._hasMoved = false;
            }
            execute();
        };

        frame();
        expect(jittered()).toBe(true);
        taaTask.disabled = true;
        frame();
        expect(jittered()).toBe(false);

        taaTask.disabled = false;
        frame();
        expect(jittered()).toBe(true);
        taaTask.dispose();
        expect(jittered()).toBe(false);
    });

    // the binding callbacks the passes give applyFullScreenEffect over two frames
    function recordBindingCallbacks(): Set<unknown> {
        const callbacks = new Set<unknown>();
        vi.mocked(FrameGraphRenderContext.prototype.applyFullScreenEffect).mockImplementation((_drawWrapper, customBindings) => {
            callbacks.add(customBindings);
            customBindings?.();
            return true;
        });
        return callbacks;
    }

    it.each([
        ["a stereo camera", true],
        ["a camera without rig", false],
    ])("creates no closure when a post-process task or the IBL shadows tracing executes, for %s", async (_name, stereo) => {
        const camera = stereo ? CreateSideBySideStereoCamera(scene).camera : new FreeCamera("mono", new Vector3(0, 1, -5), scene);
        const ssr = createSSRTask(camera);
        const trace = new FrameGraphIblShadowsTracingTask("trace", frameGraph);
        trace.camera = camera;
        trace.voxelGridTexture = createTexture("voxels");
        trace.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
        trace.normalTexture = createTexture("normal");
        trace.icdfTexture = createTexture("icdf");
        trace.blueNoiseTexture = createTexture("noise");
        frameGraph.addTask(ssr);
        frameGraph.addTask(trace);
        await frameGraph.buildAsync(false);
        ssr.drawWrapper.effect = recordingEffect().effect as never;
        trace.postProcess.drawWrapper.effect = recordingEffect().effect as never;
        const callbacks = recordBindingCallbacks();

        frameGraph.execute();
        frameGraph.execute();

        // one binding callback per task, the same in every frame and for every eye
        expect(callbacks.size).toBe(2);
    });
});
