import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// The screen space subsurface scattering of OpenPBRMaterial convolves the irradiance the geometry buffer holds around each fragment. A
// stereo rig renders both eyes at once into the two layers of its output (multiview, as WebXR does with multiview layers), or one eye at a
// time side by side in its output (as WebXR does without them). Each eye must look as it does when it renders on its own: it convolves
// the irradiance of its own view, at the pixels of its fragments.
const Cases = ["multiview", "side by side"] as const;

for (const layout of Cases) {
    test(`convolves the subsurface scattering of each eye in its own view: ${layout}`, async ({ page }) => {
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
        await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

        const result = await page.evaluate(
            async ({ layout }) => {
                const BABYLON = window.BABYLON;
                const size = 64;
                const sideBySide = layout === "side by side";
                const canvas = document.createElement("canvas");
                canvas.width = sideBySide ? size * 2 : size;
                canvas.height = size;
                const engine = new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true });
                try {
                    if (!engine.getCaps().multiview) {
                        return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
                    }
                    const scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    scene.imageProcessingConfiguration.toneMappingEnabled = false;

                    // an environment lighting from above (its irradiance is what the geometry buffer holds), and a light
                    const faces = [0, 1, 2, 3, 4, 5].map(() => new Uint8Array(4 * 4 * 4).fill(200));
                    const environment = new BABYLON.RawCubeTexture(scene, faces, 4);
                    environment.sphericalPolynomial = BABYLON.SphericalPolynomial.FromHarmonics(
                        BABYLON.SphericalHarmonics.FromArray([
                            [1.2, 1.0, 0.9],
                            [0.0, 0.0, 0.0],
                            [0.8, 0.6, 0.4],
                            [0.5, 0.2, 0.1],
                            [0.0, 0.0, 0.0],
                            [0.0, 0.0, 0.0],
                            [0.1, 0.1, 0.1],
                            [0.0, 0.0, 0.0],
                            [0.0, 0.0, 0.0],
                        ])
                    );
                    scene.environmentTexture = environment;
                    const light = new BABYLON.DirectionalLight("sun", new BABYLON.Vector3(-0.6, -1, 0.5), scene);
                    light.intensity = 1.5;

                    // translucent shapes in front of the eyes, at different depths
                    const material = new BABYLON.OpenPBRMaterial("skin", scene);
                    material.baseColor = new BABYLON.Color3(0.9, 0.6, 0.5);
                    material.subsurfaceWeight = 1;
                    material.subsurfaceColor = new BABYLON.Color3(1, 0.3, 0.2);
                    material.subsurfaceRadius = 0.6;
                    material.specularRoughness = 0.6;
                    [
                        [-0.5, 0, 2.5, 1.2],
                        [0.7, -0.2, 3.2, 1],
                        [0.1, 0.6, 4, 0.8],
                    ].forEach(([x, y, z, diameter], index) => {
                        const sphere = BABYLON.MeshBuilder.CreateSphere(`sphere${index}`, { diameter, segments: 16 }, scene);
                        sphere.position.set(x, y, z);
                        sphere.material = material;
                    });
                    const backdrop = BABYLON.MeshBuilder.CreatePlane("backdrop", { size: 20 }, scene);
                    backdrop.position.z = 6;
                    const backdropMaterial = new BABYLON.PBRMaterial("backdrop", scene);
                    backdropMaterial.albedoColor = new BABYLON.Color3(0.3, 0.4, 0.5);
                    backdrop.material = backdropMaterial;

                    // the geometry buffer the subsurface scattering reads
                    const geometryBuffer = scene.enableGeometryBufferRenderer()!;
                    geometryBuffer.enableIrradiance = true;
                    geometryBuffer.enableScreenspaceDepth = true;
                    geometryBuffer.generateIrradianceWithScatterMask = true;

                    // eyes 0.3 m apart looking along +z, turned inwards, with off-axis frustums (wider to the outside)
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
                    const eyePositions = [new BABYLON.Vector3(-0.15, 0, 0), new BABYLON.Vector3(0.15, 0, 0)];
                    const eyeYaws = [0.08, -0.08];
                    const viewports = sideBySide
                        ? [new BABYLON.Viewport(0, 0, 0.5, 1), new BABYLON.Viewport(0.5, 0, 0.5, 1)]
                        : [new BABYLON.Viewport(0, 0, 1, 1), new BABYLON.Viewport(0, 0, 1, 1)];
                    const head = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
                    head.freezeProjectionMatrix(projections[0].clone());
                    head.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                    const eyes = eyePositions.map((position, index) => {
                        const eye = new BABYLON.TargetCamera(`eye${index}`, position.clone(), scene);
                        eye.rotation.y = eyeYaws[index];
                        eye.isRigCamera = true;
                        eye.rigParent = head;
                        eye.viewport = viewports[index].clone();
                        eye.freezeProjectionMatrix(projections[index].clone());
                        return eye;
                    });
                    head._rigCameras.push(...eyes);

                    const gl = (engine as any)._gl as WebGL2RenderingContext;
                    const render = async () => {
                        await scene.whenReadyAsync();
                        for (let frame = 0; frame < 3; frame++) {
                            scene.render();
                        }
                    };
                    // the pixels of the view of an eye in the canvas
                    const readCanvas = (eye: number) => {
                        const pixels = new Uint8Array(size * size * 4);
                        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                        gl.readPixels(sideBySide ? eye * size : 0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                        return pixels;
                    };

                    // each eye on its own, in its viewport
                    const single = new BABYLON.FreeCamera("single", BABYLON.Vector3.Zero(), scene);
                    scene.activeCamera = single;
                    const renderAlone = async (eye: number) => {
                        single.position.copyFrom(eyePositions[eye]);
                        single.rotation.y = eyeYaws[eye];
                        single.viewport = viewports[eye].clone();
                        single.freezeProjectionMatrix(projections[eye].clone());
                        single.getViewMatrix(true);
                        await render();
                        return readCanvas(eye);
                    };
                    const alone = [await renderAlone(0), await renderAlone(1)];
                    // without the subsurface scattering of the geometry buffer: it changes the image
                    const gBuffer = scene.geometryBufferRenderer;
                    scene.geometryBufferRenderer = null as any;
                    (scene as any)._geometryBufferRenderer = null;
                    material.sssIrradianceTexture = null;
                    material.sssDepthTexture = null;
                    material.markDirty(true);
                    const withoutScattering = await renderAlone(0);
                    (scene as any)._geometryBufferRenderer = gBuffer;
                    material.markDirty(true);

                    // both eyes, by the rig
                    let output: any = null;
                    if (sideBySide) {
                        // into the canvas, side by side
                        const canvasCamera = head as any;
                        canvasCamera.outputRenderTarget = null;
                    } else {
                        const multiviewHead = head as any;
                        multiviewHead._resizeOrCreateMultiviewTexture(size, size);
                        output = multiviewHead._multiviewTexture;
                        multiviewHead._multiviewTexture = null;
                        head.outputRenderTarget = output;
                        head._renderingMultiview = true;
                    }
                    scene.activeCamera = head;
                    eyes.forEach((eye) => eye.getViewMatrix(true));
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
                    const together = sideBySide ? [readCanvas(0), readCanvas(1)] : [readLayer(0), readLayer(1)];
                    const error = gl.getError();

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
                        for (let y = 0; y < size; y++) {
                            data.data.set(pixels.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
                        }
                        context.putImageData(data, 0, 0);
                        return image.toDataURL();
                    };

                    return {
                        error,
                        scatteringVsNone: differing(alone[0], withoutScattering),
                        eyesDiffer: differing(alone[0], alone[1]),
                        rigVsAlone: [differing(together[0], alone[0]), differing(together[1], alone[1])],
                        images: [alone[0], alone[1], together[0], together[1], withoutScattering].map(toDataUrl),
                    };
                } finally {
                    engine.dispose();
                }
            },
            { layout }
        );

        test.skip("skipped" in result, "skipped" in result ? result.skipped : "");
        if ("skipped" in result) {
            return;
        }
        const { images, ...numbers } = result;
        console.log(layout, JSON.stringify(numbers));
        if (process.env.MULTIVIEW_IMAGES_DIR) {
            const { writeFileSync } = await import("fs");
            images.forEach((url, index) => {
                writeFileSync(`${process.env.MULTIVIEW_IMAGES_DIR}/sss-${layout.replace(/[^a-z0-9]+/gi, "-")}-${index}.png`, Buffer.from(url.split(",")[1], "base64"));
            });
        }
        expect(result.error).toBe(0);
        // the scattering changes the image, and the eyes see different views
        expect(result.scatteringVsNone).toBeGreaterThan(0.02);
        expect(result.eyesDiffer).toBeGreaterThan(0.05);
        // each eye renders by the rig as it renders alone
        expect(result.rigVsAlone[0]).toBeLessThan(0.002);
        expect(result.rigVsAlone[1]).toBeLessThan(0.002);
    });
}
