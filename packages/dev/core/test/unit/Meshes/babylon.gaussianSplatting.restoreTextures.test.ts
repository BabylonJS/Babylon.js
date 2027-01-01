import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const Width = 8;

// Builds `count` splats (32 bytes each), placed at x = first, first + 1...
const createSplats = (count: number, first: number): ArrayBuffer => {
    const data = new ArrayBuffer(count * 32);
    const floats = new Float32Array(data);
    const bytes = new Uint8Array(data);
    for (let i = 0; i < count; i++) {
        floats.set([first + i, 0, 0, 0.5, 0.5, 0.5], i * 8);
        bytes.set([first + i, 0, 0, 255, 0, 128, 128, 128], i * 32 + 24);
    }
    return data;
};

const createSh = (splatCount: number, value: number) => [new Uint8Array(splatCount * 16).fill(value)];

describe("GaussianSplatting textures after the context is restored", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: GaussianSplattingMesh;
    // What the GPU has in each texture, as bytes
    let gpu: Map<unknown, Uint8Array>;

    const kept = (texture: Nullable<BaseTexture>) => {
        const view = texture!.getInternalTexture()!._bufferView;
        return view && new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    };

    // The data that a texture is created from again must be what was uploaded to it
    const expectKeptAsUploaded = () => {
        const textures = [mesh.centersTexture, mesh.covariancesATexture, mesh.covariancesBTexture, mesh.colorsTexture, ...(mesh.shTextures ?? [])];
        for (const texture of textures) {
            expect(kept(texture)).toEqual(gpu.get(texture!.getInternalTexture()));
        }
    };

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 256;
        // Small rows, so that an update can start in the middle of a texture
        engine.getCaps().maxTextureSize = Width;
        // Take the path of WebGL, where a part of a texture can be updated
        (engine as any)._gl = {};
        scene = new Scene(engine);
        gpu = new Map();

        const createRawTexture = engine.createRawTexture.bind(engine);
        vi.spyOn(engine, "createRawTexture").mockImplementation((data, width, height, ...rest) => {
            const texture = createRawTexture(data, width, height, ...rest);
            if (data) {
                gpu.set(texture, new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice());
            }
            return texture;
        });
        vi.spyOn(engine, "updateTextureData").mockImplementation((texture, data, x, y, width, height) => {
            const source = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            const texelSize = source.length / (width * height);
            if (!gpu.has(texture)) {
                gpu.set(texture, new Uint8Array(texture.width * texture.height * texelSize));
            }
            for (let row = 0; row < height; row++) {
                gpu.get(texture)!.set(source.subarray(row * width * texelSize, (row + 1) * width * texelSize), ((y + row) * texture.width + x) * texelSize);
            }
        });

        mesh = new GaussianSplattingMesh("splats", null, scene);
        // No sort worker: the updates are then synchronous
        mesh.disableDepthSort = true;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    it("keeps the spherical harmonics", () => {
        // 2 rows of 8: a texture always has room for one more splat
        const sh = createSh(16, 200);
        mesh.updateData(createSplats(15, 0), sh, undefined, undefined, 1);

        expect(mesh.shTextures).toHaveLength(1);
        expect(kept(mesh.shTextures![0])).toEqual(sh[0]);
        // A reference, as for the other textures: the data is not stored twice
        expect(mesh.shTextures![0].getInternalTexture()!._bufferView!.buffer).toBe(sh[0].buffer);
        expectKeptAsUploaded();
    });

    it("keeps spherical harmonics that do not fill the texture", () => {
        const sh = createSh(12, 200);
        mesh.updateData(createSplats(12, 0), sh, undefined, undefined, 1);

        const expected = new Uint8Array(16 * 16);
        expected.set(sh[0]);
        expect(kept(mesh.shTextures![0])).toEqual(expected);
        // WebGL needs an array of the type of the texture
        expect(mesh.shTextures![0].getInternalTexture()!._bufferView).toBeInstanceOf(Uint32Array);
    });

    it("keeps the last splats after an update of the same size", () => {
        mesh.updateData(createSplats(15, 0), createSh(16, 10), undefined, undefined, 1);
        const centers = mesh.centersTexture;
        mesh.updateData(createSplats(15, 100), createSh(16, 20), undefined, undefined, 1);

        expect(mesh.centersTexture).toBe(centers);
        expect(new Float32Array(kept(centers)!.slice().buffer)[0]).toBe(100);
        expect(kept(mesh.shTextures![0])![0]).toBe(20);
        expectKeptAsUploaded();
    });

    it("keeps the rows of the previous splats when only the rows of the new ones are updated", () => {
        const sh = createSh(24, 10);
        mesh.updateData(createSplats(20, 0), sh, undefined, undefined, 1);
        const centers = mesh.centersTexture;

        // 3 more splats fit in the same texture: only its last row changes
        const moreSh = createSh(24, 20);
        mesh.updateData(createSplats(23, 0), moreSh, { previousVertexCount: 20 }, undefined, 1);

        expect(mesh.centersTexture).toBe(centers);
        expect(kept(mesh.shTextures![0])![0]).toBe(10);
        expect(kept(mesh.shTextures![0])![22 * 16]).toBe(20);
        expectKeptAsUploaded();
    });

    it("does not write the next updates to the arrays of the user", () => {
        // 4 rows of 8 fill the texture, so this array is the one that is kept
        const sh = createSh(32, 10);
        mesh.updateData(createSplats(31, 0), sh, undefined, undefined, 1);
        expect(mesh.shTextures![0].getInternalTexture()!._bufferView!.buffer).toBe(sh[0].buffer);

        // Only the last row changes
        const moreSh = createSh(32, 20);
        mesh.updateData(createSplats(31, 0), moreSh, { previousVertexCount: 28 }, undefined, 1);

        expect(kept(mesh.shTextures![0])![30 * 16]).toBe(20);
        expectKeptAsUploaded();
        expect(sh[0].every((value) => value === 10)).toBe(true);
        expect(moreSh[0].every((value) => value === 20)).toBe(true);
    });

    it("does not keep the data of an engine that does not handle the loss of the context", () => {
        engine.doNotHandleContextLost = true;
        mesh.updateData(createSplats(15, 0), createSh(16, 10), undefined, undefined, 1);

        expect(kept(mesh.shTextures![0])).toBeNull();
    });
});
