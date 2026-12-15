import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { DirectionalLight } from "core/Lights/directionalLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import { Vector3 } from "core/Maths/math.vector";
import { Effect } from "core/Materials/effect";
import { Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import "core/Meshes/instancedMesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A draw wrapper holds one reference to its effect and to each effect it replaced (DrawWrapper.setEffect), and releases them when
// it is disposed: an effect a material or a renderer compiled again with other defines leaves the cache of the engine with the scene
describe("DrawWrapper effect ownership", () => {
    let engine: NullEngine;
    let scene: Scene;

    const effects = (prefix: string): Effect[] =>
        Object.entries((engine as unknown as { _compiledEffects: Record<string, Effect> })._compiledEffects)
            .filter(([key]) => key.startsWith(prefix))
            .map(([, effect]) => effect);
    const renderReady = async () => {
        await scene.whenReadyAsync();
        scene.render();
    };

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        new HemisphericLight("light", new Vector3(0, 1, 0), scene);
    });

    afterEach(() => {
        engine.dispose();
    });

    it.each([
        ["default", (s: Scene) => new StandardMaterial("standard", s)],
        ["pbr", (s: Scene) => new PBRMaterial("pbr", s)],
    ] as const)("releases the %s effects a material compiled again once its scene is disposed", async (prefix, create) => {
        const material = create(scene);
        MeshBuilder.CreateBox("box", {}, scene).material = material;
        await renderReady();
        // another variant
        material.disableLighting = true;
        await renderReady();
        // the same variant again
        material.markAsDirty(Material.AllDirtyFlag);
        await renderReady();
        const compiled = effects(prefix);
        expect(compiled.length).toBe(2);
        // one reference each, from the draw wrapper of the sub mesh
        expect(compiled.map((effect) => effect._refCount)).toEqual([1, 1]);

        scene.dispose();
        expect(effects(prefix)).toEqual([]);
        expect(compiled.every((effect) => effect.isDisposed)).toBe(true);
    });

    it("holds one reference to a variant compiled while the material keeps drawing with the previous one (allowShaderHotSwapping)", async () => {
        const material = new StandardMaterial("standard", scene);
        MeshBuilder.CreateBox("box", {}, scene).material = material;
        await renderReady();
        const [previous] = effects("default");

        // the new variant takes a few frames to compile: the material requests it again from the engine cache on each of them
        const isReady = Effect.prototype.isReady;
        let compilingFrames = 3;
        const spy = vi.spyOn(Effect.prototype, "isReady").mockImplementation(function (this: Effect) {
            return this === previous || compilingFrames <= 0 ? isReady.call(this) : false;
        });
        material.disableLighting = true;
        for (; compilingFrames > 0; compilingFrames--) {
            scene.render();
        }
        spy.mockRestore();
        await renderReady();

        const compiled = effects("default");
        expect(compiled.length).toBe(2);
        expect(compiled.map((effect) => effect._refCount)).toEqual([1, 1]);
        scene.dispose();
        expect(effects("default")).toEqual([]);
    });

    it("releases the shadow map effects of a caster whose instances come and go once its scene is disposed", async () => {
        const generator = new ShadowGenerator(64, new DirectionalLight("sun", new Vector3(-1, -2, -1), scene));
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.receiveShadows = true;
        generator.addShadowCaster(box);
        await renderReady();
        const instance = box.createInstance("instance");
        instance.position.x = 2;
        await renderReady();
        instance.dispose();
        await renderReady();
        const compiled = effects("shadowMap");
        expect(compiled.length).toBe(2);
        expect(compiled.map((effect) => effect._refCount)).toEqual([1, 1]);

        scene.dispose();
        // the render passes of the shadow map release their draw wrappers at the end of the next frame
        await new Promise((resolve) => setTimeout(resolve, 0));
        engine.endFrame();
        expect(effects("shadowMap")).toEqual([]);
    });
});
