import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { AppendSceneAsync, LoadAssetContainerAsync } from "core/Loading/sceneLoader";
import { PointLight } from "core/Lights/pointLight";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type Material } from "core/Materials/material";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import "loaders/glTF/2.0/glTFLoader";
import "loaders/glTF/2.0/Extensions/KHR_lights_punctual";
import { registerGLTFExtension, unregisterGLTFExtension } from "loaders/glTF/2.0/glTFLoaderExtensionRegistry";

/**
 * Builds a glTF with one triangle that uses a named material, plus `lightCount` KHR_lights_punctual point lights.
 * @param materialName name of the glTF material
 * @param lightCount number of punctual lights in the file
 * @returns the glTF JSON
 */
function buildGltf(materialName: string, lightCount = 0): string {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const bytes = new Uint8Array(positions.buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }

    const lightNodes = Array.from({ length: lightCount }, (_, i) => ({ name: `light${i}`, extensions: { KHR_lights_punctual: { light: i } } }));

    return JSON.stringify({
        asset: { version: "2.0" },
        ...(lightCount > 0
            ? {
                  extensionsUsed: ["KHR_lights_punctual"],
                  extensions: { KHR_lights_punctual: { lights: lightNodes.map((_, i) => ({ name: `light${i}`, type: "point" })) } },
              }
            : {}),
        scene: 0,
        scenes: [{ nodes: lightNodes.map((_, i) => i + 1).concat(0) }],
        nodes: [{ mesh: 0 }, ...lightNodes],
        materials: [{ name: materialName }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", max: [1, 1, 0], min: [0, 0, 0] }],
        bufferViews: [{ buffer: 0, byteLength: bytes.length }],
        buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${btoa(binary)}` }],
    });
}

function getMaxLights(material: Material | null | undefined): number {
    expect(material).toBeTruthy();
    return (material as unknown as { maxSimultaneousLights: number }).maxSimultaneousLights;
}

describe("glTF loader maxSimultaneousLights", () => {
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

    function addLights(count: number): void {
        for (let i = 0; i < count; i++) {
            new PointLight(`sceneLight${scene.lights.length}`, Vector3.Zero(), scene);
        }
    }

    it("leaves the materials of earlier loads and of the application alone", async () => {
        addLights(2);
        await AppendSceneAsync(`data:${buildGltf("first")}`, scene);
        const first = scene.getMaterialByName("first");
        expect(getMaxLights(first)).toBe(4);

        const appMaterial = new StandardMaterial("app", scene);
        addLights(4);
        expect(scene.lights).toHaveLength(6);

        const firstDirty = vi.spyOn(first as any, "_markAllSubMeshesAsLightsDirty");
        const appDirty = vi.spyOn(appMaterial as any, "_markAllSubMeshesAsLightsDirty");

        await AppendSceneAsync(`data:${buildGltf("second")}`, scene);

        // The new asset's material gets a slot for every light in the scene.
        expect(getMaxLights(scene.getMaterialByName("second"))).toBe(6);
        expect(getMaxLights(first)).toBe(4);
        expect(appMaterial.maxSimultaneousLights).toBe(4);
        expect(firstDirty).not.toHaveBeenCalled();
        expect(appDirty).not.toHaveBeenCalled();
        // Positive control for the spies: the same dirtying path fires on a real change.
        appMaterial.maxSimultaneousLights = 5;
        expect(appDirty).toHaveBeenCalledTimes(1);
    });

    it("never lowers the value of a loaded material and does not assign it when it would not change", async () => {
        addLights(6);
        let setter: ReturnType<typeof vi.fn> | undefined;
        const onMaterialLoaded = (material: Material) => {
            (material as unknown as { maxSimultaneousLights: number }).maxSimultaneousLights = 8;
            setter = vi.spyOn(material as any, "maxSimultaneousLights", "set") as unknown as ReturnType<typeof vi.fn>;
        };

        await AppendSceneAsync(`data:${buildGltf("loaded")}`, scene, { pluginOptions: { gltf: { onMaterialLoaded } } });

        expect(getMaxLights(scene.getMaterialByName("loaded"))).toBe(8);
        expect(setter).toBeDefined();
        expect(setter).not.toHaveBeenCalled();
    });

    it("gives the loaded materials a slot for each KHR_lights_punctual light and for the scene's lights", async () => {
        addLights(2);
        const appMaterial = new StandardMaterial("app", scene);
        appMaterial.maxSimultaneousLights = 2;

        await AppendSceneAsync(`data:${buildGltf("withLights", 5)}`, scene);

        expect(scene.lights).toHaveLength(7);
        expect(getMaxLights(scene.getMaterialByName("withLights"))).toBe(7);
        // Lights added to the scene by the file reach every material in the scene, so those keep being raised.
        expect(appMaterial.maxSimultaneousLights).toBe(7);
    });

    it("counts only the imported lights left in the scene when the application removes some during an append", async () => {
        addLights(3);
        const appMaterial = new StandardMaterial("app", scene);
        appMaterial.maxSimultaneousLights = 2;
        let removed = 0;
        // The file's light nodes come before its mesh node, so its lights exist when its material loads.
        const onMaterialLoaded = () => {
            for (const light of scene.lights.filter((light) => light.name.startsWith("light")).slice(0, 4)) {
                scene.removeLight(light);
                removed++;
            }
        };

        await AppendSceneAsync(`data:${buildGltf("partial", 5)}`, scene, { pluginOptions: { gltf: { onMaterialLoaded } } });

        expect(removed).toBe(4);
        expect(scene.lights).toHaveLength(4);
        expect(getMaxLights(scene.getMaterialByName("partial"))).toBe(4);
        // The one imported light left in the scene still reaches the application's material.
        expect(appMaterial.maxSimultaneousLights).toBe(4);
    });

    it("raises the scene's materials for a light that a custom extension creates in the scene", async () => {
        addLights(2);
        const appMaterial = new StandardMaterial("app", scene);
        appMaterial.maxSimultaneousLights = 2;
        registerGLTFExtension("test_scene_light", false, (loader) => ({
            name: "test_scene_light",
            enabled: true,
            loadSceneAsync: () => {
                new PointLight("extensionLight", Vector3.Zero(), loader.babylonScene);
                return null;
            },
            dispose: () => {},
        }));

        try {
            await AppendSceneAsync(`data:${buildGltf("custom")}`, scene);
        } finally {
            unregisterGLTFExtension("test_scene_light");
        }

        expect(scene.getLightByName("extensionLight")).toBeTruthy();
        expect(scene.lights).toHaveLength(3);
        expect(getMaxLights(scene.getMaterialByName("custom"))).toBe(4);
        expect(appMaterial.maxSimultaneousLights).toBe(3);
    });

    it("raises the scene's materials only for the scene's lights when an asset container load also adds a light to the scene", async () => {
        addLights(2);
        const appMaterial = new StandardMaterial("app", scene);
        appMaterial.maxSimultaneousLights = 1;
        registerGLTFExtension("test_scene_light", false, (loader) => ({
            name: "test_scene_light",
            enabled: true,
            loadSceneAsync: () => {
                new PointLight("extensionLight", Vector3.Zero(), loader.babylonScene);
                return null;
            },
            dispose: () => {},
        }));

        let container;
        try {
            container = await LoadAssetContainerAsync(`data:${buildGltf("mixed", 5)}`, scene);
        } finally {
            unregisterGLTFExtension("test_scene_light");
        }

        expect(scene.lights).toHaveLength(3);
        expect(container.lights).toHaveLength(5);
        // The container's material gets the 3 scene lights plus its own 5; the scene's materials only see the 3 scene lights.
        expect(getMaxLights(container.materials.find((material) => material.name === "mixed"))).toBe(8);
        expect(appMaterial.maxSimultaneousLights).toBe(3);

        container.dispose();
    });

    it("counts the file's punctual lights for an asset container and leaves the scene's materials alone", async () => {
        addLights(3);
        const appMaterial = new StandardMaterial("app", scene);
        appMaterial.maxSimultaneousLights = 1;
        const appDirty = vi.spyOn(appMaterial as any, "_markAllSubMeshesAsLightsDirty");

        const container = await LoadAssetContainerAsync(`data:${buildGltf("contained", 5)}`, scene);

        expect(container.lights).toHaveLength(5);
        expect(scene.lights).toHaveLength(3);
        const contained = container.materials.find((material) => material.name === "contained");
        // 3 scene lights plus the 5 lights the container brings once it is added to the scene.
        expect(getMaxLights(contained)).toBe(8);
        expect(appMaterial.maxSimultaneousLights).toBe(1);
        expect(appDirty).not.toHaveBeenCalled();

        container.dispose();
    });
});
