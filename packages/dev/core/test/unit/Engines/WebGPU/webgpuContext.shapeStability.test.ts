import { describe, it, expect, vi } from "vitest";
import { WebGPUDrawContext } from "core/Engines/WebGPU/webgpuDrawContext";
import { WebGPUMaterialContext } from "core/Engines/WebGPU/webgpuMaterialContext";
import { WebGPUDataBuffer } from "core/Meshes/WebGPU/webgpuDataBuffer";
import { TextureSampler } from "core/Materials/Textures/textureSampler";
import { Constants } from "core/Engines/constants";

function createMockBufferManager(): any {
    return {
        createRawBuffer: vi.fn(() => ({ label: "IndirectDrawBuffer" })),
        releaseBuffer: vi.fn(),
        setRawData: vi.fn(),
    };
}

describe("WebGPU draw/material context shape stability", () => {
    it("keeps a single own-property layout across WebGPUDrawContext states and uses null-prototype buffer storage", () => {
        const bufferManager = createMockBufferManager();
        const dummyIndex = new WebGPUDataBuffer({ label: "dummy" } as any, 4);

        const fresh = new WebGPUDrawContext(bufferManager, dummyIndex);
        const baselineKeys = Object.keys(fresh);
        expect(Object.getPrototypeOf(fresh.buffers)).toBeNull();

        const instanced = new WebGPUDrawContext(bufferManager, dummyIndex);
        instanced.useInstancing = true;
        instanced.bindGroups = [{} as GPUBindGroup];
        instanced._uniformBuffersWithOwnedSlot = [];
        instanced.fastBundle = {} as GPURenderBundle;
        instanced._recordedDraw = { kept: true } as any;

        expect(Object.keys(instanced)).toEqual(baselineKeys);

        instanced.reset();
        expect(Object.keys(instanced)).toEqual(baselineKeys);
        expect(Object.getPrototypeOf(instanced.buffers)).toBeNull();
    });

    it("preserves setBuffer dirty-tracking semantics across identical, null, and distinct buffers", () => {
        const bufferManager = createMockBufferManager();
        const dummyIndex = new WebGPUDataBuffer({ label: "dummy" } as any, 4);
        const ctx = new WebGPUDrawContext(bufferManager, dummyIndex);
        const bufA = new WebGPUDataBuffer({ label: "A" } as any, 64);
        const bufB = new WebGPUDataBuffer({ label: "B" } as any, 64);

        ctx.resetIsDirty(1);
        expect(ctx.isDirty(1)).toBe(false);

        // First null binding matches unset (both have no buffer id) and does not dirty the context.
        ctx.setBuffer("Optional", null);
        expect(ctx.isDirty(1)).toBe(false);
        expect(ctx.buffers["Optional"]).toBeNull();

        // Binding a real buffer marks dirty.
        ctx.setBuffer("Scene", bufA);
        expect(ctx.isDirty(1)).toBe(true);
        expect(ctx.buffers["Scene"]).toBe(bufA);

        // Re-binding the exact same buffer keeps it clean.
        ctx.resetIsDirty(1);
        ctx.setBuffer("Scene", bufA);
        expect(ctx.isDirty(1)).toBe(false);

        // Swapping to a different buffer marks dirty.
        ctx.setBuffer("Scene", bufB);
        expect(ctx.isDirty(1)).toBe(true);
        expect(ctx.buffers["Scene"]).toBe(bufB);

        // Clearing an existing buffer to null marks dirty.
        ctx.resetIsDirty(1);
        ctx.setBuffer("Scene", null);
        expect(ctx.isDirty(1)).toBe(true);
        expect(ctx.buffers["Scene"]).toBeNull();
    });

    it("uses null-prototype dictionaries on WebGPUMaterialContext and preserves dirty tracking", () => {
        const ctx = new WebGPUMaterialContext();
        expect(Object.getPrototypeOf(ctx.samplers)).toBeNull();
        expect(Object.getPrototypeOf(ctx.textures)).toBeNull();

        const sampler = new TextureSampler();
        sampler.setParameters(
            Constants.TEXTURE_WRAP_ADDRESSMODE,
            Constants.TEXTURE_WRAP_ADDRESSMODE,
            Constants.TEXTURE_WRAP_ADDRESSMODE,
            1,
            Constants.TEXTURE_TRILINEAR_SAMPLINGMODE
        );
        ctx.isDirty = false;
        ctx.setSampler("diffuseSampler", sampler);
        expect(ctx.isDirty).toBe(true);
        expect(ctx.samplers["diffuseSampler"]?.sampler).toBe(sampler);

        ctx.isDirty = false;
        ctx.setSampler("diffuseSampler", sampler);
        expect(ctx.isDirty).toBe(false);

        const tex = { uniqueId: 42, type: Constants.TEXTURETYPE_UNSIGNED_BYTE, format: Constants.TEXTUREFORMAT_RGBA } as any;
        ctx.setTexture("diffuse", tex);
        expect(ctx.isDirty).toBe(true);
        expect(ctx.textures["diffuse"]?.texture).toBe(tex);

        ctx.reset();
        expect(Object.getPrototypeOf(ctx.samplers)).toBeNull();
        expect(Object.getPrototypeOf(ctx.textures)).toBeNull();
    });

    it("gives WebGPUDataBuffer a consistent shape whether constructed with or without a GPUBuffer", () => {
        const withoutResource = new WebGPUDataBuffer();
        const withResource = new WebGPUDataBuffer({ label: "buf" } as any, 16);
        expect(Object.keys(withoutResource)).toEqual(Object.keys(withResource));
        expect(withoutResource.underlyingResource).toBeNull();
        expect(withResource.underlyingResource).toEqual({ label: "buf" });
    });
});
