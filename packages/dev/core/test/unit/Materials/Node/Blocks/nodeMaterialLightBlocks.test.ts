import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { ShaderStore } from "core/Engines/shaderStore";
import { ClusteredLightContainer } from "core/Lights/Clustered/clusteredLightContainer";
import { DirectionalLight } from "core/Lights/directionalLight";
import { PointLight } from "core/Lights/pointLight";
import { RectAreaLight } from "core/Lights/rectAreaLight";
import { CascadedShadowGenerator } from "core/Lights/Shadows/cascadedShadowGenerator";
import { SpotLight } from "core/Lights/spotLight";
import { AddBlock } from "core/Materials/Node/Blocks/addBlock";
import { LightBlock } from "core/Materials/Node/Blocks/Dual/lightBlock";
import { FragmentOutputBlock } from "core/Materials/Node/Blocks/Fragment/fragmentOutputBlock";
import { InputBlock } from "core/Materials/Node/Blocks/Input/inputBlock";
import { PBRMetallicRoughnessBlock } from "core/Materials/Node/Blocks/PBR/pbrMetallicRoughnessBlock";
import { TransformBlock } from "core/Materials/Node/Blocks/transformBlock";
import { VertexOutputBlock } from "core/Materials/Node/Blocks/Vertex/vertexOutputBlock";
import { NodeMaterialBlockTargets } from "core/Materials/Node/Enums/nodeMaterialBlockTargets";
import { NodeMaterialSystemValues } from "core/Materials/Node/Enums/nodeMaterialSystemValues";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { Scene } from "core/scene";

import "core/Lights/Clustered/clusteredLightingSceneComponent";
// Parsing a node material needs it
import "core/Materials/colorCurves";

/** What a node material passed to engine.createEffect, copied when the effect was created (the material keeps filling its lists). */
interface ICreatedEffect {
    samplers: string[];
    uniforms: string[];
    uniformBuffers: string[];
    defines: string;
}

describe("Node material light blocks", () => {
    let engine: NullEngine;
    let scene: Scene;
    let createdEffects: ICreatedEffect[];

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        createdEffects = [];
        const createEffect = engine.createEffect;
        vi.spyOn(engine, "createEffect").mockImplementation((...args) => {
            // NullEngine effects don't report their samplers (getSamplers), so record the lists the material passes in its options
            const options = args[1];
            if (!Array.isArray(options)) {
                createdEffects.push({
                    samplers: options.samplers?.slice() ?? [],
                    uniforms: options.uniformsNames.slice(),
                    uniformBuffers: options.uniformBuffersNames?.slice() ?? [],
                    defines: options.defines,
                });
            }
            return createEffect.call(engine, ...args);
        });
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    /** Uniform buffers are always on with WGSL, and with GLSL on WebGL2 unless disabled (WebGL1, disableUniformBuffers) */
    const useShaderLanguage = (shaderLanguage: ShaderLanguage, uniformBuffers = shaderLanguage === ShaderLanguage.WGSL) => {
        vi.spyOn(engine, "isWebGPU", "get").mockReturnValue(shaderLanguage === ShaderLanguage.WGSL);
        vi.spyOn(engine, "supportsUniformBuffers", "get").mockReturnValue(uniformBuffers);
    };

    /** Builds a graph without a view input on its lighting block, configured by the callback */
    const createGraph = <T extends LightBlock | PBRMetallicRoughnessBlock>(material: NodeMaterial, lighting: T, configure?: (lighting: T) => void) => {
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
        if (lighting instanceof PBRMetallicRoughnessBlock) {
            const metallic = new InputBlock("metallic");
            metallic.value = 0;
            metallic.output.connectTo(lighting.metallic);
            const roughness = new InputBlock("roughness");
            roughness.value = 0.5;
            roughness.output.connectTo(lighting.roughness);
            lighting.lighting.connectTo(fragmentOutput.rgb);
        } else {
            lighting.diffuseOutput.connectTo(fragmentOutput.rgb);
        }

        configure?.(lighting);

        material.addOutputNode(vertexOutput);
        material.addOutputNode(fragmentOutput);
    };

    const buildAsync = async (material: NodeMaterial) => {
        const built = new Promise<void>((resolve, reject) => {
            material.onBuildObservable.addOnce(() => resolve());
            material.onBuildErrorObservable.addOnce((error) => reject(new Error(error)));
        });
        material.build();
        await built;
    };

    const buildMaterialAsync = async <T extends LightBlock | PBRMetallicRoughnessBlock>(
        Block: new (name: string) => T,
        shaderLanguage: ShaderLanguage,
        configure?: (lighting: T) => void
    ) => {
        const material = new NodeMaterial("material", scene, { shaderLanguage });
        const lighting = new Block("lighting");
        createGraph(material, lighting, configure);
        await buildAsync(material);

        return { material, lighting };
    };

    /** Checks the material for the mesh as a frame would, until it has created the effect for the current lights. */
    const makeReadyAsync = async (material: NodeMaterial, mesh: Mesh) => {
        for (let attempt = 0; attempt < 50; attempt++) {
            scene.incrementRenderId();
            if (material.isReadyForSubMesh(mesh, mesh.subMeshes[0])) {
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        throw new Error("The material never got ready");
    };

    const createProjectionTexture = () => {
        const texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        // NullEngine textures never load; the spot light only projects a ready texture
        vi.spyOn(texture, "isReady").mockReturnValue(true);
        return texture;
    };

    const countOf = (list: string[], name: string) => list.filter((entry) => entry === name).length;

    const createRectAreaLight = (name: string) => {
        // The LTC tables of area lights load from the CDN, which unit tests don't reach
        scene._ltcTextures ??= { LTC1: createProjectionTexture(), LTC2: createProjectionTexture() };
        return new RectAreaLight(name, new Vector3(0, 2, 0), 1, 1, scene);
    };

    describe.each([
        ["LightBlock", LightBlock],
        ["PBRMetallicRoughnessBlock", PBRMetallicRoughnessBlock],
    ] as const)("%s", (_name, Block) => {
        describe.each([ShaderLanguage.GLSL, ShaderLanguage.WGSL])("shader language %s", (shaderLanguage) => {
            it("registers the samplers of the light that takes over a light slot", async () => {
                useShaderLanguage(shaderLanguage);
                const plainSpot = new SpotLight("plain spot", new Vector3(0, 2, 0), new Vector3(0, -1, 0), Math.PI / 2, 1, scene);
                const { material } = await buildMaterialAsync<LightBlock | PBRMetallicRoughnessBlock>(Block, shaderLanguage);
                const mesh = CreatePlane("plane", {}, scene);
                mesh.material = material;

                await makeReadyAsync(material, mesh);
                expect(createdEffects).toHaveLength(1);
                expect(createdEffects[0].samplers).not.toContain("projectionLightTexture0");

                // The slot's light changes to one that projects a texture, without a rebuild of the material
                plainSpot.dispose();
                const projectingSpot = new SpotLight("projecting spot", new Vector3(0, 2, 0), new Vector3(0, -1, 0), Math.PI / 2, 1, scene);
                projectingSpot.projectionTexture = createProjectionTexture();
                await makeReadyAsync(material, mesh);

                expect(createdEffects).toHaveLength(2);
                const projecting = createdEffects[1];
                // The effect is built for the projection texture...
                expect(projecting.defines).toContain("#define PROJECTEDLIGHTTEXTURE0\n");
                // ...so it must be able to bind it
                expect(countOf(projecting.samplers, "projectionLightTexture0")).toBe(1);
                expect(countOf(projecting.uniforms, "textureProjectionMatrix0")).toBe(1);
                // The resources every light of the slot uses stay listed once
                expect(countOf(projecting.samplers, "shadowTexture0")).toBe(1);
                expect(countOf(projecting.uniforms, "vLightData0")).toBe(1);

                // Back and forth: the slot's resources stay listed once
                projectingSpot.dispose();
                const plainSpotAgain = new SpotLight("plain spot again", new Vector3(0, 2, 0), new Vector3(0, -1, 0), Math.PI / 2, 1, scene);
                await makeReadyAsync(material, mesh);
                plainSpotAgain.dispose();
                const projectingSpotAgain = new SpotLight("projecting spot again", new Vector3(0, 2, 0), new Vector3(0, -1, 0), Math.PI / 2, 1, scene);
                projectingSpotAgain.projectionTexture = createProjectionTexture();
                await makeReadyAsync(material, mesh);

                expect(createdEffects).toHaveLength(4);
                const last = createdEffects[3];
                expect(last.defines).toContain("#define PROJECTEDLIGHTTEXTURE0\n");
                for (const sampler of ["projectionLightTexture0", "shadowTexture0", "depthTexture0"]) {
                    expect(countOf(last.samplers, sampler)).toBe(1);
                }
                for (const uniform of ["textureProjectionMatrix0", "vLightData0"]) {
                    expect(countOf(last.uniforms, uniform)).toBe(1);
                }
            });

            it("registers the LTC samplers of area lights once", async () => {
                useShaderLanguage(shaderLanguage);
                const areaLight = createRectAreaLight("area");
                const { material } = await buildMaterialAsync<LightBlock | PBRMetallicRoughnessBlock>(Block, shaderLanguage);
                const mesh = CreatePlane("plane", {}, scene);
                mesh.material = material;

                await makeReadyAsync(material, mesh);
                expect(createdEffects).toHaveLength(1);
                // The effect samples the LTC textures...
                expect(createdEffects[0].defines).toContain("#define AREALIGHTUSED\n");
                expect(createdEffects[0].defines).toContain("#define AREALIGHT0\n");
                // ...so it must be able to bind them
                for (const sampler of ["areaLightsLTC1Sampler", "areaLightsLTC2Sampler"]) {
                    expect(countOf(createdEffects[0].samplers, sampler)).toBe(1);
                }

                // Another area light takes over the slot: the new effect lists them once too
                areaLight.dispose();
                createRectAreaLight("other area");
                await makeReadyAsync(material, mesh);

                expect(createdEffects).toHaveLength(2);
                for (const sampler of ["areaLightsLTC1Sampler", "areaLightsLTC2Sampler"]) {
                    expect(countOf(createdEffects[1].samplers, sampler)).toBe(1);
                }
            });
        });
    });

    describe("The view matrix of LightBlock", () => {
        /** The shader code a node material compiles for its effect, preprocessed with the effect's defines, without whitespace */
        const preprocess = (material: NodeMaterial, defines: string, shaderLanguage: ShaderLanguage, isFragment: boolean) => {
            const options: _IProcessingOptions = {
                defines: defines.split("\n").filter((line) => line.length > 0),
                indexParameters: { maxSimultaneousLights: material.maxSimultaneousLights },
                isFragment,
                shouldUseHighPrecisionShader: true,
                supportsUniformBuffers: engine.supportsUniformBuffers,
                shadersRepository: "",
                includesShadersStore: ShaderStore.GetIncludesShadersStore(shaderLanguage),
                processor: null,
                version: "300",
                platformName: shaderLanguage === ShaderLanguage.WGSL ? "WEBGPU" : "WEBGL2",
                processingContext: null,
                isNDCHalfZRange: shaderLanguage === ShaderLanguage.WGSL,
                useReverseDepthBuffer: false,
            };
            const [vertexShader, fragmentShader] = material.compiledShaders.split("// Fragment shader");
            let processed = "";
            PreProcess(isFragment ? fragmentShader : vertexShader, options, (code) => (processed = code.replace(/\s+/g, "")), engine);
            return processed;
        };

        /** The shaders of the effect the material created last */
        const lastShaders = (material: NodeMaterial, shaderLanguage: ShaderLanguage) => {
            const defines = createdEffects[createdEffects.length - 1].defines;
            return { defines, vertex: preprocess(material, defines, shaderLanguage, false), fragment: preprocess(material, defines, shaderLanguage, true) };
        };

        const createClusteredLights = (shaderLanguage: ShaderLanguage) => {
            // NullEngine doesn't support clustered lighting
            vi.spyOn(ClusteredLightContainer, "IsLightSupported").mockReturnValue(true);
            Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24 });
            vi.spyOn(engine, "version", "get").mockReturnValue(2);
            if (shaderLanguage === ShaderLanguage.WGSL) {
                // The WebGPU container keeps its tile masks in a storage buffer
                Object.assign(engine, { createStorageBuffer: () => ({}), updateStorageBuffer: () => {}, setStorageBuffer: () => {} });
            }
            const container = new ClusteredLightContainer("clustered lights", [new PointLight("point", new Vector3(0, 2, 0), scene)], scene);
            expect(container.isSupported).toBe(true);
            // Its light proxy mesh never gets ready on NullEngine
            vi.spyOn(container, "_isReady").mockReturnValue(true);
            return container;
        };

        const createMeshAsync = async (material: NodeMaterial) => {
            const mesh = CreatePlane("plane", {}, scene);
            mesh.material = material;
            await makeReadyAsync(material, mesh);
            return mesh;
        };

        /** The matrices a bind of the material sets as the view matrix of LightBlock without a view input */
        const bindFallbackViews = (material: NodeMaterial, mesh: Mesh) => {
            const effect = mesh.subMeshes[0].effect!;
            const setMatrix = vi.spyOn(effect, "setMatrix").mockReturnValue(effect);
            material.bindForSubMesh(mesh.getWorldMatrix(), mesh, mesh.subMeshes[0]);
            return setMatrix.mock.calls.filter(([name]) => name === "u_view").map(([, matrix]) => matrix);
        };

        describe.each([
            [ShaderLanguage.GLSL, false],
            [ShaderLanguage.GLSL, true],
            [ShaderLanguage.WGSL, true],
        ])("shader language %s, uniform buffers %s", (shaderLanguage, uniformBuffers) => {
            const isWGSL = shaderLanguage === ShaderLanguage.WGSL;
            const fallbackView = isWGSL ? "uniforms.u_view" : "u_view";
            const fallbackViewDeclaration = isWGSL ? "uniformu_view:mat4x4f;" : "uniformmat4u_view;";
            const viewDepthDeclaration = isWGSL ? "varyingvViewDepth:f32;" : "varyingfloatvViewDepth;";
            const viewDepthOutput = isWGSL ? "vertexOutputs.vViewDepth=" : "vViewDepth=";
            // The depth slices of light 0, a member of its uniform block, or a uniform of its own without uniform buffers. Their width and
            // what else they pack (the origin of the viewport) belong to the clustered light container: only their name matters here
            const sliceData = uniformBuffers ? String.raw`light0\.vSliceData` : "vSliceData0";
            const sliceDataDeclaration = isWGSL
                ? /structLight0\{[^}]*vSliceData:vec\df/
                : uniformBuffers
                  ? /uniformLight0\{[^}]*vec\dvSliceData;[^}]*\}light0;/
                  : /uniformvec\dvSliceData0;/;
            /** The lookup of the depth slice of light 0 from the given view depth, whichever components of the slice data it reads */
            const clusteredLookup = (viewDepth: string) => new RegExp(String.raw`getClusteredSliceIndex\(${sliceData}(\.[xyzw]+)?,${viewDepth}\)`);

            /** Checks that the effect reads the view depth of clustered lights, which the vertex shader writes from the view matrix */
            const expectClusteredViewDepth = (material: NodeMaterial, viewMatrix: string) => {
                const { defines, vertex, fragment } = lastShaders(material, shaderLanguage);
                expect(defines).toContain("#define CLUSTLIGHT0\n");
                expect(defines).toMatch(/#define CLUSTLIGHT_BATCH [1-9]/);
                // The clustered lighting reads the view depth, and the depth slices of light 0 as they are declared...
                expect(fragment).toMatch(clusteredLookup(isWGSL ? String.raw`fragmentInputs\.vViewDepth` : "vViewDepth"));
                expect(fragment).toMatch(sliceDataDeclaration);
                // ...which both stages declare and the vertex shader writes
                expect(fragment).toContain(viewDepthDeclaration);
                expect(vertex).toContain(viewDepthDeclaration);
                expect(vertex).toContain(`${viewDepthOutput}(${viewMatrix}*`);
            };

            it("reads the scene's view matrix for clustered lights", async () => {
                useShaderLanguage(shaderLanguage, uniformBuffers);
                createClusteredLights(shaderLanguage);
                const { material, lighting } = await buildMaterialAsync(LightBlock, shaderLanguage);
                const mesh = await createMeshAsync(material);

                expect(lighting.view.isConnected).toBe(false);
                expect(createdEffects).toHaveLength(1);
                expectClusteredViewDepth(material, fallbackView);
                expect(lastShaders(material, shaderLanguage).vertex).toContain(fallbackViewDeclaration);
                expect(bindFallbackViews(material, mesh)).toEqual([scene.getViewMatrix()]);
            });

            it("reads the view depth for a clustered light container assigned to the block", async () => {
                useShaderLanguage(shaderLanguage, uniformBuffers);
                const container = createClusteredLights(shaderLanguage);
                const { material, lighting } = await buildMaterialAsync(LightBlock, shaderLanguage, (lighting) => (lighting.light = container));
                const mesh = await createMeshAsync(material);

                expect(lighting.light).toBe(container);
                expect(createdEffects).toHaveLength(1);
                expectClusteredViewDepth(material, fallbackView);
                expect(bindFallbackViews(material, mesh)).toEqual([scene.getViewMatrix()]);
                // The effect lists the resources of the container's slot, so that the engine binds them: its light data texture, and its tile
                // mask texture (a storage buffer on WebGPU, which binds it by its name in the shader)
                const { samplers, uniformBuffers: buffers } = createdEffects[0];
                expect(countOf(buffers, "Light0")).toBe(1);
                expect(countOf(samplers, "lightDataTexture0")).toBe(1);
                expect(countOf(samplers, "tileMaskTexture0")).toBe(isWGSL ? 0 : 1);
            });

            it("registers the resources of the slot of an ordinary light assigned to the block", async () => {
                useShaderLanguage(shaderLanguage, uniformBuffers);
                const point = new PointLight("point", new Vector3(0, 2, 0), scene);
                // Another light of the scene, which the block doesn't light with
                new SpotLight("spot", new Vector3(0, 2, 0), new Vector3(0, -1, 0), Math.PI / 2, 1, scene);
                const { material } = await buildMaterialAsync(LightBlock, shaderLanguage, (lighting) => (lighting.light = point));
                await createMeshAsync(material);

                expect(createdEffects).toHaveLength(1);
                const { defines, samplers, uniforms, uniformBuffers: buffers } = createdEffects[0];
                expect(defines).toContain("#define POINTLIGHT0\n");
                expect(defines).not.toContain("#define LIGHT1\n");
                // The uniforms of its slot, and only those...
                expect(buffers).toEqual(["Light0"]);
                expect(countOf(uniforms, "vLightData0")).toBe(1);
                expect(uniforms).not.toContain("vLightData1");
                // ...without the resources of other kinds of lights, nor a view matrix that nothing reads
                for (const sampler of ["projectionLightTexture0", "iesLightTexture0", "lightDataTexture0", "tileMaskTexture0", "rectAreaLightEmissionTexture0"]) {
                    expect(samplers).not.toContain(sampler);
                }
                const { vertex, fragment } = lastShaders(material, shaderLanguage);
                for (const stage of [vertex, fragment]) {
                    expect(stage).not.toMatch(/u_view\W/);
                }
                // The fragment shader reads the light data as it is declared
                expect(fragment).toContain(uniformBuffers ? "light0.vLightData" : "vLightData0");
                expect(fragment).toMatch(isWGSL ? /var<uniform>light0:Light0;/ : uniformBuffers ? /\}light0;/ : /uniformvec4vLightData0;/);
                expect(fragment.includes("light0.")).toBe(uniformBuffers);
            });

            it("reads the view input when it is connected", async () => {
                useShaderLanguage(shaderLanguage, uniformBuffers);
                const container = createClusteredLights(shaderLanguage);
                for (const light of [null, container]) {
                    createdEffects = [];
                    const { material } = await buildMaterialAsync(LightBlock, shaderLanguage, (lighting) => {
                        lighting.light = light;
                        const view = new InputBlock("cameraView");
                        view.setAsSystemValue(NodeMaterialSystemValues.View);
                        view.output.connectTo(lighting.view);
                    });
                    const mesh = await createMeshAsync(material);

                    expectClusteredViewDepth(material, isWGSL ? "uniforms.u_cameraView" : "u_cameraView");
                    expect(lastShaders(material, shaderLanguage).vertex).not.toMatch(/u_view\W/);
                    expect(bindFallbackViews(material, mesh)).toEqual([]);
                }
            });

            it("reads the scene's view matrix after a graph without the view input is parsed into a built material", async () => {
                useShaderLanguage(shaderLanguage, uniformBuffers);
                createClusteredLights(shaderLanguage);
                // The graph of an older material, without the view input of its LightBlock (and not built, so no block configured itself)
                const source = new NodeMaterial("source", scene, { shaderLanguage });
                createGraph(source, new LightBlock("lighting"), (lighting) => {
                    const cameraPosition = new InputBlock("cameraPosition");
                    cameraPosition.setAsSystemValue(NodeMaterialSystemValues.CameraPosition);
                    cameraPosition.output.connectTo(lighting.cameraPosition);
                });
                const serialized = source.serialize();
                const serializedLighting = serialized.blocks.find((block: { customType: string }) => block.customType === "BABYLON.LightBlock");
                expect(serializedLighting.inputs.find((input: { name: string }) => input.name === "view").targetBlockId).toBeUndefined();

                // The editor loads it into its material, which is already built: the blocks don't configure themselves again
                const { material } = await buildMaterialAsync(LightBlock, shaderLanguage, (lighting) => {
                    const view = new InputBlock("cameraView");
                    view.setAsSystemValue(NodeMaterialSystemValues.View);
                    view.output.connectTo(lighting.view);
                });
                material.parseSerializedObject(serialized);
                await buildAsync(material);
                const lighting = material.getBlockByPredicate((block) => block instanceof LightBlock) as LightBlock;
                expect(lighting.view.isConnected).toBe(false);
                const mesh = await createMeshAsync(material);

                expectClusteredViewDepth(material, fallbackView);
                expect(bindFallbackViews(material, mesh)).toEqual([scene.getViewMatrix()]);
            });

            it("reads the scene's view matrix for cascaded shadow maps", async () => {
                useShaderLanguage(shaderLanguage, uniformBuffers);
                engine._features.supportCSM = true;
                // NullEngine cannot allocate the depth texture of the shadow map
                vi.spyOn(engine, "_createDepthStencilTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.DepthStencil));
                const light = new DirectionalLight("directional", new Vector3(0, -1, 0), scene);
                const { material } = await buildMaterialAsync(LightBlock, shaderLanguage);
                const mesh = CreatePlane("plane", {}, scene);
                mesh.receiveShadows = true;
                new CascadedShadowGenerator(512, light).addShadowCaster(mesh);
                // The shaders the generator loads, before the test ends
                await Promise.all(
                    isWGSL
                        ? [import("core/ShadersWGSL/shadowMap.vertex"), import("core/ShadersWGSL/shadowMap.fragment"), import("core/ShadersWGSL/depthBoxBlur.fragment")]
                        : [import("core/Shaders/shadowMap.vertex"), import("core/Shaders/shadowMap.fragment"), import("core/Shaders/depthBoxBlur.fragment")]
                );
                mesh.material = material;
                await makeReadyAsync(material, mesh);

                const { defines, vertex, fragment } = lastShaders(material, shaderLanguage);
                expect(defines).toContain("#define SHADOWCSM0\n");
                expect(vertex).toContain(isWGSL ? "vertexOutputs.vPositionFromCamera0=view*worldPos;" : "vPositionFromCamera0=view*worldPos;");
                expect(vertex).toContain(fallbackViewDeclaration);
                expect(vertex).toContain(isWGSL ? `varview:mat4x4f=${fallbackView};` : `mat4view=${fallbackView};`);
                // Without clustered lights, there is no view depth
                expect(vertex).not.toContain("vViewDepth");
                expect(fragment).not.toContain("vViewDepth");
                expect(bindFallbackViews(material, mesh)).toEqual([scene.getViewMatrix()]);
            });

            it.each([false, true])("writes the view depth once, where it declares it, next to a PBRMetallicRoughnessBlock (clustered lights %s)", async (clustered) => {
                useShaderLanguage(shaderLanguage, uniformBuffers);
                if (clustered) {
                    createClusteredLights(shaderLanguage);
                } else {
                    new PointLight("point", new Vector3(0, 2, 0), scene);
                }
                const { material } = await buildMaterialAsync(LightBlock, shaderLanguage, (lighting) => {
                    // A PBR block next to it, whose view input connects itself, lit by the same lights
                    const pbr = new PBRMetallicRoughnessBlock("pbr");
                    lighting.worldPosition.connectedPoint!.connectTo(pbr.worldPosition);
                    lighting.worldNormal.connectedPoint!.connectTo(pbr.worldNormal);
                    for (const [input, value] of [
                        [pbr.metallic, 0],
                        [pbr.roughness, 0.5],
                    ] as const) {
                        const constant = new InputBlock("constant");
                        constant.value = value;
                        constant.output.connectTo(input);
                    }
                    const sum = new AddBlock("sum");
                    const rgb = lighting.diffuseOutput.endpoints[0];
                    lighting.diffuseOutput.disconnectFrom(rgb);
                    lighting.diffuseOutput.connectTo(sum.left);
                    pbr.lighting.connectTo(sum.right);
                    sum.output.connectTo(rgb);
                });
                await createMeshAsync(material);

                // LightBlock, which builds first, declares the view depth only for clustered lights: the PBR block must not write it otherwise
                const { defines, vertex } = lastShaders(material, shaderLanguage);
                expect(defines.includes("#define CLUSTLIGHT0\n")).toBe(clustered);
                expect(vertex.includes(viewDepthDeclaration)).toBe(clustered);
                expect(vertex.includes("vViewDepth")).toBe(clustered);
                expect(vertex.split(viewDepthOutput)).toHaveLength(clustered ? 2 : 1);
            });

            it("declares and binds no view matrix nor view depth without clustered lights or cascaded shadow maps", async () => {
                useShaderLanguage(shaderLanguage, uniformBuffers);
                new PointLight("point", new Vector3(0, 2, 0), scene);
                new DirectionalLight("directional", new Vector3(0, -1, 0), scene);
                const { material } = await buildMaterialAsync(LightBlock, shaderLanguage);
                const mesh = await createMeshAsync(material);

                expect(createdEffects).toHaveLength(1);
                const { defines, vertex, fragment } = lastShaders(material, shaderLanguage);
                expect(defines).toContain("#define LIGHT1\n");
                expect(defines).not.toMatch(/#define CLUSTLIGHT_BATCH [1-9]/);
                expect(defines).not.toContain("#define SHADOWCSM");
                // No stage spends a uniform or an inter-stage location on what nothing reads...
                for (const stage of [vertex, fragment]) {
                    expect(stage).not.toMatch(/u_view\W/);
                    expect(stage).not.toContain("vViewDepth");
                }
                // ...and the material binds no view matrix
                expect(bindFallbackViews(material, mesh)).toEqual([]);
            });

            describe.each([false, true])("right-handed %s", (useRightHandedSystem) => {
                const sign = useRightHandedSystem ? "-" : "";

                it("writes the view depth, positive in front of the camera", async () => {
                    useShaderLanguage(shaderLanguage, uniformBuffers);
                    scene.useRightHandedSystem = useRightHandedSystem;
                    createClusteredLights(shaderLanguage);
                    const { material } = await buildMaterialAsync(LightBlock, shaderLanguage);
                    await createMeshAsync(material);

                    expect(lastShaders(material, shaderLanguage).vertex).toContain(`${viewDepthOutput}${sign}(${fallbackView}*`);
                });

                it("computes the view depth of fragment-only code, positive in front of the camera", async () => {
                    useShaderLanguage(shaderLanguage, uniformBuffers);
                    scene.useRightHandedSystem = useRightHandedSystem;
                    createClusteredLights(shaderLanguage);
                    const { material } = await buildMaterialAsync(LightBlock, shaderLanguage, (lighting) => {
                        // As the property page of the editor does
                        lighting.generateOnlyFragmentCode = true;
                        lighting._setInitialTarget(NodeMaterialBlockTargets.Fragment);
                        lighting.worldPosition.target = NodeMaterialBlockTargets.Fragment;
                    });
                    const mesh = await createMeshAsync(material);

                    const { vertex, fragment } = lastShaders(material, shaderLanguage);
                    expect(vertex).not.toContain("vViewDepth");
                    expect(fragment).not.toContain(viewDepthDeclaration);
                    expect(fragment).toContain(isWGSL ? `varvViewDepth:f32=${sign}(${fallbackView}*` : `floatvViewDepth=${sign}(${fallbackView}*`);
                    expect(fragment).toMatch(clusteredLookup("vViewDepth"));
                    expect(fragment).toMatch(sliceDataDeclaration);
                    expect(fragment).toContain(fallbackViewDeclaration);
                    expect(bindFallbackViews(material, mesh)).toEqual([scene.getViewMatrix()]);
                });
            });
        });
    });
});
