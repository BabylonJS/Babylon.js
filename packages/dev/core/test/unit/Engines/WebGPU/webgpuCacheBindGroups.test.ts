import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebGPUCacheBindGroups } from "core/Engines/WebGPU/webgpuCacheBindGroups";

function createFixture() {
    const createBindGroup = vi.fn((_descriptor: GPUBindGroupDescriptor) => ({}) as GPUBindGroup);
    const cache = new WebGPUCacheBindGroups({ createBindGroup } as unknown as GPUDevice, {} as never, {} as never);
    const view = { uniqueId: 1, underlyingResource: {} as GPUBuffer, capacity: 64 };
    const viewEntry = { binding: 0, resource: { buffer: view.underlyingResource, offset: 0, size: 64 } };
    const layouts = [{} as GPUBindGroupLayout, {} as GPUBindGroupLayout];
    const shader = {
        bufferNames: ["view", "mesh"],
        samplerNames: [],
        textureNames: [],
        bindGroupLayoutEntries: [[{ binding: 0, buffer: {} }], [{ binding: 0, buffer: {} }]],
        bindGroupLayoutEntryInfo: [[{ name: "view" }], [{ name: "mesh" }]],
        bindGroupEntries: [[viewEntry], [{ binding: 0, resource: { buffer: {} as GPUBuffer, offset: 0, size: 32 } }]],
    };
    let nextMesh = 10;
    function draw(forceBindGroupCreation = false) {
        // A different mesh on every draw forces a whole-set miss.
        const buffers = { view, mesh: { uniqueId: nextMesh++, underlyingResource: {} as GPUBuffer, capacity: 32 } };
        return cache.getBindGroups(
            { shaderProcessingContext: shader, bindGroupLayouts: [layouts] } as never,
            { buffers, isDirty: () => true, resetIsDirty: () => {} } as never,
            { textureState: 0, forceBindGroupCreation } as never
        );
    }
    return { cache, createBindGroup, view, viewEntry, layouts, shader, draw };
}

describe("WebGPUCacheBindGroups", () => {
    beforeEach(() => WebGPUCacheBindGroups.ResetCache());

    it("reuses the unchanged view binding when only the mesh changes", () => {
        const { draw, createBindGroup } = createFixture();
        const first = draw();
        const second = draw();
        expect(second[0]).toBe(first[0]);
        expect(second[1]).not.toBe(first[1]);
        expect(createBindGroup).toHaveBeenCalledTimes(3);
    });

    it("does not reuse the previous view's group after the underlying buffer changes in the same frame", () => {
        const { draw, view } = createFixture();
        const leftBuffer = view.underlyingResource;
        const left = draw()[0];
        view.underlyingResource = {} as GPUBuffer;
        const right = draw()[0];
        expect(right).not.toBe(left);
        expect(draw()[0]).toBe(right);
        view.underlyingResource = leftBuffer;
        expect(draw()[0]).not.toBe(left);
    });

    it("snapshots the binding range rather than retaining the mutable entry", () => {
        const { draw, view, viewEntry } = createFixture();
        const first = draw()[0];
        view.capacity = 32;
        const smaller = draw()[0];
        expect(smaller).not.toBe(first);
        viewEntry.resource.offset = 16;
        const shifted = draw()[0];
        expect(shifted).not.toBe(smaller);
        expect(draw()[0]).toBe(shifted);
    });

    it("does not reuse across layouts or a cache reset", () => {
        const { draw, layouts } = createFixture();
        const first = draw()[0];
        layouts[0] = {} as GPUBindGroupLayout;
        const other = draw()[0];
        expect(other).not.toBe(first);
        WebGPUCacheBindGroups.ResetCache();
        expect(draw()[0]).not.toBe(other);
    });

    it("honors explicit cache bypasses", () => {
        const { draw, cache } = createFixture();
        const ordinary = draw()[0];
        const forced = draw(true)[0];
        expect(forced).not.toBe(ordinary);
        cache.disabled = true;
        expect(draw()[0]).not.toBe(ordinary);
        expect(draw()[0]).not.toBe(forced);
        cache.disabled = false;
        expect(draw()[0]).toBe(ordinary);
    });

    it("does not apply the single-buffer shortcut to empty or multi-entry groups", () => {
        const { draw, shader } = createFixture();
        shader.bindGroupLayoutEntries[0].length = 0;
        shader.bindGroupEntries[0].length = 0;
        const empty = draw()[0];
        expect(draw()[0]).not.toBe(empty);
        for (const binding of [0, 1]) {
            shader.bindGroupLayoutEntries[0].push({ binding, buffer: {} });
            shader.bindGroupLayoutEntryInfo[0][binding] = { name: "view" };
            shader.bindGroupEntries[0].push({ binding, resource: { buffer: {} as GPUBuffer, offset: 0, size: 64 } });
        }
        const multi = draw()[0];
        expect(draw()[0]).not.toBe(multi);
    });
});
