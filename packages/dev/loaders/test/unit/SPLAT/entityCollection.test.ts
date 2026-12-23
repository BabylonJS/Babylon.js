import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Mesh } from "core/Meshes/mesh";
import { GaussianSplattingMeshBase } from "core/Meshes/GaussianSplatting/gaussianSplattingMeshBase.pure";
import { Scene } from "core/scene";
import { SPLATFileLoader } from "loaders/SPLAT/splatFileLoader.pure";
import { Mode, type IParsedSplat } from "loaders/SPLAT/splatDefs";
import * as Sog from "loaders/SPLAT/sog.pure";

describe("SPLAT entity collection scopes", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("rejects a PLY vertex count that does not match the data", async () => {
        const header = new TextEncoder().encode("ply\nformat binary_little_endian 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nend_header\n");
        const data = new ArrayBuffer(header.length + 12);
        new Uint8Array(data).set(header);
        const message = "PLY vertex count is 2, but only 1 fit in the data.";

        await expect(GaussianSplattingMeshBase.ConvertPLYToSplatAsync(data)).rejects.toThrow(message);
        await expect(new SPLATFileLoader().importMeshAsync(null, scene, data, "")).rejects.toThrow(message);
    });

    it("checks the compressed PLY spherical harmonics rows separately", async () => {
        const header = new TextEncoder().encode(
            [
                "ply",
                "format binary_little_endian 1.0",
                "element chunk 1",
                "property float min_x",
                "element vertex 1",
                "property uint packed_position",
                "element sh 1",
                ...Array.from({ length: 9 }, (_, i) => `property uchar f_rest_${i}`),
                "end_header\n",
            ].join("\n")
        );
        const data = new Uint8Array(header.length + 4 + 4 + 9);
        data.set(header);

        const exact = await GaussianSplattingMeshBase.ConvertPLYWithSHToSplatAsync(data.buffer);
        expect(exact.buffer.byteLength).toBe(32);
        expect(exact.shDegree).toBe(1);
        await expect(GaussianSplattingMeshBase.ConvertPLYWithSHToSplatAsync(data.slice(0, -1).buffer)).rejects.toThrow(
            "PLY spherical harmonics row count is 1, but only 0 fit in the data."
        );
    });

    it("does not block normal scene entities while an asset-container PLY conversion is pending", async () => {
        let resolveConversion!: (value: IParsedSplat) => void;
        vi.spyOn(SPLATFileLoader as any, "_ConvertPLYToSplat").mockReturnValue(
            new Promise<IParsedSplat>((resolve) => {
                resolveConversion = resolve;
            })
        );

        const loader = new SPLATFileLoader();
        const loading = loader.loadAssetContainerAsync(scene, new ArrayBuffer(1) as unknown as string, "");
        await Promise.resolve();

        const normalMesh = new Mesh("normal", scene);
        expect(scene.meshes).toEqual([normalMesh]);
        expect(scene._blockEntityCollection).toBe(false);

        const pointData = new ArrayBuffer(32);
        new Float32Array(pointData, 0, 3).set([1, 2, 3]);
        new Uint8Array(pointData).set([255, 128, 64, 255], 24);
        resolveConversion({ mode: Mode.PointCloud, data: pointData });

        const container = await loading;
        expect(container.meshes).toHaveLength(1);
        expect(container.meshes[0]._parentContainer).toBe(container);
        expect(container.materials[0]._parentContainer).toBe(container);
        expect(container.geometries[0]._parentContainer).toBe(container);
        expect(scene.meshes).toEqual([normalMesh]);
        expect(scene.materials).toHaveLength(0);
        expect(scene.getGeometries()).toHaveLength(0);
        container.dispose();
    });

    describe("antialiased SOG with a caller-supplied mesh", () => {
        const loadWithMaterial = async (material: unknown) => {
            const parsed = { mode: Mode.Splat, data: new ArrayBuffer(32), trainedWithAntialiasing: true } as unknown as IParsedSplat;
            vi.spyOn(Sog, "ParseSogMeta").mockResolvedValue(parsed);
            vi.spyOn(Sog, "ParseSogMetaAsTextures").mockResolvedValue(parsed);
            const mesh = {
                material,
                scaling: { y: 1 },
                setSogTextureData: vi.fn(),
                updateData: vi.fn(),
                computeWorldMatrix: vi.fn(),
            };
            const loader = new SPLATFileLoader({ gaussianSplattingMesh: mesh as any });
            const json = JSON.stringify({ means: {}, scales: {}, quats: {}, sh0: {} });
            await expect((loader as any)._parseAsync([], scene, json, "")).resolves.toHaveLength(1);
            return mesh;
        };

        it.each([null, {}, { kernelSize: 0.3 }])("does not throw for an unusable material %j", async (material) => {
            const mesh = await loadWithMaterial(material);
            expect(mesh.material).toEqual(material);
        });

        it("configures a compatible material", async () => {
            const material = { kernelSize: 0.3, compensation: false };
            await loadWithMaterial(material);
            expect(material).toEqual({ kernelSize: 0.1, compensation: true });
        });
    });
});
