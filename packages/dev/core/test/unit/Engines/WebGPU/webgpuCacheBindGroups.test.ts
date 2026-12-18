import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebGPUCacheBindGroups } from "core/Engines/WebGPU/webgpuCacheBindGroups";
import { WebGPUDrawContext } from "core/Engines/WebGPU/webgpuDrawContext";
import { WebGPUMaterialContext } from "core/Engines/WebGPU/webgpuMaterialContext";
import { ExternalTexture } from "core/Materials/Textures/externalTexture";
import { WebGPUDataBuffer } from "core/Meshes/WebGPU/webgpuDataBuffer";

function createFixture() {
    const createBindGroup = vi.fn((_descriptor: GPUBindGroupDescriptor) => ({}) as GPUBindGroup);
    const importExternalTexture = vi.fn((_descriptor: GPUExternalTextureDescriptor) => ({}) as GPUExternalTexture);
    const cache = new WebGPUCacheBindGroups({ createBindGroup, importExternalTexture } as unknown as GPUDevice, {} as never, {} as never);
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
    // Number of groups created for the view layout, counted from the descriptors rather than from the returned groups.
    const viewGroupsCreated = () => createBindGroup.mock.calls.filter(([descriptor]) => descriptor.layout === layouts[0]).length;
    return { cache, createBindGroup, importExternalTexture, view, viewEntry, layouts, shader, draw, viewGroupsCreated };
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
        view.underlyingResource = {} as GPUBuffer;
        expect(draw()[0]).not.toBe(right);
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

    it("keeps the two most recently used view groups per layout", () => {
        const { draw, view, viewGroupsCreated } = createFixture();
        const buffers = { A: {} as GPUBuffer, B: {} as GPUBuffer, C: {} as GPUBuffer };
        const counts: number[] = [];
        const reused: boolean[] = [];
        const groups = new Map<GPUBuffer, GPUBindGroup>();
        for (const name of ["A", "B", "A", "C", "A", "B"] as const) {
            view.underlyingResource = buffers[name];
            const before = viewGroupsCreated();
            const group = draw()[0];
            counts.push(viewGroupsCreated() - before);
            reused.push(group === groups.get(buffers[name]));
            groups.set(buffers[name], group);
        }
        // The hit on A makes B the least recently used, so C evicts B and the final A is still retained.
        expect(counts).toEqual([1, 1, 0, 1, 0, 1]);
        expect(reused).toEqual([false, false, true, false, true, false]);
    });

    it("reuses both eye view groups while meshes stream into two passes", () => {
        const { draw, cache, view, viewGroupsCreated, createBindGroup } = createFixture();
        // Without multiview, the eyes write the view buffer twice per frame and frame tracking alternates two GPU buffers.
        const eyes = [{} as GPUBuffer, {} as GPUBuffer];
        const created: number[] = [];
        for (let frame = 0; frame < 4; frame++) {
            const before = viewGroupsCreated();
            for (const eye of eyes) {
                view.underlyingResource = eye;
                draw();
                draw();
            }
            cache.endFrame();
            created.push(viewGroupsCreated() - before);
        }
        expect(created).toEqual([2, 0, 0, 0]);
        // Every draw still created its own mesh group.
        expect(createBindGroup.mock.calls.length - viewGroupsCreated()).toBe(16);
    });

    it("drops a replaced buffer once two newer buffers have been bound", () => {
        const { draw, view, layouts } = createFixture();
        const old = view.underlyingResource;
        draw();
        view.underlyingResource = {} as GPUBuffer;
        draw();
        view.underlyingResource = {} as GPUBuffer;
        draw();
        const retained = (WebGPUCacheBindGroups as any)._RecentBufferGroups.get(layouts[0]) as { buffer: GPUBuffer }[];
        expect(retained.length).toBe(2);
        expect(retained.some((record) => record.buffer === old)).toBe(false);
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

    it("keeps reusing the view group of a material that binds an external texture", () => {
        const { cache, createBindGroup, importExternalTexture, view, viewEntry, layouts, viewGroupsCreated } = createFixture();
        const source = {} as HTMLVideoElement;
        const material = new WebGPUMaterialContext();
        material.setTexture("video", new ExternalTexture(source));
        const context = new WebGPUDrawContext({} as never, new WebGPUDataBuffer({} as GPUBuffer));
        context.setBuffer("view", view as never);
        const shader = {
            bufferNames: ["view"],
            samplerNames: [],
            textureNames: ["video"],
            bindGroupLayoutEntries: [[{ binding: 0, buffer: {} }], [{ binding: 0, externalTexture: {} }]],
            bindGroupLayoutEntryInfo: [[{ name: "view" }], [{ name: "video" }]],
            bindGroupEntries: [[viewEntry], [{ binding: 0, resource: undefined }]],
        };
        const pipeline = { shaderProcessingContext: shader, bindGroupLayouts: [layouts] } as never;
        const videoResources: GPUBindingResource[] = [];
        createBindGroup.mockImplementation((descriptor) => {
            if (descriptor.layout === layouts[1]) {
                videoResources.push(Array.from(descriptor.entries)[0].resource);
            }
            return {} as GPUBindGroup;
        });
        const first = cache.getBindGroups(pipeline, context, material);
        let previousVideoGroup = first[1];
        for (let frame = 0; frame < 3; frame++) {
            expect(context.isDirty(material.updateId)).toBe(false);
            expect(material.isDirty).toBe(false);
            const groups = cache.getBindGroups(pipeline, context, material);
            expect(groups[0]).toBe(first[0]);
            expect(groups[1]).not.toBe(previousVideoGroup);
            previousVideoGroup = groups[1];
            cache.endFrame();
        }
        expect(importExternalTexture.mock.calls).toEqual(Array.from({ length: 4 }, () => [{ source }]));
        expect(videoResources).toHaveLength(4);
        importExternalTexture.mock.results.forEach((result, index) => expect(videoResources[index]).toBe(result.value));
        expect(viewGroupsCreated()).toBe(1);
        expect(createBindGroup).toHaveBeenCalledTimes(5);
    });

    it("forgets the bind groups of released buffers and textures", () => {
        const { cache, createBindGroup, layouts } = createFixture();
        const shader = {
            bufferNames: ["mesh"],
            samplerNames: [],
            textureNames: ["diffuse"],
            bindGroupLayoutEntries: [[{ binding: 0, buffer: {} }], [{ binding: 0, texture: {} }]],
            bindGroupLayoutEntryInfo: [[{ name: "mesh" }], [{ name: "diffuse" }]],
            bindGroupEntries: [[{ binding: 0, resource: { buffer: {} as GPUBuffer, offset: 0, size: 32 } }], [{ binding: 0, resource: undefined }]],
        };
        let nextId = 1000;
        const draw = (mesh: object, texture: object) =>
            cache.getBindGroups(
                { shaderProcessingContext: shader, bindGroupLayouts: [layouts] } as never,
                { buffers: { mesh }, isDirty: () => true, resetIsDirty: () => {} } as never,
                { textureState: 0, textures: { diffuse: { texture } } } as never
            );
        const newMesh = () => ({ uniqueId: nextId++, underlyingResource: {} as GPUBuffer, capacity: 32 });
        const newTexture = () => ({ uniqueId: nextId++, _hardwareTexture: { view: {} } });
        const cacheNodes = (node = (WebGPUCacheBindGroups as any)._Cache): number => Object.values(node.values).reduce((count: number, child) => count + 1 + cacheNodes(child), 0);

        const kept = { mesh: newMesh(), texture: newTexture() };
        const keptGroups = draw(kept.mesh, kept.texture);
        // Draw and release a new mesh and texture each time, as when a scene is created and disposed in a loop.
        for (let i = 0; i < 50; i++) {
            const mesh = newMesh();
            const texture = newTexture();
            draw(mesh, texture);
            draw(kept.mesh, texture);
            WebGPUCacheBindGroups.ReleaseBuffer(mesh as never);
            WebGPUCacheBindGroups.ReleaseTexture(texture.uniqueId);
        }
        expect(cacheNodes()).toBeLessThan(20);

        // The bind groups of the resources still alive are kept.
        createBindGroup.mockClear();
        expect(draw(kept.mesh, kept.texture)).toBe(keptGroups);
        expect(createBindGroup).not.toHaveBeenCalled();
    });

    it("honors the disabled cache", () => {
        const { draw, cache } = createFixture();
        const ordinary = draw()[0];
        cache.disabled = true;
        const disabled = draw()[0];
        expect(disabled).not.toBe(ordinary);
        expect(draw()[0]).not.toBe(disabled);
        expect(draw(true)[0]).not.toBe(ordinary);
        cache.disabled = false;
        expect(draw()[0]).toBe(ordinary);
    });

    it("does no lookup or creation on steady frames", () => {
        const { cache, createBindGroup, layouts, shader } = createFixture();
        const view = { uniqueId: 1, underlyingResource: {} as GPUBuffer, capacity: 64 };
        const meshes = [0, 1, 2].map((i) => ({ uniqueId: 100 + i, underlyingResource: {} as GPUBuffer, capacity: 32 }));
        // Draw contexts that become dirty once, as after a material change, and stay clean afterwards.
        const drawContexts = meshes.map((mesh) => {
            const drawContext = {
                buffers: { view, mesh },
                dirty: true,
                bindGroups: undefined as GPUBindGroup[] | undefined,
                isDirty: () => drawContext.dirty,
                resetIsDirty: () => (drawContext.dirty = false),
            };
            return drawContext;
        });
        const frame = () => {
            for (const drawContext of drawContexts) {
                cache.getBindGroups(
                    { shaderProcessingContext: shader, bindGroupLayouts: [layouts] } as never,
                    drawContext as never,
                    { textureState: 0, forceBindGroupCreation: false, isDirty: false } as never
                );
            }
            cache.endFrame();
        };
        const lookup = vi.spyOn(cache as any, "_getSingleBufferGroup");
        frame();
        // The first frame misses for every context: both one-buffer groups of each draw go through the shortcut and the view group is shared.
        expect(lookup).toHaveBeenCalledTimes(6);
        expect(createBindGroup).toHaveBeenCalledTimes(4);
        lookup.mockClear();
        createBindGroup.mockClear();
        // Marking the contexts dirty again exercises the whole-set lookup hit; the frames after it take the clean-context return.
        for (const drawContext of drawContexts) {
            drawContext.dirty = true;
        }
        frame();
        expect(WebGPUCacheBindGroups.Statistics.lookupLastFrame).toBe(3);
        for (let i = 0; i < 3; i++) {
            frame();
            expect(WebGPUCacheBindGroups.Statistics.noLookupLastFrame).toBe(3);
        }
        expect(createBindGroup).not.toHaveBeenCalled();
        expect(lookup).not.toHaveBeenCalled();
        lookup.mockRestore();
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
