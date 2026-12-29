import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AssetContainer } from "core/assetContainer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { SSRRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline";
import { type DepthRenderer } from "core/Rendering/depthRenderer";
import { Scene } from "core/scene";

import "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent";
import "core/Rendering/depthRendererSceneComponent";
import "core/Rendering/geometryBufferRendererSceneComponent";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import "core/Shaders/gaussianSplattingDepth.fragment";
import "core/Shaders/gaussianSplattingDepth.vertex";
import "core/Shaders/screenSpaceReflection2.fragment";
import "core/Shaders/screenSpaceReflection2Blur.fragment";
import "core/Shaders/screenSpaceReflection2BlurCombiner.fragment";

describe("DepthRenderer depth materials of Gaussian splatting meshes", () => {
    let engine: NullEngine;
    let scene: Scene;
    let removed: Material[];

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        removed = [];
        scene.onMaterialRemovedObservable.add((material) => {
            if (material.name === "gaussianSplattingDepthRender") {
                removed.push(material);
            }
        });
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function createMesh() {
        return new GaussianSplattingMesh("splats", null, scene);
    }

    /** Checks the readiness of the mesh, as the scene does, which makes its depth material when it needs a new one. */
    function getDepthMaterial(depthRenderer: DepthRenderer, mesh: GaussianSplattingMesh) {
        depthRenderer.isReady(mesh.subMeshes[0], false);
        return mesh.getMaterialForRenderPass(depthRenderer.getDepthMap().renderPassId)!;
    }

    async function enableDepthRendererAsync() {
        const depthRenderer = scene.enableDepthRenderer();
        // The shaders of the depth renderer are loaded asynchronously
        await new Promise((resolve) => setTimeout(resolve));
        return depthRenderer;
    }

    function depthMaterials() {
        return scene.materials.filter((material) => material.name === "gaussianSplattingDepthRender");
    }

    it("disposes the material of a mesh once, with the mesh or with the scene", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const [mesh, ...others] = [createMesh(), createMesh(), createMesh()];
        const [material, ...otherMaterials] = [mesh, ...others].map((mesh) => getDepthMaterial(depthRenderer, mesh));
        expect(depthMaterials()).toEqual([material, ...otherMaterials]);

        mesh.dispose();

        expect(removed).toEqual([material]);
        expect(new Set(depthMaterials())).toEqual(new Set(otherMaterials));
        expect(getDepthMaterial(depthRenderer, others[0])).toBe(otherMaterials[0]);

        // Must not dispose the other material, which the scene is about to dispose
        depthMaterials()[0].onDisposeObservable.add(() => depthRenderer.dispose());
        scene.dispose();

        expect(removed.length).toBe(3);
        expect(new Set(removed)).toEqual(new Set([material, ...otherMaterials]));
    });

    it("disposes the material that a change of alphaBlendedDepth replaces", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        const material = getDepthMaterial(depthRenderer, mesh);

        depthRenderer.alphaBlendedDepth = true;
        const replacement = getDepthMaterial(depthRenderer, mesh);

        expect(replacement).not.toBe(material);
        expect(depthMaterials()).toEqual([replacement]);
        mesh.dispose();
        expect(removed).toEqual([material, replacement]);
    });

    it("disposes the materials with the renderer, and makes new ones when it is enabled again", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        const material = getDepthMaterial(depthRenderer, mesh);
        const { renderPassId } = depthRenderer.getDepthMap();
        const observerCount = mesh.onDisposeObservable.observers.length;

        scene.disableDepthRenderer();

        expect(removed).toEqual([material]);
        expect(mesh.getMaterialForRenderPass(renderPassId)).toBeUndefined();
        await new Promise((resolve) => setTimeout(resolve)); // observers are removed asynchronously
        expect(mesh.onDisposeObservable.observers.length).toBe(observerCount - 1);

        const newMaterial = getDepthMaterial(await enableDepthRendererAsync(), mesh);
        expect(depthMaterials()).toEqual([newMaterial]);

        newMaterial.dispose();
        scene.disableDepthRenderer();
        expect(removed).toEqual([material, newMaterial]);
    });

    it("does not dispose the materials set with setMaterialForRendering", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        const firstUserMaterial = new StandardMaterial("first user", scene);
        depthRenderer.setMaterialForRendering(mesh, firstUserMaterial);
        const material = getDepthMaterial(depthRenderer, mesh);
        const userMaterial = new StandardMaterial("user", scene);
        depthRenderer.setMaterialForRendering(mesh, userMaterial);
        expect(getDepthMaterial(depthRenderer, mesh)).toBe(userMaterial);
        const { renderPassId } = depthRenderer.getDepthMap();

        depthRenderer.dispose();

        expect(removed).toEqual([material]);
        expect(mesh.getMaterialForRenderPass(renderPassId)).toBe(userMaterial);
        mesh.dispose();
        expect(scene.materials).toContain(firstUserMaterial);
        expect(scene.materials).toContain(userMaterial);
    });

    it("disposes the material of a mesh that is in an asset container", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        const material = getDepthMaterial(depthRenderer, mesh);
        const container = new AssetContainer(scene);
        container.moveAllFromScene();
        expect(container.materials).toContain(material);

        depthRenderer.dispose();

        expect(container.materials).not.toContain(material);
        container.dispose();
    });

    it("disposes each material once when an observer of the disposal disposes the mesh and the renderer", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        const material = getDepthMaterial(depthRenderer, mesh);
        material.onDisposeObservable.add(() => {
            mesh.dispose();
            depthRenderer.dispose();
        });

        depthRenderer.alphaBlendedDepth = true;
        depthRenderer.isReady(mesh.subMeshes[0], false);

        expect(removed.length).toBe(2);
        expect(new Set(removed).size).toBe(2);
        expect(depthMaterials()).toEqual([]);
    });

    it("disposes the materials of the depth renderer of a SSR pipeline with the pipeline", async () => {
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().texelFetch = true;
        const mesh = createMesh();
        const pipeline = new SSRRenderingPipeline("ssr", scene, [scene.activeCamera!]);
        pipeline.enableAutomaticThicknessComputation = true;
        await new Promise((resolve) => setTimeout(resolve));
        const material = getDepthMaterial(pipeline.backfaceDepthRenderer!, mesh);
        expect(depthMaterials()).toEqual([material]);
        material.onDisposeObservable.add(() => pipeline.dispose());

        pipeline.dispose();

        expect(removed).toEqual([material]);
        expect(depthMaterials()).toEqual([]);
    });
});
