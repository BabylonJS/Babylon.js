import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Constants } from "core/Engines/constants";
import { Scene } from "core/scene";
import { Mesh } from "core/Meshes/mesh";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { DataBuffer } from "core/Buffers/dataBuffer";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { SnapshotRenderingHelper } from "core/Misc/snapshotRenderingHelper";

class CustomLayoutMesh extends Mesh {
    protected override _buildUniformLayout(): void {
        // Accessing getMeshUniformBuffer() before super._buildUniformLayout() must not allocate prematurely.
        this.getMeshUniformBuffer().addUniform("customParam", 4);
        super._buildUniformLayout();
    }
}

class AlternateUboMesh extends Mesh {
    public readonly alternateUniformBuffer: UniformBuffer;

    constructor(name: string, scene: Scene) {
        super(name, scene);
        this.alternateUniformBuffer = new UniformBuffer(scene.getEngine(), undefined, true, `${name}_alt`);
        this.alternateUniformBuffer.addUniform("world", 16);
        this.alternateUniformBuffer.addUniform("visibility", 1);
    }

    public override getMeshUniformBuffer(): UniformBuffer {
        this.alternateUniformBuffer.create();
        return this.alternateUniformBuffer;
    }

    public override transferToEffect(world: Matrix): void {
        this.alternateUniformBuffer.updateMatrix("world", world);
        this.alternateUniformBuffer.updateFloat("visibility", this.visibility);
        this.alternateUniformBuffer.update();
    }

    public override dispose(doNotRecurse?: boolean, disposeMaterialAndTextures?: boolean): void {
        this.alternateUniformBuffer.dispose();
        super.dispose(doNotRecurse, disposeMaterialAndTextures);
    }
}

describe("AbstractMesh lazy WebGPU uniform buffer", () => {
    let engine: NullEngine;
    let scene: Scene;
    let createUniformBufferSpy: ReturnType<typeof vi.spyOn>;
    let updateUniformBufferSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        engine = new NullEngine();
        // Simulate a WebGPU engine where mesh uniform buffers are backed by GPU buffers.
        Object.defineProperty(engine, "isWebGPU", { value: true, configurable: true });
        Object.defineProperty(engine, "supportsUniformBuffers", { value: true, configurable: true });
        engine._features.trackUbosInFrame = true;

        createUniformBufferSpy = vi.spyOn(engine, "createUniformBuffer").mockImplementation(() => new DataBuffer());
        updateUniformBufferSpy = vi.spyOn(engine, "updateUniformBuffer").mockImplementation(() => {});

        scene = new Scene(engine);
        createUniformBufferSpy.mockClear();
        updateUniformBufferSpy.mockClear();
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    it("does not allocate a GPU uniform buffer for meshes that are never rendered", () => {
        const root = new Mesh("__root__", scene);
        const emitter = new Mesh("emitter", scene);

        expect(createUniformBufferSpy).not.toHaveBeenCalled();
        expect(root._uniformBuffer.getBuffer()).toBeFalsy();
        expect(emitter._uniformBuffer.getBuffer()).toBeFalsy();

        root.dispose();
        emitter.dispose();
        expect(createUniformBufferSpy).not.toHaveBeenCalled();
    });

    it("lazily creates the GPU uniform buffer on direct transferToEffect without invoking getMeshUniformBuffer", () => {
        const mesh = new Mesh("renderedMesh", scene);
        const getterSpy = vi.spyOn(mesh, "getMeshUniformBuffer");
        expect(createUniformBufferSpy).not.toHaveBeenCalled();

        mesh.transferToEffect(Matrix.Identity());

        expect(getterSpy).not.toHaveBeenCalled();
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(mesh._uniformBuffer.getBuffer()).not.toBeNull();
        expect(updateUniformBufferSpy).toHaveBeenCalledTimes(1);

        mesh.dispose();
        mesh.transferToEffect(Matrix.Identity());
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(mesh._uniformBuffer.getBuffer()).toBeNull();
    });

    it("lazily creates the GPU uniform buffer on getMeshUniformBuffer and does not reallocate after dispose", () => {
        const mesh = new Mesh("directAccessMesh", scene);
        expect(createUniformBufferSpy).not.toHaveBeenCalled();

        const ubo = mesh.getMeshUniformBuffer();
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(ubo.getBuffer()).not.toBeNull();

        // Subsequent calls reuse the existing buffer.
        expect(mesh.getMeshUniformBuffer()).toBe(ubo);
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);

        mesh.dispose();
        mesh.getMeshUniformBuffer();
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(ubo.getBuffer()).toBeNull();
    });

    it("does not reallocate when a retained child's world-matrix observer accesses the parent UBO during dispose(true)", () => {
        const parent = new Mesh("parent", scene);
        const child = new Mesh("child", scene);
        child.parent = parent;

        // Allocate the parent UBO first so dispose releases a real backing buffer.
        parent.getMeshUniformBuffer();
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);

        let observerCalled = false;
        child.onAfterWorldMatrixUpdateObservable.add(() => {
            observerCalled = true;
            parent.getMeshUniformBuffer();
            parent.transferToEffect(Matrix.Identity());
        });

        parent.dispose(true);

        expect(observerCalled).toBe(true);
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(parent._uniformBuffer.getBuffer()).toBeNull();
    });

    it("keeps getMeshUniformBuffer non-allocating while subclass _buildUniformLayout extends the layout", () => {
        const customMesh = new CustomLayoutMesh("customLayoutMesh", scene);

        // Construction must not allocate a zero-sized or partial UBO during _buildUniformLayout().
        expect(createUniformBufferSpy).not.toHaveBeenCalled();
        expect(customMesh._uniformBuffer.getBuffer()).toBeFalsy();

        const ubo = customMesh.getMeshUniformBuffer();
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(ubo.getBuffer()).not.toBeNull();
        expect(ubo.has("customParam")).toBe(true);
        expect(ubo.has("world")).toBe(true);
        expect(ubo.has("visibility")).toBe(true);

        const createdData = createUniformBufferSpy.mock.calls[0][0] as Float32Array;
        // customParam (4) + world (16) + visibility (1, padded to 4) = 24 floats
        expect(createdData.length).toBeGreaterThanOrEqual(21);
    });

    it("skips UBO allocation for unrendered meshes in SnapshotRenderingHelper.updateMesh while still updating captured meshes", () => {
        const emptyRoot = new Mesh("__root__", scene);
        const drawnMesh = new Mesh("drawnMesh", scene);
        drawnMesh.parent = emptyRoot;

        // Simulate drawnMesh having been captured during snapshot recording, while emptyRoot was never drawn.
        drawnMesh.getMeshUniformBuffer();
        drawnMesh.transferToEffect(drawnMesh.computeWorldMatrix(true));
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        updateUniformBufferSpy.mockClear();

        Object.defineProperty(engine, "snapshotRendering", { value: true, writable: true, configurable: true });
        Object.defineProperty(engine, "snapshotRenderingMode", { value: Constants.SNAPSHOTRENDERING_FAST, writable: true, configurable: true });
        const helper = new SnapshotRenderingHelper(scene);

        // Advance to a new frame after snapshot capture so drawnMesh updates its existing UBO in place.
        engine.endFrame();
        engine.beginFrame();
        emptyRoot.position = new Vector3(1, 2, 3);
        scene.incrementRenderId();
        helper.updateMesh([emptyRoot, drawnMesh]);

        // emptyRoot must not allocate a GPU UBO during fast-snapshot update.
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(emptyRoot._uniformBuffer.getBuffer()).toBeFalsy();

        // drawnMesh's captured UBO must still be updated with the new parent transform.
        expect(updateUniformBufferSpy).toHaveBeenCalledTimes(1);
        const uploadedData = updateUniformBufferSpy.mock.calls[0][1] as Float32Array;
        expect([uploadedData[12], uploadedData[13], uploadedData[14]]).toEqual([1, 2, 3]);

        // Normal first-draw initialization outside SnapshotRenderingHelper still allocates lazily.
        emptyRoot.transferToEffect(emptyRoot.computeWorldMatrix(true));
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(2);
        expect(emptyRoot._uniformBuffer.getBuffer()).not.toBeNull();

        helper.dispose();
    });

    it("keeps dispatching custom transferToEffect overrides in SnapshotRenderingHelper when a mesh uses an alternate UBO", () => {
        const altMesh = new AlternateUboMesh("altUboMesh", scene);

        // Simulate StandardMaterial binding the subclass's alternate UBO during snapshot capture;
        // the default inherited _uniformBuffer remains unallocated.
        const capturedUbo = altMesh.getMeshUniformBuffer();
        altMesh.transferToEffect(altMesh.computeWorldMatrix(true));
        expect(capturedUbo).toBe(altMesh.alternateUniformBuffer);
        expect(altMesh.alternateUniformBuffer.getBuffer()).not.toBeNull();
        expect(altMesh._uniformBuffer.getBuffer()).toBeFalsy();
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        updateUniformBufferSpy.mockClear();

        Object.defineProperty(engine, "snapshotRendering", { value: true, writable: true, configurable: true });
        Object.defineProperty(engine, "snapshotRenderingMode", { value: Constants.SNAPSHOTRENDERING_FAST, writable: true, configurable: true });
        const helper = new SnapshotRenderingHelper(scene);

        engine.endFrame();
        engine.beginFrame();
        altMesh.position = new Vector3(4, 5, 6);
        altMesh.visibility = 0.25;
        scene.incrementRenderId();
        helper.updateMesh(altMesh);

        // The custom override must run and upload the updated transform/visibility to the alternate UBO,
        // without allocating the unused default _uniformBuffer.
        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(altMesh._uniformBuffer.getBuffer()).toBeFalsy();
        expect(updateUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(updateUniformBufferSpy.mock.calls[0][0]).toBe(altMesh.alternateUniformBuffer.getBuffer());
        const uploadedData = updateUniformBufferSpy.mock.calls[0][1] as Float32Array;
        expect([uploadedData[12], uploadedData[13], uploadedData[14]]).toEqual([4, 5, 6]);
        expect(uploadedData[16]).toBeCloseTo(0.25);

        helper.dispose();
    });
});
