import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders an OpenPBR sphere with full transmission under a cube environment that is black except for its +Z face, and checks
 * the environment seen through the sphere: the center of that face without a local cubemap, and its edge once the cubemap has
 * a bounding box, which parallax-corrects the refracted direction.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRTransmissionLocalCubeTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR refracts a local cubemap environment (${engineName})`, async ({ page }) => {
        // A shader that fails to compile logs its source with the error: keep the lines that name the error.
        const errors: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "error") {
                for (const line of message.text().split("\n")) {
                    if (/error/i.test(line)) {
                        errors.push(line);
                    }
                }
            }
        });
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const pixels = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                // Blue shows where nothing was drawn.
                scene.clearColor = new BABYLON.Color4(0, 0, 1, 1);

                // The camera looks at the sphere along a direction with no zero component, so the parallax correction never divides
                // by zero. At the center of the view the sphere faces the camera, so the transmitted direction is the view direction.
                const sphereCenter = new BABYLON.Vector3(2, 0, 0);
                const viewDirection = new BABYLON.Vector3(0.1, -0.05, 1).normalize();
                const camera = new BABYLON.FreeCamera("camera", sphereCenter.subtract(viewDirection.scale(3)), scene);
                camera.setTarget(sphereCenter);
                const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 1, segments: 32 }, scene);
                sphere.position = sphereCenter;

                const size = 32;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [sphere];

                // A black environment except for its +Z face, green in the middle and red around it. Without a local cubemap, the
                // view direction reaches the middle of the face. With a box of size 5 around the origin, the direction from the
                // sphere to where the view ray leaves the box points to the face's edge.
                const faceSize = 16;
                const createFace = (isPositiveZ: boolean) => {
                    const texels = new Uint8Array(faceSize * faceSize * 4);
                    for (let row = 0; row < faceSize; row++) {
                        for (let column = 0; column < faceSize; column++) {
                            const isMiddle = Math.abs(column - (faceSize - 1) / 2) < faceSize / 4 && Math.abs(row - (faceSize - 1) / 2) < faceSize / 4;
                            const color = !isPositiveZ ? [0, 0, 0] : isMiddle ? [0, 255, 0] : [255, 0, 0];
                            texels.set([...color, 255], (row * faceSize + column) * 4);
                        }
                    }
                    return texels;
                };
                // The faces in +X, -X, +Y, -Y, +Z, -Z order; nearest sampling without mip levels reads only the face's own texels.
                const environment = new BABYLON.RawCubeTexture(
                    scene,
                    [0, 1, 2, 3, 4, 5].map((face) => createFace(face === 4)),
                    faceSize,
                    BABYLON.Constants.TEXTUREFORMAT_RGBA,
                    BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                    false,
                    false,
                    BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                );
                // No diffuse term to compute from the texture: only the transmitted environment is rendered.
                environment.sphericalPolynomial = new BABYLON.SphericalPolynomial();
                scene.environmentTexture = environment;

                // The first shader compilation error, with the case that reported it. WebGPU reports an error once the shader modules
                // have compiled, which can be after the target was ready and rendered.
                let compilationError: string | null = null;
                const throwIfCompilationFailed = () => {
                    if (compilationError !== null) {
                        throw new Error(compilationError);
                    }
                };

                const render = async (renderCase: string, transmissionWeight: number) => {
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    material.transmissionWeight = transmissionWeight;
                    // A sharp transmission, so the colors of the face don't blur together.
                    material.specularRoughness = 0;
                    // Set before the effect is created, which takes the callback from the material.
                    material.onError = (_effect, errors) => {
                        compilationError ??= `Failed to compile with ${renderCase}: ${errors}`;
                    };
                    sphere.material = material;
                    // Each render is a new frame, so the material prepares its defines again.
                    scene.incrementRenderId();
                    const deadline = performance.now() + 10000;
                    while (!target.isReadyForRendering()) {
                        throwIfCompilationFailed();
                        if (performance.now() > deadline) {
                            throw new Error(`Not ready after 10 s with ${renderCase}`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Uint8Array(4);
                    const read = await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    if (!read) {
                        throw new Error(`No pixel read back with ${renderCase}`);
                    }
                    throwIfCompilationFailed();
                    material.dispose();
                    return Array.from(pixel);
                };

                const opaque = await render("no transmission", 0);
                const transmitted = await render("transmission", 1);
                environment.boundingBoxSize = new BABYLON.Vector3(5, 5, 5);
                const transmittedLocal = await render("transmission with a local cubemap", 1);
                return { opaque, transmitted, transmittedLocal };
            });

            const details = JSON.stringify({ pixels, errors });
            expect(errors, details).toEqual([]);
            // Without transmission, the sphere reflects only the black faces of the environment: it is drawn, but neither red nor green.
            expect(pixels.opaque[2], `the sphere is drawn over the clear color: ${details}`).toBeLessThan(32);
            expect(Math.max(pixels.opaque[0], pixels.opaque[1]), `the sphere doesn't transmit without transmission: ${details}`).toBeLessThan(32);
            // The transmitted environment is the green middle of the +Z face...
            expect(pixels.transmitted[1], `the sphere transmits the middle of the face: ${details}`).toBeGreaterThan(128);
            expect(Math.max(pixels.transmitted[0], pixels.transmitted[2]), `the sphere transmits the middle of the face: ${details}`).toBeLessThan(32);
            // ...and its red edge once the cubemap is local.
            expect(pixels.transmittedLocal[0], `the local cubemap moves the transmitted direction to the edge of the face: ${details}`).toBeGreaterThan(128);
            expect(
                Math.max(pixels.transmittedLocal[1], pixels.transmittedLocal[2]),
                `the local cubemap moves the transmitted direction to the edge of the face: ${details}`
            ).toBeLessThan(32);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
