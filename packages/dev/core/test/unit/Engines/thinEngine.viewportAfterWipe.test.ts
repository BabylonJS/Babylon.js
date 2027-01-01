import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine } from "core/Engines/engine";
import "core/Engines/Extensions/engine.renderTarget";
import { Viewport } from "core/Maths/math.viewport";
import { CreateMockWebGL2Canvas } from "./mockWebGL2Canvas";

describe("WebGL viewport after the caches are wiped", () => {
    let engine: Engine;
    let viewport: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.stubGlobal("WebGL2RenderingContext", { SRGB: 0x8c40, SRGB8: 0x8c41, SRGB8_ALPHA8: 0x8c43 });
        const { canvas, context } = CreateMockWebGL2Canvas();
        viewport = vi.fn();
        Object.assign(context, { viewport, createTexture: () => ({}), createFramebuffer: () => ({}), createRenderbuffer: () => ({}) });
        engine = new Engine(canvas, false);
    });

    afterEach(() => {
        engine.dispose();
        vi.unstubAllGlobals();
    });

    // The viewport the shaders are told, next to the one of the context
    const expectViewport = (...expected: number[]) => {
        const { x, y, width, height } = engine._getViewportInFragmentCoordinates();
        expect([x, y, width, height]).toEqual(expected);
        expect(viewport.mock.lastCall).toEqual(expected);
    };

    it("is the one of the camera when the canvas is bound again after a render target", () => {
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        expectViewport(150, 0, 150, 150);

        const target = engine.createRenderTargetTexture(64, {});
        engine.bindFramebuffer(target, 0, undefined, undefined, true);
        expectViewport(0, 0, 64, 64);

        engine.restoreDefaultFramebuffer();
        expectViewport(150, 0, 150, 150);
    });

    it("is the one of the camera in a render target that keeps it", () => {
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        engine.bindFramebuffer(engine.createRenderTargetTexture(64, {}), 0, undefined, undefined, false);
        expectViewport(32, 0, 32, 64);
    });

    it("is set again when it does not change, because something else may have changed the one of the context", () => {
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        expect(viewport).toHaveBeenCalledTimes(1);

        engine.wipeCaches();
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        expect(viewport).toHaveBeenCalledTimes(2);
        expectViewport(150, 0, 150, 150);
    });

    it("does not count the render target as bound, because something else may have changed the context", () => {
        const target = engine.createRenderTargetTexture(64, {});
        engine.bindFramebuffer(target, 0, undefined, undefined, true);
        engine.setViewport(new Viewport(0, 0, 1, 1));
        expect(engine._isRenderTargetBound(target)).toBe(true);

        engine.wipeCaches();
        expect(engine._isRenderTargetBound(target)).toBe(false);
    });
});
