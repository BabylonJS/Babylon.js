import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ShaderStore } from "core/Engines/shaderStore";
import { type Effect } from "core/Materials/effect";
import { type EffectWrapper } from "core/Materials/effectRenderer";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Logger } from "core/Misc/logger";
import { DepthPeelingRenderer } from "core/Rendering/depthPeelingRenderer";
import "core/Rendering/depthPeelingSceneComponent";
import { type PrePassRenderer } from "core/Rendering/prePassRenderer";
import "core/Rendering/prePassRendererSceneComponent";
import { ThinDepthPeelingRenderer } from "core/Rendering/thinDepthPeelingRenderer";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";

describe("DepthPeelingRenderer", () => {
    it("can be disposed when it could not enable the prepass renderer", () => {
        // The NullEngine has no draw buffers: the prepass renderer is not supported, the constructor warns and stops before creating
        // its textures
        const engine = new NullEngine();
        expect(engine.getCaps().drawBuffersExtension).toBe(false);
        // the draw buffer layouts the renderer builds first need a GL context
        (engine as unknown as { buildTextureLayout: () => number[] }).buildTextureLayout = () => [];
        const scene = new Scene(engine);
        const { Warn: warn, Error: error } = Logger;
        const messages: string[] = [];
        Logger.Warn = Logger.Error = (message: string) => messages.push(message);
        try {
            const renderer = new DepthPeelingRenderer(scene);
            expect(messages.some((message) => message.includes("PrePassRenderer needs WebGL 2 support"))).toBe(true);
            expect(messages.some((message) => message.includes("could not enable PrePass"))).toBe(true);
            expect(scene.prePassRenderer).toBeNull();

            expect(() => renderer.dispose()).not.toThrow();
        } finally {
            Logger.Warn = warn;
            Logger.Error = error;
            engine.dispose();
        }
    });
});

describe("DepthPeelingRenderer resources", () => {
    let engine: NullEngine;
    let scene: Scene;
    let loggerWarn: typeof Logger.Warn;

    beforeEach(() => {
        loggerWarn = Logger.Warn;
        // "could not enable PrePass": the NullEngine has no draw buffers
        Logger.Warn = () => {};
        engine = new NullEngine();
        // the draw buffer layouts the renderer builds first need a GL context
        (engine as unknown as { buildTextureLayout: () => number[] }).buildTextureLayout = () => [];
        scene = new Scene(engine);
    });

    afterEach(() => {
        engine.dispose();
        Logger.Warn = loggerWarn;
    });

    // The shaders of the effects in the engine cache (an effect leaves it when its last wrapper is disposed), and the observers of context
    // restoration, which each effect renderer adds and removes when disposed
    const effectShaders = () =>
        Object.values((engine as unknown as { _compiledEffects: Record<string, Effect> })._compiledEffects)
            .map((effect) => (effect.name as { fragment: string }).fragment)
            .sort();
    // (removed observers leave the list on the next tick)
    const contextRestoredObservers = () => engine.onContextRestoredObservable.observers.filter((observer) => !observer._willBeUnregistered).length;

    // The NullEngine can run neither the prepass renderer nor the render targets: let the constructor go on as if it could
    const createDepthPeelingRenderer = () => {
        scene.enablePrePassRenderer = () => ({}) as PrePassRenderer;
        const prototype = DepthPeelingRenderer.prototype as unknown as { _createTextures: () => void };
        const createTextures = prototype._createTextures;
        prototype._createTextures = () => {};
        try {
            return new DepthPeelingRenderer(scene);
        } finally {
            prototype._createTextures = createTextures;
        }
    };

    it("creates its effects once", () => {
        const observers = contextRestoredObservers();

        createDepthPeelingRenderer();

        // the back blend wrappers share their effect
        expect(effectShaders()).toEqual(["oitBackBlend", "oitFinal"]);
        expect(contextRestoredObservers()).toBe(observers + 1);
    });

    it("releases its effects and observers when disposed", () => {
        const observers = contextRestoredObservers();
        const renderer = createDepthPeelingRenderer();

        renderer.dispose();

        expect(effectShaders()).toEqual([]);
        expect(contextRestoredObservers()).toBe(observers);
    });

    it("releases the effects and observers of the thin renderer when disposed", () => {
        const observers = contextRestoredObservers();
        const renderer = new ThinDepthPeelingRenderer(scene);
        expect(effectShaders()).toEqual(["oitBackBlend", "oitFinalSimpleBlend"]);
        expect(contextRestoredObservers()).toBe(observers + 1);

        renderer.dispose();

        expect(effectShaders()).toEqual([]);
        expect(contextRestoredObservers()).toBe(observers);
    });

    it("disposes each of its render targets once", () => {
        const renderer = new ThinDepthPeelingRenderer(scene);
        const disposals = new Map<string, number>();
        const renderTarget = (name: string) => ({ dispose: () => disposals.set(name, (disposals.get(name) ?? 0) + 1) });
        const internals = renderer as unknown as Record<string, unknown>;
        internals._depthMrts = [renderTarget("depth0"), renderTarget("depth1")];
        internals._colorMrts = [renderTarget("color0"), renderTarget("color1")];
        internals._blendBackMrt = renderTarget("blendBack");

        renderer.dispose();

        expect(Object.fromEntries(disposals)).toEqual({ depth0: 1, depth1: 1, color0: 1, color1: 1, blendBack: 1 });
    });

    it("keeps one renderer while order independent transparency is toggled, and releases it with the scene", () => {
        const observers = contextRestoredObservers();
        let renderer: Nullable<ThinDepthPeelingRenderer> = null;
        for (let i = 0; i < 3; i++) {
            scene.useOrderIndependentTransparency = true;
            scene.isReady();
            renderer ??= scene.depthPeelingRenderer;
            expect(scene.depthPeelingRenderer).toBe(renderer);
            expect(effectShaders()).toEqual(["oitBackBlend", "oitFinal"]);
            expect(contextRestoredObservers()).toBe(observers + 1);

            scene.useOrderIndependentTransparency = false;
            scene.isReady();
            expect(effectShaders()).toEqual(["oitBackBlend", "oitFinal"]);
            expect(contextRestoredObservers()).toBe(observers + 1);
        }

        scene.dispose();

        expect(effectShaders()).toEqual([]);
        expect(contextRestoredObservers()).toBe(observers);
    });

    // The Rendering barrel, which registers every OIT shader, is not imported: the renderer loads the shaders of the effects it creates
    it("loads the shader of its final effect, also when it could not enable the prepass renderer", async () => {
        const loggedErrors: string[] = [];
        const loggerError = Logger.Error;
        Logger.Error = (message: string | any[]) => loggedErrors.push(String(message));
        try {
            scene.useOrderIndependentTransparency = true;
            const renderer = scene.depthPeelingRenderer as unknown as { _shaderLanguage: ShaderLanguage; _finalEffectWrapper: EffectWrapper };
            expect(scene.prePassRenderer).toBeNull();
            expect(loggedErrors.length).toBe(1);
            expect(loggedErrors[0]).toContain("PrePassRenderer needs WebGL 2 support");
            loggedErrors.length = 0;

            const effects = Object.values((engine as unknown as { _compiledEffects: Record<string, Effect> })._compiledEffects);
            const start = Date.now();
            while (!effects.every((effect) => effect.isReady() || effect.getCompilationError())) {
                expect(Date.now() - start, "the effects did not become ready").toBeLessThan(5000);
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(effects.map((effect) => effect.getCompilationError())).toEqual(["", ""]);
            expect(loggedErrors).toEqual([]);

            // and the WGSL shader, once the GLSL effects no longer load theirs
            renderer._shaderLanguage = ShaderLanguage.WGSL;
            await renderer._finalEffectWrapper.options.extraInitializationsAsync!();
            expect(ShaderStore.ShadersStoreWGSL["oitFinalPixelShader"]).toBeDefined();
        } finally {
            Logger.Error = loggerError;
        }
    });
});
