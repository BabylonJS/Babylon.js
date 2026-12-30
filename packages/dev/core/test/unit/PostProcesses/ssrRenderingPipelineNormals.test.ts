import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { type Effect } from "core/Materials/effect";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Vector3 } from "core/Maths/math.vector";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { SSRRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline";
import { type ThinSSRRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/thinSSRRenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer";
import { Scene } from "core/scene";

import "core/Engines/Extensions/engine.multiRender";

describe("SSRRenderingPipeline normals", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: FreeCamera;

    beforeEach(() => {
        RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
        engine = new NullEngine();
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().texelFetch = true;
        engine.getCaps().maxDrawBuffers = 8;
        // the geometry buffer asks for a texture layout that the null engine has no context for
        vi.spyOn(engine, "buildTextureLayout").mockReturnValue([]);
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(Array.from({ length: options.textureCount ?? 1 }, () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)));
            return target;
        });
        scene = new Scene(engine);
        camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
        scene.activeCamera = camera;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const passesOf = (pipeline: SSRRenderingPipeline) => {
        const thin = (pipeline as unknown as { _thinSSRRenderingPipeline: ThinSSRRenderingPipeline })._thinSSRRenderingPipeline;
        return [thin._ssrPostProcess, thin._ssrBlurCombinerPostProcess];
    };

    // PostProcessManager activates the SSR post process before it applies the post processes of the frame
    const renderFrame = (pipeline: SSRRenderingPipeline, renderingCamera = camera) => {
        (pipeline as unknown as { _ssrPostProcess: PostProcess })._ssrPostProcess.activate(renderingCamera);
    };

    const normalDefinesOf = (pipeline: SSRRenderingPipeline) =>
        passesOf(pipeline).map((pass) => ({
            worldSpace: pass.options.defines!.includes("#define SSR_NORMAL_IS_IN_WORLDSPACE"),
            unsigned: pass.options.defines!.includes("#define SSR_DECODE_NORMAL"),
        }));

    const bothPasses = (worldSpace: boolean, unsigned: boolean) => [
        { worldSpace, unsigned },
        { worldSpace, unsigned },
    ];

    const unsignedNormals = {
        [GeometryBufferRenderer.NORMAL_TEXTURE_TYPE]: { textureType: Constants.TEXTURETYPE_UNSIGNED_INT_2_10_10_10_REV, textureFormat: Constants.TEXTUREFORMAT_RGBA },
    };

    for (const forceGeometryBuffer of [true, false]) {
        const rendererName = forceGeometryBuffer ? "geometry buffer" : "prepass";

        it(`follows the space of the normals of the ${rendererName} renderer in both directions`, () => {
            const pipeline = new SSRRenderingPipeline("ssr", scene, [camera], forceGeometryBuffer);
            const renderer = (forceGeometryBuffer ? scene.geometryBufferRenderer : scene.prePassRenderer)!;
            renderFrame(pipeline);
            expect(normalDefinesOf(pipeline)).toEqual(bothPasses(false, false));

            renderer.generateNormalsInWorldSpace = true;
            renderFrame(pipeline);
            expect(normalDefinesOf(pipeline)).toEqual(bothPasses(true, false));

            renderer.generateNormalsInWorldSpace = false;
            renderFrame(pipeline);
            expect(normalDefinesOf(pipeline)).toEqual(bothPasses(false, false));

            pipeline.dispose();
        });

        it(`updates the effects only when the normals of the ${rendererName} renderer change`, () => {
            const pipeline = new SSRRenderingPipeline("ssr", scene, [camera], forceGeometryBuffer);
            const renderer = (forceGeometryBuffer ? scene.geometryBufferRenderer : scene.prePassRenderer)!;
            renderFrame(pipeline);
            const updates = passesOf(pipeline).map((pass) => vi.spyOn(pass, "updateEffect"));

            renderFrame(pipeline);
            renderFrame(pipeline);
            updates.forEach((update) => expect(update).not.toHaveBeenCalled());

            renderer.generateNormalsInWorldSpace = true;
            renderFrame(pipeline);
            renderFrame(pipeline);
            updates.forEach((update) => expect(update).toHaveBeenCalledTimes(1));

            pipeline.dispose();
        });
    }

    it("decodes the normals that the geometry buffer stores in an unsigned texture, until it stores them signed", () => {
        scene.enableGeometryBufferRenderer(1, Constants.TEXTUREFORMAT_DEPTH16, unsignedNormals);
        const pipeline = new SSRRenderingPipeline("ssr", scene, [camera], true);
        expect(normalDefinesOf(pipeline)).toEqual(bothPasses(false, true));

        scene.disableGeometryBufferRenderer();
        scene.enableGeometryBufferRenderer()!.enableReflectivity = true;
        renderFrame(pipeline);
        expect(normalDefinesOf(pipeline)).toEqual(bothPasses(false, false));

        scene.disableGeometryBufferRenderer();
        scene.enableGeometryBufferRenderer(1, Constants.TEXTUREFORMAT_DEPTH16, unsignedNormals)!.enableReflectivity = true;
        renderFrame(pipeline);
        expect(normalDefinesOf(pipeline)).toEqual(bothPasses(false, true));

        pipeline.dispose();
    });

    it("tells the unsigned normals from the other textures when the geometry buffer has no depth texture", () => {
        const { NORMAL_TEXTURE_TYPE, REFLECTIVITY_TEXTURE_TYPE } = GeometryBufferRenderer;
        for (const unsignedTexture of [NORMAL_TEXTURE_TYPE, REFLECTIVITY_TEXTURE_TYPE]) {
            scene.enableGeometryBufferRenderer(1, Constants.TEXTUREFORMAT_DEPTH16, { [unsignedTexture]: unsignedNormals[NORMAL_TEXTURE_TYPE] });
            // the pipeline replaces the depth texture, the first one, with a screen space depth texture
            const pipeline = new SSRRenderingPipeline("ssr", scene, [camera], true, Constants.TEXTURETYPE_UNSIGNED_BYTE, true);
            expect(scene.geometryBufferRenderer!.enableDepth).toBe(false);
            expect(normalDefinesOf(pipeline)).toEqual(bothPasses(false, unsignedTexture === NORMAL_TEXTURE_TYPE));

            pipeline.dispose();
            scene.disableGeometryBufferRenderer();
        }
    });

    for (const useScreenspaceDepth of [false, true]) {
        it(`gives the normals to the fresnel of the blur combiner ${useScreenspaceDepth ? "with" : "without"} the screen space depth`, () => {
            const pipeline = new SSRRenderingPipeline("ssr", scene, [camera], true, Constants.TEXTURETYPE_UNSIGNED_BYTE, useScreenspaceDepth);
            pipeline.useFresnel = true;
            const combiner = (pipeline as unknown as { _blurCombinerPostProcess: PostProcess })._blurCombinerPostProcess;
            const setTexture = vi.fn();
            combiner.onApplyObservable.notifyObservers({ setTexture, setTextureFromPostProcess: vi.fn() } as unknown as Effect);

            const renderer = scene.geometryBufferRenderer!;
            const normals = renderer.getGBuffer().textures[renderer.getTextureIndex(GeometryBufferRenderer.NORMAL_TEXTURE_TYPE)];
            expect(setTexture).toHaveBeenCalledWith("normalSampler", normals);

            pipeline.dispose();
        });
    }

    it("follows the normals for each camera of the pipeline", () => {
        const other = new FreeCamera("other", new Vector3(3, 1, -5), scene);
        const pipeline = new SSRRenderingPipeline("ssr", scene, [camera, other], true);

        scene.geometryBufferRenderer!.generateNormalsInWorldSpace = true;
        scene.activeCamera = other;
        renderFrame(pipeline, other);
        expect(normalDefinesOf(pipeline)).toEqual(bothPasses(true, false));

        pipeline.dispose();
    });
});
