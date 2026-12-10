import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ClusteredLightContainer } from "core/Lights/Clustered/clusteredLightContainer";
import { type Light } from "core/Lights/light";
import { PointLight } from "core/Lights/pointLight";
import { RectAreaLight } from "core/Lights/rectAreaLight";
import { Effect } from "core/Materials/effect";
import { type Material } from "core/Materials/material";
import { LightBlock } from "core/Materials/Node/Blocks/Dual/lightBlock";
import { FragmentOutputBlock } from "core/Materials/Node/Blocks/Fragment/fragmentOutputBlock";
import { InputBlock } from "core/Materials/Node/Blocks/Input/inputBlock";
import { TransformBlock } from "core/Materials/Node/Blocks/transformBlock";
import { VertexOutputBlock } from "core/Materials/Node/Blocks/Vertex/vertexOutputBlock";
import { NodeMaterialSystemValues } from "core/Materials/Node/Enums/nodeMaterialSystemValues";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Logger } from "core/Misc/logger";
import { Tools } from "core/Misc/tools.pure";
import { Scene } from "core/scene";

import "core/Lights/Clustered/clusteredLightingSceneComponent";

describe("Area light LTC textures", () => {
    let engine: NullEngine;
    let scene: Scene;
    let resolveLTC: (data: ArrayBuffer) => void;
    let rejectLTC: (error: Error) => void;

    beforeEach(() => {
        // Hold the LTC table back until the test resolves or rejects it.
        vi.spyOn(Tools, "LoadFileAsync").mockImplementation(
            async () =>
                await new Promise<any>((resolve, reject) => {
                    resolveLTC = resolve;
                    rejectLTC = reject;
                })
        );
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    const isReady = (material: Material, mesh: Mesh) => material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);

    /**
     * Waits until a condition holds, failing the test after a deadline.
     * @param condition the condition to wait for
     * @param description what is waited for, for the failure message
     */
    const waitForAsync = async (condition: () => boolean, description: string) => {
        const deadline = performance.now() + 5000;
        while (!condition()) {
            if (performance.now() > deadline) {
                throw new Error(`Timed out waiting until ${description}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 1));
        }
    };

    /**
     * Creates a plane lit by a rect area light, and lets the material compile its effect for it while the LTC table
     * is still loading. Then creates a second plane with the same material, whose effect is ready at once.
     * @param material the material of the planes
     * @returns the second plane
     */
    const createPlanesWithCompiledEffectAsync = async (material: Material) => {
        new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
        const first = CreatePlane("first", {}, scene);
        first.material = material;
        await waitForAsync(() => {
            expect(isReady(material, first)).toBe(false);
            return !!first.subMeshes[0].effect?.isReady();
        }, "the effect of the first plane is compiled");

        const second = CreatePlane("second", {}, scene);
        second.material = material;
        return second;
    };

    describe.each([
        { name: "PBRMaterial", createMaterial: (scene: Scene): Material => new PBRMaterial("material", scene) },
        { name: "OpenPBRMaterial", createMaterial: (scene: Scene): Material => new OpenPBRMaterial("material", scene) },
    ])("$name readiness", ({ createMaterial }) => {
        // NullEngine never marks raw textures ready, so these tests only check the material while the table is pending or failed.
        it("is not ready before the LTC table is uploaded, even when its effect is ready at once", async () => {
            const material = createMaterial(scene);
            const second = await createPlanesWithCompiledEffectAsync(material);

            expect(isReady(material, second)).toBe(false);
        });

        it("stays not ready and logs an error when the LTC table fails to load", async () => {
            const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});
            const material = createMaterial(scene);
            const second = await createPlanesWithCompiledEffectAsync(material);

            rejectLTC(new Error("unreachable"));
            await waitForAsync(() => error.mock.calls.some(([message]) => String(message).includes("LTC")), "the failure is logged");
            expect(isReady(material, second)).toBe(false);
        });

        it("doesn't prepare its defines again while it waits for the LTC table", () => {
            const material = createMaterial(scene);
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            const prepareDefines = vi.spyOn(material as any, "_prepareDefines");

            // The first check prepares the defines, which then still apply.
            expect(isReady(material, plane)).toBe(false);
            const preparations = prepareDefines.mock.calls.length;
            expect(preparations).toBeGreaterThan(0);
            for (let poll = 0; poll < 5; poll++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(false);
            }
            expect(prepareDefines).toHaveBeenCalledTimes(preparations);
        });
    });

    describe.each([
        {
            name: "PBRMaterial",
            change: "turning it unlit",
            createMaterial: (scene: Scene): Material => new PBRMaterial("material", scene),
            turnOffLighting: (material: Material) => ((material as PBRMaterial).unlit = true),
        },
        {
            name: "OpenPBRMaterial",
            change: "disabling its lighting",
            createMaterial: (scene: Scene): Material => new OpenPBRMaterial("material", scene),
            turnOffLighting: (material: Material) => ((material as OpenPBRMaterial).disableLighting = true),
        },
    ])("$name shader hot swapping", ({ change, createMaterial, turnOffLighting }) => {
        it(`keeps waiting for the LTC table after ${change}, while the lit effect still draws`, async () => {
            const material = createMaterial(scene);
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => {
                expect(isReady(material, plane)).toBe(false);
                return !!plane.subMeshes[0].effect?.isReady();
            }, "the lit effect is compiled");
            const litEffect = plane.subMeshes[0].effect!;

            // Hold back the compilation of the effect that replaces the lit one, as well as the LTC table.
            const effectIsReady = Effect.prototype.isReady;
            const isEffectReady = vi.spyOn(Effect.prototype, "isReady").mockImplementation(function (this: Effect) {
                return this === litEffect && effectIsReady.call(this);
            });
            turnOffLighting(material);
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(false);
                // Shader hot swapping keeps the lit effect, which would draw without the table.
                expect(plane.subMeshes[0].effect).toBe(litEffect);
            }

            // The replacement uses no lights, so once it compiles the material is ready without the table.
            isEffectReady.mockRestore();
            await waitForAsync(() => isReady(material, plane), "the material is ready with the replacement effect");
            expect(plane.subMeshes[0].effect).not.toBe(litEffect);
        });
    });

    /**
     * Creates a node material that lights its color with a light block.
     * @param light the light to bind to the light block, if any
     * @returns the node material, once built
     */
    const createLitNodeMaterialAsync = async (light?: Light) => {
        const material = new NodeMaterial("material", scene);
        const lighting = new LightBlock("lighting");
        if (light) {
            lighting.light = light;
        }
        const position = new InputBlock("position");
        position.setAsAttribute("position");
        const normal = new InputBlock("normal");
        normal.setAsAttribute("normal");
        const world = new InputBlock("world");
        world.setAsSystemValue(NodeMaterialSystemValues.World);
        const viewProjection = new InputBlock("viewProjection");
        viewProjection.setAsSystemValue(NodeMaterialSystemValues.ViewProjection);
        const worldPosition = new TransformBlock("world position");
        position.output.connectTo(worldPosition.vector);
        world.output.connectTo(worldPosition.transform);
        worldPosition.output.connectTo(lighting.worldPosition);
        const worldNormal = new TransformBlock("world normal");
        normal.output.connectTo(worldNormal.vector);
        world.output.connectTo(worldNormal.transform);
        worldNormal.output.connectTo(lighting.worldNormal);
        const clipPosition = new TransformBlock("clip position");
        worldPosition.output.connectTo(clipPosition.vector);
        viewProjection.output.connectTo(clipPosition.transform);
        const vertexOutput = new VertexOutputBlock("vertex output");
        clipPosition.output.connectTo(vertexOutput.vector);
        const fragmentOutput = new FragmentOutputBlock("fragment output");
        lighting.diffuseOutput.connectTo(fragmentOutput.rgb);
        material.addOutputNode(vertexOutput);
        material.addOutputNode(fragmentOutput);
        const built = new Promise<void>((resolve, reject) => {
            material.onBuildObservable.addOnce(() => resolve());
            material.onBuildErrorObservable.addOnce((error) => reject(new Error(error)));
        });
        material.build();
        await built;
        return material;
    };

    describe.each([
        { name: "PBRMaterial", createMaterialAsync: async (scene: Scene): Promise<Material> => await Promise.resolve(new PBRMaterial("material", scene)) },
        { name: "StandardMaterial", createMaterialAsync: async (scene: Scene): Promise<Material> => await Promise.resolve(new StandardMaterial("material", scene)) },
        { name: "NodeMaterial", createMaterialAsync: async (): Promise<Material> => await createLitNodeMaterialAsync() },
    ])("$name lights outside the shader", ({ createMaterialAsync }) => {
        it("doesn't wait for an area light past maxSimultaneousLights", async () => {
            // A clustered light container turns on the light check of the material. NullEngine doesn't support it, so
            // report the capabilities it needs.
            Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24 });
            vi.spyOn(engine, "version", "get").mockReturnValue(2);
            const container = new ClusteredLightContainer("cluster", [], scene);
            expect(container.isSupported).toBe(true);
            // NullEngine never readies the container's proxy mesh. The test is about the area light, so take the container as ready.
            vi.spyOn(container, "_isReady").mockReturnValue(true);
            // Sort the container first, so the only light slot holds it and the area light is left out of the shader.
            container.renderPriority = 1;
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);

            const material = await createMaterialAsync(scene);
            (material as Material & { maxSimultaneousLights: number }).maxSimultaneousLights = 1;
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => isReady(material, plane), "the material is ready");
            expect(plane.lightSources.length).toBe(2);
            expect(plane.lightSources[0]).toBe(container);
        });
    });

    describe("PBRMaterial unlit", () => {
        it("doesn't wait for an area light when it is unlit", async () => {
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const material = new PBRMaterial("material", scene);
            material.unlit = true;
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => isReady(material, plane), "the material is ready");
            // The light is in the light slots, but the unlit shader doesn't use it.
            expect(plane.lightSources.length).toBe(1);
        });
    });

    describe("NodeMaterial bound light", () => {
        it("waits for an area light bound to a light block, even past maxSimultaneousLights", async () => {
            // Sort the point light first, so the only light slot holds it and not the area light the block is bound to.
            const pointLight = new PointLight("point", new Vector3(0, 1, 0), scene);
            pointLight.renderPriority = 1;
            const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const material = await createLitNodeMaterialAsync(areaLight);
            material.maxSimultaneousLights = 1;
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;

            for (let check = 0; check < 20; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(false);
                await new Promise((resolve) => setTimeout(resolve, 1));
            }
            expect(plane.lightSources[0]).toBe(pointLight);
            // The area light's table is the only thing the material waits for.
            vi.spyOn(areaLight, "_isReady").mockReturnValue(true);
            await waitForAsync(() => isReady(material, plane), "the material is ready");
        });
    });

    describe("lifetime", () => {
        const ltcTable = () => new Uint16Array(64 * 64 * 8).fill(1).buffer;

        /**
         * Creates a rect area light, which creates the scene's LTC textures and requests their table.
         * @returns the LTC textures of the scene
         */
        const createLTCTextures = () => {
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const { LTC1, LTC2 } = scene._ltcTextures!;
            return [LTC1, LTC2];
        };

        it("disposes the LTC textures with the scene after their table loads", async () => {
            const textures = createLTCTextures();
            const update = vi.spyOn(engine, "updateRawTexture");
            resolveLTC(ltcTable());
            await waitForAsync(() => update.mock.calls.length === 2, "the LTC textures are uploaded");

            scene.dispose();
            expect(textures.map((texture) => texture.getInternalTexture())).toEqual([null, null]);
        });

        it("disposes the LTC textures with the scene when their table fails to load", async () => {
            const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});
            const textures = createLTCTextures();
            rejectLTC(new Error("unreachable"));
            await waitForAsync(() => error.mock.calls.length > 0, "the failure is logged");

            scene.dispose();
            expect(textures.map((texture) => texture.getInternalTexture())).toEqual([null, null]);
        });

        it("disposes the LTC textures and skips the upload when the scene is disposed before their table arrives", async () => {
            const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});
            const textures = createLTCTextures();
            const update = vi.spyOn(engine, "updateRawTexture");

            scene.dispose();
            expect(textures.map((texture) => texture.getInternalTexture())).toEqual([null, null]);

            resolveLTC(ltcTable());
            // Let the decoding and the upload that would follow it run.
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(update).not.toHaveBeenCalled();
            expect(error).not.toHaveBeenCalled();
        });
    });
});
