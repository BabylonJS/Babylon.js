import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Color4 } from "core/Maths/math.color";
import { ThinEngine } from "core/Engines/thinEngine.pure";
import { NullEngine } from "core/Engines/nullEngine.pure";
import { type WebGLRenderTargetWrapper } from "core/Engines/WebGL/webGLRenderTargetWrapper";
import { WebGLPipelineContext } from "core/Engines/WebGL/webGLPipelineContext";
import "core/Engines/Extensions/engine.renderTarget";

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
        const gl = existing.engine._gl as unknown as Record<string, any>;
        gl.createTexture = () => ({});
        gl.createFramebuffer = () => ({});
        gl.createRenderbuffer = () => ({});
        let activeUnit = 0;
        const unitBindings = new Map<number, unknown>();
        const origActiveTexture = gl.activeTexture;
        gl.activeTexture = vi.fn((unit: number) => {
            activeUnit = unit - (gl.TEXTURE0 as number);
            return origActiveTexture?.(unit);
        });
        const origBindTexture = gl.bindTexture;
        const bindTextureSpy = vi.fn((targetEnum: number, tex: unknown) => {
            unitBindings.set(activeUnit, tex);
            return origBindTexture?.(targetEnum, tex);
        });
        gl.bindTexture = bindTextureSpy;

        // Bind a render-target texture on the existing engine before importing the extension so the binding is retained
        const target = existing.engine.createRenderTargetTexture(16, { generateMipMaps: false }) as WebGLRenderTargetWrapper;
        const aux = existing.engine.createRenderTargetTexture(16, { generateMipMaps: false }) as WebGLRenderTargetWrapper;
        expect(target._framebuffer).not.toBe(aux._framebuffer);
        existing.engine._bindTexture(0, target.texture, "tex");
        const targetTexHandle = target.texture!._hardwareTexture!.underlyingResource;
        expect(unitBindings.get(0)).toBe(targetTexHandle);
        bindTextureSpy.mockClear();

        await import("core/Engines/thinEngine.lazyClear");
        const { engine, clear } = createEngine();

        // Clear target on the existing engine, then draw into an auxiliary target that samples the retained unit-0 binding without rebinding it
        const events: string[] = [];
        const clearedTextures = new Set<unknown>();
        const labelFb = () => (existing.engine._currentFramebuffer === target._framebuffer ? "target" : existing.engine._currentFramebuffer === aux._framebuffer ? "aux" : "other");
        const origClear = gl.clear;
        gl.clear = vi.fn((...args: unknown[]) => {
            events.push(`clear:${labelFb()}`);
            if (existing.engine._currentFramebuffer === target._framebuffer) {
                clearedTextures.add(targetTexHandle);
            }
            return origClear(...args);
        });
        const pipelineContext = new WebGLPipelineContext();
        pipelineContext.engine = existing.engine;
        pipelineContext._samplerTargets = [0];
        pipelineContext._samplerUnits = [0];
        let sampledTextureAtDraw: unknown = null;
        let sampledTextureWasCleared = false;
        gl.drawElements = vi.fn(() => {
            events.push(`draw:${labelFb()}`);
            const unit = ((existing.engine as any)._currentEffect?._pipelineContext as WebGLPipelineContext | undefined)?._samplerUnits?.[0];
            sampledTextureAtDraw = unit !== undefined ? unitBindings.get(unit) : null;
            sampledTextureWasCleared = clearedTextures.has(sampledTextureAtDraw);
        });

        existing.engine.bindFramebuffer(target);
        clearAsScene(existing.engine);
        expect(existing.engine._lazyClearPending).toBe(false);
        existing.engine.bindFramebuffer(aux);
        (existing.engine as any)._currentEffect = { _pipelineContext: pipelineContext };
        existing.engine.drawElementsType(0, 0, 3);
        expect(events).toEqual(["clear:target", "draw:aux"]);
        expect(bindTextureSpy).not.toHaveBeenCalled();
        expect(sampledTextureAtDraw).toBe(targetTexHandle);
        expect(sampledTextureWasCleared).toBe(true);

        clearAsScene(engine);

        expect(engine._lazyClearPending).toBe(true);
        expect(clear).not.toHaveBeenCalled();
        expect(WebGLPipelineContext._CaptureSamplers).toBeTypeOf("function");

        engine.drawElementsType(0, 0, 3);

        expect(engine._lazyClearPending).toBe(false);
        expect(clear).toHaveBeenCalledTimes(1);
    });
});
