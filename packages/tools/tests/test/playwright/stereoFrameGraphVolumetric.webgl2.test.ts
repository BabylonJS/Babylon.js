import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// The frame graph renders the eyes of a stereo or XR camera side by side in its textures, each eye in its viewport, with its own view and
// off-axis projection (as WebXR renders to the framebuffer of a layer without multiview). The volumetric lighting reconstructs the positions
// of the pixels from the depth: each eye must get the volumetric lighting it gets when it renders on its own into a target of its size.
// With an odd width, the halves the eyes render in leave a column of pixels outside them: the volumetric lighting is blended over the scene
// (its source is the lighting volume, not an image of the scene), so each eye still blends over its scene color, and the column keeps the
// color the scene left there.
const Cases = [
    { extinction: false, oddWidth: false },
    { extinction: true, oddWidth: false },
    { extinction: false, oddWidth: true },
    { extinction: true, oddWidth: true },
] as const;

for (const { extinction, oddWidth } of Cases) {
    test(`renders the frame graph volumetric lighting of each eye as each eye alone${extinction ? ", with extinction" : ""}${oddWidth ? ", in a target of odd width" : ""}`, async ({
        page,
    }) => {
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
        await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

        const result = await page.evaluate(
            async ({ extinction, oddWidth }) => {
                const BABYLON = window.BABYLON;
                const eyeSize = 64;
                // both eyes side by side, with a column outside them when the width is odd
                const togetherWidth = eyeSize * 2 + (oddWidth ? 1 : 0);
                // what the frame graph clears its color to (not black with the column: it must keep this color)
                const clearColor = oddWidth ? [0.2, 0.4, 0.1] : [0, 0, 0];

                // an off-axis (asymmetric) projection, left handed: the frustum spans [left, right] x [bottom, top] at the distance 1
                const offAxis = (left: number, right: number, bottom: number, top: number) => {
                    const near = 0.1;
                    const far = 100;
                    const m = BABYLON.Matrix.PerspectiveFovLH(Math.PI / 2, 1, near, far).m;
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
                        m[10],
                        m[11],
                        0,
                        0,
                        m[14],
                        0
                    );
                };
                // the eyes 0.4 m apart, the frustum of each eye extending further to its side
                const eyes = [
                    { position: new BABYLON.Vector3(-0.2, 1.2, -4), projection: offAxis(-1.1, 0.7, -0.8, 0.6) },
                    { position: new BABYLON.Vector3(0.2, 1.2, -4), projection: offAxis(-0.7, 1.1, -0.8, 0.6) },
                ];

                const createScene = (engine: any) => {
                    const scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    const light = new BABYLON.DirectionalLight("sun", new BABYLON.Vector3(0.3, -1, 0.6), scene);
                    light.intensity = 1;
                    const material = new BABYLON.StandardMaterial("grey", scene);
                    material.diffuseColor = new BABYLON.Color3(0.5, 0.5, 0.5);
                    material.specularColor = BABYLON.Color3.Black();
                    const ground = BABYLON.MeshBuilder.CreateGround("ground", { width: 20, height: 20 }, scene);
                    ground.material = material;
                    const boxes = [-1.5, 0, 1.5].map((x, index) => {
                        const box = BABYLON.MeshBuilder.CreateBox(`box${index}`, { size: 1 }, scene);
                        box.position.set(x, 0.5 + index * 0.4, index * 1.5);
                        box.material = material;
                        return box;
                    });
                    // the lighting volume: a closed box around the scene (the in-scattering is integrated along the view rays inside it)
                    const volume = BABYLON.MeshBuilder.CreateBox("volume", { width: 8, height: 4, depth: 12 }, scene);
                    volume.position.set(0, 2, 3);
                    return { scene, light, objects: [ground, ...boxes], volume };
                };

                const buildFrameGraph = async (scene: any, camera: any, light: any, objects: any[], volume: any) => {
                    const frameGraph = new BABYLON.FrameGraph(scene, true);
                    const textureManager = frameGraph.textureManager;
                    const options = (format: number, type: number) => ({
                        size: { width: 100, height: 100 },
                        sizeIsPercentage: true,
                        options: { createMipMaps: false, types: [type], formats: [format], samples: 1, useSRGBBuffers: [false], creationFlags: [0], labels: [""] },
                    });
                    const color = textureManager.createRenderTargetTexture("color", options(BABYLON.Constants.TEXTUREFORMAT_RGBA, BABYLON.Constants.TEXTURETYPE_HALF_FLOAT));
                    const depth = textureManager.createRenderTargetTexture("depth", options(BABYLON.Constants.TEXTUREFORMAT_DEPTH32_FLOAT, BABYLON.Constants.TEXTURETYPE_FLOAT));

                    const clear = new BABYLON.FrameGraphClearTextureTask("clear", frameGraph);
                    clear.targetTexture = color;
                    clear.depthTexture = depth;
                    clear.clearColor = true;
                    clear.clearDepth = true;
                    clear.color = new BABYLON.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
                    frameGraph.addTask(clear);

                    const objectRenderer = new BABYLON.FrameGraphObjectRendererTask("objects", frameGraph, scene);
                    objectRenderer.targetTexture = clear.outputTexture;
                    objectRenderer.depthTexture = clear.outputDepthTexture;
                    objectRenderer.camera = camera;
                    objectRenderer.objectList = { meshes: objects, particleSystems: [] };
                    frameGraph.addTask(objectRenderer);

                    const volumetric = new BABYLON.FrameGraphVolumetricLightingTask("volumetric", frameGraph, extinction);
                    volumetric.targetTexture = objectRenderer.outputTexture;
                    volumetric.depthTexture = objectRenderer.outputDepthTexture;
                    volumetric.camera = camera;
                    volumetric.lightingVolumeMesh = { meshes: [volume], particleSystems: [] };
                    volumetric.light = light;
                    volumetric.lightPower = new BABYLON.Color3(0.25, 0.2, 0.15);
                    volumetric.phaseG = 0.3;
                    if (extinction) {
                        volumetric.extinction = new BABYLON.Vector3(0.08, 0.1, 0.12);
                    }
                    frameGraph.addTask(volumetric);

                    const copy = new BABYLON.FrameGraphCopyToBackbufferColorTask("copy", frameGraph);
                    copy.sourceTexture = volumetric.outputTexture;
                    frameGraph.addTask(copy);

                    await frameGraph.buildAsync();
                    scene.frameGraph = frameGraph;
                    return frameGraph;
                };

                const render = (engine: any, scene: any, width: number, height: number) => {
                    for (let frame = 0; frame < 3; frame++) {
                        scene.render();
                    }
                    const gl = engine._gl as WebGL2RenderingContext;
                    const pixels = new Uint8Array(width * height * 4);
                    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                    return { pixels, error: gl.getError() };
                };

                const createEngine = (width: number, height: number) => {
                    const canvas = document.createElement("canvas");
                    canvas.width = width;
                    canvas.height = height;
                    return new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
                };

                // each eye on its own, into a target of the size of its viewport
                const alone: Uint8Array[] = [];
                for (const eye of eyes) {
                    const engine = createEngine(eyeSize, eyeSize);
                    try {
                        if (extinction && !BABYLON.FrameGraphVolumetricLightingTask.IsSupported(engine, true)) {
                            return { skipped: "Requires dual source blending." };
                        }
                        const { scene, light, objects, volume } = createScene(engine);
                        const camera = new BABYLON.FreeCamera("eye", eye.position.clone(), scene);
                        camera.setTarget(eye.position.add(new BABYLON.Vector3(0, -0.15, 1)));
                        camera.freezeProjectionMatrix(eye.projection.clone());
                        scene.activeCamera = camera;
                        await buildFrameGraph(scene, camera, light, objects, volume);
                        await scene.whenReadyAsync();
                        const { pixels, error } = render(engine, scene, eyeSize, eyeSize);
                        if (error) {
                            return { error };
                        }
                        alone.push(pixels);
                    } finally {
                        engine.dispose();
                    }
                }

                // both eyes side by side, as the rig of an XR camera
                const engine = createEngine(togetherWidth, eyeSize);
                let together: Uint8Array;
                let error = 0;
                try {
                    const { scene, light, objects, volume } = createScene(engine);
                    const head = new BABYLON.FreeCamera("head", new BABYLON.Vector3(0, 1.2, -4), scene);
                    head.setTarget(new BABYLON.Vector3(0, 1.05, -3));
                    head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                    eyes.forEach((eye, index) => {
                        const rigCamera = new BABYLON.FreeCamera(`eye${index}`, eye.position.clone(), scene);
                        rigCamera.setTarget(eye.position.add(new BABYLON.Vector3(0, -0.15, 1)));
                        rigCamera.freezeProjectionMatrix(eye.projection.clone());
                        rigCamera.isRigCamera = true;
                        rigCamera.rigParent = head;
                        // (halves, rounded down to whole pixels: 64 pixels each)
                        rigCamera.viewport = new BABYLON.Viewport(index * 0.5, 0, 0.5, 1);
                        head._rigCameras.push(rigCamera);
                    });
                    scene.activeCamera = head;
                    await buildFrameGraph(scene, head, light, objects, volume);
                    await scene.whenReadyAsync();
                    const rendered = render(engine, scene, togetherWidth, eyeSize);
                    together = rendered.pixels;
                    error = rendered.error;
                } finally {
                    engine.dispose();
                }

                const half = (pixels: Uint8Array, index: number) => {
                    const out = new Uint8Array(eyeSize * eyeSize * 4);
                    for (let y = 0; y < eyeSize; y++) {
                        out.set(pixels.subarray((y * togetherWidth + index * eyeSize) * 4, (y * togetherWidth + index * eyeSize + eyeSize) * 4), y * eyeSize * 4);
                    }
                    return out;
                };
                // the share of pixels whose color differs by more than a quantization step, and the largest difference
                const compare = (a: Uint8Array, b: Uint8Array) => {
                    let count = 0;
                    let max = 0;
                    for (let i = 0; i < a.length; i += 4) {
                        const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
                        max = Math.max(max, d);
                        if (d > 3) {
                            count++;
                        }
                    }
                    return { share: count / (a.length / 4), max };
                };
                const sum = (pixels: Uint8Array) => pixels.reduce((s, v, i) => (i % 4 === 3 ? s : s + v), 0) / (pixels.length / 4);
                const toDataUrl = (pixels: Uint8Array, width: number, height: number) => {
                    const canvas = document.createElement("canvas");
                    canvas.width = width;
                    canvas.height = height;
                    const context = canvas.getContext("2d")!;
                    const image = context.createImageData(width, height);
                    for (let y = 0; y < height; y++) {
                        image.data.set(pixels.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
                    }
                    context.putImageData(image, 0, 0);
                    return canvas.toDataURL("image/png");
                };
                const aloneSideBySide = new Uint8Array(eyeSize * 2 * eyeSize * 4);
                for (let y = 0; y < eyeSize; y++) {
                    aloneSideBySide.set(alone[0].subarray(y * eyeSize * 4, (y + 1) * eyeSize * 4), y * eyeSize * 2 * 4);
                    aloneSideBySide.set(alone[1].subarray(y * eyeSize * 4, (y + 1) * eyeSize * 4), (y * eyeSize * 2 + eyeSize) * 4);
                }

                // the column outside the eyes: the largest difference from the color the frame graph cleared it to
                let outsideEyes = 0;
                if (oddWidth) {
                    for (let y = 0; y < eyeSize; y++) {
                        for (let channel = 0; channel < 3; channel++) {
                            outsideEyes = Math.max(outsideEyes, Math.abs(together[(y * togetherWidth + eyeSize * 2) * 4 + channel] - clearColor[channel] * 255));
                        }
                    }
                }

                return {
                    error,
                    outsideEyes,
                    // the eyes see different images (the scene tells the eyes apart)
                    leftVsRightAlone: compare(alone[0], alone[1]),
                    brightness: [sum(alone[0]), sum(alone[1])],
                    togetherVsAlone: [compare(half(together, 0), alone[0]), compare(half(together, 1), alone[1])],
                    images: { together: toDataUrl(together, togetherWidth, eyeSize), alone: toDataUrl(aloneSideBySide, eyeSize * 2, eyeSize) },
                };
            },
            { extinction, oddWidth }
        );

        test.skip("skipped" in result, "skipped" in result ? (result as any).skipped : "");
        if ("skipped" in result) {
            return;
        }
        if (process.env.STEREO_EVIDENCE_DIR) {
            const fs = await import("fs");
            for (const [name, url] of Object.entries((result as any).images as Record<string, string>)) {
                fs.writeFileSync(
                    `${process.env.STEREO_EVIDENCE_DIR}/volumetric${extinction ? "-extinction" : ""}${oddWidth ? "-odd" : ""}-${name}.png`,
                    Buffer.from(url.split(",")[1], "base64")
                );
            }
            // eslint-disable-next-line no-console
            console.log(
                JSON.stringify({
                    extinction,
                    oddWidth,
                    leftVsRightAlone: result.leftVsRightAlone,
                    brightness: result.brightness,
                    togetherVsAlone: result.togetherVsAlone,
                    outsideEyes: result.outsideEyes,
                })
            );
        }
        expect(result.error).toBe(0);
        // the scene is lit by the volumetric lighting, and the eyes see it differently
        expect(Math.min(...result.brightness!)).toBeGreaterThan(5);
        expect(result.leftVsRightAlone!.share).toBeGreaterThan(0.05);
        // each eye of the side by side render is the eye rendered alone
        expect(result.togetherVsAlone![0].share).toBeLessThan(0.002);
        expect(result.togetherVsAlone![1].share).toBeLessThan(0.002);
        // the pixels outside the eyes keep the color of the scene (within the rounding to 8 bits)
        expect(result.outsideEyes).toBeLessThanOrEqual(2);
    });
}
