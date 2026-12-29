import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUBundleList } from "core/Engines/WebGPU/webgpuBundleList";
import { WebGPUCacheBindGroups } from "core/Engines/WebGPU/webgpuCacheBindGroups";
import { WebGPUDrawContext } from "core/Engines/WebGPU/webgpuDrawContext";
import { WebGPUMaterialContext } from "core/Engines/WebGPU/webgpuMaterialContext";
import { ExternalTexture } from "core/Materials/Textures/externalTexture";
import { Logger } from "core/Misc/logger";

describe("WebGPUEngine draws with an external texture", () => {
    let hasFrame: boolean;

    beforeEach(() => {
        vi.spyOn(Logger, "Warn").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    /** Only what the draw path uses, with a device that imports external textures like a browser: it throws when the video has no frame. */
    function createEngine({ compatibilityMode = true, record = false }) {
        const createEncoder = () => ({ setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), finish: () => ({}) });
        const encoders = [createEncoder()];
        const device = {
            createBindGroup: () => ({}),
            createRenderBundleEncoder: () => {
                encoders.push(createEncoder());
                return encoders[encoders.length - 1];
            },
            importExternalTexture: () => {
                if (!hasFrame) {
                    throw new Error("no frame");
                }
                return {};
            },
        } as unknown as GPUDevice;
        const materialContext = new WebGPUMaterialContext();
        materialContext.setTexture("video", new ExternalTexture({} as HTMLVideoElement));
        const shaderProcessingContext = {
            bufferNames: [],
            samplerNames: [],
            textureNames: ["video"],
            bindGroupLayoutEntries: [[{ binding: 0, externalTexture: {} }]],
            bindGroupLayoutEntryInfo: [[{ name: "video" }]],
            bindGroupEntries: [[{ binding: 0, resource: undefined }]],
        };
        const bundleList = new WebGPUBundleList(device);
        const engine = Object.assign(Object.create(WebGPUEngine.prototype), {
            _compatibilityMode: compatibilityMode,
            _colorWriteLocal: true,
            _snapshotRendering: { record, play: false },
            _getCurrentRenderPass: () => encoders[0],
            applyStates: () => {},
            bindUniformBufferBase: () => {},
            _applyRenderPassChanges: () => {},
            _reportDrawCall: () => {},
            _currentEffect: { _pipelineContext: { shaderProcessingContext, bindGroupLayouts: [[{}]] } },
            _currentDrawContext: new WebGPUDrawContext({} as never, {} as never),
            _currentMaterialContext: materialContext,
            _cacheRenderPipeline: { getRenderPipeline: () => ({}), vertexBuffers: [], colorFormats: ["bgra8unorm"] },
            _cacheBindGroups: new WebGPUCacheBindGroups(device, {} as never, {} as never),
            _bundleList: bundleList,
            _device: device,
            _counters: {},
            _mainPassSampleCount: 1,
        }) as WebGPUEngine;
        return { engine, bundleList, drawCount: () => encoders.reduce((count, encoder) => count + encoder.draw.mock.calls.length, 0) };
    }

    it.each([
        { name: "in compatibility mode", options: {} },
        { name: "in render bundles", options: { compatibilityMode: false } },
        { name: "in a snapshot recording", options: { record: true } },
    ])("skips the draws while the video has no frame, $name", ({ options }) => {
        const { engine, bundleList, drawCount } = createEngine(options);
        const draw = () => engine.drawArraysType(0, 0, 3);

        hasFrame = true;
        draw();
        expect(drawCount()).toBe(1);

        hasFrame = false;
        draw();
        draw();
        expect(drawCount()).toBe(1);
        expect(Logger.Warn).toHaveBeenLastCalledWith(expect.stringContaining('External texture "video"'), 1);

        hasFrame = true;
        draw();
        expect(drawCount()).toBe(2);
        expect(bundleList.numDrawCalls).toBe(options.record ? 2 : 0);
    });
});
