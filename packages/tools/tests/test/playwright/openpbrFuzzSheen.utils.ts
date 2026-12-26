import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 10000;

// The light's illuminance. With pi, a white Lambert base lit along its normal reads 1.
const LightIntensity = Math.PI;

/**
 * The directional albedo of Zeltner's sheen, MaterialX's Gaussian fit (mx_zeltner_sheen_dir_albedo), which the OpenPBR
 * reference uses for fuzz.
 * @param NdotV the cosine of the view angle
 * @param roughness the fuzz roughness, in [0.01, 1]
 * @returns the share of the light from the view direction that the fuzz reflects
 */
function sheenAlbedo(NdotV: number, roughness: number): number {
    const y = roughness;
    const s = (y * (0.0206607 + 1.58491 * y)) / (0.0379424 + y * (1.32227 + y));
    const m = (y * (-0.193854 + y * (-1.14885 + y * (1.7932 - 0.95943 * y * y)))) / (0.046391 + y);
    const o = (y * (0.000654023 + (-0.0207818 + 0.119681 * y) * y)) / (1.26264 + y * (-1.92021 + y));
    return Math.exp(-0.5 * ((NdotV - m) / s) ** 2) / (s * Math.sqrt(2 * Math.PI)) + o;
}

/**
 * The density of Zeltner's sheen LTC for a light from L, with MaterialX's rational fits to the inverse LTC matrix
 * (mx_zeltner_sheen_ltc_aInv and _bInv): the BRDF times N.L, which integrates to 1 over the hemisphere.
 * @param L the direction to the light, in the frame of the projected view (x), the normal (z) and their cross product (y)
 * @param NdotV the cosine of the view angle
 * @param roughness the fuzz roughness, in [0.01, 1]
 * @returns the lobe's density in the direction L
 */
function sheenLobe(L: [number, number, number], NdotV: number, roughness: number): number {
    const x = NdotV;
    const y = roughness;
    const aInv = ((2.58126 * x + 0.813703 * y) * y) / (1 + 0.310327 * x * x + 2.60994 * x * y);
    const bInv = (Math.sqrt(1 - x) * (y - 1) * y * y * y) / (0.0000254053 + 1.71228 * x - 1.71506 * x * y + 1.34174 * y * y);
    if (L[2] <= 0) {
        return 0;
    }
    const wo = [aInv * L[0] + bInv * L[2], aInv * L[1], L[2]];
    const lengthSquared = wo[0] * wo[0] + wo[1] * wo[1] + wo[2] * wo[2];
    return (L[2] / Math.PI) * (aInv / lengthSquared) ** 2;
}

/**
 * Integrates the lobe over the hemisphere, to check the model above: an LTC is a normalized distribution.
 * @param NdotV the cosine of the view angle
 * @param roughness the fuzz roughness
 * @returns the integral of sheenLobe over all light directions
 */
function integrateSheenLobe(NdotV: number, roughness: number): number {
    const thetaSteps = 400;
    const phiSteps = 400;
    let sum = 0;
    for (let i = 0; i < thetaSteps; i++) {
        // Steps in cos(theta), so that the solid angle of a cell is d(cos theta) d(phi).
        const cosTheta = (i + 0.5) / thetaSteps;
        const sinTheta = Math.sqrt(1 - cosTheta * cosTheta);
        for (let j = 0; j < phiSteps; j++) {
            const phi = ((j + 0.5) / phiSteps) * 2 * Math.PI;
            sum += sheenLobe([sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), cosTheta], NdotV, roughness);
        }
    }
    return (sum * 2 * Math.PI) / (thetaSteps * phiSteps);
}

/**
 * The fuzz lobe alone under a directional light of intensity LightIntensity, for a view and light given in world space,
 * as the test's camera sees the plane: MaterialX's sheen, with the normal turned toward the viewer as mx_sheen_bsdf does.
 * @param ndotV the cosine of the angle between the view and the plane's geometric normal, -Z
 * @param normal the shading normal in world space
 * @param light the direction to the light in world space
 * @param roughness the fuzz roughness
 * @returns the reflected radiance
 */
function worldSheen(ndotV: number, normal: [number, number, number], light: [number, number, number], roughness: number): number {
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const normalize = (a: number[]) => a.map((value) => value / Math.sqrt(dot(a, a)));
    const view = [Math.sqrt(1 - ndotV * ndotV), 0, -ndotV];
    let n = normalize(normal);
    if (dot(n, view) < 0) {
        n = n.map((value) => -value);
    }
    const nDotV = dot(n, view);
    let x = view.map((value, i) => value - n[i] * nDotV);
    // Head-on, the lobe is symmetric about the normal, so any direction across it will do.
    if (dot(x, x) < 1e-12) {
        const across = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        x = across.map((value, i) => value - n[i] * dot(across, n));
    }
    x = normalize(x);
    const y = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
    const l = normalize(light);
    return LightIntensity * sheenAlbedo(Math.min(nDotV, 1), roughness) * sheenLobe([dot(l, x), dot(l, y), dot(l, n)], Math.min(nDotV, 1), roughness);
}

/** OpenPBRMaterial properties to set, by name. Colors are linear RGB triplets. */
type MaterialInputs = Record<string, number | [number, number, number]>;

/**
 * One rendering of an OpenPBR plane, read at its center.
 */
interface IFuzzCase {
    /** Names the case in failure messages. */
    name: string;
    /** The cosine of the angle between the view and the plane's normal. */
    ndotV: number;
    /**
     * The direction to the directional light in the frame of the view projected on the plane (x), the plane's normal (z),
     * and their cross product (y). Without it, the plane is lit by a uniform environment of radiance 1 instead.
     */
    light?: [number, number, number];
    /** The direction to the directional light in world space, in place of light. */
    worldLight?: [number, number, number];
    /** A shading normal in world space, applied with an object-space normal map (the plane has no transform). */
    shadingNormal?: [number, number, number];
    /** Removes the plane's texture coordinates. The plane has no tangents either. */
    withoutUVs?: boolean;
    /** The material's inputs. */
    inputs: MaterialInputs;
    /** Renders with scene.texturesEnabled set to false. */
    texturesDisabled?: boolean;
    /** Renders with MaterialFlags.ReflectionTextureEnabled set to false. */
    reflectionTexturesDisabled?: boolean;
}

/**
 * Loads Babylon.js with the asset requests served locally, and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 */
async function preparePageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<void> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
}

/**
 * Renders each case on an OpenPBR plane seen through a distant orthographic camera, so that the view direction is the same
 * over the plane, into a float target with linear output, and reads the center pixel. Skips the test when the engine cannot
 * render to float textures.
 * @param page a page prepared by preparePageAsync
 * @param cases the renderings
 * @returns each case's linear RGB, by case name
 */
async function renderFuzzCasesAsync(page: Page, cases: IFuzzCase[]): Promise<Record<string, number[]>> {
    const result = await page.evaluate(
        async ({ cases, lightIntensity, readyTimeoutMs }) => {
            const BABYLON = window.BABYLON;
            const engine = window.engine!;
            if (!engine.getCaps().textureFloatRender) {
                return null;
            }
            const scene = new BABYLON.Scene(engine);
            // A clear color that no case renders, so a plane that is not drawn fails the checks.
            scene.clearColor = new BABYLON.Color4(0.9, 0, 0.9, 1);
            // Write linear lighting to the float target, with no tone mapping or gamma.
            scene.imageProcessingConfiguration.applyByPostProcess = true;
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -100), scene);
            camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA;
            camera.orthoLeft = -1;
            camera.orthoRight = 1;
            camera.orthoTop = 1;
            camera.orthoBottom = -1;
            camera.minZ = 1;
            camera.maxZ = 200;
            const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
            light.intensity = lightIntensity;

            // Odd, so that the center pixel sees the center of the plane.
            const size = 17;
            const target = new BABYLON.RenderTargetTexture("target", size, scene, false, true, BABYLON.Constants.TEXTURETYPE_FLOAT);
            target.activeCamera = camera;

            const face = new Float32Array(4 * 4 * 4).fill(1);
            const uniformEnvironment = new BABYLON.RawCubeTexture(
                scene,
                [face, face, face, face, face, face],
                4,
                BABYLON.Constants.TEXTUREFORMAT_RGBA,
                BABYLON.Constants.TEXTURETYPE_FLOAT,
                false,
                false,
                BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
            );

            const readings: Record<string, number[]> = {};
            for (const fuzzCase of cases) {
                // The camera turns about Y, so the view projected on the plane is +X and the normal is -Z. The light's frame
                // follows: x = +X, z = -Z, y = z cross x = -Y.
                const viewAngle = Math.acos(fuzzCase.ndotV);
                camera.position.set(100 * Math.sin(viewAngle), 0, -100 * fuzzCase.ndotV);
                camera.setTarget(BABYLON.Vector3.Zero());
                // The plane faces -Z, toward the camera at a view angle of 0. It is large enough to fill the view at N.V = 0.1.
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 24 }, scene);
                if (fuzzCase.withoutUVs) {
                    plane.removeVerticesData(BABYLON.VertexBuffer.UVKind);
                }
                target.renderList = [plane];
                if (fuzzCase.worldLight) {
                    light.direction = BABYLON.Vector3.FromArray(fuzzCase.worldLight).normalize().negate();
                    light.setEnabled(true);
                    scene.environmentTexture = null;
                } else if (fuzzCase.light) {
                    const [x, y, z] = fuzzCase.light;
                    light.direction = new BABYLON.Vector3(x, -y, -z).normalize().negate();
                    light.setEnabled(true);
                    scene.environmentTexture = null;
                } else {
                    light.setEnabled(false);
                    scene.environmentTexture = uniformEnvironment;
                }
                scene.texturesEnabled = !fuzzCase.texturesDisabled;
                BABYLON.MaterialFlags.ReflectionTextureEnabled = !fuzzCase.reflectionTexturesDisabled;

                const material = new BABYLON.OpenPBRMaterial(fuzzCase.name, scene);
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                for (const [name, value] of Object.entries(fuzzCase.inputs)) {
                    (material as unknown as Record<string, unknown>)[name] = Array.isArray(value) ? BABYLON.Color3.FromArray(value) : value;
                }
                if (fuzzCase.shadingNormal) {
                    const [x, y, z] = fuzzCase.shadingNormal;
                    const texel = new Float32Array([0.5 * x + 0.5, 0.5 * y + 0.5, 0.5 * z + 0.5, 1]);
                    material.geometryNormalTexture = BABYLON.RawTexture.CreateRGBATexture(
                        texel,
                        1,
                        1,
                        scene,
                        false,
                        false,
                        BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                        BABYLON.Constants.TEXTURETYPE_FLOAT
                    );
                    material.useObjectSpaceNormalMap = true;
                }
                plane.material = material;

                const pixel = new Float32Array(4);
                try {
                    const deadline = performance.now() + readyTimeoutMs;
                    while (!target.isReadyForRendering() || !scene.isReady()) {
                        if (performance.now() > deadline) {
                            throw new Error(`The "${fuzzCase.name}" case did not become ready within ${readyTimeoutMs} ms`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    if (!(await target.readPixels(0, 0, pixel, true, false, (size - 1) / 2, (size - 1) / 2, 1, 1))) {
                        throw new Error(`The "${fuzzCase.name}" case could not be read back`);
                    }
                } finally {
                    BABYLON.MaterialFlags.ReflectionTextureEnabled = true;
                }
                // The clear color showing means nothing was rendered.
                if (Math.abs(pixel[0] - 0.9) < 1e-3 && Math.abs(pixel[1]) < 1e-3 && Math.abs(pixel[2] - 0.9) < 1e-3) {
                    throw new Error(`The "${fuzzCase.name}" case shows the clear color, so nothing was drawn`);
                }
                const defines = material.getEffect()?.defines ?? "";
                if (fuzzCase.inputs.fuzzWeight && !/^#define FUZZ$/m.test(defines)) {
                    throw new Error(`The "${fuzzCase.name}" case was not drawn with the fuzz layer`);
                }
                readings[fuzzCase.name] = Array.from(pixel).slice(0, 3);
                material.dispose(false, true);
                plane.dispose();
            }
            scene.dispose();
            return readings;
        },
        { cases, lightIntensity: LightIntensity, readyTimeoutMs: ReadyTimeoutMs }
    );
    test.skip(result === null, "Rendering to float textures is not supported");
    return result!;
}

/**
 * A unit vector from its components along the projected view (x) and the normal (z), with y = 0.
 * @param x the component along the projected view; negative is away from the camera
 * @param z the cosine of the angle to the normal
 * @returns the direction
 */
function inViewPlane(x: number, z: number): [number, number, number] {
    const length = Math.hypot(x, z);
    return [x / length, 0, z / length];
}

// The fuzz lobe alone: a black base without specular under a full white fuzz layer.
const FuzzOnly: MaterialInputs = { baseColor: [0, 0, 0], specularWeight: 0, fuzzWeight: 1, fuzzColor: [1, 1, 1] };

// A gray Lambert base without specular, for the light the fuzz takes from the layers below.
const GrayBase: MaterialInputs = { baseColor: [0.5, 0.5, 0.5], specularWeight: 0 };

/**
 * Registers the OpenPBR fuzz tests.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRFuzzSheenTests(engineName: "webgl2" | "webgpu") {
    test.beforeEach(async ({ page }) => {
        await preparePageAsync(page, engineName);
    });

    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`OpenPBR fuzz under a directional light is the Zeltner sheen lobe weighted by its albedo (${engineName})`, async ({ page }) => {
        // The model the expectations come from must be a normalized lobe.
        for (const [ndotV, roughness] of [
            [0.1, 0.3],
            [0.5, 0.5],
            [0.9, 1],
        ]) {
            expect(Math.abs(integrateSheenLobe(ndotV, roughness) - 1), `LTC integral at N.V ${ndotV}, roughness ${roughness}`).toBeLessThan(2e-3);
        }

        const lobeCases: { name: string; ndotV: number; roughness: number; light: [number, number, number] }[] = [
            { name: "head-on", ndotV: 1, roughness: 0.5, light: inViewPlane(1, 1) },
            { name: "light from the camera", ndotV: 0.5, roughness: 0.3, light: inViewPlane(Math.sqrt(0.75), 0.5) },
            // Across the view plane: a lobe drawn in another tangent frame than the view's gives a different value here.
            { name: "light from the side", ndotV: 0.5, roughness: 0.5, light: [0, Math.sqrt(0.75), 0.5] },
            // A grazing light from behind the plane, as seen from the camera, where sheen is brightest.
            { name: "grazing light from behind", ndotV: 0.3, roughness: 0.5, light: inViewPlane(-Math.sqrt(1 - 0.2 * 0.2), 0.2) },
            { name: "rough", ndotV: 0.7, roughness: 1, light: inViewPlane(-0.5, Math.sqrt(0.75)) },
        ];
        const offsetLight = inViewPlane(-1, 1);
        const readings = await renderFuzzCasesAsync(page, [
            // Positive control for the light's units: a white Lambert base reads N.L.
            { name: "lambert", ndotV: 0.5, light: offsetLight, inputs: { baseColor: [1, 1, 1], specularWeight: 0 } },
            ...lobeCases.map(({ name, ndotV, roughness, light }) => ({ name, ndotV, light, inputs: { ...FuzzOnly, fuzzRoughness: roughness } })),
            { name: "over gray", ndotV: 0.5, light: offsetLight, inputs: { ...GrayBase, fuzzWeight: 1, fuzzColor: [1, 1, 1], fuzzRoughness: 0.5 } },
            // The fuzz color tints the lobe but not the share of the base it hides, and the weight scales both.
            { name: "colored half weight", ndotV: 0.5, light: offsetLight, inputs: { ...GrayBase, fuzzWeight: 0.5, fuzzColor: [0.2, 0.6, 1], fuzzRoughness: 0.5 } },
            // The direct fuzz lobe does not depend on the textures.
            { name: "textures disabled", ndotV: 0.3, light: lobeCases[3].light, inputs: { ...FuzzOnly, fuzzRoughness: 0.5 }, texturesDisabled: true },
            {
                name: "reflection textures disabled",
                ndotV: 0.3,
                light: lobeCases[3].light,
                inputs: { ...FuzzOnly, fuzzRoughness: 0.5 },
                reflectionTexturesDisabled: true,
            },
        ]);
        const message = JSON.stringify(readings);
        const close = (actual: number, expected: number, what: string) =>
            expect(Math.abs(actual - expected), `${what}: expected ${expected}, got ${actual}; ${message}`).toBeLessThan(0.01 * expected + 1e-4);

        const offsetNdotL = offsetLight[2];
        for (let channel = 0; channel < 3; channel++) {
            close(readings["lambert"][channel], offsetNdotL, `lambert channel ${channel}`);
        }
        for (const { name, ndotV, roughness, light } of lobeCases) {
            const expected = LightIntensity * sheenAlbedo(ndotV, roughness) * sheenLobe(light, ndotV, roughness);
            // Every lobe case is lit well enough to tell the lobe from black.
            expect(expected, name).toBeGreaterThan(0.01);
            for (let channel = 0; channel < 3; channel++) {
                close(readings[name][channel], expected, `${name} channel ${channel}`);
            }
        }
        close(readings["textures disabled"][0], readings["grazing light from behind"][0], "textures disabled");
        close(readings["reflection textures disabled"][0], readings["grazing light from behind"][0], "reflection textures disabled");

        const albedo = sheenAlbedo(0.5, 0.5);
        const lobe = LightIntensity * sheenLobe(offsetLight, 0.5, 0.5);
        const base = 0.5 * offsetNdotL;
        const fuzzColor = [0.2, 0.6, 1];
        for (let channel = 0; channel < 3; channel++) {
            close(readings["over gray"][channel], base * (1 - albedo) + albedo * lobe, `over gray channel ${channel}`);
            close(readings["colored half weight"][channel], base * (1 - 0.5 * albedo) + 0.5 * albedo * fuzzColor[channel] * lobe, `colored half weight channel ${channel}`);
        }
    });

    test(`OpenPBR fuzz in a uniform environment reflects its directional albedo (${engineName})`, async ({ page }) => {
        const albedoCases: { name: string; ndotV: number; roughness: number }[] = [
            { name: "head-on, roughness 0.5", ndotV: 1, roughness: 0.5 },
            { name: "grazing, roughness 0.3", ndotV: 0.2, roughness: 0.3 },
            { name: "oblique, roughness 0.5", ndotV: 0.5, roughness: 0.5 },
            { name: "grazing, roughness 1", ndotV: 0.2, roughness: 1 },
        ];
        const readings = await renderFuzzCasesAsync(page, [
            // Positive control for the environment's irradiance: a white Lambert base reads the radiance, 1.
            { name: "lambert", ndotV: 0.5, inputs: { baseColor: [1, 1, 1], specularWeight: 0 } },
            ...albedoCases.map(({ name, ndotV, roughness }) => ({ name, ndotV, inputs: { ...FuzzOnly, fuzzRoughness: roughness } })),
            { name: "over gray", ndotV: 0.5, inputs: { ...GrayBase, fuzzWeight: 1, fuzzColor: [1, 1, 1], fuzzRoughness: 0.3 } },
        ]);
        const message = JSON.stringify(readings);
        const close = (actual: number, expected: number, what: string) =>
            expect(Math.abs(actual - expected), `${what}: expected ${expected}, got ${actual}; ${message}`).toBeLessThan(0.02 * expected + 1e-3);

        for (let channel = 0; channel < 3; channel++) {
            close(readings["lambert"][channel], 1, `lambert channel ${channel}`);
        }
        for (const { name, ndotV, roughness } of albedoCases) {
            const expected = sheenAlbedo(ndotV, roughness);
            // Well above the tolerance, so that a fuzz that reflects nothing fails.
            expect(expected, name).toBeGreaterThan(0.02);
            for (let channel = 0; channel < 3; channel++) {
                close(readings[name][channel], expected, `${name} channel ${channel}`);
            }
        }
        // The fuzz reflects its albedo and passes the rest of the light to the base below.
        const albedo = sheenAlbedo(0.5, 0.3);
        for (let channel = 0; channel < 3; channel++) {
            close(readings["over gray"][channel], 0.5 * (1 - albedo) + albedo, `over gray channel ${channel}`);
        }
    });

    test(`OpenPBR fuzz turns its normal toward the viewer and needs no tangent frame (${engineName})`, async ({ page }) => {
        // A shading normal tilted 45 degrees away from a camera at N.V = 0.5 faces away from it: N.V = cos(105 deg).
        const tilted: [number, number, number] = [-Math.SQRT1_2, 0, -Math.SQRT1_2];
        const view = [Math.sqrt(0.75), 0, -0.5];
        const facing = tilted.map((value) => -value);
        const facingNdotV = facing[0] * view[0] + facing[2] * view[2];
        // A grazing light from behind the view, as the normal turned toward the viewer sees it: N.L = 0.2 for that normal,
        // and the light is behind the tilted normal.
        const across = view.map((value, i) => value - facing[i] * facingNdotV);
        const acrossLength = Math.hypot(across[0], across[1], across[2]);
        const grazing = across.map((value, i) => -Math.sqrt(1 - 0.2 * 0.2) * (value / acrossLength) + 0.2 * facing[i]) as [number, number, number];
        // Head-on, a light 84 degrees off the normal.
        const headOnLight: [number, number, number] = [Math.sqrt(1 - 0.1 * 0.1), 0, -0.1];
        const sideLight: [number, number, number] = [0, Math.sqrt(1 - 0.1 * 0.1), -0.1];
        const readings = await renderFuzzCasesAsync(page, [
            // Positive control: the normal map applies. A white Lambert base lit along the tilted normal reads 1, where the
            // plane's own normal would read cos(45 deg).
            { name: "lambert, tilted normal", ndotV: 0.5, shadingNormal: tilted, worldLight: tilted, inputs: { baseColor: [1, 1, 1], specularWeight: 0 } },
            { name: "tilted away, light in front", ndotV: 0.5, shadingNormal: tilted, worldLight: grazing, inputs: { ...FuzzOnly, fuzzRoughness: 0.5 } },
            // Behind the normal that faces the viewer, the fuzz is not lit, though the light is in front of the tilted normal.
            { name: "tilted away, light behind", ndotV: 0.5, shadingNormal: tilted, worldLight: tilted, inputs: { ...FuzzOnly, fuzzRoughness: 0.5 } },
            // Without texture coordinates or tangents, there is no tangent frame. Head-on, the view gives no direction either.
            { name: "head-on without UVs", ndotV: 1, withoutUVs: true, worldLight: headOnLight, inputs: { ...FuzzOnly, fuzzRoughness: 1 } },
            { name: "head-on without UVs, side light", ndotV: 1, withoutUVs: true, worldLight: sideLight, inputs: { ...FuzzOnly, fuzzRoughness: 1 } },
        ]);
        const message = JSON.stringify(readings);
        const close = (actual: number, expected: number, what: string) =>
            expect(Math.abs(actual - expected), `${what}: expected ${expected}, got ${actual}; ${message}`).toBeLessThan(0.01 * expected + 1e-4);

        const expected: Record<string, number> = {
            "lambert, tilted normal": 1,
            "tilted away, light in front": worldSheen(0.5, tilted, grazing, 0.5),
            "tilted away, light behind": 0,
            "head-on without UVs": worldSheen(1, [0, 0, -1], headOnLight, 1),
            "head-on without UVs, side light": worldSheen(1, [0, 0, -1], sideLight, 1),
        };
        expect(expected["tilted away, light in front"]).toBeGreaterThan(0.01);
        expect(expected["head-on without UVs"]).toBeGreaterThan(0.01);
        for (const [name, value] of Object.entries(expected)) {
            for (let channel = 0; channel < 3; channel++) {
                expect(Number.isFinite(readings[name][channel]), `${name} channel ${channel}: ${message}`).toBe(true);
                close(readings[name][channel], value, `${name} channel ${channel}`);
            }
        }
    });
}
