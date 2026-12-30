import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { Effect } from "core/Materials/effect";
import { type Material } from "core/Materials/material";
import { type MaterialDefines } from "core/Materials/materialDefines";
import { IsTwoChannelTexture } from "core/Materials/materialHelper.functions";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Texture } from "core/Materials/Textures/texture";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import { bumpFragment } from "core/Shaders/ShadersInclude/bumpFragment";
import { openpbrNormalMapFragment } from "core/Shaders/ShadersInclude/openpbrNormalMapFragment";
import { pbrBlockClearcoat } from "core/Shaders/ShadersInclude/pbrBlockClearcoat";
import { bumpFragmentWGSL } from "core/ShadersWGSL/ShadersInclude/bumpFragment";
import { openpbrNormalMapFragmentWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrNormalMapFragment";
import { pbrBlockClearcoatWGSL } from "core/ShadersWGSL/ShadersInclude/pbrBlockClearcoat";
// Loaded up front so the effects that isReadyForSubMesh starts do not import them after the test ends.
import "core/Shaders/default.vertex";
import "core/Shaders/default.fragment";
import "core/Shaders/pbr.vertex";
import "core/Shaders/pbr.fragment";
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

const RGTC2 = Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2;

describe("Two-channel normal maps", () => {
    let engine: Engine;
    let scene: Scene;
    let mesh: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        // Standard and PBR materials only sample a bump texture with derivatives.
        engine.getCaps().standardDerivatives = true;
        scene = new Scene(engine);
        mesh = CreatePlane("plane", {}, scene);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        engine.dispose();
    });

    /**
     * @param format the format of the texture's internal texture, or null for a texture that has none yet
     * @param type the type of the texture's internal texture
     * @param isReady whether the internal texture is loaded
     * @returns a texture loaded from a url, with an internal texture of that format (a NullEngine loads nothing)
     */
    function textureOf(format: number | null, type = Constants.TEXTURETYPE_UNSIGNED_BYTE, isReady = true): Texture {
        const texture = new Texture(null, scene);
        if (format !== null) {
            texture.url = `normal${format}.ktx2`;
            const internalTexture = new InternalTexture(engine, InternalTextureSource.Url);
            internalTexture.url = texture.url;
            internalTexture.width = internalTexture.height = internalTexture.baseWidth = internalTexture.baseHeight = 8;
            internalTexture.format = format;
            internalTexture.type = type;
            internalTexture.isReady = isReady;
            texture._texture = internalTexture;
        }
        return texture;
    }

    describe("IsTwoChannelTexture", () => {
        it.each([
            ["RG8", Constants.TEXTUREFORMAT_RG, Constants.TEXTURETYPE_UNSIGNED_BYTE, true],
            ["RG16F", Constants.TEXTUREFORMAT_RG, Constants.TEXTURETYPE_HALF_FLOAT, true],
            ["RG32F", Constants.TEXTUREFORMAT_RG, Constants.TEXTURETYPE_FLOAT, true],
            ["RG16 unorm", Constants.TEXTUREFORMAT_RG16_UNORM, Constants.TEXTURETYPE_UNSIGNED_SHORT, true],
            ["BC5", RGTC2, Constants.TEXTURETYPE_UNSIGNED_BYTE, true],
            ["RG8 snorm", Constants.TEXTUREFORMAT_RG, Constants.TEXTURETYPE_BYTE, false],
            ["RG16 snorm", Constants.TEXTUREFORMAT_RG16_SNORM, Constants.TEXTURETYPE_SHORT, false],
            ["signed BC5", Constants.TEXTUREFORMAT_COMPRESSED_SIGNED_RED_GREEN_RGTC2, Constants.TEXTURETYPE_UNSIGNED_BYTE, false],
            ["RG integer", Constants.TEXTUREFORMAT_RG_INTEGER, Constants.TEXTURETYPE_UNSIGNED_BYTE, false],
            ["RGB", Constants.TEXTUREFORMAT_RGB, Constants.TEXTURETYPE_UNSIGNED_BYTE, false],
            ["RGBA", Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE, false],
            ["BC4", Constants.TEXTUREFORMAT_COMPRESSED_RED_RGTC1, Constants.TEXTURETYPE_UNSIGNED_BYTE, false],
        ])("tells whether %s is two-channel", (_name, format, type, expected) => {
            expect(IsTwoChannelTexture(textureOf(format, type))).toBe(expected);
        });

        it("is false without a texture or an internal texture", () => {
            expect(IsTwoChannelTexture(null)).toBe(false);
            expect(IsTwoChannelTexture(textureOf(null))).toBe(false);
        });
    });

    interface IMaterialCase {
        name: string;
        create: () => Material;
        setNormalTexture: (material: Material, texture: Texture | null) => void;
        define: string;
        setObjectSpace?: (material: Material, objectSpace: boolean) => void;
        /** Whether the texture is in object space when the material's normal map is */
        followsObjectSpace: boolean;
    }

    const cases: IMaterialCase[] = [
        {
            name: "StandardMaterial's bump texture",
            create: () => new StandardMaterial("standard", scene),
            setNormalTexture: (material, texture) => ((material as StandardMaterial).bumpTexture = texture),
            define: "BUMP_TWOCHANNEL",
            setObjectSpace: (material, objectSpace) => ((material as StandardMaterial).useObjectSpaceNormalMap = objectSpace),
            followsObjectSpace: true,
        },
        {
            name: "PBRMaterial's bump texture",
            create: () => new PBRMaterial("pbr", scene),
            setNormalTexture: (material, texture) => ((material as PBRMaterial).bumpTexture = texture),
            define: "BUMP_TWOCHANNEL",
            setObjectSpace: (material, objectSpace) => ((material as PBRMaterial).useObjectSpaceNormalMap = objectSpace),
            followsObjectSpace: true,
        },
        {
            name: "PBRMaterial's clear coat bump texture",
            create: () => {
                const material = new PBRMaterial("pbrClearCoat", scene);
                material.clearCoat.isEnabled = true;
                return material;
            },
            setNormalTexture: (material, texture) => ((material as PBRMaterial).clearCoat.bumpTexture = texture),
            define: "CLEARCOAT_BUMP_TWOCHANNEL",
            setObjectSpace: (material, objectSpace) => ((material as PBRMaterial).useObjectSpaceNormalMap = objectSpace),
            followsObjectSpace: true,
        },
        {
            name: "OpenPBRMaterial's geometry normal texture",
            create: () => new OpenPBRMaterial("openpbr", scene),
            setNormalTexture: (material, texture) => ((material as OpenPBRMaterial).geometryNormalTexture = texture),
            define: "GEOMETRY_NORMAL_TWOCHANNEL",
            setObjectSpace: (material, objectSpace) => ((material as OpenPBRMaterial).useObjectSpaceNormalMap = objectSpace),
            followsObjectSpace: true,
        },
        {
            name: "OpenPBRMaterial's coat normal texture",
            create: () => new OpenPBRMaterial("openpbrCoat", scene),
            setNormalTexture: (material, texture) => ((material as OpenPBRMaterial).geometryCoatNormalTexture = texture),
            define: "GEOMETRY_COAT_NORMAL_TWOCHANNEL",
            setObjectSpace: (material, objectSpace) => ((material as OpenPBRMaterial).useObjectSpaceNormalMap = objectSpace),
            // The coat normal is always in tangent space.
            followsObjectSpace: false,
        },
    ];

    /**
     * Waits until a condition holds, failing after a deadline.
     * @param condition the condition to wait for
     * @param description what is waited for, for the failure message
     */
    async function waitForAsync(condition: () => boolean, description: string) {
        const deadline = performance.now() + 5000;
        while (!condition()) {
            if (performance.now() > deadline) {
                throw new Error(`Timed out waiting until ${description}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 1));
        }
    }

    /**
     * Prepares the material's defines on a new frame, as rendering does.
     * @param material the material to prepare
     * @returns whether the material is ready, and its defines
     */
    function prepare(material: Material): { ready: boolean; defines: MaterialDefines } {
        mesh.material = material;
        scene.incrementRenderId();
        const ready = material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
        return { ready, defines: mesh.subMeshes[0].materialDefines! };
    }

    for (const testCase of cases) {
        describe(`${testCase.name}`, () => {
            it.each([
                ["RGBA", Constants.TEXTUREFORMAT_RGBA, false],
                ["RG", Constants.TEXTUREFORMAT_RG, true],
                ["BC5", RGTC2, true],
            ])("reconstructs Z for a %s texture only if it is two-channel", (_name, format, expected) => {
                const material = testCase.create();
                testCase.setNormalTexture(material, textureOf(format));
                expect(prepare(material).defines[testCase.define]).toBe(expected);
            });

            it(`${testCase.followsObjectSpace ? "doesn't reconstruct" : "reconstructs"} Z with an object space normal map`, () => {
                const material = testCase.create();
                testCase.setNormalTexture(material, textureOf(RGTC2));
                testCase.setObjectSpace!(material, true);
                expect(prepare(material).defines[testCase.define]).toBe(!testCase.followsObjectSpace);
                testCase.setObjectSpace!(material, false);
                expect(prepare(material).defines[testCase.define]).toBe(true);
            });

            it("follows the texture swapped on the same material", () => {
                const material = testCase.create();
                const rgba = textureOf(Constants.TEXTUREFORMAT_RGBA);
                const sequence: [Texture | null, boolean][] = [
                    [rgba, false],
                    [textureOf(RGTC2), true],
                    [rgba, false],
                    [textureOf(Constants.TEXTUREFORMAT_RG), true],
                    [null, false],
                ];
                for (const [texture, expected] of sequence) {
                    testCase.setNormalTexture(material, texture);
                    expect(prepare(material).defines[testCase.define]).toBe(expected);
                }
            });

            it("follows the format of an image that replaces the texture's own", () => {
                const material = testCase.create();
                const texture = textureOf(Constants.TEXTUREFORMAT_RGBA);
                testCase.setNormalTexture(material, texture);
                expect(prepare(material).defines[testCase.define]).toBe(false);
                expect(texture.replaceImage(textureOf(RGTC2))).toBe(true);
                expect(prepare(material).defines[testCase.define]).toBe(true);
                expect(texture.replaceImage(textureOf(Constants.TEXTUREFORMAT_RGBA))).toBe(true);
                expect(prepare(material).defines[testCase.define]).toBe(false);
            });

            it("doesn't keep drawing with a previous effect that decodes the new texture the other way while the new effect compiles", async () => {
                const material = testCase.create();
                // Shader hot swapping is on, as by default.
                expect(material.allowShaderHotSwapping).toBe(true);
                testCase.setNormalTexture(material, textureOf(Constants.TEXTUREFORMAT_RGBA));
                const isReady = () => {
                    mesh.material = material;
                    scene.incrementRenderId();
                    return material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
                };
                await waitForAsync(isReady, "the effect of the RGBA texture is ready");
                const rgbaEffect = mesh.subMeshes[0].effect!;

                // Hold back the compilation of every other effect.
                const effectIsReady = Effect.prototype.isReady;
                const held = vi.spyOn(Effect.prototype, "isReady").mockImplementation(function (this: Effect) {
                    return this === rgbaEffect && effectIsReady.call(this);
                });
                // A change that keeps the decoding: the previous effect keeps drawing while the new one compiles.
                material.pointsCloud = true;
                expect(isReady()).toBe(true);
                expect(mesh.subMeshes[0].effect).toBe(rgbaEffect);

                // A BC5 texture: the previous effect would decode it as RGB.
                testCase.setNormalTexture(material, textureOf(RGTC2));
                for (let check = 0; check < 3; check++) {
                    expect(isReady()).toBe(false);
                    expect(mesh.subMeshes[0].effect).not.toBe(rgbaEffect);
                }

                held.mockRestore();
                await waitForAsync(isReady, "the effect of the BC5 texture is ready");
                expect(mesh.subMeshes[0].effect!.defines.split("\n")).toContain(`#define ${testCase.define}`);
            });

            it("waits for a texture whose load failed to load again, and reads the format it loads with", () => {
                const material = testCase.create();
                // A NullEngine loads every texture at once: here, each load of the normal texture waits for the test to end it.
                const loads: { internalTexture: InternalTexture; onLoad: (texture: InternalTexture) => void; onError: (message: string, exception: any) => void }[] = [];
                vi.spyOn(engine, "createTexture").mockImplementation((url, _noMipmap, _invertY, _scene, _samplingMode, onLoad, onError) => {
                    const internalTexture = new InternalTexture(engine, InternalTextureSource.Url);
                    internalTexture.url = String(url);
                    loads.push({ internalTexture, onLoad: onLoad!, onError: onError! });
                    return internalTexture;
                });
                const load = (url: string) => loads.find((candidate) => candidate.internalTexture.url === url)!;
                const texture = new Texture("normal.ktx2", scene);
                testCase.setNormalTexture(material, texture);
                expect(prepare(material).ready).toBe(false);

                load("normal.ktx2").onError("not found", null);
                expect(texture.loadingError).toBe(true);
                prepare(material);

                // The retry loads a BC5 texture, after the material is prepared again.
                texture.updateURL("retry.ktx2");
                expect(texture.loadingError).toBe(false);
                expect(prepare(material).ready).toBe(false);
                expect(mesh.subMeshes[0].materialDefines!._areTexturesDirty).toBe(true);
                const retry = load("retry.ktx2");
                retry.internalTexture.format = RGTC2;
                retry.internalTexture.isReady = true;
                retry.onLoad(retry.internalTexture);
                expect(prepare(material).defines[testCase.define]).toBe(true);

                // A retry that fails reports its error too.
                texture.updateURL("again.ktx2");
                load("again.ktx2").onError("not found", null);
                expect(texture.loadingError).toBe(true);
            });

            it("waits for a non-blocking texture to load, as its format is only known then", () => {
                const material = testCase.create();
                const texture = textureOf(Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE, false);
                texture.isBlocking = false;
                testCase.setNormalTexture(material, texture);
                expect(prepare(material).ready).toBe(false);
                expect(mesh.subMeshes[0].materialDefines!._areTexturesDirty).toBe(true);

                // It loads as a BC5 texture.
                texture._texture!.format = RGTC2;
                texture._texture!.isReady = true;
                expect(prepare(material).defines[testCase.define]).toBe(true);
            });
        });
    }

    describe("the shaders", () => {
        const Languages = [
            ["GLSL", "WEBGL2", bumpFragment.shader, pbrBlockClearcoat.shader, openpbrNormalMapFragment.shader],
            ["WGSL", "WEBGPU", bumpFragmentWGSL.shader, pbrBlockClearcoatWGSL.shader, openpbrNormalMapFragmentWGSL.shader],
        ] as const;

        // Runs Babylon's shader preprocessor (the stage that resolves #if/#ifdef) over the include, and tells how each assignment
        // that reads the normal map named decodes it.
        function decodings(source: string, defines: string[], platformName: string, sampler: string): string[] {
            const options = {
                defines: defines.map((define) => `#define ${define}`),
                indexParameters: {},
                isFragment: true,
                shouldUseHighPrecisionShader: true,
                supportsUniformBuffers: true,
                shadersRepository: "",
                includesShadersStore: {},
                processor: null,
                version: "300",
                platformName,
                processingContext: null,
                isNDCHalfZRange: false,
                useReverseDepthBuffer: false,
            } as unknown as _IProcessingOptions;
            let code = "";
            PreProcess(source, options, (processed) => (code = processed), engine);
            return code
                .replace(/\s+/g, "")
                .split(";")
                .filter((statement) => statement.includes(sampler) && statement.includes("="))
                .map((statement) => (/decodeTwoChannelNormal\(/.test(statement) ? "twoChannel" : /perturbNormal\(|\*2\.0-1\.0/.test(statement) ? "rgb" : statement));
        }

        for (const [language, platformName, bump, clearCoat, openpbr] of Languages) {
            it(`in ${language}, decodes the bump texture from its X and Y only with BUMP_TWOCHANNEL`, () => {
                expect(decodings(bump, ["BUMP"], platformName, "bumpSampler")).toEqual(["rgb"]);
                expect(decodings(bump, ["BUMP", "BUMP_TWOCHANNEL"], platformName, "bumpSampler")).toEqual(["twoChannel"]);
                // with a detail map, which blends with the decoded normal
                expect(decodings(bump, ["BUMP", "DETAIL", "DETAIL_NORMALBLENDMETHOD 0"], platformName, "bumpSampler")).toEqual(["rgb"]);
                expect(decodings(bump, ["BUMP", "BUMP_TWOCHANNEL", "DETAIL", "DETAIL_NORMALBLENDMETHOD 0"], platformName, "bumpSampler")).toEqual(["twoChannel"]);
                // an object space normal map has three channels
                expect(decodings(bump, ["BUMP", "BUMP_TWOCHANNEL", "OBJECTSPACE_NORMALMAP"], platformName, "bumpSampler")).toEqual(["rgb"]);
            });

            it(`in ${language}, decodes the clear coat bump texture from its X and Y only with CLEARCOAT_BUMP_TWOCHANNEL`, () => {
                const base = ["CLEARCOAT", "CLEARCOAT_BUMP"];
                expect(decodings(clearCoat, base, platformName, "clearCoatBumpMapData")).toEqual(["rgb"]);
                expect(decodings(clearCoat, [...base, "CLEARCOAT_BUMP_TWOCHANNEL"], platformName, "clearCoatBumpMapData")).toEqual(["twoChannel"]);
                expect(decodings(clearCoat, [...base, "CLEARCOAT_BUMP_TWOCHANNEL", "OBJECTSPACE_NORMALMAP"], platformName, "clearCoatBumpMapData")).toEqual(["rgb"]);
            });

            it(`in ${language}, decodes OpenPBR's normal textures from their X and Y only with their two-channel define`, () => {
                const geometry = (defines: string[]) => decodings(openpbr, ["GEOMETRY_NORMAL", ...defines], platformName, "geometryNormalSampler");
                expect(geometry([])).toEqual(["rgb"]);
                expect(geometry(["GEOMETRY_NORMAL_TWOCHANNEL"])).toEqual(["twoChannel"]);
                expect(geometry(["GEOMETRY_NORMAL_TWOCHANNEL", "DETAIL", "DETAIL_NORMALBLENDMETHOD 0"])).toEqual(["twoChannel"]);
                expect(geometry(["GEOMETRY_NORMAL_TWOCHANNEL", "OBJECTSPACE_NORMALMAP"])).toEqual(["rgb"]);
                // the coat normal and the geometry normal each follow their own define
                const coat = (defines: string[]) => decodings(openpbr, ["GEOMETRY_COAT_NORMAL", ...defines], platformName, "geometryCoatNormalSampler");
                expect(coat([])).toEqual(["rgb"]);
                expect(coat(["GEOMETRY_COAT_NORMAL_TWOCHANNEL"])).toEqual(["twoChannel"]);
                expect(coat(["GEOMETRY_NORMAL_TWOCHANNEL"])).toEqual(["rgb"]);
            });
        }
    });
});
