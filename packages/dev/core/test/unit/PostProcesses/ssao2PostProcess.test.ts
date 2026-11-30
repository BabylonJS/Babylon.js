import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { SSAO2RenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { ThinSSAO2PostProcess } from "core/PostProcesses/thinSSAO2PostProcess";
import { type PrePassRenderTarget } from "core/Materials/Textures/prePassRenderTarget";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer.pure";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function getSSAO2PostProcess(pipeline: SSAO2RenderingPipeline): ThinSSAO2PostProcess {
    return (pipeline as unknown as { _thinSSAORenderingPipeline: { _ssaoPostProcess: ThinSSAO2PostProcess } })._thinSSAORenderingPipeline._ssaoPostProcess;
}

function getSSAOPostProcess(pipeline: SSAO2RenderingPipeline): PostProcess {
    return (pipeline as unknown as { _ssaoPostProcess: PostProcess })._ssaoPostProcess;
}

// Gives the SSAO pass a ready mock effect, and records the defines of each updateEffect() call instead of creating an effect.
function mockReadySSAOEffect(scene: Scene, thinPostProcess: ThinSSAO2PostProcess) {
    vi.spyOn(scene.prePassRenderer!, "getRenderTarget").mockReturnValue({ textures: [] } as unknown as PrePassRenderTarget);
    const definesAtUpdate: string[] = [];
    const updateEffect = vi.spyOn(thinPostProcess, "updateEffect").mockImplementation(() => {
        definesAtUpdate.push((thinPostProcess as unknown as { _getDefinesForSSAO(): string })._getDefinesForSSAO());
    });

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
        updateEffect.mockImplementation(() => {
            definesAtUpdate.push((thinPostProcess as unknown as { _getDefinesForSSAO(): string })._getDefinesForSSAO());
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
