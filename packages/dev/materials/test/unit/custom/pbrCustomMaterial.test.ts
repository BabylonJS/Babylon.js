import { NullEngine } from "core/Engines/nullEngine";
import { Effect } from "core/Materials/effect";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { PBRCustomMaterial } from "materials/custom/pbrCustomMaterial";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

class TestNullEngine extends NullEngine {
    public getCompiledEffects(): Record<string, Effect> {
        return this._compiledEffects;
    }
}

describe("PBRCustomMaterial", () => {
    let engine: TestNullEngine;
    let scene: Scene;
    let material: PBRCustomMaterial;

    beforeEach(() => {
        engine = new TestNullEngine();
        scene = new Scene(engine);
        material = new PBRCustomMaterial("custom", scene);
    });

    afterEach(() => {
        delete Effect.ShadersStore[material._createdShaderName + "VertexShader"];
        delete Effect.ShadersStore[material._createdShaderName + "PixelShader"];
        scene.dispose();
        engine.dispose();
    });

    it("removes generated shader source entries when disposed", () => {
        const shaderName = material.Builder("", [], [], [], []);

        expect(Effect.ShadersStore[shaderName + "VertexShader"]).toBeDefined();
        expect(Effect.ShadersStore[shaderName + "PixelShader"]).toBeDefined();

        material.dispose(true, true);

        expect(Effect.ShadersStore[shaderName + "VertexShader"]).toBeUndefined();
        expect(Effect.ShadersStore[shaderName + "PixelShader"]).toBeUndefined();
    });

    it("holds a previous custom effect of a submesh once, until the material is disposed", () => {
        const shaderName = material.Builder("", [], [], [], []);
        const mesh = MeshBuilder.CreateBox("box", {}, scene);
        const subMesh = mesh.subMeshes[0];
        const shaderSource = {
            vertexSource: "void main(void) { gl_Position = vec4(0.0); }",
            fragmentSource: "void main(void) { gl_FragColor = vec4(1.0); }",
            vertexToken: shaderName,
            fragmentToken: shaderName,
        };
        const firstEffect = engine.createEffect(
            shaderSource,
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define FIRST",
                fallbacks: null,
                onCompiled: null,
                onError: null,
            },
            engine
        );
        const secondEffect = engine.createEffect(
            shaderSource,
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define SECOND",
                fallbacks: null,
                onCompiled: null,
                onError: null,
            },
            engine
        );

        material.onEffectCreatedObservable.notifyObservers({ effect: firstEffect, subMesh });
        subMesh._takeEffect(firstEffect);
        material.onEffectCreatedObservable.notifyObservers({ effect: secondEffect, subMesh });
        subMesh._takeEffect(secondEffect);

        // the draw wrapper of the submesh holds the first variant (one reference), which it can switch back to
        expect(firstEffect.isDisposed).toBe(false);
        expect(firstEffect._refCount).toBe(1);
        expect(secondEffect._refCount).toBe(1);

        material.dispose();
        expect(firstEffect.isDisposed).toBe(true);
        expect(secondEffect.isDisposed).toBe(true);
    });

    it("releases custom effects on dispose even if the effect was retrieved from the cache more than once", () => {
        const compiledEffects = engine.getCompiledEffects();
        const getCustomEffectCount = (shaderName: string) => Object.keys(compiledEffects).filter((key) => key.startsWith(shaderName + "+")).length;
        const shaderName = material.Builder("", [], [], [], []);
        const mesh = MeshBuilder.CreateBox("box", {}, scene);
        const subMesh = mesh.subMeshes[0];
        mesh.material = material;
        const shaderSource = {
            vertexSource: "void main(void) { gl_Position = vec4(0.0); }",
            fragmentSource: "void main(void) { gl_FragColor = vec4(1.0); }",
            vertexToken: shaderName,
            fragmentToken: shaderName,
        };
        const firstEffect = engine.createEffect(
            shaderSource,
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define FIRST",
                fallbacks: null,
                onCompiled: null,
                onError: null,
            },
            engine
        );
        const secondEffect = engine.createEffect(
            shaderSource,
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define SECOND",
                fallbacks: null,
                onCompiled: null,
                onError: null,
            },
            engine
        );
        const cachedSecondEffect = engine.createEffect(
            shaderSource,
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define SECOND",
                fallbacks: null,
                onCompiled: null,
                onError: null,
            },
            engine
        );

        expect(cachedSecondEffect).toBe(secondEffect);
        expect(secondEffect._refCount).toBe(2);

        subMesh._takeEffect(firstEffect);
        material.onEffectCreatedObservable.notifyObservers({ effect: secondEffect, subMesh });
        subMesh._takeEffect(secondEffect);
        material.dispose(true, true);

        expect(firstEffect.isDisposed).toBe(true);
        expect(secondEffect.isDisposed).toBe(true);
        expect(getCustomEffectCount(shaderName)).toBe(0);
    });
});
