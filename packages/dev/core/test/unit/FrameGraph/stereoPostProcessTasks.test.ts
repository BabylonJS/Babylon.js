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
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { ComputeViewportClipToTargetClipToRef, EyesCoverTarget, GetCameraEyes, GetRectsOutsideEyesToRef, GetViewportRectToRef } from "core/Cameras/cameraEyes.functions";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FrameGraphRenderContext } from "core/FrameGraph/frameGraphRenderContext";
import { type FrameGraphTextureCreationOptions, type FrameGraphTextureHandle } from "core/FrameGraph/frameGraphTypes";
import { FrameGraphMotionBlurTask } from "core/FrameGraph/Tasks/PostProcesses/motionBlurTask";
import { FrameGraphPostProcessTask } from "core/FrameGraph/Tasks/PostProcesses/postProcessTask";
import { FrameGraphSSRRenderingPipelineTask } from "core/FrameGraph/Tasks/PostProcesses/ssrRenderingPipelineTask";
import { FrameGraphSSRTask } from "core/FrameGraph/Tasks/PostProcesses/ssrTask";
import { FrameGraphTAATask } from "core/FrameGraph/Tasks/PostProcesses/taaTask";
import { FrameGraphVolumetricLightingBlendVolumeTask } from "core/FrameGraph/Tasks/PostProcesses/volumetricLightingBlendVolumeTask";
import { FrameGraphVolumetricLightingTask } from "core/FrameGraph/Tasks/PostProcesses/volumetricLightingTask";
import { FrameGraphObjectRendererTask } from "core/FrameGraph/Tasks/Rendering/objectRendererTask";
import { FrameGraphIblShadowsTracingTask } from "core/FrameGraph/Tasks/Rendering/iblShadows/iblShadowsTracingTask";
import { type IViewportLike } from "core/Maths/math.like";
import { type Nullable } from "core/types";
import { ThinPassPostProcess } from "core/PostProcesses/thinPassPostProcess";
import { type IStencilStateProperties } from "core/States/IStencilState";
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
        // the eyes render in halves of the texture: the sequence of each eye spans their pixels (without resetting the other histories)
        const states = (taaTask.postProcess as unknown as { _cameraStates: WeakMap<Camera, { width: number; height: number }> })._cameraStates;
        expect(states.get(left)).toMatchObject({ width: Width / 2, height: Height });
        expect(states.get(right)).toMatchObject({ width: Width / 2, height: Height });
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
        ["a stereo camera", "equal"],
        ["a stereo camera whose eyes render at different sizes", "unequal"],
        ["a camera without rig", "mono"],
    ])("drops every history once when the graph is rebuilt at the same size, or the context is restored, for %s", async (_name, kind) => {
        const stereo = kind !== "mono";
        const rig = stereo ? CreateSideBySideStereoCamera(scene) : null;
        const camera = rig ? rig.camera : new FreeCamera("mono", new Vector3(0, 1, -5), scene);
        if (rig && kind === "unequal") {
            rig.left.viewport = new Viewport(0, 0, 0.25, 1);
            rig.right.viewport = new Viewport(0.25, 0, 0.75, 1);
        }
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        allocateHistoryTexturesOnBuild();
        let execute = await recordResolves(taaTask);
        const factor = taaTask.postProcess.factor;
        const dropped = stereo ? [1, 1] : [1];
        const accumulated = stereo ? [factor, factor] : [factor];
        // the size of the pixels each eye is jittered over stays the size of its viewport
        const states = (taaTask.postProcess as unknown as { _cameraStates: WeakMap<Camera, { width: number; height: number }> })._cameraStates;
        const expectJitterSizes = () => {
            if (rig) {
                for (const eye of [rig.left, rig.right]) {
                    expect(states.get(eye)).toMatchObject({ width: Math.floor(eye.viewport.width * Width), height: Height });
                }
            }
        };

        expect(execute().factors).toEqual(dropped);
        // (the history textures swap in every frame: the same allocation)
        expect(execute().factors).toEqual(accumulated);
        expect(execute().factors).toEqual(accumulated);
        expectJitterSizes();

        // the graph is rebuilt, at the same size: new history textures
        execute = await recordResolves(taaTask);
        expect(execute().factors).toEqual(dropped);
        expectJitterSizes();
        // every eye accumulates from the second resolve
        expect(execute().factors).toEqual(accumulated);
        expect(execute().factors).toEqual(accumulated);
        expectJitterSizes();

        // a lost context loses the content of the history textures
        engine.onContextRestoredObservable.notifyObservers(engine);
        expect(execute().factors).toEqual(dropped);
        expectJitterSizes();
        expect(execute().factors).toEqual(accumulated);
        expect(execute().factors).toEqual(accumulated);

        // so does disabling the TAA for a frame (the disabled task copies its source)
        vi.spyOn(FrameGraphRenderContext.prototype, "copyTexture").mockImplementation(() => {});
        taaTask.disabled = true;
        execute();
        taaTask.disabled = false;
        expect(execute().factors).toEqual(dropped);
        expectJitterSizes();
        expect(execute().factors).toEqual(accumulated);
        expect(execute().factors).toEqual(accumulated);
    });

    it.each([
        ["the projection", false],
        ["the vertices (reprojected history)", true],
    ])("keeps the jitter of the visible eye finite when the viewport of the first eye rounds to no pixel, jittering %s", async (_name, reproject) => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        // less than a pixel of the 256 pixels of the texture
        left.viewport = new Viewport(0, 0, 0.001, 1);
        right.viewport = new Viewport(0.001, 0, 0.999, 1);
        scene.activeCamera = camera;
        const original = [left.getProjectionMatrix().clone(), right.getProjectionMatrix().clone()];
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        taaTask.postProcess.reprojectHistory = reproject;
        if (reproject) {
            taaTask.velocityTexture = createTexture("velocity");
        }
        // (the pixels outside the eyes take the source)
        vi.spyOn(FrameGraphRenderContext.prototype, "copyTexture").mockImplementation(() => {});
        const execute = await recordResolves(taaTask);
        const factor = taaTask.postProcess.factor;
        const manager = (taaTask.postProcess as unknown as { _taaMaterialManager: Nullable<{ jitter: { x: number; y: number } }> })._taaMaterialManager;
        const rightWidth = Math.floor(0.999 * Width);
        const jitters = new Set<string>();

        for (let frame = 0; frame < taaTask.postProcess.samples; frame++) {
            (left as unknown as { _hasMoved: boolean })._hasMoved = false;
            (right as unknown as { _hasMoved: boolean })._hasMoved = false;
            // (the scene jitters the vertices before it renders)
            scene.onBeforeRenderObservable.notifyObservers(scene);
            const { factors } = execute();
            engine.endFrame();
            expect(factors).toEqual(frame === 0 ? [1, 1] : [factor, factor]);
            for (const [index, eye] of [left, right].entries()) {
                expect(Array.from(eye.getProjectionMatrix().m).every((value) => Number.isFinite(value))).toBe(true);
                if (reproject || eye === left) {
                    // (the empty eye has no pixel to jitter over)
                    expect(eye.getProjectionMatrix().equals(original[index])).toBe(true);
                }
            }
            const m = right.getProjectionMatrix().m;
            const jitter = reproject ? [manager!.jitter.x, manager!.jitter.y] : [m[8] - original[1].m[8], m[9] - original[1].m[9]];
            // the visible eye is jittered over its own pixels
            expect(Math.abs(jitter[0])).toBeLessThanOrEqual(1 / rightWidth + 1e-6);
            expect(Math.abs(jitter[1])).toBeLessThanOrEqual(1 / Height + 1e-6);
            jitters.add(jitter.map((value) => value.toFixed(6)).join());
        }
        expect(jitters.size).toBe(taaTask.postProcess.samples);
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

    // A model of the history the eyes share: the camera that wrote each pixel in the previous frame (a resolve reads the history of the
    // previous frame, and writes the history of this one). A resolve that blends with the history (a weight under 1) where another camera
    // wrote it blends a history that is not its own; it shows unless a later resolve of the frame draws over it. The pixels outside the eyes take
    // the source (see _copySourceOutsideEyes): no camera wrote them.
    async function modelHistory(taaTask: FrameGraphTAATask) {
        await frameGraph.buildAsync(false);
        const recording = recordingEffect();
        taaTask.drawWrapper.effect = recording.effect as never;
        const setFloat = (recording.effect as unknown as { setFloat: ReturnType<typeof vi.fn> }).setFloat;
        let previousWriter = new Array<Camera | undefined>(Width * Height);
        let writer = new Array<Camera | undefined>(Width * Height);
        const foreign = new Array<boolean>(Width * Height).fill(false);
        let scissor: IViewportLike | null = null;
        let factors: number[] = [];
        vi.mocked(FrameGraphRenderContext.prototype._setScissor).mockImplementation((rect) => {
            scissor = rect ? { ...rect } : null;
        });
        const source = { name: "source" } as Camera;
        vi.spyOn(FrameGraphRenderContext.prototype, "copyTexture").mockImplementation(() => {
            const rect = scissor ?? { x: 0, y: 0, width: Width, height: Height };
            for (let y = rect.y; y < rect.y + rect.height; y++) {
                for (let x = rect.x; x < rect.x + rect.width; x++) {
                    writer[y * Width + x] = source;
                }
            }
        });
        vi.mocked(FrameGraphRenderContext.prototype.applyFullScreenEffect).mockImplementation((_drawWrapper, customBindings) => {
            setFloat.mockClear();
            customBindings?.();
            const factor = setFloat.mock.calls.filter((call) => call[0] === "factor").pop()![1] as number;
            const camera = taaTask.postProcess.camera!;
            factors.push(factor);
            const rect = scissor ?? { x: 0, y: 0, width: Width, height: Height };
            for (let y = rect.y; y < rect.y + rect.height; y++) {
                for (let x = rect.x; x < rect.x + rect.width; x++) {
                    foreign[y * Width + x] = factor !== 1 && previousWriter[y * Width + x] !== camera;
                    writer[y * Width + x] = camera;
                }
            }
            return true;
        });
        // a frame: the weight of the history of each resolve, and the columns where a history that is not the resolving camera's shows
        return () => {
            factors = [];
            foreign.fill(false);
            frameGraph.execute();
            // (the pixels no resolve wrote keep their writer)
            previousWriter = writer;
            writer = writer.slice();
            const columns = new Set<number>();
            foreign.forEach((value, index) => value && columns.add(index % Width));
            const sorted = [...columns].sort((a, b) => a - b);
            return { factors, foreignHistory: sorted.length ? [sorted[0], sorted[sorted.length - 1] + 1] : null };
        };
    }

    // Changes of the layout of the eyes in the shared history, from eyes resolving [0, 153) and [102, 255) (an overlap the right eye, drawn
    // last, wrote) or [0, 128) and [128, 256): the weights of the histories in the frame of the change (1 drops a history; "kept" is the
    // weight of an accumulated history)
    type Layout = { camera: Camera; left: Camera; right: Camera };
    const HistoryLayoutChanges: { name: string; overlap: boolean; change: (layout: Layout) => void; factors: (1 | "kept")[] }[] = [
        {
            name: "the right eye moves away from the pixels it shared with the left eye, which the left eye now shows",
            overlap: true,
            change: ({ right }) => (right.viewport = new Viewport(0.6, 0, 0.4, 1)),
            factors: [1, 1],
        },
        {
            name: "the right eye uncovers a part of the pixels it shared with the left eye",
            overlap: true,
            change: ({ right }) => (right.viewport = new Viewport(0.5, 0, 0.5, 1)),
            factors: [1, 1],
        },
        {
            name: "the right eye covers more of the left eye (nothing of it is uncovered)",
            overlap: true,
            change: ({ right }) => (right.viewport = new Viewport(0.3, 0, 0.7, 1)),
            factors: ["kept", 1],
        },
        {
            name: "the right eye is resized away from the left eye, which it never shared pixels with",
            overlap: false,
            change: ({ right }) => (right.viewport = new Viewport(0.6, 0, 0.4, 1)),
            factors: ["kept", 1],
        },
        {
            name: "the right eye leaves the rig, uncovering the pixels it shared with the left eye",
            overlap: true,
            change: ({ camera }) => void camera._rigCameras.pop(),
            factors: [1],
        },
        {
            name: "the right eye leaves the rig, which it shared no pixel with the left eye in",
            overlap: false,
            change: ({ camera }) => void camera._rigCameras.pop(),
            factors: ["kept"],
        },
        {
            name: "the eyes resolve in the other order (the left eye now draws last over the pixels they share)",
            overlap: true,
            change: ({ camera }) => void camera._rigCameras.reverse(),
            // (the right eye first: it wrote the pixels it shows)
            factors: ["kept", 1],
        },
        {
            name: "the eyes resolve in the other order, sharing no pixel",
            overlap: false,
            change: ({ camera }) => void camera._rigCameras.reverse(),
            factors: ["kept", "kept"],
        },
    ];

    it.each(HistoryLayoutChanges)("drops the history of an eye showing pixels another eye wrote last, and only then: $name", async ({ overlap, change, factors }) => {
        const layout = CreateSideBySideStereoCamera(scene);
        const { camera, left, right } = layout;
        if (overlap) {
            left.viewport = new Viewport(0, 0, 0.6, 1);
            right.viewport = new Viewport(0.4, 0, 0.6, 1);
        }
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        const frame = await modelHistory(taaTask);
        const kept = taaTask.postProcess.factor;
        frame();
        // warm: the eyes accumulate, and no history of another eye shows (the right eye draws over the pixels they share)
        expect(frame()).toEqual({ factors: [kept, kept], foreignHistory: null });
        expect(frame()).toEqual({ factors: [kept, kept], foreignHistory: null });

        change(layout);

        expect(frame()).toEqual({ factors: factors.map((factor) => (factor === "kept" ? kept : 1)), foreignHistory: null });
        // then every history accumulates again, in every frame
        const steady = { factors: factors.map(() => kept), foreignHistory: null };
        expect(frame()).toEqual(steady);
        expect(frame()).toEqual(steady);
    });

    it("drops the histories when the camera renders a single view after its eyes, or its eyes after a single view (the whole history was written by others)", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        const frame = await modelHistory(taaTask);
        const kept = taaTask.postProcess.factor;
        const rigMode = camera.cameraRigMode;
        const single = () => {
            camera.cameraRigMode = Camera.RIG_MODE_NONE;
            (camera as unknown as { _hasMoved: boolean })._hasMoved = false;
        };
        const stereo = () => (camera.cameraRigMode = rigMode);
        frame();
        expect(frame()).toEqual({ factors: [kept, kept], foreignHistory: null });

        // 2 -> 1: the camera resolves the whole texture for the first time
        single();
        expect(frame()).toEqual({ factors: [1], foreignHistory: null });
        expect(frame()).toEqual({ factors: [kept], foreignHistory: null });
        // 1 -> 2: the eyes resolved these rectangles before, but the camera wrote them since
        stereo();
        expect(frame()).toEqual({ factors: [1, 1], foreignHistory: null });
        expect(frame()).toEqual({ factors: [kept, kept], foreignHistory: null });
        // 2 -> 1 again: the camera resolved the whole texture before, but its eyes wrote it since
        single();
        expect(frame()).toEqual({ factors: [1], foreignHistory: null });
        expect(frame()).toEqual({ factors: [kept], foreignHistory: null });
        expect(left.rigParent).toBe(camera);
        expect(right.rigParent).toBe(camera);
    });

    it("drops the histories of the eyes of a camera resolving again after the eyes of another camera wrote the history", async () => {
        const first = CreateSideBySideStereoCamera(scene);
        const second = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = first.camera;
        const taaTask = createTAATasks(first.camera);
        taaTask.postProcess.disableOnCameraMove = false;
        const frame = await modelHistory(taaTask);
        const kept = taaTask.postProcess.factor;
        const render = (camera: Camera) => {
            scene.activeCamera = camera;
            taaTask.objectRendererTask.camera = camera;
            return frame();
        };
        render(first.camera);
        expect(render(first.camera)).toEqual({ factors: [kept, kept], foreignHistory: null });

        expect(render(second.camera)).toEqual({ factors: [1, 1], foreignHistory: null });
        expect(render(second.camera)).toEqual({ factors: [kept, kept], foreignHistory: null });
        // the eyes of the first camera resolved these rectangles before: the eyes of the second camera wrote them since
        expect(render(first.camera)).toEqual({ factors: [1, 1], foreignHistory: null });
        expect(render(first.camera)).toEqual({ factors: [kept, kept], foreignHistory: null });
    });

    // A -> B -> A with disjoint layouts: an eye that did not resolve in the frame before (the last frame of the shared history) returns. No
    // eye of that frame wrote its rectangle, but that frame filled the pixels outside its eyes from the source: the returning eye's history
    // is gone even though no rectangle of the frame before intersects it.
    const ReturningEyes: { name: string; away: (first: Layout, second: Layout) => void; back: (first: Layout, second: Layout) => void; factors: (1 | "kept")[] }[] = [
        {
            name: "the right eye leaves the rig for a frame, then returns",
            away: (first) => void first.camera._rigCameras.pop(),
            back: (first) => void first.camera._rigCameras.push(first.right),
            factors: ["kept", 1],
        },
        {
            name: "the eyes of another camera resolve the left half for a frame",
            away: (first, second) => {
                second.left.viewport = new Viewport(0, 0, 0.25, 1);
                second.right.viewport = new Viewport(0.25, 0, 0.25, 1);
                scene.activeCamera = second.camera;
                taaTaskOf(first).objectRendererTask.camera = second.camera;
            },
            back: (first) => {
                scene.activeCamera = first.camera;
                taaTaskOf(first).objectRendererTask.camera = first.camera;
            },
            // (the left eye shows pixels the other camera wrote)
            factors: [1, 1],
        },
        {
            name: "the left eye resolves alone in a quarter for a frame",
            away: (first) => {
                first.camera._rigCameras.pop();
                first.left.viewport = new Viewport(0, 0, 0.25, 1);
            },
            back: (first) => {
                first.camera._rigCameras.push(first.right);
                first.left.viewport = new Viewport(0, 0, 0.5, 1);
            },
            factors: [1, 1],
        },
        {
            name: "the task is disabled for a frame (its disabled pass copies the source into the whole history)",
            away: (first) => (taaTaskOf(first).disabled = true),
            back: (first) => (taaTaskOf(first).disabled = false),
            factors: [1, 1],
        },
    ];
    const taaTasks = new WeakMap<Camera, FrameGraphTAATask>();
    const taaTaskOf = (layout: Layout) => taaTasks.get(layout.camera)!;

    it.each(ReturningEyes)("drops the history of an eye returning after a frame it did not resolve, whose rectangle took the source: $name", async ({ away, back, factors }) => {
        const first = CreateSideBySideStereoCamera(scene);
        const second = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = first.camera;
        const taaTask = createTAATasks(first.camera);
        taaTasks.set(first.camera, taaTask);
        taaTask.postProcess.disableOnCameraMove = false;
        const frame = await modelHistory(taaTask);
        const kept = taaTask.postProcess.factor;
        frame();
        expect(frame()).toEqual({ factors: [kept, kept], foreignHistory: null });

        away(first, second);
        frame();
        back(first, second);

        expect(frame()).toEqual({ factors: factors.map((factor) => (factor === "kept" ? kept : 1)), foreignHistory: null });
        expect(frame()).toEqual({ factors: [kept, kept], foreignHistory: null });
    });

    it("drops the history of a camera without rig resolving after a frame the task was disabled in (the history then holds the source), and only then", async () => {
        const camera = new FreeCamera("mono", new Vector3(0, 1, -5), scene);
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        taaTask.postProcess.disableOnCameraMove = false;
        const frame = await modelHistory(taaTask);
        const kept = taaTask.postProcess.factor;
        frame();
        expect(frame()).toEqual({ factors: [kept], foreignHistory: null });

        taaTask.disabled = true;
        frame();
        taaTask.disabled = false;

        expect(frame()).toEqual({ factors: [1], foreignHistory: null });
        expect(frame()).toEqual({ factors: [kept], foreignHistory: null });
        expect(frame()).toEqual({ factors: [kept], foreignHistory: null });
    });

    it("compares the layout of the eyes without allocating, and holds no camera once disposed", async () => {
        const { camera } = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        const frame = await modelHistory(taaTask);
        frame();
        const internals = taaTask as unknown as { _lastWriters: Camera[]; _lastWriterRects: IViewportLike[]; _writerRects: IViewportLike[] };
        const rects = [...internals._lastWriterRects, ...internals._writerRects];
        expect(internals._lastWriters).toEqual(camera._rigCameras);

        frame();
        frame();

        // the same rectangles, reused
        expect([...internals._lastWriterRects, ...internals._writerRects].every((rect, index) => rect === rects[index])).toBe(true);
        taaTask.dispose();
        expect(internals._lastWriters).toEqual([]);
    });

    // viewports of the eyes in the textures, and whether pixels are outside them
    const EyeLayouts = [
        ["side by side", [new Viewport(0, 0, 0.5, 1), new Viewport(0.5, 0, 0.5, 1)], false],
        ["over and under", [new Viewport(0, 0.5, 1, 0.5), new Viewport(0, 0, 1, 0.5)], false],
        // (in whole pixels: the viewports are rounded down)
        ["overlapping, covering the texture", [new Viewport(0, 0, 0.625, 1), new Viewport(0.375, 0, 0.625, 1)], false],
        ["with a gap between the eyes", [new Viewport(0, 0, 0.45, 1), new Viewport(0.55, 0, 0.45, 1)], true],
        ["with a gap of one pixel between the eyes (as halves of an odd width leave)", [new Viewport(0, 0, 127 / 256, 1), new Viewport(0.5, 0, 0.5, 1)], true],
        ["away from an edge", [new Viewport(0, 0, 0.5, 0.9), new Viewport(0.5, 0, 0.5, 0.9)], true],
        ["overlapping, away from an edge", [new Viewport(0, 0, 0.6, 1), new Viewport(0.3, 0, 0.6, 1)], true],
        ["of different heights, apart", [new Viewport(0.05, 0.1, 0.4, 0.8), new Viewport(0.55, 0.3, 0.4, 0.5)], true],
    ] as const;

    const inRect = (x: number, y: number, rect: IViewportLike) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
    const eyeRects = (viewports: readonly Viewport[], width = Width, height = Height) =>
        viewports.map((viewport) => GetViewportRectToRef(viewport, width, height, { x: 0, y: 0, width: 0, height: 0 }));

    it.each(EyeLayouts)("lists the rectangles outside the eyes: each pixel outside them once, none inside (eyes %s)", (_name, viewports, uncovered) => {
        const { left, right } = CreateSideBySideStereoCamera(scene);
        left.viewport = viewports[0].clone();
        right.viewport = viewports[1].clone();
        // (odd sizes too: the viewports are rounded down to whole pixels)
        for (const [width, height] of [
            [Width, Height],
            [257, 129],
            [5, 3],
        ]) {
            const rects: IViewportLike[] = [];
            const count = GetRectsOutsideEyesToRef([left, right], width, height, rects);
            const eyes = eyeRects(viewports, width, height);
            let outside = 0;
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const covering = rects.slice(0, count).filter((rect) => inRect(x, y, rect)).length;
                    const inEye = eyes.some((rect) => inRect(x, y, rect));
                    outside += inEye ? 0 : 1;
                    if (covering !== (inEye ? 0 : 1)) {
                        expect({ x, y, covering }).toEqual({ x, y, covering: inEye ? 0 : 1 });
                    }
                }
            }
            expect(count > 0).toBe(outside > 0);
            expect(EyesCoverTarget([left, right], width, height)).toBe(outside === 0);
            if (width === Width) {
                expect(outside > 0).toBe(uncovered);
            }
            // the rectangles are reused by the next call
            const first = rects[0];
            expect(GetRectsOutsideEyesToRef([left, right], width, height, rects)).toBe(count);
            expect(rects[0]).toBe(first);
        }
        // no eye: the whole target, and three eyes
        const whole: IViewportLike[] = [];
        expect(GetRectsOutsideEyesToRef([], Width, Height, whole)).toBe(1);
        expect(whole[0]).toEqual({ x: 0, y: 0, width: Width, height: Height });
        const third = new FreeCamera("third", Vector3.Zero(), scene);
        third.viewport = new Viewport(0.25, 0.25, 0.5, 0.5);
        const three: IViewportLike[] = [];
        const threeCount = GetRectsOutsideEyesToRef([left, right, third], Width, Height, three);
        const threeEyes = eyeRects([...viewports, third.viewport]);
        for (let y = 0; y < Height; y += 3) {
            for (let x = 0; x < Width; x += 3) {
                const covering = three.slice(0, threeCount).filter((rect) => inRect(x, y, rect)).length;
                expect(covering).toBe(threeEyes.some((rect) => inRect(x, y, rect)) ? 0 : 1);
            }
        }
    });

    // A model of the output of the pass of a task: what each pixel holds ("destination" before the pass). The scissor restricts the copies
    // and the draws, and the clears, as the engine does; a draw replaces the pixels, blends over them, or keeps the ones its tests reject.
    function modelOutput(task: FrameGraphPostProcessTask) {
        const pixels = new Array<string>(Width * Height).fill("destination");
        let scissor: IViewportLike | null = null;
        const stats = { copied: 0, cleared: 0 };
        const write = (value: (previous: string, index: number) => string) => {
            const rect = scissor ?? { x: 0, y: 0, width: Width, height: Height };
            for (let y = Math.max(0, rect.y); y < Math.min(Height, rect.y + rect.height); y++) {
                for (let x = Math.max(0, rect.x); x < Math.min(Width, rect.x + rect.width); x++) {
                    pixels[y * Width + x] = value(pixels[y * Width + x], y * Width + x);
                }
            }
        };
        vi.mocked(FrameGraphRenderContext.prototype._setScissor).mockImplementation((rect) => {
            scissor = rect ? { ...rect } : null;
        });
        vi.spyOn(FrameGraphRenderContext.prototype, "copyTexture").mockImplementation((source) =>
            write(() => {
                stats.copied++;
                return source === task.sourceTexture ? "source" : "another texture";
            })
        );
        vi.spyOn(FrameGraphRenderContext.prototype, "clear").mockImplementation(() =>
            write(() => {
                stats.cleared++;
                return "cleared";
            })
        );
        vi.mocked(FrameGraphRenderContext.prototype.applyFullScreenEffect).mockImplementation(
            (_drawWrapper, customBindings, stencilState, disableColorWrite, _drawBackFace, depthTest) => {
                customBindings?.();
                const blended = task.alphaMode !== Constants.ALPHA_DISABLE;
                // (a stencil or depth test passes for every other pixel)
                const tested = !!stencilState?.enabled || (!!depthTest && task.depthAttachmentTexture !== undefined);
                write((previous, index) => (disableColorWrite || (tested && index % 2 === 1) ? previous : blended ? `blended over ${previous}` : "drawn"));
                return true;
            }
        );
        return { pixels, stats };
    }

    type OutputTask = { task: FrameGraphPostProcessTask; execute: () => Promise<void> };
    const executeTask = (task: FrameGraphPostProcessTask) => async () => void (await executeWithEffect(task));
    function createPlainTask(camera: Camera, configure?: (task: FrameGraphPostProcessTask) => void): OutputTask {
        const task = new FrameGraphPostProcessTask("plain", frameGraph, new ThinPassPostProcess("plain", engine));
        task.sourceTexture = createTexture("source");
        task.targetTexture = createTexture("target");
        task._eyesCamera = camera;
        configure?.(task);
        return { task, execute: executeTask(task) };
    }
    function createTAAOutputTask(camera: Camera, configure?: (task: FrameGraphPostProcessTask) => void): OutputTask {
        scene.activeCamera = camera;
        const task = createTAATasks(camera);
        configure?.(task);
        return {
            task,
            execute: async () => {
                await frameGraph.buildAsync(false);
                task.drawWrapper.effect = recordingEffect().effect as never;
                frameGraph.execute();
            },
        };
    }
    const stencilTest = { enabled: true } as IStencilStateProperties;

    // The tasks drawing for each eye, and whether their source may replace the pixels of their output outside the eyes: the source is an
    // image of the output, and the pass replaces every pixel it draws. Else the output keeps what it holds there, as it does under the eyes
    // where a blend reads it or a test rejects the draw.
    // A task whose source is not an image of its output can clear its output there instead (the fourth value): what reads the output then
    // finds no older pixels outside the eyes.
    const OutputTasks: [string, (camera: Camera) => OutputTask, boolean, "cleared"?][] = [
        [
            "the screen space reflections",
            (camera) => {
                const task = createSSRTask(camera);
                return { task, execute: executeTask(task) };
            },
            true,
        ],
        [
            "the screen space reflections to blur (their output holds the reflections alone)",
            (camera) => {
                const task = createSSRTask(camera);
                task.postProcess.useBlur = true;
                return { task, execute: executeTask(task) };
            },
            false,
            "cleared",
        ],
        [
            "the screen space reflections to blur, testing the stencil",
            (camera) => {
                const task = createSSRTask(camera);
                task.postProcess.useBlur = true;
                task.stencilState = stencilTest;
                return { task, execute: executeTask(task) };
            },
            false,
        ],
        [
            "the screen space reflections, testing the stencil",
            (camera) => {
                const task = createSSRTask(camera);
                task.stencilState = stencilTest;
                return { task, execute: executeTask(task) };
            },
            false,
        ],
        [
            "the screen based motion blur",
            (camera) => {
                const task = new FrameGraphMotionBlurTask("motionBlur", frameGraph);
                task.postProcess.isObjectBased = false;
                task.sourceTexture = createTexture("source");
                task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
                task.camera = camera;
                return { task, execute: executeTask(task) };
            },
            true,
        ],
        [
            "the volumetric lighting with extinction, blended over the scene (its source is the lighting volume)",
            (camera) => {
                const task = new FrameGraphVolumetricLightingBlendVolumeTask("blend", frameGraph, true);
                task.sourceTexture = createTexture("volume");
                task.targetTexture = createTexture("target");
                task.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
                task.camera = camera;
                return { task, execute: executeTask(task) };
            },
            false,
        ],
        ["a task that does not say its source is an image of its output", (camera) => createPlainTask(camera), false],
        [
            "a task clearing its output outside the eyes",
            (camera) => createPlainTask(camera, (task) => (task._clearColorOutsideEyes = { r: 0, g: 0, b: 0, a: 0 })),
            false,
            "cleared",
        ],
        [
            "such a task, blending",
            (camera) =>
                createPlainTask(camera, (task) => {
                    task._clearColorOutsideEyes = { r: 0, g: 0, b: 0, a: 0 };
                    task.alphaMode = Constants.ALPHA_ADD;
                }),
            false,
        ],
        [
            "a task whose source is an image of its output, with a clear color (the source wins)",
            (camera) =>
                createPlainTask(camera, (task) => {
                    task._sourceIsImageOfOutput = true;
                    task._clearColorOutsideEyes = { r: 0, g: 0, b: 0, a: 0 };
                }),
            true,
        ],
        ["a task whose source is an image of its output", (camera) => createPlainTask(camera, (task) => (task._sourceIsImageOfOutput = true)), true],
        [
            "such a task, blending",
            (camera) =>
                createPlainTask(camera, (task) => {
                    task._sourceIsImageOfOutput = true;
                    task.alphaMode = Constants.ALPHA_ADD;
                }),
            false,
        ],
        [
            "such a task, without color write",
            (camera) =>
                createPlainTask(camera, (task) => {
                    task._sourceIsImageOfOutput = true;
                    task.disableColorWrite = true;
                }),
            false,
        ],
        [
            "such a task, testing the stencil",
            (camera) =>
                createPlainTask(camera, (task) => {
                    task._sourceIsImageOfOutput = true;
                    task.stencilState = stencilTest;
                }),
            false,
        ],
        [
            "such a task, with a stencil state that is not enabled",
            (camera) =>
                createPlainTask(camera, (task) => {
                    task._sourceIsImageOfOutput = true;
                    task.stencilState = { enabled: false } as IStencilStateProperties;
                }),
            true,
        ],
        [
            "such a task, testing the depth",
            (camera) =>
                createPlainTask(camera, (task) => {
                    task._sourceIsImageOfOutput = true;
                    task.depthAttachmentTexture = createTexture("depthAttachment");
                }),
            false,
        ],
        [
            "such a task, with a depth attachment it does not test",
            (camera) =>
                createPlainTask(camera, (task) => {
                    task._sourceIsImageOfOutput = true;
                    task.depthAttachmentTexture = createTexture("depthAttachment");
                    task.depthTest = false;
                }),
            true,
        ],
        ["the TAA", (camera) => createTAAOutputTask(camera), true],
        ["the TAA, blending", (camera) => createTAAOutputTask(camera, (task) => (task.alphaMode = Constants.ALPHA_COMBINE)), false],
        ["the TAA, without color write", (camera) => createTAAOutputTask(camera, (task) => (task.disableColorWrite = true)), false],
        ["the TAA, testing the stencil", (camera) => createTAAOutputTask(camera, (task) => (task.stencilState = stencilTest)), false],
        ["the TAA, testing the depth", (camera) => createTAAOutputTask(camera, (task) => (task.depthAttachmentTexture = createTexture("depthAttachment"))), false],
    ];

    for (const [taskName, createTask, sourceReplaces, cleared] of OutputTasks) {
        it.each(EyeLayouts)(
            `writes the output of ${taskName}: the eyes over what it holds, the source (or the clear color) outside them only if it may replace it (eyes %s)`,
            async (_name, viewports) => {
                const { camera, left, right } = CreateSideBySideStereoCamera(scene);
                left.viewport = viewports[0].clone();
                right.viewport = viewports[1].clone();
                const { task, execute } = createTask(camera);
                const { pixels, stats } = modelOutput(task);

                await execute();

                const eyes = eyeRects(viewports);
                const inside = new Set<string>();
                const outside = new Set<string>();
                let outsideCount = 0;
                for (let y = 0; y < Height; y++) {
                    for (let x = 0; x < Width; x++) {
                        if (eyes.some((rect) => inRect(x, y, rect))) {
                            inside.add(pixels[y * Width + x]);
                        } else {
                            outside.add(pixels[y * Width + x]);
                            outsideCount++;
                        }
                    }
                }
                // Outside the eyes: the source, the clear color, or what the output held. Under the eyes, the source is never written: a blend reads what the
                // output held (the scene, for the volumetric lighting), and a pixel a test rejects keeps it.
                expect([...outside]).toEqual(outsideCount ? [cleared ? "cleared" : sourceReplaces ? "source" : "destination"] : []);
                expect([...inside].filter((value) => value.includes("source"))).toEqual([]);
                if (sourceReplaces || cleared) {
                    expect([...inside]).toEqual(["drawn"]);
                } else if (task.alphaMode !== Constants.ALPHA_DISABLE) {
                    expect([...inside].every((value) => value.endsWith("blended over destination"))).toBe(true);
                }
                // only the pixels outside the eyes are copied or cleared
                expect(stats.copied).toBe(sourceReplaces ? outsideCount : 0);
                expect(stats.cleared).toBe(cleared ? outsideCount : 0);
                // and the scissor is reset for the passes that follow
                frameGraph.execute();
                expect(stats.copied).toBe(sourceReplaces ? 2 * outsideCount : 0);
                expect(stats.cleared).toBe(cleared ? 2 * outsideCount : 0);
            }
        );

        it(`writes the output of ${taskName} once, whole, without copy, for a camera without rig, as before`, async () => {
            const camera = new FreeCamera("mono", new Vector3(0, 1, -5), scene);
            const { task, execute } = createTask(camera);
            const { pixels, stats } = modelOutput(task);
            const setScissor = vi.mocked(FrameGraphRenderContext.prototype._setScissor);
            setScissor.mockClear();

            await execute();

            expect(stats.copied).toBe(0);
            expect(stats.cleared).toBe(0);
            expect(setScissor).not.toHaveBeenCalled();
            expect(pixels.some((value) => value.includes("source"))).toBe(false);
        });
    }

    // The reflections to blur keep their texture from frame to frame. When the gap between the eyes changes (a viewport shrinks), the texels
    // the eyes no longer cover still hold the reflections they drew in a previous frame, and the blur of a reflecting surface at the edge of
    // an eye reads around it: it must find no reflection there, not an older one.
    it("leaves no previous frame's reflection in a changing gap for the blur of a reflecting surface at the edge of an eye", async () => {
        const { camera, left, right } = CreateSideBySideStereoCamera(scene);
        const task = createSSRTask(camera);
        task.postProcess.useBlur = true;
        const { pixels } = modelOutput(task);
        frameGraph.addTask(task);
        await frameGraph.buildAsync(false);
        task.drawWrapper.effect = recordingEffect().effect as never;
        // the texels the blur of a pixel reads along a row (the radius is larger than any gap below)
        const blurRadius = 24;
        const readByBlur = (x: number, y: number) => pixels.slice(y * Width + Math.max(0, x - blurRadius), y * Width + Math.min(Width, x + blurRadius + 1));
        const layouts = [
            [new Viewport(0, 0, 0.5, 1), new Viewport(0.5, 0, 0.5, 1)],
            [new Viewport(0, 0, 0.45, 1), new Viewport(0.55, 0, 0.45, 1)],
            [new Viewport(0, 0, 0.4, 1), new Viewport(0.6, 0, 0.4, 1)],
            [new Viewport(0, 0, 0.48, 1), new Viewport(0.52, 0, 0.48, 1)],
            [new Viewport(0, 0, 0.5, 1), new Viewport(0.5, 0, 0.5, 1)],
            [new Viewport(0, 0, 0.42, 1), new Viewport(0.58, 0, 0.42, 1)],
        ];

        for (const [frame, viewports] of layouts.entries()) {
            left.viewport = viewports[0].clone();
            right.viewport = viewports[1].clone();
            frameGraph.execute();

            const [leftRect, rightRect] = eyeRects(viewports);
            const y = Height >> 1;
            // the reflecting surfaces at the edges of the eyes, on both sides of the gap
            for (const x of [leftRect.x + leftRect.width - 1, rightRect.x]) {
                expect({ frame, x, read: [...new Set(readByBlur(x, y))].sort() }).toEqual({
                    frame,
                    x,
                    read: rightRect.x > leftRect.x + leftRect.width ? ["cleared", "drawn"] : ["drawn"],
                });
            }
            // what this frame drew is a previous frame's reflection in the next one
            for (let index = 0; index < pixels.length; index++) {
                if (pixels[index] === "drawn") {
                    pixels[index] = "a previous frame's reflection";
                }
            }
        }
    });

    it("lets the combination of the blurred reflections replace the output outside the eyes, not the reflections to blur", async () => {
        const { camera } = CreateSideBySideStereoCamera(scene);
        const pipeline = new FrameGraphSSRRenderingPipelineTask("ssr", frameGraph);
        pipeline.sourceTexture = createTexture("source");
        pipeline.normalTexture = createTexture("normal");
        pipeline.depthTexture = createTexture("depth", Constants.TEXTURETYPE_FLOAT);
        pipeline.reflectivityTexture = createTexture("reflectivity");
        pipeline.camera = camera;
        const tasks = pipeline as unknown as { _ssr: FrameGraphPostProcessTask; _ssrBlurCombiner: FrameGraphPostProcessTask };
        frameGraph.addTask(pipeline);

        pipeline.ssr.blurDispersionStrength = 0.05;
        await frameGraph.buildAsync(false);
        expect(tasks._ssr._sourceIsImageOfOutput).toBe(false);
        expect(tasks._ssrBlurCombiner._sourceIsImageOfOutput).toBe(true);

        pipeline.ssr.blurDispersionStrength = 0;
        await frameGraph.buildAsync(false);
        expect(tasks._ssr._sourceIsImageOfOutput).toBe(true);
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

    it("keeps dropping the histories of the TAA task after a context loss when the graph is rebuilt, until the task is disposed: the engine no longer holds it", async () => {
        const restoreObservers = () => engine.onContextRestoredObservable.observers.filter((observer) => !observer._willBeUnregistered).length;
        const { camera } = CreateSideBySideStereoCamera(scene);
        scene.activeCamera = camera;
        const taaTask = createTAATasks(camera);
        const invalidateHistories = vi.spyOn(taaTask.postProcess, "_reset");
        await frameGraph.buildAsync(false);
        const observers = restoreObservers();
        await frameGraph.buildAsync(false);
        invalidateHistories.mockClear();

        // the task is recorded again around the same post-process, which still listens, once
        expect(restoreObservers()).toBe(observers);
        engine.onContextRestoredObservable.notifyObservers(engine);
        expect(invalidateHistories).toHaveBeenCalledTimes(1);

        taaTask.dispose();

        // (the other tasks of the graph still listen)
        expect(restoreObservers()).toBe(observers - 1);
        engine.onContextRestoredObservable.notifyObservers(engine);
        expect(invalidateHistories).toHaveBeenCalledTimes(1);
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
