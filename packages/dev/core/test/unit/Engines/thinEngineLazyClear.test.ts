import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Color4 } from "core/Maths/math.color";
import { ThinEngine } from "core/Engines/thinEngine.pure";
import { NullEngine } from "core/Engines/nullEngine.pure";
import { WebGLPipelineContext } from "core/Engines/WebGL/webGLPipelineContext";

import { CreateMockWebGL2Canvas } from "./mockWebGL2Canvas";

/**
 * The lazy clear is an extension (thinEngine.lazyClear, which Engine imports): a ThinEngine without it issues every clear at once
 * and keeps nothing for it. Only engines created after the extension imports can track their full binding history.
 */
describe("Lazy clear of a bare ThinEngine", () => {
    const engines: ThinEngine[] = [];
    beforeEach(() => {
        vi.stubGlobal("WebGL2RenderingContext", { SRGB: 0x8c40, SRGB8: 0x8c41, SRGB8_ALPHA8: 0x8c43 });
    });
    afterEach(() => {
        for (const engine of engines.splice(0)) {
            engine.dispose();
        }
        vi.unstubAllGlobals();
    });

    const createEngine = () => {
        const { canvas, clear } = CreateMockWebGL2Canvas();
        const engine = new ThinEngine(canvas, false, { stencil: true });
        engines.push(engine);
        // the canvas too: nothing reads it without the engine here
        engine.lazyCanvasClear = true;
        clear.mockClear();
        return { engine, clear };
    };

    // as a scene clears the target of a camera
    const clearAsScene = (engine: ThinEngine) => {
        engine._deferClears = true;
        engine.clear(new Color4(0, 0, 1, 1), true, true, true);
        engine._deferClears = false;
    };

    it("issues every clear at once, and keeps nothing for the lazy clear, without the extension", () => {
        const { engine, clear } = createEngine();

        clearAsScene(engine);

        expect(engine._lazyClearPending).toBe(false);
        expect(clear).toHaveBeenCalledTimes(1);
        // nothing is captured or tracked: no texture bindings by target, no sampler uniforms
        expect(engine._boundTexturesByTarget).toBeUndefined();
        expect(WebGLPipelineContext._CaptureSamplers).toBeNull();
        expect("_flushRecordedLazyClear" in engine).toBe(false);
    });

    it("keeps a pure NullEngine eager with only the shared lazy-clear code registered", async () => {
        const { RegisterAbstractEngineLazyClear } = await import("core/Engines/AbstractEngine/abstractEngine.lazyClear.pure");
        RegisterAbstractEngineLazyClear();
        const engine = new NullEngine();
        engines.push(engine);
        const target = engine.createRenderTargetTexture(16, {});
        engine.bindFramebuffer(target);
        clearAsScene(engine);
        expect(engine._lazyClearPending).toBe(false);
        expect(() => engine.unBindFramebuffer(target)).not.toThrow();
    });

    it("records clears only on engines created after the extension is imported", async () => {
        const existing = createEngine();
        await import("core/Engines/thinEngine.lazyClear");
        const { engine, clear } = createEngine();

        clearAsScene(existing.engine);
        expect(existing.engine._lazyClearPending).toBe(false);
        expect(existing.clear).toHaveBeenCalledOnce();

        clearAsScene(engine);

        expect(engine._lazyClearPending).toBe(true);
        expect(clear).not.toHaveBeenCalled();
        expect(WebGLPipelineContext._CaptureSamplers).toBeTypeOf("function");

        engine.drawElementsType(0, 0, 3);

        expect(engine._lazyClearPending).toBe(false);
        expect(clear).toHaveBeenCalledTimes(1);
    });
});
