import { afterEach, describe, expect, it, vi } from "vitest";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import * as WebGPUConstants from "core/Engines/WebGPU/webgpuConstants";

/** A GPU device that records the shaders and pipelines it creates and the pipelines passes use. */
function createMockDevice() {
    const shaderModules: GPUShaderModuleDescriptor[] = [];
    const renderPipelines: GPURenderPipeline[] = [];
    const passPipelines: GPURenderPipeline[] = [];
    const device = {
        createSampler: vi.fn(() => ({})),
        createShaderModule: vi.fn((descriptor: GPUShaderModuleDescriptor) => {
            shaderModules.push(descriptor);
            return { descriptor };
        }),
        createRenderPipeline: vi.fn((descriptor: GPURenderPipelineDescriptor) => {
            const pipeline = { descriptor, getBindGroupLayout: () => ({}) } as unknown as GPURenderPipeline;
            renderPipelines.push(pipeline);
            return pipeline;
        }),
        createCommandEncoder: vi.fn(() => ({
            pushDebugGroup: vi.fn(),
            popDebugGroup: vi.fn(),
            beginRenderPass: vi.fn(() => ({
                setPipeline: vi.fn((pipeline: GPURenderPipeline) => passPipelines.push(pipeline)),
                setBindGroup: vi.fn(),
                draw: vi.fn(),
                end: vi.fn(),
            })),
            finish: vi.fn(() => ({})),
        })),
        createBindGroup: vi.fn(() => ({})),
        importExternalTexture: vi.fn(() => ({})),
        queue: { submit: vi.fn() },
    };
    return { device, shaderModules, renderPipelines, passPipelines };
}

function usesExternalTexture(descriptor: GPUShaderModuleDescriptor): boolean {
    return descriptor.code.includes("texture_external");
}

describe("WebGPUTextureManager", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("compiles the external-video pipeline on the first video upload and reuses it", () => {
        // The ordinary internal pipelines need a full engine to preprocess their shaders.
        const getPipeline = vi.spyOn(WebGPUTextureManager.prototype as any, "_getPipeline").mockReturnValue([{}, {}]);
        const { device, shaderModules, renderPipelines, passPipelines } = createMockDevice();
        const bufferManager = {
            createBuffer: vi.fn(() => ({ underlyingResource: {} })),
        } as any;

        const manager = new WebGPUTextureManager({ uniqueId: 0 } as any, device as unknown as GPUDevice, bufferManager, []);

        // Construction prepares the mipmap pipeline but compiles no external-video shader.
        expect(getPipeline).toHaveBeenCalledOnce();
        expect(shaderModules).toHaveLength(0);
        expect(renderPipelines).toHaveLength(0);

        const video = { underlyingResource: {} } as any;
        const texture = { _hardwareTexture: { underlyingResource: { createView: vi.fn(() => ({})) } } } as any;

        manager.copyVideoToTexture(video, texture, WebGPUConstants.TextureFormat.RGBA8Unorm, false);

        expect(renderPipelines).toHaveLength(1);
        expect(shaderModules.filter(usesExternalTexture)).toHaveLength(1);
        const videoPipeline = renderPipelines[0];
        expect(passPipelines).toEqual([videoPipeline]);

        manager.copyVideoToTexture(video, texture, WebGPUConstants.TextureFormat.RGBA8Unorm, false);

        expect(renderPipelines).toHaveLength(1);
        expect(shaderModules).toHaveLength(2);
        expect(passPipelines).toEqual([videoPipeline, videoPipeline]);
        expect(device.queue.submit).toHaveBeenCalledTimes(2);
    });
});
