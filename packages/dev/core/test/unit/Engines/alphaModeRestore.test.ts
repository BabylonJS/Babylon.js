import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RegisterAbstractEngineStates } from "core/Engines/AbstractEngine/abstractEngine.states.pure";
import { type AbstractEngine } from "core/Engines/abstractEngine";
import { Constants } from "core/Engines/constants";
import { Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { RegisterEnginesWebGPUExtensionsEngineAlpha } from "core/Engines/WebGPU/Extensions/engine.alpha.pure";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { AlphaState } from "core/States/alphaCullingState";
import { DepthCullingState } from "core/States/depthCullingState";
import { CreateMockWebGL2Canvas } from "./mockWebGL2Canvas";

function createWebGPUEngine(): AbstractEngine {
    RegisterAbstractEngineStates();
    RegisterEnginesWebGPUExtensionsEngineAlpha();
    return Object.assign(Object.create(WebGPUEngine.prototype), {
        _alphaState: new AlphaState(true),
        _alphaMode: Array(8).fill(-1),
        _depthCullingState: new DepthCullingState(),
        _cacheRenderPipeline: { setDepthWriteEnabled: vi.fn(), setAlphaBlendEnabled: vi.fn(), setAlphaBlendFactors: vi.fn() },
    });
}

const engines: Record<string, () => AbstractEngine> = {
    NullEngine: () => new NullEngine(),
    Engine: () => new Engine(CreateMockWebGL2Canvas().canvas),
    WebGPUEngine: createWebGPUEngine,
};

describe("restoring the alpha mode of an engine without an alpha mode", () => {
    beforeEach(() => {
        vi.stubGlobal("WebGL2RenderingContext", {});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it.each(["Engine", "WebGPUEngine"])("%s keeps the blending off and the depth write on", (name) => {
        const engine = engines[name]();

        engine.setAlphaMode(engine.getAlphaMode());

        expect(engine.alphaState.alphaBlend).toBe(false);
        expect(engine.getDepthWrite()).toBe(true);
    });

    it.each(["NullEngine", "Engine", "WebGPUEngine"])("%s turns the blending off and the depth write on again", (name) => {
        const engine = engines[name]();

        for (const targetIndex of [0, 1]) {
            const alphaMode = engine.getAlphaMode(targetIndex);
            engine.setAlphaMode(Constants.ALPHA_COMBINE, false, targetIndex);
            expect(engine.alphaState.alphaBlend).toBe(true);

            engine.setAlphaMode(alphaMode, false, targetIndex);

            expect(engine.alphaState.alphaBlend).toBe(false);
            expect(engine.getDepthWrite()).toBe(true);
        }
    });

    it.each(["NullEngine", "Engine", "WebGPUEngine"])("%s does not change the depth write when it is asked not to", (name) => {
        const engine = engines[name]();
        engine.setDepthWrite(false);

        const alphaMode = engine.getAlphaMode();
        engine.setAlphaMode(Constants.ALPHA_COMBINE, true);
        engine.setAlphaMode(alphaMode, true);

        expect(engine.alphaState.alphaBlend).toBe(false);
        expect(engine.getDepthWrite()).toBe(false);
    });
});
