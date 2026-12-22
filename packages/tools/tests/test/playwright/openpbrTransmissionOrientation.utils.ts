import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests only need it to exist, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// The color of each face of the environment, in +X, -X, +Y, -Y, +Z, -Z order. Every channel is 0 or 1 and no two faces share a
// color, so a pixel names the face it was sampled from. The clear color, a mid gray, names none.
const Faces = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"] as const;
const FaceColors = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 1, 0],
    [1, 0, 1],
    [0, 1, 1],
];

type Face = (typeof Faces)[number];

/** An environment configuration and the face that both its reflection and its transmission sample in the given world direction. */
interface IOrientationCase {
    name: string;
    rightHanded: boolean;
    rotationY: number;
    invertedCubicMode: boolean;
    localCube: boolean;
    direction: [number, number, number];
    expectedFace: Face;
}

const Cases: IOrientationCase[] = [
    // The rotation maps +Z to +X. Without opposite Z, flipping Z before or after the rotation makes no difference: a control.
    {
        name: "a rotated environment in a left-handed scene",
        rightHanded: false,
        rotationY: Math.PI / 2,
        invertedCubicMode: false,
        localCube: false,
        direction: [0.1, -0.05, 1],
        expectedFace: "+X",
    },
    // A right-handed scene flips Z. After the rotation, +X stays +X; flipping before the rotation turns +Z into -Z and then -X.
    {
        name: "a rotated environment in a right-handed scene",
        rightHanded: true,
        rotationY: Math.PI / 2,
        invertedCubicMode: false,
        localCube: false,
        direction: [0.1, -0.05, 1],
        expectedFace: "+X",
    },
    // An inverted cubic map flips Y after the rotation, so looking up samples the -Y face.
    {
        name: "an inverted cubic map",
        rightHanded: false,
        rotationY: 0,
        invertedCubicMode: true,
        localCube: false,
        direction: [0.25, 1, 0.15],
        expectedFace: "-Y",
    },
    {
        name: "an inverted cubic map in a right-handed scene",
        rightHanded: true,
        rotationY: 0,
        invertedCubicMode: true,
        localCube: false,
        direction: [0.25, 1, 0.15],
        expectedFace: "-Y",
    },
    // The box of size 5 around the origin bends the direction from the sphere at (2, 0, 0) to the +X wall: (2.5, -0.04, 0.67).
    // The rotation maps it to -Z and the right-handed flip to +Z. Without the parallax correction, the direction would reach +X;
    // flipping Z before the rotation would reach -Z.
    {
        name: "a rotated local cubemap in a right-handed scene",
        rightHanded: true,
        rotationY: Math.PI / 2,
        invertedCubicMode: false,
        localCube: true,
        direction: [0.6, -0.05, 0.8],
        expectedFace: "+Z",
    },
];

/** The ways the material samples the transmitted environment, each through its own shader path. */
const Variants = ["isotropic", "dispersion", "anisotropic", "real-time filtering", "anisotropic with real-time filtering"] as const;

// The variants each case renders. The real-time filtered anisotropic lobe is built around the view and normal inside the filter, so it
// samples a local cubemap without the parallax correction, for both reflection and transmission; that case is left out.
const caseVariants = (orientationCase: IOrientationCase) => Variants.filter((variant) => !(orientationCase.localCube && variant === "anisotropic with real-time filtering"));

const faceOf = (pixel: number[]): Face | null => {
    const channels = pixel.slice(0, 3).map((value) => (value > 160 ? 1 : value < 96 ? 0 : -1));
    const index = FaceColors.findIndex((color) => color.every((channel, i) => channel === channels[i]));
    return index === -1 ? null : Faces[index];
};

/**
 * Renders OpenPBR spheres under a cube environment with a distinct color on each face, and checks that the environment seen
 * through a fully transmissive sphere comes from the same face as its reflection in a mirror sphere, for rotated, right-handed,
 * inverted cubic and local cubemap environments, through each of the shader paths that sample the transmitted environment.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRTransmissionOrientationTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR transmits the environment with the reflection's orientation (${engineName})`, async ({ page }) => {
        test.setTimeout(120000);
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
            const results = await page.evaluate(
                async ({ cases, faceColors }) => {
                    const BABYLON = window.BABYLON;
                    const results = [];
                    for (const orientationCase of cases) {
                        const scene = new BABYLON.Scene(window.engine!);
                        scene.useRightHandedSystem = orientationCase.rightHanded;
                        // Gray shows where nothing was drawn, and matches no face.
                        scene.clearColor = new BABYLON.Color4(0.5, 0.5, 0.5, 1);

                        // At the center of the view the sphere faces the camera, so the transmitted direction is the view direction. A
                        // second camera looks at the sphere from the other side, where the reflected direction is the same view direction.
                        // Both directions start on the same line through the sphere, so a local cubemap corrects them to the same point.
                        const sphereCenter = orientationCase.localCube ? new BABYLON.Vector3(2, 0, 0) : BABYLON.Vector3.Zero();
                        const direction = BABYLON.Vector3.FromArray(orientationCase.direction).normalize();
                        const transmissionCamera = new BABYLON.FreeCamera("transmissionCamera", sphereCenter.subtract(direction.scale(3)), scene);
                        transmissionCamera.setTarget(sphereCenter);
                        const reflectionCamera = new BABYLON.FreeCamera("reflectionCamera", sphereCenter.add(direction.scale(3)), scene);
                        reflectionCamera.setTarget(sphereCenter);
                        const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 1, segments: 32 }, scene);
                        sphere.position = sphereCenter;

                        const size = 32;
                        const target = new BABYLON.RenderTargetTexture("target", size, scene);
                        target.renderList = [sphere];

                        // Each face is a single color; nearest sampling without mip levels reads only the face's own texels.
                        const faceSize = 8;
                        const environment = new BABYLON.RawCubeTexture(
                            scene,
                            faceColors.map((color) => {
                                const texels = new Uint8Array(faceSize * faceSize * 4);
                                for (let texel = 0; texel < faceSize * faceSize; texel++) {
                                    texels.set([...color.map((channel) => channel * 255), 255], texel * 4);
                                }
                                return texels;
                            }),
                            faceSize,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                            false,
                            false,
                            BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                        );
                        // No diffuse term to compute from the texture: only the reflected or transmitted environment is rendered.
                        environment.sphericalPolynomial = new BABYLON.SphericalPolynomial();
                        environment.rotationY = orientationCase.rotationY;
                        if (orientationCase.invertedCubicMode) {
                            environment.coordinatesMode = BABYLON.Constants.TEXTURE_INVCUBIC_MODE;
                        }
                        if (orientationCase.localCube) {
                            environment.boundingBoxSize = new BABYLON.Vector3(5, 5, 5);
                        }
                        scene.environmentTexture = environment;

                        // The first shader compilation error, with the render that reported it. WebGPU reports an error once the shader
                        // modules have compiled, which can be after the target was ready and rendered.
                        let compilationError: string | null = null;
                        const throwIfCompilationFailed = () => {
                            if (compilationError !== null) {
                                throw new Error(compilationError);
                            }
                        };

                        const render = async (renderName: string, camera: typeof transmissionCamera, setUp: (material: InstanceType<typeof BABYLON.OpenPBRMaterial>) => void) => {
                            const material = new BABYLON.OpenPBRMaterial("material", scene);
                            // Render with the shader the current inputs require, not the previous one while it compiles.
                            material.allowShaderHotSwapping = false;
                            // Sharp, so each direction reads a single texel.
                            material.specularRoughness = 0;
                            setUp(material);
                            // Set before the effect is created, which takes the callback from the material.
                            material.onError = (_effect, errors) => {
                                compilationError ??= `Failed to compile ${renderName}: ${errors}`;
                            };
                            sphere.material = material;
                            target.activeCamera = camera;
                            // Each render is a new frame, so the material prepares its defines again.
                            scene.incrementRenderId();
                            const deadline = performance.now() + 20000;
                            while (!target.isReadyForRendering()) {
                                throwIfCompilationFailed();
                                if (performance.now() > deadline) {
                                    throw new Error(`Not ready after 20 s: ${renderName}`);
                                }
                                await new Promise((resolve) => setTimeout(resolve, 16));
                            }
                            target.render();
                            const pixel = new Uint8Array(4);
                            const read = await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                            if (!read) {
                                throw new Error(`No pixel read back: ${renderName}`);
                            }
                            throwIfCompilationFailed();
                            // The defines the target rendered with, kept for its own render pass.
                            const defines = sphere.subMeshes[0]._getDrawWrapper(target.renderPassId)?.defines as InstanceType<typeof BABYLON.OpenPBRMaterialDefines> | undefined;
                            if (!defines) {
                                throw new Error(`No defines for the target's render pass: ${renderName}`);
                            }
                            const taken = {
                                REFRACTED_ENVIRONMENT: defines.REFRACTED_ENVIRONMENT,
                                REFLECTIONMAP_CUBIC: defines.REFLECTIONMAP_CUBIC,
                                REFLECTIONMAP_OPPOSITEZ: defines.REFLECTIONMAP_OPPOSITEZ,
                                INVERTCUBICMAP: defines.INVERTCUBICMAP,
                                USE_LOCAL_REFLECTIONMAP_CUBIC: defines.USE_LOCAL_REFLECTIONMAP_CUBIC,
                                DISPERSION: defines.DISPERSION,
                                ANISOTROPIC_BASE: defines.ANISOTROPIC_BASE,
                                REALTIME_FILTERING: defines.REALTIME_FILTERING,
                            };
                            material.dispose();
                            return { pixel: Array.from(pixel), defines: taken };
                        };

                        // A mirror: the isotropic reflection is the reference for the face each direction samples.
                        const reflection = await render(`the reflection with ${orientationCase.name}`, reflectionCamera, (material) => {
                            material.baseMetalness = 1;
                            material.baseColor = BABYLON.Color3.White();
                        });
                        const transmissions = [];
                        for (const variant of orientationCase.variants) {
                            transmissions.push(
                                await render(`the ${variant} transmission with ${orientationCase.name}`, transmissionCamera, (material) => {
                                    material.transmissionWeight = 1;
                                    if (variant === "dispersion") {
                                        material.transmissionDispersionScale = 1;
                                    }
                                    if (variant.startsWith("anisotropic")) {
                                        material.specularRoughnessAnisotropy = 0.5;
                                    }
                                    if (variant.endsWith("real-time filtering")) {
                                        material.realTimeFiltering = true;
                                    }
                                })
                            );
                        }
                        results.push({ reflection, transmissions });
                        scene.dispose();
                    }
                    return results;
                },
                { cases: Cases.map((orientationCase) => ({ ...orientationCase, variants: caseVariants(orientationCase) })), faceColors: FaceColors }
            );

            expect(errors, JSON.stringify(errors)).toEqual([]);
            // Soft assertions, so a failure lists every case and path that samples the wrong face.
            Cases.forEach((orientationCase, caseIndex) => {
                const { reflection, transmissions } = results[caseIndex];
                const environmentDefines = {
                    REFLECTIONMAP_CUBIC: true,
                    REFLECTIONMAP_OPPOSITEZ: orientationCase.rightHanded,
                    INVERTCUBICMAP: orientationCase.invertedCubicMode,
                    USE_LOCAL_REFLECTIONMAP_CUBIC: orientationCase.localCube,
                };
                expect.soft(reflection.defines, `the reflection with ${orientationCase.name} renders with its environment`).toMatchObject(environmentDefines);
                expect
                    .soft(faceOf(reflection.pixel), `the reflection with ${orientationCase.name} samples the expected face (pixel ${reflection.pixel})`)
                    .toBe(orientationCase.expectedFace);
                caseVariants(orientationCase).forEach((variant, variantIndex) => {
                    const transmission = transmissions[variantIndex];
                    expect.soft(transmission.defines, `the ${variant} transmission with ${orientationCase.name} takes its path`).toMatchObject({
                        ...environmentDefines,
                        REFRACTED_ENVIRONMENT: true,
                        DISPERSION: variant === "dispersion",
                        ANISOTROPIC_BASE: variant.startsWith("anisotropic"),
                        REALTIME_FILTERING: variant.endsWith("real-time filtering"),
                    });
                    expect
                        .soft(faceOf(transmission.pixel), `the ${variant} transmission with ${orientationCase.name} samples the reflection's face (pixel ${transmission.pixel})`)
                        .toBe(orientationCase.expectedFace);
                });
            });
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
