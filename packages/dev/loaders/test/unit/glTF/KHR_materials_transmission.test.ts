import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import { NullEngine } from "core/Engines";
import { Scene } from "core/scene";
import { Mesh } from "core/Meshes/mesh";
import type { AbstractMesh } from "core/Meshes/abstractMesh";
import { SubMesh } from "core/Meshes/subMesh";
import { CreateBox, CreateBoxVertexData } from "core/Meshes/Builders/boxBuilder";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { ImportMeshAsync, LoadAssetContainerAsync } from "core/Loading";
import { FreeCamera } from "core/Cameras/freeCamera";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import type { ObjectRenderer } from "core/Rendering/objectRenderer";
import { ThinDepthPeelingRenderer } from "core/Rendering/thinDepthPeelingRenderer";
import { TimingTools } from "core/Misc/timingTools";
import { Vector3 } from "core/Maths/math.vector";
import "core/Rendering/depthPeelingSceneComponent";
import "core/Rendering/prePassRendererSceneComponent";
import { OpenPBRMaterialLoadingAdapter } from "loaders/glTF/2.0/openpbrMaterialLoadingAdapter";
import { PBRMaterialLoadingAdapter } from "loaders/glTF/2.0/pbrMaterialLoadingAdapter";
import { TransmissionHelper } from "loaders/glTF/2.0/Extensions/transmissionHelper";
import "loaders/glTF";

/**
 * Helper to build a minimal glTF JSON with two meshes: one opaque and one with
 * transmission. Both share the same triangle geometry.
 * @param diffuse Use diffuse transmission instead of specular transmission.
 */
function buildTransmissionGltf(diffuse = false): string {
    // Three vertices of a simple triangle, each VEC3 of float32 = 36 bytes
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const bytes = new Uint8Array(positions.buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    const base64 = btoa(binary);

    const extensions = diffuse ? { KHR_materials_diffuse_transmission: { diffuseTransmissionFactor: 1 } } : { KHR_materials_transmission: { transmissionFactor: 1 } };
    const gltf = {
        asset: { version: "2.0", generator: "test" },
        extensionsUsed: Object.keys(extensions),
        scene: 0,
        scenes: [{ nodes: [0, 1] }],
        nodes: [{ mesh: 0 }, { mesh: 1 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }, { primitives: [{ attributes: { POSITION: 0 }, material: 1 }] }],
        materials: [
            { name: "opaque_mat", pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } },
            {
                name: "transmissive_mat",
                pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] },
                extensions,
            },
        ],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", max: [1, 1, 0], min: [0, 0, 0] }],
        bufferViews: [{ buffer: 0, byteLength: 36, byteOffset: 0 }],
        buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${base64}` }],
    };
    return JSON.stringify(gltf);
}

/**
 * Access the TransmissionHelper stored on the scene by the KHR_materials_transmission extension.
 */
function getTransmissionHelper(scene: Scene): any {
    return (scene as any)._transmissionHelper;
}

/**
 * Returns an opaque mesh with geometry. The opaque cache also holds meshes without a material, like the glTF root.
 */
function getOpaqueMesh(helper: any): Mesh {
    return helper._opaqueMeshesCache.find((mesh: Mesh) => mesh.getTotalVertices() > 0);
}

/**
 * Waits for the SetImmediate callbacks queued so far.
 */
async function nextTick(): Promise<void> {
    await new Promise<void>((resolve) => TimingTools.SetImmediate(resolve));
}

/**
 * Renders the opaque target, refreshed every other frame, and returns the submeshes it drew. It renders in this frame and not in the
 * next one as long as it captures without resetting its refresh counter, and gives the meshes their submeshes back once unbound.
 */
function drawCapture(target: RenderTargetTexture, meshes: AbstractMesh[]): SubMesh[] {
    const subMeshes = meshes.map((mesh) => mesh.subMeshes);
    for (const mesh of meshes) {
        mesh.computeWorldMatrix(true);
    }
    target.refreshRate = 2;
    expect(target._shouldRender()).toBe(true);
    const render = vi.spyOn(Mesh.prototype, "render");
    target.render();
    const drawnSubMeshes = render.mock.calls.map(([subMesh]) => subMesh);
    render.mockRestore();
    expect(target._shouldRender()).toBe(false);
    meshes.forEach((mesh, i) => expect(mesh.subMeshes).toBe(subMeshes[i]));
    return drawnSubMeshes;
}

describe("KHR_materials_transmission – MergeMeshes with MultiMaterial", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        engine.getCaps().standardDerivatives = true;

        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, 0), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("should create a TransmissionHelper when loading glTF with transmission", async () => {
        const gltf = buildTransmissionGltf();
        await ImportMeshAsync(`data:${gltf}`, scene);

        const helper = getTransmissionHelper(scene);
        expect(helper).toBeDefined();
    });

    it("should release the shared capture only after the last transmission material is disposed", async () => {
        const glass = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        glass.addAllToScene();
        const helper = getTransmissionHelper(scene);
        const target = helper.getOpaqueTarget() as RenderTargetTexture;
        const disposed = vi.fn();
        target.onDisposeObservable.add(disposed);

        const fabric = await LoadAssetContainerAsync(`data:${buildTransmissionGltf(true)}`, scene);

        // A container can use the scene's helper before any of its meshes are in the scene.
        glass.dispose();
        expect(getTransmissionHelper(scene)).toBe(helper);
        expect(disposed).not.toHaveBeenCalled();

        fabric.addAllToScene();
        fabric.removeAllFromScene();
        expect(getTransmissionHelper(scene)).toBe(helper);
        fabric.dispose();
        expect(disposed).toHaveBeenCalledTimes(1);
        expect(getTransmissionHelper(scene)).toBeUndefined();

        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        expect(getTransmissionHelper(scene).getOpaqueTarget()).not.toBe(target);
    });

    for (const state of ["detached", "in-scene", "resized before cloning", "resized after cloning"]) {
        it(`should keep the capture for a clone of a source (${state}) disposed before the clone's first frame`, async () => {
            const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
            if (state === "in-scene") {
                container.addAllToScene();
                await scene.whenReadyAsync();
            }
            const helper = getTransmissionHelper(scene);
            if (state === "resized before cloning") {
                helper.updateOptions({ renderSize: 256 });
            }
            const copies = container.instantiateModelsToScene((name) => `copy-${name}`, true, { doNotInstantiate: true });
            if (state === "resized after cloning") {
                helper.updateOptions({ renderSize: 256 });
            }
            container.dispose();
            expect(getTransmissionHelper(scene)).toBe(helper);
            await scene.whenReadyAsync();
            expect(scene.getMaterialByName("copy-transmissive_mat")?.hasTexture(helper.getOpaqueTarget())).toBe(true);

            copies.dispose(true);
            expect(getTransmissionHelper(scene)).toBeUndefined();
        });
    }

    it("should not register a disposed material again when the mesh-added notification arrives late", async () => {
        const first = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        const second = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        first.addAllToScene();
        first.dispose();
        await nextTick();
        await nextTick();

        second.dispose();
        expect(getTransmissionHelper(scene)).toBeUndefined();
    });

    it("should keep the capture for a transmissive material bound after loading", async () => {
        const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        container.addAllToScene();
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const box = CreateBox("box", {}, scene);
        const glass = new PBRMaterial("glass", scene);
        glass.subSurface.isRefractionEnabled = true;
        glass.subSurface.refractionIntensity = 1;
        box.material = glass;
        await scene.whenReadyAsync();
        expect(glass.subSurface.refractionTexture).toBe(helper.getOpaqueTarget());

        container.dispose();
        expect(getTransmissionHelper(scene)).toBe(helper);
        glass.dispose();
        expect(getTransmissionHelper(scene)).toBeUndefined();
    });

    for (const timing of ["before notification", "before classification", "before removal and re-addition"]) {
        it(`should keep the capture for a new glass mesh when the container is disposed ${timing}`, async () => {
            const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
            container.addAllToScene();
            await scene.whenReadyAsync();
            const helper = getTransmissionHelper(scene);
            const target = helper.getOpaqueTarget() as RenderTargetTexture;
            const disposed = vi.fn();
            target.onDisposeObservable.add(disposed);

            const box = CreateBox("box", {}, scene);
            const glass = new PBRMaterial("glass", scene);
            glass.subSurface.isRefractionEnabled = true;
            glass.subSurface.refractionIntensity = 1;
            box.material = glass;
            if (timing === "before classification") {
                await nextTick();
            }
            container.dispose();
            if (timing === "before removal and re-addition") {
                scene.removeMesh(box);
                scene.addMesh(box);
            }

            await scene.whenReadyAsync();
            expect(glass.subSurface.refractionTexture).toBe(target);
            expect(getTransmissionHelper(scene)).toBe(helper);
            expect(disposed).not.toHaveBeenCalled();
            glass.dispose();
            expect(disposed).toHaveBeenCalledTimes(1);
            expect(getTransmissionHelper(scene)).toBeUndefined();
        });
    }

    for (const keepSibling of [false, true]) {
        it(`should skip a sub-material disposed before classification ${keepSibling ? "with" : "without"} a live sibling`, async () => {
            const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
            container.addAllToScene();
            await scene.whenReadyAsync();
            const helper = getTransmissionHelper(scene);
            const target = helper.getOpaqueTarget() as RenderTargetTexture;
            const disposed = vi.fn();
            target.onDisposeObservable.add(disposed);

            const box = CreateBox("box", {}, scene);
            const multi = new MultiMaterial("multi", scene);
            const glass = new PBRMaterial("glass", scene);
            glass.subSurface.isRefractionEnabled = true;
            glass.subSurface.refractionIntensity = 1;
            const sibling = keepSibling ? glass.clone("sibling") : null;
            if (sibling) {
                // A material can leave the scene's material list without being disposed.
                scene.removeMaterial(sibling);
            }
            multi.subMaterials = sibling ? [glass, sibling] : [glass];
            box.material = multi;
            container.dispose();
            glass.dispose();

            await nextTick();
            await nextTick();
            expect(multi.subMaterials[0]).toBe(glass);
            expect(glass.subSurface.refractionTexture).not.toBe(target);
            if (sibling) {
                expect(sibling.subSurface.refractionTexture).toBe(target);
                expect(getTransmissionHelper(scene)).toBe(helper);
                expect(disposed).not.toHaveBeenCalled();
                sibling.dispose();
            }
            expect(disposed).toHaveBeenCalledTimes(1);
            expect(getTransmissionHelper(scene)).toBeUndefined();
        });
    }

    it("should release the capture without rendering when a pending glass mesh is removed and its removal notification is stopped", async () => {
        const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        const target = getTransmissionHelper(scene).getOpaqueTarget() as RenderTargetTexture;
        const disposed = vi.fn();
        target.onDisposeObservable.add(disposed);

        CreateBox("opaque", {}, scene);
        const box = CreateBox("removed", {}, scene);
        const glass = new PBRMaterial("glass", scene);
        glass.subSurface.isRefractionEnabled = true;
        glass.subSurface.refractionIntensity = 1;
        box.material = glass;
        container.dispose();
        const stopRemoval = scene.onMeshRemovedObservable.add(
            (_, state) => {
                state.skipNextObservers = true;
            },
            undefined,
            true
        );
        scene.removeMesh(box);
        stopRemoval.remove();
        await nextTick();
        await nextTick();
        expect(glass.subSurface.refractionTexture).not.toBe(target);
        expect(disposed).toHaveBeenCalledTimes(1);
        expect(getTransmissionHelper(scene)).toBeUndefined();
        box.dispose();
    });

    it("should leave an explicitly created helper to its owner", async () => {
        const helper = new TransmissionHelper({}, scene);
        const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        container.dispose();
        expect(getTransmissionHelper(scene)).toBe(helper);
        expect(helper.getOpaqueTarget()).not.toBeNull();
    });

    it("should not let an old material dispose a replacement helper", async () => {
        const first = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        const original = getTransmissionHelper(scene);
        original.dispose();
        const second = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        const replacement = getTransmissionHelper(scene);
        original.dispose();
        first.dispose();
        expect(getTransmissionHelper(scene)).toBe(replacement);
        second.dispose();
        expect(getTransmissionHelper(scene)).toBeUndefined();
    });

    it("should render the background of each eye in a layer of its own target in multiview, from its first render", async () => {
        const gltf = buildTransmissionGltf();
        await ImportMeshAsync(`data:${gltf}`, scene);

        // the transmissive materials are the only consumers of the target: it can render the eyes' views instead of itself
        expect(getTransmissionHelper(scene).getOpaqueTarget()._renderEyeLayersInMultiview).toBe(true);
    });

    it("should run depth peeling for the camera but not for the transmission background", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await new Promise<void>((resolve) => TimingTools.SetImmediate(resolve));
        scene.activeCamera!.position.z = -2;

        vi.spyOn(engine, "buildTextureLayout").mockReturnValue([]);
        const depthPeelingRenderer = new ThinDepthPeelingRenderer(scene);
        scene.onDisposeObservable.addOnce(() => depthPeelingRenderer.dispose());
        scene.depthPeelingRenderer = depthPeelingRenderer;
        const render = vi.spyOn(depthPeelingRenderer, "render").mockImplementation((subMeshes) => subMeshes);
        scene.useOrderIndependentTransparency = true;

        const opaqueTarget = getTransmissionHelper(scene).getOpaqueTarget() as RenderTargetTexture;
        expect(opaqueTarget.renderList).not.toHaveLength(0);
        opaqueTarget.render();
        expect(render).not.toHaveBeenCalled();

        scene.render();
        expect(render).toHaveBeenCalled();
    });

    it("should classify original meshes into opaque and transparent caches", async () => {
        const gltf = buildTransmissionGltf();
        await ImportMeshAsync(`data:${gltf}`, scene);

        // Wait for SetImmediate in _addMesh to execute
        await new Promise((resolve) => setTimeout(resolve, 50));

        const helper = getTransmissionHelper(scene);
        expect(helper).toBeDefined();

        const opaque: any[] = helper._opaqueMeshesCache;
        const transparent: any[] = helper._transparentMeshesCache;

        // At least one mesh should be opaque and one transparent
        expect(opaque.length).toBeGreaterThanOrEqual(1);
        expect(transparent.length).toBeGreaterThanOrEqual(1);

        // The transparent mesh should have a PBR material with transmission
        const transparentMesh = transparent.find((m: any) => {
            const mat = m.material as PBRMaterial;
            return mat && mat.subSurface && mat.subSurface.isRefractionEnabled;
        });
        expect(transparentMesh).toBeDefined();
    });

    it("should keep the scene not ready until a new mesh has been classified", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();
        expect(scene.isReady()).toBe(true);

        const helper = getTransmissionHelper(scene);
        const clone = getOpaqueMesh(helper).clone("clone")!;

        // The helper is notified of the new mesh on the next SetImmediate tick, and classifies it on the tick after that.
        // Until then the mesh isn't in the opaque render target, so the scene must not be ready.
        await nextTick();
        expect(helper._opaqueMeshesCache).not.toContain(clone);
        expect(scene.isReady()).toBe(false);

        await nextTick();
        expect(helper._opaqueMeshesCache).toContain(clone);
        expect(scene.isReady()).toBe(true);
    });

    it("should classify a new mesh whose mesh-added notification is stopped by an earlier observer", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        scene.onNewMeshAddedObservable.add(
            (_, eventState) => {
                eventState.skipNextObservers = true;
            },
            undefined,
            true
        );
        const clone = getOpaqueMesh(helper).clone("clone")!;
        await nextTick();
        await nextTick();
        expect(helper._opaqueMeshesCache).not.toContain(clone);

        await scene.whenReadyAsync();
        expect(helper._opaqueMeshesCache).toContain(clone);
    });

    it("should neither wait for nor render a mesh removed before it is classified", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const clone = getOpaqueMesh(helper).clone("clone")!;
        await nextTick();
        expect(scene.isReady()).toBe(false);

        scene.removeMesh(clone);
        expect(scene.isReady()).toBe(true);
        await nextTick();
        expect(helper._opaqueMeshesCache).not.toContain(clone);

        // Added again, the mesh is classified once, by its new request.
        scene.addMesh(clone);
        await scene.whenReadyAsync();
        expect(helper._opaqueMeshesCache.filter((mesh: Mesh) => mesh === clone)).toHaveLength(1);
    });

    it("should replace a mesh whose removal notification is stopped by a mesh added in the same turn", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const original = getOpaqueMesh(helper);
        const meshCount = scene.meshes.length;
        const stopRemoval = scene.onMeshRemovedObservable.add(
            (_, eventState) => {
                eventState.skipNextObservers = true;
            },
            undefined,
            true
        );
        scene.removeMesh(original);
        stopRemoval.remove();
        const replacement = original.clone("replacement", null, true)!;
        expect(scene.meshes.length).toBe(meshCount);

        // The replacement isn't classified yet, and the removed mesh must leave the opaque render target.
        expect(scene.isReady()).toBe(false);
        await scene.whenReadyAsync();
        expect(helper._opaqueMeshesCache).toContain(replacement);
        expect(helper._opaqueMeshesCache).not.toContain(original);
    });

    it("should render a mesh without a material, drawn with the default material, into the opaque target", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const box = CreateBox("box", {}, scene);
        expect(box.material).toBeNull();

        await scene.whenReadyAsync();
        expect(getTransmissionHelper(scene)._opaqueMeshesCache).toContain(box);
    });

    it("should keep a mesh without a material out of the opaque target when the default material is transmissive", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const opaqueDefaultMaterial = scene.defaultMaterial;
        const transmissiveMaterial = helper._transparentMeshesCache[0].material;
        expect(transmissiveMaterial).toBeTruthy();
        scene.defaultMaterial = transmissiveMaterial;

        const box = CreateBox("box", {}, scene);
        await scene.whenReadyAsync();
        expect(helper._opaqueMeshesCache).not.toContain(box);
        expect(helper._transparentMeshesCache).toContain(box);

        // The scene doesn't notify a default material change: the next capture reclassifies the box.
        scene.defaultMaterial = opaqueDefaultMaterial;
        helper.getOpaqueTarget().render();
        expect(helper._opaqueMeshesCache).toContain(box);
        expect(helper._transparentMeshesCache).not.toContain(box);

        // So does the ready check.
        scene.defaultMaterial = transmissiveMaterial;
        await scene.whenReadyAsync();
        expect(helper._opaqueMeshesCache).not.toContain(box);
        expect(helper._transparentMeshesCache).toContain(box);
    });

    it("should leave a mesh without a material out of the next capture once it gets its geometry, when the default material is transmissive", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        scene.defaultMaterial = helper._transparentMeshesCache[0].material;
        // Like a ground created from a height map, the meshes are classified before their geometry is loaded. The scene doesn't
        // notify that they get submeshes, and neither does a world matrix update: the instance copies those of its source, and the
        // frozen mesh's world matrix isn't updated.
        const source = new Mesh("source", scene);
        const instance = source.createInstance("instance");
        const frozen = new Mesh("frozen", scene);
        frozen.freezeWorldMatrix();
        await scene.whenReadyAsync();
        const lateMeshes = [source, instance, frozen];
        expect(helper._opaqueMeshesCache).toEqual(expect.arrayContaining(lateMeshes));
        const opaqueMesh = getOpaqueMesh(helper);

        CreateBoxVertexData({}).applyToMesh(source);
        CreateBoxVertexData({}).applyToMesh(frozen);
        const render = vi.spyOn(Mesh.prototype, "render");
        helper.getOpaqueTarget().render();
        const drawnMeshes = new Set(render.mock.calls.flatMap(([subMesh]) => [subMesh.getMesh(), subMesh.getRenderingMesh()]));
        render.mockRestore();
        expect(drawnMeshes).toContain(opaqueMesh);
        for (const mesh of lateMeshes) {
            expect(drawnMeshes).not.toContain(mesh);
            expect(helper._opaqueMeshesCache).not.toContain(mesh);
            expect(helper._transparentMeshesCache).toContain(mesh);
        }
    });

    it("should leave a mesh without a material out of the capture of each eye in multiview once it gets its geometry, when the default material is transmissive", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        scene.defaultMaterial = helper._transparentMeshesCache[0].material;
        const late = new Mesh("late", scene);
        await scene.whenReadyAsync();
        expect(helper._opaqueMeshesCache).toContain(late);
        const opaqueMesh = getOpaqueMesh(helper);

        // The camera renders both eyes at once (WebXR multiview) into a 2-view output: the target renders a pass per eye, each in a
        // layer of a texture array, and is unbound after the last one.
        const camera = scene.activeCamera!;
        camera._rigCameras = [new FreeCamera("left", new Vector3(-0.03, 0, 0), scene), new FreeCamera("right", new Vector3(0.03, 0, 0), scene)];
        camera.outputRenderTarget = new RenderTargetTexture("output", 64, scene);
        vi.spyOn(camera.outputRenderTarget, "getViewCount").mockReturnValue(2);
        // NullEngine has no GL context to generate the mipmaps of the layers with.
        vi.spyOn(engine, "generateMipmaps").mockImplementation(() => {});

        CreateBoxVertexData({}).applyToMesh(late);
        const target = helper.getOpaqueTarget();
        const render = vi.spyOn(Mesh.prototype, "render");
        const passes: Array<{ camera: string | undefined; firstDraw: number }> = [];
        const observer = target.onBeforeRenderObservable.add(() => passes.push({ camera: scene.activeCamera?.name, firstDraw: render.mock.calls.length }));
        target.render();
        target.onBeforeRenderObservable.remove(observer);
        const drawnMeshes = passes.map((pass, i) => new Set(render.mock.calls.slice(pass.firstDraw, passes[i + 1]?.firstDraw).map(([subMesh]) => subMesh.getMesh())));
        render.mockRestore();
        expect(passes.map((pass) => pass.camera)).toEqual(["left", "right"]);
        for (const drawn of drawnMeshes) {
            expect(drawn).toContain(opaqueMesh);
            expect(drawn).not.toContain(late);
        }
        expect(helper._opaqueMeshesCache).not.toContain(late);
        expect(helper._transparentMeshesCache).toContain(late);
    });

    it("should draw a mesh without a material into the next capture once it gets its geometry, when the default material is opaque", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const frozen = new Mesh("frozen", scene);
        frozen.freezeWorldMatrix();
        await scene.whenReadyAsync();
        expect(helper._opaqueMeshesCache).toContain(frozen);

        CreateBoxVertexData({}).applyToMesh(frozen);
        const render = vi.spyOn(Mesh.prototype, "render");
        helper.getOpaqueTarget().render();
        const drawnMeshes = new Set(render.mock.calls.map(([subMesh]) => subMesh.getMesh()));
        render.mockRestore();
        expect(drawnMeshes).toContain(frozen);
        expect(helper._opaqueMeshesCache).toContain(frozen);
        expect(helper._transparentMeshesCache).not.toContain(frozen);
    });

    it("should find all the meshes without a material that got their geometry in one readiness check, when the default material is transmissive", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync(true);

        const helper = getTransmissionHelper(scene);
        scene.defaultMaterial = helper._transparentMeshesCache[0].material;
        const lateMeshes = [new Mesh("first", scene), new Mesh("second", scene), new Mesh("third", scene)];
        await scene.whenReadyAsync(true);
        for (const mesh of lateMeshes) {
            expect(helper._opaqueMeshesCache).toContain(mesh);
        }

        // A readiness check renders nothing: the capture's check finds the meshes, and the scene's ready check moves them after it.
        // The capture leaves them out, so they don't fail its check, which would stop at the first and leave the next to the next check.
        for (const mesh of lateMeshes) {
            CreateBoxVertexData({}).applyToMesh(mesh);
        }
        expect(scene.isReady(true)).toBe(true);
        for (const mesh of lateMeshes) {
            expect(helper._opaqueMeshesCache).not.toContain(mesh);
            expect(helper._transparentMeshesCache).toContain(mesh);
        }
    });

    it("should keep the refraction texture of a transmissive default material, also when the target is recreated", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const gltfMaterial = helper._transparentMeshesCache[0].material as PBRMaterial;
        const defaultMaterial = new PBRMaterial("transmissiveDefault", scene);
        defaultMaterial.subSurface.isRefractionEnabled = true;
        const refractionTexture = new RenderTargetTexture("applicationRefraction", 64, scene);
        defaultMaterial.subSurface.refractionTexture = refractionTexture;
        scene.defaultMaterial = defaultMaterial;

        const box = CreateBox("box", {}, scene);
        await scene.whenReadyAsync();
        expect(helper._transparentMeshesCache).toContain(box);
        expect(defaultMaterial.subSurface.refractionTexture).toBe(refractionTexture);

        const previousTarget = helper.getOpaqueTarget();
        helper.updateOptions({ renderSize: 256 });
        expect(helper.getOpaqueTarget()).not.toBe(previousTarget);
        expect(gltfMaterial.subSurface.refractionTexture).toBe(helper.getOpaqueTarget());
        expect(defaultMaterial.subSurface.refractionTexture).toBe(refractionTexture);
    });

    it("should rebind the capture to a default material that only meshes without a material use, when the target is recreated", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const transmissiveMesh = helper._transparentMeshesCache[0];
        const gltfMaterial = transmissiveMesh.material as PBRMaterial;
        expect(gltfMaterial.subSurface.refractionTexture).toBe(helper.getOpaqueTarget());
        scene.defaultMaterial = gltfMaterial;
        const box = CreateBox("box", {}, scene);
        await scene.whenReadyAsync();
        expect(helper._transparentMeshesCache).toContain(box);

        // The material the helper bound is now only drawn as the default material.
        transmissiveMesh.material = null;
        await scene.whenReadyAsync();
        expect(helper._transparentMeshesCache).toContain(transmissiveMesh);

        const previousTarget = helper.getOpaqueTarget();
        helper.updateOptions({ renderSize: 256 });
        expect(helper.getOpaqueTarget()).not.toBe(previousTarget);
        expect(gltfMaterial.subSurface.refractionTexture).toBe(helper.getOpaqueTarget());
    });

    it("should bind a shared OpenPBR default material once per target, not once per mesh without a material", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        helper.addMaterialImpl({ materialClass: OpenPBRMaterial, adapterClass: OpenPBRMaterialLoadingAdapter });
        const boxes = [0, 1, 2].map((i) => CreateBox(`box${i}`, {}, scene));
        await scene.whenReadyAsync();

        // The helper binds the material of a mesh, which then becomes the default material of the boxes.
        const glass = new OpenPBRMaterial("glass", scene);
        glass.transmissionWeight = 1;
        getOpaqueMesh(helper).material = glass;
        expect(glass.backgroundRefractionTexture).toBe(helper.getOpaqueTarget());
        const setter = vi.spyOn(glass, "backgroundRefractionTexture", "set");

        scene.defaultMaterial = glass;
        helper.getOpaqueTarget().render();
        for (const box of boxes) {
            expect(helper._transparentMeshesCache).toContain(box);
        }
        expect(setter).not.toHaveBeenCalled();

        helper.updateOptions({ renderSize: 256 });
        expect(setter).toHaveBeenCalledTimes(1);
        expect(glass.backgroundRefractionTexture).toBe(helper.getOpaqueTarget());
    });

    it("should move a mesh whose material is cleared in the same turn as the default material changes, and keep the other meshes", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const transmissiveMaterial = helper._transparentMeshesCache[0].material;
        const opaqueMesh = getOpaqueMesh(helper);
        // The box makes the helper classify meshes with the default material; the neighbor is opaque and follows them in the cache.
        const box = CreateBox("box", {}, scene);
        await scene.whenReadyAsync();
        const neighbor = opaqueMesh.clone("neighbor")!;
        await scene.whenReadyAsync();
        expect(helper._opaqueMeshesCache.indexOf(opaqueMesh)).toBeLessThan(helper._opaqueMeshesCache.indexOf(box));
        expect(helper._opaqueMeshesCache.indexOf(box)).toBeLessThan(helper._opaqueMeshesCache.indexOf(neighbor));
        const renderList = helper.getOpaqueTarget().renderList;

        scene.defaultMaterial = transmissiveMaterial;
        opaqueMesh.material = null;

        const count = (meshes: Mesh[], mesh: Mesh) => meshes.filter((m) => m === mesh).length;
        for (const mesh of [opaqueMesh, box]) {
            expect(count(helper._transparentMeshesCache, mesh)).toBe(1);
            expect(helper._opaqueMeshesCache).not.toContain(mesh);
        }
        expect(count(helper._opaqueMeshesCache, neighbor)).toBe(1);
        expect(helper._transparentMeshesCache).not.toContain(neighbor);
        expect(helper.getOpaqueTarget().renderList).toBe(renderList);
    });

    it("should handle merged mesh with MultiMaterial as 'mixed'", async () => {
        const gltf = buildTransmissionGltf();
        const result = await ImportMeshAsync(`data:${gltf}`, scene);

        // Wait for SetImmediate in _addMesh to execute
        await new Promise((resolve) => setTimeout(resolve, 50));

        // Get the loaded child meshes (skip root __root__ node)
        const childMeshes = result.meshes.filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
        expect(childMeshes.length).toBe(2);

        // Merge the meshes with multiMultiMaterials=true
        const merged = Mesh.MergeMeshes(childMeshes, true, true, undefined, false, true);
        expect(merged).toBeDefined();
        expect(merged!.material).toBeInstanceOf(MultiMaterial);

        // Wait for SetImmediate in _addMesh to execute for the merged mesh
        await new Promise((resolve) => setTimeout(resolve, 50));

        const helper = getTransmissionHelper(scene);
        expect(helper).toBeDefined();

        // The merged mesh should be in the opaque cache (for mixed classification)
        const opaque: any[] = helper._opaqueMeshesCache;
        expect(opaque).toContain(merged);

        // The merged mesh should NOT be in the transparent cache
        const transparent: any[] = helper._transparentMeshesCache;
        expect(transparent).not.toContain(merged);

        // The merged mesh should have translucent material indices tracked
        const translucentIndices: Map<any, Set<number>> = helper._translucentMaterialIndices;
        expect(translucentIndices.has(merged)).toBe(true);
        expect(translucentIndices.get(merged)!.size).toBeGreaterThan(0);

        // The precomputed opaque-only submesh array should exist
        const opaqueOnlySubMeshes: Map<any, any[]> = helper._opaqueOnlySubMeshes;
        expect(opaqueOnlySubMeshes.has(merged)).toBe(true);

        // The opaque-only submeshes should exclude the translucent ones
        const opaqueOnly = opaqueOnlySubMeshes.get(merged)!;
        const allSubMeshes = merged!.subMeshes;
        expect(opaqueOnly.length).toBeLessThan(allSubMeshes.length);
        expect(opaqueOnly.length).toBeGreaterThan(0);

        // Verify no translucent submesh made it into the opaque-only array
        const tlIndices = translucentIndices.get(merged)!;
        for (const sm of opaqueOnly) {
            expect(tlIndices.has(sm.materialIndex)).toBe(false);
        }
    });

    it("should reclassify mesh when material changes", async () => {
        const gltf = buildTransmissionGltf();
        const result = await ImportMeshAsync(`data:${gltf}`, scene);

        // Wait for SetImmediate
        await new Promise((resolve) => setTimeout(resolve, 50));

        const helper = getTransmissionHelper(scene);
        const transparent: any[] = helper._transparentMeshesCache;

        // Find the transparent mesh
        const transmissiveMesh = transparent[0];
        expect(transmissiveMesh).toBeDefined();

        // Change the material to a plain PBR (no transmission)
        const plainMat = new PBRMaterial("plain", scene);
        transmissiveMesh.material = plainMat;

        // The mesh should now be reclassified to opaque
        const opaque: any[] = helper._opaqueMeshesCache;
        expect(opaque).toContain(transmissiveMesh);
        expect(transparent).not.toContain(transmissiveMesh);
    });

    it("should move the instances of a mesh along with it when its material changes", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const glass = helper._transparentMeshesCache[0].material;
        const source = CreateBox("source", {}, scene);
        const instances = [source.createInstance("first"), source.createInstance("second")];
        await scene.whenReadyAsync();
        for (const instance of instances) {
            expect(helper._opaqueMeshesCache).toContain(instance);
        }

        // An instance is drawn with the material of its source, which alone notifies the change.
        source.material = glass;
        for (const instance of instances) {
            expect(helper._opaqueMeshesCache).not.toContain(instance);
            expect(helper._transparentMeshesCache).toContain(instance);
        }

        source.material = new PBRMaterial("plain", scene);
        for (const instance of instances) {
            expect(helper._transparentMeshesCache).not.toContain(instance);
            expect(helper._opaqueMeshesCache).toContain(instance);
        }
    });

    it("should draw an instance into the capture as the LOD level selected for its distance, whatever its source's material, without resetting the refresh counter", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const glass = helper._transparentMeshesCache[0].material;
        const source = CreateBox("source", {}, scene);
        source.position.z = 5;
        const lowDetail = CreateBox("lowDetail", {}, scene);
        lowDetail.material = new PBRMaterial("plain", scene);
        source.addLODLevel(50, lowDetail);
        const near = source.createInstance("near");
        near.position.z = 10;
        const distant = source.createInstance("distant");
        distant.position.z = 100;
        await scene.whenReadyAsync();
        const target = helper.getOpaqueTarget();
        const drawCaptureMeshes = () => new Set(drawCapture(target, [source, lowDetail, near, distant]).map((subMesh) => subMesh.getMesh()));

        // The near instance is drawn as its source, the distant one as the LOD level, which keeps its opaque material.
        source.material = glass;
        let drawnMeshes = drawCaptureMeshes();
        expect(drawnMeshes).not.toContain(source);
        expect(drawnMeshes).toContain(lowDetail);

        // And the other way round.
        source.material = new PBRMaterial("plain", scene);
        lowDetail.material = glass;
        drawnMeshes = drawCaptureMeshes();
        expect(drawnMeshes).toContain(source);
        expect(drawnMeshes).not.toContain(lowDetail);
    });

    it("should leave an LOD level out of the capture by the transmission of its material as it is now, which changes without a notification", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const source = CreateBox("source", {}, scene);
        source.material = new PBRMaterial("plain", scene);
        source.position.z = 100;
        const lowDetail = CreateBox("lowDetail", {}, scene);
        const lowDetailMaterial = new PBRMaterial("lowDetailMaterial", scene);
        lowDetailMaterial.subSurface.isRefractionEnabled = true;
        lowDetail.material = lowDetailMaterial;
        source.addLODLevel(50, lowDetail);
        await scene.whenReadyAsync();
        const target = helper.getOpaqueTarget();
        const drawCaptureMeshes = () => drawCapture(target, [source, lowDetail]).map((subMesh) => subMesh.getMesh());

        // The source is drawn as the LOD level for its distance.
        expect(drawCaptureMeshes()).not.toContain(lowDetail);
        lowDetailMaterial.subSurface.isRefractionEnabled = false;
        expect(drawCaptureMeshes()).toContain(lowDetail);
        lowDetailMaterial.subSurface.isRefractionEnabled = true;
        expect(drawCaptureMeshes()).not.toContain(lowDetail);
    });

    it("should leave the translucent submeshes of an LOD level removed from the scene out of the capture, as its source still draws it", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const glass = helper._transparentMeshesCache[0].material;
        const plain = new PBRMaterial("plain", scene);
        const source = CreateBox("source", {}, scene);
        source.material = plain;
        source.position.z = 100;
        const lowDetail = CreateBox("lowDetail", {}, scene);
        lowDetail.subMeshes = [];
        SubMesh.AddToMesh(0, 0, lowDetail.getTotalVertices(), 0, 18, lowDetail);
        SubMesh.AddToMesh(1, 0, lowDetail.getTotalVertices(), 18, 18, lowDetail);
        lowDetail.material = glass;
        source.addLODLevel(50, lowDetail);
        await scene.whenReadyAsync();
        // The level stays registered on its source, which draws it for its distance, but the helper no longer tracks it.
        scene.removeMesh(lowDetail);
        expect(helper._materialObservers.has(lowDetail)).toBe(false);
        const target = helper.getOpaqueTarget();
        const drawCaptureLowDetailSubMeshes = () =>
            drawCapture(target, [source, lowDetail])
                .filter((subMesh) => subMesh.getMesh() === lowDetail)
                .map((subMesh) => subMesh.materialIndex);

        expect(drawCaptureLowDetailSubMeshes()).toEqual([]);
        const mixed = new MultiMaterial("mixed", scene);
        mixed.subMaterials = [plain, glass];
        lowDetail.material = mixed;
        // The level has its own submeshes again once the target dispatched the capture: one the application adds as the target renders
        // stays on it, and is drawn in the next capture.
        let added: SubMesh | undefined;
        target.onAfterRenderObservable.addOnce(() => {
            added = SubMesh.AddToMesh(0, 0, lowDetail.getTotalVertices(), 0, 18, lowDetail);
        });
        expect(drawCaptureLowDetailSubMeshes()).toEqual([0]);
        expect(added).toBeDefined();
        expect(lowDetail.subMeshes.length).toBe(3);
        expect(lowDetail.subMeshes[2]).toBe(added);
        expect(drawCaptureLowDetailSubMeshes()).toEqual([0, 0]);
    });

    it("should find the translucent submeshes of an LOD level once per capture for all the instances drawn as it", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const glass = helper._transparentMeshesCache[0].material;
        const plain = new PBRMaterial("plain", scene);
        const source = CreateBox("source", {}, scene);
        source.material = plain;
        source.position.z = 100;
        const lowDetail = CreateBox("lowDetail", {}, scene);
        lowDetail.subMeshes = [];
        SubMesh.AddToMesh(0, 0, lowDetail.getTotalVertices(), 0, 18, lowDetail);
        SubMesh.AddToMesh(1, 0, lowDetail.getTotalVertices(), 18, 18, lowDetail);
        const mixed = new MultiMaterial("mixed", scene);
        mixed.subMaterials = [plain, glass];
        lowDetail.material = mixed;
        source.addLODLevel(50, lowDetail);
        const instances: AbstractMesh[] = [];
        for (let i = 0; i < 8; i++) {
            const instance = source.createInstance(`instance${i}`);
            instance.position.set(i, 0, 100);
            instances.push(instance);
        }
        await scene.whenReadyAsync();
        const target = helper.getOpaqueTarget();
        const isTranslucent = vi.spyOn(helper._getOrCreateAdapter(glass), "isTranslucent");
        // No instance is skipped, so no LOD selection is restored, and the selections are not iterated as each pass is dispatched.
        const unsetSelections = helper._lodSelectionsUnsetInPass;
        const iterateUnsetSelections = [vi.spyOn(unsetSelections, "entries"), vi.spyOn(unsetSelections, "forEach")];

        for (let capture = 0; capture < 2; capture++) {
            isTranslucent.mockClear();
            const drawnSubMeshes = drawCapture(target, [source, lowDetail, ...instances]).filter((subMesh) => subMesh.getMesh() === lowDetail);
            expect(drawnSubMeshes.map((subMesh) => subMesh.materialIndex)).toEqual([0]);
            expect(isTranslucent).toHaveBeenCalledTimes(1);
        }
        isTranslucent.mockRestore();
        for (const iterate of iterateUnsetSelections) {
            expect(iterate).not.toHaveBeenCalled();
            iterate.mockRestore();
        }
    });

    it("should find the translucent submeshes of an LOD level again after a selection callback, which may change its materials, and draw it only with the instances that draw some", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const source = CreateBox("source", {}, scene);
        source.material = new PBRMaterial("plain", scene);
        source.position.z = 100;
        source.isVisible = false;
        const lowDetail = CreateBox("lowDetail", {}, scene);
        const lowDetailMaterial = new PBRMaterial("lowDetailMaterial", scene);
        lowDetail.material = lowDetailMaterial;
        source.addLODLevel(50, lowDetail);
        const distant = source.createInstance("distant");
        distant.position.z = 200;
        const near = source.createInstance("near");
        near.position.z = 120;
        // The application turns the refraction of the level on for the meshes drawn as it farther than a distance.
        let refractionDistance = 250;
        source.onLODLevelSelection = (distance) => {
            lowDetailMaterial.subSurface.isRefractionEnabled = distance > refractionDistance;
        };
        await scene.whenReadyAsync();
        const target = helper.getOpaqueTarget();
        // The level is drawn once for all the instances drawn as it: the instances of each of its draws.
        const getInstancesRenderList = Mesh.prototype._getInstancesRenderList;
        const batches: string[][] = [];
        const getBatch = vi.spyOn(Mesh.prototype, "_getInstancesRenderList").mockImplementation(function (this: Mesh, subMeshId: number, isReplacementMode?: boolean) {
            const batch = getInstancesRenderList.call(this, subMeshId, isReplacementMode);
            if (this === lowDetail) {
                batches.push((batch.visibleInstances[subMeshId] ?? []).map((instance) => instance.name));
            }
            return batch;
        });
        const drawCaptureBatches = () => {
            batches.length = 0;
            drawCapture(target, [source, lowDetail, distant, near]);
            return batches.slice();
        };

        expect(drawCaptureBatches()).toEqual([["distant", "near"]]);
        // In the next frame, the hidden source, first in the render list, selects the level with its refraction off, the distant instance
        // with its refraction on, and the near one with its refraction off again: the distant one, which draws nothing, doesn't keep the
        // near one from drawing the level, and isn't drawn with it.
        refractionDistance = 150;
        (scene as any)._frameId++;
        expect(drawCaptureBatches()).toEqual([["near"]]);
        getBatch.mockRestore();
        expect(lowDetailMaterial.subSurface.isRefractionEnabled).toBe(false);
        // The scene and the other targets reuse the selection made for the distant instance in the frame.
        expect(distant._internalAbstractMeshDataInfo._currentLOD.get(scene.activeCamera!)?.[0]).toBe(lowDetail);
    });

    it("should draw all the submeshes of a mirrored instance into the capture again once the mixed material of its source is replaced", async () => {
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();

        const helper = getTransmissionHelper(scene);
        const glass = helper._transparentMeshesCache[0].material;
        const plain = new PBRMaterial("plain", scene);
        const source = CreateBox("source", {}, scene);
        source.subMeshes = [];
        SubMesh.AddToMesh(0, 0, source.getTotalVertices(), 0, 18, source);
        SubMesh.AddToMesh(1, 0, source.getTotalVertices(), 18, 18, source);
        // Mirrored, the instance is drawn by itself, with its own submeshes (see InstancedMesh._activate).
        const mirrored = source.createInstance("mirrored");
        mirrored.scaling.x = -1;
        await scene.whenReadyAsync();

        const mixed = new MultiMaterial("mixed", scene);
        mixed.subMaterials = [plain, glass];
        source.material = mixed;
        source.material = plain;
        source.computeWorldMatrix(true);
        mirrored.computeWorldMatrix(true);
        const render = vi.spyOn(Mesh.prototype, "render");
        helper.getOpaqueTarget().render();
        const drawnSubMeshes = render.mock.calls.map(([subMesh]) => subMesh).filter((subMesh) => subMesh.getMesh() === mirrored);
        render.mockRestore();
        expect(drawnSubMeshes.map((subMesh) => subMesh.materialIndex).sort()).toEqual([0, 1]);
    });

    it("should clean up tracking when merged mesh is disposed", async () => {
        const gltf = buildTransmissionGltf();
        const result = await ImportMeshAsync(`data:${gltf}`, scene);

        // Wait for SetImmediate
        await new Promise((resolve) => setTimeout(resolve, 50));

        const childMeshes = result.meshes.filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
        const merged = Mesh.MergeMeshes(childMeshes, true, true, undefined, false, true);
        expect(merged).toBeDefined();

        // Wait for SetImmediate
        await new Promise((resolve) => setTimeout(resolve, 50));

        const helper = getTransmissionHelper(scene);
        expect(helper._translucentMaterialIndices.has(merged)).toBe(true);
        expect(helper._opaqueOnlySubMeshes.has(merged)).toBe(true);

        // Dispose the merged mesh
        merged!.dispose();

        // Tracking should be cleaned up
        expect(helper._translucentMaterialIndices.has(merged)).toBe(false);
        expect(helper._opaqueOnlySubMeshes.has(merged)).toBe(false);
        expect(helper._opaqueMeshesCache).not.toContain(merged);
    });

    it("should exclude meshes filtered out by the camera layerMask from the opaque render target", async () => {
        const gltf = buildTransmissionGltf();
        await ImportMeshAsync(`data:${gltf}`, scene);

        // Wait for SetImmediate in _addMesh to execute
        await new Promise((resolve) => setTimeout(resolve, 50));

        const helper = getTransmissionHelper(scene);
        const opaqueRenderTarget = helper.getOpaqueTarget() as RenderTargetTexture;
        expect(opaqueRenderTarget).toBeTruthy();

        // The opaque cache is camera agnostic, so the layerMask check must stay enabled
        // even though a renderList is provided.
        expect(opaqueRenderTarget.forceLayerMaskCheck).toBe(true);

        const opaqueMesh = getOpaqueMesh(helper);
        expect(opaqueMesh).toBeDefined();

        const camera = scene.activeCamera!;
        const objectRenderer = (opaqueRenderTarget as any)._objectRenderer as ObjectRenderer;
        const getRenderedMeshes = () => {
            const activeMeshes = objectRenderer.getActiveMeshes();
            return activeMeshes.data.slice(0, activeMeshes.length);
        };

        // With matching masks, the opaque mesh is rendered into the refraction texture.
        camera.layerMask = 0x1;
        opaqueMesh.layerMask = 0x1;
        opaqueRenderTarget.render();
        expect(getRenderedMeshes()).toContain(opaqueMesh);

        // With disjoint masks, it must not leak into the refraction texture.
        camera.layerMask = 0x2;
        opaqueRenderTarget.render();
        expect(getRenderedMeshes()).not.toContain(opaqueMesh);
    });
});

describe("TransmissionHelper – materials added by the application", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        engine.getCaps().standardDerivatives = true;

        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, 0), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    /**
     * Gets the scene's helper, with the PBR and OpenPBR implementations registered.
     */
    function getHelper(): TransmissionHelper {
        const helper = TransmissionHelper.GetOrCreate(scene);
        helper.addMaterialImpl({ materialClass: PBRMaterial, adapterClass: PBRMaterialLoadingAdapter });
        helper.addMaterialImpl({ materialClass: OpenPBRMaterial, adapterClass: OpenPBRMaterialLoadingAdapter });
        return helper;
    }

    function createGlass(name: string): PBRMaterial {
        const glass = new PBRMaterial(name, scene);
        glass.subSurface.isRefractionEnabled = true;
        glass.subSurface.refractionIntensity = 1;
        return glass;
    }

    /**
     * Renders the helper's target and returns the meshes it drew.
     */
    function drawnMeshes(helper: TransmissionHelper): Set<AbstractMesh> {
        const render = vi.spyOn(Mesh.prototype, "render");
        (helper.getOpaqueTarget() as RenderTargetTexture).render();
        const drawn = new Set(render.mock.calls.map(([subMesh]) => subMesh.getMesh()));
        render.mockRestore();
        return drawn;
    }

    it("should bind the capture to PBR and OpenPBR materials without a glTF, and dispose a helper it created with the last of them", async () => {
        const helper = getHelper();
        expect(TransmissionHelper.GetOrCreate(scene)).toBe(helper);
        const target = helper.getOpaqueTarget() as RenderTargetTexture;
        const disposed = vi.fn();
        target.onDisposeObservable.add(disposed);

        const opaque = CreateBox("opaque", {}, scene);
        const pbrBox = CreateBox("pbr", {}, scene);
        const pbr = createGlass("pbr");
        pbrBox.material = pbr;
        const openPBRBox = CreateBox("openpbr", {}, scene);
        const openPBR = new OpenPBRMaterial("openpbr", scene);
        openPBR.transmissionWeight = 1;
        openPBRBox.material = openPBR;
        helper.addMaterial(pbr);
        helper.addMaterial(openPBR);
        expect(pbr.subSurface.refractionTexture).toBe(target);
        expect(openPBR.backgroundRefractionTexture).toBe(target);

        await scene.whenReadyAsync();
        const drawn = drawnMeshes(helper);
        expect(drawn).toContain(opaque);
        expect(drawn).not.toContain(pbrBox);
        expect(drawn).not.toContain(openPBRBox);

        pbr.dispose();
        expect(TransmissionHelper.GetOrCreate(scene)).toBe(helper);
        expect(disposed).not.toHaveBeenCalled();
        openPBR.dispose();
        expect(disposed).toHaveBeenCalledTimes(1);
        expect((scene as any)._transmissionHelper).toBeUndefined();
    });

    it("should keep the capture for an added material whose mesh is out of the scene when the last glTF container is disposed", async () => {
        const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        container.addAllToScene();
        await scene.whenReadyAsync();
        const helper = getHelper();
        expect(helper).toBe(getTransmissionHelper(scene));
        const target = helper.getOpaqueTarget() as RenderTargetTexture;
        const disposed = vi.fn();
        target.onDisposeObservable.add(disposed);

        // Built outside the scene's mesh list, to be added to it later.
        const box = CreateBox("box", {}, scene);
        scene.removeMesh(box);
        const glass = createGlass("glass");
        box.material = glass;
        helper.addMaterial(glass);
        container.dispose();
        await scene.whenReadyAsync();
        expect(getTransmissionHelper(scene)).toBe(helper);
        expect(disposed).not.toHaveBeenCalled();

        scene.addMesh(box);
        await scene.whenReadyAsync();
        expect(glass.subSurface.refractionTexture).toBe(target);
        expect(drawnMeshes(helper)).not.toContain(box);

        glass.dispose();
        expect(disposed).toHaveBeenCalledTimes(1);
        expect(getTransmissionHelper(scene)).toBeUndefined();
    });

    it("should move the meshes of an added material out of the capture and back when its transmission is turned on and off in place", async () => {
        const helper = getHelper();
        const box = CreateBox("box", {}, scene);
        const material = new PBRMaterial("material", scene);
        box.material = material;
        const instance = box.createInstance("instance");
        helper.addMaterial(material);
        await scene.whenReadyAsync();
        expect(material.subSurface.refractionTexture).toBeNull();
        // An instance is drawn by its source mesh's draw call.
        const opaqueMeshes = (helper as any)._opaqueMeshesCache as AbstractMesh[];
        expect(drawnMeshes(helper)).toContain(box);
        expect(opaqueMeshes).toContain(instance);

        material.subSurface.isRefractionEnabled = true;
        material.subSurface.refractionIntensity = 1;
        helper.addMaterial(material);
        expect(material.subSurface.refractionTexture).toBe(helper.getOpaqueTarget());
        expect(drawnMeshes(helper)).not.toContain(box);
        expect(opaqueMeshes).not.toContain(instance);

        material.subSurface.refractionIntensity = 0;
        helper.addMaterial(material);
        expect(material.subSurface.refractionTexture).toBeNull();
        expect(drawnMeshes(helper)).toContain(box);
        expect(opaqueMeshes).toContain(instance);
    });

    it("should leave the opaque submeshes of a MultiMaterial mesh in the capture once its sub-material is added", async () => {
        const helper = getHelper();
        const box = CreateBox("box", {}, scene);
        const verticesCount = box.getTotalVertices();
        new SubMesh(1, 0, verticesCount, 18, 18, box);
        box.subMeshes[0].indexCount = 18;
        const glass = new PBRMaterial("glass", scene);
        const multi = new MultiMaterial("multi", scene);
        multi.subMaterials = [new PBRMaterial("opaque", scene), glass];
        box.material = multi;
        await scene.whenReadyAsync();

        glass.subSurface.isRefractionEnabled = true;
        glass.subSurface.refractionIntensity = 1;
        helper.addMaterial(glass);
        const render = vi.spyOn(Mesh.prototype, "render");
        (helper.getOpaqueTarget() as RenderTargetTexture).render();
        const drawnSubMeshes = render.mock.calls.map(([subMesh]) => subMesh);
        render.mockRestore();
        expect(drawnSubMeshes).toHaveLength(1);
        expect(drawnSubMeshes[0].materialIndex).toBe(0);
    });

    it("should unbind a removed material and not bind it again until it is added again", async () => {
        const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        container.addAllToScene();
        await scene.whenReadyAsync();
        const helper = getHelper();
        const target = helper.getOpaqueTarget() as RenderTargetTexture;
        const disposed = vi.fn();
        target.onDisposeObservable.add(disposed);

        const box = CreateBox("box", {}, scene);
        const glass = createGlass("glass");
        box.material = glass;
        helper.addMaterial(glass);
        await scene.whenReadyAsync();
        expect(glass.subSurface.refractionTexture).toBe(target);

        helper.removeMaterial(glass);
        expect(glass.subSurface.refractionTexture).toBeNull();
        // Classified again: the helper binds the translucent materials of the meshes it classifies, but this one.
        box.material = null;
        box.material = glass;
        await scene.whenReadyAsync();
        expect(glass.subSurface.refractionTexture).toBeNull();

        helper.addMaterial(glass);
        expect(glass.subSurface.refractionTexture).toBe(target);
        helper.removeMaterial(glass);
        expect(getTransmissionHelper(scene)).toBe(helper);
        expect(disposed).not.toHaveBeenCalled();
        container.dispose();
        expect(disposed).toHaveBeenCalledTimes(1);
        expect(getTransmissionHelper(scene)).toBeUndefined();
    });

    it("should dispose a helper it created when its last added material is removed", () => {
        const helper = getHelper();
        const target = helper.getOpaqueTarget() as RenderTargetTexture;
        const glass = createGlass("glass");
        helper.addMaterial(glass);
        helper.removeMaterial(glass);
        expect(target.getInternalTexture()).toBeNull();
        expect(getTransmissionHelper(scene)).toBeUndefined();
        expect(() => helper.addMaterial(glass)).toThrow();
        // The next one is a new helper.
        expect(getHelper()).not.toBe(helper);
    });

    for (const created of ["by GetOrCreate", "explicitly"]) {
        it(`should rebind an added material out of the scene when the target is recreated, for a helper created ${created}`, () => {
            const helper = created === "explicitly" ? new TransmissionHelper({}, scene) : TransmissionHelper.GetOrCreate(scene);
            helper.addMaterialImpl({ materialClass: OpenPBRMaterial, adapterClass: OpenPBRMaterialLoadingAdapter });
            const glass = new OpenPBRMaterial("glass", scene);
            glass.transmissionWeight = 1;
            helper.addMaterial(glass);
            const previousTarget = helper.getOpaqueTarget();
            helper.updateOptions({ renderSize: 256 });
            expect(helper.getOpaqueTarget()).not.toBe(previousTarget);
            expect(glass.backgroundRefractionTexture).toBe(helper.getOpaqueTarget());

            glass.dispose();
            // An explicitly created helper is left to its owner.
            expect(getTransmissionHelper(scene)).toBe(created === "explicitly" ? helper : undefined);
        });
    }

    it("should share its helper with the glTF loader", async () => {
        const helper = getHelper();
        const glass = createGlass("glass");
        helper.addMaterial(glass);
        const container = await LoadAssetContainerAsync(`data:${buildTransmissionGltf()}`, scene);
        expect(getTransmissionHelper(scene)).toBe(helper);
        container.addAllToScene();
        await scene.whenReadyAsync();
        expect((scene.getMaterialByName("transmissive_mat") as PBRMaterial).subSurface.refractionTexture).toBe(helper.getOpaqueTarget());

        glass.dispose();
        expect(getTransmissionHelper(scene)).toBe(helper);
        container.dispose();
        expect(getTransmissionHelper(scene)).toBeUndefined();
    });

    it("should refuse a material of a class it has no implementation for", () => {
        const helper = TransmissionHelper.GetOrCreate(scene);
        const glass = createGlass("glass");
        expect(() => helper.addMaterial(glass)).toThrow(/addMaterialImpl/);
        expect(glass.subSurface.refractionTexture).toBeNull();
    });

    it("should stop at the first deferred disposal when the last material is added and removed twice while a mesh waits to be classified", async () => {
        const helper = getHelper();
        const box = CreateBox("box", {}, scene);
        const glass = createGlass("glass");
        helper.addMaterial(glass);
        helper.removeMaterial(glass);
        helper.addMaterial(glass);
        helper.removeMaterial(glass);
        for (let i = 0; i < 4; i++) {
            await nextTick();
        }
        expect(getTransmissionHelper(scene)).toBeUndefined();
        // A disposed helper neither tracks the scene's meshes again nor waits for them.
        expect((helper as any)._materialObservers.size).toBe(0);
        expect((helper as any)._pendingClassifications.size).toBe(0);
        expect(box.onMaterialChangedObservable.hasObservers()).toBe(false);
    });

    it("should not bind a removed material again when the scene's next helper classifies its mesh", async () => {
        const helper = getHelper();
        const box = CreateBox("box", {}, scene);
        const glass = createGlass("glass");
        box.material = glass;
        helper.addMaterial(glass);
        await scene.whenReadyAsync();
        helper.removeMaterial(glass);
        expect(getTransmissionHelper(scene)).toBeUndefined();
        const own = new RenderTargetTexture("own", 16, scene);
        glass.subSurface.refractionTexture = own;

        const next = getHelper();
        expect(next).not.toBe(helper);
        const other = createGlass("other");
        next.addMaterial(other);
        await scene.whenReadyAsync();
        expect(other.subSurface.refractionTexture).toBe(next.getOpaqueTarget());
        expect(glass.subSurface.refractionTexture).toBe(own);
        expect((next as any)._transparentMeshesCache).toContain(box);
    });

    it("should unbind its capture from the materials it is bound to when it is disposed, so that they can be drawn", async () => {
        const helper = new TransmissionHelper({}, scene);
        helper.addMaterialImpl({ materialClass: PBRMaterial, adapterClass: PBRMaterialLoadingAdapter });
        helper.addMaterialImpl({ materialClass: OpenPBRMaterial, adapterClass: OpenPBRMaterialLoadingAdapter });
        const openPBR = new OpenPBRMaterial("openpbr", scene);
        openPBR.transmissionWeight = 1;
        helper.addMaterial(openPBR);
        const pbr = createGlass("pbr");
        helper.addMaterial(pbr);
        // A copy shares the capture without being tracked yet.
        const copy = pbr.clone("copy");
        const target = helper.getOpaqueTarget();
        expect(openPBR.backgroundRefractionTexture).toBe(target);
        expect(copy.subSurface.refractionTexture).toBe(target);
        const own = new RenderTargetTexture("own", 16, scene);
        const appBound = createGlass("appBound");
        appBound.subSurface.refractionTexture = own;

        helper.dispose();
        expect(openPBR.backgroundRefractionTexture).toBeNull();
        expect(pbr.subSurface.refractionTexture).toBeNull();
        expect(copy.subSurface.refractionTexture).toBeNull();
        expect(appBound.subSurface.refractionTexture).toBe(own);
        const box = CreateBox("box", {}, scene);
        box.material = openPBR;
        await scene.whenReadyAsync();
        expect(openPBR.isReady(box)).toBe(true);
    });

    it("should bind the other materials to a new target when a material is disposed with its textures, so that they can be drawn", async () => {
        const helper = getHelper();
        const disposedWithTextures = createGlass("disposedWithTextures");
        const glass = createGlass("glass");
        helper.addMaterial(disposedWithTextures);
        helper.addMaterial(glass);
        const target = helper.getOpaqueTarget() as RenderTargetTexture;
        disposedWithTextures.dispose(false, true);
        expect(target.getInternalTexture()).toBeNull();

        const box = CreateBox("box", {}, scene);
        box.material = glass;
        const ready = await Promise.race([scene.whenReadyAsync().then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000))]);
        expect(ready).toBe(true);
        expect(getTransmissionHelper(scene)).toBe(helper);
        expect(helper.getOpaqueTarget()).not.toBe(target);
        expect(glass.subSurface.refractionTexture).toBe(helper.getOpaqueTarget());
    });

    it("should leave the application's PBR settings alone, and still apply the glTF defaults to the materials it loads", async () => {
        const helper = getHelper();
        const added = createGlass("added");
        const untracked = createGlass("untracked");
        const classified = createGlass("classified");
        CreateBox("box", {}, scene).material = classified;
        helper.addMaterial(added);
        helper.removeMaterial(untracked);
        await ImportMeshAsync(`data:${buildTransmissionGltf()}`, scene);
        await scene.whenReadyAsync();
        expect((helper as any)._transparentMeshesCache.some((mesh: AbstractMesh) => mesh.material === classified)).toBe(true);
        helper.removeMaterial(added);
        expect(added.enableSpecularAntiAliasing).toBe(false);
        expect(untracked.enableSpecularAntiAliasing).toBe(false);
        expect(classified.enableSpecularAntiAliasing).toBe(false);
        expect((scene.getMaterialByName("transmissive_mat") as PBRMaterial).enableSpecularAntiAliasing).toBe(true);
        expect((scene.getMaterialByName("opaque_mat") as PBRMaterial).enableSpecularAntiAliasing).toBe(true);
    });
});
