import { describe, expect, it, vi } from "vitest";
import { ComputeBindingType } from "core/Engines/Extensions/engine.computeShader.pure";
import { WebGPUComputeContext } from "core/Engines/WebGPU/webgpuComputeContext";
import { type WebGPUCacheSampler } from "core/Engines/WebGPU/webgpuCacheSampler";

function createPipeline() {
    const layout = {};
    return { layout, pipeline: { getBindGroupLayout: vi.fn(() => layout) } as unknown as GPUComputePipeline };
}

function setup() {
    const createBindGroup = vi.fn((_descriptor: GPUBindGroupDescriptor) => ({}));
    const importExternalTexture = vi.fn(() => ({}));
    const device = { createBindGroup, importExternalTexture } as unknown as GPUDevice;
    const context = new WebGPUComputeContext(device, {} as WebGPUCacheSampler);
    const { pipeline } = createPipeline();
    return { context, pipeline, createBindGroup, importExternalTexture };
}

describe("WebGPU compute binding reuse", () => {
    it("reuses dispatch storage until a caller retains the group list", () => {
        const { context, pipeline } = setup();
        const data = { underlyingResource: {}, capacity: 16 };
        const bindings = { data: { type: ComputeBindingType.DataBuffer, object: data } };
        const mapping = { data: { group: 2, binding: 0 } };
        const setBindGroup = vi.fn();
        const dispatch = () => context.bindGroupsToPass({ setBindGroup } as unknown as GPUComputePassEncoder, bindings, pipeline, mapping);
        dispatch();
        const storage = context["_bindGroups"];
        context.clear(true);
        dispatch();
        expect(context["_bindGroups"]).toBe(storage);
        expect(setBindGroup.mock.calls.map(([slot]) => slot)).toEqual([2, 2]);
        const retained = context.getBindGroups(bindings, pipeline, mapping);
        const oldGroup = retained[2];
        context.clear(true);
        data.underlyingResource = {};
        dispatch();
        expect(retained[2]).toBe(oldGroup);
        expect(setBindGroup.mock.lastCall![1]).not.toBe(oldGroup);
    });

    it("reuses both ping-pong states without changing the other group", () => {
        const { context, pipeline, createBindGroup } = setup();
        const a = {},
            b = {};
        const input = { underlyingResource: a, capacity: 16 };
        const output = { underlyingResource: b, capacity: 16 };
        const view = {};
        const bindings = {
            input: { type: ComputeBindingType.DataBuffer, object: input },
            output: { type: ComputeBindingType.DataBuffer, object: output },
            tex: { type: ComputeBindingType.TextureWithoutSampler, object: { _texture: { _hardwareTexture: { view } } } },
        };
        const mapping = { input: { group: 0, binding: 1 }, output: { group: 0, binding: 0 }, tex: { group: 2, binding: 0 } };
        const get = () => context.getBindGroups(bindings, pipeline, mapping);
        get(); // Stable dispatches never allocate a signature cache.
        context.clear(true);
        const first = get();
        createBindGroup.mockClear();
        expect(first[1]).toBeUndefined();
        expect(get()).toBe(first);
        input.underlyingResource = b;
        output.underlyingResource = a;
        context.clear(true);
        const second = get();
        expect(second[0]).not.toBe(first[0]);
        expect(second[2]).toBe(first[2]);
        input.underlyingResource = a;
        output.underlyingResource = b;
        context.clear(true);
        expect(get()[0]).toBe(first[0]);
        expect(createBindGroup).toHaveBeenCalledTimes(1);
        bindings.tex.object._texture._hardwareTexture.view = {};
        context.clear(true);
        expect(get()[2]).not.toBe(first[2]);
    });

    it("bounds retained signatures, detects buffer range changes, and honors full invalidation", () => {
        const { context, pipeline, createBindGroup } = setup();
        const a = {},
            b = {},
            c = {};
        const data = { underlyingResource: a, capacity: 16 };
        const bindings = { data: { type: ComputeBindingType.DataBuffer, object: data } };
        const mapping = { data: { group: 0, binding: 0 } };
        const get = (p = pipeline) => context.getBindGroups(bindings, p, mapping)[0];
        const use = (buffer: object) => {
            data.underlyingResource = buffer;
            context.clear(true);
            return get();
        };
        get();
        const groupA = use(a);
        const groupB = use(b);
        createBindGroup.mockClear();
        // A → C → A: the hit on A makes B the least recently used signature, so C replaces B.
        expect(use(a)).toBe(groupA);
        const groupC = use(c);
        expect(use(a)).toBe(groupA);
        expect(use(c)).toBe(groupC);
        expect(createBindGroup).toHaveBeenCalledTimes(1);
        // Only two signatures are retained: B is created again and replaces A, the least recently used of A and C.
        expect(use(b)).not.toBe(groupB);
        expect(use(c)).toBe(groupC);
        expect(use(a)).not.toBe(groupA);
        expect(createBindGroup).toHaveBeenCalledTimes(3);

        const first = use(a);
        for (const size of [32, 64, 16]) {
            data.capacity = size;
            context.clear(true);
            expect(get()).not.toBe(first);
        }
        const beforeClear = get();
        context.clear();
        const afterClear = get();
        expect(afterClear).not.toBe(beforeClear);
        expect(get(setup().pipeline)).not.toBe(afterClear);
    });

    it.each([
        { name: "a retaining clear before the switch", clearBeforeSwitch: true },
        { name: "no clear before the switch", clearBeforeSwitch: false },
    ])("creates groups with the new pipeline's layout after a pipeline switch: $name", ({ clearBeforeSwitch }) => {
        const { context, createBindGroup } = setup();
        const first = createPipeline(),
            second = createPipeline();
        const data = { underlyingResource: {}, capacity: 16 };
        const bindings = { data: { type: ComputeBindingType.DataBuffer, object: data } };
        const mapping = { data: { group: 0, binding: 0 } };
        const get = (p: GPUComputePipeline) => context.getBindGroups(bindings, p, mapping)[0];
        const lastLayout = () => createBindGroup.mock.lastCall![0].layout;
        get(first.pipeline);
        context.clear(true);
        // The first pipeline now has a retained signature for these resources.
        const retained = get(first.pipeline);
        context.clear(true);
        expect(get(first.pipeline)).toBe(retained);
        expect(lastLayout()).toBe(first.layout);

        if (clearBeforeSwitch) {
            context.clear(true);
        }
        createBindGroup.mockClear();
        const replacement = get(second.pipeline);
        expect(replacement).not.toBe(retained);
        expect(createBindGroup).toHaveBeenCalledTimes(1);
        expect(lastLayout()).toBe(second.layout);
        expect(second.pipeline.getBindGroupLayout).toHaveBeenCalledWith(0);

        // Switching back must not return a group made for either earlier layout binding.
        context.clear(true);
        const back = get(first.pipeline);
        expect(back).not.toBe(replacement);
        expect(back).not.toBe(retained);
        expect(lastLayout()).toBe(first.layout);
    });

    it.each([
        // The buffer's own group is retained from the first rebuild that can hold it: 4 video groups + 2 buffer groups.
        { name: "alone in its group", bufferGroup: 1, created: 6, bufferGroupsAfterWarmup: 1 },
        { name: "sharing its group with a buffer", bufferGroup: 0, created: 4, bufferGroupsAfterWarmup: 3 },
    ])("imports external textures again and never returns a retained group for them: $name", ({ bufferGroup, created, bufferGroupsAfterWarmup }) => {
        const { context, pipeline, createBindGroup, importExternalTexture } = setup();
        // The same imported handle on every dispatch: only the exclusion keeps the group from matching a retained signature.
        importExternalTexture.mockReturnValue({});
        const bindings = {
            video: { type: ComputeBindingType.ExternalTexture, object: { underlyingResource: {} } },
            data: { type: ComputeBindingType.DataBuffer, object: { underlyingResource: {}, capacity: 16 } },
        };
        const mapping = { video: { group: 0, binding: 0 }, data: { group: bufferGroup, binding: 1 } };
        const rebuilds = [context.getBindGroups(bindings, pipeline, mapping)];
        for (let i = 0; i < 3; ++i) {
            context.clear(true);
            rebuilds.push(context.getBindGroups(bindings, pipeline, mapping));
        }
        expect(new Set(rebuilds.map((groups) => groups[0])).size).toBe(4);
        expect(importExternalTexture).toHaveBeenCalledTimes(4);
        expect(new Set(rebuilds.slice(1).map((groups) => groups[bufferGroup])).size).toBe(bufferGroupsAfterWarmup);
        expect(createBindGroup).toHaveBeenCalledTimes(created);
    });

    it("keeps its group list storage across retaining clears and releases it on a full clear", () => {
        const { context, pipeline } = setup();
        const a = {},
            b = {};
        const data = { underlyingResource: a, capacity: 16 };
        const bindings = { data: { type: ComputeBindingType.DataBuffer, object: data } };
        const mapping = { data: { group: 1, binding: 0 } };
        const bound: unknown[] = [];
        const pass = { setBindGroup: (_slot: number, group: unknown) => bound.push(group) } as unknown as GPUComputePassEncoder;
        const dispatch = () => context.bindGroupsToPass(pass, bindings, pipeline, mapping);
        dispatch();
        context.clear(true);
        // The list keeps its length while invalid, but a stale group is never bound: the next dispatch refreshes every slot first.
        expect(context["_bindGroups"]).toHaveLength(2);
        data.underlyingResource = b;
        dispatch();
        expect(bound[1]).not.toBe(bound[0]);
        // Without a clear, the same groups are bound again.
        dispatch();
        expect(bound[2]).toBe(bound[1]);
        context.clear();
        expect(context["_bindGroups"]).toHaveLength(0);
        dispatch();
        expect(bound[3]).not.toBe(bound[2]);
    });
});
