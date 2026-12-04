import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Color4 } from "core/Maths/math.color";
import { ThinEngine } from "core/Engines/thinEngine.pure";
import { WebGLPipelineContext } from "core/Engines/WebGL/webGLPipelineContext";

import { CreateMockWebGL2Canvas } from "./mockWebGL2Canvas";

/**
 * The lazy clear is an extension (thinEngine.lazyClear, which Engine imports): a ThinEngine without it issues every clear at once
 * and keeps nothing for it, and the same ThinEngine records the clear once the extension is imported. The tests run in order: the
 * extension is imported by the second one.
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

    it("records the clear, and issues it before the first draw, once the extension is imported", async () => {
        await import("core/Engines/thinEngine.lazyClear");
        const { engine, clear } = createEngine();

        clearAsScene(engine);

        expect(engine._lazyClearPending).toBe(true);
        expect(clear).not.toHaveBeenCalled();
        expect(WebGLPipelineContext._CaptureSamplers).toBeTypeOf("function");

        engine.drawElementsType(0, 0, 3);

        expect(engine._lazyClearPending).toBe(false);
        expect(clear).toHaveBeenCalledTimes(1);
    });
});
