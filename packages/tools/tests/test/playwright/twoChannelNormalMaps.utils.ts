import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { bc5Block, createKtx2, VK_FORMAT_BC5_UNORM_BLOCK } from "./ktx2RawTextures.utils";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// The tangent space X and Y of the normal of each 4x4 quadrant of an 8x8 normal map, as bytes, in block row order: four
// normals tilted from 30 to 50 degrees in different directions.
const QuadrantXY: [number, number][] = [
    [200, 128],
    [60, 170],
    [128, 50],
    [180, 205],
];

/**
 * @param xy the X and Y bytes of a normal
 * @returns the Z of the unit normal with that X and Y, in [0, 1] as an RGB normal map stores it
 */
function encodedZ([r, g]: [number, number]): number {
    const x = (r / 255) * 2 - 1;
    const y = (g / 255) * 2 - 1;
    return Math.sqrt(Math.max(0, 1 - x * x - y * y)) * 0.5 + 0.5;
}

// The X and Y bytes of each texel of the 8x8 normal map, in row order: those of the quadrant it is in
const TexelXY = Array.from({ length: 64 }, (_, texel) => QuadrantXY[((texel >> 5) << 1) | ((texel & 7) >> 2)]);

/** The same normals as a BC5 KTX2 file: each quadrant is a block whose endpoints are its X and Y, with all indices 0 */
const Bc5NormalMap = () => createKtx2(VK_FORMAT_BC5_UNORM_BLOCK, 8, [Buffer.concat(QuadrantXY.map(([r, g]) => bc5Block([r, g, 0, 255])))]);

/** A material and the normal texture of it that the tests set */
type MaterialCase = "standard" | "pbr" | "pbrClearCoat" | "openpbr" | "openpbrCoat";

// The define that selects the reconstruction of Z for the normal texture each case sets
const TwoChannelDefines: Record<MaterialCase, string> = {
    standard: "BUMP_TWOCHANNEL",
    pbr: "BUMP_TWOCHANNEL",
    pbrClearCoat: "CLEARCOAT_BUMP_TWOCHANNEL",
    openpbr: "GEOMETRY_NORMAL_TWOCHANNEL",
    openpbrCoat: "GEOMETRY_COAT_NORMAL_TWOCHANNEL",
};

/**
 * Renders a lit sphere with each material in turn, swapping its normal texture over time on the same material: a float RGBA
 * normal map, then the same normals in a two-channel texture (RG8, or BC5 loaded from a KTX2 file), then the RGBA map again, then no
 * normal map. The two-channel texture stores X and Y only, so the material must rebuild Z: it must render as the RGBA map
 * does, and only its effect must reconstruct Z. Without that, Z reads 0 and decodes to -1, which turns the normals away from
 * the light. The flat render checks that the normal map changes the image, and a non-black clear color that the sphere is
 * drawn. The BC5 texture is created for each material as it is set, non-blocking, so the material sees it before it loads
 * and must wait for its format. The swap back to the RGBA map is also checked with shader hot swapping and the compilation of
 * the new effect held back: the material must not stay ready with the effect that decodes two channels.
 * @param engineName the engine to run the test with
 */
export function evaluateTwoChannelNormalMapsTests(engineName: "webgl2" | "webgpu") {
    for (const format of ["RG", "BC5"] as const) {
        test(`${format} normal maps render as their RGBA equivalent (${engineName})`, async ({ page }) => {
            // A shader that fails to compile logs its source with the error: keep the lines that name the error.
            const errors: string[] = [];
            page.on("console", (message) => {
                if (message.type() === "error") {
                    for (const line of message.text().split("\n")) {
                        if (/error/i.test(line)) {
                            errors.push(line);
                        }
                    }
                }
            });
            await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
            await page.route("**/twoChannelNormal/*.ktx2", async (route) => await route.fulfill({ contentType: "image/ktx2", body: Bc5NormalMap() }));
            await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
            await page.waitForSelector("#babylon-canvas");
            await page.waitForFunction(() => !!window.BABYLON?.Engine);
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
            if (engineName === "webgpu") {
                // the block compressed formats are an optional feature of the device
                await page.evaluate(async () => {
                    const canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
                    window.engine = await window.BABYLON.WebGPUEngine.CreateAsync(canvas, { antialias: false, enableAllFeatures: true });
                    window.engine.getCaps().parallelShaderCompile = undefined;
                });
            } else {
                await page.evaluate(evaluateInitEngine, { engineName });
            }

            try {
                const result = await page.evaluate(
                    async ({ format, texelXY, texelZ, cases, defines, baseUrl }) => {
                        const BABYLON = window.BABYLON;
                        const engine = window.engine!;
                        if (format === "BC5") {
                            // whether the device has the format, asked of the device rather than of the engine capabilities
                            const missing = engine.isWebGPU
                                ? !(engine as any)._device.features.has("texture-compression-bc")
                                    ? "texture-compression-bc"
                                    : null
                                : !(engine as any)._gl.getExtension("EXT_texture_compression_rgtc")
                                  ? "EXT_texture_compression_rgtc"
                                  : null;
                            if (missing) {
                                return { missing };
                            }
                        }

                        const scene = new BABYLON.Scene(engine);
                        scene.clearColor = new BABYLON.Color4(0.2, 0.3, 0.5, 1);
                        const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -3), scene);
                        camera.setTarget(BABYLON.Vector3.Zero());
                        const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0.5, -0.5, 0.7), scene);
                        light.intensity = 1.5;
                        const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 32 }, scene);

                        const size = 64;
                        const target = new BABYLON.RenderTargetTexture("target", size, scene);
                        target.activeCamera = camera;
                        target.renderList = [sphere];

                        const nearest = BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE;
                        // The reference holds the same X and Y, and Z in full float, so that it doesn't round Z as 8 bits would.
                        const rgba = BABYLON.RawTexture.CreateRGBATexture(
                            new Float32Array(texelXY.flatMap(([r, g], texel) => [r / 255, g / 255, texelZ[texel], 1])),
                            8,
                            8,
                            scene,
                            false,
                            false,
                            nearest,
                            BABYLON.Constants.TEXTURETYPE_FLOAT
                        );
                        const rg = new BABYLON.RawTexture(
                            new Uint8Array(texelXY.flat()),
                            8,
                            8,
                            BABYLON.Constants.TEXTUREFORMAT_RG,
                            scene,
                            false,
                            false,
                            nearest,
                            BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE
                        );

                        let compilationError: string | null = null;
                        const render = async (renderCase: string) => {
                            // Each render is a new frame, so the material prepares its defines again.
                            scene.incrementRenderId();
                            const deadline = performance.now() + 10000;
                            while (!target.isReadyForRendering()) {
                                if (compilationError !== null) {
                                    throw new Error(compilationError);
                                }
                                if (performance.now() > deadline) {
                                    throw new Error(`Not ready after 10 s with ${renderCase}`);
                                }
                                await new Promise((resolve) => setTimeout(resolve, 16));
                                scene.incrementRenderId();
                            }
                            target.render();
                            const pixels = new Uint8Array(size * size * 4);
                            const read = await target.readPixels(0, 0, pixels, true, false);
                            if (!read) {
                                throw new Error(`No pixels read with ${renderCase}`);
                            }
                            if (compilationError !== null) {
                                throw new Error(compilationError);
                            }
                            const effect = (sphere.subMeshes[0] as any)._getDrawWrapper(target.renderPassId)?.effect;
                            return { pixels: Array.from(pixels), defines: (effect?.defines as string | undefined) ?? "" };
                        };
                        const maxDifference = (a: number[], b: number[]) => a.reduce((max, value, index) => Math.max(max, Math.abs(value - b[index])), 0);
                        const pixelsDiffering = (a: number[], b: number[], threshold: number) => {
                            let count = 0;
                            for (let pixel = 0; pixel < a.length; pixel += 4) {
                                if (Math.max(Math.abs(a[pixel] - b[pixel]), Math.abs(a[pixel + 1] - b[pixel + 1]), Math.abs(a[pixel + 2] - b[pixel + 2])) > threshold) {
                                    count++;
                                }
                            }
                            return count;
                        };
                        const clear = Array.from({ length: size * size }, () => [51, 77, 128, 255]).flat();

                        const results: Record<string, unknown> = {};
                        for (const materialCase of cases) {
                            let material: InstanceType<typeof BABYLON.Material>;
                            let setNormalTexture: (texture: InstanceType<typeof BABYLON.BaseTexture> | null) => void;
                            switch (materialCase) {
                                case "standard": {
                                    const standard = new BABYLON.StandardMaterial("standard", scene);
                                    standard.specularPower = 32;
                                    setNormalTexture = (texture) => (standard.bumpTexture = texture);
                                    material = standard;
                                    break;
                                }
                                case "pbr": {
                                    const pbr = new BABYLON.PBRMaterial("pbr", scene);
                                    pbr.albedoColor = BABYLON.Color3.White();
                                    pbr.metallic = 0;
                                    pbr.roughness = 0.4;
                                    setNormalTexture = (texture) => (pbr.bumpTexture = texture);
                                    material = pbr;
                                    break;
                                }
                                case "pbrClearCoat": {
                                    // A black base leaves mostly the coat highlight, which follows the coat normal.
                                    const pbr = new BABYLON.PBRMaterial("pbrClearCoat", scene);
                                    pbr.albedoColor = BABYLON.Color3.Black();
                                    pbr.metallic = 0;
                                    pbr.roughness = 1;
                                    pbr.clearCoat.isEnabled = true;
                                    pbr.clearCoat.roughness = 0.3;
                                    setNormalTexture = (texture) => (pbr.clearCoat.bumpTexture = texture);
                                    material = pbr;
                                    break;
                                }
                                case "openpbr": {
                                    const openpbr = new BABYLON.OpenPBRMaterial("openpbr", scene);
                                    openpbr.specularRoughness = 0.4;
                                    setNormalTexture = (texture) => (openpbr.geometryNormalTexture = texture);
                                    material = openpbr;
                                    break;
                                }
                                case "openpbrCoat": {
                                    // A black base without a specular lobe leaves only the coat highlight.
                                    const openpbr = new BABYLON.OpenPBRMaterial("openpbrCoat", scene);
                                    openpbr.baseColor = BABYLON.Color3.Black();
                                    openpbr.specularWeight = 0;
                                    openpbr.coatWeight = 1;
                                    openpbr.coatRoughness = 0.3;
                                    setNormalTexture = (texture) => (openpbr.geometryCoatNormalTexture = texture);
                                    material = openpbr;
                                    break;
                                }
                            }
                            // Render with the shader the current inputs require, not the previous one while it compiles, except
                            // where hot swapping is tested.
                            material.allowShaderHotSwapping = false;
                            material.onError = (_effect, errors) => {
                                compilationError ??= `Failed to compile ${materialCase}: ${errors}`;
                            };
                            sphere.material = material;

                            setNormalTexture(rgba);
                            const rgbaRender = await render(`${materialCase} with the RGBA normal map`);
                            let twoChannel: InstanceType<typeof BABYLON.BaseTexture>;
                            if (format === "RG") {
                                twoChannel = rg;
                            } else {
                                // A texture of its own for each case, loading when it is set
                                const bc5 = new BABYLON.Texture(`${baseUrl}/twoChannelNormal/${materialCase}.ktx2`, scene, {
                                    noMipmap: true,
                                    invertY: false,
                                    samplingMode: nearest,
                                });
                                bc5.isBlocking = false;
                                twoChannel = bc5;
                            }
                            setNormalTexture(twoChannel);
                            const twoChannelRender = await render(`${materialCase} with the ${format} normal map`);
                            const twoChannelFormat = twoChannel.getInternalTexture()?.format;

                            // With shader hot swapping, as by default, and the compilation of every other effect held back: the
                            // effect that decodes two channels may keep drawing while nothing changes, but not once the RGBA map is
                            // bound in place of the two-channel one.
                            const twoChannelEffect = (sphere.subMeshes[0] as any)._getDrawWrapper(target.renderPassId)?.effect;
                            const effectIsReady = BABYLON.Effect.prototype.isReady;
                            BABYLON.Effect.prototype.isReady = function () {
                                return this === twoChannelEffect && effectIsReady.call(this);
                            };
                            const heldReady: boolean[] = [];
                            try {
                                material.allowShaderHotSwapping = true;
                                scene.incrementRenderId();
                                heldReady.push(target.isReadyForRendering());
                                setNormalTexture(rgba);
                                for (let check = 0; check < 3; check++) {
                                    scene.incrementRenderId();
                                    heldReady.push(target.isReadyForRendering());
                                }
                            } finally {
                                BABYLON.Effect.prototype.isReady = effectIsReady;
                                material.allowShaderHotSwapping = false;
                            }
                            const rgbaAgainRender = await render(`${materialCase} with the RGBA normal map again`);
                            setNormalTexture(null);
                            const flatRender = await render(`${materialCase} without a normal map`);
                            if (twoChannel !== rg) {
                                twoChannel.dispose();
                            }
                            material.dispose();

                            results[materialCase] = {
                                twoChannelFormat,
                                drawn: pixelsDiffering(rgbaRender.pixels, clear, 8),
                                normalMapEffect: pixelsDiffering(rgbaRender.pixels, flatRender.pixels, 16),
                                twoChannelDifference: maxDifference(twoChannelRender.pixels, rgbaRender.pixels),
                                twoChannelPixelsDiffering: pixelsDiffering(twoChannelRender.pixels, rgbaRender.pixels, 4),
                                rgbaAgainDifference: maxDifference(rgbaAgainRender.pixels, rgbaRender.pixels),
                                heldReady,
                                defines: [rgbaRender, twoChannelRender, rgbaAgainRender, flatRender].map((rendered) =>
                                    new RegExp(`#define ${defines[materialCase]}\\b`).test(rendered.defines)
                                ),
                            };
                        }
                        rgba.dispose();
                        rg.dispose();
                        target.dispose();
                        scene.dispose();
                        return { results };
                    },
                    {
                        format,
                        texelXY: TexelXY,
                        texelZ: TexelXY.map(encodedZ),
                        cases: Object.keys(TwoChannelDefines) as MaterialCase[],
                        defines: TwoChannelDefines,
                        baseUrl: getGlobalConfig().baseUrl,
                    }
                );
                test.skip("missing" in result, `The device has no ${(result as { missing?: string }).missing}`);
                const { results } = result as {
                    results: Record<
                        MaterialCase,
                        {
                            twoChannelFormat: number;
                            drawn: number;
                            normalMapEffect: number;
                            twoChannelDifference: number;
                            twoChannelPixelsDiffering: number;
                            rgbaAgainDifference: number;
                            heldReady: boolean[];
                            defines: boolean[];
                        }
                    >;
                };
                const details = JSON.stringify({ results, errors });
                expect(errors, details).toEqual([]);
                for (const [materialCase, measured] of Object.entries(results)) {
                    // the texture under test is two-channel
                    expect(measured.twoChannelFormat, `${materialCase}: ${details}`).toBe(format === "RG" ? 7 : 36285);
                    // the sphere covers a good part of the 64x64 target, and its normal map changes it
                    expect(measured.drawn, `${materialCase} draws the sphere: ${details}`).toBeGreaterThan(1000);
                    expect(measured.normalMapEffect, `${materialCase}'s normal map changes the render: ${details}`).toBeGreaterThan(100);
                    // the two-channel normal map renders as the RGBA one, which stores the same normals
                    expect(measured.twoChannelDifference, `${materialCase} renders the ${format} normal map as the RGBA one: ${details}`).toBeLessThanOrEqual(1);
                    // and swapping back to the RGBA map renders it as before
                    expect(measured.rgbaAgainDifference, `${materialCase} renders the RGBA map again: ${details}`).toBeLessThanOrEqual(1);
                    // while the effect of the RGBA map is held back, the effect that decodes two channels draws only as long as its
                    // texture is bound
                    expect(measured.heldReady, `${materialCase} doesn't draw the RGBA map with the two-channel decoding: ${details}`).toEqual([true, false, false, false]);
                    // only the effect of the two-channel texture reconstructs Z
                    expect(measured.defines, `${materialCase} defines ${TwoChannelDefines[materialCase as MaterialCase]}: ${details}`).toEqual([false, true, false, false]);
                }
            } finally {
                await page.evaluate(evaluateDisposeEngine);
            }
        });
    }
}
