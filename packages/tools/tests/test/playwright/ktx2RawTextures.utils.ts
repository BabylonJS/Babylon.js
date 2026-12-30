import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** A straight RGBA byte color. Every channel is even, so a BC7 mode 6 endpoint (7 bits and a p-bit of 0) stores it exactly. */
type RGBA = [number, number, number, number];

// The four 4x4 blocks of the first level of an 8x8 texture, in block row order, then the color of each smaller level.
const BlockColors: RGBA[] = [
    [200, 40, 40, 255],
    [40, 200, 40, 255],
    [40, 40, 200, 255],
    [200, 200, 40, 255],
];
const LevelColors: RGBA[] = [
    [100, 0, 180, 255],
    [0, 120, 120, 255],
    [250, 250, 250, 255],
];

const VK_FORMAT_R16G16B16A16_SFLOAT = 97;
export const VK_FORMAT_BC5_UNORM_BLOCK = 141;
const VK_FORMAT_BC7_UNORM_BLOCK = 145;

/**
 * Writes a KTX2 file of a 2D texture whose levels are stored as-is.
 * @param vkFormat the vkFormat of the levels
 * @param size the width and height of the first level
 * @param levels the bytes of each level, first level first
 * @returns the KTX2 file
 */
export function createKtx2(vkFormat: number, size: number, levels: Uint8Array[]): Buffer {
    const indexEnd = 80 + levels.length * 24;
    const data = Buffer.alloc(indexEnd + levels.reduce((total, level) => total + level.byteLength, 0));
    Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data);
    const header = [vkFormat, 1, size, size, 0, 0, 1, levels.length, 0];
    header.forEach((value, index) => data.writeUInt32LE(value, 12 + index * 4));
    // the levels are stored last level first, as KTX2 writers do
    let offset = indexEnd;
    for (let level = levels.length - 1; level >= 0; level--) {
        data.writeUInt32LE(offset, 80 + level * 24);
        data.writeUInt32LE(levels[level].byteLength, 80 + level * 24 + 8);
        data.writeUInt32LE(levels[level].byteLength, 80 + level * 24 + 16);
        Buffer.from(levels[level]).copy(data, offset);
        offset += levels[level].byteLength;
    }
    return data;
}

/**
 * @param color the color of every texel of the block, with even channels
 * @returns a BC7 mode 6 block whose two endpoints are the color, and whose indices are all 0
 */
function bc7Block(color: RGBA): Uint8Array {
    const block = new Uint8Array(16);
    let bit = 0;
    const write = (value: number, count: number) => {
        for (let i = 0; i < count; i++, bit++) {
            block[bit >> 3] |= ((value >> i) & 1) << (bit & 7);
        }
    };
    write(1 << 6, 7); // mode 6
    for (const channel of color) {
        write(channel >> 1, 7); // first endpoint
        write(channel >> 1, 7); // second endpoint
    }
    // the p-bits and the indices are 0
    return block;
}

/**
 * @param color the color of every texel of the block: its red and green channels are stored
 * @returns a BC5 block whose red and green endpoints are the channels, and whose indices are all 0
 */
export function bc5Block(color: RGBA): Uint8Array {
    return Uint8Array.from([color[0], color[0], 0, 0, 0, 0, 0, 0, color[1], color[1], 0, 0, 0, 0, 0, 0]);
}

/**
 * @param value a number that a half float stores to within half a byte step, as each byte value divided by 255 is
 * @returns the bits of the half float closest to the value
 */
function toHalf(value: number): number {
    if (value === 0) {
        return 0;
    }
    const exponent = Math.floor(Math.log2(value));
    return ((exponent + 15) << 10) | Math.round((value / Math.pow(2, exponent) - 1) * 1024);
}

/**
 * @param color the color of every texel
 * @param texelCount the number of texels
 * @returns the RGBA16F texels
 */
function halfTexels(colors: RGBA[]): Uint8Array {
    const texels = new Uint16Array(colors.length * 4);
    colors.forEach((color, texel) => color.forEach((channel, index) => (texels[texel * 4 + index] = toHalf(channel / 255))));
    return new Uint8Array(texels.buffer);
}

// The color of each texel of the first level, in row order: the color of the block it is in
const FirstLevelTexels: RGBA[] = Array.from({ length: 64 }, (_, texel) => BlockColors[((texel >> 5) << 1) | ((texel & 7) >> 2)]);

interface ICase {
    name: string;
    vkFormat: number;
    /** The engine capability the format needs */
    cap: string;
    /** The WebGL extension that exposes the format, if WebGL 2 does not have it */
    webglExtension: string | null;
    /** The WebGPU feature that exposes the format, if WebGPU does not have it */
    webgpuFeature: string | null;
    /** The texture format the texture must have when it is uploaded as stored */
    format: number;
    /** What the shader reads from a texel of a color */
    read: (color: RGBA) => RGBA;
    file: () => Buffer;
    /** Whether the texture is loaded with invertY, which flips the levels of an uncompressed format as they are uploaded */
    invertY?: boolean;
}

const RGBA16FLevels = () =>
    createKtx2(VK_FORMAT_R16G16B16A16_SFLOAT, 8, [
        halfTexels(FirstLevelTexels),
        halfTexels(Array(16).fill(LevelColors[0])),
        halfTexels(Array(4).fill(LevelColors[1])),
        halfTexels([LevelColors[2]]),
    ]);

const Cases: ICase[] = [
    {
        name: "BC7",
        vkFormat: VK_FORMAT_BC7_UNORM_BLOCK,
        cap: "bptc",
        webglExtension: "EXT_texture_compression_bptc",
        webgpuFeature: "texture-compression-bc",
        format: 36492, // TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM
        read: (color) => color,
        file: () =>
            createKtx2(
                VK_FORMAT_BC7_UNORM_BLOCK,
                8,
                [BlockColors.map(bc7Block), ...LevelColors.map((color) => [bc7Block(color)])].map((blocks) => Buffer.concat(blocks))
            ),
    },
    {
        name: "BC5",
        vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
        cap: "rgtc",
        webglExtension: "EXT_texture_compression_rgtc",
        webgpuFeature: "texture-compression-bc",
        format: 36285, // TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2
        read: (color) => [color[0], color[1], 0, 255],
        file: () =>
            createKtx2(
                VK_FORMAT_BC5_UNORM_BLOCK,
                8,
                [BlockColors.map(bc5Block), ...LevelColors.map((color) => [bc5Block(color)])].map((blocks) => Buffer.concat(blocks))
            ),
    },
    {
        name: "RGBA16F",
        vkFormat: VK_FORMAT_R16G16B16A16_SFLOAT,
        cap: "textureHalfFloat",
        webglExtension: null,
        webgpuFeature: null,
        format: 5, // TEXTUREFORMAT_RGBA
        read: (color) => color,
        file: RGBA16FLevels,
    },
    {
        name: "RGBA16F-invertY",
        vkFormat: VK_FORMAT_R16G16B16A16_SFLOAT,
        cap: "textureHalfFloat",
        webglExtension: null,
        webgpuFeature: null,
        format: 5, // TEXTUREFORMAT_RGBA
        read: (color) => color,
        file: RGBA16FLevels,
        invertY: true,
    },
];

/**
 * Loads an 8x8 KTX2 texture with a full mip chain in each format the engine uploads as stored, and draws it on a full screen quad
 * into targets of 8x8, 2x2 and 1x1 pixels. The 8x8 target samples the first level texel for texel, and must match the same texels
 * drawn from an RGBA8 raw texture; the smaller targets sample the 2x2 and 1x1 levels, each of a color of its own. RGBA16F is also
 * loaded with invertY, which flips each level as it is uploaded, and the reference with it.
 * @param engineName the engine to run the test with
 */
export function evaluateKtx2RawTexturesTests(engineName: "webgl2" | "webgpu") {
    for (const testCase of Cases) {
        test(`KTX2 ${testCase.name} levels are uploaded as stored (${engineName})`, async ({ page }) => {
            await page.route(`**/ktx2Raw/${testCase.name}.ktx2`, async (route) => await route.fulfill({ contentType: "image/ktx2", body: testCase.file() }));
            await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
            await page.waitForSelector("#babylon-canvas");
            await page.waitForFunction(() => !!window.BABYLON?.Engine);
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
            if (engineName === "webgpu") {
                // the block compressed formats are an optional feature of the device
                await page.evaluate(async () => {
                    const canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
                    window.engine = await window.BABYLON.WebGPUEngine.CreateAsync(canvas, { antialias: false, enableAllFeatures: true });
                });
            } else {
                await page.evaluate(evaluateInitEngine, { engineName });
            }
            try {
                const result = await page.evaluate(
                    async ({ url, cap, webglExtension, webgpuFeature, firstLevelTexels, invertY }) => {
                        const BABYLON = window.BABYLON;
                        const engine = window.engine!;
                        // whether the device has the format, asked of the device rather than of the engine capabilities under test
                        const missingFeature = engine.isWebGPU
                            ? webgpuFeature && !(engine as any)._device.features.has(webgpuFeature)
                                ? webgpuFeature
                                : null
                            : webglExtension && !(engine as any)._gl.getExtension(webglExtension)
                              ? webglExtension
                              : null;
                        if (missingFeature) {
                            return { missingFeature };
                        }
                        const hasCap = !!(engine.getCaps() as any)[cap];

                        const glsl = `varying vec2 vUV; uniform sampler2D textureSampler; void main(void) { gl_FragColor = texture2D(textureSampler, vUV); }`;
                        const wgsl = `varying vUV: vec2f; var textureSamplerSampler: sampler; var textureSampler: texture_2d<f32>;
                            @fragment fn main(input: FragmentInputs) -> FragmentOutputs { fragmentOutputs.color = textureSample(textureSampler, textureSamplerSampler, input.vUV); }`;
                        const isWGSL = engine.isWebGPU;
                        const wrapper = new BABYLON.EffectWrapper({
                            engine,
                            name: "ktx2Raw",
                            fragmentShader: isWGSL ? wgsl : glsl,
                            samplerNames: ["textureSampler"],
                            shaderLanguage: isWGSL ? BABYLON.ShaderLanguage.WGSL : BABYLON.ShaderLanguage.GLSL,
                        });
                        const renderer = new BABYLON.EffectRenderer(engine);

                        const texture = await new Promise<InstanceType<typeof BABYLON.Texture>>((resolve, reject) => {
                            const loaded: InstanceType<typeof BABYLON.Texture> = new BABYLON.Texture(url, engine, {
                                invertY,
                                samplingMode: BABYLON.Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
                                onLoad: () => resolve(loaded),
                                onError: (message) => reject(new Error(`The texture failed to load: ${message}`)),
                            });
                        });
                        const reference = BABYLON.RawTexture.CreateRGBATexture(
                            new Uint8Array(firstLevelTexels.flat()),
                            8,
                            8,
                            engine,
                            false,
                            invertY,
                            BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                        );

                        let source: InstanceType<typeof BABYLON.BaseTexture>;
                        wrapper.onApplyObservable.add(() => wrapper.effect.setTexture("textureSampler", source));
                        const draw = async (drawn: InstanceType<typeof BABYLON.BaseTexture>, size: number) => {
                            source = drawn;
                            while (!wrapper.effect.isReady() || !source.isReady()) {
                                await new Promise((resolve) => setTimeout(resolve, 16));
                            }
                            const target = engine.createRenderTargetTexture(size, {
                                generateMipMaps: false,
                                generateDepthBuffer: false,
                                type: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                                samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                            });
                            try {
                                renderer.render(wrapper, target);
                                const pixels = await engine._readTexturePixels(target.texture!, size, size);
                                if (!pixels) {
                                    throw new Error("No pixels read");
                                }
                                return Array.from(new Uint8Array(pixels.buffer, pixels.byteOffset, size * size * 4));
                            } finally {
                                target.dispose();
                            }
                        };

                        const firstLevel = await draw(texture, 8);
                        const referenceFirstLevel = await draw(reference, 8);
                        const secondToLastLevel = await draw(texture, 2);
                        const lastLevel = await draw(texture, 1);
                        const format = texture.getInternalTexture()?.format;
                        texture.dispose();
                        reference.dispose();
                        wrapper.dispose();
                        renderer.dispose();
                        return { hasCap, firstLevel, referenceFirstLevel, secondToLastLevel, lastLevel, format };
                    },
                    {
                        url: `${getGlobalConfig().baseUrl}/ktx2Raw/${testCase.name}.ktx2`,
                        cap: testCase.cap,
                        webglExtension: testCase.webglExtension,
                        webgpuFeature: testCase.webgpuFeature,
                        firstLevelTexels: FirstLevelTexels.map(testCase.read),
                        invertY: !!testCase.invertY,
                    }
                );
                test.skip("missingFeature" in result, `The device has no ${(result as { missingFeature?: string }).missingFeature}`);
                const drawn = result as { hasCap: boolean; firstLevel: number[]; referenceFirstLevel: number[]; secondToLastLevel: number[]; lastLevel: number[]; format: number };

                // the engine reports the format the device has
                expect(drawn.hasCap).toBe(true);
                // the texture is uploaded in the format of the file, not transcoded
                expect(drawn.format).toBe(testCase.format);
                // the reference draws the four colors of the first level: a texture that draws nothing, or the wrong level, can't match it
                const near = (actual: number[], expected: number[]) => actual.length === expected.length && actual.every((value, index) => Math.abs(value - expected[index]) <= 1);
                for (const color of BlockColors.map(testCase.read)) {
                    expect(drawn.referenceFirstLevel.join(",")).toContain(color.join(","));
                }
                expect(near(drawn.firstLevel, drawn.referenceFirstLevel), `first level ${drawn.firstLevel} vs ${drawn.referenceFirstLevel}`).toBe(true);
                expect(near(drawn.secondToLastLevel, Array(4).fill(testCase.read(LevelColors[1])).flat()), `2x2 level ${drawn.secondToLastLevel}`).toBe(true);
                expect(near(drawn.lastLevel, testCase.read(LevelColors[2])), `1x1 level ${drawn.lastLevel}`).toBe(true);
            } finally {
                await page.evaluate(evaluateDisposeEngine);
            }
        });
    }
}
