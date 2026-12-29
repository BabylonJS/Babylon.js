import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { Vector3 } from "core/Maths/math.vector";
import { DepthOfFieldEffectBlurLevel } from "core/PostProcesses/depthOfFieldEffect";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { DefaultRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { TAARenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import "core/Layers/effectLayerSceneComponent";
import "core/Rendering/depthRendererSceneComponent";

const createDefaultPipeline = (scene: Scene, cameras: Camera[]) => {
    const pipeline = new DefaultRenderingPipeline("pipeline", true, scene, cameras);
    pipeline.bloomEnabled = true;
    pipeline.depthOfFieldEnabled = true;
    pipeline.fxaaEnabled = true;
    pipeline.sharpenEnabled = true;
    pipeline.grainEnabled = true;
    pipeline.chromaticAberrationEnabled = true;
    pipeline.glowLayerEnabled = true;
    return pipeline;
};

describe("Shared post-processes of the rendering pipelines", () => {
    let engine: NullEngine;
    let scene: Scene;
    let a: Camera;
    let b: Camera;

    beforeEach(() => {
        RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
        engine = new NullEngine();
        // Without these the default pipeline has no image processing, and the TAA pipeline is not supported
        const caps = engine.getCaps();
        caps.textureHalfFloatRender = true;
        caps.texelFetch = true;
        scene = new Scene(engine);
        [a, b] = ["a", "b"].map((name) => new FreeCamera(name, Vector3.Zero(), scene));
    });

    afterEach(async () => {
        // Lets the shader imports of the effects finish before the test ends
        const effects = Object.values((engine as any)._compiledEffects as { [key: string]: Effect });
        await Promise.all(effects.map((effect) => effect.whenCompiledAsync()));
        scene.dispose();
        engine.dispose();
    });

    const passesOf = (camera: Camera) => camera._postProcesses.filter((postProcess): postProcess is PostProcess => !!postProcess);

    const countDisposals = (postProcesses: PostProcess[]) => {
        const counts = postProcesses.map(() => 0);
        postProcesses.forEach((postProcess, index) => postProcess.onDisposeObservable.add(() => counts[index]++));
        return counts;
    };

    const waysToDetach: [string, (pipeline: DefaultRenderingPipeline | TAARenderingPipeline) => void][] = [
        ["removed", (pipeline) => pipeline.removeCamera(a)],
        [
            "detached twice by the pipeline manager",
            () => {
                scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline("pipeline", a);
                scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline("pipeline", a);
            },
        ],
    ];

    describe.each<[string, (scene: Scene, cameras: Camera[]) => DefaultRenderingPipeline | TAARenderingPipeline]>([
        ["DefaultRenderingPipeline", createDefaultPipeline],
        ["TAARenderingPipeline", (scene, cameras) => new TAARenderingPipeline("pipeline", scene, cameras)],
    ])("%s", (_name, createPipeline) => {
        it("releases everything when it never had a camera", () => {
            const pipeline = createPipeline(scene, []);
            expect(engine.postProcesses.length).toBeGreaterThan(0);

            pipeline.dispose();

            expect(engine.postProcesses).toEqual([]);
            expect(scene.effectLayers ?? []).toEqual([]);
        });

        it.each(waysToDetach)("releases everything when its only camera was %s", (_way, detachCamera) => {
            const pipeline = createPipeline(scene, [a]);

            detachCamera(pipeline);
            pipeline.dispose();

            expect(engine.postProcesses).toEqual([]);
            expect(scene.effectLayers ?? []).toEqual([]);
            expect(passesOf(a)).toEqual([]);
        });

        it("releases the replaced post-processes when its only camera is removed before another one is added", () => {
            const pipeline = createPipeline(scene, [a]);
            const count = engine.postProcesses.length;

            pipeline.removeCamera(a);
            expect(engine.postProcesses.length).toBe(count);
            pipeline.addCamera(b);
            expect(engine.postProcesses.length).toBe(count);
            expect(passesOf(b).length).toBeGreaterThan(0);

            pipeline.dispose();
            expect(engine.postProcesses).toEqual([]);
        });

        it("disposes each post-process once when it has two cameras, one of them no longer in the scene", () => {
            const pipeline = createPipeline(scene, [a, b]);
            const disposals = countDisposals(engine.postProcesses.slice());
            const attached = passesOf(a);
            scene.removeCamera(b);

            pipeline.dispose();

            expect(disposals).toEqual(disposals.map(() => 1));
            expect(attached.filter((postProcess) => postProcess.onApplyObservable.hasObservers())).toEqual([]);
            expect(engine.postProcesses).toEqual([]);
            expect(pipeline.cameras).toEqual([]);
            expect([passesOf(a), passesOf(b)]).toEqual([[], []]);
        });
    });

    it.each(waysToDetach)("leaves the image processing to the pipeline that replaced it when its camera was %s before its disposal", (_way, detachCamera) => {
        const replaced = createDefaultPipeline(scene, [a]);
        detachCamera(replaced);
        const pipeline = new DefaultRenderingPipeline("replacement", true, scene, [a]);

        replaced.dispose();

        expect(engine.postProcesses.filter((postProcess) => postProcess.name === "imageProcessing")).toEqual([pipeline.imageProcessing]);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);

        pipeline.dispose();

        expect(engine.postProcesses).toEqual([]);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
    });

    it("releases a default pipeline created with the active camera of a scene that has none", () => {
        scene.activeCamera = null;
        const pipeline = new DefaultRenderingPipeline("pipeline", true, scene, [scene.activeCamera!]);
        pipeline.bloomEnabled = true;
        pipeline.bloomScale = 0.25;

        pipeline.dispose();

        expect(engine.postProcesses).toEqual([]);
    });

    it("releases a TAA pipeline whose only camera was removed twice while it was disabled", () => {
        const pipeline = new TAARenderingPipeline("pipeline", scene, [a]);
        pipeline.isEnabled = false;
        pipeline.removeCamera(a);
        pipeline.removeCamera(a);

        pipeline.dispose();

        expect(engine.postProcesses).toEqual([]);
    });

    const settings: [string, (pipeline: DefaultRenderingPipeline) => void, (pipeline: DefaultRenderingPipeline) => PostProcess[]][] = [
        ["bloomScale", (pipeline) => (pipeline.bloomScale = 0.25), (pipeline) => pipeline.bloom._effects],
        ["depthOfFieldBlurLevel", (pipeline) => (pipeline.depthOfFieldBlurLevel = DepthOfFieldEffectBlurLevel.High), (pipeline) => pipeline.depthOfField._effects],
    ];

    it.each(settings)("releases the replaced post-processes of a default pipeline without a camera when %s changes", (_name, change, effectsOf) => {
        const pipeline = createDefaultPipeline(scene, []);
        const replaced = effectsOf(pipeline);

        change(pipeline);

        expect(effectsOf(pipeline)).not.toBe(replaced);
        expect(engine.postProcesses.filter((postProcess) => replaced.includes(postProcess))).toEqual([]);
        pipeline.dispose();
    });

    it.each(settings)("detaches the replaced post-processes from both cameras and disposes them once when %s changes, before the next build", (_name, change, effectsOf) => {
        const pipeline = createDefaultPipeline(scene, [a, b]);
        const replaced = effectsOf(pipeline);
        const disposals = countDisposals(replaced);
        expect(passesOf(b)).toEqual(expect.arrayContaining(replaced));

        pipeline.automaticBuild = false;
        change(pipeline);

        expect(disposals).toEqual(replaced.map(() => 1));
        for (const camera of [a, b]) {
            expect(passesOf(camera).filter((postProcess) => replaced.includes(postProcess))).toEqual([]);
        }
        pipeline.dispose();
    });
});
