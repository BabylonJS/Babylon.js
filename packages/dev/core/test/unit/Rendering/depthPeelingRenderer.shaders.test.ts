import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ShaderStore } from "core/Engines/shaderStore";
import { NullEngine } from "core/Engines/nullEngine";
import { Logger } from "core/Misc/logger";
import { type Effect } from "core/Materials/effect";
import { type EffectWrapper } from "core/Materials/effectRenderer";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { DepthPeelingRenderer } from "core/Rendering/depthPeelingRenderer";
import { type PrePassRenderer } from "core/Rendering/prePassRenderer";
import { Scene } from "core/scene";

// Only the deep module is imported, not the Rendering barrel (which statically imports every OIT shader): the renderer must
// load the shaders of the effects it creates by itself, as a tree-shaken bundle only gets those.

type RendererInternals = {
    _shaderLanguage: ShaderLanguage;
    _blendBackEffectWrapper: EffectWrapper;
    _blendBackEffectWrapperPingPong: EffectWrapper;
    _finalEffectWrapper: EffectWrapper;
};

const ShaderNames: Record<string, string> = {
    _blendBackEffectWrapper: "oitBackBlendPixelShader",
    _blendBackEffectWrapperPingPong: "oitBackBlendPixelShader",
    _finalEffectWrapper: "oitFinalPixelShader",
};

describe("DepthPeelingRenderer shader loading", () => {
    let engine: NullEngine;
    let scene: Scene;
    let renderer: RendererInternals;
    let loggedErrors: string[];
    let loggerError: typeof Logger.Error;

    beforeEach(() => {
        loggedErrors = [];
        loggerError = Logger.Error;
        Logger.Error = (message: string | any[]) => loggedErrors.push(String(message));
        engine = new NullEngine();
        // the draw buffer layouts the renderer builds first need a GL context
        (engine as unknown as { buildTextureLayout: () => number[] }).buildTextureLayout = () => [];
        scene = new Scene(engine);
        // the NullEngine can run neither the prepass renderer nor the render targets: let the constructor go on to create its effects
        scene.enablePrePassRenderer = () => ({}) as PrePassRenderer;
        const prototype = DepthPeelingRenderer.prototype as unknown as { _createTextures: () => void };
        const createTextures = prototype._createTextures;
        prototype._createTextures = () => {};
        try {
            renderer = new DepthPeelingRenderer(scene) as unknown as RendererInternals;
        } finally {
            prototype._createTextures = createTextures;
        }
    });

    afterEach(() => {
        engine.dispose();
        Logger.Error = loggerError;
    });

    // Waits until every effect the engine created (including the ones the base constructor created first) is ready or failed, and
    // returns the compilation errors
    const settleEffectsAsync = async () => {
        const effects = () => Object.values((engine as unknown as { _compiledEffects: Record<string, Effect> })._compiledEffects);
        const start = Date.now();
        while (!effects().every((effect) => effect.isReady() || effect.getCompilationError())) {
            if (Date.now() - start > 5000) {
                throw new Error("the depth peeling effects did not become ready");
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return effects()
            .filter((effect) => effect.getCompilationError())
            .map((effect) => `${JSON.stringify(effect.name)}: ${effect.getCompilationError()}`);
    };

    it("creates its final effect from the oitFinal shader", () => {
        expect(renderer._finalEffectWrapper.options.fragmentShader).toBe("oitFinal");
    });

    for (const language of [ShaderLanguage.GLSL, ShaderLanguage.WGSL]) {
        const store = () => (language === ShaderLanguage.WGSL ? ShaderStore.ShadersStoreWGSL : ShaderStore.ShadersStore);

        it(`loads the ${language === ShaderLanguage.WGSL ? "WGSL" : "GLSL"} shader of each effect it creates`, async () => {
            // the effects were created in GLSL: their loaders read the language when they run, so let them finish before switching
            await settleEffectsAsync();
            renderer._shaderLanguage = language;
            for (const wrapperName of Object.keys(ShaderNames)) {
                const wrapper = renderer[wrapperName as keyof RendererInternals] as EffectWrapper;
                await wrapper.options.extraInitializationsAsync!();
                expect(store()[ShaderNames[wrapperName]], wrapperName).toBeDefined();
            }
            expect(loggedErrors).toEqual([]);
        });
    }

    it("compiles its effects", async () => {
        expect(await settleEffectsAsync()).toEqual([]);
        const wrappers = Object.keys(ShaderNames).map((name) => renderer[name as keyof RendererInternals] as EffectWrapper);
        expect(wrappers.map((wrapper) => wrapper.effect.isReady())).toEqual([true, true, true]);
        expect(loggedErrors).toEqual([]);
    });
});
