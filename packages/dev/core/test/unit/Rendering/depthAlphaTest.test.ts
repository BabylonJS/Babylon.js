import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VertexBuffer } from "core/Buffers/buffer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { ShaderStore } from "core/Engines/shaderStore";
import { Effect } from "core/Materials/effect";
import { FresnelParameters } from "core/Materials/fresnelParameters";
import { Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

import "core/Rendering/depthRendererSceneComponent";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import "core/ShadersWGSL/depth.fragment";
import "core/Shaders/geometry.vertex";
import "core/ShadersWGSL/geometry.vertex";

describe("Alpha test in the depth passes", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    function preprocess(source: string, defines: string[], isFragment: boolean, includesShadersStore: Record<string, string>, platformName: string): string {
        const options = {
            defines: defines.map((define) => `#define ${define}`),
            indexParameters: {},
            isFragment,
            shouldUseHighPrecisionShader: true,
            supportsUniformBuffers: true,
            shadersRepository: "",
            includesShadersStore,
            processor: null,
            version: "300",
            platformName,
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        } as unknown as _IProcessingOptions;
        let out = "";
        PreProcess(source, options, (code) => (out = code), engine);
        return out;
    }

    describe("DepthRenderer", () => {
        let mesh: Mesh;
        let material: StandardMaterial;
        let texture: RawTexture;

        beforeEach(() => {
            const camera = new FreeCamera("camera", new Vector3(0, 5, -0.001), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;
            mesh = CreateGround("ground", { width: 1, height: 1 }, scene);
            mesh.setVerticesData(VertexBuffer.UV2Kind, mesh.getVerticesData(VertexBuffer.UVKind)!);
            texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
            texture.hasAlpha = true;
            material = new StandardMaterial("mat", scene);
            material.diffuseTexture = texture;
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            mesh.material = material;
        });

        const createdEffectOptionsAsync = async () => {
            const createEffect = vi.spyOn(engine, "createEffect");
            const depthRenderer = scene.enableDepthRenderer();
            // The depth shaders load asynchronously.
            await vi.waitFor(() => {
                depthRenderer.isReady(mesh.subMeshes[0], false);
                expect(createEffect).toHaveBeenCalled();
            });
            return createEffect.mock.calls[createEffect.mock.calls.length - 1][1] as { defines: string; uniformsNames: string[] };
        };

        it.each([
            [0, false],
            [1, true],
            // The depth passes only read the first two UV sets, and fall back to the second one for the others, as before.
            [2, true],
        ])("reads the UV set of the alpha test texture, with coordinates index %d, when the mesh has two", async (coordinatesIndex, definesSecondUVSet) => {
            texture.coordinatesIndex = coordinatesIndex;

            const { defines } = await createdEffectOptionsAsync();
            expect(defines).toContain("#define ALPHATEST");
            expect(defines).toContain("#define UV1");
            // The depth vertex shader reads the second UV set whenever UV2 is defined.
            expect(defines.split("\n").includes("#define UV2")).toBe(definesSecondUVSet);
        });

        it("does not get the alpha test texture of a submesh that is not alpha tested", async () => {
            material.transparencyMode = Material.MATERIAL_OPAQUE;
            const getAlphaTestTexture = vi.spyOn(material, "getAlphaTestTexture");

            const { defines } = await createdEffectOptionsAsync();
            expect(defines).not.toContain("#define ALPHATEST");
            expect(getAlphaTestTexture).not.toHaveBeenCalled();
        });

        it("reads the second UV set of a mesh that has no first one", async () => {
            mesh.removeVerticesData(VertexBuffer.UVKind);

            const { defines } = await createdEffectOptionsAsync();
            const lines = defines.split("\n");
            expect(lines).toContain("#define ALPHATEST");
            expect(lines).not.toContain("#define UV1");
            expect(lines).toContain("#define UV2");
        });

        it("declares the alpha cutoff and alpha test factor uniforms", async () => {
            const { uniformsNames } = await createdEffectOptionsAsync();
            expect(uniformsNames).toContain("alphaCutOff");
            expect(uniformsNames).toContain("alphaTestFactor");
        });

        // Count only the depth renderer's effect, so a value bound by another pass can't satisfy the test.
        const spyOnDepthFloats = (name: string) => {
            scene.enableDepthRenderer();
            const setFloat = vi.spyOn(Effect.prototype, "setFloat");
            return () => setFloat.mock.calls.filter(([uniform], call) => uniform === name && (setFloat.mock.contexts[call] as Effect).name === "depth").map(([, value]) => value);
        };

        it("binds the material's alpha cutoff", async () => {
            material.alphaCutOff = 0.25;
            const depthCutOffs = spyOnDepthFloats("alphaCutOff");
            await vi.waitFor(() => {
                scene.render();
                expect(depthCutOffs()).toContain(0.25);
            });
        });

        it("binds the material alpha as the alpha test factor of a material that alpha tests it", async () => {
            material.alpha = 0.5;
            material.useAlphaFromDiffuseTexture = true;
            const depthFactors = spyOnDepthFloats("alphaTestFactor");
            await vi.waitFor(() => {
                scene.render();
                expect(depthFactors()).toContain(0.5);
            });
        });
    });

    describe("Alpha test factor", () => {
        const alphaTexture = () => {
            const texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
            texture.hasAlpha = true;
            return texture;
        };

        // Act as a WebGL2 engine, which supports parallax (standard derivatives) and texture repetition.
        beforeEach(() => {
            engine.getCaps().standardDerivatives = true;
            (engine as unknown as { _webGLVersion: number })._webGLVersion = 2;
        });

        it("is the material alpha for a StandardMaterial with a transparency mode, which alpha tests every alpha source", () => {
            const material = new StandardMaterial("mat", scene);
            material.alpha = 0.5;
            material.diffuseTexture = alphaTexture();
            material.useAlphaFromDiffuseTexture = true;
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            expect(material._getAlphaTestFactor()).toBe(0.5);
        });

        it("is 1 for a StandardMaterial with a transparency mode that does not use the diffuse alpha", () => {
            const material = new StandardMaterial("mat", scene);
            material.alpha = 0.5;
            material.diffuseTexture = alphaTexture();
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            expect(material._getAlphaTestFactor()).toBe(1);
        });

        it("is 1 for a StandardMaterial without a transparency mode, which alpha tests the diffuse alpha alone", () => {
            const material = new StandardMaterial("mat", scene);
            material.alpha = 0.5;
            expect(material._getAlphaTestFactor()).toBe(1);
        });

        it("is the material alpha for a PBRMaterial, which always multiplies it in", () => {
            const material = new PBRMaterial("mat", scene);
            material.alpha = 0.5;
            expect(material._getAlphaTestFactor()).toBe(0.5);
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            expect(material._getAlphaTestFactor()).toBe(0.5);
        });

        it("is 1 for a PBRMaterial whose refraction is linked to transparency, which binds its alpha as 1", () => {
            const material = new PBRMaterial("mat", scene);
            material.alpha = 0.5;
            material.subSurface.linkRefractionWithTransparency = true;
            expect(material._getAlphaTestFactor()).toBe(1);
        });

        // The depth passes sample the alpha test texture alone, so they keep testing it alone when other textures or
        // Fresnel terms also make up the alpha.
        it.each([
            ["an opacity texture", (material: StandardMaterial) => (material.opacityTexture = alphaTexture())],
            ["opacity Fresnel", (material: StandardMaterial) => (material.opacityFresnelParameters = new FresnelParameters())],
            ["a custom shader", (material: StandardMaterial) => (material.customShaderNameResolve = (shaderName) => shaderName)],
            // Parallax and texture repetition move the color pass's diffuse sample away from the depth passes' sample.
            [
                "parallax",
                (material: StandardMaterial) => {
                    material.bumpTexture = alphaTexture();
                    material.useParallax = true;
                },
            ],
            [
                "parallax occlusion",
                (material: StandardMaterial) => {
                    material.bumpTexture = alphaTexture();
                    material.useParallax = true;
                    material.useParallaxOcclusion = true;
                },
            ],
            ["texture repetition", (material: StandardMaterial) => (material.textureRepetitionMode = Constants.TEXTURE_REPETITION_HEX_TILING)],
        ])("is 1 for a StandardMaterial with %s", (_name, configure) => {
            const material = new StandardMaterial("mat", scene);
            material.alpha = 0.5;
            material.diffuseTexture = alphaTexture();
            material.useAlphaFromDiffuseTexture = true;
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            configure(material);
            expect(material._getAlphaTestFactor()).toBe(1);
        });

        it("is the material alpha for a StandardMaterial with a bump texture but no parallax, or parallax without a bump texture", () => {
            const material = new StandardMaterial("mat", scene);
            material.alpha = 0.5;
            material.diffuseTexture = alphaTexture();
            material.useAlphaFromDiffuseTexture = true;
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            material.bumpTexture = alphaTexture();
            expect(material._getAlphaTestFactor()).toBe(0.5);
            material.bumpTexture = null;
            material.useParallax = true;
            expect(material._getAlphaTestFactor()).toBe(0.5);
        });

        it("is the material alpha for a PBRMaterial with a bump texture but no parallax, or parallax with the bump map disabled", () => {
            const material = new PBRMaterial("mat", scene);
            material.alpha = 0.5;
            material.bumpTexture = alphaTexture();
            expect(material._getAlphaTestFactor()).toBe(0.5);
            material.useParallax = true;
            material.disableBumpMap = true;
            expect(material._getAlphaTestFactor()).toBe(0.5);
        });

        it("is the material alpha with parallax or texture repetition on an engine that does not support them", () => {
            engine.getCaps().standardDerivatives = false;
            (engine as unknown as { _webGLVersion: number })._webGLVersion = 1;
            const standard = new StandardMaterial("standard", scene);
            standard.alpha = 0.5;
            standard.diffuseTexture = alphaTexture();
            standard.useAlphaFromDiffuseTexture = true;
            standard.transparencyMode = Material.MATERIAL_ALPHATEST;
            standard.bumpTexture = alphaTexture();
            standard.useParallax = true;
            standard.textureRepetitionMode = Constants.TEXTURE_REPETITION_HEX_TILING;
            expect(standard._getAlphaTestFactor()).toBe(0.5);
            const pbr = new PBRMaterial("pbr", scene);
            pbr.alpha = 0.5;
            pbr.albedoTexture = alphaTexture();
            pbr.bumpTexture = alphaTexture();
            pbr.useParallax = true;
            pbr.textureRepetitionMode = Constants.TEXTURE_REPETITION_HEX_TILING;
            expect(pbr._getAlphaTestFactor()).toBe(0.5);
        });

        it("is the material alpha for a StandardMaterial whose opacity texture is disabled", () => {
            const material = new StandardMaterial("mat", scene);
            material.alpha = 0.5;
            material.diffuseTexture = alphaTexture();
            material.useAlphaFromDiffuseTexture = true;
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            material.opacityTexture = alphaTexture();
            StandardMaterial.OpacityTextureEnabled = false;
            try {
                expect(material._getAlphaTestFactor()).toBe(0.5);
            } finally {
                StandardMaterial.OpacityTextureEnabled = true;
            }
        });

        it.each([
            ["an opacity texture", (material: PBRMaterial) => (material.opacityTexture = alphaTexture())],
            [
                "an opacity texture read from RGB",
                (material: PBRMaterial) => {
                    material.opacityTexture = alphaTexture();
                    material.opacityTexture.getAlphaFromRGB = true;
                },
            ],
            ["alpha Fresnel", (material: PBRMaterial) => (material.useAlphaFresnel = true)],
            ["the albedo alpha debug view, which does not alpha test", (material: PBRMaterial) => (material.debugMode = 88)],
            ["linear alpha Fresnel", (material: PBRMaterial) => (material.useLinearAlphaFresnel = true)],
            ["a custom shader", (material: PBRMaterial) => (material.customShaderNameResolve = (shaderName) => shaderName)],
            [
                "parallax",
                (material: PBRMaterial) => {
                    material.albedoTexture = alphaTexture();
                    material.bumpTexture = alphaTexture();
                    material.useParallax = true;
                },
            ],
            [
                "parallax occlusion",
                (material: PBRMaterial) => {
                    material.albedoTexture = alphaTexture();
                    material.bumpTexture = alphaTexture();
                    material.useParallax = true;
                    material.useParallaxOcclusion = true;
                },
            ],
            ["texture repetition", (material: PBRMaterial) => (material.textureRepetitionMode = Constants.TEXTURE_REPETITION_NOISE_BLEND)],
        ])("is 1 for a PBRMaterial with %s", (_name, configure) => {
            const material = new PBRMaterial("mat", scene);
            material.alpha = 0.5;
            configure(material);
            expect(material._getAlphaTestFactor()).toBe(1);
        });
    });

    describe.each([
        ["GLSL", () => ShaderStore.ShadersStore, () => ShaderStore.IncludesShadersStore, "WEBGL2"],
        ["WGSL", () => ShaderStore.ShadersStoreWGSL, () => ShaderStore.IncludesShadersStoreWGSL, "WEBGPU"],
    ] as const)("%s shaders", (_language, getShaders, getIncludes, platformName) => {
        it("compare the depth alpha test texture alpha, times the alpha test factor, against the alpha cutoff uniform", () => {
            const code = preprocess(getShaders()["depthPixelShader"], ["ALPHATEST"], true, getIncludes(), platformName);
            expect(code).toMatch(/\.a\*(uniforms\.)?alphaTestFactor<(uniforms\.)?alphaCutOff/);
            expect(code).not.toContain("<0.4");
        });

        // The preprocessor strips most whitespace from the code.
        const geometryVertex = (defines: string[]) =>
            preprocess(getShaders()["geometryVertexShader"], ["NEED_UV", "UV1", "UV2", "ALPHATEST", ...defines], false, getIncludes(), platformName);

        it("keep the first UV set for a geometry buffer alpha test texture on it, when the mesh has two", () => {
            const code = geometryVertex(["ALPHATEST_UV1"]);
            expect(code).toMatch(/vUV=(vec2\()?\(?(uniforms\.)?diffuseMatrix\*\s*vec4f?\(uvUpdated/);
            expect(code).not.toMatch(/vUV=uv2Updated/);
        });

        it("use the second UV set for a geometry buffer alpha test texture on it", () => {
            const code = geometryVertex(["ALPHATEST_UV2"]);
            expect(code).toMatch(/vUV=(vec2\()?\(?(uniforms\.)?diffuseMatrix\*\s*vec4f?\(uv2Updated/);
        });

        // The geometry buffer only reads the first two UV sets, and falls back to the second one for the others, as before.
        it("fall back to the second UV set for a geometry buffer alpha test texture on a later one", () => {
            const code = geometryVertex(["ALPHATEST_UV3"]);
            expect(code).toMatch(/vUV=uv2Updated/);
        });

        it("fall back to the second UV set for a geometry buffer alpha test texture on the first one, when the mesh has only the second", () => {
            const code = preprocess(getShaders()["geometryVertexShader"], ["NEED_UV", "UV2", "ALPHATEST", "ALPHATEST_UV1"], false, getIncludes(), platformName);
            expect(code).toMatch(/vUV=uv2Updated/);
        });
    });
});
