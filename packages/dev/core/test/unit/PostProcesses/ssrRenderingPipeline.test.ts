import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { SSRRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { type ThinSSRPostProcess } from "core/PostProcesses/thinSSRPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateOffAxisStereoCamera } from "./helpers/stereoCameras";

import "core/Engines/Extensions/engine.multiRender";

describe("SSRRenderingPipeline", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
        engine = new NullEngine();
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().texelFetch = true;
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(Array.from({ length: options.textureCount ?? 1 }, () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)));
            return target;
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // the matrices the reflections of the view of this camera are computed with: the SSR post-process is applied while the camera is rendered
    const matricesBoundFor = (pipeline: SSRRenderingPipeline, camera: Camera) => {
        const postProcess = (pipeline as unknown as { _ssrPostProcess: PostProcess })._ssrPostProcess;
        const thinPostProcess = (pipeline as unknown as { _thinSSRRenderingPipeline: { _ssrPostProcess: ThinSSRPostProcess } })._thinSSRRenderingPipeline._ssrPostProcess;
        // the null engine creates no textures in the prepass render target
        const textures = Array.from({ length: 16 }, () => ({ getSize: () => ({ width: 64, height: 64 }) }));
        vi.spyOn(scene.prePassRenderer!, "getRenderTarget").mockReturnValue({ textures } as any);
        vi.spyOn(scene.prePassRenderer!, "getIndex").mockReturnValue(0);
        const effect = {
            dispose: vi.fn(),
            setTexture: vi.fn(),
            setFloat: vi.fn(),
            setMatrix: vi.fn(),
            setVector3: vi.fn(),
        };
        thinPostProcess.drawWrapper.effect = effect as any;
        scene.activeCamera = camera;
        // PostProcess.apply: the observers of the post-process, then the bindings of its effect wrapper
        postProcess.onApplyObservable.notifyObservers(effect as any);
        thinPostProcess.bind(true);
        const matrix = (name: string) => Array.from((effect.setMatrix.mock.calls.find((call) => call[0] === name)![1] as Matrix).asArray());
        return { projection: matrix("projection"), invProjection: matrix("invProjectionMatrix"), view: matrix("view"), invView: matrix("invView") };
    };

    const expectedMatricesOf = (camera: Camera) => ({
        projection: Array.from(camera.getProjectionMatrix().asArray()),
        invProjection: Array.from(camera.getProjectionMatrix().clone().invert().asArray()),
        view: Array.from(camera.getViewMatrix().asArray()),
        invView: Array.from(camera.getViewMatrix().clone().invert().asArray()),
    });

    it("computes the reflections of each eye of a stereo camera with the off-axis projection and the view of the eye", () => {
        const { camera, left, right } = CreateOffAxisStereoCamera(scene);
        const pipeline = new SSRRenderingPipeline("ssr", scene, [camera]);

        for (let frame = 0; frame < 2; frame++) {
            for (const eye of [left, right]) {
                expect(matricesBoundFor(pipeline, eye)).toEqual(expectedMatricesOf(eye));
            }
        }
        expect(matricesBoundFor(pipeline, left).projection).not.toEqual(matricesBoundFor(pipeline, right).projection);

        pipeline.dispose();
    });

    it("computes the reflections of a camera with its matrices", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
        const pipeline = new SSRRenderingPipeline("ssr", scene, [camera]);

        expect(matricesBoundFor(pipeline, camera)).toEqual(expectedMatricesOf(camera));

        pipeline.dispose();
    });

    it("computes the reflections of each camera of a pipeline attached to two cameras with the matrices of that camera", () => {
        const cameraA = new FreeCamera("cameraA", new Vector3(0, 1, -5), scene);
        const cameraB = new FreeCamera("cameraB", new Vector3(3, 2, -5), scene);
        cameraB.fov = 1.2;
        const pipeline = new SSRRenderingPipeline("ssr", scene, [cameraA, cameraB]);

        expect(matricesBoundFor(pipeline, cameraA)).toEqual(expectedMatricesOf(cameraA));
        expect(matricesBoundFor(pipeline, cameraB)).toEqual(expectedMatricesOf(cameraB));

        pipeline.dispose();
    });

    it("computes the reflections with the depth in screen space", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
        const definesWith = (useScreenspaceDepth: boolean) => {
            const pipeline = new SSRRenderingPipeline("ssr", scene, [camera], false, Constants.TEXTURETYPE_UNSIGNED_BYTE, useScreenspaceDepth);
            const defines = (pipeline as unknown as { _ssrPostProcess: PostProcess })._ssrPostProcess.getEffect().defines.split("\n");
            pipeline.dispose();
            return defines;
        };

        const defines = definesWith(false);
        expect(defines).toContain("#define SSR_SUPPORTED");
        expect(definesWith(true).sort()).toEqual([...defines, "#define SSRAYTRACE_SCREENSPACE_DEPTH"].sort());
    });

    it("releases the old blur passes when the last camera is removed and a new one is attached", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const pipeline = new SSRRenderingPipeline("ssr", scene, [camera]);
        pipeline.blurDispersionStrength = 0.1;
        const count = engine.postProcesses.length;

        pipeline.removeCamera(camera);
        expect(camera._getFirstPostProcess()).toBeNull();
        expect(engine.postProcesses.length).toBe(count);

        const next = new FreeCamera("next", Vector3.Zero(), scene);
        pipeline.addCamera(next);
        expect(next._getFirstPostProcess()).not.toBeNull();
        expect(engine.postProcesses.length).toBe(count);
        pipeline.dispose();
        expect(next._getFirstPostProcess()).toBeNull();
    });

    it("releases all passes when disposed without attaching a camera", () => {
        const before = engine.postProcesses.length;
        const pipeline = new SSRRenderingPipeline("ssr", scene, []);
        pipeline.blurDispersionStrength = 0.1;
        expect(engine.postProcesses.length).toBe(before + 4);

        pipeline.dispose();

        expect(engine.postProcesses.length).toBe(before);
    });

    it("releases each shared pass once when disposing a pipeline with two cameras", () => {
        const cameras = [new FreeCamera("a", Vector3.Zero(), scene), new FreeCamera("b", Vector3.Zero(), scene)];
        const pipeline = new SSRRenderingPipeline("ssr", scene, cameras);
        pipeline.blurDispersionStrength = 0.1;
        const passes = cameras[0]._postProcesses.filter((pass) => pass !== null);
        expect(passes).toHaveLength(4);
        const disposed = passes.map((pass) => {
            const observer = vi.fn();
            pass.onDisposeObservable.add(observer);
            return observer;
        });

        pipeline.dispose();

        disposed.forEach((observer) => expect(observer).toHaveBeenCalledTimes(1));
        expect(cameras[0]._getFirstPostProcess()).toBeNull();
        expect(cameras[1]._getFirstPostProcess()).toBeNull();
    });
});
