import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { SpotLight } from "core/Lights/spotLight";
import { GetGaussianSplattingMaxPartCount } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingCompoundMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingCompoundMesh";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { DepthRenderer } from "core/Rendering/depthRenderer";
import { Scene } from "core/scene";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";

describe("Depth and shadow of the parts of a GaussianSplattingCompoundMesh", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 256;
        scene = new Scene(engine);
        new FreeCamera("camera", Vector3.Zero(), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const createSplats = <T extends GaussianSplattingMesh>(type: new (name: string, url: null, scene: Scene) => T): T => {
        const mesh = new type("splats", null, scene);
        mesh.disableDepthSort = true; // no worker in the unit tests
        mesh.updateData(new ArrayBuffer(32));
        return mesh;
    };

    // Each returns a function that gives the defines of the effect the mesh is drawn with in the pass
    const createShadowPass = () => {
        const generator = new ShadowGenerator(16, new SpotLight("light", Vector3.Zero(), Vector3.Forward(), 1, 1, scene));
        return async (mesh: GaussianSplattingMesh) => {
            const subMesh = mesh.subMeshes[0];
            await vi.waitFor(() => expect(generator.isReady(subMesh, false, true)).toBe(true));
            return mesh.material!.shadowDepthWrapper!.getEffect(subMesh, generator, engine.currentRenderPassId)!.effect!.defines.split("\n");
        };
    };
    const createDepthPass = () => {
        const depthRenderer = new DepthRenderer(scene);
        return async (mesh: GaussianSplattingMesh) => {
            const subMesh = mesh.subMeshes[0];
            await vi.waitFor(() => expect(depthRenderer.isReady(subMesh, false)).toBe(true));
            return subMesh.effect!.defines.split("\n");
        };
    };

    it.each([
        ["shadow", createShadowPass],
        ["depth", createDepthPass],
    ])("follows the parts that are added and removed after the %s was drawn", async (_name, createPass) => {
        const compound = createSplats(GaussianSplattingCompoundMesh);
        const getDefinesAsync = createPass();
        const partDefines = ["#define IS_COMPOUND 1", `#define MAX_PART_COUNT ${GetGaussianSplattingMaxPartCount(engine)}`];

        const withoutParts = await getDefinesAsync(compound);
        expect(withoutParts.filter((define) => /IS_COMPOUND|MAX_PART_COUNT/.test(define))).toEqual([]);

        const part = compound.addPart(createSplats(GaussianSplattingMesh));
        expect(await getDefinesAsync(compound)).toEqual(expect.arrayContaining(partDefines));

        compound.removePart(part.partIndex);
        expect(compound.isCompound).toBe(false);
        expect(await getDefinesAsync(compound)).toEqual(withoutParts);
    });

    it("forgets the parts that were there when the depth was drawn first", async () => {
        const compound = createSplats(GaussianSplattingCompoundMesh);
        const part = compound.addPart(createSplats(GaussianSplattingMesh));
        const getDefinesAsync = createDepthPass();
        expect(await getDefinesAsync(compound)).toContain("#define IS_COMPOUND 1");

        compound.removePart(part.partIndex);

        expect((await getDefinesAsync(compound)).filter((define) => /IS_COMPOUND|MAX_PART_COUNT/.test(define))).toEqual([]);
    });

    it("changes nothing between the frames, also when another splat mesh uses the material of the compound", async () => {
        const compound = createSplats(GaussianSplattingCompoundMesh);
        compound.addPart(createSplats(GaussianSplattingMesh));
        const other = createSplats(GaussianSplattingMesh);
        other.material = compound.material;
        const getDefinesAsync = createShadowPass();
        const defines = await getDefinesAsync(compound);
        expect(defines).toContain("#define IS_COMPOUND 1");
        // It draws the data of the compound
        expect(await getDefinesAsync(other)).toEqual(defines);

        const depthMaterial = compound.material!.shadowDepthWrapper!.baseMaterial;
        const version = depthMaterial._drawCacheVersion;
        const createEffect = vi.spyOn(engine, "createEffect");
        for (const mesh of [compound, other, compound, other]) {
            await getDefinesAsync(mesh);
        }

        expect(depthMaterial._drawCacheVersion).toBe(version);
        expect(createEffect).not.toHaveBeenCalled();
    });
});
