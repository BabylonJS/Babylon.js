import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Animation } from "core/Animations";
import { type Engine, NullEngine } from "core/Engines";
import { ImageProcessingConfiguration, PBRMaterial, RenderTargetTexture, Texture } from "core/Materials";
import { PBRMetallicRoughnessMaterial } from "core/Materials/PBR/pbrMetallicRoughnessMaterial";
import { PBRSpecularGlossinessMaterial } from "core/Materials/PBR/pbrSpecularGlossinessMaterial";
import { type PBRMaterialDefines } from "core/Materials/PBR/pbrBaseMaterial";
import { MaterialFlags } from "core/Materials/materialFlags";
import { Material } from "core/Materials/material";
import { VertexBuffer } from "core/Buffers/buffer";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { SpotLight } from "core/Lights/spotLight";
import { LoadAssetContainerFromSerializedScene } from "core/Loading/Plugins/babylonFileLoader";
import { Vector3 } from "core/Maths/math.vector";
import { SceneSerializer } from "core/Misc/sceneSerializer";
import { PrePassRenderer } from "core/Rendering";
import "core/Rendering/prePassRendererSceneComponent";
import "core/Rendering/subSurfaceSceneComponent";
import { Scene } from "core/scene";
import { lightFragment as lightFragmentGLSL } from "core/Shaders/ShadersInclude/lightFragment";
import { lightFragmentWGSL } from "core/ShadersWGSL/ShadersInclude/lightFragment";
import { pbrClusteredLightingFunctions as pbrClusteredLightingFunctionsGLSL } from "core/Shaders/ShadersInclude/pbrClusteredLightingFunctions";
import { pbrClusteredLightingFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrClusteredLightingFunctions";
import { pbrDirectLightingFunctions as pbrDirectLightingFunctionsGLSL } from "core/Shaders/ShadersInclude/pbrDirectLightingFunctions";
import { pbrDirectLightingFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrDirectLightingFunctions";
import { lightUboDeclaration as lightUboDeclarationGLSL } from "core/Shaders/ShadersInclude/lightUboDeclaration";
import { lightUboDeclarationWGSL } from "core/ShadersWGSL/ShadersInclude/lightUboDeclaration";
import { EffectFallbacks } from "core/Materials/effectFallbacks";
import { FreeCamera } from "core/Cameras/freeCamera";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { PointLight } from "core/Lights/pointLight";
import { DirectionalLight } from "core/Lights/directionalLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { CascadedShadowGenerator } from "core/Lights/Shadows/cascadedShadowGenerator";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Skeleton } from "core/Bones/skeleton";
import { Bone } from "core/Bones/bone";
import { type Mesh } from "core/Meshes/mesh";
// Load the shadow map shaders that ShadowGenerator imports on construction before the test environment is torn down.
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";

describe("PBRMaterial", () => {
    let subject: Engine;
    let scene: Scene;

    beforeEach(() => {
        subject = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(subject);
    });

    describe("first effect sampler budget", () => {
        afterEach(() => {
            vi.restoreAllMocks();
            scene.dispose();
            subject.dispose();
        });

        it("counts assigned metallic and reflectivity maps as one enabled sampler", () => {
            subject.getCaps().maxTexturesImageUnits = 3;
            const material = new PBRMaterial("sampler-budget", scene);
            material.metallicTexture = new Texture(null, scene);
            material.reflectivityTexture = new Texture(null, scene);
            vi.spyOn(material.metallicTexture, "isReadyOrNotBlocking").mockReturnValue(true);
            vi.spyOn(material.reflectivityTexture, "isReadyOrNotBlocking").mockReturnValue(true);
            const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, -1, 0), Math.PI / 4, 2, scene);
            light.iesProfileTexture = new Texture(null, scene);
            vi.spyOn(light.iesProfileTexture, "isReady").mockReturnValue(true);
            const mesh = CreatePlane("plane", {}, scene);
            mesh.material = material;
            const subMesh = mesh.subMeshes[0];

            material.isReadyForSubMesh(mesh, subMesh);

            const defines = subMesh.materialDefines as PBRMaterialDefines;
            expect(defines.REFLECTIVITY).toBe(true);
            expect(defines.ENVIRONMENTBRDF).toBe(true);
            expect(defines.LIGHTCOUNT).toBe(1);
        });

        it.each([false, true])("budgets IES light textures on the first effect (with environment: %s)", (withEnvironment) => {
            subject.getCaps().maxTexturesImageUnits = 1;
            subject.getCaps().textureLOD = true;
            if (withEnvironment) {
                const environmentTexture = new RenderTargetTexture("environment", 16, scene);
                vi.spyOn(environmentTexture, "isReadyOrNotBlocking").mockReturnValue(true);
                scene.environmentTexture = environmentTexture;
            }

            const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, -1, 0), Math.PI / 4, 2, scene);
            const iesTexture = new Texture(null, scene);
            vi.spyOn(iesTexture, "isReady").mockReturnValue(true);
            vi.spyOn(iesTexture, "isReadyOrNotBlocking").mockReturnValue(true);
            light.iesProfileTexture = iesTexture;

            const material = new PBRMaterial("sampler-budget", scene);
            material.environmentBRDFTexture = null;
            const mesh = CreatePlane("plane", {}, scene);
            mesh.material = material;

            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);

            const defines = mesh.subMeshes[0].materialDefines as PBRMaterialDefines;
            expect(mesh.subMeshes[0].effect).not.toBeNull();
            expect(defines.REFLECTION).toBe(withEnvironment);
            expect(defines.LIGHTCOUNT).toBe(withEnvironment ? 0 : 1);
        });
    });

    it.each([
        ["metallic-roughness", PBRMetallicRoughnessMaterial],
        ["specular-glossiness", PBRSpecularGlossinessMaterial],
    ] as const)("keeps a %s material on its mesh when the scene is serialized and loaded", (_name, MaterialType) => {
        const mesh = CreatePlane("plane", {}, scene);
        mesh.material = new MaterialType("pbr", scene);

        const container = LoadAssetContainerFromSerializedScene(new Scene(subject), SceneSerializer.Serialize(scene), "");

        expect(container.meshes[0].material).toBeInstanceOf(MaterialType);
        expect(container.meshes[0].material!.name).toBe("pbr");
    });

    describe("bent normal texture", () => {
        afterEach(() => {
            vi.restoreAllMocks();
            scene.dispose();
            subject.dispose();
        });

        it("tracks, animates, clones and serializes the texture on PBR materials", () => {
            const material = new PBRMaterial("bent", scene);
            const texture = new Texture("bentNormals.png", scene);
            texture.level = 0.45;
            texture.animations = [new Animation("bend", "level", 1, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE)];
            texture.animations[0].setKeys([{ frame: 0, value: 1 }]);
            material.bentNormalTexture = texture;

            expect(material.hasTexture(texture)).toBe(true);
            expect(material.getActiveTextures()).toContain(texture);
            expect(material.getAnimatables()).toContain(texture);
            expect(material.serialize().bentNormalTexture.name).toBe(texture.name);
            expect(material.serialize().bentNormalTexture.level).toBe(texture.level);
            expect(material.clone("clone").bentNormalTexture?.level).toBe(texture.level);
            const parsed = PBRMaterial.Parse(material.serialize(), scene, "");
            expect(parsed.bentNormalTexture?.name).toBe(texture.name);
            expect(parsed.bentNormalTexture?.level).toBe(texture.level);

            const dispose = vi.spyOn(texture, "dispose");
            material.dispose(false, true);
            expect(dispose).toHaveBeenCalledOnce();
        });

        it.each([
            ["metallic-roughness", PBRMetallicRoughnessMaterial],
            ["specular-glossiness", PBRSpecularGlossinessMaterial],
        ] as const)("round-trips the texture on %s materials", (_name, MaterialType) => {
            const material = new MaterialType("bent", scene);
            material.bentNormalTexture = new Texture("bentNormals.png", scene);
            material.bentNormalTexture.level = 0.45;

            expect(material.serialize().bentNormalTexture.name).toBe(material.bentNormalTexture.name);
            expect(material.clone("clone").bentNormalTexture?.level).toBe(material.bentNormalTexture.level);
            const parsed = MaterialType.Parse(material.serialize(), scene, "");
            expect(parsed.bentNormalTexture?.name).toBe(material.bentNormalTexture.name);
            expect(parsed.bentNormalTexture?.level).toBe(material.bentNormalTexture.level);
        });

        it("does not dispose a shared bent map by default", () => {
            const material = new PBRMaterial("bent", scene);
            material.bentNormalTexture = new Texture(null, scene);
            const dispose = vi.spyOn(material.bentNormalTexture, "dispose");

            material.dispose();

            expect(dispose).not.toHaveBeenCalled();
        });

        it.each(["reflection", "AO", "unlit", "derivatives", "bent flag", "reflection flag", "ambient flag", "textures"] as const)(
            "does not wait for an unused bent map: %s",
            (inactiveReason) => {
                subject.getCaps().standardDerivatives = true;
                const material = new PBRMaterial("bent", scene);
                const mesh = CreatePlane("plane", {}, scene);
                mesh.material = material;
                material.bentNormalTexture = new Texture(null, scene);
                material.ambientTexture = new Texture(null, scene);
                scene.environmentTexture = new RenderTargetTexture("environment", 16, scene);
                vi.spyOn(material.ambientTexture, "isReadyOrNotBlocking").mockReturnValue(true);
                vi.spyOn(scene.environmentTexture, "isReadyOrNotBlocking").mockReturnValue(true);
                const bentReady = vi.spyOn(material.bentNormalTexture, "isReadyOrNotBlocking").mockReturnValue(false);

                switch (inactiveReason) {
                    case "reflection":
                        scene.environmentTexture = null;
                        break;
                    case "AO":
                        material.ambientTexture = null;
                        break;
                    case "unlit":
                        material.unlit = true;
                        break;
                    case "derivatives":
                        subject.getCaps().standardDerivatives = false;
                        break;
                    case "bent flag":
                        vi.spyOn(MaterialFlags, "BentNormalTextureEnabled", "get").mockReturnValue(false);
                        break;
                    case "reflection flag":
                        vi.spyOn(MaterialFlags, "ReflectionTextureEnabled", "get").mockReturnValue(false);
                        break;
                    case "ambient flag":
                        vi.spyOn(MaterialFlags, "AmbientTextureEnabled", "get").mockReturnValue(false);
                        break;
                    case "textures":
                        scene.texturesEnabled = false;
                        break;
                }

                material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
                expect(bentReady).not.toHaveBeenCalled();
                expect((mesh.subMeshes[0].materialDefines as PBRMaterialDefines).BENTNORMAL).toBe(false);
            }
        );

        it.each(["ambient", "metallic"] as const)("waits for the bent map when %s AO and reflections are active", (source) => {
            subject.getCaps().standardDerivatives = true;
            const material = new PBRMaterial("bent", scene);
            const mesh = CreatePlane("plane", {}, scene);
            mesh.material = material;
            material.bentNormalTexture = new Texture(null, scene);
            scene.environmentTexture = new RenderTargetTexture("environment", 16, scene);
            if (source === "ambient") {
                material.ambientTexture = new Texture(null, scene);
                vi.spyOn(material.ambientTexture, "isReadyOrNotBlocking").mockReturnValue(true);
            } else {
                material.metallicTexture = new Texture(null, scene);
                material.useAmbientOcclusionFromMetallicTextureRed = true;
            }
            const bentReady = vi.spyOn(material.bentNormalTexture, "isReadyOrNotBlocking").mockReturnValue(false);

            expect(material.isReadyForSubMesh(mesh, mesh.subMeshes[0])).toBe(false);
            expect(bentReady).toHaveBeenCalledOnce();
        });

        it("updates the bent define when AO sources and scene textures change", () => {
            subject.getCaps().standardDerivatives = true;
            const material = new PBRMaterial("bent", scene);
            const mesh = CreatePlane("plane", {}, scene);
            mesh.material = material;
            material.bentNormalTexture = new Texture(null, scene);
            material.metallicTexture = new Texture(null, scene);
            scene.environmentTexture = new RenderTargetTexture("environment", 16, scene);
            for (const texture of [material.bentNormalTexture, material.metallicTexture, scene.environmentTexture]) {
                vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(true);
            }
            const subMesh = mesh.subMeshes[0];
            const bentEnabled = () => {
                scene.incrementRenderId();
                material.isReadyForSubMesh(mesh, subMesh);
                return (subMesh.materialDefines as PBRMaterialDefines).BENTNORMAL;
            };

            expect(bentEnabled()).toBe(false);
            material.useAmbientOcclusionFromMetallicTextureRed = true;
            expect(bentEnabled()).toBe(true);
            material.useAmbientOcclusionFromMetallicTextureRed = false;
            expect(bentEnabled()).toBe(false);
            material.ambientTexture = material.metallicTexture;
            expect(bentEnabled()).toBe(true);
            scene.texturesEnabled = false;
            expect(bentEnabled()).toBe(false);
        });

        it("re-evaluates the bent map when unlit toggles", () => {
            subject.getCaps().standardDerivatives = true;
            const material = new PBRMaterial("bent", scene);
            material.unlit = true;
            const mesh = CreatePlane("plane", {}, scene);
            mesh.material = material;
            material.bentNormalTexture = new Texture(null, scene);
            material.ambientTexture = new Texture(null, scene);
            scene.environmentTexture = new RenderTargetTexture("environment", 16, scene);
            vi.spyOn(material.ambientTexture, "isReadyOrNotBlocking").mockReturnValue(true);
            vi.spyOn(scene.environmentTexture, "isReadyOrNotBlocking").mockReturnValue(true);
            const bentReady = vi.spyOn(material.bentNormalTexture, "isReadyOrNotBlocking").mockReturnValue(false);
            const subMesh = mesh.subMeshes[0];
            const defines = () => subMesh.materialDefines as PBRMaterialDefines;
            const isReady = () => {
                scene.incrementRenderId();
                return material.isReadyForSubMesh(mesh, subMesh);
            };

            isReady();
            expect(bentReady).not.toHaveBeenCalled();
            expect(defines().BENTNORMAL).toBe(false);

            material.unlit = false;
            expect(isReady()).toBe(false);
            expect(bentReady).toHaveBeenCalled();

            bentReady.mockReturnValue(true);
            isReady();
            expect(defines().BENTNORMAL).toBe(true);
            expect(defines().UNLIT).toBe(false);

            material.unlit = true;
            bentReady.mockClear();
            isReady();
            expect(defines().BENTNORMAL).toBe(false);
            expect(defines().UNLIT).toBe(true);
            expect(bentReady).not.toHaveBeenCalled();
        });

        it("keeps unlit toggles unchanged without a bent map", () => {
            const material = new PBRMaterial("unlit", scene);
            material.unlit = true;
            const mesh = CreatePlane("plane", {}, scene);
            mesh.material = material;
            const subMesh = mesh.subMeshes[0];
            const defines = () => subMesh.materialDefines as PBRMaterialDefines;

            material.isReadyForSubMesh(mesh, subMesh);
            expect(defines().UNLIT).toBe(true);
            material.unlit = false;
            scene.incrementRenderId();
            material.isReadyForSubMesh(mesh, subMesh);
            expect(defines().UNLIT).toBe(false);
            expect(defines().BENTNORMAL).toBe(false);
        });

        it.each([Material.WireFrameFillMode, Material.PointFillMode, Material.LineListDrawMode, Material.PointListDrawMode])(
            "re-evaluates bent readiness when normal-less fill mode %s changes",
            (fillMode) => {
                subject.getCaps().standardDerivatives = true;
                const material = new PBRMaterial("bent", scene);
                material.fillMode = fillMode;
                const mesh = CreatePlane("plane", {}, scene);
                mesh.removeVerticesData(VertexBuffer.NormalKind);
                mesh.material = material;
                material.bentNormalTexture = new Texture(null, scene);
                material.ambientTexture = new Texture(null, scene);
                scene.environmentTexture = new RenderTargetTexture("environment", 16, scene);
                vi.spyOn(material.ambientTexture, "isReadyOrNotBlocking").mockReturnValue(true);
                vi.spyOn(scene.environmentTexture, "isReadyOrNotBlocking").mockReturnValue(true);
                const bentReady = vi.spyOn(material.bentNormalTexture, "isReadyOrNotBlocking").mockReturnValue(false);
                const subMesh = mesh.subMeshes[0];
                const defines = () => subMesh.materialDefines as PBRMaterialDefines;
                const isReady = () => {
                    scene.incrementRenderId();
                    return material.isReadyForSubMesh(mesh, subMesh);
                };

                isReady();
                expect(material.unlit).toBe(false);
                expect(defines().UNLIT).toBe(true);
                expect(defines().BENTNORMAL).toBe(false);
                expect(bentReady).not.toHaveBeenCalled();

                material.fillMode = Material.TriangleFillMode;
                expect(isReady()).toBe(false);
                expect(bentReady).toHaveBeenCalled();
                bentReady.mockReturnValue(true);
                isReady();
                expect(defines().UNLIT).toBe(false);
                expect(defines().BENTNORMAL).toBe(true);

                material.fillMode = fillMode;
                bentReady.mockReturnValue(false).mockClear();
                isReady();
                expect(defines().UNLIT).toBe(true);
                expect(defines().BENTNORMAL).toBe(false);
                expect(bentReady).not.toHaveBeenCalled();
            }
        );

        it.each([Material.WireFrameFillMode, Material.PointFillMode])("still waits for bent maps on lit fill mode %s with normals", (fillMode) => {
            subject.getCaps().standardDerivatives = true;
            const material = new PBRMaterial("bent", scene);
            material.fillMode = fillMode;
            const mesh = CreatePlane("plane", {}, scene);
            mesh.material = material;
            material.bentNormalTexture = new Texture(null, scene);
            material.ambientTexture = new Texture(null, scene);
            scene.environmentTexture = new RenderTargetTexture("environment", 16, scene);
            vi.spyOn(material.ambientTexture, "isReadyOrNotBlocking").mockReturnValue(true);
            vi.spyOn(scene.environmentTexture, "isReadyOrNotBlocking").mockReturnValue(true);
            const bentReady = vi.spyOn(material.bentNormalTexture, "isReadyOrNotBlocking").mockReturnValue(false);

            expect(material.isReadyForSubMesh(mesh, mesh.subMeshes[0])).toBe(false);
            expect(bentReady).toHaveBeenCalledOnce();
        });
    });

    describe("shadow fallbacks", () => {
        afterEach(() => {
            vi.restoreAllMocks();
            scene.dispose();
            subject.dispose();
        });

        type FallbackOptions = { shadows?: boolean; multiview?: boolean; skinned?: boolean; cascadeDebug?: boolean };

        // Skins the mesh on the GPU with one bone.
        const skin = (mesh: Mesh, target: Scene) => {
            const vertexCount = mesh.getTotalVertices();
            const weights = new Float32Array(vertexCount * 4);
            for (let i = 0; i < vertexCount; i++) {
                weights[i * 4] = 1;
            }
            mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, new Float32Array(vertexCount * 4));
            mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
            mesh.skeleton = new Skeleton("skeleton", "skeleton", target);
            new Bone("bone", mesh.skeleton);
            mesh.numBoneInfluencers = 1;
        };

        // The fallbacks a PBR receiver gets in a scene of its own, lit by the given lights: a point light with or without a
        // shadow, or a directional light with a cascaded shadow.
        const fallbacksFor = (lights: (boolean | "cascaded")[], { shadows = true, multiview = false, skinned = false, cascadeDebug = false }: FallbackOptions = {}) => {
            const target = new Scene(subject);
            const caster = CreateBox("caster", {}, target);
            const camera = new FreeCamera("camera", new Vector3(0, 5, -10), target);
            if (multiview) {
                // Only the view count of the camera's output target decides MULTIVIEW.
                camera.outputRenderTarget = { getViewCount: () => 2 } as unknown as RenderTargetTexture;
            }
            lights.forEach((shadow, index) => {
                if (shadow === "cascaded") {
                    // NullEngine reports no CSM support and cannot allocate the depth texture CSM asks for.
                    subject._features.supportCSM = true;
                    vi.spyOn(subject, "_createDepthStencilTexture").mockImplementation(() => new InternalTexture(subject, InternalTextureSource.DepthStencil));
                    const light = new DirectionalLight("light" + index, new Vector3(0, -1, 0), target);
                    const generator = new CascadedShadowGenerator(64, light);
                    generator.debug = cascadeDebug;
                    generator.addShadowCaster(caster);
                    light.shadowEnabled = shadows;
                    return;
                }
                const light = new PointLight("light" + index, new Vector3(index, 2, 0), target);
                if (shadow) {
                    new ShadowGenerator(64, light).addShadowCaster(caster);
                    light.shadowEnabled = shadows;
                }
            });

            const material = new PBRMaterial("mat", target);
            const mesh = CreateBox("receiver", {}, target);
            if (skinned) {
                skin(mesh, target);
            }
            mesh.receiveShadows = true;
            mesh.material = material;

            const addFallback = vi.spyOn(EffectFallbacks.prototype, "addFallback");
            const addFallbackBeforeCPUSkinning = vi.spyOn(EffectFallbacks.prototype, "addFallbackBeforeCPUSkinning");
            // The effect can compile on the null engine before the test reduces its fallbacks, which unbinds the mesh from them:
            // keep it bound, as it is while a compilation fails.
            vi.spyOn(EffectFallbacks.prototype, "unBindMesh").mockImplementation(() => {});
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            const calls = addFallback.mock.calls.map(([rank, name]) => ({ rank, name }));
            const fallbacks = addFallback.mock.contexts[0] as EffectFallbacks;
            const beforeCPUSkinning = addFallbackBeforeCPUSkinning.mock.calls.map(([, name]) => name);
            vi.restoreAllMocks();
            return {
                calls,
                fallbacks,
                beforeCPUSkinning,
                mesh,
                effect: mesh.subMeshes[0].effect!,
                rankOf: (define: string) => calls.filter(({ name }) => name === define).map(({ rank }) => rank),
                definesAt: (rank: number) => calls.filter((call) => call.rank === rank).map(({ name }) => name),
                // The fallbacks other than the shadows', one rank lower for every rank the shadows take.
                withoutShadows: (shadowRanks: number) => calls.filter(({ name }) => !name.startsWith("SHADOW")).map(({ rank, name }) => ({ rank: rank - shadowRanks, name })),
            };
        };

        it("falls back to dropping every shadow first, and keeps its other fallbacks in their order after them", () => {
            // Two shadowed lights around an unshadowed one.
            const { calls, rankOf, definesAt, beforeCPUSkinning, withoutShadows } = fallbacksFor([true, false, true]);

            // The first retry removes the shadows and nothing else, and it goes before CPU skinning.
            expect(rankOf("SHADOW0")).toEqual([0]);
            expect(Math.min(...calls.map(({ rank }) => rank))).toBe(0);
            expect(definesAt(0).sort()).toEqual(["SHADOW0", "SHADOW2"]);
            expect(beforeCPUSkinning.sort()).toEqual(["SHADOW0", "SHADOW2"]);
            // The first light is never removed, and the others only after the shadows.
            expect(rankOf("LIGHT0")).toEqual([]);
            expect(rankOf("LIGHT1")[0]).toBeGreaterThan(0);
            // Every other fallback has the rank it has without the shadows, plus one.
            const unshadowed = fallbacksFor([true, false, true], { shadows: false });
            expect(unshadowed.beforeCPUSkinning).toEqual([]);
            expect(withoutShadows(1)).toEqual(unshadowed.calls);
        });

        it("falls back to dropping a single light's shadow on its own", () => {
            const { rankOf, definesAt, withoutShadows } = fallbacksFor([true]);

            expect(definesAt(0)).toEqual(["SHADOW0"]);
            // HandleFallbacksForShadows returns 0 with a single light: what follows it still comes after the shadow,
            // with the rank it has without the shadow, plus one.
            expect(rankOf("SPECULARTERM")[0]).toBeGreaterThan(0);
            expect(withoutShadows(1)).toEqual(fallbacksFor([true], { shadows: false }).calls);
        });

        it("falls back to dropping the shadows, and never multiview", () => {
            const { effect, rankOf, definesAt } = fallbacksFor([true], { multiview: true });

            expect(effect.defines).toContain("#define MULTIVIEW");
            expect(definesAt(0)).toEqual(["SHADOW0"]);
            // A single-view program cannot draw into the two views of a multiview target.
            expect(rankOf("MULTIVIEW")).toEqual([]);
            expect(fallbacksFor([true], { multiview: true, shadows: false }).rankOf("MULTIVIEW")).toEqual([]);
        });

        it.each([
            ["GLSL", lightUboDeclarationGLSL.shader, lightFragmentGLSL.shader],
            ["WGSL", lightUboDeclarationWGSL.shader, lightFragmentWGSL.shader],
        ])("falls back to dropping a cascaded shadow with its cascades and its debug color in %s", (_language, declaration, lightFragment) => {
            // The vertex shader writes the cascades' varyings under SHADOWCSM alone, so it goes with SHADOW.
            const { rankOf } = fallbacksFor([false, "cascaded"]);
            expect(rankOf("SHADOW1")).toEqual([0]);
            expect(rankOf("SHADOWCSM1")).toEqual([0]);
            expect(rankOf("SHADOWCSMDEBUG1")).toEqual([]);
            expect(rankOf("SHADOW0")).toEqual([]);

            // The shadow's code declares the cascade debug color, and lightFragment reads it under SHADOWCSMDEBUG alone, so it
            // goes with SHADOW too.
            expect(declaration.indexOf("#ifdef SHADOWCSMDEBUG{X}")).toBeGreaterThan(declaration.indexOf("#ifdef SHADOW{X}"));
            expect(lightFragment).toMatch(/#ifdef SHADOWCSMDEBUG\{X\}\s*diffuseBase\+=info\.diffuse\*shadowDebug\{X\};/);
            const debug = fallbacksFor([false, "cascaded"], { cascadeDebug: true });
            expect(debug.definesAt(0).sort()).toEqual(["SHADOW1", "SHADOWCSM1", "SHADOWCSMDEBUG1"]);
        });

        it("adds no fallback before CPU skinning without a shadow", () => {
            const { rankOf, beforeCPUSkinning } = fallbacksFor([true, false], { shadows: false });

            expect(beforeCPUSkinning).toEqual([]);
            expect(rankOf("SHADOW0")).toEqual([]);
            // A mesh skinned on the GPU switches to CPU skinning first, as before.
            const skinned = fallbacksFor([true, false], { shadows: false, skinned: true });
            const reduced = skinned.fallbacks.reduce(skinned.effect.defines, skinned.effect);
            expect(reduced).toContain("#define NUM_BONE_INFLUENCERS 0\n");
            expect(skinned.mesh.computeBonesUsingShaders).toBe(false);
        });

        it("drops the shadow, then switches a receiver skinned on the GPU to CPU skinning, then removes the rest in its order", () => {
            // A shadowed light and an unshadowed one.
            const { fallbacks, effect, mesh, calls } = fallbacksFor([true, false], { skinned: true });
            expect(fallbacks).toBeInstanceOf(EffectFallbacks);
            expect(effect.defines).toContain("#define NUM_BONE_INFLUENCERS 1\n");
            expect(effect.defines).toContain("#define SHADOW0\n");
            expect(effect.defines).toContain("#define LIGHT1\n");

            // Each retry, with the defines it removed, whether the mesh is still skinned on the GPU, and whether the effect forced CPU skinning.
            const steps: { removed: string[]; gpuSkinning: boolean; forcedToCPU: boolean }[] = [];
            let defines = effect.defines;
            while (fallbacks.hasMoreFallbacks && steps.length < 20) {
                const reduced = fallbacks.reduce(defines, effect);
                const lines = reduced.split("\n");
                steps.push({
                    removed: defines.split("\n").filter((line) => line.trim() && !lines.includes(line)),
                    gpuSkinning: mesh.computeBonesUsingShaders,
                    forcedToCPU: effect._bonesComputationForcedToCPU,
                });
                defines = reduced;
            }

            // The first retry drops the shadow alone, and keeps the mesh skinned on the GPU.
            expect(steps[0]).toEqual({ removed: ["#define SHADOW0"], gpuSkinning: true, forcedToCPU: false });
            // CPU skinning stays a fallback for when dropping the shadow is not enough.
            expect(steps[1]).toEqual({ removed: ["#define NUM_BONE_INFLUENCERS 1"], gpuSkinning: false, forcedToCPU: true });
            expect(defines).toContain("#define NUM_BONE_INFLUENCERS 0\n");
            // Then every other rank, in the order the material gave them, the second light's included. A rank without a fallback
            // still takes a retry. The first light stays.
            const maxRank = Math.max(...calls.map(({ rank }) => rank));
            const expected = Array.from({ length: maxRank }, (_, index) => calls.filter(({ rank }) => rank === index + 1).map(({ name }) => name));
            expect(steps.slice(2).map(({ removed }) => removed.map((line) => line.split(" ")[1]).sort())).toEqual(expected.map((names) => names.sort()));
            expect(steps.slice(2).some(({ removed }) => removed.includes("#define LIGHT1"))).toBe(true);
            expect(defines).toContain("#define LIGHT0\n");
        });
    });

    describe("anisotropic direct specular", () => {
        it.each([
            [
                "GLSL",
                pbrDirectLightingFunctionsGLSL.shader,
                lightFragmentGLSL.shader,
                pbrClusteredLightingFunctionsGLSL.shader,
                "computeAnisotropicSpecularLighting(preLightingInfo info,vec3 V,vec3 N,vec3 T,vec3 B,float anisotropy,vec3 reflectance0,vec3 fresnel,",
            ],
            [
                "WGSL",
                pbrDirectLightingFunctionsWGSL.shader,
                lightFragmentWGSL.shader,
                pbrClusteredLightingFunctionsWGSL.shader,
                "computeAnisotropicSpecularLighting(info: preLightingInfo,V: vec3f,N: vec3f,T: vec3f,B: vec3f,anisotropy: f32,reflectance0: vec3f,fresnel: vec3f,",
            ],
        ])("uses the Fresnel the isotropic lobe computes in %s", (_language, functions, lightFragment, clusteredLighting, signature) => {
            // The Fresnel carries the conductor model (OpenPBR F82) and the specular weight, so the anisotropic lobe takes it
            // as computed instead of evaluating its own Schlick term.
            expect(functions).toContain(signature);
            expect(functions).not.toMatch(/fresnelSchlickGGX(?:Vec3)?\(info\.VdotH,reflectance0,reflectance90\)/);
            expect(lightFragment).toContain("anisotropicOut.anisotropy,clearcoatOut.specularEnvironmentR0,coloredFresnel,AARoughnessFactors.x,");
            expect(clusteredLighting).toContain("anisotropicOut.anisotropy,specularEnvironmentR0,coloredFresnel,AARoughnessFactor,");
        });
    });

    describe("getAnimatables", () => {
        let material: PBRMaterial;

        beforeEach(() => {
            material = new PBRMaterial("mat", scene);
        });

        it("should return an empty array when no any textures setup", () => {
            expect(material.getAnimatables()).toEqual([]);
        });

        it("should return an empty array when material has no any textures with animation", () => {
            material.albedoTexture = new Texture("texture.jpg", scene);
            material.ambientTexture = new Texture("texture.jpg", scene);
            material.opacityTexture = new Texture("texture.jpg", scene);
            material.reflectionTexture = new Texture("texture.jpg", scene);
            material.emissiveTexture = new Texture("texture.jpg", scene);
            material.reflectivityTexture = new Texture("texture.jpg", scene);
            material.metallicTexture = new Texture("texture.jpg", scene);
            material.metallicReflectanceTexture = new Texture("texture.jpg", scene);
            material.reflectanceTexture = new Texture("texture.jpg", scene);
            material.microSurfaceTexture = new Texture("texture.jpg", scene);
            material.bumpTexture = new Texture("texture.jpg", scene);
            material.lightmapTexture = new Texture("texture.jpg", scene);
            material.refractionTexture = new Texture("texture.jpg", scene);

            expect(material.getAnimatables()).toEqual([]);
        });

        it("should return an array with all available textures with animation", () => {
            const animParams = ["anim", "name", 1, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE] as const;

            material.albedoTexture = new Texture("albedoTexture.jpg", scene);
            material.albedoTexture.animations = [new Animation(...animParams)];

            material.ambientTexture = new Texture("ambientTexture.jpg", scene);
            material.ambientTexture.animations = [new Animation(...animParams)];

            material.opacityTexture = new Texture("opacityTexture.jpg", scene);
            material.opacityTexture.animations = [new Animation(...animParams)];

            material.reflectionTexture = new Texture("reflectionTexture.jpg", scene);
            material.reflectionTexture.animations = [new Animation(...animParams)];

            material.emissiveTexture = new Texture("emissiveTexture.jpg", scene);
            material.emissiveTexture.animations = [new Animation(...animParams)];

            material.reflectivityTexture = new Texture("reflectivityTexture.jpg", scene);
            material.reflectivityTexture.animations = [new Animation(...animParams)];

            material.metallicTexture = new Texture("metallicTexture.jpg", scene);
            material.metallicTexture.animations = [new Animation(...animParams)];

            material.metallicReflectanceTexture = new Texture("metallicReflectanceTexture.jpg", scene);
            material.metallicReflectanceTexture.animations = [new Animation(...animParams)];

            material.reflectanceTexture = new Texture("reflectanceTexture.jpg", scene);
            material.reflectanceTexture.animations = [new Animation(...animParams)];

            material.microSurfaceTexture = new Texture("microSurfaceTexture.jpg", scene);
            material.microSurfaceTexture.animations = [new Animation(...animParams)];

            material.bumpTexture = new Texture("bumpTexture.jpg", scene);
            material.bumpTexture.animations = [new Animation(...animParams)];

            material.lightmapTexture = new Texture("lightmapTexture.jpg", scene);
            material.lightmapTexture.animations = [new Animation(...animParams)];

            material.refractionTexture = new Texture("refractionTexture.jpg", scene);
            material.refractionTexture.animations = [new Animation(...animParams)];

            // By some reason not all textures can have animations, it's commented out
            expect(material.getAnimatables().map((x) => (x as Texture).url)).toEqual([
                "refractionTexture.jpg",
                "albedoTexture.jpg",
                "ambientTexture.jpg",
                "opacityTexture.jpg",
                "reflectionTexture.jpg",
                "emissiveTexture.jpg",
                // "reflectivityTexture.jpg",
                "metallicTexture.jpg",
                "bumpTexture.jpg",
                "lightmapTexture.jpg",
                "metallicReflectanceTexture.jpg",
                "reflectanceTexture.jpg",
                "microSurfaceTexture.jpg",
            ]);
        });

        it("should return reflectivity texture when metallic texture is not set", () => {
            material.reflectivityTexture = new Texture("reflectivityTexture.jpg", scene);
            material.reflectivityTexture.animations = [new Animation("anim", "name", 1, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE)];

            expect(material.getAnimatables().map((x) => (x as Texture).url)).toEqual(["reflectivityTexture.jpg"]);
        });
    });

    describe("getActiveTextures", () => {
        let material: PBRMaterial;

        beforeEach(() => {
            material = new PBRMaterial("mat", scene);
        });

        it("should return all textures", () => {
            material.albedoTexture = new Texture("albedoTexture.jpg", scene);
            material.ambientTexture = new Texture("ambientTexture.jpg", scene);
            material.opacityTexture = new Texture("opacityTexture.jpg", scene);
            material.reflectionTexture = new Texture("reflectionTexture.jpg", scene);
            material.emissiveTexture = new Texture("emissiveTexture.jpg", scene);
            material.reflectivityTexture = new Texture("reflectivityTexture.jpg", scene);
            material.metallicTexture = new Texture("metallicTexture.jpg", scene);
            material.metallicReflectanceTexture = new Texture("metallicReflectanceTexture.jpg", scene);
            material.reflectanceTexture = new Texture("reflectanceTexture.jpg", scene);
            material.microSurfaceTexture = new Texture("microSurfaceTexture.jpg", scene);
            material.bumpTexture = new Texture("bumpTexture.jpg", scene);
            material.lightmapTexture = new Texture("lightmapTexture.jpg", scene);
            material.refractionTexture = new Texture("refractionTexture.jpg", scene);

            const textures = material.getActiveTextures();

            expect(textures.map((x) => x.getInternalTexture()?.url)).toEqual([
                // Texture from default Material
                "refractionTexture.jpg",

                // PBR specific textures
                "albedoTexture.jpg",
                "ambientTexture.jpg",
                "opacityTexture.jpg",
                "reflectionTexture.jpg",
                "emissiveTexture.jpg",
                "reflectivityTexture.jpg",
                "metallicTexture.jpg",
                "metallicReflectanceTexture.jpg",
                "reflectanceTexture.jpg",
                "microSurfaceTexture.jpg",
                "bumpTexture.jpg",
                "lightmapTexture.jpg",
            ]);
        });

        it("should return an empty array if no textures", () => {
            const textures = material.getActiveTextures();
            expect(textures).toEqual([]);
        });
    });

    describe("hasTexture", () => {
        let material: PBRMaterial;
        let texture: Texture;

        beforeEach(() => {
            material = new PBRMaterial("mat", scene);
            texture = new Texture("texture.jpg", scene);
        });

        it("should return false when texture not defined", () => {
            expect(material.hasTexture(texture)).toEqual(false);
        });

        it("should return true when albedo texture is defined", () => {
            material.albedoTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when ambient texture is defined", () => {
            material.ambientTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when opacity texture is defined", () => {
            material.opacityTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when reflection texture is defined", () => {
            material.reflectionTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when emissive texture is defined", () => {
            material.emissiveTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when reflectivity texture is defined", () => {
            material.reflectivityTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when metallic texture is defined", () => {
            material.metallicTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when metallic reflection texture is defined", () => {
            material.metallicReflectanceTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when reflectance texture is defined", () => {
            material.reflectanceTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when microsurface texture is defined", () => {
            material.microSurfaceTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when bump texture is defined", () => {
            material.bumpTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when lightmap texture is defined", () => {
            material.lightmapTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });

        it("should return true when refraction texture is defined", () => {
            material.refractionTexture = texture;
            expect(material.hasTexture(texture)).toEqual(true);
        });
    });

    describe("setPrePassRenderer", () => {
        let material: PBRMaterial;

        beforeEach(() => {
            material = new PBRMaterial("mat", scene);
        });

        it("should scene prePassRenderer be disabled by default", () => {
            expect(scene.prePassRenderer).toBeUndefined();
        });

        it("should set prepass renderer when scattering enable", () => {
            material.subSurface.isScatteringEnabled = true;
            material.setPrePassRenderer();

            expect(scene.prePassRenderer).toBeDefined();
        });

        it("should not set prepass renderer when refraction disabled", () => {
            material.subSurface.isScatteringEnabled = false;
            material.setPrePassRenderer();

            expect(scene.prePassRenderer).toBeUndefined();
        });

        it("should enable subSurfaceConfiguration when PrePassRenderer supported (WebGL2)", () => {
            expect(scene.subSurfaceConfiguration?.enabled).toBeFalsy();

            vi.spyOn(PrePassRenderer.prototype, "isSupported", "get").mockReturnValue(true);

            material.subSurface.isScatteringEnabled = true;
            material.setPrePassRenderer();

            expect(scene.subSurfaceConfiguration?.enabled).toBeTruthy();
        });
    });

    describe("dispose", () => {
        let material: PBRMaterial;

        beforeEach(() => {
            material = new PBRMaterial("mat", scene);
        });

        describe("textures disposal", () => {
            let albedoTextureDisposeSpy: MockInstance;
            let ambientTextureDisposeSpy: MockInstance;
            let opacityTextureDisposeSpy: MockInstance;
            let reflectionTextureDisposeSpy: MockInstance;
            let emissiveTextureDisposeSpy: MockInstance;
            let reflectivityTextureDisposeSpy: MockInstance;
            let metallicTextureDisposeSpy: MockInstance;
            let metallicReflectanceTextureDisposeSpy: MockInstance;
            let reflectanceTextureDisposeSpy: MockInstance;
            let microSurfaceTextureDisposeSpy: MockInstance;
            let bumpTextureDisposeSpy: MockInstance;
            let lightmapTextureDisposeSpy: MockInstance;
            let refractionTextureDisposeSpy: MockInstance;

            beforeEach(() => {
                material.albedoTexture = new Texture("texture.jpg", scene);
                albedoTextureDisposeSpy = vi.spyOn(material.albedoTexture, "dispose");

                material.ambientTexture = new Texture("texture.jpg", scene);
                ambientTextureDisposeSpy = vi.spyOn(material.ambientTexture, "dispose");

                material.opacityTexture = new Texture("texture.jpg", scene);
                opacityTextureDisposeSpy = vi.spyOn(material.opacityTexture, "dispose");

                material.reflectionTexture = new Texture("texture.jpg", scene);
                reflectionTextureDisposeSpy = vi.spyOn(material.reflectionTexture, "dispose");

                material.emissiveTexture = new Texture("texture.jpg", scene);
                emissiveTextureDisposeSpy = vi.spyOn(material.emissiveTexture, "dispose");

                material.reflectivityTexture = new Texture("texture.jpg", scene);
                reflectivityTextureDisposeSpy = vi.spyOn(material.reflectivityTexture, "dispose");

                material.metallicTexture = new Texture("texture.jpg", scene);
                metallicTextureDisposeSpy = vi.spyOn(material.metallicTexture, "dispose");

                material.metallicReflectanceTexture = new Texture("texture.jpg", scene);
                metallicReflectanceTextureDisposeSpy = vi.spyOn(material.metallicReflectanceTexture, "dispose");

                material.reflectanceTexture = new Texture("texture.jpg", scene);
                reflectanceTextureDisposeSpy = vi.spyOn(material.reflectanceTexture, "dispose");

                material.microSurfaceTexture = new Texture("texture.jpg", scene);
                microSurfaceTextureDisposeSpy = vi.spyOn(material.microSurfaceTexture, "dispose");

                material.bumpTexture = new Texture("texture.jpg", scene);
                bumpTextureDisposeSpy = vi.spyOn(material.bumpTexture, "dispose");

                material.lightmapTexture = new Texture("texture.jpg", scene);
                lightmapTextureDisposeSpy = vi.spyOn(material.lightmapTexture, "dispose");

                material.refractionTexture = new Texture("texture.jpg", scene);
                refractionTextureDisposeSpy = vi.spyOn(material.refractionTexture, "dispose");
            });

            it("should dispose all textures", () => {
                material.dispose(true, true);

                expect(albedoTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(ambientTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(opacityTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(reflectionTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(emissiveTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(reflectivityTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(metallicTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(metallicReflectanceTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(reflectanceTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(microSurfaceTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(bumpTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(lightmapTextureDisposeSpy).toHaveBeenCalledTimes(1);
                expect(refractionTextureDisposeSpy).toHaveBeenCalledTimes(1);
            });

            it("should not dispose textures when forceDisposeTextures is false", () => {
                material.dispose(true, false);

                expect(albedoTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(ambientTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(opacityTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(reflectionTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(emissiveTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(reflectivityTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(metallicTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(metallicReflectanceTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(reflectanceTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(microSurfaceTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(bumpTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(lightmapTextureDisposeSpy).toHaveBeenCalledTimes(0);
                expect(refractionTextureDisposeSpy).toHaveBeenCalledTimes(0);
            });
        });

        it("should not dispose environment BRDF texture if it used as environment texture in the scene", () => {
            const texture = new Texture("texture.jpg", scene);

            scene.environmentBRDFTexture = texture;
            material.environmentBRDFTexture = texture;

            const environmentTextureDisposeSpy = vi.spyOn(material.environmentBRDFTexture, "dispose");
            const textureDisposeSpy = vi.spyOn(texture, "dispose");

            material.dispose(true, true);

            expect(environmentTextureDisposeSpy).toHaveBeenCalledTimes(0);
            expect(textureDisposeSpy).toHaveBeenCalledTimes(0);
        });

        it("should dispose environment BRDF texture if it not used as environment texture in the scene", () => {
            const texture = new Texture("texture.jpg", scene);

            material.environmentBRDFTexture = texture;

            const environmentTextureDisposeSpy = vi.spyOn(material.environmentBRDFTexture, "dispose");
            const textureDisposeSpy = vi.spyOn(texture, "dispose");

            material.dispose(true, true);

            expect(environmentTextureDisposeSpy).toHaveBeenCalledTimes(1);
            expect(textureDisposeSpy).toHaveBeenCalledTimes(1);
        });

        it("should not dispose environment BRDF texture if it used as environment texture in the scene and forceDisposeTextures is false", () => {
            const texture = new Texture("texture.jpg", scene);

            scene.environmentBRDFTexture = texture;
            material.environmentBRDFTexture = texture;

            const environmentTextureDisposeSpy = vi.spyOn(material.environmentBRDFTexture, "dispose");
            const textureDisposeSpy = vi.spyOn(texture, "dispose");

            material.dispose(true, false);

            expect(environmentTextureDisposeSpy).toHaveBeenCalledTimes(0);
            expect(textureDisposeSpy).toHaveBeenCalledTimes(0);
        });

        it("should dispose render targets", () => {
            material.reflectionTexture = new RenderTargetTexture("renderTarget", 512, scene);

            const renderingTextures = material.getRenderTargetTextures!();
            expect(renderingTextures?.length).toBe(1);

            material.dispose();

            expect(renderingTextures?.length).toBe(0);
        });

        it("should remove image processing observer", () => {
            const imageProcessingConfiguration = new ImageProcessingConfiguration();

            material.imageProcessingConfiguration = imageProcessingConfiguration;

            const imageProcessingRemoveSpy = vi.spyOn(imageProcessingConfiguration.onUpdateParameters, "remove");

            material.dispose();

            expect(imageProcessingRemoveSpy).toHaveBeenCalledTimes(1);
        });
    });
});
