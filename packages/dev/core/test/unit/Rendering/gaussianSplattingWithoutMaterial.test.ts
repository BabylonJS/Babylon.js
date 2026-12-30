import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { Effect } from "core/Materials/effect";
import { GaussianSplattingMaterial } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import "core/Materials/standardMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import "core/Rendering/depthRendererSceneComponent";
import { _IblShadowsVoxelRenderer } from "core/Rendering/IBLShadows/iblShadowsVoxelRenderer";
import { Scene } from "core/scene";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/gaussianSplatting.fragment";
import "core/Shaders/gaussianSplatting.vertex";
import "core/Shaders/gaussianSplattingDepth.fragment";
import "core/Shaders/gaussianSplattingDepth.vertex";
import "core/Shaders/gaussianSplattingVoxel.fragment";
import "core/Shaders/gaussianSplattingVoxel.vertex";
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Gaussian splat mesh whose material is disposed after it was drawn", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: GaussianSplattingMesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        mesh = new GaussianSplattingMesh("splats", null, scene);
        mesh.disableDepthSort = true; // no worker in the unit tests
        mesh.needsRotationScaleTextures = true; // for the voxels of the IBL shadows
        mesh.updateData(new ArrayBuffer(32));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("is not drawn by the depth renderer", async () => {
        const depthRenderer = scene.enableDepthRenderer();
        depthRenderer.forceDepthWriteTransparentMeshes = true;
        const depthMap = depthRenderer.getDepthMap();
        await scene.whenReadyAsync();
        scene.render();
        const render = vi.spyOn(mesh, "render");
        depthMap.render();
        expect(render).toHaveBeenCalledTimes(1);

        mesh.material!.dispose();
        depthMap.render();
        expect(render).toHaveBeenCalledTimes(1);
    });

    it.each(["color pass", "shadow map"])("is not drawn with the default material of the scene in the %s", async (pass) => {
        // The scene has a default material once something has used it
        expect(scene.defaultMaterial).toBeDefined();
        let render = () => scene.render();
        if (pass === "shadow map") {
            const generator = new ShadowGenerator(16, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
            generator.transparencyShadow = true; // without it, splats cast no shadow
            generator.addShadowCaster(mesh);
            render = () => {
                scene.incrementRenderId();
                generator.getShadowMap()!.render();
            };
        }
        await scene.whenReadyAsync();
        scene.render();
        const draw = vi.spyOn(engine, "drawElementsType");
        render();
        expect(draw).toHaveBeenCalledTimes(1);

        mesh.material!.dispose();
        // Also ready: there is nothing to wait for, and the default material would be compiled here
        await scene.whenReadyAsync();
        draw.mockClear();
        render();
        expect(draw).not.toHaveBeenCalled();
    });

    it("does not keep a shadow generator that compiles its effects waiting", async () => {
        const generator = new ShadowGenerator(16, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
        generator.addShadowCaster(mesh);
        const onCompiled = vi.fn();
        mesh.material!.dispose();

        generator.forceCompilation(onCompiled);
        await vi.waitFor(() => expect(onCompiled).toHaveBeenCalledTimes(1));
    });

    it.each(["render target", "depth renderer"])("is still drawn with the material that is set for the render pass of a %s", async (pass) => {
        expect(scene.defaultMaterial).toBeDefined();
        const override = new GaussianSplattingMaterial("override", scene);
        override.setSourceMesh(mesh);
        let target = new RenderTargetTexture("target", 8, scene);
        if (pass === "depth renderer") {
            const depthRenderer = scene.enableDepthRenderer();
            depthRenderer.forceDepthWriteTransparentMeshes = true;
            target = depthRenderer.getDepthMap();
        }
        target.renderList = [mesh];
        await scene.whenReadyAsync();
        scene.render();

        target.setMaterialForRendering(mesh, override);
        mesh.material!.dispose();
        expect(mesh.material).toBeNull();
        const draw = vi.spyOn(engine, "drawElementsType");
        await vi.waitFor(() => {
            scene.incrementRenderId();
            target.render();
            expect(draw).toHaveBeenCalled();
        });
    });

    it.each(["color pass", "shadow map"])("is drawn with the settings of the material that is set for the render pass (%s)", async (pass) => {
        const override = new GaussianSplattingMaterial("override", scene);
        override.setSourceMesh(mesh);
        override.alpha = 0.25;
        override.kernelSize = 3;
        override.minPixelSize = 5;
        override.compensation = true;
        let target = new RenderTargetTexture("target", 8, scene);
        if (pass === "shadow map") {
            const generator = new ShadowGenerator(16, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
            generator.transparencyShadow = true; // without it, splats cast no shadow
            target = generator.getShadowMap()!;
        }
        target.renderList = [mesh];
        await scene.whenReadyAsync();
        scene.render();

        target.setMaterialForRendering(mesh, override);
        mesh.material!.dispose();
        const values: Record<string, number> = {};
        let defines = "";
        vi.spyOn(Effect.prototype, "setFloat").mockImplementation(function (this: Effect, name, value) {
            values[name] = value;
            defines = this.defines;
            return this;
        });
        const draw = vi.spyOn(engine, "drawElementsType");
        await vi.waitFor(() => {
            scene.incrementRenderId();
            target.render();
            expect(draw).toHaveBeenCalled();
        });
        expect(values).toMatchObject({ alpha: 0.25, kernelSize: 3, minPixelSize: 5 });
        if (pass === "color pass") {
            expect(defines).toContain("#define COMPENSATION");
        }
    });

    it("keeps a render target waiting for the material that is set for its render pass, and only for this one", async () => {
        const generator = new ShadowGenerator(16, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
        generator.addShadowCaster(mesh);
        const override = new GaussianSplattingMaterial("override", scene);
        override.setSourceMesh(mesh);
        const target = new RenderTargetTexture("target", 8, scene);
        target.renderList = [mesh];
        target.setMaterialForRendering(mesh, override);
        mesh.material!.dispose();

        const isReady = vi.spyOn(override, "isReadyForSubMesh").mockReturnValue(false);
        expect(target.isReadyForRendering()).toBe(false);
        isReady.mockRestore();
        await vi.waitFor(() => expect(target.isReadyForRendering()).toBe(true));
    });

    it("is not voxelized for IBL shadows", async () => {
        const renderer = Object.create(_IblShadowsVoxelRenderer.prototype) as _IblShadowsVoxelRenderer;
        renderer["_scene"] = scene;
        renderer["_engine"] = engine;
        renderer["_maxDrawBuffers"] = 8;
        renderer["_gsVoxelMaterialCache"] = new Map();
        const target = new RenderTargetTexture("voxels", 8, scene);
        target.renderList = [];
        renderer["_installVoxelMixedCustomRender"](target);
        renderer["_addGsMeshToVoxelRT"](target, mesh);
        expect(target.renderList).toHaveLength(1);
        await scene.whenReadyAsync();
        scene.render();
        const draw = vi.spyOn(engine, "drawElementsType");
        await vi.waitFor(() => {
            target.render();
            expect(draw).toHaveBeenCalled();
        });

        // The voxelization is spread over several frames: the material can be disposed before the voxels are drawn
        mesh.material!.dispose();
        draw.mockClear();
        target.render();
        expect(draw).not.toHaveBeenCalled();

        target.renderList = [];
        renderer["_addGsMeshToVoxelRT"](target, mesh);
        expect(target.renderList).toHaveLength(0);
    });
});
