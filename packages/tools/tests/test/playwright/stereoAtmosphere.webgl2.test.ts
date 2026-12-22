import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// The atmosphere of each eye of a stereo or XR camera, rendered one eye at a time side by side in the viewports of one framebuffer (WebXR
// without multiview), or both eyes at once into the two layers of a multiview target (WebXR multiview): each eye must render the sky, and
// the aerial perspective of the materials, it renders on its own into a target of its size.
const Modes = ["side by side", "multiview"] as const;

for (const mode of Modes) {
    test(`renders the atmosphere of each eye as each eye alone: ${mode}`, async ({ page }) => {
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
        await page.waitForFunction(() => window.BABYLON?.Engine !== undefined && (window as any).ADDONS?.Atmosphere !== undefined);

        const result = await page.evaluate(
            async ({ mode }) => {
                const BABYLON = window.BABYLON;
                const ADDONS = (window as any).ADDONS;
                const eyeSize = 64;

                // an off-axis (asymmetric) projection, left handed: the frustum spans [left, right] x [bottom, top] at the distance 1
                const offAxis = (left: number, right: number, bottom: number, top: number) => {
                    const m = BABYLON.Matrix.PerspectiveFovLH(Math.PI / 2, 1, 0.1, 100000).m;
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
                // the eyes 1 m apart, looking at the horizon in different directions, the frustum of each eye extending to its side
                const eyes = [
                    { position: new BABYLON.Vector3(-0.5, 2, 0), target: new BABYLON.Vector3(-3, 2.5, 10), projection: offAxis(-1.2, 0.6, -0.5, 0.9) },
                    { position: new BABYLON.Vector3(0.5, 2, 0), target: new BABYLON.Vector3(3, 1.6, 10), projection: offAxis(-0.6, 1.2, -0.8, 0.6) },
                ];

                const createEngine = (width: number, height: number) => {
                    const canvas = document.createElement("canvas");
                    canvas.width = width;
                    canvas.height = height;
                    return new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
                };

                const createScene = (engine: any) => {
                    const scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    const light = new BABYLON.DirectionalLight("sun", new BABYLON.Vector3(0.4, -0.25, 1), scene);
                    light.intensity = 1;
                    const atmosphere = new ADDONS.Atmosphere("atmosphere", scene, [light]);
                    // distant spheres, hazed by the aerial perspective of their material
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = new BABYLON.Color3(0.2, 0.25, 0.2);
                    material.metallic = 0;
                    material.roughness = 1;
                    [-1500, 0, 1500].forEach((x, index) => {
                        const sphere = BABYLON.MeshBuilder.CreateSphere(`sphere${index}`, { diameter: 600, segments: 16 }, scene);
                        sphere.position.set(x, 150, 4000 + index * 2000);
                        sphere.material = material;
                    });
                    return { scene, atmosphere };
                };

                const createEye = (scene: any, name: string, eye: (typeof eyes)[number]) => {
                    const camera = new BABYLON.FreeCamera(name, eye.position.clone(), scene);
                    camera.setTarget(eye.target);
                    camera.freezeProjectionMatrix(eye.projection.clone());
                    return camera;
                };

                // the LUTs render over the first frames, and the compositors compile when they first draw
                const render = async (scene: any) => {
                    await scene.whenReadyAsync();
                    for (let frame = 0; frame < 30; frame++) {
                        scene.render();
                        await new Promise((resolve) => setTimeout(resolve, 10));
                    }
                };

                const readCanvas = (engine: any, width: number, height: number) => {
                    const gl = engine._gl as WebGL2RenderingContext;
                    const pixels = new Uint8Array(width * height * 4);
                    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                    return pixels;
                };

                // each eye on its own, into a target of its size
                const alone: Uint8Array[] = [];
                for (const [index, eye] of eyes.entries()) {
                    const engine = createEngine(eyeSize, eyeSize);
                    try {
                        if (mode === "multiview" && !engine.getCaps().multiview) {
                            return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
                        }
                        const { scene } = createScene(engine);
                        scene.activeCamera = createEye(scene, `eye${index}`, eye);
                        await render(scene);
                        alone.push(readCanvas(engine, eyeSize, eyeSize));
                    } finally {
                        engine.dispose();
                    }
                }

                let together: Uint8Array[] = [];
                let error = 0;
                const engine = createEngine(mode === "side by side" ? eyeSize * 2 : eyeSize, eyeSize);
                try {
                    const { scene } = createScene(engine);
                    const head = new BABYLON.FreeCamera("head", new BABYLON.Vector3(0, 2, 0), scene);
                    head.setTarget(new BABYLON.Vector3(0, 1.9, 10));
                    head.freezeProjectionMatrix(eyes[0].projection.clone());
                    head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                    eyes.forEach((eye, index) => {
                        const rigCamera = createEye(scene, `eye${index}`, eye);
                        rigCamera.isRigCamera = true;
                        rigCamera.rigParent = head;
                        if (mode === "side by side") {
                            rigCamera.viewport = new BABYLON.Viewport(index * 0.5, 0, 0.5, 1);
                        }
                        head._rigCameras.push(rigCamera);
                    });
                    const gl = (engine as any)._gl as WebGL2RenderingContext;
                    if (mode === "multiview") {
                        // both eyes at once, as WebXR sets it up: the output of the head is a 2-layer multiview target
                        const multiviewHead = head as any;
                        multiviewHead._resizeOrCreateMultiviewTexture(eyeSize, eyeSize);
                        const output = multiviewHead._multiviewTexture;
                        multiviewHead._multiviewTexture = null;
                        head.outputRenderTarget = output;
                        head._renderingMultiview = true;
                        scene.activeCamera = head;
                        await render(scene);
                        const readLayer = (layer: number) => {
                            const pixels = new Uint8Array(eyeSize * eyeSize * 4);
                            const framebuffer = gl.createFramebuffer();
                            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
                            gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, output.renderTarget._colorTextureArray, 0, layer);
                            gl.readPixels(0, 0, eyeSize, eyeSize, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                            gl.deleteFramebuffer(framebuffer);
                            return pixels;
                        };
                        together = [readLayer(0), readLayer(1)];
                    } else {
                        scene.activeCamera = head;
                        await render(scene);
                        const pixels = readCanvas(engine, eyeSize * 2, eyeSize);
                        together = [0, 1].map((index) => {
                            const out = new Uint8Array(eyeSize * eyeSize * 4);
                            for (let y = 0; y < eyeSize; y++) {
                                out.set(pixels.subarray((y * eyeSize * 2 + index * eyeSize) * 4, (y * eyeSize * 2 + index * eyeSize + eyeSize) * 4), y * eyeSize * 4);
                            }
                            return out;
                        });
                    }
                    error = gl.getError();
                } finally {
                    engine.dispose();
                }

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
                const brightness = (pixels: Uint8Array) => pixels.reduce((s, v, i) => (i % 4 === 3 ? s : s + v), 0) / (pixels.length / 4);
                const sideBySide = (images: Uint8Array[]) => {
                    const canvas = document.createElement("canvas");
                    canvas.width = eyeSize * 2;
                    canvas.height = eyeSize;
                    const context = canvas.getContext("2d")!;
                    const image = context.createImageData(eyeSize * 2, eyeSize);
                    images.forEach((pixels, index) => {
                        for (let y = 0; y < eyeSize; y++) {
                            image.data.set(pixels.subarray((eyeSize - 1 - y) * eyeSize * 4, (eyeSize - y) * eyeSize * 4), (y * eyeSize * 2 + index * eyeSize) * 4);
                        }
                    });
                    context.putImageData(image, 0, 0);
                    return canvas.toDataURL("image/png");
                };

                return {
                    error,
                    brightness: alone.map(brightness),
                    leftVsRightAlone: compare(alone[0], alone[1]),
                    togetherVsAlone: [compare(together[0], alone[0]), compare(together[1], alone[1])],
                    images: { together: sideBySide(together), alone: sideBySide(alone) },
                };
            },
            { mode }
        );

        test.skip("skipped" in result, "skipped" in result ? (result as any).skipped : "");
        if ("skipped" in result) {
            return;
        }
        if (process.env.STEREO_EVIDENCE_DIR) {
            const fs = await import("fs");
            for (const [name, url] of Object.entries((result as any).images as Record<string, string>)) {
                fs.writeFileSync(`${process.env.STEREO_EVIDENCE_DIR}/atmosphere-${mode.replace(/ /g, "-")}-${name}.png`, Buffer.from(url.split(",")[1], "base64"));
            }
            // eslint-disable-next-line no-console
            console.log(JSON.stringify({ mode, brightness: result.brightness, leftVsRightAlone: result.leftVsRightAlone, togetherVsAlone: result.togetherVsAlone }));
        }
        expect(result.error).toBe(0);
        // the atmosphere renders, and the eyes see it differently
        expect(Math.min(...result.brightness!)).toBeGreaterThan(20);
        expect(result.leftVsRightAlone!.share).toBeGreaterThan(0.05);
        // each eye renders as the eye alone
        expect(result.togetherVsAlone![0].share).toBeLessThan(0.005);
        expect(result.togetherVsAlone![1].share).toBeLessThan(0.005);
    });
}
