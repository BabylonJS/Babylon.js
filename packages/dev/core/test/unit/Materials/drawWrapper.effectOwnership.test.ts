import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { DirectionalLight } from "core/Lights/directionalLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import { Vector3 } from "core/Maths/math.vector";
import { DrawWrapper } from "core/Materials/drawWrapper";
import { Effect } from "core/Materials/effect";
import { Material } from "core/Materials/material";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import "core/Meshes/instancedMesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A draw wrapper holds one reference to its effect and to each effect it replaced (DrawWrapper._takeEffect), and releases them when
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

    it("keeps the reference of another owner when an effect is set again without a new reference (setEffect)", async () => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.material = new StandardMaterial("standard", scene);
        await renderReady();
        const drawWrapper = box.subMeshes[0]._getDrawWrapper()!;
        const effect = drawWrapper.effect!;
        // another owner of the cached effect, with the reference it got from engine.createEffect
        const other = new DrawWrapper(engine);
        effect._refCount++;
        other._takeEffect(effect);
        expect(effect._refCount).toBe(2);

        drawWrapper.setEffect(drawWrapper.effect, drawWrapper.defines);
        expect(effect._refCount).toBe(2);

        scene.dispose();
        expect(effect.isDisposed).toBe(false);
        other.dispose(true);
        expect(effect.isDisposed).toBe(true);
    });

    it("releases each effect it took once, even when setEffect makes one it holds current again", async () => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const material = new StandardMaterial("standard", scene);
        box.material = material;
        await renderReady();
        const subMesh = box.subMeshes[0];
        const a = subMesh.effect!;
        // A is shared with another owner, which got its own reference from engine.createEffect
        const other = new DrawWrapper(engine);
        a._refCount++;
        other._takeEffect(a);
        // A -> B
        material.disableLighting = true;
        await renderReady();
        const b = subMesh.effect!;
        expect(b).not.toBe(a);
        expect([a._refCount, b._refCount]).toEqual([2, 1]);

        subMesh.setEffect(a, subMesh.materialDefines);
        subMesh._getDrawWrapper()!.dispose(true);

        expect([a.isDisposed, a._refCount]).toEqual([false, 1]);
        expect(b.isDisposed).toBe(true);
        other.dispose(true);
        expect(a.isDisposed).toBe(true);
    });

    it("releases the effect a ShaderMaterial keeps on its own draw wrapper when made ready without a sub mesh", async () => {
        const material = new ShaderMaterial("shader", scene, { vertexSource: "void main() {}", fragmentSource: "void main() {}" }, { attributes: ["position"] });
        // the material stores its effects on the sub meshes, but isReady without a sub mesh keeps the effect on the material
        expect(material._storeEffectOnSubMeshes).toBe(true);
        await vi.waitFor(() => expect(material.isReady()).toBe(true));
        const effect = material._getDrawWrapper().effect!;
        expect(effect._refCount).toBe(1);

        material.dispose();

        expect(effect.isDisposed).toBe(true);
    });

    it("drops the variants the engine released with its cache once it takes another one, flush after flush", async () => {
        const material = new StandardMaterial("standard", scene);
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.material = material;
        await renderReady();
        const drawWrapper = box.subMeshes[0]._getDrawWrapper()!;
        // what ThinEngine.releaseEffects does (it is a no-op on the NullEngine): every effect disposes itself on the notification
        const releaseEffects = () => {
            (engine as unknown as { _compiledEffects: object })._compiledEffects = {};
            engine.onReleaseEffectsObservable.notifyObservers(engine);
        };
        for (let flush = 0; flush < 4; flush++) {
            // A/B: the wrapper holds both variants
            material.disableLighting = !material.disableLighting;
            await renderReady();
            expect(drawWrapper._heldEffects?.length).toBe(2);
            expect(drawWrapper._heldEffects!.every((effect) => !effect.isDisposed)).toBe(true);

            releaseEffects();
            // disposed, which cleared their code; the wrapper drops them when it takes its next effect, the generations do not add up
            expect(drawWrapper._heldEffects!.every((effect) => effect.isDisposed)).toBe(true);
            material.markAsDirty(Material.AllDirtyFlag);
            await renderReady();
            expect(drawWrapper._heldEffects!.length).toBe(1);
        }
    });

    it("registers nothing on the engine for the draw wrappers holding an effect", async () => {
        const observers = () => engine.onReleaseEffectsObservable.observers.length;
        const material = new StandardMaterial("standard", scene);
        for (let i = 0; i < 20; i++) {
            MeshBuilder.CreateBox(`box${i}`, {}, scene).material = material;
        }
        const before = observers();
        await renderReady();
        const compiled = effects("");
        expect(compiled.length).toBeGreaterThan(0);
        // each effect watches the release of the cache itself (Effect): the 20 draw wrappers that hold the default effect add nothing
        expect(observers() - before).toBe(compiled.length);
    });

    it("releases the variants a material is changed to beyond the last ones it switches between", async () => {
        const material = new StandardMaterial("standard", scene);
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.material = material;
        const variants: Effect[] = [];
        const changes = [
            () => {},
            () => (material.disableLighting = true),
            () => (material.pointsCloud = true),
            () => (scene.fogMode = Scene.FOGMODE_EXP),
            () => (material.disableLighting = false),
        ];
        for (const change of changes) {
            change();
            await renderReady();
            variants.push(box.subMeshes[0].effect!);
        }
        expect(new Set(variants).size).toBe(5);
        // released at the end of the next frame, as the frame in progress could still draw with them
        await new Promise((resolve) => setTimeout(resolve, 5));
        engine.beginFrame();
        scene.render();
        engine.endFrame();
        expect(variants.map((effect) => effect.isDisposed)).toEqual([true, true, false, false, false]);
        expect(box.subMeshes[0]._getDrawWrapper()!._heldEffects).toEqual(variants.slice(2));

        // switching back to a kept variant compiles nothing
        material.disableLighting = true;
        await renderReady();
        expect(box.subMeshes[0].effect).toBe(variants[3]);
        expect(effects("default").length).toBe(3);
    });

    it("keeps one reference to the effect forceCompilationAsync compiled for the first draw, released with the scene", async () => {
        const observers = () => engine.onReleaseEffectsObservable.observers.length;
        const material = new StandardMaterial("standard", scene);
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.material = material;
        const before = observers();
        for (let i = 0; i < 3; i++) {
            await material.forceCompilationAsync(box);
        }
        const compiled = effects("default");
        expect(compiled.length).toBe(1);
        const [effect] = compiled;
        // the reference of the material: the scratch sub meshes of the attempts gave theirs to it, and the engine keeps none of them
        expect(effect._refCount).toBe(1);
        expect(observers() - before).toBe(1);

        // the first draw finds the effect compiled
        scene.render();
        expect(box.subMeshes[0].effect).toBe(effect);
        expect(effect._refCount).toBe(2);

        scene.dispose();
        await new Promise((resolve) => setTimeout(resolve, 5));
        engine.onEndFrameObservable.notifyObservers(engine);
        expect(effect.isDisposed).toBe(true);
    });

    it("keeps the last effects forceCompilationAsync compiled for variants of a material, flush after flush", async () => {
        const material = new StandardMaterial("standard", scene);
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.material = material;
        const held = () => (material as unknown as { _ownDrawWrapper: DrawWrapper })._ownDrawWrapper._heldEffects!;
        // what ThinEngine.releaseEffects does (it is a no-op on the NullEngine): every effect disposes itself on the notification
        const releaseEffects = () => {
            (engine as unknown as { _compiledEffects: object })._compiledEffects = {};
            engine.onReleaseEffectsObservable.notifyObservers(engine);
        };
        const changes = [
            () => {},
            () => (material.disableLighting = !material.disableLighting),
            () => (material.pointsCloud = !material.pointsCloud),
            () => (scene.fogMode = scene.fogMode === Scene.FOGMODE_NONE ? Scene.FOGMODE_EXP : Scene.FOGMODE_NONE),
            () => (material.disableLighting = !material.disableLighting),
        ];
        const prewarmed: Effect[] = [];
        for (let flush = 0; flush < 3; flush++) {
            if (flush) {
                releaseEffects();
            }
            for (const change of changes) {
                change();
                await material.forceCompilationAsync(box);
                prewarmed.push(held()[held().length - 1]);
                expect(held().length).toBeLessThanOrEqual(DrawWrapper._MaxTakenEffects);
                expect(held().every((effect) => !effect.isDisposed)).toBe(true);
            }
        }
        expect(new Set(prewarmed).size).toBe(15);

        // the older variants are released at the end of the next frame, as the frame in progress could still draw with them
        await new Promise((resolve) => setTimeout(resolve, 5));
        engine.beginFrame();
        engine.endFrame();
        expect(held()).toEqual(prewarmed.slice(12));
        expect(held().every((effect) => effect._refCount === 1)).toBe(true);
        expect(prewarmed.slice(0, 12).every((effect) => effect.isDisposed)).toBe(true);
    });
    it("releases the effects forceCompilationAsync compiled for variants of a material with the scene, without another frame", async () => {
        const material = new StandardMaterial("standard", scene);
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.material = material;
        const changes = [
            () => {},
            () => (material.disableLighting = true),
            () => (material.pointsCloud = true),
            () => (scene.fogMode = Scene.FOGMODE_EXP),
            () => (material.disableLighting = false),
        ];
        const prewarmed = new Set<Effect>();
        for (const change of changes) {
            change();
            await material.forceCompilationAsync(box);
            for (const effect of effects("default")) {
                prewarmed.add(effect);
            }
        }
        expect(prewarmed.size).toBe(5);

        // the engine never ends another frame
        scene.dispose();
        expect([...prewarmed].every((effect) => effect.isDisposed)).toBe(true);
    });

    it("keeps the effects concurrent forceCompilationAsync calls wait for, frame after frame", async () => {
        const material = new StandardMaterial("standard", scene);
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.material = material;
        const created = new Set<Effect>();
        const createEffect = engine.createEffect.bind(engine);
        vi.spyOn(engine, "createEffect").mockImplementation((...args: Parameters<typeof createEffect>) => {
            const effect = createEffect(...args);
            created.add(effect);
            return effect;
        });
        // the shaders compile for a few frames
        let compiled = false;
        const isReady = Effect.prototype.isReady;
        vi.spyOn(Effect.prototype, "isReady").mockImplementation(function (this: Effect) {
            return compiled && isReady.call(this);
        });

        vi.useFakeTimers();
        try {
            // four variants, one more than a wrapper keeps
            const compilations = [{}, { useInstances: true }, { clipPlane: true }, { clipPlane: true, useInstances: true }].map(
                async (options) => await material.forceCompilationAsync(box, options)
            );
            // a frame between the polls (every 16 ms)
            for (let frame = 0; frame < 3; frame++) {
                await vi.advanceTimersByTimeAsync(2);
                engine.beginFrame();
                scene.render();
                engine.endFrame();
                await vi.advanceTimersByTimeAsync(14);
            }
            expect(created.size).toBe(4);
            expect([...created].every((effect) => !effect.isDisposed)).toBe(true);
            // each compilation keeps the reference to its effect until it is done: the material evicts none of them meanwhile
            const held = () => (material as unknown as { _ownDrawWrapper: DrawWrapper })._ownDrawWrapper._heldEffects;
            expect(held() ?? []).toEqual([]);

            compiled = true;
            await vi.advanceTimersByTimeAsync(16);
            await Promise.all(compilations);
            // each compilation found its effect again: none was released and compiled anew
            expect(created.size).toBe(4);
            // the material keeps the last ones
            expect(held()!.length).toBe(DrawWrapper._MaxTakenEffects);
        } finally {
            vi.useRealTimers();
        }
    });
});
