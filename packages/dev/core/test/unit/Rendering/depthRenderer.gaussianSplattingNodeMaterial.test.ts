import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Effect } from "core/Materials/effect";
import { type Material } from "core/Materials/material";
import { NodeMaterialModes } from "core/Materials/Node/Enums/nodeMaterialModes";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { SetToDefaultGaussianSplatting } from "core/Materials/Node/nodeMaterialDefault";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Plane } from "core/Maths/math.plane";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingCompoundMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingCompoundMesh";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { Scene } from "core/scene";

import "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import "core/Rendering/depthRendererSceneComponent";

describe("DepthRenderer with a Gaussian splatting mesh that has another material", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: GaussianSplattingMesh;

    const createSplats = <T extends GaussianSplattingMesh>(type: new (name: string, url: null, scene: Scene) => T): T => {
        const splats = new type("splats", null, scene);
        splats.disableDepthSort = true; // no worker in the unit tests
        splats.updateData(new ArrayBuffer(32));
        return splats;
    };

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 256; // enough for the parts of a compound
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        mesh = createSplats(GaussianSplattingMesh);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    const materials: [string, () => Material][] = [
        [
            "node material",
            () => {
                const material = new NodeMaterial("node", scene);
                material.mode = NodeMaterialModes.GaussianSplatting;
                SetToDefaultGaussianSplatting(material);
                material.build();
                return material;
            },
        ],
        ["standard material", () => new StandardMaterial("standard", scene)],
    ];

    describe.each(materials)("a %s", (_name, createMaterial) => {
        it("is ready, before and after the material changes", async () => {
            const splatMaterial = mesh.material;
            mesh.material = createMaterial();
            const depthMap = scene.enableDepthRenderer().getDepthMap();

            await scene.whenReadyAsync();

            const depthMaterial = mesh.getMaterialForRenderPass(depthMap.renderPassId);
            expect(depthMaterial?.name).toBe("gaussianSplattingDepthRender");
            mesh.material = splatMaterial;
            await scene.whenReadyAsync();
            mesh.material = createMaterial();
            await scene.whenReadyAsync();
            expect(mesh.getMaterialForRenderPass(depthMap.renderPassId)).toBe(depthMaterial);
        });

        it("draws the depth of the splats with the alpha and the clip planes of the material", async () => {
            const material = (mesh.material = createMaterial());
            material.alpha = 0.25;
            material.clipPlane = new Plane(1, 0, 0, 2);
            const depthRenderer = scene.enableDepthRenderer();
            depthRenderer.forceDepthWriteTransparentMeshes = true;
            await scene.whenReadyAsync();
            const setFloat = vi.spyOn(Effect.prototype, "setFloat");

            scene.render();

            const { calls, contexts } = setFloat.mock;
            const depthCalls = calls
                .map(([name, value], index) => ({ name, value, defines: contexts[index].defines }))
                .filter(({ defines }) => defines.includes("#define DEPTH_RENDER"));
            expect(depthCalls.filter(({ name }) => name === "alpha").map(({ value }) => value)).toEqual([0.25]);
            expect(depthCalls[0].defines).toContain("#define CLIPPLANE");
        });

        it("draws the parts of a compound and blends the depth like a splat material", async () => {
            const compound = createSplats(GaussianSplattingCompoundMesh);
            compound.addPart(mesh);
            const depthRenderer = scene.enableDepthRenderer();
            depthRenderer.alphaBlendedDepth = true;
            const getDefinesAsync = async () => {
                await vi.waitFor(() => expect(depthRenderer.isReady(compound.subMeshes[0], false)).toBe(true));
                const defines = compound.subMeshes[0].effect!.defines;
                depthRenderer.setMaterialForRendering(compound, undefined);
                return defines;
            };
            const splatMaterialDefines = await getDefinesAsync();
            expect(splatMaterialDefines).toContain("#define IS_COMPOUND 1");
            expect(splatMaterialDefines).toContain("#define ALPHA_BLENDED_DEPTH");

            compound.material = createMaterial();

            expect(await getDefinesAsync()).toBe(splatMaterialDefines);
        });
    });
});
