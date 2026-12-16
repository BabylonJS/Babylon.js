import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { ShaderStore } from "core/Engines/shaderStore";
import { ClusteredLightContainer } from "core/Lights/Clustered/clusteredLightContainer";
import { DirectionalLight } from "core/Lights/directionalLight";
import { type Light } from "core/Lights/light";
import { PointLight } from "core/Lights/pointLight";
import { RectAreaLight } from "core/Lights/rectAreaLight";
import { Effect } from "core/Materials/effect";
import { type Material } from "core/Materials/material";
import { AreLightsReady } from "core/Materials/materialHelper.functions";
import { LightBlock } from "core/Materials/Node/Blocks/Dual/lightBlock";
import { PBRMetallicRoughnessBlock } from "core/Materials/Node/Blocks/PBR/pbrMetallicRoughnessBlock";
import { ReflectionBlock } from "core/Materials/Node/Blocks/PBR/reflectionBlock";
import { FragmentOutputBlock } from "core/Materials/Node/Blocks/Fragment/fragmentOutputBlock";
import { InputBlock } from "core/Materials/Node/Blocks/Input/inputBlock";
import { TransformBlock } from "core/Materials/Node/Blocks/transformBlock";
import { VertexOutputBlock } from "core/Materials/Node/Blocks/Vertex/vertexOutputBlock";
import { NodeMaterialSystemValues } from "core/Materials/Node/Enums/nodeMaterialSystemValues";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { Vector3 } from "core/Maths/math.vector";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Logger } from "core/Misc/logger";
import { Tools } from "core/Misc/tools.pure";
import { Scene } from "core/scene";

import "core/Lights/Clustered/clusteredLightingSceneComponent";
// Serializing a node material serializes its image processing configuration, whose color curves register a side effect
import "core/Materials/colorCurves";
// The WGSL includes in which the light block and the PBR block declare the LTC textures
import "core/ShadersWGSL/ShadersInclude/lightsFragmentFunctions";
import "core/ShadersWGSL/ShadersInclude/pbrDirectLightingSetupFunctions";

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
     * NullEngine never marks raw textures ready. Mark them ready when their data is uploaded, as the other engines do.
     */
    const readyRawTexturesOnUpdate = () => {
        vi.spyOn(engine, "updateRawTexture").mockImplementation((texture, ...args) => {
            NullEngine.prototype.updateRawTexture.call(engine, texture, ...args);
            if (texture) {
                texture.isReady = true;
            }
        });
    };

    /**
     * Fails if a promise doesn't settle within a deadline.
     * @param promise the promise
     * @param description what is waited for, for the failure message
     * @returns the promise's value
     */
    const withTimeoutAsync = async <T>(promise: Promise<T>, description: string): Promise<T> => {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                promise,
                new Promise<never>((_, reject) => (timeout = setTimeout(() => reject(new Error(`Timed out waiting until ${description}`)), 5000))),
            ]);
        } finally {
            clearTimeout(timeout);
        }
    };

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
        // NullEngine never marks raw textures ready, so these tests mark them ready on upload where they need it.
        it("is not ready before the LTC table is uploaded, even when its effect is ready at once", async () => {
            const material = createMaterial(scene);
            const second = await createPlanesWithCompiledEffectAsync(material);

            expect(isReady(material, second)).toBe(false);
        });

        it("logs an error and becomes ready with a stand-in table when the LTC table fails to load", async () => {
            const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});
            const material = createMaterial(scene);
            const second = await createPlanesWithCompiledEffectAsync(material);
            readyRawTexturesOnUpdate();

            rejectLTC(new Error("unreachable"));
            await waitForAsync(() => error.mock.calls.some(([message]) => String(message).includes("LTC")), "the failure is logged");
            await waitForAsync(() => isReady(material, second), "the material is ready");
            // The stand-in table has identity inverse matrices and zero Fresnel terms, so area lights add no specular.
            const [ltc1, ltc2] = [scene._ltcTextures!.LTC1, scene._ltcTextures!.LTC2].map((texture) => texture.getInternalTexture()!._bufferView as Uint16Array);
            expect(Array.from(ltc1.subarray(0, 8))).toEqual([0x3c00, 0, 0, 0x3c00, 0x3c00, 0, 0, 0x3c00]);
            expect(ltc2.every((value) => value === 0)).toBe(true);
            await expect(withTimeoutAsync(scene.whenReadyAsync(), "the scene is ready")).resolves.toBeUndefined();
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

    /**
     * Holds back the compilation of every effect but one, as if the effects that replace it were still compiling.
     * @param effect the effect that stays ready
     * @returns the spy to restore to let the other effects compile
     */
    const holdEffectsOtherThan = (effect: Effect) => {
        const effectIsReady = Effect.prototype.isReady;
        return vi.spyOn(Effect.prototype, "isReady").mockImplementation(function (this: Effect) {
            return this === effect && effectIsReady.call(this);
        });
    };

    describe("PBRMaterial shader hot swapping", () => {
        it("keeps waiting for the LTC table after turning it unlit, while the lit effect still draws", async () => {
            const material = new PBRMaterial("material", scene);
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => {
                expect(isReady(material, plane)).toBe(false);
                return !!plane.subMeshes[0].effect?.isReady();
            }, "the lit effect is compiled");
            const litEffect = plane.subMeshes[0].effect!;

            // Hold back the compilation of the effect that replaces the lit one, as well as the LTC table.
            const heldEffects = holdEffectsOtherThan(litEffect);
            material.unlit = true;
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(false);
                // Shader hot swapping keeps the lit effect, which would draw without the table.
                expect(plane.subMeshes[0].effect).toBe(litEffect);
            }

            // The replacement uses no lights, so once it compiles the material is ready without the table.
            heldEffects.mockRestore();
            await waitForAsync(() => isReady(material, plane), "the material is ready with the replacement effect");
            expect(plane.subMeshes[0].effect).not.toBe(litEffect);
        });
    });

    describe.each([
        { name: "PBRMaterial", createMaterial: (scene: Scene) => new PBRMaterial("material", scene) },
        { name: "OpenPBRMaterial", createMaterial: (scene: Scene) => new OpenPBRMaterial("material", scene) },
    ])("$name shader hot swapping across light slot changes", ({ createMaterial }) => {
        /**
         * Lights a plane with a point light in light slot 0 and a rect area light in slot 1.
         * @param maxSimultaneousLights the light cap of the material
         * @returns the material, the plane and the point light
         */
        const createPlaneLitByTwoLights = (maxSimultaneousLights: number) => {
            const pointLight = new PointLight("point", new Vector3(0, 1, 0), scene);
            pointLight.renderPriority = 1;
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const material = createMaterial(scene);
            material.maxSimultaneousLights = maxSimultaneousLights;
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            return { material, plane, pointLight };
        };

        it.each([
            { change: "lowering maxSimultaneousLights below the area light's slot", apply: (material: PBRMaterial | OpenPBRMaterial) => (material.maxSimultaneousLights = 1) },
            { change: "turning off the lights of the scene", apply: () => (scene.lightsEnabled = false) },
            { change: "disabling the lighting of the material", apply: (material: PBRMaterial | OpenPBRMaterial) => (material.disableLighting = true) },
        ])("doesn't keep drawing with the two-light effect after $change, since its area light slot would not be bound", async ({ apply }) => {
            const { material, plane, pointLight } = createPlaneLitByTwoLights(2);
            await waitForAsync(() => {
                expect(isReady(material, plane)).toBe(false);
                return !!plane.subMeshes[0].effect?.isReady();
            }, "the two-light effect is compiled");
            const twoLightEffect = plane.subMeshes[0].effect!;
            expect(plane.lightSources[0]).toBe(pointLight);
            expect(twoLightEffect.defines).toContain("#define AREALIGHT1\n");

            const heldEffects = holdEffectsOtherThan(twoLightEffect);
            apply(material);
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                // The two-light effect would sample the area light's slot, which is no longer bound, without the table.
                expect(isReady(material, plane)).toBe(false);
                expect(plane.subMeshes[0].effect).not.toBe(twoLightEffect);
            }

            // The replacement has no area light, so once it compiles the material is ready without the table.
            heldEffects.mockRestore();
            await waitForAsync(() => isReady(material, plane), "the material is ready with the replacement effect");
            // AREALIGHTUSED stays defined once set, but the area light no longer has a slot.
            expect(plane.subMeshes[0].effect!.defines).not.toContain("#define LIGHT1\n");
        });

        it("keeps drawing with the one-light effect after raising maxSimultaneousLights, without waiting for the area light it doesn't use", async () => {
            const { material, plane } = createPlaneLitByTwoLights(2);
            await waitForAsync(() => {
                expect(isReady(material, plane)).toBe(false);
                return !!plane.subMeshes[0].effect?.isReady();
            }, "the two-light effect is compiled");
            material.maxSimultaneousLights = 1;
            await waitForAsync(() => {
                scene.incrementRenderId();
                return isReady(material, plane);
            }, "the material is ready with the one-light effect");
            const oneLightEffect = plane.subMeshes[0].effect!;
            expect(oneLightEffect.defines).not.toContain("#define LIGHT1\n");
            expect(oneLightEffect.defines).not.toContain("#define AREALIGHTUSED\n");

            const heldEffects = holdEffectsOtherThan(oneLightEffect);
            material.maxSimultaneousLights = 2;
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(true);
                expect(plane.subMeshes[0].effect).toBe(oneLightEffect);
            }

            // The replacement adds the area light, so once it compiles the material waits for the table.
            heldEffects.mockRestore();
            await waitForAsync(() => {
                scene.incrementRenderId();
                isReady(material, plane);
                return plane.subMeshes[0].effect !== oneLightEffect;
            }, "the replacement effect is set");
            expect(plane.subMeshes[0].effect!.defines).toContain("#define AREALIGHT1\n");
            scene.incrementRenderId();
            expect(isReady(material, plane)).toBe(false);
        });

        it("doesn't draw with the area-only effect once a point light takes its area light slot, after a layer mask change", async () => {
            // The point light comes first in the light slots, but only lights meshes on a layer the plane isn't on yet.
            const pointLight = new PointLight("point", new Vector3(0, 1, 0), scene);
            pointLight.renderPriority = 1;
            pointLight.includeOnlyWithLayerMask = 0x10000000;
            const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const material = createMaterial(scene);
            material.maxSimultaneousLights = 2;
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => {
                expect(isReady(material, plane)).toBe(false);
                return !!plane.subMeshes[0].effect?.isReady();
            }, "the area-only effect is compiled");
            const areaOnlyEffect = plane.subMeshes[0].effect!;
            expect(areaOnlyEffect.defines).toContain("#define AREALIGHT0\n");
            expect(areaOnlyEffect.defines).not.toContain("#define LIGHT1\n");

            // Both slots of the two-light cap stay bound, so shader hot swapping keeps the area-only effect, but slot 0 now holds the
            // point light, which doesn't bind the LTC textures the effect samples there.
            const heldEffects = holdEffectsOtherThan(areaOnlyEffect);
            plane.layerMask |= 0x10000000;
            expect(plane.lightSources).toEqual([pointLight, areaLight]);
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(false);
                expect(plane.subMeshes[0].effect).toBe(areaOnlyEffect);
            }

            // The replacement has the area light in slot 1, and still waits for the table.
            heldEffects.mockRestore();
            await waitForAsync(() => {
                scene.incrementRenderId();
                isReady(material, plane);
                return plane.subMeshes[0].effect !== areaOnlyEffect;
            }, "the replacement effect is set");
            expect(plane.subMeshes[0].effect!.defines).toContain("#define POINTLIGHT0\n");
            expect(plane.subMeshes[0].effect!.defines).toContain("#define AREALIGHT1\n");
            scene.incrementRenderId();
            expect(isReady(material, plane)).toBe(false);
        });

        it("checks the light that takes a clustered light container's slot in the kept effect, after a layer mask change", async () => {
            // As in the test of the light cap with a clustered light container, which NullEngine supports once it reports the caps.
            Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24 });
            vi.spyOn(engine, "version", "get").mockReturnValue(2);
            const pointLight = new PointLight("point", new Vector3(0, 1, 0), scene);
            pointLight.renderPriority = 1;
            pointLight.includeOnlyWithLayerMask = 0x10000000;
            const container = new ClusteredLightContainer("cluster", [new PointLight("clustered", new Vector3(0, -1, 0), scene)], scene);
            expect(container.isSupported).toBe(true);
            // NullEngine never readies the container's proxy mesh: take the container as ready.
            vi.spyOn(container, "_isReady").mockReturnValue(true);
            const material = createMaterial(scene);
            material.maxSimultaneousLights = 2;
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => {
                scene.incrementRenderId();
                return isReady(material, plane);
            }, "the material is ready with the container-only effect");
            const containerEffect = plane.subMeshes[0].effect!;
            expect(containerEffect.defines).toContain("#define CLUSTLIGHT0\n");
            expect(containerEffect.defines).toMatch(/#define CLUSTLIGHT_BATCH [1-9]/);

            // The point light takes slot 0 of the kept effect, where the PBR shader samples the container's batches, which only the
            // container binds. The OpenPBR shader doesn't sample them.
            const heldEffects = holdEffectsOtherThan(containerEffect);
            plane.layerMask |= 0x10000000;
            expect(plane.lightSources).toEqual([pointLight, container]);
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(material instanceof OpenPBRMaterial);
                expect(plane.subMeshes[0].effect).toBe(containerEffect);
            }
            heldEffects.mockRestore();
        });

        /**
         * Lights a plane with three lights, in light slots 0, 1 and 2 in creation order, and waits for its effect to compile.
         * @param lastLight creates the light in slot 2
         * @returns the material, the plane and the compiled effect
         */
        const createPlaneLitByThreeLightsAsync = async (lastLight: () => Light) => {
            const first = new PointLight("first", new Vector3(0, 1, 0), scene);
            first.renderPriority = 2;
            const second = new PointLight("second", new Vector3(0, -1, 0), scene);
            second.renderPriority = 1;
            const third = lastLight();
            const material = createMaterial(scene);
            material.maxSimultaneousLights = 3;
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => {
                scene.incrementRenderId();
                isReady(material, plane);
                return !!plane.subMeshes[0].effect?.isReady();
            }, "the three-light effect is compiled");
            expect(plane.lightSources).toEqual([first, second, third]);
            const effect = plane.subMeshes[0].effect!;
            // Drop the middle light slot, as the shader fallback HandleFallbacksForShadows adds for LIGHT1 does.
            expect(effect.defines).toContain("#define LIGHT1\n");
            effect.defines = effect.defines.replace("#define LIGHT1\n", "");
            return { material, plane, effect };
        };

        it("checks the light past a slot that a shader fallback dropped from the kept effect", async () => {
            const { material, plane, effect } = await createPlaneLitByThreeLightsAsync(() => new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene));
            expect(effect.defines).toContain("#define AREALIGHT2\n");

            // Raising the cap changes the defines but keeps all three slots bound, so shader hot swapping keeps the effect.
            const heldEffects = holdEffectsOtherThan(effect);
            material.maxSimultaneousLights = 4;
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                // The area light in slot 2 still has no table.
                expect(isReady(material, plane)).toBe(false);
                expect(plane.subMeshes[0].effect).toBe(effect);
            }
            heldEffects.mockRestore();
        });

        it("doesn't keep drawing with an effect whose last light slot is no longer bound, after a shader fallback dropped a slot before it", async () => {
            const { material, plane, effect } = await createPlaneLitByThreeLightsAsync(() => new PointLight("third", new Vector3(1, 0, 0), scene));
            scene.incrementRenderId();
            expect(isReady(material, plane)).toBe(true);

            const heldEffects = holdEffectsOtherThan(effect);
            material.maxSimultaneousLights = 2;
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                // The effect still has slot 2, which only two bound lights would leave unbound.
                expect(isReady(material, plane)).toBe(false);
                expect(plane.subMeshes[0].effect).not.toBe(effect);
            }
            heldEffects.mockRestore();
        });
    });

    /**
     * Creates a node material that lights its color with a light block, or with a PBR block.
     * @param options how to light the color
     * @param options.light the light to bind to the lighting block, if any
     * @param options.lighting the output the color comes from: the diffuse or specular output of a light block, or the lighting
     * output of a lit or unlit PBR block. The diffuse output of a light block by default.
     * @param options.reflection the optional reflection block to connect to PBR lighting
     * @returns the node material, once built
     */
    const createLitNodeMaterialAsync = async ({
        light,
        lighting = "diffuse",
        reflection,
    }: { light?: Light; lighting?: "diffuse" | "specular" | "pbr" | "unlit pbr"; reflection?: ReflectionBlock } = {}) => {
        const material = new NodeMaterial("material", scene);
        const block = lighting === "pbr" || lighting === "unlit pbr" ? new PBRMetallicRoughnessBlock("lighting") : new LightBlock("lighting");
        if (light) {
            block.light = light;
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
        worldPosition.output.connectTo(block.worldPosition);
        const worldNormal = new TransformBlock("world normal");
        normal.output.connectTo(worldNormal.vector);
        world.output.connectTo(worldNormal.transform);
        worldNormal.output.connectTo(block.worldNormal);
        if (block instanceof LightBlock) {
            // The view depth of the fragments, which the clustered lighting reads, comes from the view matrix (the PBR block connects
            // it when it configures itself).
            const view = new InputBlock("view");
            view.setAsSystemValue(NodeMaterialSystemValues.View);
            view.output.connectTo(block.view);
        }
        const clipPosition = new TransformBlock("clip position");
        worldPosition.output.connectTo(clipPosition.vector);
        viewProjection.output.connectTo(clipPosition.transform);
        const vertexOutput = new VertexOutputBlock("vertex output");
        clipPosition.output.connectTo(vertexOutput.vector);
        const fragmentOutput = new FragmentOutputBlock("fragment output");
        if (block instanceof PBRMetallicRoughnessBlock) {
            block.unlit = lighting === "unlit pbr";
            const metallic = new InputBlock("metallic");
            metallic.value = 0;
            metallic.output.connectTo(block.metallic);
            const roughness = new InputBlock("roughness");
            roughness.value = 0.5;
            roughness.output.connectTo(block.roughness);
            reflection?.reflection.connectTo(block.reflection);
            block.lighting.connectTo(fragmentOutput.rgb);
        } else if (lighting === "specular") {
            block.specularOutput.connectTo(fragmentOutput.rgb);
        } else {
            block.diffuseOutput.connectTo(fragmentOutput.rgb);
        }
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

    it.each([true, false])("does not charge a NodeMaterial's explicit reflection texture twice (textureLOD: %s)", async (textureLOD) => {
        engine.getCaps().textureLOD = textureLOD;
        readyRawTexturesOnUpdate();
        const reflection = new ReflectionBlock("reflection");
        reflection.texture = new Texture(null, scene);
        vi.spyOn(reflection.texture, "isReadyOrNotBlocking").mockReturnValue(true);
        const material = await createLitNodeMaterialAsync({ lighting: "pbr", reflection });
        new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
        resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
        const plane = CreatePlane("plane", {}, scene);
        plane.material = material;

        await waitForAsync(() => isReady(material, plane), "the material is ready");
        engine.getCaps().maxTexturesImageUnits = 4;
        material.markAsDirty(Constants.MATERIAL_LightDirtyFlag);
        scene.incrementRenderId();
        await waitForAsync(() => isReady(material, plane), "the four samplers still fit");

        expect(plane.subMeshes[0].effect!.defines).toContain("#define REFLECTION\n");
        expect(plane.subMeshes[0].effect!.defines).toContain("#define ENVIRONMENTBRDF\n");
        expect(plane.subMeshes[0].effect!.defines).toContain("#define AREALIGHT0\n");

        reflection.texture = null;
        engine.getCaps().maxTexturesImageUnits = 3;
        material.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
        scene.incrementRenderId();
        await waitForAsync(() => isReady(material, plane), "the remaining samplers still fit");

        expect(plane.subMeshes[0].effect!.defines).not.toContain("#define REFLECTION\n");
        expect(plane.subMeshes[0].effect!.defines).toContain("#define AREALIGHT0\n");
    });

    describe.each([
        { name: "PBRMaterial", createMaterialAsync: async (scene: Scene): Promise<Material> => await Promise.resolve(new PBRMaterial("material", scene)) },
        { name: "StandardMaterial", createMaterialAsync: async (scene: Scene): Promise<Material> => await Promise.resolve(new StandardMaterial("material", scene)) },
        { name: "NodeMaterial", createMaterialAsync: async (): Promise<Material> => await createLitNodeMaterialAsync() },
    ])("$name lights outside the shader", ({ createMaterialAsync }) => {
        it.each([
            { budget: "light count", maxLights: 1, textureUnits: 16 },
            { budget: "fragment samplers", maxLights: 2, textureUnits: 3 },
        ])("doesn't wait for an area light outside the $budget budget", async ({ maxLights, textureUnits }) => {
            // A clustered light container turns on the light check of the material. NullEngine doesn't support it, so
            // report the capabilities it needs.
            Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24, maxTexturesImageUnits: textureUnits });
            vi.spyOn(engine, "version", "get").mockReturnValue(2);
            const container = new ClusteredLightContainer("cluster", [], scene);
            expect(container.isSupported).toBe(true);
            // NullEngine never readies the container's proxy mesh. The test is about the area light, so take the container as ready.
            vi.spyOn(container, "_isReady").mockReturnValue(true);
            // Sort the container first, so it fits and the area light is left out of the shader.
            container.renderPriority = 1;
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);

            const material = await createMaterialAsync(scene);
            (material as Material & { maxSimultaneousLights: number }).maxSimultaneousLights = maxLights;
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => isReady(material, plane), "the material is ready");
            expect(plane.lightSources.length).toBe(2);
            expect(plane.lightSources[0]).toBe(container);
            expect(plane.subMeshes[0].effect!.defines).toContain("#define CLUSTLIGHT0\n");
            expect(plane.subMeshes[0].effect!.defines).not.toContain("#define LIGHT1\n");
        });
    });

    describe.each([
        { name: "PBRMaterial", createMaterialAsync: async (scene: Scene): Promise<Material> => await Promise.resolve(new PBRMaterial("material", scene)) },
        { name: "OpenPBRMaterial", createMaterialAsync: async (scene: Scene): Promise<Material> => await Promise.resolve(new OpenPBRMaterial("material", scene)) },
        { name: "StandardMaterial", createMaterialAsync: async (scene: Scene): Promise<Material> => await Promise.resolve(new StandardMaterial("material", scene)) },
        { name: "NodeMaterial", createMaterialAsync: async (): Promise<Material> => await createLitNodeMaterialAsync() },
    ])("$name without area lights", ({ createMaterialAsync }) => {
        it.each([
            { lights: "no lights", createLights: () => {} },
            {
                lights: "point and directional lights",
                createLights: () => {
                    new PointLight("point", new Vector3(0, 1, -2), scene);
                    new DirectionalLight("directional", new Vector3(0, 0, 1), scene);
                },
            },
        ])("is ready with $lights, without requesting the LTC table", async ({ createLights }) => {
            createLights();
            const material = await createMaterialAsync(scene);
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => isReady(material, plane), "the material is ready");
            expect(AreLightsReady(scene, plane, 4)).toBe(true);
            expect(scene._ltcTextures).toBeUndefined();
            expect(Tools.LoadFileAsync).not.toHaveBeenCalled();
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
        // Only the specular term of an area light samples the LTC table, and only the automatic lights (PrepareDefinesForLights)
        // define SPECULARTERM, so a shader lit by a bound light never samples it.
        it.each(["diffuse", "specular", "pbr", "unlit pbr"] as const)(
            "doesn't wait for an area light that is bound to the block and left out of the mesh's lights (%s output)",
            async (lighting) => {
                const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                const material = await createLitNodeMaterialAsync({ light: areaLight, lighting });
                const plane = CreatePlane("plane", {}, scene);
                areaLight.excludedMeshes.push(plane);
                plane.material = material;

                await waitForAsync(() => isReady(material, plane), "the material is ready");
                expect(plane.lightSources.length).toBe(0);
                const defines = plane.subMeshes[0].effect!.defines;
                expect(defines).toContain("#define AREALIGHT0\n");
                // The light bound to the block binds the LTC textures, which the effect declares.
                expect(defines).toContain("#define AREALIGHTUSED\n");
                expect(defines).not.toContain("#define SPECULARTERM\n");
            }
        );

        it.each(["diffuse", "pbr"] as const)("still waits for the textures of a bound light (%s output)", async (lighting) => {
            const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const areLightTexturesReady = vi.spyOn(areaLight, "areLightTexturesReady").mockReturnValue(false);
            const material = await createLitNodeMaterialAsync({ light: areaLight, lighting });
            const plane = CreatePlane("plane", {}, scene);
            areaLight.excludedMeshes.push(plane);
            plane.material = material;

            for (let check = 0; check < 20; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(false);
                await new Promise((resolve) => setTimeout(resolve, 1));
            }
            areLightTexturesReady.mockReturnValue(true);
            await waitForAsync(() => isReady(material, plane), "the material is ready");
        });

        it.each(["diffuse", "unlit pbr"] as const)(
            "stays ready while shader hot swapping keeps an automatic point-light effect, which has no area light slot, after binding an area light (%s output)",
            async (lighting) => {
                new PointLight("point", new Vector3(0, 1, 0), scene);
                const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                // Start lit by the automatic lights, of which the plane only has the point light.
                const material = await createLitNodeMaterialAsync({ lighting: lighting === "unlit pbr" ? "pbr" : lighting });
                const plane = CreatePlane("plane", {}, scene);
                areaLight.excludedMeshes.push(plane);
                plane.material = material;
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready with the automatic point-light effect");
                const pointLightEffect = plane.subMeshes[0].effect!;
                expect(pointLightEffect.defines).toContain("#define SPECULARTERM\n");
                expect(pointLightEffect.defines).not.toContain("#define AREALIGHT0\n");

                // Bind the excluded area light to the block, and turn the PBR block unlit.
                const block = material.getBlockByName("lighting") as LightBlock | PBRMetallicRoughnessBlock;
                block.light = areaLight;
                if (block instanceof PBRMetallicRoughnessBlock) {
                    block.unlit = true;
                }
                const built = new Promise<void>((resolve) => material.onBuildObservable.addOnce(() => resolve()));
                material.build();
                await built;

                // Hold back the compilation of the bound-light effect: shader hot swapping keeps the point-light one drawing, which
                // defines SPECULARTERM but samples no LTC table, so the material stays ready although the table is still loading.
                const heldEffects = holdEffectsOtherThan(pointLightEffect);
                for (let check = 0; check < 5; check++) {
                    scene.incrementRenderId();
                    expect(isReady(material, plane)).toBe(true);
                    expect(plane.subMeshes[0].effect).toBe(pointLightEffect);
                }
                heldEffects.mockRestore();
            }
        );

        it.each(["specular", "pbr"] as const)(
            "doesn't draw with a kept automatic-light effect whose area light slot the bound light leaves unbound (%s output)",
            async (lighting) => {
                // The point light takes light slot 0 and the area light slot 1 of the automatic-light effect.
                const pointLight = new PointLight("point", new Vector3(0, 1, 0), scene);
                pointLight.renderPriority = 1;
                const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                const material = await createLitNodeMaterialAsync({ lighting });
                const plane = CreatePlane("plane", {}, scene);
                plane.material = material;
                await waitForAsync(() => {
                    expect(isReady(material, plane)).toBe(false);
                    return !!plane.subMeshes[0].effect?.isReady();
                }, "the automatic-light effect is compiled");
                const automaticLightEffect = plane.subMeshes[0].effect!;
                expect(automaticLightEffect.defines).toContain("#define POINTLIGHT0\n");
                expect(automaticLightEffect.defines).toContain("#define AREALIGHT1\n");
                expect(automaticLightEffect.defines).toContain("#define SPECULARTERM\n");

                // Turn off the mesh's lights and bind the area light to the block, which binds it in slot 0 only.
                scene.lightsEnabled = false;
                const block = material.getBlockByName("lighting") as LightBlock | PBRMetallicRoughnessBlock;
                block.light = areaLight;
                const built = new Promise<void>((resolve) => material.onBuildObservable.addOnce(() => resolve()));
                material.build();
                await built;

                // Shader hot swapping keeps the automatic-light effect, which samples the LTC textures in slot 1, which nothing binds now.
                const heldEffects = holdEffectsOtherThan(automaticLightEffect);
                for (let check = 0; check < 5; check++) {
                    scene.incrementRenderId();
                    expect(isReady(material, plane)).toBe(false);
                    expect(plane.subMeshes[0].effect).toBe(automaticLightEffect);
                }
                heldEffects.mockRestore();
            }
        );

        /**
         * Preprocesses the fragment code of an effect with its defines, as the engine does before it compiles the code.
         * @param effect the effect
         * @returns the code the engine compiles
         */
        const preprocessFragmentCode = (effect: Effect) => {
            const options = {
                defines: effect.defines.split("\n").filter((line) => line.length > 0),
                indexParameters: {},
                isFragment: true,
                shouldUseHighPrecisionShader: true,
                supportsUniformBuffers: true,
                shadersRepository: "",
                includesShadersStore: ShaderStore.IncludesShadersStore,
                processor: null,
                version: "300",
                platformName: "WEBGL2",
                processingContext: null,
                isNDCHalfZRange: false,
                useReverseDepthBuffer: false,
            } as unknown as _IProcessingOptions;
            let code = "";
            PreProcess(effect._fragmentSourceCode, options, (processed) => (code = processed), engine);
            expect(code.length).toBeGreaterThan(0);
            return code;
        };

        it.each([
            { slotLight: "area light", lighting: "specular" },
            { slotLight: "area light", lighting: "pbr" },
            { slotLight: "clustered light container", lighting: "specular" },
            { slotLight: "clustered light container", lighting: "pbr" },
        ] as const)(
            "doesn't draw with the kept effect whose $slotLight slot a light assigned to the block without building again leaves unbound, and leaves the slot out of the replacement ($lighting output)",
            async ({ slotLight, lighting }) => {
                // The point light takes light slot 0 of the automatic-light effect, and the area light or the container slot 1.
                const automaticPointLight = new PointLight("automatic point", new Vector3(0, 1, 0), scene);
                automaticPointLight.renderPriority = 1;
                // The define of the slot of the light, the define the light sets for any slot it is in, and the code that depends on it
                let slotDefine: string;
                let aggregateDefine: RegExp;
                let aggregateCode: RegExp;
                if (slotLight === "area light") {
                    readyRawTexturesOnUpdate();
                    new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                    slotDefine = "AREALIGHT1";
                    aggregateDefine = /#define AREALIGHTUSED\n/;
                    // The LTC textures
                    aggregateCode = /\bareaLightsLTC1Sampler\b/;
                } else {
                    // As in the test of the light cap with a clustered light container, which NullEngine supports once it reports the caps.
                    Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24 });
                    vi.spyOn(engine, "version", "get").mockReturnValue(2);
                    const container = new ClusteredLightContainer("cluster", [new PointLight("clustered", new Vector3(0, -1, 0), scene)], scene);
                    // NullEngine never readies the container's proxy mesh: take the container as ready.
                    vi.spyOn(container, "_isReady").mockReturnValue(true);
                    slotDefine = "CLUSTLIGHT1";
                    aggregateDefine = /#define CLUSTLIGHT_SLICES [1-9]/;
                    // The size of the slice ranges of the container, in its uniforms
                    aggregateCode = /\bCLUSTLIGHT_SLICES\b/;
                }
                const material = await createLitNodeMaterialAsync({ lighting });
                const plane = CreatePlane("plane", {}, scene);
                plane.material = material;
                if (slotLight === "area light") {
                    resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
                }
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready with the automatic-light effect");
                const automaticLightEffect = plane.subMeshes[0].effect!;
                expect(automaticLightEffect.defines).toContain("#define POINTLIGHT0\n");
                expect(automaticLightEffect.defines).toContain(`#define ${slotDefine}\n`);
                expect(automaticLightEffect.defines).toMatch(aggregateDefine);
                const automaticLightCode = preprocessFragmentCode(automaticLightEffect);
                expect(automaticLightCode).toMatch(/\bvLightData1\b/);
                expect(automaticLightCode).toMatch(aggregateCode);

                // Until the material is built again, the block binds the light assigned to it in its slot 0 only. Shader hot swapping
                // keeps the automatic-light effect while its replacement compiles, but nothing binds the light of its slot 1 now.
                const block = material.getBlockByName("lighting") as LightBlock | PBRMetallicRoughnessBlock;
                const pointLight = new PointLight("point", new Vector3(0, 1, 0), scene);
                pointLight.excludedMeshes.push(plane);
                const heldEffects = holdEffectsOtherThan(automaticLightEffect);
                block.light = pointLight;
                // Assigning the light doesn't mark the light defines dirty: mark them, so the material prepares an effect for them.
                scene.markAllMaterialsAsDirty(Constants.MATERIAL_LightDirtyFlag);
                for (let check = 0; check < 5; check++) {
                    scene.incrementRenderId();
                    expect(isReady(material, plane)).toBe(false);
                    expect(plane.subMeshes[0].effect).toBe(automaticLightEffect);
                }

                // Without building again, the replacement has only the slot the block binds, so neither the code of slot 1 nor the code
                // that depends on the defines its light set, and it is ready.
                heldEffects.mockRestore();
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready with the bound-light effect");
                const boundLightEffect = plane.subMeshes[0].effect!;
                expect(boundLightEffect).not.toBe(automaticLightEffect);
                expect(boundLightEffect.defines).toContain("#define POINTLIGHT0\n");
                expect(boundLightEffect.defines).not.toContain("#define LIGHT1\n");
                expect(boundLightEffect.defines).not.toContain(`#define ${slotDefine}\n`);
                expect(boundLightEffect.defines).not.toMatch(aggregateDefine);
                const boundLightCode = preprocessFragmentCode(boundLightEffect);
                expect(boundLightCode).toMatch(/\bvLightData0\b/);
                expect(boundLightCode).not.toMatch(/\bvLightData1\b/);
                expect(boundLightCode).not.toMatch(aggregateCode);

                // Without the light assigned to the block, the automatic lights take both slots again.
                block.light = null;
                scene.markAllMaterialsAsDirty(Constants.MATERIAL_LightDirtyFlag);
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane) && plane.subMeshes[0].effect !== boundLightEffect;
                }, "the material is ready with the automatic-light effect again");
                expect(plane.subMeshes[0].effect!.defines).toContain(`#define ${slotDefine}\n`);
                expect(plane.subMeshes[0].effect!.defines).toMatch(aggregateDefine);
                expect(preprocessFragmentCode(plane.subMeshes[0].effect!)).toMatch(aggregateCode);
            }
        );

        it.each([
            { sequence: "point light, area light", kinds: ["point", "area"], lighting: "specular" },
            { sequence: "point light, area light", kinds: ["point", "area"], lighting: "pbr" },
            { sequence: "point light, clustered light container", kinds: ["point", "clustered"], lighting: "specular" },
            { sequence: "point light, clustered light container", kinds: ["point", "clustered"], lighting: "pbr" },
            { sequence: "area light, point light, area light", kinds: ["area", "point", "area"], lighting: "specular" },
            { sequence: "area light, point light, area light", kinds: ["area", "point", "area"], lighting: "pbr" },
            { sequence: "clustered light container, point light, clustered light container", kinds: ["clustered", "point", "clustered"], lighting: "specular" },
            { sequence: "clustered light container, point light, clustered light container", kinds: ["clustered", "point", "clustered"], lighting: "pbr" },
        ] as const)(
            "emits the area and clustered light defines of the light in its light slot, as it takes the $sequence in turn ($lighting output)",
            async ({ kinds, lighting }) => {
                readyRawTexturesOnUpdate();
                // As in the test of the light cap with a clustered light container, which NullEngine supports once it reports the caps.
                Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24 });
                vi.spyOn(engine, "version", "get").mockReturnValue(2);
                const material = await createLitNodeMaterialAsync({ lighting });
                const plane = CreatePlane("plane", {}, scene);
                plane.material = material;

                let light: Light | undefined;
                let previousEffect: Effect | undefined;
                for (const kind of kinds) {
                    // The light takes light slot 0, the only one, in place of the previous one.
                    light?.dispose();
                    if (kind === "area") {
                        light = new RectAreaLight("area", new Vector3(0, 0, -2), 1, 1, scene);
                        if (vi.mocked(Tools.LoadFileAsync).mock.calls.length === 1) {
                            resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
                        }
                    } else if (kind === "clustered") {
                        light = new ClusteredLightContainer("cluster", [new PointLight("clustered", new Vector3(0, -1, 0), scene)], scene);
                        // NullEngine never readies the container's proxy mesh: take the container as ready.
                        vi.spyOn(light, "_isReady").mockReturnValue(true);
                    } else {
                        light = new PointLight("point", new Vector3(0, 1, 0), scene);
                    }
                    await waitForAsync(() => {
                        scene.incrementRenderId();
                        return isReady(material, plane) && plane.subMeshes[0].effect !== previousEffect;
                    }, `the material is ready with the effect for the ${kind} light`);
                    expect(plane.lightSources).toEqual([light]);
                    const effect = plane.subMeshes[0].effect!;
                    previousEffect = effect;
                    const code = preprocessFragmentCode(effect);
                    expect(effect.defines).toContain("#define LIGHT0\n");
                    expect(code).toMatch(/\bvLightData0\b/);
                    // The area light's LTC textures
                    expect(effect.defines.includes("#define AREALIGHT0\n")).toBe(kind === "area");
                    expect(effect.defines.includes("#define AREALIGHTUSED\n")).toBe(kind === "area");
                    expect(/\bareaLightsLTC1Sampler\b/.test(code)).toBe(kind === "area");
                    // The container's slices, which size its uniforms, and its batches
                    expect(effect.defines.includes("#define CLUSTLIGHT0\n")).toBe(kind === "clustered");
                    expect(/#define CLUSTLIGHT_SLICES [1-9]/.test(effect.defines)).toBe(kind === "clustered");
                    expect(/#define CLUSTLIGHT_BATCH [1-9]/.test(effect.defines)).toBe(kind === "clustered");
                    expect(/\bvSliceRanges0\b/.test(code)).toBe(kind === "clustered");
                    // The clustered lighting reads the view depth, which the graph declares
                    expect(!/\bvViewDepth\b/.test(code) || /\b(varying|in)\s+float\s+vViewDepth\b/.test(code)).toBe(true);
                }
            }
        );

        it.each(["specular", "pbr"] as const)(
            "keeps waiting for the LTC table of an area light assigned to the block without building again, while shader hot swapping keeps the lit effect that samples it (%s output)",
            async (lighting) => {
                readyRawTexturesOnUpdate();
                // The area light takes light slot 0 of the automatic-light effect, which samples the table.
                const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                const material = await createLitNodeMaterialAsync({ lighting });
                const plane = CreatePlane("plane", {}, scene);
                plane.material = material;
                await waitForAsync(() => {
                    expect(isReady(material, plane)).toBe(false);
                    return !!plane.subMeshes[0].effect?.isReady();
                }, "the automatic-light effect is compiled");
                const litEffect = plane.subMeshes[0].effect!;
                expect(litEffect.defines).toContain("#define AREALIGHT0\n");
                expect(litEffect.defines).toContain("#define SPECULARTERM\n");

                // Bind the same light to the block without building again, turn off the mesh's lights, so that the material no longer
                // checks them, and turn the PBR block unlit. The block binds the area light in slot 0, where the lit effect samples the
                // table.
                const block = material.getBlockByName("lighting") as LightBlock | PBRMetallicRoughnessBlock;
                block.light = areaLight;
                scene.lightsEnabled = false;
                if (block instanceof PBRMetallicRoughnessBlock) {
                    block.unlit = true;
                }
                scene.markAllMaterialsAsDirty(Constants.MATERIAL_AllDirtyFlag);

                // Hold back the compilation of the replacement: shader hot swapping keeps the lit effect drawing.
                const heldEffects = holdEffectsOtherThan(litEffect);
                for (let check = 0; check < 5; check++) {
                    scene.incrementRenderId();
                    expect(isReady(material, plane)).toBe(false);
                    expect(plane.subMeshes[0].effect).toBe(litEffect);
                }

                // Once the table arrives, the light bound in slot 0 is ready for the lit effect.
                resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready with the lit effect");
                expect(plane.subMeshes[0].effect).toBe(litEffect);
                heldEffects.mockRestore();
            }
        );

        it("doesn't look up the lights the blocks bind while the drawing effect samples no light resources", async () => {
            readyRawTexturesOnUpdate();
            const pointLight = new PointLight("point", new Vector3(0, 1, 0), scene);
            const material = await createLitNodeMaterialAsync({ lighting: "specular" });
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            await waitForAsync(() => {
                scene.incrementRenderId();
                return isReady(material, plane);
            }, "the material is ready with the point-light effect");
            expect(plane.subMeshes[0].effect!.defines).not.toContain("#define AREALIGHT0\n");

            const getBoundLights = vi.spyOn(LightBlock.prototype, "_getBoundLight");
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(true);
            }
            expect(getBoundLights).not.toHaveBeenCalled();

            // An effect with an area light slot looks them up.
            pointLight.dispose();
            new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
            await waitForAsync(() => {
                scene.incrementRenderId();
                return isReady(material, plane) && !!plane.subMeshes[0].effect?.defines.includes("#define AREALIGHT0\n");
            }, "the material is ready with the area-light effect");
            expect(getBoundLights).toHaveBeenCalled();
        });

        it.each(["specular", "pbr"] as const)(
            "doesn't wait for the LTC table with a light cap of 0, which gives the automatic lights no slot, and waits once the cap is raised (%s output)",
            async (lighting) => {
                readyRawTexturesOnUpdate();
                new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                const material = await createLitNodeMaterialAsync({ lighting });
                material.maxSimultaneousLights = 0;
                const plane = CreatePlane("plane", {}, scene);
                plane.material = material;

                // The blocks emit no code for the automatic lights and bind none, so the effect has no light slot, and the material is
                // ready while the table is still loading.
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready with the zero-cap effect");
                const zeroCapEffect = plane.subMeshes[0].effect!;
                expect(plane.lightSources.length).toBe(1);
                expect(zeroCapEffect.defines).not.toContain("#define LIGHT0\n");
                expect(zeroCapEffect.defines).not.toContain("#define AREALIGHT0\n");

                // Raise the cap, for which the material prepares the lights again. The effect for it has the area light in slot 0, so it
                // waits for the table.
                material.maxSimultaneousLights = 1;
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    isReady(material, plane);
                    return plane.subMeshes[0].effect !== zeroCapEffect;
                }, "the one-light effect is set");
                expect(plane.subMeshes[0].effect!.defines).toContain("#define AREALIGHT0\n");
                for (let check = 0; check < 5; check++) {
                    scene.incrementRenderId();
                    expect(isReady(material, plane)).toBe(false);
                }

                resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready once the table loads");
            }
        );

        /**
         * Tells whether the WGSL code of the light block or the PBR block declares the LTC textures with the defines of an effect.
         * WebGPU creates a binding for each texture that the code declares, which the lights the blocks bind have to fill.
         * @param effect the effect
         * @param lighting the block, by its output
         * @returns true if the code declares the LTC textures
         */
        const declaresLTCTexturesInWGSL = (effect: Effect, lighting: "specular" | "pbr") => {
            const include = lighting === "pbr" ? "pbrDirectLightingSetupFunctions" : "lightsFragmentFunctions";
            const options = {
                defines: effect.defines.split("\n").filter((line) => line.length > 0),
                indexParameters: { maxSimultaneousLights: 1 },
                isFragment: true,
                shouldUseHighPrecisionShader: true,
                supportsUniformBuffers: true,
                shadersRepository: "",
                includesShadersStore: ShaderStore.IncludesShadersStoreWGSL,
                processor: null,
                version: "300",
                platformName: "WEBGPU",
                processingContext: null,
                isNDCHalfZRange: false,
                useReverseDepthBuffer: false,
            } as unknown as _IProcessingOptions;
            let code = "";
            PreProcess(`#include<${include}>\n`, options, (processed) => (code = processed), engine);
            expect(code.length).toBeGreaterThan(0);
            return /var areaLightsLTC1Sampler\s*:/.test(code);
        };

        it.each(["specular", "pbr"] as const)(
            "doesn't draw with an effect built for an area light after lowering the light cap to 0, which leaves its slot unbound, even once the LTC table loads (%s output)",
            async (lighting) => {
                readyRawTexturesOnUpdate();
                const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                const material = await createLitNodeMaterialAsync({ lighting });
                material.maxSimultaneousLights = 1;
                const plane = CreatePlane("plane", {}, scene);
                plane.material = material;
                await waitForAsync(() => {
                    expect(isReady(material, plane)).toBe(false);
                    return !!plane.subMeshes[0].effect?.isReady();
                }, "the lit effect is compiled");
                const litEffect = plane.subMeshes[0].effect!;
                expect(litEffect.defines).toContain("#define AREALIGHT0\n");
                expect(litEffect.defines).toContain("#define SPECULARTERM\n");
                expect(declaresLTCTexturesInWGSL(litEffect, lighting)).toBe(true);

                // Lower the cap, without building again, and let the table load. The blocks now bind no light (BindLights), so the lit
                // effect's area light slot has no LTC textures. Shader hot swapping keeps the lit effect while its replacement compiles,
                // and the material doesn't draw with it.
                const heldEffects = holdEffectsOtherThan(litEffect);
                material.maxSimultaneousLights = 0;
                resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
                await waitForAsync(() => areaLight._isReady(), "the area light is ready with the table");
                for (let check = 0; check < 5; check++) {
                    scene.incrementRenderId();
                    expect(isReady(material, plane)).toBe(false);
                    expect(plane.subMeshes[0].effect).toBe(litEffect);
                    await new Promise((resolve) => setTimeout(resolve, 1));
                }

                // The material prepared the lights again for the new cap, so the replacement compiles without another change. It has no
                // light slot, and is ready.
                heldEffects.mockRestore();
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready with the zero-cap effect");
                const zeroCapEffect = plane.subMeshes[0].effect!;
                expect(zeroCapEffect).not.toBe(litEffect);
                expect(zeroCapEffect.defines).not.toContain("#define LIGHT0\n");
                // No block binds the area light, so the effect doesn't declare the LTC textures either.
                expect(zeroCapEffect.defines).not.toContain("#define AREALIGHTUSED\n");
                expect(declaresLTCTexturesInWGSL(zeroCapEffect, lighting)).toBe(false);
            }
        );

        it.each([
            { lighting: "specular", change: "lowering the light cap to 0", apply: (material: NodeMaterial) => (material.maxSimultaneousLights = 0) },
            { lighting: "pbr", change: "lowering the light cap to 0", apply: (material: NodeMaterial) => (material.maxSimultaneousLights = 0) },
            { lighting: "specular", change: "turning off the lights of the scene", apply: () => (scene.lightsEnabled = false) },
            { lighting: "pbr", change: "turning off the lights of the scene", apply: () => (scene.lightsEnabled = false) },
        ] as const)(
            "doesn't declare the LTC textures after $change, which leaves no area light in a light slot, and is ready while the LTC table loads ($lighting output)",
            async ({ lighting, apply }) => {
                const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                const material = await createLitNodeMaterialAsync({ lighting });
                material.maxSimultaneousLights = 1;
                const plane = CreatePlane("plane", {}, scene);
                plane.material = material;
                await waitForAsync(() => {
                    expect(isReady(material, plane)).toBe(false);
                    return !!plane.subMeshes[0].effect?.isReady();
                }, "the lit effect is compiled");
                const litEffect = plane.subMeshes[0].effect!;
                expect(litEffect.defines).toContain("#define AREALIGHTUSED\n");
                expect(declaresLTCTexturesInWGSL(litEffect, lighting)).toBe(true);

                // After either change, the material prepares the lights again, without a manual dirty mark.
                apply(material);
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready with the effect without an area light");
                expect(areaLight._isReady()).toBe(false);
                const effect = plane.subMeshes[0].effect!;
                expect(effect).not.toBe(litEffect);
                expect(effect.defines).not.toContain("#define AREALIGHT0\n");
                expect(effect.defines).not.toContain("#define AREALIGHTUSED\n");
                expect(declaresLTCTexturesInWGSL(effect, lighting)).toBe(false);
            }
        );

        it("prepares the light slots again when the light cap changes, and only then", async () => {
            for (let index = 0; index < 3; index++) {
                new PointLight("point" + index, new Vector3(0, 1, 0), scene);
            }
            const material = await createLitNodeMaterialAsync({ lighting: "specular" });
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            const waitForEffectAsync = async (mesh: Mesh, hasThirdSlot: boolean, description: string) => {
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, mesh) && mesh.subMeshes[0].effect!.defines.includes("#define LIGHT2\n") === hasThirdSlot;
                }, description);
                expect(mesh.subMeshes[0].effect!.defines).toContain("#define LIGHT1\n");
            };
            await waitForEffectAsync(plane, true, "the material is ready with the default cap of 4");
            const fourLightEffect = plane.subMeshes[0].effect!;

            // Assigning the same cap, or changing it and back before the next check, prepares nothing again.
            const createEffect = vi.spyOn(engine, "createEffect");
            material.maxSimultaneousLights = 4;
            scene.incrementRenderId();
            expect(isReady(material, plane)).toBe(true);
            material.maxSimultaneousLights = 2;
            material.maxSimultaneousLights = 4;
            scene.incrementRenderId();
            expect(isReady(material, plane)).toBe(true);
            expect(createEffect).not.toHaveBeenCalled();
            expect(plane.subMeshes[0].effect).toBe(fourLightEffect);

            // Lowering the cap leaves the third light out of the effect, and raising it again brings it back.
            material.maxSimultaneousLights = 2;
            await waitForEffectAsync(plane, false, "the material is ready with a cap of 2");
            expect(createEffect).toHaveBeenCalled();
            material.maxSimultaneousLights = 4;
            await waitForEffectAsync(plane, true, "the material is ready with a cap of 4 again");

            // A clone prepares its light slots for its own cap.
            material.maxSimultaneousLights = 2;
            const clone = material.clone("clone");
            expect(clone.maxSimultaneousLights).toBe(2);
            const clonePlane = CreatePlane("clone plane", {}, scene);
            clonePlane.material = clone;
            await waitForAsync(() => {
                scene.incrementRenderId();
                return isReady(clone, clonePlane);
            }, "the clone is ready");
            expect(clonePlane.subMeshes[0].effect!.defines).toContain("#define LIGHT1\n");
            expect(clonePlane.subMeshes[0].effect!.defines).not.toContain("#define LIGHT2\n");
        });

        it("keeps the light cap an own enumerable property, which shallow copies, serialization and clones keep", async () => {
            const material = await createLitNodeMaterialAsync({ lighting: "specular" });
            material.maxSimultaneousLights = 2;

            expect(Object.keys(material)).toContain("maxSimultaneousLights");
            expect(Object.getOwnPropertyDescriptor(material, "maxSimultaneousLights")).toMatchObject({ value: 2, writable: true, enumerable: true });
            expect({ ...material }.maxSimultaneousLights).toBe(2);
            expect(Object.assign({}, material).maxSimultaneousLights).toBe(2);

            const serialized = material.serialize();
            expect(serialized.maxSimultaneousLights).toBe(2);
            expect(NodeMaterial.Parse(serialized, scene).maxSimultaneousLights).toBe(2);
            expect(material.clone("clone").maxSimultaneousLights).toBe(2);
        });

        it("becomes ready once the LTC table loads for a subclass of an area light with its own type ID", async () => {
            readyRawTexturesOnUpdate();
            class CustomAreaLight extends RectAreaLight {
                public override getTypeID(): number {
                    return 1000;
                }
            }
            new CustomAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
            const material = await createLitNodeMaterialAsync({ lighting: "specular" });
            const plane = CreatePlane("plane", {}, scene);
            plane.material = material;
            for (let check = 0; check < 5; check++) {
                scene.incrementRenderId();
                expect(isReady(material, plane)).toBe(false);
                await new Promise((resolve) => setTimeout(resolve, 1));
            }

            resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
            await waitForAsync(() => {
                scene.incrementRenderId();
                return isReady(material, plane);
            }, "the material is ready");
            expect(plane.subMeshes[0].effect!.defines).toContain("#define AREALIGHT0\n");
        });

        it("stays ready when checking a light's readiness checks another mesh with the same material", async () => {
            readyRawTexturesOnUpdate();
            // Both area lights are in the light slots of the first plane, and only the first one in those of the second plane.
            const firstLight = new RectAreaLight("first", new Vector3(0, 0, -2), 1, 1, scene);
            const secondLight = new RectAreaLight("second", new Vector3(0, 0, -3), 1, 1, scene);
            const material = await createLitNodeMaterialAsync({ lighting: "specular" });
            const first = CreatePlane("first", {}, scene);
            const second = CreatePlane("second", {}, scene);
            secondLight.excludedMeshes.push(second);
            first.material = material;
            second.material = material;
            resolveLTC(new Uint16Array(64 * 64 * 8).fill(1).buffer);
            await waitForAsync(() => {
                scene.incrementRenderId();
                return isReady(material, first) && isReady(material, second);
            }, "the material is ready for both planes");
            expect(first.subMeshes[0].effect!.defines).toContain("#define AREALIGHT1\n");

            // While the first plane checks the light in its slot 0, check the second plane, as a light whose readiness depends on
            // rendering could. The first plane must still find the light in its slot 1.
            expect(first.lightSources.length).toBe(2);
            expect(second.lightSources).toEqual([firstLight]);
            const slot0Light = first.lightSources[0];
            // Check every time, rather than once per render, as the nested check is the second of this render for the second plane.
            material.checkReadyOnEveryCall = true;
            const isLightReady = slot0Light._isReady;
            let nested = false;
            vi.spyOn(slot0Light, "_isReady").mockImplementation(() => {
                if (!nested) {
                    nested = true;
                    expect(isReady(material, second)).toBe(true);
                    nested = false;
                }
                return isLightReady.call(slot0Light);
            });
            for (let check = 0; check < 3; check++) {
                scene.incrementRenderId();
                expect(isReady(material, first)).toBe(true);
            }
            expect(slot0Light._isReady).toHaveBeenCalled();
        });

        it("doesn't wait for the batches of a clustered light container bound to an unlit PBR block, which doesn't sample them", async () => {
            // As in the test of the light cap with a clustered light container, which NullEngine supports once it reports the caps.
            Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24 });
            vi.spyOn(engine, "version", "get").mockReturnValue(2);
            const container = new ClusteredLightContainer("cluster", [new PointLight("clustered", new Vector3(0, -1, 0), scene)], scene);
            expect(container.isSupported).toBe(true);
            // NullEngine never readies the container's proxy mesh, so it stays not ready.
            expect(container._isReady()).toBe(false);
            const material = await createLitNodeMaterialAsync({ light: container, lighting: "unlit pbr" });
            const plane = CreatePlane("plane", {}, scene);
            container.excludedMeshes.push(plane);
            plane.material = material;

            await waitForAsync(() => {
                scene.incrementRenderId();
                return isReady(material, plane);
            }, "the material is ready");
            const defines = plane.subMeshes[0].effect!.defines;
            expect(defines).toContain("#define CLUSTLIGHT0\n");
            expect(defines).toMatch(/#define CLUSTLIGHT_BATCH [1-9]/);
            expect(defines).toContain("#define UNLIT\n");
        });

        it.each(["specular", "pbr"] as const)(
            "waits for a newly bound area light while shader hot swapping keeps the automatic-light effect, which samples its table (%s output)",
            async (lighting) => {
                // The area light is in the mesh's lights, so the automatic-light shader defines SPECULARTERM and samples the table.
                const areaLight = new RectAreaLight("light", new Vector3(0, 0, -2), 1, 1, scene);
                const material = await createLitNodeMaterialAsync({ lighting });
                const plane = CreatePlane("plane", {}, scene);
                plane.material = material;
                await waitForAsync(() => {
                    expect(isReady(material, plane)).toBe(false);
                    return !!plane.subMeshes[0].effect?.isReady();
                }, "the automatic-light effect is compiled");
                const automaticLightEffect = plane.subMeshes[0].effect!;
                expect(automaticLightEffect.defines).toContain("#define AREALIGHT0\n");
                expect(automaticLightEffect.defines).toContain("#define SPECULARTERM\n");

                // Turn off the mesh's lights, so the material no longer checks them, and bind the area light to the block instead.
                scene.lightsEnabled = false;
                const block = material.getBlockByName("lighting") as LightBlock | PBRMetallicRoughnessBlock;
                block.light = areaLight;
                const built = new Promise<void>((resolve) => material.onBuildObservable.addOnce(() => resolve()));
                material.build();
                await built;

                // Hold back the compilation of the bound-light effect: shader hot swapping keeps the automatic-light one drawing.
                const heldEffects = holdEffectsOtherThan(automaticLightEffect);
                for (let check = 0; check < 5; check++) {
                    scene.incrementRenderId();
                    expect(isReady(material, plane)).toBe(false);
                    expect(plane.subMeshes[0].effect).toBe(automaticLightEffect);
                }

                // The bound-light effect doesn't define SPECULARTERM, so once it compiles the material is ready without the table.
                heldEffects.mockRestore();
                await waitForAsync(() => {
                    scene.incrementRenderId();
                    return isReady(material, plane);
                }, "the material is ready with the bound-light effect");
                expect(plane.subMeshes[0].effect).not.toBe(automaticLightEffect);
                expect(plane.subMeshes[0].effect!.defines).not.toContain("#define SPECULARTERM\n");
            }
        );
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

        it("skips the stand-in upload when the scene is disposed before their table fails to load", async () => {
            const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});
            const textures = createLTCTextures();
            const update = vi.spyOn(engine, "updateRawTexture");

            scene.dispose();
            rejectLTC(new Error("unreachable"));
            await waitForAsync(() => error.mock.calls.length > 0, "the failure is logged");
            expect(update).not.toHaveBeenCalled();
            expect(textures.map((texture) => texture.getInternalTexture())).toEqual([null, null]);
        });

        it.each(["loads", "fails to load"] as const)("logs an upload that throws, once and without an unhandled rejection, when their table %s", async (load) => {
            const unhandledRejections: unknown[] = [];
            const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);
            process.on("unhandledRejection", onUnhandledRejection);
            try {
                const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});
                createLTCTextures();
                const update = vi.spyOn(engine, "updateRawTexture").mockImplementation(() => {
                    throw new Error("device lost");
                });
                if (load === "loads") {
                    resolveLTC(ltcTable());
                } else {
                    rejectLTC(new Error("unreachable"));
                }
                await waitForAsync(() => error.mock.calls.some(([message]) => String(message).includes("upload")), "the upload failure is logged");
                // Let an unhandled rejection, or a second upload, surface.
                await new Promise((resolve) => setTimeout(resolve, 10));
                expect(update).toHaveBeenCalledTimes(1);
                expect(unhandledRejections).toEqual([]);
            } finally {
                process.off("unhandledRejection", onUnhandledRejection);
            }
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
