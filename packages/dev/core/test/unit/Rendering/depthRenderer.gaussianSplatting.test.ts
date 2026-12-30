import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssetContainer } from "core/assetContainer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { SSRRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline";
import { DepthRenderer } from "core/Rendering/depthRenderer";
import { Scene } from "core/scene";

import "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent";
import "core/Rendering/depthRendererSceneComponent";
import "core/Rendering/geometryBufferRendererSceneComponent";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import "core/Shaders/gaussianSplatting.fragment";
import "core/Shaders/gaussianSplatting.vertex";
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

    /** Creates a mesh with one splat, which scene.render() draws. */
    function createDrawnMesh() {
        const data = new ArrayBuffer(32);
        new Float32Array(data).set([0, 0, 0, 1, 1, 1]);
        new Uint8Array(data).set([255, 255, 255, 255, 255, 128, 128, 128], 24);
        const mesh = createMesh();
        mesh.disableDepthSort = true; // no worker in the unit tests
        mesh.updateData(data);
        return mesh;
    }

    /** Creates the scene again with other options. */
    function createSceneWithMeshMap(useMaterialMeshMap: boolean) {
        scene.dispose();
        scene = new Scene(engine, { useMaterialMeshMap });
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    }

    function createCubeDepthMap() {
        const depthMap = new RenderTargetTexture("cube", 16, scene, { isCube: true });
        // NullEngine creates no texture for a cube render target texture
        vi.spyOn(depthMap, "isCube", "get").mockReturnValue(true);
        return depthMap;
    }

    /** Checks the readiness of the mesh, as the scene does, which makes its depth material when it needs a new one. */
    function getDepthMaterial(depthRenderer: DepthRenderer, mesh: GaussianSplattingMesh) {
        depthRenderer.isReady(mesh.subMeshes[0], false);
        return mesh.getMaterialForRenderPass(depthRenderer.getDepthMap().renderPassId)!;
    }

    /** The mock is called for each effect made for a depth renderer: with its shaders, or in one of its passes. */
    function spyOnDepthEffects() {
        const createDepthEffect = vi.fn();
        const createEffect = engine.createEffect.bind(engine);
        vi.spyOn(engine, "createEffect").mockImplementation((...args) => {
            if ((args[0] as { vertex?: string }).vertex === "gaussianSplattingDepth" || engine.currentRenderPassId !== scene.activeCamera!.renderPassId) {
                createDepthEffect();
            }
            return createEffect(...args);
        });
        return createDepthEffect;
    }

    async function enableDepthRendererAsync(depthMap?: RenderTargetTexture) {
        const depthRenderer = scene.enableDepthRenderer(undefined, undefined, undefined, undefined, undefined, depthMap);
        depthRenderer.forceDepthWriteTransparentMeshes = true; // the splats are transparent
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

        // Disposes the other material before the scene does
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

    it.each(["mesh", "renderer", "scene"] as const)("disposes a material that was removed from the scene, with the %s", async (owner) => {
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        const material = getDepthMaterial(depthRenderer, mesh);
        const onDispose = vi.fn();
        material.onDisposeObservable.add(onDispose);
        scene.removeMaterial(material);
        removed.length = 0;

        ({ mesh, renderer: depthRenderer, scene })[owner].dispose();

        expect(onDispose).toHaveBeenCalledTimes(1);
        expect(removed).toEqual([material]);
    });

    it("disposes a material of an asset container once when an observer of its removal disposes the renderer", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const material = getDepthMaterial(depthRenderer, createMesh());
        const container = new AssetContainer(scene);
        container.moveAllFromScene();
        removed.length = 0;
        scene.onMaterialRemovedObservable.addOnce(() => depthRenderer.dispose());

        material.dispose();

        expect(removed).toEqual([material]);
        container.dispose();
    });

    it.each([0, 2])("only clears the passes of a cube depth map that use its material, with a user material on pass %i", async (userPass) => {
        const depthMap = createCubeDepthMap();
        const renderPassIds = depthMap.renderPassIds.slice();
        const depthRenderer = await enableDepthRendererAsync(depthMap);
        const mesh = createMesh();
        const userMaterial = new StandardMaterial("user", scene);
        const passMaterials = () => renderPassIds.map((renderPassId) => mesh.getMaterialForRenderPass(renderPassId));
        const material = getDepthMaterial(depthRenderer, mesh);
        mesh.setMaterialForRenderPass(renderPassIds[userPass], userMaterial);

        // A new material is set on every pass
        depthRenderer.alphaBlendedDepth = true;
        depthRenderer.isReady(mesh.subMeshes[0], false);
        const replacement = passMaterials()[1]!;
        expect(passMaterials()).toEqual(renderPassIds.map(() => replacement));
        expect(removed).toEqual([material]);

        mesh.setMaterialForRenderPass(renderPassIds[userPass], userMaterial);
        depthRenderer.dispose();

        expect(passMaterials()).toEqual(renderPassIds.map((_, pass) => (pass === userPass ? userMaterial : undefined)));
        expect(removed).toEqual([material, replacement]);
        expect(scene.materials).toContain(userMaterial);
    });

    it("takes the material off the mesh when the depth map was disposed before the renderer", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        const material = getDepthMaterial(depthRenderer, mesh);
        const { renderPassId } = depthRenderer.getDepthMap();

        depthRenderer.getDepthMap().dispose();
        expect(mesh.getMaterialForRenderPass(renderPassId)).toBe(material);
        depthRenderer.dispose();

        expect(mesh.getMaterialForRenderPass(renderPassId)).toBeUndefined();
        expect(removed).toEqual([material]);
    });

    it.each(["mesh", "renderer", "new material"] as const)(
        "is not ready and makes no effect when an observer of the disposal of the replaced material disposes the %s",
        async (owner) => {
            const depthRenderer = await enableDepthRendererAsync();
            const mesh = createMesh();
            const [subMesh] = mesh.subMeshes;
            const createDepthEffect = spyOnDepthEffects();
            getDepthMaterial(depthRenderer, mesh).onDisposeObservable.add(() => {
                ({ mesh, renderer: depthRenderer, "new material": depthMaterials()[0] })[owner].dispose();
                createDepthEffect.mockClear();
            });

            depthRenderer.alphaBlendedDepth = true;

            expect(depthRenderer.isReady(subMesh, false)).toBe(false);
            expect(createDepthEffect).not.toHaveBeenCalled();
            expect(removed.length).toBe(2);
            expect(depthMaterials()).toEqual([]);
        }
    );

    it.each(["meshes", "renderer"] as const)("makes no effect in a render when an observer of the disposal of the replaced material disposes the %s", async (owner) => {
        const depthRenderer = await enableDepthRendererAsync();
        const meshes = [createDrawnMesh(), createDrawnMesh()];
        await scene.whenReadyAsync();
        scene.render();
        const createDepthEffect = spyOnDepthEffects();
        const onDispose = vi.fn(() => {
            for (const disposable of owner === "meshes" ? meshes : [depthRenderer]) {
                disposable.dispose();
            }
            createDepthEffect.mockClear();
        });
        // The second mesh is drawn after it
        getDepthMaterial(depthRenderer, meshes[0]).onDisposeObservable.add(onDispose);

        depthRenderer.alphaBlendedDepth = true;
        scene.render();
        scene.render();

        expect(onDispose).toHaveBeenCalledTimes(1);
        expect(createDepthEffect).not.toHaveBeenCalled();
        expect(removed.length).toBe(3);
        expect(depthMaterials()).toEqual([]);
    });

    it("makes no effect when an observer disposes the renderer while a later pass of a cube depth map is drawn", async () => {
        const depthMap = createCubeDepthMap();
        const depthRenderer = await enableDepthRendererAsync(depthMap);
        const mesh = createDrawnMesh();
        await scene.whenReadyAsync();
        scene.render();
        const createDepthEffect = spyOnDepthEffects();
        const renderPassId = depthMap.renderPassIds[2];
        let renderPassIdOfDisposal: number | undefined;
        getDepthMaterial(depthRenderer, mesh).onDisposeObservable.add(() => {
            renderPassIdOfDisposal = engine.currentRenderPassId;
            depthRenderer.dispose();
            createDepthEffect.mockClear();
        });

        // The first pass has its material: only the draw of this pass makes a new one
        mesh.setMaterialForRenderPass(renderPassId, undefined);
        scene.render();

        expect(renderPassIdOfDisposal).toBe(renderPassId);
        expect(createDepthEffect).not.toHaveBeenCalled();
        expect(removed.length).toBe(2);
        expect(depthMaterials()).toEqual([]);
    });

    it("makes a new material when something else disposed the one of a mesh", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        const material = getDepthMaterial(depthRenderer, mesh);

        material.dispose();
        const newMaterial = getDepthMaterial(depthRenderer, mesh);

        expect(newMaterial).not.toBe(material);
        expect(depthMaterials()).toEqual([newMaterial]);
        mesh.dispose();
        expect(removed).toEqual([material, newMaterial]);
    });

    it("makes no material once the renderer is disposed", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        const [subMesh] = createMesh().subMeshes;

        depthRenderer.dispose();

        expect(depthRenderer.isReady(subMesh, false)).toBe(false);
        expect(depthMaterials()).toEqual([]);
    });

    it("lets the scene be ready when the depth map of a disposed renderer is still drawn", async () => {
        const depthRenderer = new DepthRenderer(scene); // not registered in the scene: it does not dispose its depth map
        scene.customRenderTargets.push(depthRenderer.getDepthMap());
        createDrawnMesh();
        scene.render(); // finds the meshes that the depth map draws
        await scene.whenReadyAsync(true);
        expect(depthMaterials().length).toBe(1);

        depthRenderer.dispose();

        expect(scene.isReady(true)).toBe(true);
        expect(depthMaterials()).toEqual([]);
    });

    it("gives a new renderer to an observer of the disposal of the materials that enables it again", async () => {
        const depthRenderer = await enableDepthRendererAsync();
        let newDepthRenderer: DepthRenderer | undefined;
        getDepthMaterial(depthRenderer, createMesh()).onDisposeObservable.add(() => {
            newDepthRenderer = scene.enableDepthRenderer();
        });

        depthRenderer.dispose();

        expect(newDepthRenderer).not.toBe(depthRenderer);
        expect(scene.enableDepthRenderer()).toBe(newDepthRenderer);
    });

    it("does not look for the meshes of a material in the whole scene without a mesh map", async () => {
        createSceneWithMeshMap(false);
        const depthRenderer = await enableDepthRendererAsync();
        const mesh = createMesh();
        let visits = 0;
        scene.meshes = new Proxy(scene.meshes, {
            get: (meshes, key) => {
                visits += Number.isInteger(Number(key.toString())) ? 1 : 0;
                return Reflect.get(meshes, key);
            },
        });
        const visitsOfDisposals: number[] = [];
        scene.onMaterialRemovedObservable.add((material) => {
            visits = 0;
            material.onDisposeObservable.add(() => visitsOfDisposals.push(visits));
        });

        getDepthMaterial(depthRenderer, mesh);
        depthRenderer.alphaBlendedDepth = true;
        getDepthMaterial(depthRenderer, mesh);
        depthRenderer.dispose();

        expect(visitsOfDisposals).toEqual([0, 0]);
    });

    it.each([true, false])("releases the vertex array objects of the meshes that draw the splats of each camera, with useMaterialMeshMap: %s", async (useMaterialMeshMap) => {
        engine.getCaps().vertexArrayObject = true;
        const depthObjects = new Set<object>();
        vi.spyOn(engine, "recordVertexArrayObject").mockImplementation((_vertexBuffers, _indexBuffer, effect) => {
            const vertexArrayObject = {};
            if (effect.key.includes("DEPTH_RENDER")) {
                depthObjects.add(vertexArrayObject);
            }
            return vertexArrayObject;
        });
        vi.spyOn(engine, "bindVertexArrayObject").mockImplementation(() => {});
        vi.spyOn(engine, "releaseVertexArrayObject").mockImplementation((vertexArrayObject) => void depthObjects.delete(vertexArrayObject));
        createSceneWithMeshMap(useMaterialMeshMap);
        scene.activeCameras = [scene.activeCamera!, new FreeCamera("camera 2", new Vector3(0, 0, -5), scene)];
        const depthRenderers = scene.activeCameras.map((camera) => scene.enableDepthRenderer(camera));
        for (const depthRenderer of depthRenderers) {
            depthRenderer.forceDepthWriteTransparentMeshes = true;
            depthRenderer.useOnlyInActiveCamera = true;
        }
        createDrawnMesh();
        await scene.whenReadyAsync();
        scene.render();
        scene.render();
        expect(depthObjects.size).toBe(2);

        for (const depthRenderer of depthRenderers) {
            depthRenderer.alphaBlendedDepth = true;
        }
        scene.render();
        expect(depthObjects.size).toBe(2);

        for (const depthRenderer of depthRenderers) {
            depthRenderer.dispose();
        }
        expect(depthObjects.size).toBe(0);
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

    it("does not build a SSR pipeline again that an observer of the disposal of its depth materials disposes", async () => {
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().texelFetch = true;
        const pipeline = new SSRRenderingPipeline("ssr", scene, [scene.activeCamera!]);
        pipeline.enableAutomaticThicknessComputation = true;
        await new Promise((resolve) => setTimeout(resolve));
        getDepthMaterial(pipeline.backfaceDepthRenderer!, createMesh()).onDisposeObservable.add(() => pipeline.dispose());

        pipeline.useFresnel = !pipeline.useFresnel; // builds the pipeline again

        expect(pipeline.backfaceDepthRenderer).toBeNull();
        expect(scene.activeCamera!.customRenderTargets).toEqual([]);
        expect(depthMaterials()).toEqual([]);
    });

    it("keeps one depth renderer when an observer of the disposal of its depth materials builds the SSR pipeline again", async () => {
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().texelFetch = true;
        const pipeline = new SSRRenderingPipeline("ssr", scene, [scene.activeCamera!]);
        pipeline.enableAutomaticThicknessComputation = true;
        await new Promise((resolve) => setTimeout(resolve));
        getDepthMaterial(pipeline.backfaceDepthRenderer!, createMesh()).onDisposeObservable.add(() => {
            pipeline.useFresnel = !pipeline.useFresnel;
        });

        pipeline.enableAutomaticThicknessComputation = true;

        expect(scene.activeCamera!.customRenderTargets).toEqual([pipeline.backfaceDepthRenderer!.getDepthMap()]);
    });

    it("does not build a SSR pipeline again while it is disposed", async () => {
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().texelFetch = true;
        const pipeline = new SSRRenderingPipeline("ssr", scene, [scene.activeCamera!]);
        pipeline.enableAutomaticThicknessComputation = true;
        await new Promise((resolve) => setTimeout(resolve));
        getDepthMaterial(pipeline.backfaceDepthRenderer!, createMesh()).onDisposeObservable.add(() => {
            pipeline.useFresnel = !pipeline.useFresnel;
        });

        pipeline.dispose();

        expect(pipeline.backfaceDepthRenderer).toBeNull();
        expect(scene.activeCamera!.customRenderTargets).toEqual([]);
    });

    it("builds a SSR pipeline that an observer of the disposal of its depth materials disables once it is enabled again", async () => {
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().texelFetch = true;
        const pipeline = new SSRRenderingPipeline("ssr", scene, [scene.activeCamera!]);
        pipeline.enableAutomaticThicknessComputation = true;
        await new Promise((resolve) => setTimeout(resolve));
        const postProcesses = () => scene.activeCamera!._postProcesses.filter((postProcess) => postProcess);
        const count = postProcesses().length;
        getDepthMaterial(pipeline.backfaceDepthRenderer!, createMesh()).onDisposeObservable.add(() => {
            pipeline.isEnabled = false;
        });

        pipeline.useFresnel = !pipeline.useFresnel;
        expect(postProcesses()).toEqual([]);

        pipeline.isEnabled = true;
        expect(postProcesses().length).toBe(count);
        expect(scene.activeCamera!.customRenderTargets).toEqual([pipeline.backfaceDepthRenderer!.getDepthMap()]);
    });
});
