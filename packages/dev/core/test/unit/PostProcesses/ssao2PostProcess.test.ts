import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { EffectWrapper } from "core/Materials/effectRenderer";
import { Matrix, Vector3, Vector4 } from "core/Maths/math.vector";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { SSAO2RenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { ThinSSAO2PostProcess } from "core/PostProcesses/thinSSAO2PostProcess";
import { type PrePassRenderTarget } from "core/Materials/Textures/prePassRenderTarget";
import { type Nullable } from "core/types";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer.pure";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateOffAxisStereoCamera, OffAxisProjection } from "./helpers/stereoCameras";

function getSSAO2PostProcess(pipeline: SSAO2RenderingPipeline): ThinSSAO2PostProcess {
    return (pipeline as unknown as { _thinSSAORenderingPipeline: { _ssaoPostProcess: ThinSSAO2PostProcess } })._thinSSAORenderingPipeline._ssaoPostProcess;
}

function getSSAOPostProcess(pipeline: SSAO2RenderingPipeline): PostProcess {
    return (pipeline as unknown as { _ssaoPostProcess: PostProcess })._ssaoPostProcess;
}

// Gives the SSAO pass a ready mock effect. updateEffect() still runs, but creates the mock effect instead of compiling one, and
// records its defines.
function mockReadySSAOEffect(scene: Scene, thinPostProcess: ThinSSAO2PostProcess) {
    vi.spyOn(scene.prePassRenderer!, "getRenderTarget").mockReturnValue({ textures: [] } as unknown as PrePassRenderTarget);
    const definesAtUpdate: string[] = [];
    const updateEffect = vi.spyOn(thinPostProcess, "updateEffect");

    const effect = {
        dispose: vi.fn(),
        _bindTexture: vi.fn(),
        setArray3: vi.fn(),
        setFloat: vi.fn(),
        setFloat2: vi.fn(),
        setFloat4: vi.fn(),
        setVector2: vi.fn(),
        setMatrix: vi.fn(),
        setMatrix3x3: vi.fn(),
        setTexture: vi.fn(),
    };
    (thinPostProcess as unknown as { _drawWrapper: { effect: typeof effect } })._drawWrapper.effect = effect;
    vi.spyOn(thinPostProcess, "isReady").mockReturnValue(true);

    const engine = scene.getEngine();
    const createEffect = engine.createEffect;
    vi.spyOn(engine, "createEffect").mockImplementation(((...args: Parameters<typeof engine.createEffect>) => {
        const [baseName, options] = args;
        if (typeof baseName === "object" && (baseName as { fragment?: string }).fragment === ThinSSAO2PostProcess.FragmentUrl) {
            definesAtUpdate.push((options as { defines: string }).defines);
            return effect;
        }
        return createEffect.call(engine, ...args);
    }) as typeof engine.createEffect);

    return { effect, updateEffect, definesAtUpdate };
}

describe("ThinSSAO2PostProcess", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
        engine = new NullEngine();
        engine.getCaps().drawBuffersExtension = true;
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("should compile world-space normal sampling only when requested", () => {
        const postProcess = new ThinSSAO2PostProcess("ssao", scene);
        const getDefines = () => (postProcess as unknown as { _getDefinesForSSAO: () => string })._getDefinesForSSAO();
        const updateEffectSpy = vi.spyOn(postProcess, "updateEffect");

        expect(ThinSSAO2PostProcess.Uniforms).toContain("normalWorldToView");
        expect(postProcess.normalsInWorldSpace).toBe(false);
        expect(getDefines()).not.toContain("NORMAL_WORLDSPACE");

        postProcess.normalsInWorldSpace = false;

        expect(updateEffectSpy).not.toHaveBeenCalled();
        expect(getDefines()).not.toContain("NORMAL_WORLDSPACE");

        postProcess.normalsInWorldSpace = true;

        expect(updateEffectSpy).toHaveBeenCalledTimes(1);
        expect(getDefines()).toContain("#define NORMAL_WORLDSPACE");

        postProcess.normalsInWorldSpace = true;

        expect(updateEffectSpy).toHaveBeenCalledTimes(1);
        expect(getDefines()).toContain("#define NORMAL_WORLDSPACE");

        postProcess.normalsInWorldSpace = false;

        expect(updateEffectSpy).toHaveBeenCalledTimes(2);
        expect(getDefines()).not.toContain("NORMAL_WORLDSPACE");

        postProcess.dispose();
    });

    it("should bind world-space normal transform as an inverse-transpose mat3", () => {
        const postProcess = new ThinSSAO2PostProcess("ssao", scene);
        const camera = new FreeCamera("camera", new Vector3(1, 2, -3), scene);
        const viewMatrix = Matrix.Scaling(2, 4, 8);
        vi.spyOn(camera, "getViewMatrix").mockReturnValue(viewMatrix);
        postProcess.camera = camera;
        postProcess.textureWidth = 4;
        postProcess.textureHeight = 4;
        postProcess.normalsInWorldSpace = true;

        const effect = {
            dispose: vi.fn(),
            setArray3: vi.fn(),
            setFloat: vi.fn(),
            setFloat2: vi.fn(),
            setFloat4: vi.fn(),
            setMatrix: vi.fn(),
            setMatrix3x3: vi.fn(),
            setTexture: vi.fn(),
        };
        (postProcess as unknown as { _drawWrapper: { effect: typeof effect } })._drawWrapper.effect = effect;

        postProcess.bind(true);

        const normalWorldToView = effect.setMatrix3x3.mock.calls.find(([name]) => name === "normalWorldToView")?.[1] as Float32Array;
        const expectedNormalMatrix = new Matrix();
        viewMatrix.toNormalMatrix(expectedNormalMatrix);
        const expected = expectedNormalMatrix.m;

        expect(effect.setMatrix).not.toHaveBeenCalledWith("normalWorldToView", expect.anything());
        expect(normalWorldToView).toBeInstanceOf(Float32Array);
        expect(Array.from(normalWorldToView)).toEqual([expected[0], expected[1], expected[2], expected[4], expected[5], expected[6], expected[8], expected[9], expected[10]]);

        postProcess.dispose();
        camera.dispose();
    });

    it("should bind epsilon as a uniform instead of compiling a new effect for each value", async () => {
        // A scene-scaled epsilon (one value per scene size) must not compile a program per value
        const postProcess = new ThinSSAO2PostProcess("ssao", scene);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        postProcess.camera = camera;
        postProcess.textureWidth = 4;
        postProcess.textureHeight = 4;
        postProcess.updateEffectForCameraMode();
        const effect = postProcess.drawWrapper.effect!;
        await effect.whenCompiledAsync();
        const createEffect = vi.spyOn(engine, "createEffect");
        const updateEffect = vi.spyOn(postProcess, "updateEffect");
        const setFloat = vi.spyOn(effect, "setFloat");
        const boundEpsilon = () => setFloat.mock.calls.filter(([name]) => name === "epsilon").map(([, value]) => value);

        expect(postProcess.epsilon).toBe(0.02);

        // set, change, set back: values that would have compiled distinct defines, including one below the old 4-decimal rounding
        for (const epsilon of [0.0005, 0.0123, 0.00001, 0.02]) {
            setFloat.mockClear();
            postProcess.epsilon = epsilon;
            postProcess.updateEffectForCameraMode();
            postProcess.bind(true);
            expect(postProcess.drawWrapper.effect).toBe(effect);
            expect(boundEpsilon()).toEqual([epsilon]);
        }
        expect(updateEffect).not.toHaveBeenCalled();
        expect(createEffect).not.toHaveBeenCalled();
        expect(ThinSSAO2PostProcess.Uniforms).toContain("epsilon");
        expect(effect.defines).not.toContain("EPSILON");

        // positive control: a compile-time setting still builds a new effect
        postProcess.samples = 16;
        expect(updateEffect).toHaveBeenCalledTimes(1);
        expect(createEffect).toHaveBeenCalled();
        expect(postProcess.drawWrapper.effect).not.toBe(effect);

        postProcess.dispose();
        camera.dispose();
    });

    describe("view position reconstruction", () => {
        // the view position reconstruction of the shader with the uniforms bound for the camera: the view position of the pixel at ndc, at the
        // view depth (signed, as the depth texture stores it)
        const boundReconstruction = (camera: Camera) => {
            const postProcess = new ThinSSAO2PostProcess("ssao", scene);
            postProcess.camera = camera;
            postProcess.textureWidth = 4;
            postProcess.textureHeight = 4;
            const effect = {
                dispose: vi.fn(),
                setArray3: vi.fn(),
                setFloat: vi.fn(),
                setFloat2: vi.fn(),
                setFloat4: vi.fn(),
                setMatrix: vi.fn(),
                setMatrix3x3: vi.fn(),
                setTexture: vi.fn(),
            };
            (postProcess as unknown as { _drawWrapper: { effect: typeof effect } })._drawWrapper.effect = effect;
            postProcess.bind(true);
            postProcess.dispose();
            const matrix = (name: string) => effect.setMatrix.mock.calls.find(([uniform]) => uniform === name)?.[1] as Matrix | undefined;
            const float = (name: string) => effect.setFloat.mock.calls.find(([uniform]) => uniform === name)?.[1] as number;
            const projection = matrix("projection")!.clone();
            const inverseProjection = matrix("inverseProjection")?.clone();
            const reconstruct = (ndcX: number, ndcY: number, depth: number) => {
                if (!inverseProjection) {
                    // (a symmetric frustum: the half extents of the frustum at the unit depth)
                    return new Vector3(ndcX * float("xViewport") * Math.abs(depth), ndcY * float("yViewport") * Math.abs(depth), depth);
                }
                // vec4 viewRayPoint = inverseProjection * vec4(ndc, 0.5, 1.0); vViewRay = vec3(viewRayPoint.xy / abs(viewRayPoint.z), depthSign)
                const viewRayPoint = Vector4.TransformCoordinates(new Vector3(ndcX, ndcY, 0.5), inverseProjection);
                return new Vector3((viewRayPoint.x / Math.abs(viewRayPoint.z)) * Math.abs(depth), (viewRayPoint.y / Math.abs(viewRayPoint.z)) * Math.abs(depth), depth);
            };
            return { projection, reconstruct };
        };

        const ndcs = [
            [0, 0],
            [-1, -1],
            [1, 1],
            [0.5, -0.75],
            [-0.3, 0.9],
        ];

        // the reconstructed view positions must project back to their pixels, with the projection the samples are projected with: the largest
        // distance between a pixel and the projection of its reconstructed view position
        const reprojectionError = (camera: Camera, depthSign: number) => {
            const { projection, reconstruct } = boundReconstruction(camera);
            let error = 0;
            for (const [ndcX, ndcY] of ndcs) {
                for (const depth of [0.5, 3, 40]) {
                    const projected = Vector3.TransformCoordinates(reconstruct(ndcX, ndcY, depthSign * depth), projection);
                    error = Math.max(error, Math.abs(projected.x - ndcX), Math.abs(projected.y - ndcY));
                }
            }
            return error;
        };

        it("reconstructs the view positions of a symmetric projection as from its field of view and aspect ratio", () => {
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            camera.fov = 1.1;
            for (const fovMode of [Camera.FOVMODE_VERTICAL_FIXED, Camera.FOVMODE_HORIZONTAL_FIXED]) {
                camera.fovMode = fovMode;
                const aspect = engine.getAspectRatio(camera, true);
                const tan = Math.tan(camera.fov / 2);
                const [xViewport, yViewport] = fovMode === Camera.FOVMODE_VERTICAL_FIXED ? [tan * aspect, tan] : [tan, tan / aspect];
                const { reconstruct } = boundReconstruction(camera);

                for (const [ndcX, ndcY] of ndcs) {
                    const position = reconstruct(ndcX, ndcY, 7);
                    expect(position.x).toBeCloseTo(ndcX * xViewport * 7, 5);
                    expect(position.y).toBeCloseTo(ndcY * yViewport * 7, 5);
                    expect(position.z).toBe(7);
                }
                expect(reprojectionError(camera, 1)).toBeLessThan(1e-5);
            }
        });

        it("reconstructs the view positions of an off-axis projection with its inverse", () => {
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            camera.freezeProjectionMatrix(OffAxisProjection(-1.2, 0.8, -1.1, 0.9));

            expect(reprojectionError(camera, 1)).toBeLessThan(1e-5);

            // the view ray of the center of the screen is off the view direction
            const center = boundReconstruction(camera).reconstruct(0, 0, 1);
            expect(center.x).toBeCloseTo(-0.2, 5);
            expect(center.y).toBeCloseTo(-0.1, 5);
        });

        it("reconstructs the view positions of each eye of a stereo camera with the off-axis projection of the eye", () => {
            const { left, right } = CreateOffAxisStereoCamera(scene);

            expect(reprojectionError(left, 1)).toBeLessThan(1e-5);
            expect(reprojectionError(right, 1)).toBeLessThan(1e-5);
            expect(boundReconstruction(left).reconstruct(0, 0, 1).x).toBeCloseTo(-0.2, 5);
            expect(boundReconstruction(right).reconstruct(0, 0, 1).x).toBeCloseTo(0.2, 5);
        });

        it("reconstructs the view positions of off-axis projections in a right handed system, and with the [0, 1] depth range and reversed depth", () => {
            const rightHanded = OffAxisProjection(-1.2, 0.8, -1.1, 0.9);
            rightHanded.toggleProjectionMatrixHandInPlace();
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            camera.freezeProjectionMatrix(rightHanded);
            // the depth texture stores negative view depths in a right handed system
            expect(reprojectionError(camera, -1)).toBeLessThan(1e-5);

            const halfZRange = OffAxisProjection(-1.2, 0.8, -1.1, 0.9)._convertProjectionToHalfZRangeInPlace();
            camera.freezeProjectionMatrix(halfZRange);
            expect(reprojectionError(camera, 1)).toBeLessThan(1e-5);

            // (reversed depth: the near and far planes are swapped)
            const reverseDepth = Matrix.PerspectiveFovLH(1, 1.5, 100, 0.1, true, 0, true);
            reverseDepth.setRowFromFloats(2, 0.2, -0.1, reverseDepth.m[10], reverseDepth.m[11]);
            camera.freezeProjectionMatrix(reverseDepth);
            expect(reprojectionError(camera, 1)).toBeLessThan(1e-5);
        });

        it("reconstructs the view positions of a camera with a tilted projection plane", () => {
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            camera.projectionPlaneTilt = 0.3;

            expect(reprojectionError(camera, 1)).toBeLessThan(1e-5);
        });
    });

    it.each([0, 2])("disposes each shared SSAO2 pass once with %i cameras", (count) => {
        engine._features.supportSSAO2 = true;
        const cameras = Array.from({ length: count }, (_, i) => new FreeCamera("camera" + i, Vector3.Zero(), scene));
        const geometryBufferRenderer = Object.create(GeometryBufferRenderer.prototype) as GeometryBufferRenderer;
        const before = engine.postProcesses.length;
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1, cameras, geometryBufferRenderer);
        const passes = engine.postProcesses.slice(before);
        expect(passes).toHaveLength(5);
        const disposed = passes.map((pass) => {
            const observer = vi.fn();
            pass.onDisposeObservable.add(observer);
            return observer;
        });

        pipeline.dispose();

        expect(engine.postProcesses.length).toBe(before);
        disposed.forEach((observer) => expect(observer).toHaveBeenCalledTimes(1));
        expect(pipeline.cameras).toHaveLength(0);
        for (const camera of cameras) {
            expect(camera._getFirstPostProcess()).toBeNull();
        }
    });

    it("should sync late geometry-buffer normal-space changes", () => {
        engine._features.supportSSAO2 = true;
        const geometryBufferRenderer = Object.create(GeometryBufferRenderer.prototype) as GeometryBufferRenderer;
        geometryBufferRenderer.generateNormalsInWorldSpace = false;
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1, undefined, geometryBufferRenderer);
        const postProcess = getSSAO2PostProcess(pipeline);

        expect(postProcess.normalsInWorldSpace).toBe(false);

        geometryBufferRenderer.generateNormalsInWorldSpace = true;
        pipeline.isReady();

        expect(postProcess.normalsInWorldSpace).toBe(true);

        geometryBufferRenderer.generateNormalsInWorldSpace = false;
        pipeline.isReady();

        expect(postProcess.normalsInWorldSpace).toBe(false);

        pipeline.dispose(true);
    });

    it.each([
        { mode: Camera.PERSPECTIVE_CAMERA, name: "a perspective" },
        { mode: Camera.ORTHOGRAPHIC_CAMERA, name: "an orthographic" },
    ])("should prepare the SSAO pass for $name camera when the original color pass is skipped", ({ mode }) => {
        // The SSAO and original-color effects compile independently, so the SSAO effect can be ready on a frame where the
        // original-color pass is skipped. The post-process manager still activates the SSAO pass, then applies it.
        engine._features.supportSSAO2 = true;
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        camera.mode = mode;
        scene.activeCamera = camera;
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1, [camera]);
        const thinPostProcess = getSSAO2PostProcess(pipeline);
        const ssaoPostProcess = getSSAOPostProcess(pipeline);
        const { effect, definesAtUpdate } = mockReadySSAOEffect(scene, thinPostProcess);

        ssaoPostProcess.activate(camera);
        expect(ssaoPostProcess.apply()).toBe(effect);

        expect(thinPostProcess.camera === camera).toBe(true);
        expect(effect.setTexture).toHaveBeenCalledWith("randomSampler", expect.anything());
        expect(definesAtUpdate).toHaveLength(1);
        if (mode === Camera.ORTHOGRAPHIC_CAMERA) {
            expect(definesAtUpdate[0]).toContain("#define ORTHOGRAPHIC_CAMERA");
            expect(effect.setFloat4).toHaveBeenCalledWith("viewport", expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number));
        } else {
            expect(definesAtUpdate[0]).not.toContain("#define ORTHOGRAPHIC_CAMERA");
        }

        pipeline.dispose();
    });

    it("should keep the SSAO effect of the pipeline when epsilon changes between draws", () => {
        engine._features.supportSSAO2 = true;
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1, [camera]);
        const thinPostProcess = getSSAO2PostProcess(pipeline);
        const ssaoPostProcess = getSSAOPostProcess(pipeline);
        const { effect, updateEffect, definesAtUpdate } = mockReadySSAOEffect(scene, thinPostProcess);

        ssaoPostProcess.activate(camera);
        expect(ssaoPostProcess.apply()).toBe(effect);
        expect(updateEffect).toHaveBeenCalledTimes(1);
        expect(definesAtUpdate).toHaveLength(1);

        for (const epsilon of [0.0005, 0.0123, 0.02]) {
            effect.setFloat.mockClear();
            pipeline.epsilon = epsilon;
            expect(pipeline.epsilon).toBe(epsilon);
            ssaoPostProcess.activate(camera);
            expect(ssaoPostProcess.apply()).toBe(effect);
            expect(updateEffect).toHaveBeenCalledTimes(1);
            expect(effect.setFloat).toHaveBeenCalledWith("epsilon", epsilon);
        }
        expect(definesAtUpdate).toHaveLength(1);
        expect(definesAtUpdate[0]).not.toContain("EPSILON");

        pipeline.dispose();
    });

    it("should select the orthographic SSAO variant before checking that the SSAO effect is ready", () => {
        // updateEffect() replaces the effect, so the variant must be selected before apply() checks readiness: otherwise the
        // pass would draw once with the previous (perspective) effect.
        engine._features.supportSSAO2 = true;
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        scene.activeCamera = camera;
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1, [camera]);
        const thinPostProcess = getSSAO2PostProcess(pipeline);
        const ssaoPostProcess = getSSAOPostProcess(pipeline);
        const { effect, updateEffect, definesAtUpdate } = mockReadySSAOEffect(scene, thinPostProcess);
        let ready = true;
        vi.spyOn(thinPostProcess, "isReady").mockImplementation(() => ready);
        updateEffect.mockImplementation(function (this: ThinSSAO2PostProcess) {
            ThinSSAO2PostProcess.prototype.updateEffect.call(this);
            ready = false;
        });

        ssaoPostProcess.activate(camera);
        expect(ssaoPostProcess.apply()).toBeNull();
        expect(effect.setTexture).not.toHaveBeenCalled();

        ready = true;
        ssaoPostProcess.activate(camera);
        expect(ssaoPostProcess.apply()).toBe(effect);

        expect(updateEffect).toHaveBeenCalledTimes(1);
        expect(definesAtUpdate[0]).toContain("#define ORTHOGRAPHIC_CAMERA");
        expect(effect.setTexture).toHaveBeenCalledWith("randomSampler", expect.anything());

        pipeline.dispose();
    });

    it("should not update the SSAO effect for a camera that activates the SSAO pass without applying it", () => {
        // An intermediate camera only activates the second pass of its chain (the SSAO pass) and does not apply it, so a
        // pipeline shared with an orthographic intermediate camera must keep the perspective variant of the presenting camera.
        engine._features.supportSSAO2 = true;
        const intermediateCamera = new FreeCamera("intermediate", new Vector3(0, 0, -10), scene);
        intermediateCamera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        intermediateCamera.isIntermediate = true;
        const presentingCamera = new FreeCamera("presenting", new Vector3(0, 0, -10), scene);
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1, [intermediateCamera, presentingCamera]);
        const thinPostProcess = getSSAO2PostProcess(pipeline);
        const ssaoPostProcess = getSSAOPostProcess(pipeline);
        const { effect, updateEffect, definesAtUpdate } = mockReadySSAOEffect(scene, thinPostProcess);
        const ssaoActivations = vi.fn();
        ssaoPostProcess.onActivateObservable.add(ssaoActivations);

        for (let frame = 0; frame < 3; frame++) {
            scene.activeCamera = intermediateCamera;
            scene.postProcessManager._finalizeFrame(intermediateCamera.isIntermediate);

            scene.activeCamera = presentingCamera;
            ssaoPostProcess.activate(presentingCamera);
            expect(ssaoPostProcess.apply()).toBe(effect);
            expect(thinPostProcess.camera === presentingCamera).toBe(true);
        }

        expect(ssaoActivations).toHaveBeenCalledTimes(6);
        expect(updateEffect).toHaveBeenCalledTimes(1);
        expect(definesAtUpdate[0]).not.toContain("#define ORTHOGRAPHIC_CAMERA");

        pipeline.dispose();
    });

    it("should rebuild the SSAO effect for the drawing camera after another camera changes mode and the effect is rebuilt", () => {
        // Camera A draws with the perspective variant, then switches to orthographic. A samples change rebuilds the effect while
        // the SSAO pass still holds camera A, so the new effect is the orthographic variant. Perspective camera B, drawing next,
        // must not bind its perspective uniforms to that variant.
        engine._features.supportSSAO2 = true;
        const cameraA = new FreeCamera("a", new Vector3(0, 0, -10), scene);
        const cameraB = new FreeCamera("b", new Vector3(0, 0, -10), scene);
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1, [cameraA, cameraB]);
        const thinPostProcess = getSSAO2PostProcess(pipeline);
        const ssaoPostProcess = getSSAOPostProcess(pipeline);
        const { effect, updateEffect, definesAtUpdate } = mockReadySSAOEffect(scene, thinPostProcess);
        const isOrthographicVariant = () => definesAtUpdate.at(-1)!.includes("#define ORTHOGRAPHIC_CAMERA");

        scene.activeCamera = cameraA;
        ssaoPostProcess.activate(cameraA);
        expect(ssaoPostProcess.apply()).toBe(effect);
        expect(isOrthographicVariant()).toBe(false);

        cameraA.mode = Camera.ORTHOGRAPHIC_CAMERA;
        pipeline.samples = 16;
        expect(isOrthographicVariant()).toBe(true);

        effect.setFloat.mockClear();
        effect.setMatrix.mockClear();
        scene.activeCamera = cameraB;
        ssaoPostProcess.activate(cameraB);
        expect(ssaoPostProcess.apply()).toBe(effect);

        expect(thinPostProcess.camera === cameraB).toBe(true);
        expect(isOrthographicVariant()).toBe(false);
        // the perspective variant unprojects with the inverse projection (the eyes of an XR camera are off-axis)
        expect(effect.setMatrix).toHaveBeenCalledWith("inverseProjection", expect.anything());

        // Camera B keeps the perspective variant on later draws.
        updateEffect.mockClear();
        ssaoPostProcess.activate(cameraB);
        expect(ssaoPostProcess.apply()).toBe(effect);
        expect(updateEffect).not.toHaveBeenCalled();

        pipeline.dispose();
    });

    it("should rebuild the effect for the camera mode when another update built the other variant", () => {
        // The camera turns orthographic, a samples change rebuilds the effect as the orthographic variant, and the camera turns
        // perspective again before the next draw: the effect must go back to the perspective variant.
        const postProcess = new ThinSSAO2PostProcess("ssao", scene);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        postProcess.camera = camera;
        const isOrthographicVariant = () => postProcess.drawWrapper.effect!.defines.includes("#define ORTHOGRAPHIC_CAMERA");

        postProcess.updateEffectForCameraMode();
        expect(isOrthographicVariant()).toBe(false);

        camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        postProcess.samples = 16;
        expect(isOrthographicVariant()).toBe(true);

        camera.mode = Camera.PERSPECTIVE_CAMERA;
        postProcess.updateEffectForCameraMode();
        expect(isOrthographicVariant()).toBe(false);

        const updateEffect = vi.spyOn(postProcess, "updateEffect");
        postProcess.updateEffectForCameraMode();
        expect(updateEffect).not.toHaveBeenCalled();

        postProcess.dispose();
        camera.dispose();
    });

    it("should keep the effect of each camera mode while the cameras switch, and release both on dispose", async () => {
        // A pipeline shared by a perspective and an orthographic camera rebuilds its effect on each switch: the variant of the
        // camera that does not render must stay compiled, else each switch would wait for a fresh effect.
        const postProcess = new ThinSSAO2PostProcess("ssao", scene);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        postProcess.camera = camera;
        const compiledEffects = () => Object.values((engine as unknown as { _compiledEffects: { [key: string]: Effect } })._compiledEffects);

        postProcess.updateEffectForCameraMode();
        const perspectiveEffect = postProcess.drawWrapper.effect!;
        // updateEffect releases an effect still compiling once its compilation settles
        await perspectiveEffect.whenCompiledAsync();

        camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        postProcess.updateEffectForCameraMode();
        const orthographicEffect = postProcess.drawWrapper.effect!;
        expect(orthographicEffect).not.toBe(perspectiveEffect);
        await orthographicEffect.whenCompiledAsync();
        expect(perspectiveEffect.isDisposed).toBe(false);

        for (let i = 0; i < 3; i++) {
            camera.mode = Camera.PERSPECTIVE_CAMERA;
            postProcess.updateEffectForCameraMode();
            expect(postProcess.drawWrapper.effect).toBe(perspectiveEffect);

            camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
            postProcess.updateEffectForCameraMode();
            expect(postProcess.drawWrapper.effect).toBe(orthographicEffect);
        }
        expect(perspectiveEffect.isDisposed).toBe(false);
        expect(orthographicEffect.isDisposed).toBe(false);
        // Wrapper + orthographic slot, perspective slot: the counts do not climb with the switches
        expect(orthographicEffect._refCount).toBe(2);
        expect(perspectiveEffect._refCount).toBe(1);

        postProcess.dispose();
        expect(perspectiveEffect.isDisposed).toBe(true);
        expect(orthographicEffect.isDisposed).toBe(true);
        expect(compiledEffects()).not.toContain(perspectiveEffect);
        expect(compiledEffects()).not.toContain(orthographicEffect);
        camera.dispose();
    });

    it("should draw the SSAO pass with the defines customized for it after the pipeline was created", () => {
        // The thin pipeline builds the effect under the pipeline name before the SSAO pass renames it "ssao", and the processing
        // can be registered after the pipeline is created: the first draw rebuilds the effect, even for a perspective camera, so
        // the customized defines apply. Code-only hooks that leave the defines unchanged are not covered: the engine returns the
        // effect it has cached for those defines.
        engine._features.supportSSAO2 = true;
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        const pipeline = new SSAO2RenderingPipeline("ssaoPipeline", scene, 1, [camera]);
        const thinPostProcess = getSSAO2PostProcess(pipeline);
        const ssaoPostProcess = getSSAOPostProcess(pipeline);
        const { effect, definesAtUpdate } = mockReadySSAOEffect(scene, thinPostProcess);
        EffectWrapper.RegisterShaderCodeProcessing("ssao", {
            defineCustomBindings: (_name, defines) => `${defines ?? ""}\n#define CUSTOM_SSAO`,
        });
        try {
            ssaoPostProcess.activate(camera);
            expect(ssaoPostProcess.apply()).toBe(effect);

            expect(thinPostProcess.name).toBe("ssao");
            expect(definesAtUpdate).toHaveLength(1);
            expect(definesAtUpdate[0]).toContain("#define CUSTOM_SSAO");
        } finally {
            EffectWrapper.RegisterShaderCodeProcessing("ssao");
            pipeline.dispose();
        }
    });

    it("should build the SSAO effect once on the first draw when the normal space changed after the pipeline was created", () => {
        // The normal-space sync on the first draw rebuilds the effect under the "ssao" name for the drawing camera, so the first
        // draw must not rebuild it again: that would set up the same variant twice and call the custom bindings twice. The camera
        // is orthographic, so that the sole build must also be the variant of the drawing camera.
        engine._features.supportSSAO2 = true;
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        scene.activeCamera = camera;
        const pipeline = new SSAO2RenderingPipeline("ssaoPipeline", scene, 1, [camera]);
        const thinPostProcess = getSSAO2PostProcess(pipeline);
        const ssaoPostProcess = getSSAOPostProcess(pipeline);
        const { effect, updateEffect, definesAtUpdate } = mockReadySSAOEffect(scene, thinPostProcess);
        const defineCustomBindings = vi.fn((_name: string, defines: Nullable<string>) => defines);
        EffectWrapper.RegisterShaderCodeProcessing("ssao", { defineCustomBindings });
        try {
            scene.prePassRenderer!.generateNormalsInWorldSpace = true;

            ssaoPostProcess.activate(camera);
            expect(ssaoPostProcess.apply()).toBe(effect);

            expect(updateEffect).toHaveBeenCalledTimes(1);
            expect(defineCustomBindings).toHaveBeenCalledTimes(1);
            expect(definesAtUpdate).toHaveLength(1);
            expect(definesAtUpdate[0]).toContain("#define ORTHOGRAPHIC_CAMERA");
            expect(definesAtUpdate[0]).toContain("#define NORMAL_WORLDSPACE");

            // Later draws do not rebuild it either.
            ssaoPostProcess.activate(camera);
            expect(ssaoPostProcess.apply()).toBe(effect);
            expect(updateEffect).toHaveBeenCalledTimes(1);
        } finally {
            EffectWrapper.RegisterShaderCodeProcessing("ssao");
            pipeline.dispose();
        }
    });

    it("should sync late prepass normal-space changes", () => {
        engine._features.supportSSAO2 = true;
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1);
        const postProcess = getSSAO2PostProcess(pipeline);
        const inactiveGeometryBufferRenderer = Object.create(GeometryBufferRenderer.prototype) as GeometryBufferRenderer;
        inactiveGeometryBufferRenderer.generateNormalsInWorldSpace = false;
        inactiveGeometryBufferRenderer.dispose = vi.fn();
        Object.defineProperty(inactiveGeometryBufferRenderer, "isSupported", { value: true });
        scene.geometryBufferRenderer = inactiveGeometryBufferRenderer;
        const prePassRenderer = scene.prePassRenderer!;

        expect(postProcess.normalsInWorldSpace).toBe(false);

        prePassRenderer.generateNormalsInWorldSpace = true;
        pipeline.isReady();

        expect(postProcess.normalsInWorldSpace).toBe(true);

        prePassRenderer.generateNormalsInWorldSpace = false;
        pipeline.isReady();

        expect(postProcess.normalsInWorldSpace).toBe(false);

        pipeline.dispose();
    });
});
