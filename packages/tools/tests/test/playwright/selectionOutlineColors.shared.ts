import { expect, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** The pixels the outline around one disc covers completely (red 1), and the lowest and highest green among them. */
type OutlineColorRange = { count: number; green: [number, number]; centerGreen: number };

/** The outline colors around each disc, in one layer setup. */
type ColorCase = {
    name: string;
    /** Around each disc, in the order of the color indices. */
    discs: OutlineColorRange[];
    /** Why the device cannot run this case, if it cannot. */
    unsupported?: string;
};

/** Everything the selection outline color tests read back. */
export type SelectionOutlineColorResults = {
    colorIndices: number[];
    cases: ColorCase[];
    /** The float mask case again, after outlineColors[1] changes. */
    recolored: ColorCase;
    /** With ALPHA_ONEONE, where pixels without outline still add their color: by method, around each disc. */
    additive: ColorCase[];
    gpuErrors: string[];
};

/** The color index of each disc: the default, two set colors (one of them the last index) and one without a color. */
const ColorIndices = [0, 1, 7, 2];
/**
 * Selections added before the discs. The selection ids of the discs are then above 2048, where a half float no longer
 * holds every integer, so the color index must not rely on the whole id being stored exactly.
 */
const SelectionsBefore = 300;

/**
 * Render four discs in one selection outline layer, each selected with its own color index, and read the outline color
 * around each. The layer uses a float mask, a half float mask, a byte mask, a multisampled mask, and instances of one disc,
 * each with the default and the antialiased outline method. The colors all have red and blue 1, so the readback channel
 * order does not matter, and nothing else in the scene has any red.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @returns the outline colors read back
 */
export const renderSelectionOutlineColorsAsync = async (page: Page, engineName: string): Promise<SelectionOutlineColorResults> => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.SelectionOutlineLayer);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(
            async ({ colorIndices, selectionsBefore }) => {
                const B = window.BABYLON;
                const engine = window.engine!;
                const gpuErrors: string[] = [];
                const device = (engine as unknown as { _device?: GPUDevice })._device;
                device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

                engine.setHardwareScalingLevel(1);
                engine.resize();
                const width = engine.getRenderWidth();
                const height = engine.getRenderHeight();
                // Discs are centered on the middle of the image vertically, so the results do not depend on whether readback rows
                // run up or down, and on pixel centers horizontally
                const centerY = height / 2;
                // The widest outline of any setup, for the area read around each disc
                const thickness = 3;
                const radius = 20;
                const discCenterX = colorIndices.map((_, i) => Math.floor(width / 2) - 160 + i * 80);

                type Scene = InstanceType<typeof B.Scene>;
                type SelectionOutlineLayer = InstanceType<typeof B.SelectionOutlineLayer>;

                // Render through the engine's render loop and read the canvas during a frame: a WebGPU canvas texture cannot be
                // read once the frame is presented.
                const renderAndReadAsync = async (scene: Scene, layer: SelectionOutlineLayer) => {
                    let framesLeft = 60;
                    let read: Promise<ArrayBufferView> | null = null;
                    await new Promise<void>((resolve, reject) => {
                        engine.runRenderLoop(() => {
                            try {
                                if (framesLeft > 3 && scene.isReady() && layer.isLayerReady()) {
                                    framesLeft = 3;
                                }
                                if (--framesLeft === 0) {
                                    scene.onAfterRenderObservable.addOnce(() => {
                                        read = engine.readPixels(0, 0, width, height);
                                    });
                                }
                                scene.render();
                                if (framesLeft === 0) {
                                    engine.stopRenderLoop();
                                    resolve();
                                }
                            } catch (error) {
                                engine.stopRenderLoop();
                                reject(error);
                            }
                        });
                    });
                    const data = await read!;
                    const pixels = new Uint8Array(data.buffer, data.byteOffset, width * height * 4);
                    // The pixels around each disc that the outline covers completely: the only ones with full red
                    return discCenterX.map((discX) => {
                        const centerOffset = (Math.floor(centerY) * width + discX) * 4;
                        const range: OutlineColorRange = { count: 0, green: [1, 0], centerGreen: pixels[centerOffset + 1] / 255 };
                        const reach = radius + thickness + 2;
                        for (let y = Math.floor(centerY - reach); y <= Math.ceil(centerY + reach); ++y) {
                            for (let x = discX - reach; x <= discX + reach; ++x) {
                                const offset = (y * width + x) * 4;
                                if (pixels[offset] < 254) {
                                    continue;
                                }
                                const green = pixels[offset + 1] / 255;
                                ++range.count;
                                range.green = [Math.min(range.green[0], green), Math.max(range.green[1], green)];
                            }
                        }
                        return range;
                    });
                };

                const createScene = (options: Record<string, number>, useInstances: boolean, outlineMethod: number, outlineThickness: number) => {
                    const scene = new B.Scene(engine);
                    scene.clearColor = new B.Color4(0, 0.6, 0, 1);
                    const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -10), scene);
                    camera.setTarget(B.Vector3.Zero());
                    camera.mode = B.Camera.ORTHOGRAPHIC_CAMERA;
                    camera.orthoLeft = -width / 2;
                    camera.orthoRight = width / 2;
                    camera.orthoBottom = -height / 2;
                    camera.orthoTop = height / 2;
                    camera.minZ = 1;
                    camera.maxZ = 20;

                    const layer = new B.SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false, outlineMethod, ...options });
                    layer.outlineThickness = outlineThickness;
                    layer.outlineColor = new B.Color3(1, 1, 1);
                    layer.outlineColors[1] = new B.Color3(1, 0, 1);
                    layer.outlineColors[7] = new B.Color3(1, 0.5, 1);

                    for (let i = 0; i < selectionsBefore; ++i) {
                        const offscreen = B.MeshBuilder.CreatePlane(`offscreen${i}`, { size: 1 }, scene);
                        offscreen.position.x = width * 4;
                        layer.addSelection(offscreen, i % 8);
                    }

                    // The pixels along the edges of the discs are partly covered
                    const material = new B.StandardMaterial("black", scene);
                    material.disableLighting = true;
                    material.backFaceCulling = false;
                    const source = B.MeshBuilder.CreateDisc("disc", { radius, tessellation: 256 }, scene);
                    source.material = material;
                    // Create every disc before selecting any, so the source mesh already has its instances when it is selected
                    const discs = colorIndices.map((_, i) => {
                        const disc = i === 0 ? source : useInstances ? source.createInstance(`disc${i}`) : source.clone(`disc${i}`);
                        disc.position.set(discCenterX[i] + 0.5 - width / 2, 0, 0);
                        return disc;
                    });
                    discs.forEach((disc, i) => layer.addSelection(disc, colorIndices[i]));
                    return { scene, layer };
                };

                const caps = engine.getCaps();
                const setups: { name: string; options: Record<string, number>; useInstances?: boolean; thickness?: number; unsupported?: string }[] = [
                    { name: "float mask", options: {}, unsupported: caps.textureFloatRender && caps.textureFloatLinearFiltering ? undefined : "No float render targets" },
                    {
                        name: "half float mask",
                        options: { mainTextureType: B.Constants.TEXTURETYPE_HALF_FLOAT },
                        unsupported: caps.textureHalfFloatRender && caps.textureHalfFloatLinearFiltering ? undefined : "No half float render targets",
                    },
                    { name: "byte mask", options: { mainTextureType: B.Constants.TEXTURETYPE_UNSIGNED_BYTE } },
                    { name: "multisampled mask", options: { mainTextureSamples: 4 } },
                    { name: "instances", options: {}, useInstances: true },
                    // The color index of outline pixels away from mask texel centers must not be blended between texels
                    { name: "half resolution mask, thickness 2.5", options: { mainTextureRatio: 0.5 }, thickness: 2.5 },
                ];

                const methods = [
                    { name: "", outlineMethod: B.Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL },
                    { name: ", antialiased", outlineMethod: B.Constants.OUTLINELAYER_SAMPLING_ANTIALIASED },
                ];
                const cases: ColorCase[] = [];
                let recolored: ColorCase = { name: "float mask, recolored", discs: [], unsupported: "Not run" };
                for (const method of methods) {
                    for (const setup of setups) {
                        const name = setup.name + method.name;
                        if (setup.unsupported) {
                            cases.push({ name, discs: [], unsupported: setup.unsupported });
                            continue;
                        }
                        const { scene, layer } = createScene(setup.options, !!setup.useInstances, method.outlineMethod, setup.thickness ?? thickness);
                        cases.push({ name, discs: await renderAndReadAsync(scene, layer) });
                        if (name === "float mask") {
                            // Colors are uniforms: changing one recolors its selections without adding them again
                            layer.outlineColors[1] = new B.Color3(1, 0.25, 1);
                            recolored = { name: "float mask, recolored", discs: await renderAndReadAsync(scene, layer) };
                        }
                        scene.dispose();
                    }
                }

                // An additive blend mode adds the color of every pixel of the pass, outline or not: a pixel inside a disc adds
                // the color of its own selection
                const additive: ColorCase[] = [];
                for (const method of methods) {
                    const { scene, layer } = createScene({ alphaBlendingMode: B.Constants.ALPHA_ONEONE }, false, method.outlineMethod, thickness);
                    additive.push({ name: "additive blending" + method.name, discs: await renderAndReadAsync(scene, layer) });
                    scene.dispose();
                }

                return { colorIndices, cases, recolored, additive, gpuErrors };
            },
            { colorIndices: ColorIndices, selectionsBefore: SelectionsBefore }
        );
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * Check that each outline has the color of the index its selection was added with, in every case the device supports.
 * @param results the values read back by renderSelectionOutlineColorsAsync
 */
export const expectSelectionOutlineColors = (results: SelectionOutlineColorResults) => {
    expect(results.gpuErrors).toEqual([]);
    // The byte mask, the multisampled mask, the instances and the half resolution mask run on every device, with both methods
    expect(results.cases.filter((colorCase) => !colorCase.unsupported).length).toBeGreaterThanOrEqual(8);

    // Green of outlineColor, outlineColors[1] and outlineColors[7]; index 2 has no color and uses outlineColor. The pixels
    // read are covered completely, so they have exactly the outline color.
    const expectedGreen: Record<number, number> = { 0: 1, 1: 0, 7: 0.5, 2: 1 };
    const expectCase = (colorCase: ColorCase, green: Record<number, number>) => {
        if (colorCase.unsupported) {
            return;
        }
        results.colorIndices.forEach((colorIndex, i) => {
            const { count, green: range } = colorCase.discs[i];
            const label = `${colorCase.name}, color index ${colorIndex}`;
            // Positive control: the outline is drawn around the disc, about 2 pi r pixels per pixel of width
            expect(count, `${label}: fully covered outline pixels`).toBeGreaterThan(100);
            expect(range[0], `${label}: lowest green of the outline`).toBeCloseTo(green[colorIndex], 1);
            expect(range[1], `${label}: highest green of the outline`).toBeCloseTo(green[colorIndex], 1);
        });
    };
    for (const colorCase of results.cases) {
        expectCase(colorCase, expectedGreen);
    }
    expect(results.recolored.unsupported, "the recolored case runs with the float mask").toBe(results.cases[0].unsupported ? "Not run" : undefined);
    expectCase(results.recolored, { ...expectedGreen, 1: 0.25 });

    // Inside each disc, where the outline has no coverage, additive blending shows the color of the disc's own selection on
    // the black disc
    for (const additiveCase of results.additive) {
        results.colorIndices.forEach((colorIndex, i) => {
            expect(additiveCase.discs[i].centerGreen, `${additiveCase.name}, green inside the disc of color index ${colorIndex}`).toBeCloseTo(expectedGreen[colorIndex], 1);
        });
    }
};
