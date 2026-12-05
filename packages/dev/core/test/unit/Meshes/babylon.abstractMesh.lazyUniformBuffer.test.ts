import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { AbstractMesh } from "core/Meshes/abstractMesh";
import { Mesh } from "core/Meshes/mesh";
import { Matrix } from "core/Maths/math.vector";
import { DataBuffer } from "core/Buffers/dataBuffer";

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
        const emitter = new AbstractMesh("emitter", scene);

        expect(createUniformBufferSpy).not.toHaveBeenCalled();
        expect(root._uniformBuffer.getBuffer()).toBeFalsy();
        expect(emitter._uniformBuffer.getBuffer()).toBeFalsy();

        root.dispose();
        emitter.dispose();
        expect(createUniformBufferSpy).not.toHaveBeenCalled();
    });

    it("lazily creates the GPU uniform buffer on first transferToEffect and uploads uniforms", () => {
        const mesh = new Mesh("renderedMesh", scene);
        expect(createUniformBufferSpy).not.toHaveBeenCalled();

        mesh.transferToEffect(Matrix.Identity());

        expect(createUniformBufferSpy).toHaveBeenCalledTimes(1);
        expect(mesh._uniformBuffer.getBuffer()).not.toBeNull();
        expect(updateUniformBufferSpy).toHaveBeenCalledTimes(1);

        mesh.dispose();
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
    });
});
