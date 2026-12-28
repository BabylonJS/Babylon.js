import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** A linear RGBA color, with channels that half floats store exactly */
type RGBA = [number, number, number, number];

const VK_FORMAT_R16G16B16A16_SFLOAT = 97;

/**
 * @param value a number that a half float stores exactly: 0, or a power of two
 * @returns the bits of the half float
 */
function toHalf(value: number): number {
    return value === 0 ? 0 : (Math.log2(value) + 15) << 10;
}

/**
 * Writes a KTX2 file of an RGBA16F cube texture of size 4 with its full chain of 3 levels.
 * @param levels the color of each face of each level, first level first, with the faces in the order +X, -X, +Y, -Y, +Z, -Z
 * @returns the KTX2 file
 */
function createCubeKtx2(levels: RGBA[][]): number[] {
    const images = levels.map((faces, level) => {
        const texelCount = (4 >> level) * (4 >> level);
        return Buffer.from(Uint16Array.from(faces.flatMap((color) => Array.from({ length: texelCount }, () => color.map(toHalf)).flat())).buffer);
    });
    const indexEnd = 80 + levels.length * 24;
    const data = Buffer.alloc(indexEnd + images.reduce((total, image) => total + image.byteLength, 0));
    Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data);
    [VK_FORMAT_R16G16B16A16_SFLOAT, 2, 4, 4, 0, 0, 6, levels.length, 0].forEach((value, index) => data.writeUInt32LE(value, 12 + index * 4));
    let offset = indexEnd;
    images.forEach((image, level) => {
        data.writeUInt32LE(offset, 80 + level * 24);
        data.writeUInt32LE(image.byteLength, 80 + level * 24 + 8);
        data.writeUInt32LE(image.byteLength, 80 + level * 24 + 16);
        image.copy(data, offset);
        offset += image.byteLength;
    });
    return Array.from(data);
}

// A color of its own for each face of the first level, then one color for each smaller level
const FaceColors: RGBA[] = [
    [1, 0.25, 0.25, 1],
    [0.25, 1, 0.25, 1],
    [0.25, 0.25, 1, 1],
    [1, 1, 0.25, 1],
    [1, 0.25, 1, 1],
    [0.25, 1, 1, 1],
];
const LevelColors: RGBA[] = [
    [0.5, 0, 1, 1],
    [0, 0.5, 0.5, 1],
];
const FaceDirections = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
];

/**
 * Loads an RGBA16F KTX2 cube texture with a full mip chain from a buffer.
 * - Sampled at an explicit LOD, each face of the first level and each smaller level must read as stored.
 * - Loaded as a prefiltered environment, nothing is filtered on the GPU: a metal mirror must reflect the first level, rougher
 *   metals the authored levels, and a fully rough metal the irradiance of the spherical polynomial computed from the first level.
 * @param engineName the engine to run the test with
 */
export function evaluateKtx2CubeMipsTests(engineName: "webgl2" | "webgpu") {
    test(`KTX2 cube texture faces and levels are uploaded as stored (${engineName})`, async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });
        try {
            const pixels = await page.evaluate(
                async ({ file, directions, lods }) => {
                    const BABYLON = window.BABYLON;
                    const engine = window.engine!;
                    const scene = new BABYLON.Scene(engine);
                    const cube = await new Promise<InstanceType<typeof BABYLON.CubeTexture>>((resolve, reject) => {
                        const loaded: InstanceType<typeof BABYLON.CubeTexture> = new BABYLON.CubeTexture("ktx2Cube", scene, {
                            forcedExtension: ".ktx2",
                            buffer: new Uint8Array(file),
                            onLoad: () => resolve(loaded),
                            onError: (message) => reject(new Error(`The cube texture failed to load: ${message}`)),
                        });
                    });

                    const glsl = `varying vec2 vUV; uniform samplerCube cubeSampler; uniform vec3 direction; uniform float lod;
                        void main(void) { gl_FragColor = textureCubeLodEXT(cubeSampler, direction, lod); }`;
                    const wgsl = `varying vUV: vec2f; var cubeSamplerSampler: sampler; var cubeSampler: texture_cube<f32>; uniform direction: vec3f; uniform lod: f32;
                        @fragment fn main(input: FragmentInputs) -> FragmentOutputs {
                            fragmentOutputs.color = textureSampleLevel(cubeSampler, cubeSamplerSampler, uniforms.direction, uniforms.lod);
                        }`;
                    const wrapper = new BABYLON.EffectWrapper({
                        engine,
                        name: "ktx2Cube",
                        fragmentShader: engine.isWebGPU ? wgsl : glsl,
                        samplerNames: ["cubeSampler"],
                        uniformNames: ["direction", "lod"],
                        shaderLanguage: engine.isWebGPU ? BABYLON.ShaderLanguage.WGSL : BABYLON.ShaderLanguage.GLSL,
                    });
                    const renderer = new BABYLON.EffectRenderer(engine);
                    let direction = directions[0];
                    let lod = 0;
                    wrapper.onApplyObservable.add(() => {
                        wrapper.effect.setTexture("cubeSampler", cube);
                        wrapper.effect.setFloat3("direction", direction[0], direction[1], direction[2]);
                        wrapper.effect.setFloat("lod", lod);
                    });
                    while (!wrapper.effect.isReady()) {
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    // a float target keeps the colors as stored
                    const target = engine.createRenderTargetTexture(1, {
                        generateMipMaps: false,
                        generateDepthBuffer: false,
                        type: BABYLON.Constants.TEXTURETYPE_FLOAT,
                        samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                    });
                    const pixels: Record<string, number[]> = {};
                    for (const sampleLod of lods) {
                        for (let face = 0; face < directions.length; face++) {
                            direction = directions[face];
                            lod = sampleLod;
                            renderer.render(wrapper, target);
                            const read = await engine._readTexturePixels(target.texture!, 1, 1);
                            if (!read) {
                                throw new Error("No pixels read");
                            }
                            pixels[`${lod}/${face}`] = Array.from(read as Float32Array).map((value) => Math.round(value * 1000) / 1000);
                        }
                    }
                    target.dispose();
                    wrapper.dispose();
                    renderer.dispose();
                    scene.dispose();
                    return pixels;
                },
                { file: createCubeKtx2([FaceColors, Array(6).fill(LevelColors[0]), Array(6).fill(LevelColors[1])]), directions: FaceDirections, lods: [0, 1, 2] }
            );

            for (let face = 0; face < 6; face++) {
                expect(pixels[`0/${face}`], `face ${face} of the first level`).toEqual(FaceColors[face]);
                expect(pixels[`1/${face}`], `face ${face} of the second level`).toEqual(LevelColors[0]);
                expect(pixels[`2/${face}`], `face ${face} of the last level`).toEqual(LevelColors[1]);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`A prefiltered KTX2 cube texture lights with its authored levels (${engineName})`, async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });
        try {
            const result = await page.evaluate(
                async ({ file }) => {
                    const BABYLON = window.BABYLON;
                    const engine = window.engine!;
                    const scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 0);
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -3), scene);
                    camera.setTarget(BABYLON.Vector3.Zero());

                    // Count the cube textures the engine filters on the GPU: a prefiltered texture needs none
                    let filtered = 0;
                    const prefilter = BABYLON.HDRFiltering.prototype.prefilter;
                    BABYLON.HDRFiltering.prototype.prefilter = function (...args) {
                        filtered++;
                        return prefilter.apply(this, args);
                    };

                    const environment = await new Promise<InstanceType<typeof BABYLON.CubeTexture>>((resolve, reject) => {
                        const loaded: InstanceType<typeof BABYLON.CubeTexture> = new BABYLON.CubeTexture("ktx2Environment", scene, {
                            forcedExtension: ".ktx2",
                            buffer: new Uint8Array(file),
                            prefiltered: true,
                            createPolynomials: true,
                            // the levels of a size 4 texture cover roughness 0 to 1 with a LOD scale of 1
                            lodScale: 1,
                            onLoad: () => resolve(loaded),
                            onError: (message) => reject(new Error(`The environment failed to load: ${message}`)),
                        });
                    });
                    scene.environmentTexture = environment;

                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 2 }, scene);
                    const material = new BABYLON.PBRMaterial("metal", scene);
                    material.metallic = 1;
                    material.albedoColor = BABYLON.Color3.White();
                    plane.material = material;

                    const target = new BABYLON.RenderTargetTexture("target", 9, scene);
                    target.activeCamera = camera;
                    target.renderList = [plane];
                    const render = async (roughness: number) => {
                        material.roughness = roughness;
                        scene.incrementRenderId();
                        while (!target.isReadyForRendering()) {
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        target.render();
                        const pixel = new Uint8Array(4);
                        const read = await target.readPixels(0, 0, pixel, true, false, 4, 4, 1, 1);
                        if (!read) {
                            throw new Error(`No pixels read for roughness ${roughness}`);
                        }
                        return Array.from(pixel);
                    };
                    const mirror = await render(0);
                    const secondLevel = await render(0.6);
                    const lastLevel = await render(0.9);
                    const rough = await render(1);
                    BABYLON.HDRFiltering.prototype.prefilter = prefilter;

                    return {
                        mirror,
                        secondLevel,
                        lastLevel,
                        rough,
                        filtered,
                        prefiltered: environment.getInternalTexture()?._source === BABYLON.InternalTextureSource.CubePrefiltered,
                        hasPolynomial: !!environment.getInternalTexture()?._sphericalPolynomial,
                    };
                },
                { file: createCubeKtx2([Array(6).fill([1, 0, 0, 1]), Array(6).fill([0, 1, 0, 1]), Array(6).fill([0, 0, 1, 1])]) }
            );

            expect(result.prefiltered).toBe(true);
            expect(result.hasPolynomial).toBe(true);
            expect(result.filtered).toBe(0);
            // the first level is red: a mirror reflects it
            expect(result.mirror[0], `mirror ${result.mirror}`).toBeGreaterThan(100);
            expect(result.mirror[1], `mirror ${result.mirror}`).toBeLessThan(20);
            expect(result.mirror[2], `mirror ${result.mirror}`).toBeLessThan(20);
            // only the second level is green: a rougher metal reflects it, and not yet the last level
            expect(result.secondLevel[1], `roughness 0.6 ${result.secondLevel}`).toBeGreaterThan(100);
            expect(result.secondLevel[2], `roughness 0.6 ${result.secondLevel}`).toBeLessThan(20);
            // only the last level is blue: a rougher metal still reflects it
            expect(result.lastLevel[2], `roughness 0.9 ${result.lastLevel}`).toBeGreaterThan(60);
            // the PBR material mixes the reflection with the irradiance by roughness, so a fully rough metal reflects only the irradiance:
            // red, from the spherical polynomial of the first level. An empty polynomial draws black, one of the last level blue.
            expect(result.rough[0], `rough ${result.rough}`).toBeGreaterThan(100);
            expect(result.rough[1], `rough ${result.rough}`).toBeLessThan(20);
            expect(result.rough[2], `rough ${result.rough}`).toBeLessThan(20);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
