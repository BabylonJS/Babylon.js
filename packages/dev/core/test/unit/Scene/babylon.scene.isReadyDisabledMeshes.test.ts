import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { GlowLayer } from "core/Layers/glowLayer";
import "core/Layers/effectLayerSceneComponent";
import { DirectionalLight } from "core/Lights/directionalLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import "core/Meshes/instancedMesh";
import "core/Meshes/thinInstanceMesh";
import { TransformNode } from "core/Meshes/transformNode";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pre-load the shaders that ShadowGenerator and GlowLayer import when they are constructed, so that no import is still
// resolving when the test environment tears down
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";
import "core/Shaders/glowMapGeneration.vertex";
import "core/Shaders/glowMapGeneration.fragment";
import "core/Shaders/glowMapMerge.vertex";
import "core/Shaders/glowMapMerge.fragment";
import "core/Shaders/glowBlurPostProcess.fragment";
import "core/Shaders/kernelBlur.vertex";
import "core/Shaders/kernelBlur.fragment";

/**
 * Scene.isReady() waits for the materials of every mesh, also the disabled ones, which the scene does not draw. With
 * skipDisabledMeshesInIsReady, the readiness checks leave out the disabled meshes and wait for them again once they are enabled.
 */
describe("Scene.isReady and disabled meshes", () => {
    let engine: NullEngine;
    let scene: Scene;

    // A material whose readiness the test controls
    const createMaterial = (name: string, state: { ready: boolean }) => {
        const material = new StandardMaterial(name, scene);
        vi.spyOn(material, "isReadyForSubMesh").mockImplementation(() => state.ready);
        return material;
    };

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("waits for the material of a disabled mesh by default", () => {
        const box = CreateBox("box", {}, scene);
        box.material = createMaterial("unready", { ready: false });
        box.setEnabled(false);

        expect(scene.skipDisabledMeshesInIsReady).toBe(false);
        expect(scene.isReady(false)).toBe(false);
        expect(scene.isReady(true)).toBe(false);
    });

    it("leaves out a disabled mesh when skipDisabledMeshesInIsReady is set, and waits for it again once it is enabled", () => {
        const state = { ready: false };
        const box = CreateBox("box", {}, scene);
        box.material = createMaterial("material", state);
        box.setEnabled(false);
        scene.skipDisabledMeshesInIsReady = true;

        expect(scene.isReady(false)).toBe(true);
        expect(scene.isReady(true)).toBe(true);

        box.setEnabled(true);
        expect(scene.isReady(false)).toBe(false);
        expect(scene.isReady(true)).toBe(false);

        box.setEnabled(false);
        expect(scene.isReady(true)).toBe(true);

        scene.skipDisabledMeshesInIsReady = false;
        expect(scene.isReady(true)).toBe(false);

        scene.skipDisabledMeshesInIsReady = true;
        box.setEnabled(true);
        state.ready = true;
        expect(scene.isReady(true)).toBe(true);
    });

    it("leaves out a mesh whose parent is disabled", () => {
        const parent = new TransformNode("parent", scene);
        const box = CreateBox("box", {}, scene);
        box.material = createMaterial("unready", { ready: false });
        box.parent = parent;
        parent.setEnabled(false);
        scene.skipDisabledMeshesInIsReady = true;

        expect(box.isEnabled(false)).toBe(true);
        expect(scene.isReady(true)).toBe(true);

        parent.setEnabled(true);
        expect(scene.isReady(true)).toBe(false);
    });

    it("still checks a disabled source mesh as it draws its enabled instances without hardware instancing", () => {
        engine.getCaps().instancedArrays = false;
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        // The source mesh draws its enabled instances even when it is disabled itself, here one draw per instance with the
        // material's non-instanced variant, which is not ready
        const source = CreateBox("source", {}, scene);
        const material = new StandardMaterial("readyForInstancesOnly", scene);
        const isMaterialReady = vi.spyOn(material, "isReadyForSubMesh").mockImplementation((_mesh, _subMesh, useInstances) => !!useInstances);
        source.material = material;
        const instance = source.createInstance("instance");
        instance.setEnabled(true);
        source.setEnabled(false);
        scene.skipDisabledMeshesInIsReady = true;

        expect(scene.isReady(true)).toBe(false);

        // Rendering asks for the non-instanced variant
        isMaterialReady.mockClear();
        scene.render();
        expect(isMaterialReady.mock.calls.some(([mesh, , useInstances]) => mesh === source && !useInstances)).toBe(true);

        instance.setEnabled(false);
        expect(scene.isReady(true)).toBe(true);

        instance.setEnabled(true);
        expect(scene.isReady(true)).toBe(false);
    });

    it("checks a disabled source mesh with enabled instances for its instanced variant with hardware instancing", () => {
        engine.getCaps().instancedArrays = true;
        const state = { instancedReady: true, nonInstancedReady: false };
        const source = CreateBox("source", {}, scene);
        const material = new StandardMaterial("material", scene);
        vi.spyOn(material, "isReadyForSubMesh").mockImplementation((_mesh, _subMesh, useInstances) => (useInstances ? state.instancedReady : state.nonInstancedReady));
        source.material = material;
        source.createInstance("instance");
        source.setEnabled(false);
        scene.skipDisabledMeshesInIsReady = true;

        expect(scene.isReady(true)).toBe(true);

        state.instancedReady = false;
        state.nonInstancedReady = true;
        expect(scene.isReady(true)).toBe(false);
    });

    it("leaves out a disabled mesh with thin instances, which are not drawn while it is disabled", () => {
        engine.getCaps().instancedArrays = true;
        const state = { ready: false };
        const box = CreateBox("box", {}, scene);
        box.material = createMaterial("material", state);
        box.thinInstanceAdd([Matrix.Identity(), Matrix.Translation(2, 0, 0)]);
        box.setEnabled(false);
        scene.skipDisabledMeshesInIsReady = true;

        expect(box.hasThinInstances).toBe(true);
        expect(scene.isReady(true)).toBe(true);

        box.setEnabled(true);
        expect(scene.isReady(true)).toBe(false);

        state.ready = true;
        expect(scene.isReady(true)).toBe(true);
    });

    it("still checks the effect layers that include a disabled source mesh while it has enabled instances", () => {
        const source = CreateBox("source", {}, scene);
        source.material = createMaterial("ready", { ready: true });
        const instance = source.createInstance("instance");
        const glow = new GlowLayer("glow", scene);
        glow.addIncludedOnlyMesh(source);
        vi.spyOn(glow, "isLayerReady").mockReturnValue(true);
        // The scene registers the glow layer's readiness check when it first renders
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        scene.render();
        // The glow layer is not ready to draw the source mesh, which also draws the instance into it
        const isGlowReady = vi.spyOn(glow, "isReady").mockImplementation((subMesh) => subMesh.getMesh() !== source);
        source.setEnabled(false);
        scene.skipDisabledMeshesInIsReady = true;

        expect(scene.isReady(true)).toBe(false);
        expect(isGlowReady.mock.calls.some(([subMesh]) => subMesh.getMesh() === source)).toBe(true);

        instance.setEnabled(false);
        expect(scene.isReady(true)).toBe(true);

        instance.setEnabled(true);
        expect(scene.isReady(true)).toBe(false);
    });

    it("waits for the shadow map of an enabled shadow caster, and not for that of a disabled one", () => {
        const light = new DirectionalLight("light", new Vector3(0, -1, 0), scene);
        const generator = new ShadowGenerator(64, light);
        const receiver = CreateBox("receiver", {}, scene);
        receiver.material = createMaterial("receiverMaterial", { ready: true });
        receiver.receiveShadows = true;
        const caster = CreateBox("caster", {}, scene);
        caster.material = createMaterial("casterMaterial", { ready: true });
        generator.addShadowCaster(caster);
        // The shadow map is ready to draw the receiver, not the caster
        const isShadowReady = vi.spyOn(generator, "isReady").mockImplementation((subMesh) => subMesh.getMesh() !== caster);
        caster.setEnabled(false);

        // By default the disabled caster still holds the scene back through its shadow map
        expect(scene.isReady(true)).toBe(false);
        expect(isShadowReady.mock.calls.some(([subMesh]) => subMesh.getMesh() === caster)).toBe(true);

        scene.skipDisabledMeshesInIsReady = true;
        expect(scene.isReady(true)).toBe(true);

        caster.setEnabled(true);
        expect(scene.isReady(false)).toBe(false);
        expect(scene.isReady(true)).toBe(false);

        caster.setEnabled(false);
        expect(scene.isReady(true)).toBe(true);
    });

    it("waits for a custom render target that draws an enabled mesh, and not for one that only lists a disabled mesh", () => {
        const box = CreateBox("box", {}, scene);
        box.material = createMaterial("ready", { ready: true });
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [box];
        // The render target draws the box with a material that is not ready
        target.setMaterialForRendering(box, createMaterial("unreadyInTarget", { ready: false }));
        scene.customRenderTargets.push(target);
        scene.skipDisabledMeshesInIsReady = true;
        box.setEnabled(false);

        expect(scene.isReady(true)).toBe(true);

        box.setEnabled(true);
        // Only the render target is not ready
        expect(scene.isReady(false)).toBe(true);
        expect(scene.isReady(true)).toBe(false);

        box.setEnabled(false);
        expect(scene.isReady(true)).toBe(true);
    });

    it("leaves out the render targets of the material of a disabled mesh, and probes them again once it is enabled", () => {
        const box = CreateBox("box", {}, scene);
        const material = createMaterial("mirror", { ready: true });
        const mirror = new RenderTargetTexture("mirror", 16, scene);
        const isMirrorReady = vi.spyOn(mirror, "isReadyForRendering").mockReturnValue(false);
        material.reflectionTexture = mirror;
        box.material = material;
        box.setEnabled(false);

        // By default the render target of the disabled mesh's material is probed
        expect(scene.isReady(true)).toBe(false);
        expect(isMirrorReady).toHaveBeenCalled();

        scene.skipDisabledMeshesInIsReady = true;
        isMirrorReady.mockClear();
        expect(scene.isReady(true)).toBe(true);
        expect(isMirrorReady).not.toHaveBeenCalled();

        box.setEnabled(true);
        expect(scene.isReady(false)).toBe(true);
        expect(scene.isReady(true)).toBe(false);
        expect(isMirrorReady).toHaveBeenCalled();
    });

    it("resolves whenReadyAsync without waiting for a disabled mesh, and waits for it again once it is enabled", async () => {
        vi.useFakeTimers();
        const state = { ready: false };
        const box = CreateBox("box", {}, scene);
        box.material = createMaterial("material", state);
        box.setEnabled(false);
        scene.skipDisabledMeshesInIsReady = true;

        let resolved = false;
        void scene.whenReadyAsync(true).then(() => (resolved = true));
        await vi.advanceTimersByTimeAsync(100);
        expect(resolved).toBe(true);

        box.setEnabled(true);
        resolved = false;
        void scene.whenReadyAsync(true).then(() => (resolved = true));
        await vi.advanceTimersByTimeAsync(500);
        expect(resolved).toBe(false);

        state.ready = true;
        await vi.advanceTimersByTimeAsync(500);
        expect(resolved).toBe(true);
    });
});
