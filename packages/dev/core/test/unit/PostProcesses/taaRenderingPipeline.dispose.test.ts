import { describe, it, expect } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { MaterialPluginBase } from "core/Materials/materialPluginBase";
import { RegisterMaterialPlugin, UnregisterMaterialPlugin } from "core/Materials/materialPluginManager";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { TAAMaterialManager } from "core/PostProcesses/RenderPipeline/Pipelines/taaMaterialManager";
import { TAARenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import { Scene } from "core/scene";

describe("TAARenderingPipeline dispose", () => {
    it("releases the TAA effect of the thin post process it lends to its post process", () => {
        const engine = new NullEngine();
        engine.getCaps().texelFetch = true;
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        const taaRefs = () => {
            let refs = 0;
            const compiledEffects = (engine as unknown as { _compiledEffects: Record<string, { _refCount: number }> })._compiledEffects;
            for (const key in compiledEffects) {
                if (key.startsWith("postprocess+taa@")) {
                    refs += compiledEffects[key]._refCount;
                }
            }
            return refs;
        };

        const pipeline = new TAARenderingPipeline("taa", scene, [camera]);
        expect(taaRefs()).toBeGreaterThan(0);

        pipeline.dispose();

        expect(taaRefs()).toBe(0);
        scene.dispose();
        engine.dispose();
    });

    it("keeps the jitter of the materials of a scene whose TAA material manager outlives the one of another scene", () => {
        const engine = new NullEngine();
        // the TAA factory adds its plugin to a material whose plugin manager exists when it is created: one of another global plugin
        RegisterMaterialPlugin("Other", (material) => new (class extends MaterialPluginBase {})(material, "Other", 100));
        // the manager of a reprojecting TAA post process in each scene
        const scenes = [new Scene(engine), new Scene(engine)];
        const managers = scenes.map((scene) => new TAAMaterialManager(scene));
        const jitterManager = (scene: Scene) =>
            (new StandardMaterial("material", scene).pluginManager?.getPlugin("TAAJitter") as unknown as { manager: TAAMaterialManager } | null)?.manager ?? null;
        expect(scenes.map(jitterManager)).toEqual(managers);

        managers[0].dispose();
        // disposed twice, it releases its registration once
        managers[0].dispose();

        expect(scenes.map(jitterManager)).toEqual([null, managers[1]]);
        managers[1].dispose();
        expect(jitterManager(scenes[1])).toBeNull();
        UnregisterMaterialPlugin("Other");
        engine.dispose();
    });
});
