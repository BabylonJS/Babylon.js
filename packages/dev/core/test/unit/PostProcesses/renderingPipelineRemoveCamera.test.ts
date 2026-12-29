import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { Vector3 } from "core/Maths/math.vector";
import { DefaultRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { SSRRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline";
import { TAARenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Pipeline = DefaultRenderingPipeline | SSRRenderingPipeline | TAARenderingPipeline;

describe.each<[string, (scene: Scene, cameras: Camera[]) => Pipeline]>([
    ["DefaultRenderingPipeline", (scene, cameras) => new DefaultRenderingPipeline("pipeline", true, scene, cameras)],
    ["SSRRenderingPipeline", (scene, cameras) => new SSRRenderingPipeline("pipeline", scene, cameras)],
    ["TAARenderingPipeline", (scene, cameras) => new TAARenderingPipeline("pipeline", scene, cameras)],
])("%s.removeCamera", (pipelineName, createPipeline) => {
    let engine: NullEngine;
    let scene: Scene;
    let a: Camera;
    let b: Camera;
    let c: Camera;

    beforeEach(() => {
        RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
        engine = new NullEngine();
        // Without these the default pipeline has no image processing, and the SSR and TAA pipelines are not supported
        const caps = engine.getCaps();
        caps.textureHalfFloatRender = true;
        caps.drawBuffersExtension = true;
        caps.texelFetch = true;
        scene = new Scene(engine);
        [a, b, c] = ["a", "b", "c"].map((name) => new FreeCamera(name, Vector3.Zero(), scene));
    });

    afterEach(async () => {
        // Lets the shader imports of the effects finish before the test ends
        const effects = Object.values((engine as any)._compiledEffects as { [key: string]: Effect });
        await Promise.all(effects.map((effect) => effect.whenCompiledAsync()));
        scene.dispose();
        engine.dispose();
    });

    const names = (pipeline: Pipeline) => pipeline.cameras.map((camera) => camera.name);

    it("keeps the other cameras when the same camera is removed twice", () => {
        const pipeline = createPipeline(scene, [a, b, c]);

        pipeline.removeCamera(b);
        expect(names(pipeline)).toEqual(["a", "c"]);

        pipeline.removeCamera(b);
        expect(names(pipeline)).toEqual(["a", "c"]);
    });

    it("removes only the requested camera among those attached by the pipeline manager", () => {
        const pipeline = createPipeline(scene, [a]);
        scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline("pipeline", [b, c]);
        expect(names(pipeline)).toEqual(["a", "b", "c"]);
        const postProcesses = c._postProcesses.slice();
        expect(postProcesses.length).toBeGreaterThan(0);

        pipeline.removeCamera(b);

        expect(names(pipeline)).toEqual(["a", "c"]);
        expect(b._postProcesses.filter((postProcess) => postProcess)).toEqual([]);
        expect(c._postProcesses.length).toBe(postProcesses.length);
        expect(c._postProcesses.every((postProcess, index) => postProcess === postProcesses[index])).toBe(true);
    });

    // The first post process of this pipeline clears instead of the scene
    it.runIf(pipelineName === "DefaultRenderingPipeline")("lets the scene clear again when the active camera, attached by the pipeline manager, is removed", () => {
        const pipeline = createPipeline(scene, [a]);
        scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline("pipeline", b);
        scene.activeCamera = b;
        expect(scene.autoClear).toBe(false);

        pipeline.removeCamera(b);

        expect(scene.autoClear).toBe(true);
    });

    it("changes nothing for a camera that is not in the pipeline, and removes the one that is", () => {
        const pipeline = createPipeline(scene, [a]);
        // A build replaces the post processes of the camera
        const postProcesses = a._postProcesses.slice();
        expect(postProcesses.length).toBeGreaterThan(0);

        pipeline.removeCamera(b);

        expect(names(pipeline)).toEqual(["a"]);
        expect(a._postProcesses.length).toBe(postProcesses.length);
        expect(a._postProcesses.every((postProcess, index) => postProcess === postProcesses[index])).toBe(true);

        pipeline.removeCamera(a);

        expect(names(pipeline)).toEqual([]);
        expect(a._postProcesses.filter((postProcess) => postProcess)).toEqual([]);
    });
});
