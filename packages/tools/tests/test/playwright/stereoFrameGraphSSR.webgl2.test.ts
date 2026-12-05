import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// The frame graph renders the eyes of a stereo or XR camera side by side in its textures, each eye in its viewport. The screen space
// reflections to blur keep their texture from frame to frame, and the blur of a reflection reads texels around it, along the rows and the
// columns. When the eyes stop covering texels they covered (a viewport shrinks, and a gap opens between the eyes), those texels still hold
// the reflections of the frames before: the blur of a reflecting surface at the edge of an eye must not pull them into the eye. The eyes
// first render a visible reflection over the whole width, then a gap opens next to the reflecting surface: the eyes must then render as
// the same layout rendered from its first frame, which never held a reflection in the gap.
test("renders the blurred reflections at the edges of the eyes without the reflections a gap between the eyes held in earlier frames", async ({ page }) => {
    await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

    const result = await page.evaluate(async () => {
        const BABYLON = window.BABYLON;
        const width = 128;
        const height = 64;
        // the eyes cover the texture, then leave a gap of 32 pixels between them
        const covering = [new BABYLON.Viewport(0, 0, 0.5, 1), new BABYLON.Viewport(0.5, 0, 0.5, 1)];
        const gap = [new BABYLON.Viewport(0, 0, 0.375, 1), new BABYLON.Viewport(0.625, 0, 0.375, 1)];
        const gapStart = 48;
        const gapEnd = 80;

        const createEngine = () => {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            return new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
        };

        const createScene = (engine: any, viewports: any[]) => {
            const scene = new BABYLON.Scene(engine);
            scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
            new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, 0), scene).intensity = 0.4;
            // a rough mirror: the reflections are blurred
            const floor = BABYLON.MeshBuilder.CreateGround("floor", { width: 40, height: 40 }, scene);
            const mirror = new BABYLON.PBRMaterial("mirror", scene);
            mirror.albedoColor = new BABYLON.Color3(0.05, 0.05, 0.05);
            mirror.metallic = 1;
            mirror.roughness = 0.35;
            floor.material = mirror;
            // a bright bar across the whole view, above the floor: its reflection spans each eye, up to the edges
            const bar = BABYLON.MeshBuilder.CreateBox("bar", { width: 40, height: 0.6, depth: 0.6 }, scene);
            bar.position.set(0, 0.8, 4);
            const emissive = new BABYLON.StandardMaterial("emissive", scene);
            emissive.disableLighting = true;
            emissive.emissiveColor = new BABYLON.Color3(1, 0.7, 0.3);
            bar.material = emissive;

            const head = new BABYLON.FreeCamera("head", new BABYLON.Vector3(0, 1.2, -3), scene);
            head.setTarget(new BABYLON.Vector3(0, 0.4, 3));
            head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
            const eyes = [-0.032, 0.032].map((x, index) => {
                const eye = new BABYLON.FreeCamera(`eye${index}`, new BABYLON.Vector3(x, 1.2, -3), scene);
                eye.setTarget(new BABYLON.Vector3(x, 0.4, 3));
                eye.isRigCamera = true;
                eye.rigParent = head;
                eye.viewport = viewports[index].clone();
                head._rigCameras.push(eye);
                return eye;
            });
            scene.activeCamera = head;
            return { scene, head, eyes, objects: [floor, bar] };
        };

        const buildFrameGraph = async (scene: any, camera: any, objects: any[]) => {
            const frameGraph = new BABYLON.FrameGraph(scene, true);
            const textureManager = frameGraph.textureManager;
            const options = (format: number, type: number) => ({
                size: { width: 100, height: 100 },
                sizeIsPercentage: true,
                options: { createMipMaps: false, types: [type], formats: [format], samples: 1, useSRGBBuffers: [false], creationFlags: [0], labels: [""] },
            });
            const color = textureManager.createRenderTargetTexture("color", options(BABYLON.Constants.TEXTUREFORMAT_RGBA, BABYLON.Constants.TEXTURETYPE_HALF_FLOAT));
            const depth = textureManager.createRenderTargetTexture("depth", options(BABYLON.Constants.TEXTUREFORMAT_DEPTH32_FLOAT, BABYLON.Constants.TEXTURETYPE_FLOAT));

            const geometry = new BABYLON.FrameGraphGeometryRendererTask("geometry", frameGraph, scene);
            geometry.camera = camera;
            geometry.objectList = { meshes: objects, particleSystems: [] };
            geometry.textureDescriptions = [
                { type: BABYLON.Constants.PREPASS_DEPTH_TEXTURE_TYPE, textureType: BABYLON.Constants.TEXTURETYPE_FLOAT, textureFormat: BABYLON.Constants.TEXTUREFORMAT_RED },
                { type: BABYLON.Constants.PREPASS_NORMAL_TEXTURE_TYPE, textureType: BABYLON.Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: BABYLON.Constants.TEXTUREFORMAT_RGBA },
                {
                    type: BABYLON.Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE,
                    textureType: BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                    textureFormat: BABYLON.Constants.TEXTUREFORMAT_RGBA,
                },
            ];
            frameGraph.addTask(geometry);

            const clear = new BABYLON.FrameGraphClearTextureTask("clear", frameGraph);
            clear.targetTexture = color;
            clear.depthTexture = depth;
            clear.clearColor = true;
            clear.clearDepth = true;
            clear.color = new BABYLON.Color4(0, 0, 0, 1);
            frameGraph.addTask(clear);

            const objectRenderer = new BABYLON.FrameGraphObjectRendererTask("objects", frameGraph, scene);
            objectRenderer.targetTexture = clear.outputTexture;
            objectRenderer.depthTexture = clear.outputDepthTexture;
            objectRenderer.camera = camera;
            objectRenderer.objectList = { meshes: objects, particleSystems: [] };
            frameGraph.addTask(objectRenderer);

            const ssr = new BABYLON.FrameGraphSSRRenderingPipelineTask("ssr", frameGraph);
            ssr.sourceTexture = objectRenderer.outputTexture;
            ssr.normalTexture = geometry.geometryViewNormalTexture;
            ssr.depthTexture = geometry.geometryViewDepthTexture;
            ssr.reflectivityTexture = geometry.geometryReflectivityTexture;
            ssr.camera = camera;
            ssr.ssr.strength = 1;
            ssr.ssr.reflectivityThreshold = 0;
            ssr.ssr.step = 1;
            ssr.ssr.maxSteps = 200;
            ssr.ssr.maxDistance = 100;
            ssr.ssr.thickness = 0.5;
            ssr.ssr.attenuateScreenBorders = false;
            ssr.ssr.attenuateFacingCamera = false;
            ssr.ssr.attenuateIntersectionDistance = false;
            ssr.ssr.attenuateIntersectionIterations = false;
            // the reflections are blurred over many texels
            ssr.ssr.blurDispersionStrength = 0.4;
            ssr.ssr.roughnessFactor = 1;
            frameGraph.addTask(ssr);

            const copy = new BABYLON.FrameGraphCopyToBackbufferColorTask("copy", frameGraph);
            copy.sourceTexture = ssr.outputTexture;
            frameGraph.addTask(copy);

            await frameGraph.buildAsync();
            scene.frameGraph = frameGraph;
            return { frameGraph, ssr };
        };

        const read = (engine: any) => {
            const gl = engine._gl as WebGL2RenderingContext;
            const pixels = new Uint8Array(width * height * 4);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            return { pixels, error: gl.getError() };
        };

        // renders the layouts in turn, a few frames each, and reads the output of the last frame
        const renderLayouts = async (layouts: any[][]) => {
            const engine = createEngine();
            try {
                const { scene, head, eyes, objects } = createScene(engine, layouts[0]);
                const { ssr } = await buildFrameGraph(scene, head, objects);
                await scene.whenReadyAsync();
                if (!ssr.ssr.isSSRSupported) {
                    return { skipped: "SSR is not supported." };
                }
                for (const layout of layouts) {
                    eyes.forEach((eye: any, index: number) => (eye.viewport = layout[index].clone()));
                    for (let frame = 0; frame < 4; frame++) {
                        scene.render();
                    }
                }
                // what the reflections to blur hold in the gap, at the end
                return { ...read(engine) };
            } finally {
                engine.dispose();
            }
        };

        // the largest difference of the pixels of the eyes, and the share of the pixels of the eyes that differ by more than a quantization step
        const compareEyes = (a: Uint8Array, b: Uint8Array) => {
            let count = 0;
            let total = 0;
            let max = 0;
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    if (x >= gapStart && x < gapEnd) {
                        continue;
                    }
                    const i = (y * width + x) * 4;
                    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
                    max = Math.max(max, d);
                    total++;
                    if (d > 3) {
                        count++;
                    }
                }
            }
            return { share: count / total, max };
        };
        // the mean brightness of the columns of an eye next to the gap
        const edgeBrightness = (pixels: Uint8Array) => {
            let sum = 0;
            let count = 0;
            for (let y = 0; y < height; y++) {
                for (const x of [gapStart - 2, gapStart - 1, gapEnd, gapEnd + 1]) {
                    const i = (y * width + x) * 4;
                    sum += pixels[i] + pixels[i + 1] + pixels[i + 2];
                    count++;
                }
            }
            return sum / count;
        };
        const toDataUrl = (pixels: Uint8Array) => {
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

        // a visible reflection over the whole width first, then the gap
        const warmed = await renderLayouts([covering, gap]);
        // the same final layout, from its first frame
        const fresh = await renderLayouts([gap]);
        // the reflection the eyes see before the gap opens
        const before = await renderLayouts([covering]);
        if ("skipped" in warmed || "skipped" in fresh || "skipped" in before) {
            return { skipped: "SSR is not supported." };
        }

        return {
            error: warmed.error || fresh.error || before.error,
            warmedVsFresh: compareEyes(warmed.pixels, fresh.pixels),
            edges: { warmed: edgeBrightness(warmed.pixels), fresh: edgeBrightness(fresh.pixels), before: edgeBrightness(before.pixels) },
            images: { warmed: toDataUrl(warmed.pixels), fresh: toDataUrl(fresh.pixels), before: toDataUrl(before.pixels) },
        };
    });

    test.skip("skipped" in result, "skipped" in result ? (result as any).skipped : "");
    if ("skipped" in result) {
        return;
    }
    if (process.env.STEREO_EVIDENCE_DIR) {
        const fs = await import("fs");
        for (const [name, url] of Object.entries((result as any).images as Record<string, string>)) {
            fs.writeFileSync(`${process.env.STEREO_EVIDENCE_DIR}/ssr-gap-${name}.png`, Buffer.from(url.split(",")[1], "base64"));
        }
        // eslint-disable-next-line no-console
        console.log(JSON.stringify({ warmedVsFresh: result.warmedVsFresh, edges: result.edges }));
    }
    expect(result.error).toBe(0);
    // the edges of the eyes reflect the bar before the gap opens (the gap held that reflection)
    expect(result.edges!.before).toBeGreaterThan(30);
    // once the gap is open, the eyes render as the same layout rendered from its first frame: no reflection from the gap
    expect(result.warmedVsFresh!.share).toBeLessThan(0.002);
    expect(result.warmedVsFresh!.max).toBeLessThanOrEqual(4);
});
