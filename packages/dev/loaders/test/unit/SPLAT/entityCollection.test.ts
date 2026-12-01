import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Mesh } from "core/Meshes/mesh";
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
