import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { Effect } from "core/Materials/effect";
import { Material } from "core/Materials/material";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { Scene } from "core/scene";

import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import "core/Rendering/depthRendererSceneComponent";
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";

const transparencyModes = [
    ["opaque", Material.MATERIAL_OPAQUE],
    ["alpha test", Material.MATERIAL_ALPHATEST],
    ["alpha blend", Material.MATERIAL_ALPHABLEND],
    ["alpha test and blend", Material.MATERIAL_ALPHATESTANDBLEND],
] as const;

const testsAlpha = (mode: number) => mode === Material.MATERIAL_ALPHATEST || mode === Material.MATERIAL_ALPHATESTANDBLEND;

describe("OpenPBRMaterial alpha test texture", () => {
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
        // Some tests spy on Effect.prototype, which every effect shares.
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const createTexture = (hasAlpha = true, isReady = true) => {
        const texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
        texture.hasAlpha = hasAlpha;
        // The null engine never uploads the texture; the shadow generator waits for the texture to be ready.
        vi.spyOn(texture, "isReady").mockReturnValue(isReady);
        return texture;
    };

    // The base color texture as the glTF loader sets it up for a masked or blended material.
    const withBaseColorAlpha = (material: OpenPBRMaterial, isReady = true) => {
        material.baseColorTexture = createTexture(true, isReady);
        material._useAlphaFromBaseColorTexture = true;
        return material.baseColorTexture;
    };

    describe("needAlphaTestingForMesh", () => {
        it.each(transparencyModes)("follows the %s transparency mode, whatever the textures", (_, mode) => {
            const material = new OpenPBRMaterial("mat", scene);
            const mesh = CreateGround("ground", { width: 1, height: 1 }, scene);
            material.transparencyMode = mode;

            expect(material.needAlphaTestingForMesh(mesh)).toBe(testsAlpha(mode));

            withBaseColorAlpha(material);
            material.geometryOpacityTexture = createTexture();

            expect(material.needAlphaTestingForMesh(mesh)).toBe(testsAlpha(mode));
        });
    });

    describe("getAlphaTestTexture", () => {
        it.each(transparencyModes)("is null without an alpha texture in the %s transparency mode", (_, mode) => {
            const material = new OpenPBRMaterial("mat", scene);
            material.transparencyMode = mode;

            expect(material.getAlphaTestTexture()).toBeNull();
            expect(material._getRedChannelAlphaTestTexture()).toBeNull();

            // A base color texture whose alpha the color pass does not use.
            material.baseColorTexture = createTexture();
            expect(material.getAlphaTestTexture()).toBeNull();
            material._useAlphaFromBaseColorTexture = true;
            material.baseColorTexture.hasAlpha = false;
            expect(material.getAlphaTestTexture()).toBeNull();
            expect(material._getRedChannelAlphaTestTexture()).toBeNull();
        });

        it.each(transparencyModes)("is the base color texture when the %s transparency mode uses its alpha", (_, mode) => {
            const material = new OpenPBRMaterial("mat", scene);
            material.transparencyMode = mode;
            const baseColorTexture = withBaseColorAlpha(material);

            // As in the color pass, an opaque material ignores the base color alpha.
            expect(material.getAlphaTestTexture()).toBe(mode === Material.MATERIAL_OPAQUE ? null : baseColorTexture);
            expect(material._getRedChannelAlphaTestTexture()).toBeNull();
        });

        it.each(transparencyModes)("leaves the geometry opacity texture, read from its red channel, to the passes that can read it in the %s transparency mode", (_, mode) => {
            const material = new OpenPBRMaterial("mat", scene);
            material.transparencyMode = mode;
            const geometryOpacityTexture = createTexture(false);
            material.geometryOpacityTexture = geometryOpacityTexture;

            // The passes that only read the alpha channel of getAlphaTestTexture() must not read this texture.
            expect(material.getAlphaTestTexture()).toBeNull();
            expect(material._getRedChannelAlphaTestTexture()).toBe(geometryOpacityTexture);

            // The color pass alpha tests the geometry opacity texture, not the base color alpha, when it has both.
            withBaseColorAlpha(material);
            expect(material.getAlphaTestTexture()).toBeNull();
            expect(material._getRedChannelAlphaTestTexture()).toBe(geometryOpacityTexture);

            material.geometryOpacityTexture = null;
            expect(material.getAlphaTestTexture()).toBe(mode === Material.MATERIAL_OPAQUE ? null : material.baseColorTexture);
            expect(material._getRedChannelAlphaTestTexture()).toBeNull();
        });

        it.each(transparencyModes)(
            "is the geometry opacity texture, read from its alpha channel, when useGeometryOpacityFromTextureAlpha is set in the %s transparency mode",
            (_, mode) => {
                const material = new OpenPBRMaterial("mat", scene);
                material.transparencyMode = mode;
                const geometryOpacityTexture = createTexture();
                material.geometryOpacityTexture = geometryOpacityTexture;
                material.useGeometryOpacityFromTextureAlpha = true;

                // The passes that read the alpha channel of getAlphaTestTexture() read the channel the color pass reads.
                expect(material.getAlphaTestTexture()).toBe(geometryOpacityTexture);
                expect(material._getRedChannelAlphaTestTexture()).toBeNull();

                // The color pass alpha tests the geometry opacity texture, not the base color alpha, when it has both.
                withBaseColorAlpha(material);
                expect(material.getAlphaTestTexture()).toBe(geometryOpacityTexture);
                expect(material._getRedChannelAlphaTestTexture()).toBeNull();

                // Back to the red channel.
                material.useGeometryOpacityFromTextureAlpha = false;
                expect(material.getAlphaTestTexture()).toBeNull();
                expect(material._getRedChannelAlphaTestTexture()).toBe(geometryOpacityTexture);

                // Without a geometry opacity texture, the selection changes nothing.
                material.useGeometryOpacityFromTextureAlpha = true;
                material.geometryOpacityTexture = null;
                expect(material.getAlphaTestTexture()).toBe(mode === Material.MATERIAL_OPAQUE ? null : material.baseColorTexture);
                expect(material._getRedChannelAlphaTestTexture()).toBeNull();
            }
        );

        it("is null while scene textures are disabled, as the color pass then samples no texture", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            const baseColorTexture = withBaseColorAlpha(material);

            scene.texturesEnabled = false;
            expect(material.getAlphaTestTexture()).toBeNull();
            material.geometryOpacityTexture = createTexture(false);
            expect(material._getRedChannelAlphaTestTexture()).toBeNull();

            material.useGeometryOpacityFromTextureAlpha = true;
            expect(material.getAlphaTestTexture()).toBeNull();
            expect(material._getRedChannelAlphaTestTexture()).toBeNull();

            scene.texturesEnabled = true;
            expect(material.getAlphaTestTexture()).toBe(material.geometryOpacityTexture);
            material.useGeometryOpacityFromTextureAlpha = false;
            expect(material._getRedChannelAlphaTestTexture()).toBe(material.geometryOpacityTexture);
            material.geometryOpacityTexture = null;
            expect(material.getAlphaTestTexture()).toBe(baseColorTexture);
        });
    });

    describe("_getAlphaTestFactor", () => {
        // Act as a WebGL2 engine, which supports texture repetition.
        beforeEach(() => {
            (engine as unknown as { _webGLVersion: number })._webGLVersion = 2;
        });

        const alphaTestedMaterial = () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            material.geometryOpacity = 0.5;
            return material;
        };

        it("is the geometry opacity when the color pass alpha tests the base color alpha", () => {
            const material = alphaTestedMaterial();
            withBaseColorAlpha(material);
            expect(material._getAlphaTestFactor()).toBe(0.5);
        });

        it("is the geometry opacity times the level of the geometry opacity texture, whose red channel the color pass alpha tests", () => {
            const material = alphaTestedMaterial();
            withBaseColorAlpha(material);
            material.geometryOpacityTexture = createTexture(false);
            material.geometryOpacityTexture.level = 0.5;
            expect(material._getAlphaTestFactor()).toBe(0.25);
        });

        it("is the geometry opacity times the level of the geometry opacity texture, whose alpha channel the color pass alpha tests", () => {
            const material = alphaTestedMaterial();
            withBaseColorAlpha(material);
            material.geometryOpacityTexture = createTexture();
            material.geometryOpacityTexture.level = 0.5;
            material.useGeometryOpacityFromTextureAlpha = true;
            expect(material._getAlphaTestFactor()).toBe(0.25);
        });

        // The depth passes sample the alpha test texture alone, so they keep testing it alone when the color pass's
        // sample or alpha test differs from theirs.
        it.each([
            ["a custom shader", (material: OpenPBRMaterial) => (material.customShaderNameResolve = (shaderName) => shaderName)],
            ["the alpha test debug view, which skips the alpha test", (material: OpenPBRMaterial) => (material.debugMode = 88)],
            ["texture repetition", (material: OpenPBRMaterial) => (material.textureRepetitionMode = Constants.TEXTURE_REPETITION_HEX_TILING)],
        ])("is 1 with %s", (_name, configure) => {
            const material = alphaTestedMaterial();
            withBaseColorAlpha(material);
            configure(material);
            expect(material._getAlphaTestFactor()).toBe(1);
        });

        // OpenPBR does not apply the parallax offset, so with parallax the color pass still alpha tests the geometry
        // opacity times the texture at the plain UV: a geometry opacity of 0.25 and a texture alpha of 1 fall under a
        // cutoff of 0.5, and the depth passes must cut the surface out too.
        it.each([
            ["parallax", false],
            ["parallax occlusion", true],
        ])("is the geometry opacity with %s, which does not move the color pass's sample", (_name, useParallaxOcclusion) => {
            const material = alphaTestedMaterial();
            material.geometryOpacity = 0.25;
            withBaseColorAlpha(material);
            material.geometryNormalTexture = createTexture();
            material.useParallax = true;
            material.useParallaxOcclusion = useParallaxOcclusion;
            expect(material._getAlphaTestFactor()).toBe(0.25);

            material.geometryOpacityTexture = createTexture(false);
            material.geometryOpacityTexture.level = 0.5;
            expect(material._getAlphaTestFactor()).toBe(0.125);
        });

        it("is the geometry opacity with texture repetition on WebGL1, which does not support it", () => {
            (engine as unknown as { _webGLVersion: number })._webGLVersion = 1;
            const material = alphaTestedMaterial();
            withBaseColorAlpha(material);
            material.textureRepetitionMode = Constants.TEXTURE_REPETITION_HEX_TILING;
            expect(material._getAlphaTestFactor()).toBe(0.5);
        });
    });

    describe("stock passes", () => {
        let mesh: Mesh;
        let material: OpenPBRMaterial;
        let createEffect: MockInstance<Engine["createEffect"]>;

        beforeEach(() => {
            const camera = new FreeCamera("camera", new Vector3(0, 5, -5), scene);
            scene.activeCamera = camera;
            mesh = CreateGround("ground", { width: 1, height: 1 }, scene);
            material = new OpenPBRMaterial("mat", scene);
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            material.alphaCutOff = 0.25;
            mesh.material = material;

            createEffect = vi.spyOn(engine, "createEffect");
        });

        const lastDefines = () => (createEffect.mock.calls[createEffect.mock.calls.length - 1][1] as { defines?: string }).defines ?? "";

        type ShadowOptions = {
            useOpacityTextureForTransparentShadow?: boolean;
            enableSoftTransparentShadow?: boolean;
            customShaderOptions?: ShadowGenerator["customShaderOptions"];
        };
        // The generator of the last shadowDefinesAsync call.
        let generator: ShadowGenerator;

        // The defines of the shadow map of a caster, once the shadow generator is ready to draw it.
        const shadowDefinesAsync = async (options: ShadowOptions = {}) => {
            generator = new ShadowGenerator(64, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
            generator.useOpacityTextureForTransparentShadow = !!options.useOpacityTextureForTransparentShadow;
            generator.enableSoftTransparentShadow = !!options.enableSoftTransparentShadow;
            generator.customShaderOptions = options.customShaderOptions!;
            // As the shadow generator does, draw a blended caster as a transparent one.
            const isTransparent = material.needAlphaBlendingForMesh(mesh);
            createEffect.mockClear();
            // The shadow map shaders load asynchronously.
            await vi.waitFor(() => {
                expect(generator.isReady(mesh.subMeshes[0], false, isTransparent)).toBe(true);
            });
            return lastDefines();
        };

        const depthDefinesAsync = async () => {
            const depthRenderer = scene.enableDepthRenderer();
            createEffect.mockClear();
            await vi.waitFor(() => {
                depthRenderer.isReady(mesh.subMeshes[0], false);
                expect(createEffect).toHaveBeenCalled();
            });
            return lastDefines();
        };

        it("alpha test the base color alpha in the shadow and depth maps", async () => {
            withBaseColorAlpha(material);

            const shadowDefines = await shadowDefinesAsync();
            expect(shadowDefines).toContain("#define ALPHATEXTURE");
            expect(shadowDefines).toContain("#define ALPHATESTVALUE 0.25");
            expect(shadowDefines).not.toContain("#define ALPHAFROMRED");

            const depthDefines = await depthDefinesAsync();
            expect(depthDefines).toContain("#define ALPHATEST");
            expect(depthDefines).not.toContain("#define ALPHAFROMRED");
        });

        it("alpha test the red channel of the geometry opacity texture in the shadow and depth maps", async () => {
            material.geometryOpacityTexture = createTexture(false);

            const shadowDefines = await shadowDefinesAsync();
            expect(shadowDefines).toContain("#define ALPHATEXTURE");
            expect(shadowDefines).toContain("#define ALPHATESTVALUE 0.25");
            expect(shadowDefines).toContain("#define ALPHAFROMRED");

            const depthDefines = await depthDefinesAsync();
            expect(depthDefines).toContain("#define ALPHATEST");
            expect(depthDefines).toContain("#define ALPHAFROMRED");
        });

        it.each([
            ["", {}],
            [", when the shadow generator uses the opacity texture", { useOpacityTextureForTransparentShadow: true }],
        ])("alpha test the alpha channel of the geometry opacity texture in the shadow and depth maps when the material reads it%s", async (_name, options) => {
            const texture = (material.geometryOpacityTexture = createTexture());
            material.useGeometryOpacityFromTextureAlpha = true;

            const shadowDefines = await shadowDefinesAsync(options);
            expect(shadowDefines).toContain("#define ALPHATEXTURE");
            expect(shadowDefines).toContain("#define ALPHATESTVALUE 0.25");
            expect(shadowDefines).toContain("#define ALPHATESTFACTOR");
            expect(shadowDefines).not.toContain("#define ALPHAFROMRED");
            expect((generator as unknown as { _opacityTexture: unknown })._opacityTexture).toBe(texture);

            const depthDefines = await depthDefinesAsync();
            expect(depthDefines).toContain("#define ALPHATEST");
            expect(depthDefines).not.toContain("#define ALPHAFROMRED");

            // Back to the red channel, on the same material.
            material.useGeometryOpacityFromTextureAlpha = false;
            expect(await shadowDefinesAsync(options)).toContain("#define ALPHAFROMRED");
            expect(await depthDefinesAsync()).toContain("#define ALPHAFROMRED");
        });

        it("alpha test the geometry opacity texture in the shadow map when it uses the opacity texture", async () => {
            material.geometryOpacityTexture = createTexture(false);

            const shadowDefines = await shadowDefinesAsync({ useOpacityTextureForTransparentShadow: true });
            expect(shadowDefines).toContain("#define ALPHATEXTURE");
            expect(shadowDefines).toContain("#define ALPHAFROMRED");
        });

        it("alpha test the base color alpha in the shadow map when it uses the opacity texture, which OpenPBR does not have", async () => {
            withBaseColorAlpha(material);

            const shadowDefines = await shadowDefinesAsync({ useOpacityTextureForTransparentShadow: true });
            expect(shadowDefines).toContain("#define ALPHATEXTURE");
            expect(shadowDefines).toContain("#define ALPHATESTVALUE 0.25");
            expect(shadowDefines).not.toContain("#define ALPHAFROMRED");
        });

        it("multiply the alpha test factor into the alpha that the shadow map alpha tests", async () => {
            withBaseColorAlpha(material);

            expect(await shadowDefinesAsync()).toContain("#define ALPHATESTFACTOR");
        });

        // A hard transparent shadow is solid: as before OpenPBR had an alpha test texture, it does not wait for one.
        it.each([
            ["base color alpha", () => withBaseColorAlpha(material, false)],
            ["a geometry opacity texture", () => (material.geometryOpacityTexture = createTexture(false, false))],
        ])("do not sample %s for the hard shadow of a blended caster", async (_name, configure) => {
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            configure();

            expect(await shadowDefinesAsync()).not.toContain("#define ALPHATEXTURE");
        });

        // A caster that blends without alpha testing gets the texture that the transparent shadow options select, as for any
        // material: getAlphaTestTexture(), which is null with a geometry opacity texture, or else the opacity texture, which
        // OpenPBR does not have.
        it("give base color alpha to a custom shader for the hard shadow of a blended caster", async () => {
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            const texture = withBaseColorAlpha(material);

            // The stock shader under another name: a custom shader may read the texture whatever the stock shader does with it.
            expect(await shadowDefinesAsync({ customShaderOptions: { shaderName: "shadowMap" } })).toContain("#define ALPHATEXTURE");
            expect((generator as unknown as { _opacityTexture: unknown })._opacityTexture).toBe(texture);
        });

        it("dither the soft shadow of a blended caster with base color alpha, without alpha testing it", async () => {
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            withBaseColorAlpha(material);

            const shadowDefines = await shadowDefinesAsync({ enableSoftTransparentShadow: true });
            expect(shadowDefines).toContain("#define ALPHATEXTURE");
            expect(shadowDefines).not.toContain("#define ALPHAFROMRED");
            expect(shadowDefines).not.toContain("#define ALPHATESTVALUE");
            expect(shadowDefines).not.toContain("#define ALPHATESTFACTOR");
        });

        it.each([
            ["a geometry opacity texture, which getAlphaTestTexture() does not return", {}, () => (material.geometryOpacityTexture = createTexture(false, false))],
            ["base color alpha when the shadow generator uses the opacity texture", { useOpacityTextureForTransparentShadow: true }, () => withBaseColorAlpha(material, false)],
        ])("dither the soft shadow of a blended caster without sampling, or waiting for, %s", async (_name, options, configure) => {
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            configure();

            expect(await shadowDefinesAsync({ ...options, enableSoftTransparentShadow: true })).not.toContain("#define ALPHATEXTURE");
        });

        it("dither the soft shadow of a blended caster with the red channel of the geometry opacity texture when the shadow generator uses the opacity texture", async () => {
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            withBaseColorAlpha(material);
            const texture = (material.geometryOpacityTexture = createTexture(false));

            const shadowDefines = await shadowDefinesAsync({ useOpacityTextureForTransparentShadow: true, enableSoftTransparentShadow: true });
            expect(shadowDefines).toContain("#define ALPHATEXTURE");
            expect(shadowDefines).toContain("#define ALPHAFROMRED");
            expect(shadowDefines).not.toContain("#define ALPHATESTVALUE");
            expect(shadowDefines).not.toContain("#define ALPHATESTFACTOR");
            expect((generator as unknown as { _opacityTexture: unknown })._opacityTexture).toBe(texture);

            // As for the opacity texture of any material, the shadow map waits for it.
            vi.mocked(texture.isReady).mockReturnValue(false);
            expect(generator.isReady(mesh.subMeshes[0], false, true)).toBe(false);
        });

        it.each([
            ["", false],
            [", when the shadow generator uses the opacity texture", true],
        ])(
            "dither the soft shadow of a blended caster with the alpha channel of the geometry opacity texture when the material reads it%s",
            async (_name, useOpacityTextureForTransparentShadow) => {
                material.transparencyMode = Material.MATERIAL_ALPHABLEND;
                withBaseColorAlpha(material);
                const texture = (material.geometryOpacityTexture = createTexture());
                material.useGeometryOpacityFromTextureAlpha = true;

                const shadowDefines = await shadowDefinesAsync({ useOpacityTextureForTransparentShadow, enableSoftTransparentShadow: true });
                expect(shadowDefines).toContain("#define ALPHATEXTURE");
                expect(shadowDefines).not.toContain("#define ALPHAFROMRED");
                expect(shadowDefines).not.toContain("#define ALPHATESTVALUE");
                expect((generator as unknown as { _opacityTexture: unknown })._opacityTexture).toBe(texture);
            }
        );

        it("dither the soft shadow of a blended caster with the luminance of a texture that gets its alpha from RGB", async () => {
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            withBaseColorAlpha(material).getAlphaFromRGB = true;
            // Look at the ground, so that the shadow generator draws it.
            (scene.activeCamera as FreeCamera).setTarget(Vector3.Zero());
            const generator = new ShadowGenerator(64, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
            generator.transparencyShadow = true;
            generator.enableSoftTransparentShadow = true;
            generator.addShadowCaster(mesh);
            const setFloat2 = vi.spyOn(Effect.prototype, "setFloat2");
            const alphaFromRGBValues = () =>
                setFloat2.mock.calls
                    .filter(([uniform], call) => uniform === "softTransparentShadowSM" && (setFloat2.mock.contexts[call] as Effect).name === "shadowMap")
                    .map(([, , y]) => y);
            await vi.waitFor(() => {
                scene.render();
                expect(alphaFromRGBValues()).not.toEqual([]);
            });
            expect(new Set(alphaFromRGBValues())).toEqual(new Set([1]));
        });

        // The soft transparent shadow of a blended caster takes the luminance of a texture that gets its alpha from RGB, unless
        // the material chose the channel it reads: with useGeometryOpacityFromTextureAlpha, it reads the alpha whatever
        // getAlphaFromRGB says. Without a geometry opacity texture, the base color texture's luminance is the control.
        it.each([
            ["the alpha channel of the geometry opacity texture", true, false, 0],
            ["the alpha channel of the geometry opacity texture, when the shadow generator uses the opacity texture", true, true, 0],
            ["the luminance of the base color texture, as a control", false, false, 1],
        ])("dither the soft shadow of a blended caster with %s", async (_name, withOpacityTexture, useOpacityTextureForTransparentShadow, expected) => {
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            withBaseColorAlpha(material).getAlphaFromRGB = true;
            if (withOpacityTexture) {
                material.geometryOpacityTexture = createTexture();
                material.geometryOpacityTexture.getAlphaFromRGB = true;
                material.useGeometryOpacityFromTextureAlpha = true;
            }
            (scene.activeCamera as FreeCamera).setTarget(Vector3.Zero());
            const generator = new ShadowGenerator(64, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
            generator.transparencyShadow = true;
            generator.enableSoftTransparentShadow = true;
            generator.useOpacityTextureForTransparentShadow = useOpacityTextureForTransparentShadow;
            generator.addShadowCaster(mesh);
            const setFloat2 = vi.spyOn(Effect.prototype, "setFloat2");
            const alphaFromRGBValues = () =>
                setFloat2.mock.calls
                    .filter(([uniform], call) => uniform === "softTransparentShadowSM" && (setFloat2.mock.contexts[call] as Effect).name === "shadowMap")
                    .map(([, , y]) => y);
            await vi.waitFor(() => {
                scene.render();
                expect(alphaFromRGBValues()).not.toEqual([]);
            });
            expect(new Set(alphaFromRGBValues())).toEqual(new Set([expected]));
            expect((generator as unknown as { _opacityTexture: unknown })._opacityTexture).toBe(withOpacityTexture ? material.geometryOpacityTexture : material.baseColorTexture);
        });

        it("bind the geometry opacity as the depth renderer's alpha test factor", async () => {
            withBaseColorAlpha(material);
            material.geometryOpacity = 0.5;
            // Look at the ground, so that the depth renderer draws it.
            (scene.activeCamera as FreeCamera).setTarget(Vector3.Zero());
            // A geometry opacity under 1 makes the material blend, and the depth renderer only draws blended meshes when asked to.
            scene.enableDepthRenderer().forceDepthWriteTransparentMeshes = true;
            const setFloat = vi.spyOn(Effect.prototype, "setFloat");
            // Count only the depth renderer's effect, so a value bound by another pass can't satisfy the test.
            const depthFactors = () =>
                setFloat.mock.calls
                    .filter(([uniform], call) => uniform === "alphaTestFactor" && (setFloat.mock.contexts[call] as Effect).name === "depth")
                    .map(([, value]) => value);
            await vi.waitFor(() => {
                scene.render();
                expect(depthFactors()).toContain(0.5);
            });
        });

        it("do not alpha test an opaque material", async () => {
            material.transparencyMode = Material.MATERIAL_OPAQUE;
            withBaseColorAlpha(material);

            const shadowDefines = await shadowDefinesAsync();
            expect(shadowDefines).not.toContain("#define ALPHATEXTURE");

            const depthDefines = await depthDefinesAsync();
            expect(depthDefines).not.toContain("#define ALPHATEST");
        });

        describe("with an alpha test that discards the whole caster, without a texture", () => {
            // Whether the shadow generator goes on to draw the caster: it checks that it is ready first.
            const drawsCaster = (configure: (generator: ShadowGenerator) => void = () => {}) => {
                const generator = new ShadowGenerator(64, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
                configure(generator);
                const isReady = vi.spyOn(generator, "isReady").mockReturnValue(false);
                // A sub mesh is drawn once per frame: start a new one.
                scene.incrementRenderId();
                (generator as unknown as { _renderSubMeshForShadowMap(subMesh: Mesh["subMeshes"][0]): void })._renderSubMeshForShadowMap(mesh.subMeshes[0]);
                return isReady.mock.calls.length > 0;
            };

            beforeEach(() => {
                // Below the cutoff of 0.25.
                material.geometryOpacity = 0.1;
            });

            it("leave it out of the stock shadow map", () => {
                expect(drawsCaster()).toBe(false);
            });

            it("draw it once its geometry opacity is above the cutoff", () => {
                material.geometryOpacity = 0.5;
                expect(drawsCaster()).toBe(true);
            });

            it("let customAllowRendering change its material before leaving it out", () => {
                const allowRendering = vi.fn(() => {
                    material.geometryOpacity = 0.5;
                    return true;
                });
                expect(drawsCaster((generator) => (generator.customAllowRendering = allowRendering))).toBe(true);
                expect(allowRendering).toHaveBeenCalledTimes(1);
            });

            it("let a custom shadow shader draw it", () => {
                expect(drawsCaster((generator) => (generator.customShaderOptions = { shaderName: "customShadowMap" }))).toBe(true);
            });
        });
    });
});
