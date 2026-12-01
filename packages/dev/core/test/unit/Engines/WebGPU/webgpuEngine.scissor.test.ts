import { describe, expect, it, vi } from "vitest";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUBundleList } from "core/Engines/WebGPU/webgpuBundleList";

describe.each([false, true])("WebGPU scissor (bundled: %s)", (bundled) => {
    function setup(mipLevel?: number) {
        const pass = { setScissorRect: vi.fn() };
        const list = bundled ? new WebGPUBundleList({} as GPUDevice) : null;
        const engine = Object.assign(Object.create(WebGPUEngine.prototype), {
            _scissorCached: {},
            _scissorsCurrent: {},
            _viewportsCurrent: {},
            _blendColorsCurrent: [],
            _renderingCanvas: { width: 12, height: 8 },
            _currentRenderTarget: mipLevel === undefined ? null : { width: 35, height: 7 },
            _rttRenderPassWrapper: { colorAttachmentViewDescriptor: { baseMipLevel: mipLevel } },
            _getCurrentRenderPass: () => pass,
            _flushRenderPassCommands: vi.fn(),
        });
        engine.disableScissor();
        engine._resetRenderPassStates();
        function draw() {
            if (engine._mustUpdateScissor()) {
                engine._applyScissor(list);
            }
        }
        function calls() {
            list?.run(pass as unknown as GPURenderPassEncoder);
            return pass.setScissorRect.mock.calls;
        }
        return { engine, list, draw, calls };
    }

    it("restores the canvas extent once after a clipped draw", () => {
        const { engine, draw, calls } = setup();
        draw();
        engine.enableScissor(1, 1, 3, 2);
        draw();
        engine.disableScissor();
        draw();
        draw();
        expect(calls()).toEqual([
            [1, 5, 3, 2],
            [0, 0, 12, 8],
        ]);
    });

    it("restores the actual mip extent after a scissored clear, even without a preceding draw", () => {
        const { engine, list, draw, calls } = setup(3);
        engine.enableScissor(0, 0, 2, 1);
        engine._applyScissor(list);
        engine.disableScissor();
        draw();
        expect(calls()).toEqual([
            [0, 0, 2, 1],
            [0, 0, 4, 1],
        ]);
    });

    it("distinguishes an empty rectangle from disabled and resets applied state at a pass boundary", () => {
        const { engine, draw, calls } = setup(0);
        engine.enableScissor(0, 0, 0, 0);
        expect(engine._scissorIsActive()).toBe(true);
        draw();
        engine._resetRenderPassStates();
        engine.disableScissor();
        draw();
        expect(calls()).toEqual([[0, 0, 0, 0]]);
    });
});
