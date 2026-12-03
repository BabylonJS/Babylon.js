import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Engines/Extensions/engine.multiRender";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraphRenderContext } from "core/FrameGraph/frameGraphRenderContext";
import { FrameGraphTextureManager } from "core/FrameGraph/frameGraphTextureManager";
import { Color4 } from "core/Maths/math.color";
import { Scene } from "core/scene";

// A WebGL clear applies the depth mask (OpenGL ES 3.0 §4.2.3): a depth clear issued while the depth write is disabled leaves the depth buffer
// as it was. A pass that disables the depth write (a geometry renderer without a depth texture, a full screen effect) must not keep the
// next pass from clearing the depth: the depth then holds the depths of earlier frames (a viewport that moved, a camera that moved), and the
// depth test rejects what the frame draws. The frame graph clears the depth whatever depth write state the previous pass left, as WebGPU
// does (a clear is a load operation there), and leaves that state as it was.
describe("Frame graph depth clears", () => {
    let engine: NullEngine;
    let scene: Scene;
    // the depth write state each clear of the engine was issued with ("cleared" when the depth was cleared)
    let clears: { method: string; depth: boolean; depthWrite: boolean }[];

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 32, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().maxDrawBuffers = 8;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        scene = new Scene(engine);
        clears = [];
        vi.spyOn(engine, "clear").mockImplementation((_color, _backBuffer, depth) => {
            clears.push({ method: "clear", depth: !!depth, depthWrite: engine.getDepthWrite() });
        });
        vi.spyOn(engine, "clearAttachments").mockImplementation((_color, _attachments, _clearColor, clearDepth) => {
            clears.push({ method: "clearAttachments", depth: !!clearDepth, depthWrite: engine.getDepthWrite() });
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const createContext = () => new FrameGraphRenderContext(engine, new FrameGraphTextureManager(engine, false, scene), scene);

    // [previous depth write, clears the depth]: the depth write the engine clears with, and the one it is left with
    const Cases: [boolean, boolean][] = [
        [false, true],
        [true, true],
        [false, false],
        [true, false],
    ];

    describe.each(["clear", "clearAttachments"] as const)("FrameGraphRenderContext.%s", (method) => {
        it.each(Cases)("with the depth write %s, clearing the depth %s: enables the depth write for a depth clear only, and leaves it as it was", (depthWrite, depth) => {
            const context = createContext();
            engine.setDepthWrite(depthWrite);

            if (method === "clear") {
                context.clear(new Color4(0, 0, 0, 1), true, depth, false);
            } else {
                context.clearAttachments(new Color4(0, 0, 0, 1), [1], true, depth, false);
            }

            expect(clears).toEqual([{ method, depth, depthWrite: depth ? true : depthWrite }]);
            expect(engine.getDepthWrite()).toBe(depthWrite);
        });
    });

    it("clears the color attachments alone without touching the depth write", () => {
        const context = createContext();
        engine.setDepthWrite(false);
        const setDepthWrite = vi.spyOn(engine, "setDepthWrite");

        context.clearColorAttachments(new Color4(0, 0, 0, 1), [1]);

        expect(clears).toEqual([{ method: "clearAttachments", depth: false, depthWrite: false }]);
        expect(setDepthWrite).not.toHaveBeenCalled();
    });

    it("clears the depth frame after frame after a pass that disabled the depth write (a clear task after a full screen pass)", () => {
        const context = createContext();
        for (let frame = 0; frame < 3; frame++) {
            // what the last pass of the previous frame left (a full screen copy, a geometry renderer without a depth texture)
            engine.setDepthWrite(false);
            clears.length = 0;

            // what FrameGraphClearTextureTask does to clear its color and depth textures
            context.clearAttachments(new Color4(0, 0, 0, 1), [1], true, true, false);

            expect(clears).toEqual([{ method: "clearAttachments", depth: true, depthWrite: true }]);
            expect(engine.getDepthWrite()).toBe(false);
        }
    });
});
