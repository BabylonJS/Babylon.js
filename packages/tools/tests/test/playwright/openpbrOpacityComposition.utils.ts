import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders an alpha-blended OpenPBR plane into a target cleared to transparent black and reads back the
 * alpha it leaves, which is the material's final opacity, for each combination of opacity sources.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBROpacityCompositionTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR multiplies every opacity source (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await skipOnPublishedBuildsUpToAsync(page, "9.38.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const alphas = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                scene.clearColor = new BABYLON.Color4(0, 0, 0, 0);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                camera.setTarget(BABYLON.Vector3.Zero());

                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                // Same plane, with a vertex alpha of one half.
                const tintedPlane = BABYLON.MeshBuilder.CreatePlane("tintedPlane", { size: 4 }, scene);
                tintedPlane.setVerticesData(BABYLON.VertexBuffer.ColorKind, new Array(4).fill([1, 1, 1, 0.5]).flat());
                tintedPlane.hasVertexAlpha = true;
                // Same plane again, drawn as one thin instance with a color alpha of one half.
                const instancedPlane = BABYLON.MeshBuilder.CreatePlane("instancedPlane", { size: 4 }, scene);
                instancedPlane.thinInstanceAdd(BABYLON.Matrix.Identity());
                instancedPlane.thinInstanceSetBuffer("color", new Float32Array([1, 1, 1, 0.5]), 4);

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;

                // Base color alpha of one half, and a geometry opacity of one half in red.
                const halfAlpha = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 128]), 1, 1, scene);
                halfAlpha.hasAlpha = true;
                const halfRed = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([128, 255, 255, 255]), 1, 1, scene);
                // A geometry opacity texture that changes nothing but makes the material blend.
                const white = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene);

                const renderAlpha = async (options: {
                    opaque?: boolean;
                    // Alpha tested with a cutoff of 0.75, above the planes' vertex and instance alpha.
                    alphaTest?: boolean;
                    alphaTestAndBlend?: boolean;
                    vertexAlpha?: boolean;
                    instanceAlpha?: boolean;
                    baseColorAlpha?: boolean;
                    geometryOpacity?: number;
                    geometryOpacityTexture?: boolean;
                    whiteOpacityTexture?: boolean;
                    // Render once in the other transparency mode first, then switch the same material.
                    switchMode?: boolean;
                }) => {
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    const transparencyMode = options.opaque
                        ? BABYLON.Material.MATERIAL_OPAQUE
                        : options.alphaTest
                          ? BABYLON.Material.MATERIAL_ALPHATEST
                          : options.alphaTestAndBlend
                            ? BABYLON.Material.MATERIAL_ALPHATESTANDBLEND
                            : BABYLON.Material.MATERIAL_ALPHABLEND;
                    material.transparencyMode = transparencyMode;
                    material.alphaCutOff = 0.75;
                    if (options.baseColorAlpha) {
                        material.baseColorTexture = halfAlpha;
                        material._useAlphaFromBaseColorTexture = true;
                    }
                    material.geometryOpacity = options.geometryOpacity ?? 1;
                    material.geometryOpacityTexture = options.geometryOpacityTexture ? halfRed : options.whiteOpacityTexture ? white : null;
                    const mesh = options.vertexAlpha ? tintedPlane : options.instanceAlpha ? instancedPlane : plane;
                    mesh.material = material;
                    target.renderList = [mesh];

                    const render = async () => {
                        // Each render is a new frame, so materials check their defines again.
                        scene.incrementRenderId();
                        const deadline = performance.now() + 10000;
                        while (!target.isReadyForRendering()) {
                            if (performance.now() > deadline) {
                                throw new Error(`Not ready after 10 s: ${JSON.stringify(options)}, transparencyMode ${material.transparencyMode}`);
                            }
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        target.render();
                    };
                    if (options.switchMode) {
                        material.transparencyMode = options.opaque ? BABYLON.Material.MATERIAL_ALPHABLEND : BABYLON.Material.MATERIAL_OPAQUE;
                        await render();
                        material.transparencyMode = transparencyMode;
                    }
                    await render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    mesh.material = null;
                    material.dispose();
                    return pixel[3];
                };

                return {
                    opaque: await renderAlpha({}),
                    vertexAlpha: await renderAlpha({ vertexAlpha: true }),
                    instanceAlpha: await renderAlpha({ instanceAlpha: true }),
                    opaqueInstanceAlpha: await renderAlpha({ instanceAlpha: true, opaque: true }),
                    vertexAlphaAfterOpaque: await renderAlpha({ vertexAlpha: true, switchMode: true }),
                    opaqueVertexAlphaAfterBlending: await renderAlpha({ vertexAlpha: true, opaque: true, switchMode: true }),
                    opaqueVertexAlphaWithOpacityTexture: await renderAlpha({ vertexAlpha: true, opaque: true, whiteOpacityTexture: true }),
                    alphaTestedVertexAlpha: await renderAlpha({ vertexAlpha: true, alphaTest: true }),
                    alphaTestedBaseColorAlphaWithOpacityTexture: await renderAlpha({ baseColorAlpha: true, whiteOpacityTexture: true, alphaTest: true }),
                    alphaTestedAndBlendedBaseColorAlphaWithOpacityTexture: await renderAlpha({ baseColorAlpha: true, whiteOpacityTexture: true, alphaTestAndBlend: true }),
                    baseColorAlpha: await renderAlpha({ baseColorAlpha: true }),
                    geometryOpacityTexture: await renderAlpha({ geometryOpacityTexture: true }),
                    baseColorAlphaAndGeometryOpacityTexture: await renderAlpha({ baseColorAlpha: true, geometryOpacityTexture: true }),
                    vertexAlphaAndGeometryOpacity: await renderAlpha({ vertexAlpha: true, geometryOpacity: 0.5 }),
                };
            });

            const message = JSON.stringify(alphas);
            const expectAlpha = (actual: number, expected: number) => expect(Math.abs(actual - expected), message).toBeLessThanOrEqual(2);
            expectAlpha(alphas.opaque, 255);
            expectAlpha(alphas.vertexAlpha, 128);
            expectAlpha(alphas.instanceAlpha, 128);
            // An opaque material is drawn without blending, so it must not write the instance alpha.
            expectAlpha(alphas.opaqueInstanceAlpha, 255);
            // The same holds when an already rendered material changes its transparency mode.
            expectAlpha(alphas.vertexAlphaAfterOpaque, 128);
            expectAlpha(alphas.opaqueVertexAlphaAfterBlending, 255);
            // Nor with a geometry opacity texture, which does not make an opaque material blend.
            expectAlpha(alphas.opaqueVertexAlphaWithOpacityTexture, 255);
            // Vertex alpha doesn't change alpha-tested coverage: the plane is drawn, and opaque.
            expectAlpha(alphas.alphaTestedVertexAlpha, 255);
            // Next to a geometry opacity texture, base color alpha blends only if the transparency mode blends.
            expectAlpha(alphas.alphaTestedBaseColorAlphaWithOpacityTexture, 255);
            expectAlpha(alphas.alphaTestedAndBlendedBaseColorAlphaWithOpacityTexture, 128);
            expectAlpha(alphas.baseColorAlpha, 128);
            expectAlpha(alphas.geometryOpacityTexture, 128);
            expectAlpha(alphas.baseColorAlphaAndGeometryOpacityTexture, 64);
            expectAlpha(alphas.vertexAlphaAndGeometryOpacity, 64);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`OpenPBR reads the geometry opacity from the channel it is told to (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const alphas = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                scene.clearColor = new BABYLON.Color4(0, 0, 0, 0);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];

                // Textures whose red and alpha channels differ: one half in red, one half in alpha.
                const texture = (texel: number[]) => {
                    const result = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array(texel), 1, 1, scene);
                    result.hasAlpha = true;
                    return result;
                };
                const halfRed = texture([128, 255, 255, 255]);
                const halfAlpha = texture([255, 255, 255, 128]);

                const material = new BABYLON.OpenPBRMaterial("material", scene);
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                material.transparencyMode = BABYLON.Material.MATERIAL_ALPHABLEND;
                plane.material = material;

                // Each render is a new frame, so the material checks its defines again: the same material is rendered
                // again after each change, so a change that did not mark it dirty would keep the previous result.
                const renderAlpha = async (options: { opacityTexture: InstanceType<typeof BABYLON.RawTexture>; fromAlpha: boolean; baseColorAlpha?: boolean }) => {
                    material.geometryOpacityTexture = options.opacityTexture;
                    material.useGeometryOpacityFromTextureAlpha = options.fromAlpha;
                    material.baseColorTexture = options.baseColorAlpha ? halfAlpha : null;
                    material.useAlphaFromBaseColorTexture = !!options.baseColorAlpha;
                    scene.incrementRenderId();
                    const deadline = performance.now() + 10000;
                    while (!target.isReadyForRendering()) {
                        if (performance.now() > deadline) {
                            throw new Error(`Not ready after 10 s: ${JSON.stringify(options)}`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    return pixel[3];
                };

                return {
                    halfRedFromRed: await renderAlpha({ opacityTexture: halfRed, fromAlpha: false }),
                    halfRedFromAlpha: await renderAlpha({ opacityTexture: halfRed, fromAlpha: true }),
                    halfAlphaFromAlpha: await renderAlpha({ opacityTexture: halfAlpha, fromAlpha: true }),
                    halfAlphaFromRed: await renderAlpha({ opacityTexture: halfAlpha, fromAlpha: false }),
                    halfRedFromRedAgain: await renderAlpha({ opacityTexture: halfRed, fromAlpha: false }),
                    halfAlphaFromAlphaWithBaseColorAlpha: await renderAlpha({ opacityTexture: halfAlpha, fromAlpha: true, baseColorAlpha: true }),
                };
            });

            const message = JSON.stringify(alphas);
            const expectAlpha = (actual: number, expected: number) => expect(Math.abs(actual - expected), message).toBeLessThanOrEqual(2);
            expectAlpha(alphas.halfRedFromRed, 128);
            expectAlpha(alphas.halfRedFromAlpha, 255);
            expectAlpha(alphas.halfAlphaFromAlpha, 128);
            expectAlpha(alphas.halfAlphaFromRed, 255);
            expectAlpha(alphas.halfRedFromRedAgain, 128);
            // The base color alpha multiplies the geometry opacity read from the alpha channel.
            expectAlpha(alphas.halfAlphaFromAlphaWithBaseColorAlpha, 64);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
