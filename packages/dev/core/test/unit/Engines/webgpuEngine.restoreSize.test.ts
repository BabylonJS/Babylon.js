import "core/Buffers/buffer.align";
import { WebGPUClearQuad } from "core/Engines/WebGPU/webgpuClearQuad.pure";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { afterEach, describe, expect, it, vi } from "vitest";

// A device that accepts every call, and that is lost when lose() is called
const createDevice = () => {
    let lose!: () => void;
    const lost = new Promise((resolve) => {
        lose = () => resolve({ reason: "destroyed", message: "" });
    });
    const stub: any = new Proxy(() => {}, { get: (_target, name) => (name === "then" ? undefined : stub), apply: () => stub });
    const device = { features: new Set<string>(), limits: {}, lost, queue: stub, addEventListener: () => {}, destroy: () => {} };
    return { lose, device: new Proxy(device, { get: (target: any, name) => target[name] ?? (name === "then" ? undefined : stub) }) };
};

describe("WebGPUEngine when its device is restored", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("keeps the size that was set with setSize", async () => {
        const devices = [createDevice(), createDevice(), createDevice()];
        let current = -1;
        const requestDevice = async () => devices[++current].device;
        vi.stubGlobal("HTMLImageElement", class {});
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: async () => ({ features: new Set<string>(), limits: {}, info: {}, requestDevice }),
            },
        });
        vi.spyOn(WebGPUClearQuad.prototype, "whenReadyAsync").mockResolvedValue(undefined as any);

        // The page shows the canvas at 300 x 150
        const canvas = {
            width: 1,
            height: 1,
            clientWidth: 300,
            clientHeight: 150,
            getBoundingClientRect: () => ({ width: 300, height: 150 }),
            getContext: () => ({}),
            addEventListener: () => {},
            removeEventListener: () => {},
        };
        const engine = new WebGPUEngine(canvas as unknown as HTMLCanvasElement);
        for (const method of ["_initializeContextAndSwapChain", "_initializeMainAttachments", "_rebuildGraphicsResources", "createDrawContext", "createMaterialContext"]) {
            vi.spyOn(engine as any, method).mockImplementation(() => ({}));
        }
        vi.spyOn(engine as any, "_detectUnpremultipliedImageBitmapBugAsync").mockResolvedValue(false);

        const startSize = vi.spyOn(engine, "resize").mockImplementation(() => void engine.setSize(300, 150));
        await engine.initAsync();
        expect(startSize).toHaveBeenCalledTimes(1);
        expect([canvas.width, canvas.height]).toEqual([300, 150]);

        engine.setSize(640, 360);
        for (let loss = 0; loss < 2; loss++) {
            const restored = new Promise<void>((resolve) => engine.onContextRestoredObservable.addOnce(() => resolve()));
            devices[loss].lose();
            await restored;

            expect(current).toBe(loss + 1);
            expect([canvas.width, canvas.height]).toEqual([640, 360]);
        }
        engine.dispose();
    });
});
