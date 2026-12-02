import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// A rig rendered with multiview (OVR_multiview2) the way WebXR renders it: the parent camera, at the head, renders both eyes at once into
// the two layers of its output, and the post-processes of the parent run for each eye (its rig camera). Each eye must look as it does when
// it renders on its own with the same post-processes: the post-processes of an eye read the view of the eye, with the matrices and the
// histories of the eye, and write the layer of the eye.
const Cases = ["image processing", "TAA", "SSAO2 (prepass)", "SSAO2 (multisampled prepass)", "SSAO2 (geometry buffer)", "SSR (prepass)", "SSR (geometry buffer)"] as const;

for (const pipelineName of Cases) {
    test(`runs the post-processes of each eye with multiview: ${pipelineName}`, async ({ page }) => {
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
        await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

        const result = await page.evaluate(
            async ({ pipelineName }) => {
                const BABYLON = window.BABYLON;
                const size = 64;
                const canvas = document.createElement("canvas");
                canvas.width = size;
                canvas.height = size;
                const engine = new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
                try {
                    if (!engine.getCaps().multiview) {
                        return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
                    }
                    const scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0.2, 0.3, 0.5, 1);

                    // the same random numbers in every pipeline (SSAO2 samples its hemisphere at random)
                    const random = Math.random;
                    const seedRandom = () => {
                        let seed = 1234567;
                        Math.random = () => {
                            seed = (seed * 16807) % 2147483647;
                            return (seed - 1) / 2147483646;
                        };
                    };

                    // a ground and boxes in front of the eyes: occlusion, reflections, and views that differ between the eyes
                    new BABYLON.HemisphericLight("sky", new BABYLON.Vector3(0.3, 1, -0.2), scene);
                    const sun = new BABYLON.DirectionalLight("sun", new BABYLON.Vector3(-0.5, -1, 0.8), scene);
                    sun.intensity = 0.7;
                    const ground = BABYLON.MeshBuilder.CreateGround("ground", { width: 20, height: 20 }, scene);
                    ground.position.y = -1;
                    const groundMaterial = new BABYLON.PBRMaterial("ground", scene);
                    groundMaterial.albedoColor = new BABYLON.Color3(0.6, 0.6, 0.6);
                    groundMaterial.metallic = 0.9;
                    groundMaterial.roughness = 0.1;
                    ground.material = groundMaterial;
                    const colors = [
                        [1, 0.2, 0.2],
                        [0.2, 1, 0.2],
                        [0.2, 0.2, 1],
                        [1, 1, 0.2],
                    ];
                    colors.forEach((color, index) => {
                        const box = BABYLON.MeshBuilder.CreateBox(`box${index}`, { size: 1 }, scene);
                        box.position.set(-1.6 + index * 1.1, -0.5 + (index % 2) * 0.4, 3 + index * 0.6);
                        box.rotation.y = 0.4 * index;
                        const material = new BABYLON.PBRMaterial(`box${index}`, scene);
                        material.albedoColor = new BABYLON.Color3(color[0], color[1], color[2]);
                        material.metallic = 0;
                        material.roughness = 0.6;
                        box.material = material;
                    });

                    // eyes 0.4 m apart looking along +z, turned inwards, with off-axis frustums (wider to the outside) like the eyes of a headset:
                    // their views differ in position, direction and projection
                    const offAxis = (left: number, right: number, bottom: number, top: number) => {
                        const near = 0.1;
                        const far = 100;
                        return BABYLON.Matrix.FromValues(
                            2 / (right - left),
                            0,
                            0,
                            0,
                            0,
                            2 / (top - bottom),
                            0,
                            0,
                            -(right + left) / (right - left),
                            -(top + bottom) / (top - bottom),
                            far / (far - near),
                            1,
                            0,
                            0,
                            (-far * near) / (far - near),
                            0
                        );
                    };
                    const projections = [offAxis(-1.1, 0.8, -0.9, 0.9), offAxis(-0.8, 1.1, -0.9, 0.9)];
                    const eyePositions = [new BABYLON.Vector3(-0.2, 0, 0), new BABYLON.Vector3(0.2, 0, 0)];
                    const eyeYaws = [0.1, -0.1];
                    const head = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
                    head.freezeProjectionMatrix(projections[0].clone());
                    head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                    const eyes = eyePositions.map((position, index) => {
                        const eye = new BABYLON.TargetCamera(`eye${index}`, position.clone(), scene);
                        eye.rotation.y = eyeYaws[index];
                        eye.isRigCamera = true;
                        eye.rigParent = head;
                        eye.freezeProjectionMatrix(projections[index].clone());
                        return eye;
                    });
                    head._rigCameras.push(...eyes);

                    // the post-processes, for the given cameras
                    const createPipeline = (cameras: any[]) => {
                        seedRandom();
                        try {
                            switch (pipelineName) {
                                case "image processing": {
                                    const postProcesses = cameras.map((camera) => {
                                        const postProcess = new BABYLON.ImageProcessingPostProcess("ip", 1, camera);
                                        postProcess.contrast = 1.6;
                                        postProcess.exposure = 1.3;
                                        postProcess.vignetteEnabled = true;
                                        postProcess.vignetteWeight = 4;
                                        return postProcess;
                                    });
                                    return { dispose: () => postProcesses.forEach((postProcess, index) => postProcess.dispose(cameras[index])) };
                                }
                                case "TAA": {
                                    const pipeline = new BABYLON.TAARenderingPipeline("taa", scene, cameras);
                                    pipeline.samples = 8;
                                    return pipeline;
                                }
                                case "SSAO2 (prepass)":
                                case "SSAO2 (multisampled prepass)":
                                case "SSAO2 (geometry buffer)": {
                                    const pipeline = new BABYLON.SSAO2RenderingPipeline(
                                        "ssao",
                                        scene,
                                        { ssaoRatio: 1, blurRatio: 1 },
                                        cameras,
                                        pipelineName === "SSAO2 (geometry buffer)"
                                    );
                                    pipeline.radius = 1;
                                    pipeline.totalStrength = 2;
                                    pipeline.samples = 8;
                                    pipeline.expensiveBlur = false;
                                    if (pipelineName === "SSAO2 (multisampled prepass)" && cameras[0] === head) {
                                        // (the views are not multisampled without OVR_multiview_multisampled_render_to_texture: each eye renders
                                        // as it renders alone without multisampling, from the textures of the prepass, which are not resolved
                                        // from its multisampled buffers)
                                        pipeline.textureSamples = 4;
                                    }
                                    return pipeline;
                                }
                                default: {
                                    const pipeline = new BABYLON.SSRRenderingPipeline("ssr", scene, cameras, pipelineName === "SSR (geometry buffer)");
                                    pipeline.strength = 1;
                                    pipeline.reflectivityThreshold = 0;
                                    pipeline.step = 0.1;
                                    pipeline.maxDistance = 20;
                                    pipeline.blurDispersionStrength = 0;
                                    return pipeline;
                                }
                            }
                        } finally {
                            Math.random = random;
                        }
                    };

                    const gl = (engine as any)._gl as WebGL2RenderingContext;
                    const frames = pipelineName === "TAA" ? 6 : 3;
                    const render = async () => {
                        await scene.whenReadyAsync();
                        for (let frame = 0; frame < frames; frame++) {
                            // (the eyes take the same TAA sample in a frame)
                            engine.beginFrame();
                            scene.render();
                            engine.endFrame();
                        }
                    };
                    const readCanvas = () => {
                        const pixels = new Uint8Array(size * size * 4);
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                        return pixels;
                    };

                    // each eye on its own into the canvas, with its own pipeline
                    const single = new BABYLON.FreeCamera("single", BABYLON.Vector3.Zero(), scene);
                    scene.activeCamera = single;
                    const renderAlone = async (eye: number, position = eyePositions[eye]) => {
                        single.position.copyFrom(position);
                        single.rotation.y = eyeYaws[eye];
                        single.freezeProjectionMatrix(projections[eye].clone());
                        single.getViewMatrix(true);
                        const pipeline = createPipeline([single]);
                        await render();
                        const pixels = readCanvas();
                        pipeline.dispose();
                        return pixels;
                    };
                    const alone = [await renderAlone(0), await renderAlone(1)];
                    // each eye's post-processes run from the head: the scene tells the eyes apart from the head
                    const fromHead = [await renderAlone(0, BABYLON.Vector3.Zero()), await renderAlone(1, BABYLON.Vector3.Zero())];
                    // without post-processes: the pipeline changes the image
                    single.position.copyFrom(eyePositions[0]);
                    single.rotation.y = eyeYaws[0];
                    single.freezeProjectionMatrix(projections[0].clone());
                    single.getViewMatrix(true);
                    await render();
                    const withoutPostProcesses = readCanvas();

                    // both eyes at once, as WebXR sets it up: the output of the head is a 2-layer multiview target
                    const multiviewHead = head as any;
                    multiviewHead._resizeOrCreateMultiviewTexture(size, size);
                    const output = multiviewHead._multiviewTexture;
                    multiviewHead._multiviewTexture = null;
                    head.outputRenderTarget = output;
                    head._renderingMultiview = true;
                    scene.activeCamera = head;
                    // the eyes are where they were (TAA drops the history of a camera that moved)
                    eyes.forEach((eye) => eye.getViewMatrix(true));
                    const pipeline = createPipeline([head]);
                    // the first frames, while the shaders of the path of the eyes compile (held pending here): the head renders as without
                    // its post-processes, the prepass of an effect included, in one mode (a multiview draw into the single-view textures of
                    // the prepass, or a single view drawn into both layers, is a GL error)
                    gl.getError();
                    const isReady = BABYLON.PostProcess.prototype.isReady;
                    BABYLON.PostProcess.prototype.isReady = function (this: any) {
                        return this.name === "multiviewLayer" ? false : isReady.call(this);
                    };
                    for (let frame = 0; frame < 3; frame++) {
                        engine.beginFrame();
                        scene.render();
                        engine.endFrame();
                    }
                    BABYLON.PostProcess.prototype.isReady = isReady;
                    const pendingError = gl.getError();
                    await render();
                    const readLayer = (layer: number) => {
                        const pixels = new Uint8Array(size * size * 4);
                        const framebuffer = gl.createFramebuffer();
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
                        gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, output.renderTarget._colorTextureArray, 0, layer);
                        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                        gl.deleteFramebuffer(framebuffer);
                        return pixels;
                    };
                    const together = [readLayer(0), readLayer(1)];
                    const error = gl.getError();

                    // the pipeline goes away: the eyes render without post-processes again, and the targets of the eyes are released
                    // (the pipeline gives the frozen projections of the eyes their terms without the jitter of TAA back)
                    pipeline.dispose();
                    await render();
                    const afterDispose = readLayer(0);
                    const released = !multiviewHead._multiviewPostProcessing || multiviewHead._multiviewPostProcessing._sceneColors.length === 0;

                    // the share of pixels whose color differs by more than a quantization step
                    const differing = (a: Uint8Array, b: Uint8Array) => {
                        let count = 0;
                        for (let i = 0; i < a.length; i += 4) {
                            if (Math.abs(a[i] - b[i]) > 3 || Math.abs(a[i + 1] - b[i + 1]) > 3 || Math.abs(a[i + 2] - b[i + 2]) > 3) {
                                count++;
                            }
                        }
                        return count / (a.length / 4);
                    };

                    const toDataUrl = (pixels: Uint8Array) => {
                        const image = document.createElement("canvas");
                        image.width = size;
                        image.height = size;
                        const context = image.getContext("2d")!;
                        const data = context.createImageData(size, size);
                        // the rows of readPixels go up
                        for (let y = 0; y < size; y++) {
                            data.data.set(pixels.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
                        }
                        context.putImageData(data, 0, 0);
                        return image.toDataURL();
                    };

                    return {
                        error,
                        pendingError,
                        released,
                        postProcessesVsNone: differing(alone[0], withoutPostProcesses),
                        fromHeadVsAlone: [differing(fromHead[0], alone[0]), differing(fromHead[1], alone[1])],
                        multiviewVsAlone: [differing(together[0], alone[0]), differing(together[1], alone[1])],
                        afterDisposeVsNone: differing(afterDispose, withoutPostProcesses),
                        images: [alone[0], alone[1], together[0], together[1], withoutPostProcesses].map(toDataUrl),
                    };
                } finally {
                    engine.dispose();
                }
            },
            { pipelineName }
        );

        test.skip("skipped" in result, "skipped" in result ? result.skipped : "");
        if ("skipped" in result) {
            return;
        }
        const { images } = result;
        await test.info().attach("alone0, alone1, multiview0, multiview1, none", {
            body: `<html><body style="background:#888">${images.map((url) => `<img src="${url}" width="256" style="image-rendering:pixelated;margin:4px">`).join("")}</body></html>`,
            contentType: "text/html",
        });
        expect(result.error).toBe(0);
        expect(result.pendingError).toBe(0);
        // the post-processes change the image, and the eyes see from their own positions
        // (TAA changes the edges)
        expect(result.postProcessesVsNone).toBeGreaterThan(pipelineName === "TAA" ? 0.01 : 0.05);
        expect(Math.min(...result.fromHeadVsAlone)).toBeGreaterThan(0.02);
        // each eye renders both eyes at once as it renders alone
        expect(result.multiviewVsAlone[0]).toBeLessThan(0.002);
        expect(result.multiviewVsAlone[1]).toBeLessThan(0.002);
        // without post-processes, the eyes render into the output again
        expect(result.afterDisposeVsNone).toBeLessThan(0.002);
        expect(result.released).toBe(true);
    });
}

// The views of both eyes with a prepass effect: what a camera observer draws into them before the draw stays in both layers, the head
// renders into its output whether it is first or second of the active cameras (while the path of its eyes compiles too), and a camera
// rendering to the canvas after the head starts its prepass anew (not on the prepass of the right eye the head leaves)
test("keeps the writes of the camera observers and the cameras after the head apart, with multiview and a prepass", async ({ page }) => {
    await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

    const result = await page.evaluate(async () => {
        const BABYLON = window.BABYLON;
        const size = 64;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const engine = new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
        try {
            if (!engine.getCaps().multiview) {
                return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
            }
            const scene = new BABYLON.Scene(engine);
            scene.clearColor = new BABYLON.Color4(0.2, 0.3, 0.5, 1);
            new BABYLON.HemisphericLight("sky", new BABYLON.Vector3(0, 1, 0), scene);
            const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
            box.position.z = 3;
            const material = new BABYLON.StandardMaterial("box", scene);
            material.disableLighting = true;
            material.emissiveColor = new BABYLON.Color3(1, 1, 0);
            box.material = material;

            const head = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
            head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
            const eyes = [-0.03, 0.03].map((x, index) => {
                const eye = new BABYLON.TargetCamera(`eye${index}`, new BABYLON.Vector3(x, 0, 0), scene);
                eye.isRigCamera = true;
                eye.rigParent = head;
                return eye;
            });
            head._rigCameras.push(...eyes);
            const multiviewHead = head as any;
            multiviewHead._resizeOrCreateMultiviewTexture(size, size);
            const output = multiviewHead._multiviewTexture;
            multiviewHead._multiviewTexture = null;
            head.outputRenderTarget = output;
            head._renderingMultiview = true;

            // an effect reading the depth of the prepass
            scene.enablePrePassRenderer();
            const pass = new BABYLON.PassPostProcess("pass", 1, head) as any;
            pass._prePassEffectConfiguration = { name: "depth", texturesRequired: [BABYLON.Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };

            // a camera rendering to the canvas, looking away from the box (it sees the clear color only), with an effect on the prepass too:
            // its post-process presents its prepass
            const spectator = new BABYLON.FreeCamera("spectator", new BABYLON.Vector3(0, 0, -5), scene);
            spectator.rotation.y = Math.PI;
            const spectatorPass = new BABYLON.PassPostProcess("spectatorPass", 1, spectator) as any;
            spectatorPass._prePassEffectConfiguration = { name: "depth", texturesRequired: [BABYLON.Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };

            // the observer of the head draws a distinguishable color in a corner of its views
            const drawn = new BABYLON.Color4(1, 0, 1, 1);
            scene.onBeforeCameraRenderObservable.add((camera: any) => {
                if (camera === head) {
                    engine.enableScissor(0, 0, 8, 8);
                    engine.clear(drawn, true, false, false);
                    engine.disableScissor();
                }
            });

            const gl = (engine as any)._gl as WebGL2RenderingContext;
            // (the materials compile in parallel: their draws wait for them, so the frames leave time for them)
            const renderFrames = async (count: number) => {
                for (let frame = 0; frame < count; frame++) {
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
            };
            const readLayer = (layer: number) => {
                const pixels = new Uint8Array(size * size * 4);
                const framebuffer = gl.createFramebuffer();
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
                gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, output.renderTarget._colorTextureArray, 0, layer);
                gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                gl.deleteFramebuffer(framebuffer);
                return pixels;
            };
            const readCanvas = () => {
                const pixels = new Uint8Array(size * size * 4);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                return pixels;
            };
            const pixel = (pixels: Uint8Array, x: number, y: number) => Array.from(pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 3));
            // the corner the observer draws, and the center (the box, for the eyes)
            const sample = (pixels: Uint8Array) => ({ corner: pixel(pixels, 2, 2), center: pixel(pixels, size / 2, size / 2) });

            const results: Record<string, unknown> = {};
            scene.activeCameras = [head, spectator];
            await scene.whenReadyAsync();
            await renderFrames(3);
            for (const order of ["head first", "head second"]) {
                scene.activeCameras = order === "head first" ? [head, spectator] : [spectator, head];
                // the first frames, while the shaders of the path of the eyes compile (held pending here): the head renders as without its
                // post-processes, into its output
                gl.getError();
                const isReady = BABYLON.PostProcess.prototype.isReady;
                BABYLON.PostProcess.prototype.isReady = function (this: any) {
                    return this.name === "multiviewLayer" ? false : isReady.call(this);
                };
                try {
                    await renderFrames(10);
                } finally {
                    BABYLON.PostProcess.prototype.isReady = isReady;
                }
                const pending = { error: gl.getError(), layers: [sample(readLayer(0)), sample(readLayer(1))] };

                await scene.whenReadyAsync();
                await renderFrames(10);
                const ready = {
                    error: gl.getError(),
                    renderingPrePass: !!multiviewHead._multiviewPostProcessing?.renderingPrePass,
                    layers: [sample(readLayer(0)), sample(readLayer(1))],
                    canvas: sample(readCanvas()),
                };
                results[order] = { pending, ready };
            }
            return results;
        } finally {
            engine.dispose();
        }
    });

    test.skip("skipped" in result, "skipped" in result ? (result.skipped as string) : "");
    if ("skipped" in result) {
        return;
    }
    const near = (color: number[], expected: number[]) => color.every((value, index) => Math.abs(value - expected[index]) <= 8);
    const clearColor = [51, 77, 128];
    for (const order of ["head first", "head second"]) {
        const { pending, ready } = result[order] as any;
        // the head draws both eyes into its output, wherever it is in the active cameras
        expect([order, pending.error]).toEqual([order, 0]);
        for (const layer of pending.layers) {
            expect([order, "pending", near(layer.center, [255, 255, 0])]).toEqual([order, "pending", true]);
        }
        expect([order, ready.error, ready.renderingPrePass]).toEqual([order, 0, true]);
        for (const layer of ready.layers) {
            // what the observer drew stays in both layers, and the box is drawn
            expect([order, "corner", near(layer.corner, [255, 0, 255])]).toEqual([order, "corner", true]);
            expect([order, "center", near(layer.center, [255, 255, 0])]).toEqual([order, "center", true]);
        }
        // the spectator, looking away from the box, sees the clear color: not the prepass of the right eye
        expect([order, "spectator", near(ready.canvas.center, clearColor)]).toEqual([order, "spectator", true]);
    }
});

// The composition of the prepass (the subsurface scattering of materials, then the image processing) runs for each eye, and writes where
// the eye continues from: the input of the first post-process of the eye, or the layer of the eye when it has none. With no post-process
// on the head and one attached to the right eye only, it must not write the canvas, where a spectator camera rendered before the head.
test("keeps the canvas of a camera rendered before the head when the eyes compose the prepass, with a post-process on one eye only", async ({ page }) => {
    await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

    const result = await page.evaluate(async () => {
        const BABYLON = window.BABYLON;
        const size = 64;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const engine = new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
        try {
            if (!engine.getCaps().multiview) {
                return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
            }
            const scene = new BABYLON.Scene(engine);
            scene.clearColor = new BABYLON.Color4(0.2, 0.3, 0.5, 1);
            scene.imageProcessingConfiguration.toneMappingEnabled = false;
            new BABYLON.HemisphericLight("sky", new BABYLON.Vector3(0, 1, 0), scene);

            // a sphere whose material scatters light under its surface: the material enables the prepass, and its composition
            const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 16 }, scene);
            sphere.position.z = 3;
            const material = new BABYLON.PBRMaterial("skin", scene);
            material.albedoColor = new BABYLON.Color3(0.9, 0.3, 0.2);
            material.metallic = 0;
            material.roughness = 0.6;
            material.subSurface.isScatteringEnabled = true;
            sphere.material = material;
            scene.enablePrePassRenderer();

            const head = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
            head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
            const eyes = [-0.03, 0.03].map((x, index) => {
                const eye = new BABYLON.TargetCamera(`eye${index}`, new BABYLON.Vector3(x, 0, 0), scene);
                eye.isRigCamera = true;
                eye.rigParent = head;
                return eye;
            });
            head._rigCameras.push(...eyes);
            const multiviewHead = head as any;
            multiviewHead._resizeOrCreateMultiviewTexture(size, size);
            const output = multiviewHead._multiviewTexture;
            multiviewHead._multiviewTexture = null;
            head.outputRenderTarget = output;
            head._renderingMultiview = true;
            // no post-process on the head: one on the right eye only
            new BABYLON.BlackAndWhitePostProcess("blackAndWhite", 1, eyes[1]);

            // a camera rendering to the canvas, looking away from the sphere: it sees the clear color only
            const spectator = new BABYLON.FreeCamera("spectator", new BABYLON.Vector3(0, 0, -5), scene);
            spectator.rotation.y = Math.PI;

            const gl = (engine as any)._gl as WebGL2RenderingContext;
            const renderFrames = async (count: number) => {
                for (let frame = 0; frame < count; frame++) {
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
            };
            const readLayer = (layer: number) => {
                const pixels = new Uint8Array(size * size * 4);
                const framebuffer = gl.createFramebuffer();
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
                gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, output.renderTarget._colorTextureArray, 0, layer);
                gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                gl.deleteFramebuffer(framebuffer);
                return pixels;
            };
            const readCanvas = () => {
                const pixels = new Uint8Array(size * size * 4);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                return pixels;
            };
            const pixel = (pixels: Uint8Array, x: number, y: number) => Array.from(pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 3));
            // the share of pixels whose color differs by more than a quantization step
            const differing = (a: Uint8Array, b: Uint8Array) => {
                let count = 0;
                for (let i = 0; i < a.length; i += 4) {
                    if (Math.abs(a[i] - b[i]) > 3 || Math.abs(a[i + 1] - b[i + 1]) > 3 || Math.abs(a[i + 2] - b[i + 2]) > 3) {
                        count++;
                    }
                }
                return count / (a.length / 4);
            };
            const waitForEyes = async () => {
                for (let attempt = 0; attempt < 50; attempt++) {
                    await scene.whenReadyAsync();
                    await renderFrames(2);
                    if (multiviewHead._multiviewPostProcessing?.renderingPrePass && eyes[1]._postProcesses.every((postProcess: any) => !postProcess || postProcess.isReady())) {
                        break;
                    }
                }
                await renderFrames(4);
            };

            // the spectator alone: what the canvas must still hold when the head renders after it
            scene.activeCameras = [spectator];
            await scene.whenReadyAsync();
            await renderFrames(6);
            const spectatorAlone = readCanvas();

            const results: Record<string, unknown> = {};
            for (const order of ["spectator first", "head first"]) {
                scene.activeCameras = order === "spectator first" ? [spectator, head] : [head, spectator];
                gl.getError();
                await waitForEyes();
                const layers = [readLayer(0), readLayer(1)];
                const canvasPixels = readCanvas();
                results[order] = {
                    error: gl.getError(),
                    renderingPrePass: !!multiviewHead._multiviewPostProcessing?.renderingPrePass,
                    subsurface: !!scene.prePassRenderer?.getEffectConfiguration("subSurface")?.enabled || !!scene.subSurfaceConfiguration?.enabled,
                    canvasVsSpectatorAlone: differing(canvasPixels, spectatorAlone),
                    // (one color: the spectator does not see the sphere)
                    canvasVsItsFirstPixel: differing(
                        canvasPixels,
                        new Uint8Array(size * size * 4).map((_value, index) => canvasPixels[index % 4])
                    ),
                    canvasCenter: pixel(canvasPixels, size / 2, size / 2),
                    // the sphere, at the center of each eye: in color in the left eye, in black and white in the right eye
                    centers: layers.map((layer) => pixel(layer, size / 2, size / 2)),
                    corners: layers.map((layer) => pixel(layer, 2, 2)),
                };
            }
            results["spectator alone"] = pixel(spectatorAlone, size / 2, size / 2);
            return results;
        } finally {
            engine.dispose();
        }
    });

    test.skip("skipped" in result, "skipped" in result ? (result.skipped as string) : "");
    if ("skipped" in result) {
        return;
    }
    if (process.env.STEREO_EVIDENCE_DIR) {
        // eslint-disable-next-line no-console
        console.log(JSON.stringify(result));
    }
    const spread = (color: number[]) => Math.max(...color) - Math.min(...color);
    for (const order of ["spectator first", "head first"]) {
        const frame = result[order] as any;
        expect([order, frame.error, frame.renderingPrePass, frame.subsurface]).toEqual([order, 0, true, true]);
        // The canvas holds what the spectator rendered, the clear color everywhere: the eyes did not compose their prepass over it. It is
        // what the spectator renders alone when it is the first camera (the image processing of the prepass is for the first camera).
        expect([order, "canvas", frame.canvasVsItsFirstPixel]).toEqual([order, "canvas", 0]);
        if (order === "spectator first") {
            expect([order, "canvas as alone", frame.canvasVsSpectatorAlone]).toEqual([order, "canvas as alone", 0]);
        }
        // the left eye presents the composition of its prepass (the sphere, in color), the right eye its post-process over it (in grey)
        expect([order, "left eye in color", spread(frame.centers[0]) > 40]).toEqual([order, "left eye in color", true]);
        expect([order, "right eye in grey", spread(frame.centers[1]) <= 4 && Math.max(...frame.centers[1]) > 30]).toEqual([order, "right eye in grey", true]);
    }
});
