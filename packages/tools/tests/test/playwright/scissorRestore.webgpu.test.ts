import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type WebGPUEngine } from "core/Engines/webgpuEngine";
import { type Color3 } from "core/Maths/math.color";

// Rendering group 0 draws with a small scissor rectangle, which is then disabled. Group 1 draws a plane that covers the whole canvas
// in the same render pass: it must not stay clipped to the rectangle of group 0. There is no depth clear between the groups, as a clear
// can start a new render pass, whose scissor state is reset.
// readPixels() returns the raw bytes of the swap chain, which are BGRA on a bgra8unorm canvas: green is the second byte in both orders.

for (const compatibilityMode of [true, false]) {
    test(`WebGPU draws to the whole canvas after disableScissor in the same render pass (compatibilityMode = ${compatibilityMode})`, async ({ page }) => {
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
        await page.evaluate(evaluateInitEngine, { engineName: "webgpu" });

        try {
            const result = await page.evaluate(async (compatibilityMode) => {
                const BABYLON = window.BABYLON;
                const engine = window.engine as WebGPUEngine;
                engine.compatibilityMode = compatibilityMode;

                const scene = new BABYLON.Scene(engine);
                scene.clearColor = new BABYLON.Color4(1, 0, 0, 1);
                new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);

                const unlit = (name: string, color: Color3) => {
                    const material = new BABYLON.StandardMaterial(name, scene);
                    material.disableLighting = true;
                    material.emissiveColor = color;
                    return material;
                };
                BABYLON.MeshBuilder.CreateBox("clipped", { size: 0.2 }, scene).material = unlit("blue", BABYLON.Color3.Blue());
                const plane = BABYLON.MeshBuilder.CreatePlane("fullscreen", { size: 50 }, scene);
                plane.position.z = -0.5;
                plane.renderingGroupId = 1;
                plane.material = unlit("green", BABYLON.Color3.Green());

                scene.setRenderingAutoClearDepthStencil(1, false, false, false);
                scene.onBeforeRenderingGroupObservable.add((info) => {
                    if (info.renderingGroupId === 0) {
                        engine.enableScissor(0, 0, 8, 8);
                    }
                });
                scene.onAfterRenderingGroupObservable.add((info) => {
                    if (info.renderingGroupId === 0) {
                        engine.disableScissor();
                    }
                });

                const gpuErrors: string[] = [];
                engine._device.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

                await scene.whenReadyAsync();
                const width = engine.getRenderWidth();
                const height = engine.getRenderHeight();
                let pixels: Uint8Array | null = null;
                for (let frame = 0; frame < 3; frame++) {
                    engine.beginFrame();
                    scene.render();
                    const read = engine.readPixels(0, 0, width, height);
                    engine.endFrame();
                    pixels = (await read) as Uint8Array;
                }
                await engine._device.queue.onSubmittedWorkDone();

                let green = 0;
                for (let i = 0; i < width * height; i++) {
                    if (pixels![i * 4 + 1] > 200 && pixels![i * 4] < 50 && pixels![i * 4 + 2] < 50) {
                        green++;
                    }
                }
                return { greenFraction: green / (width * height), gpuErrors };
            }, compatibilityMode);

            expect(result.gpuErrors).toEqual([]);
            expect(result.greenFraction).toBe(1);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}

// The tests below draw full-screen quads of a plain color without a scene, and read the pixels of what they drew in.

interface IScissorTestHelpers {
    gpuErrors: string[];
    whenReadyAsync: () => Promise<void>;
    drawQuad: (color: "red" | "green" | "blue") => void;
    /** the number of pixels of each of the three colors in RGBA bytes, and of anything else */
    count: (pixels: ArrayBufferView) => { red: number; green: number; blue: number; other: number };
}

async function InitAsync(page: Page): Promise<void> {
    await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
    await page.evaluate(evaluateInitEngine, { engineName: "webgpu" });
    await page.evaluate(async () => {
        const BABYLON = window.BABYLON;
        const engine = window.engine as WebGPUEngine;
        const renderer = new BABYLON.EffectRenderer(engine);
        const colors = { red: "1., 0., 0.", green: "0., 1., 0.", blue: "0., 0., 1." };
        const quads: { [color: string]: InstanceType<typeof BABYLON.EffectWrapper> } = {};
        for (const [color, rgb] of Object.entries(colors)) {
            BABYLON.ShaderStore.ShadersStoreWGSL[`scissorTest${color}FragmentShader`] = `
                varying vUV: vec2f;
                @fragment
                fn main(input: FragmentInputs) -> FragmentOutputs {
                    fragmentOutputs.color = vec4f(${rgb}, 1.);
                }`;
            quads[color] = new BABYLON.EffectWrapper({
                engine,
                name: `scissorTest${color}`,
                fragmentShader: `scissorTest${color}`,
                useShaderStore: true,
                shaderLanguage: BABYLON.ShaderLanguage.WGSL,
            });
        }
        const helpers: IScissorTestHelpers = {
            gpuErrors: [],
            whenReadyAsync: async () => {
                while (!Object.values(quads).every((quad) => quad.effect.isReady())) {
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
            },
            drawQuad: (color) => {
                renderer.applyEffectWrapper(quads[color]);
                renderer.draw();
            },
            count: (pixels) => {
                const bytes = pixels as Uint8Array;
                const counts = { red: 0, green: 0, blue: 0, other: 0 };
                for (let i = 0; i < bytes.length; i += 4) {
                    const key = `${bytes[i]},${bytes[i + 1]},${bytes[i + 2]},${bytes[i + 3]}`;
                    counts[key === "255,0,0,255" ? "red" : key === "0,255,0,255" ? "green" : key === "0,0,255,255" ? "blue" : "other"]++;
                }
                return counts;
            },
        };
        engine._device.addEventListener("uncapturederror", (event) => helpers.gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));
        (window as any).scissorTest = helpers;
        await helpers.whenReadyAsync();
    });
}

// Rendering group 1 clears the depth buffer with a scissor rectangle, which is not the one group 0 draws with. In a snapshot recorded in
// the compatibility mode, the clear is encoded in the render pass at once and the draws in a bundle list, which the pass runs when it ends:
// the scissor of the clear must not stand for the one of the draws.
// - "each group": group 0 draws a blue plane in the left half of the canvas, and group 1 a green plane in front of it, in the half in
//   the middle, which it clears first.
// - "the clear only": group 0 draws a blue plane without a scissor. Group 1 clears the half in the middle, then draws a small box without
//   a scissor.
for (const compatibilityMode of [true, false]) {
    for (const snapshot of ["none", "standard", "fast"]) {
        for (const rectangles of ["each group", "the clear only"]) {
            test(`WebGPU keeps the scissor of the draws around a clear with another one (compatibilityMode = ${compatibilityMode}, snapshot = ${snapshot}, a rectangle for ${rectangles})`, async ({
                page,
            }) => {
                await InitAsync(page);

                try {
                    const result = await page.evaluate(
                        async ({ compatibilityMode, snapshot, rectangles }) => {
                            const BABYLON = window.BABYLON;
                            const engine = window.engine as WebGPUEngine;
                            const helpers = (window as any).scissorTest as IScissorTestHelpers;
                            engine.compatibilityMode = compatibilityMode;

                            const scene = new BABYLON.Scene(engine);
                            scene.clearColor = new BABYLON.Color4(1, 0, 0, 1);
                            new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);

                            const unlit = (name: string, color: Color3) => {
                                const material = new BABYLON.StandardMaterial(name, scene);
                                material.disableLighting = true;
                                material.emissiveColor = color;
                                return material;
                            };
                            const group0 = BABYLON.MeshBuilder.CreatePlane("group0", { size: 50 }, scene);
                            group0.position.z = 1;
                            group0.material = unlit("blue", BABYLON.Color3.Blue());
                            const group1 =
                                rectangles === "each group"
                                    ? BABYLON.MeshBuilder.CreatePlane("group1", { size: 50 }, scene)
                                    : BABYLON.MeshBuilder.CreateBox("group1", { size: 0.1 }, scene);
                            group1.renderingGroupId = 1;
                            group1.material = unlit("green", BABYLON.Color3.Green());

                            const width = engine.getRenderWidth();
                            const height = engine.getRenderHeight();
                            const quarter = width >> 2;
                            let expected: string;
                            // an observer of onBeforeRenderingGroupObservable sets the rectangle before the group clears the depth buffer
                            if (rectangles === "each group") {
                                scene.onBeforeRenderingGroupObservable.add((info) => engine.enableScissor(info.renderingGroupId === 0 ? 0 : quarter, 0, 2 * quarter, height));
                                scene.onAfterRenderingGroupObservable.add((info) => {
                                    if (info.renderingGroupId === 1) {
                                        engine.disableScissor();
                                    }
                                });
                                expected = "B".repeat(quarter) + "G".repeat(2 * quarter) + "R".repeat(width - 3 * quarter);
                            } else {
                                scene.onBeforeRenderingGroupObservable.add((info) => {
                                    if (info.renderingGroupId === 1) {
                                        engine.enableScissor(quarter, 0, 2 * quarter, height);
                                    }
                                });
                                group1.onBeforeRenderObservable.add(() => engine.disableScissor());
                                // the box does not reach the first and last rows of the canvas
                                expected = "B".repeat(width);
                            }

                            // the color of each column of the canvas, from its first and last rows
                            const blueByte = navigator.gpu.getPreferredCanvasFormat() === "bgra8unorm" ? 0 : 2;
                            const renderFrameAsync = async () => {
                                engine.beginFrame();
                                scene.render();
                                const read = engine.readPixels(0, 0, width, height);
                                engine.endFrame();
                                const pixels = (await read) as Uint8Array;
                                let columns = "";
                                for (let x = 0; x < width; x++) {
                                    const top = x * 4;
                                    const bottom = ((height - 1) * width + x) * 4;
                                    let color = "?";
                                    for (const [name, byte] of [
                                        ["B", blueByte],
                                        ["G", 1],
                                        ["R", 2 - blueByte],
                                    ] as const) {
                                        if (
                                            pixels[top + byte] > 200 &&
                                            pixels[bottom + byte] > 200 &&
                                            pixels[top + ((byte + 1) % 3)] < 50 &&
                                            pixels[bottom + ((byte + 2) % 3)] < 50
                                        ) {
                                            color = name;
                                        }
                                    }
                                    columns += color;
                                }
                                return columns;
                            };

                            await scene.whenReadyAsync();
                            const frames: string[] = [];
                            for (let frame = 0; frame < 3; frame++) {
                                frames[0] = await renderFrameAsync();
                            }
                            if (snapshot !== "none") {
                                engine.snapshotRenderingMode = snapshot === "fast" ? BABYLON.Constants.SNAPSHOTRENDERING_FAST : BABYLON.Constants.SNAPSHOTRENDERING_STANDARD;
                                engine.snapshotRendering = true;
                                // the frame the snapshot records, then two frames it plays
                                for (let frame = 0; frame < 3; frame++) {
                                    frames.push(await renderFrameAsync());
                                }
                            }
                            await engine._device.queue.onSubmittedWorkDone();

                            return { frames: frames.map((columns) => (columns === expected ? "as expected" : columns)), gpuErrors: helpers.gpuErrors };
                        },
                        { compatibilityMode, snapshot, rectangles }
                    );

                    expect(result.gpuErrors).toEqual([]);
                    expect(result.frames).toEqual(result.frames.map(() => "as expected"));
                } finally {
                    await page.evaluate(evaluateDisposeEngine);
                }
            });
        }
    }
}

// unBindFramebuffer() calls onBeforeUnbind in the open render pass of the render target, with no current render target: the scissor must
// follow that render pass, not the canvas: its extent, and its rectangles given from the top of the target. The first quad is clipped to
// the top left of the target; the callback then draws a green quad, with the scissor disabled or with another rectangle.
for (const compatibilityMode of [true, false]) {
    for (const lodLevel of [0, 2]) {
        for (const inCallback of ["disableScissor", "enableScissor"]) {
            test(`WebGPU ${inCallback} in onBeforeUnbind follows the render pass of a render target (compatibilityMode = ${compatibilityMode}, mip level ${lodLevel})`, async ({
                page,
            }) => {
                await InitAsync(page);

                try {
                    const result = await page.evaluate(
                        async ({ compatibilityMode, lodLevel, inCallback }) => {
                            const BABYLON = window.BABYLON;
                            const engine = window.engine as WebGPUEngine;
                            const helpers = (window as any).scissorTest as IScissorTestHelpers;
                            engine.compatibilityMode = compatibilityMode;

                            // smaller than the canvas, whatever its size
                            const size = 64;
                            const extent = size >> lodLevel;
                            const target = engine.createRenderTargetTexture(size, {
                                generateMipMaps: lodLevel > 0,
                                generateDepthBuffer: false,
                                generateStencilBuffer: false,
                                type: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                                format: BABYLON.Constants.TEXTUREFORMAT_RGBA,
                                samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                            });

                            engine.beginFrame();
                            engine.bindFramebuffer(target, 0, undefined, undefined, true, lodLevel);
                            engine.clear(new BABYLON.Color4(1, 0, 0, 1), true, false);
                            engine.enableScissor(0, 0, 2, 2);
                            helpers.drawQuad("blue");
                            engine.unBindFramebuffer(target, true, () => {
                                if (inCallback === "disableScissor") {
                                    engine.disableScissor();
                                } else {
                                    engine.enableScissor(4, 4, 3, 2);
                                }
                                helpers.drawQuad("green");
                            });
                            engine.disableScissor();
                            engine.endFrame();

                            const pixels = await engine._readTexturePixels(target.texture!, extent, extent, -1, lodLevel);
                            await engine._device.queue.onSubmittedWorkDone();
                            target.dispose();
                            // the rows and columns of the green pixels: left, top, right, bottom
                            const bytes = pixels as Uint8Array;
                            const green = [extent, extent, -1, -1];
                            for (let i = 0; i < extent * extent; i++) {
                                if (bytes[i * 4 + 1] === 255) {
                                    green[0] = Math.min(green[0], i % extent);
                                    green[1] = Math.min(green[1], Math.floor(i / extent));
                                    green[2] = Math.max(green[2], i % extent);
                                    green[3] = Math.max(green[3], Math.floor(i / extent));
                                }
                            }
                            return { counts: helpers.count(pixels), green, extent, gpuErrors: helpers.gpuErrors };
                        },
                        { compatibilityMode, lodLevel, inCallback }
                    );

                    const pixelCount = result.extent * result.extent;
                    expect(result.gpuErrors).toEqual([]);
                    expect(result.counts).toEqual(
                        inCallback === "disableScissor" ? { red: 0, green: pixelCount, blue: 0, other: 0 } : { red: pixelCount - 4 - 6, green: 6, blue: 4, other: 0 }
                    );
                    expect(result.green).toEqual(inCallback === "disableScissor" ? [0, 0, result.extent - 1, result.extent - 1] : [4, 4, 6, 5]);
                } finally {
                    await page.evaluate(evaluateDisposeEngine);
                }
            });
        }
    }
}

// The same through a RenderTargetTexture: its onAfterRenderObservable is notified from onBeforeUnbind.
for (const compatibilityMode of [true, false]) {
    test(`WebGPU disableScissor in onAfterRenderObservable restores the whole render target texture (compatibilityMode = ${compatibilityMode})`, async ({ page }) => {
        await InitAsync(page);

        try {
            const result = await page.evaluate(async (compatibilityMode) => {
                const BABYLON = window.BABYLON;
                const engine = window.engine as WebGPUEngine;
                const helpers = (window as any).scissorTest as IScissorTestHelpers;
                engine.compatibilityMode = compatibilityMode;

                const scene = new BABYLON.Scene(engine);
                new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                const material = new BABYLON.StandardMaterial("blue", scene);
                material.disableLighting = true;
                material.emissiveColor = BABYLON.Color3.Blue();
                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 0.2 }, scene);
                box.material = material;

                const target = new BABYLON.RenderTargetTexture("target", 64, scene, false);
                target.renderList = [box];
                target.clearColor = new BABYLON.Color4(1, 0, 0, 1);
                target.onBeforeRenderObservable.add(() => engine.enableScissor(0, 0, 8, 8));
                target.onAfterRenderObservable.add(() => {
                    engine.disableScissor();
                    helpers.drawQuad("green");
                });
                scene.customRenderTargets.push(target);

                await scene.whenReadyAsync();
                for (let frame = 0; frame < 3; frame++) {
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                }
                const pixels = (await target.readPixels())!;
                await engine._device.queue.onSubmittedWorkDone();
                return { counts: helpers.count(pixels), gpuErrors: helpers.gpuErrors };
            }, compatibilityMode);

            expect(result.gpuErrors).toEqual([]);
            expect(result.counts).toEqual({ red: 0, green: 64 * 64, blue: 0, other: 0 });
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}

// An empty scissor rectangle clips every pixel: clear() touches nothing, on an integer render target as well, which no clear can be drawn
// in. A rectangle with a negative size is not an empty one, nor a disabled scissor: WebGPU rejects it.
for (const compatibilityMode of [true, false]) {
    for (const integer of [true, false]) {
        test(`WebGPU clears nothing with an empty scissor rectangle (compatibilityMode = ${compatibilityMode}, integer render target = ${integer})`, async ({ page }) => {
            await InitAsync(page);

            try {
                const result = await page.evaluate(
                    async ({ compatibilityMode, integer }) => {
                        const BABYLON = window.BABYLON;
                        const engine = window.engine as WebGPUEngine;
                        const helpers = (window as any).scissorTest as IScissorTestHelpers;
                        engine.compatibilityMode = compatibilityMode;

                        const target = engine.createRenderTargetTexture(16, {
                            generateMipMaps: false,
                            generateDepthBuffer: false,
                            generateStencilBuffer: false,
                            type: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                            format: integer ? BABYLON.Constants.TEXTUREFORMAT_RGBA_INTEGER : BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                        });

                        const errors: string[] = [];
                        engine.beginFrame();
                        engine.bindFramebuffer(target);
                        // blue: an integer render target is cleared with the color times 255
                        engine.clear(new BABYLON.Color4(0, 0, 1, 1), true, false);
                        for (const rectangle of [
                            [0, 0, 0, 0],
                            [2, 2, 4, 0],
                            [2, 2, 0, 4],
                            // on the edges of the target
                            [16, 16, 0, 0],
                            [0, 16, 16, 0],
                            // empty once WebGPU takes the integer part of each coordinate
                            [16.5, 0, 0, 4],
                            [0, 16.5, 4, 0],
                            [2, 2, 0.5, 4],
                        ]) {
                            engine.enableScissor(rectangle[0], rectangle[1], rectangle[2], rectangle[3]);
                            try {
                                engine.clear(new BABYLON.Color4(1, 0, 0, 1), true, false);
                                if (!integer) {
                                    helpers.drawQuad("green");
                                }
                            } catch (error) {
                                errors.push(`${rectangle}: ${(error as Error).message}`);
                            }
                        }
                        engine.disableScissor();
                        engine.unBindFramebuffer(target, true);
                        engine.endFrame();

                        const pixels = await engine._readTexturePixels(target.texture!, 16, 16);
                        await engine._device.queue.onSubmittedWorkDone();
                        target.dispose();
                        return { counts: helpers.count(pixels), errors, gpuErrors: helpers.gpuErrors };
                    },
                    { compatibilityMode, integer }
                );

                expect(result.errors).toEqual([]);
                expect(result.gpuErrors).toEqual([]);
                expect(result.counts).toEqual({ red: 0, green: 0, blue: 16 * 16, other: 0 });
            } finally {
                await page.evaluate(evaluateDisposeEngine);
            }
        });
    }

    test(`WebGPU does not take a scissor rectangle with a negative size for a disabled scissor (compatibilityMode = ${compatibilityMode})`, async ({ page }) => {
        await InitAsync(page);

        try {
            const result = await page.evaluate(async (compatibilityMode) => {
                const engine = window.engine as WebGPUEngine;
                const helpers = (window as any).scissorTest as IScissorTestHelpers;
                engine.compatibilityMode = compatibilityMode;

                let error = "none";
                engine.beginFrame();
                engine.enableScissor(0, 0, -1, 0);
                try {
                    helpers.drawQuad("green");
                    // the scissor commands of a bundle list reach the render pass when it ends
                    engine._endCurrentRenderPass();
                } catch (thrown) {
                    error = (thrown as Error).name;
                }
                return error;
            }, compatibilityMode);

            expect(result).toBe("TypeError");
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}

// A render target wrapper can be created on an existing texture of another size (the colorAttachment option): the render pass has the
// extent of the texture, which is what a disabled scissor covers. The wrapper is 128x128 and its texture 64x64, with a 64x64 viewport.
for (const compatibilityMode of [true, false]) {
    for (const where of ["the render pass", "onBeforeUnbind"]) {
        test(`WebGPU disableScissor in ${where} restores the extent of the texture of a larger render target wrapper (compatibilityMode = ${compatibilityMode})`, async ({
            page,
        }) => {
            await InitAsync(page);

            try {
                const result = await page.evaluate(
                    async ({ compatibilityMode, where }) => {
                        const BABYLON = window.BABYLON;
                        const engine = window.engine as WebGPUEngine;
                        const helpers = (window as any).scissorTest as IScissorTestHelpers;
                        engine.compatibilityMode = compatibilityMode;

                        const options = {
                            generateMipMaps: false,
                            generateDepthBuffer: false,
                            generateStencilBuffer: false,
                            type: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                            format: BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                        };
                        const owner = engine.createRenderTargetTexture(64, options);
                        const wrapper = engine.createRenderTargetTexture(128, { ...options, colorAttachment: owner.texture! });

                        const restore = () => {
                            engine.disableScissor();
                            helpers.drawQuad("green");
                        };
                        engine.beginFrame();
                        engine.bindFramebuffer(wrapper, 0, 64, 64, true);
                        engine.clear(new BABYLON.Color4(1, 0, 0, 1), true, false);
                        engine.enableScissor(0, 0, 2, 2);
                        helpers.drawQuad("blue");
                        if (where === "the render pass") {
                            restore();
                            engine.unBindFramebuffer(wrapper, true);
                        } else {
                            engine.unBindFramebuffer(wrapper, true, restore);
                        }
                        engine.endFrame();

                        const pixels = await engine._readTexturePixels(owner.texture!, 64, 64);
                        await engine._device.queue.onSubmittedWorkDone();
                        return { counts: helpers.count(pixels), gpuErrors: helpers.gpuErrors };
                    },
                    { compatibilityMode, where }
                );

                expect(result.gpuErrors).toEqual([]);
                expect(result.counts).toEqual({ red: 0, green: 64 * 64, blue: 0, other: 0 });
            } finally {
                await page.evaluate(evaluateDisposeEngine);
            }
        });
    }
}

// In the compatibility mode, the draws of a render pass are encoded in the pass, and those of a snapshot being recorded in a bundle
// list, which the pass runs when it ends. When a snapshot starts or stops being recorded in an open render pass, the first draw encoded
// in the other one sets its scissor, be it the rectangle of the last draw: in a played frame, the bundle list runs in a render pass
// that starts on its whole attachment. The green quad is drawn with the rectangle the quad before it was drawn with.
for (const snapshot of ["standard", "fast"]) {
    for (const clear of ["no clear", "a clear with the same rectangle"]) {
        test(`WebGPU sets the scissor of the first draw of a snapshot recorded from the middle of a render pass (${snapshot} snapshot, ${clear})`, async ({ page }) => {
            await InitAsync(page);

            try {
                const result = await page.evaluate(
                    async ({ snapshot, clear }) => {
                        const BABYLON = window.BABYLON;
                        const engine = window.engine as WebGPUEngine;
                        const helpers = (window as any).scissorTest as IScissorTestHelpers;
                        engine.compatibilityMode = true;
                        engine.snapshotRenderingMode = snapshot === "fast" ? BABYLON.Constants.SNAPSHOTRENDERING_FAST : BABYLON.Constants.SNAPSHOTRENDERING_STANDARD;

                        const target = engine.createRenderTargetTexture(64, {
                            generateMipMaps: false,
                            generateDepthBuffer: false,
                            generateStencilBuffer: false,
                            type: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                            format: BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                        });

                        // the frame that records the snapshot from the middle of its render pass, then two frames that play it
                        const frames = [];
                        for (let frame = 0; frame < 3; frame++) {
                            engine.beginFrame();
                            engine.bindFramebuffer(target, 0, undefined, undefined, true);
                            // in the open render pass, for a played frame to go through the render pass of the recorded one
                            engine.enableScissor(0, 0, 64, 64);
                            engine.clear(new BABYLON.Color4(1, 0, 0, 1), true, false);
                            engine.enableScissor(0, 0, 8, 8);
                            helpers.drawQuad("blue");
                            if (frame === 0) {
                                engine.snapshotRendering = true;
                            }
                            if (clear !== "no clear") {
                                engine.clear(new BABYLON.Color4(0, 0, 1, 1), true, false);
                            }
                            helpers.drawQuad("green");
                            engine.unBindFramebuffer(target, true);
                            engine.disableScissor();
                            engine.endFrame();
                            frames.push(helpers.count(await engine._readTexturePixels(target.texture!, 64, 64)));
                        }
                        await engine._device.queue.onSubmittedWorkDone();
                        engine.snapshotRendering = false;
                        return { frames, gpuErrors: helpers.gpuErrors };
                    },
                    { snapshot, clear }
                );

                expect(result.gpuErrors).toEqual([]);
                const expected = { red: 64 * 64 - 8 * 8, green: 8 * 8, blue: 0, other: 0 };
                expect(result.frames).toEqual([expected, expected, expected]);
            } finally {
                await page.evaluate(evaluateDisposeEngine);
            }
        });
    }
}

test("WebGPU sets the scissor of the first draw in a render pass once a snapshot is not recorded any more", async ({ page }) => {
    await InitAsync(page);

    try {
        const result = await page.evaluate(async () => {
            const BABYLON = window.BABYLON;
            const engine = window.engine as WebGPUEngine;
            const helpers = (window as any).scissorTest as IScissorTestHelpers;
            engine.compatibilityMode = true;

            const target = engine.createRenderTargetTexture(64, {
                generateMipMaps: false,
                generateDepthBuffer: false,
                generateStencilBuffer: false,
                type: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                format: BABYLON.Constants.TEXTUREFORMAT_RGBA,
                samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            });

            engine.beginFrame();
            engine.snapshotRendering = true;
            engine.bindFramebuffer(target, 0, undefined, undefined, true);
            engine.enableScissor(0, 0, 64, 64);
            engine.clear(new BABYLON.Color4(1, 0, 0, 1), true, false);
            engine.enableScissor(0, 0, 8, 8);
            // recorded in the bundle list of the snapshot
            helpers.drawQuad("blue");
            engine.snapshotRendering = false;
            // encoded in the render pass, which the clear left on its whole attachment
            helpers.drawQuad("green");
            engine.unBindFramebuffer(target, true);
            engine.disableScissor();
            engine.endFrame();

            const pixels = await engine._readTexturePixels(target.texture!, 64, 64);
            await engine._device.queue.onSubmittedWorkDone();
            return { counts: helpers.count(pixels), gpuErrors: helpers.gpuErrors };
        });

        expect(result.gpuErrors).toEqual([]);
        expect(result.counts).toEqual({ red: 64 * 64 - 8 * 8, green: 8 * 8, blue: 0, other: 0 });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});

// The first draw recorded in the bundle list has no scissor command: it relies on the whole attachment the render pass starts on. The
// snapshot stops being recorded and a draw in the pass sets a rectangle before it is recorded again: the pass is set on its whole
// attachment again before it runs the bundle list when it ends.
test("WebGPU keeps the whole attachment for the first recorded draw when a snapshot is recorded again after a draw in the render pass", async ({ page }) => {
    await InitAsync(page);

    try {
        const result = await page.evaluate(async () => {
            const BABYLON = window.BABYLON;
            const engine = window.engine as WebGPUEngine;
            const helpers = (window as any).scissorTest as IScissorTestHelpers;
            engine.compatibilityMode = true;

            const target = engine.createRenderTargetTexture(64, {
                generateMipMaps: false,
                generateDepthBuffer: false,
                generateStencilBuffer: false,
                type: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                format: BABYLON.Constants.TEXTUREFORMAT_RGBA,
                samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            });

            engine.beginFrame();
            engine.snapshotRendering = true;
            engine.bindFramebuffer(target, 0, undefined, undefined, true);
            // in the open render pass, which the clear leaves on its whole attachment
            engine.enableScissor(0, 0, 64, 64);
            engine.clear(new BABYLON.Color4(1, 0, 0, 1), true, false);
            engine.disableScissor();
            // recorded in the bundle list without a scissor command
            helpers.drawQuad("blue");
            engine.snapshotRendering = false;
            // encoded in the render pass, with a rectangle
            engine.enableScissor(0, 0, 8, 8);
            helpers.drawQuad("red");
            engine.snapshotRendering = true;
            // recorded in the bundle list again, after the scissor command of its rectangle
            helpers.drawQuad("green");
            engine.unBindFramebuffer(target, true);
            engine.disableScissor();
            engine.endFrame();

            const pixels = await engine._readTexturePixels(target.texture!, 64, 64);
            await engine._device.queue.onSubmittedWorkDone();
            engine.snapshotRendering = false;
            target.dispose();
            return { counts: helpers.count(pixels), gpuErrors: helpers.gpuErrors };
        });

        expect(result.gpuErrors).toEqual([]);
        expect(result.counts).toEqual({ red: 0, green: 8 * 8, blue: 64 * 64 - 8 * 8, other: 0 });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});

// An empty rectangle that the attachment does not contain is not a clear of nothing: WebGPU reports it, as it does for a draw.
for (const compatibilityMode of [true, false]) {
    test(`WebGPU reports an empty scissor rectangle outside of the render target that a clear is issued with (compatibilityMode = ${compatibilityMode})`, async ({ page }) => {
        await InitAsync(page);

        try {
            const result = await page.evaluate(async (compatibilityMode) => {
                const BABYLON = window.BABYLON;
                const engine = window.engine as WebGPUEngine;
                const helpers = (window as any).scissorTest as IScissorTestHelpers;
                engine.compatibilityMode = compatibilityMode;

                const target = engine.createRenderTargetTexture(16, {
                    generateMipMaps: false,
                    generateDepthBuffer: false,
                    generateStencilBuffer: false,
                    type: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                    format: BABYLON.Constants.TEXTUREFORMAT_RGBA,
                    samplingMode: BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                });

                // open from the clear to the end of the frame: the render pass ends, and runs its bundle list, in it
                engine._device.pushErrorScope("validation");
                engine.beginFrame();
                engine.bindFramebuffer(target);
                engine.enableScissor(17, 0, 0, 4);
                engine.clear(new BABYLON.Color4(1, 0, 0, 1), true, false);
                engine.disableScissor();
                engine.unBindFramebuffer(target, true);
                engine.endFrame();
                const error = await engine._device.popErrorScope();
                target.dispose();
                return { error: error?.message ?? null, gpuErrors: helpers.gpuErrors };
            }, compatibilityMode);

            expect(result.error).toMatch(/scissor/i);
            expect(result.gpuErrors).toEqual([]);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
