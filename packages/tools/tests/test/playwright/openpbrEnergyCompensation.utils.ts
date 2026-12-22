import { expect, type Page, test } from "@playwright/test";
import { evaluateDisposeEngine } from "@tools/test-tools";
import { prepareCoatAreaLightPageAsync } from "./openpbrCoatAreaLight.utils";

// How long each case may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 10000;

// Babylon's convertRoughnessToAverageSlope adds this to the squared roughness.
const MinimumVariance = 0.0005;

/**
 * MaterialX's analytic fit of the directional albedo of a GGX lobe with a white Fresnel (mx_ggx_dir_albedo_analytic), which
 * MaterialX compensates its lobes with, and which the shader takes for a lobe far from the roughness it looked up.
 * @param NdotV the cosine of the view angle
 * @param alpha the GGX alpha, the squared roughness
 * @returns the fraction of the light that the lobe reflects
 */
function analyticAlbedo(NdotV: number, alpha: number): number {
    const [x, y] = [NdotV, alpha];
    const terms = [1, x, y, x * y, x * x, y * y, x * x * y, x * y * y, x * x * y * y];
    const coefficients = [
        [0.1003, 0.9345, 1.0, 1.0],
        [-0.6303, -2.323, -1.765, 0.2281],
        [9.748, 2.229, 8.263, 15.94],
        [-2.038, -3.748, 11.53, -55.83],
        [29.34, 1.424, 28.96, 13.08],
        [-8.245, -0.7684, -7.507, 41.26],
        [-26.44, 1.436, -36.11, 54.9],
        [19.99, 0.2913, 15.86, 300.2],
        [-5.448, 0.6286, 33.37, -285.1],
    ];
    const r = [0, 1, 2, 3].map((k) => terms.reduce((sum, term, i) => sum + coefficients[i][k] * term, 0));
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return clamp(r[0] / r[2]) + clamp(r[1] / r[3]);
}

/**
 * The single-scattering directional albedo Ess of the GGX lobe that Babylon evaluates (GGX distribution, height-correlated
 * Smith visibility, white Fresnel), by numerical integration over the half vectors.
 * @param NdotV the cosine of the view angle
 * @param alpha the GGX alpha, the squared roughness
 * @returns the fraction of the light that the lobe reflects
 */
function directionalAlbedo(NdotV: number, alpha: number): number {
    const a2 = alpha * alpha;
    const viewX = Math.sqrt(Math.max(0, 1 - NdotV * NdotV));
    const thetaSteps = 3000;
    const phiSteps = 360;
    const thetaStep = Math.PI / 2 / thetaSteps;
    const phiStep = (2 * Math.PI) / phiSteps;
    let sum = 0;
    for (let i = 0; i < thetaSteps; i++) {
        const theta = (i + 0.5) * thetaStep;
        const NdotH = Math.cos(theta);
        const sinTheta = Math.sin(theta);
        const distribution = a2 / (Math.PI * (NdotH * NdotH * (a2 - 1) + 1) ** 2);
        for (let j = 0; j < phiSteps; j++) {
            const VdotH = viewX * sinTheta * Math.cos((j + 0.5) * phiStep) + NdotV * NdotH;
            // L is V reflected about H.
            const NdotL = 2 * VdotH * NdotH - NdotV;
            if (VdotH <= 0 || NdotL <= 0) {
                continue;
            }
            const visibility = 0.5 / (NdotL * Math.sqrt(NdotV * NdotV * (1 - a2) + a2) + NdotV * Math.sqrt(NdotL * NdotL * (1 - a2) + a2));
            // 4 V.H is the Jacobian from half vectors to light directions.
            sum += distribution * visibility * NdotL * 4 * VdotH * sinTheta * thetaStep * phiStep;
        }
    }
    return sum;
}

/**
 * The single-scattering GGX lobe that Babylon evaluates for a directional light mirrored about the normal (N.H = 1), so that
 * N.L = N.V = V.H, with a unit light.
 * @param fresnel the Fresnel of the lobe at V.H
 * @param roughness the roughness of the lobe drawn
 * @param NdotV the cosine of the view angle
 * @returns the reflected radiance
 */
function singleScatteringLobe(fresnel: number, roughness: number, NdotV: number): number {
    const alpha = roughness * roughness + MinimumVariance;
    const a2 = alpha * alpha;
    const distribution = 1 / (Math.PI * a2);
    const visibility = 0.5 / (2 * NdotV * Math.sqrt(NdotV * NdotV * (1 - a2) + a2));
    return fresnel * distribution * visibility * NdotV;
}

/**
 * Opens an empty page with the given engine and collects the console and page errors. The page serves a local blue noise
 * texture and the deterministic LTC table of the area light tests.
 * @param page the Playwright page
 * @param engineName the engine to create ("webgl2" or "webgpu")
 * @returns the errors reported so far and from now on
 */
async function setUpPageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<string[]> {
    // Shader compilation failures and WebGPU validation errors are reported on the console.
    const errors: string[] = [];
    page.on("console", (message) => {
        if (message.type() === "error") {
            errors.push(message.text());
        }
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await prepareCoatAreaLightPageAsync(page, engineName);
    return errors;
}

interface ICase {
    name: string;
    lobe: "metal" | "dielectric" | "coat" | "thin film";
    roughness: number;
    // The Fresnel of the lobe at normal incidence, or null to take it from the uncompensated render.
    fresnel: number | null;
    // Whether a uniform environment also lights the plane.
    environment?: boolean;
    // The angle between the view and the normal, in degrees, with the light mirrored about the normal. Defaults to 0.
    viewAngle?: number;
    // The radius of the directional light, which broadens the lobes by as much roughness. Defaults to the light's own.
    lightRadius?: number;
    // The anisotropy of the lobe. Defaults to 0, an isotropic lobe.
    anisotropy?: number;
    // Whether to expect MaterialX's analytic albedo rather than the integrated one, where the two differ by more than the
    // tolerance.
    analyticAlbedo?: boolean;
}

/**
 * The perceptual roughness of the isotropic lobe with the average slope, sqrt(alphaT * alphaB), of an anisotropic OpenPBR lobe.
 * Seen head-on, the two lobes reflect the same, and the compensation takes the isotropic lobe's albedo, as MaterialX does.
 * @param roughness the perceptual roughness of the anisotropic lobe
 * @param anisotropy its anisotropy
 * @returns the perceptual roughness of the isotropic lobe
 */
function averageRoughness(roughness: number, anisotropy: number): number {
    // OpenPBR's anisotropic roughness, with Babylon's minimum variance, as the shader computes it.
    const alpha = roughness * roughness + MinimumVariance;
    const alphaT = Math.max(alpha * Math.sqrt(2 / (1 + (1 - anisotropy) ** 2)), MinimumVariance);
    const alphaB = Math.max(alphaT * (1 - anisotropy), MinimumVariance);
    return Math.sqrt(Math.sqrt(alphaT * alphaB));
}

const Cases: ICase[] = [
    { name: "rough white metal", lobe: "metal", roughness: 0.7, fresnel: 1 },
    { name: "rough gray metal", lobe: "metal", roughness: 0.7, fresnel: 0.5 },
    // A specular IOR of 3 has F0 = 0.25, large enough for the compensation of the dielectric lobe to show.
    { name: "rough dielectric", lobe: "dielectric", roughness: 0.7, fresnel: 0.25 },
    { name: "rough coat", lobe: "coat", roughness: 0.7, fresnel: 0.25 },
    // Where V.H differs from N.H, the coat's Fresnel and its compensation must follow V.H.
    { name: "rough coat seen at 60 degrees, with the light mirrored", lobe: "coat", roughness: 0.7, fresnel: 0.25, viewAngle: 60 },
    // A light's radius broadens the lobes, which must be compensated as the broader lobe they draw.
    { name: "white metal broadened from 0.3 to 0.7 by the light's radius", lobe: "metal", roughness: 0.3, fresnel: 1, lightRadius: 0.4 },
    { name: "coat broadened from 0.3 to 0.7 by the light's radius", lobe: "coat", roughness: 0.3, fresnel: 0.25, lightRadius: 0.4 },
    // At grazing angles the analytic albedo the broadening relies on is least accurate, and must not undo the compensation.
    {
        name: "white metal seen with N.V = 0.1, broadened from 0.05 to 0.2 by the light's radius",
        lobe: "metal",
        roughness: 0.05,
        fresnel: 1,
        viewAngle: (Math.acos(0.1) * 180) / Math.PI,
        lightRadius: 0.15,
    },
    // A substrate IOR of 1 reflects nothing, so only the thin film's Fresnel can drive the compensation.
    { name: "rough thin film on a substrate of IOR 1", lobe: "thin film", roughness: 0.7, fresnel: null },
    // The environment lighting must also stop reading the lookup table when textures are disabled.
    { name: "rough white metal with an environment", lobe: "metal", roughness: 0.7, fresnel: 1, environment: true },
    // Anisotropic lobes are compensated as the isotropic lobe of their average slope. At anisotropy 0.9 that lobe is much
    // smoother than the material's roughness, so compensating for the material's roughness would overshoot by about 30%.
    { name: "rough white metal with anisotropy 0.9", lobe: "metal", roughness: 0.7, fresnel: 1, anisotropy: 0.9 },
    { name: "rough dielectric with anisotropy 0.5", lobe: "dielectric", roughness: 0.7, fresnel: 0.25, anisotropy: 0.5 },
    { name: "rough coat with anisotropy 0.5", lobe: "coat", roughness: 0.7, fresnel: 0.25, anisotropy: 0.5 },
    // Near grazing angles the lookup must hand over to the analytic albedo of the narrower average-slope lobe, as it does for
    // a lobe the light broadens: the table's albedo scaled by the ratio of the two analytic albedos overshoots by 4% here.
    // MaterialX compensates with that analytic albedo, which is 3% below the integrated one at this angle.
    {
        name: "white metal of roughness 0.27 with anisotropy 0.95 seen with N.V = 0.1",
        lobe: "metal",
        roughness: 0.27,
        fresnel: 1,
        anisotropy: 0.95,
        viewAngle: (Math.acos(0.1) * 180) / Math.PI,
        analyticAlbedo: true,
    },
    // Positive control: a smooth lobe loses almost no energy, so the compensation leaves it alone.
    { name: "smooth white metal", lobe: "metal", roughness: 0.15, fresnel: 1 },
];

/**
 * Renders OpenPBR planes lit by a directional light mirrored about the normal toward the camera, and checks that each GGX lobe
 * (metal, dielectric specular and coat) gets the multiple-scattering energy compensation that MaterialX applies: the
 * single-scattering lobe scaled by 1 + F (1 - Ess) / Ess. With the light mirrored, N.H = 1, and the single-scattering lobe is
 * known in closed form (F / (4 pi alpha^2) times the light's illuminance head-on). Each case is rendered again with reflection
 * textures disabled (MaterialFlags.ReflectionTextureEnabled), which drops the BRDF lookup table, or for an anisotropic lobe
 * without the material's table, since disabled reflection textures also turn anisotropy off: the material must then render
 * the single-scattering lobe. Seen head-on, an anisotropic lobe reflects as the isotropic lobe of its average slope; at
 * other angles only its compensation is checked, against that lobe's albedo.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBREnergyCompensationTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR compensates the energy that rough GGX lobes lose to multiple scattering (${engineName})`, async ({ page }) => {
        const errors = await setUpPageAsync(page, engineName);

        try {
            const results = await page.evaluate(
                async ({ cases, readyTimeoutMs }) => {
                    const BABYLON = window.BABYLON;
                    // The narrow lobe of the control far exceeds 1, so the result is read from a float target.
                    if (!window.engine!.getCaps().textureFloatRender) {
                        return { unsupported: "Requires float render targets" };
                    }
                    const scene = new BABYLON.Scene(window.engine!);
                    // Not black, so a plane that isn't drawn can't pass for a dark lobe.
                    scene.clearColor = new BABYLON.Color4(0.3, 0.2, 0.1, 1);
                    // Write linear values: image processing is left to a post process that this render target doesn't run.
                    scene.imageProcessingConfiguration.applyByPostProcess = true;
                    // The narrow lobe of the control is far above the default [0, 30] output clamp.
                    scene.imageProcessingConfiguration.skipFinalColorClamp = true;
                    // A distant orthographic camera, so the view direction at the center pixel is the case's to within 1e-3 rad,
                    // well inside the narrowest lobe.
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -100), scene);
                    camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA;
                    camera.orthoLeft = -1;
                    camera.orthoRight = 1;
                    camera.orthoTop = 1;
                    camera.orthoBottom = -1;
                    camera.minZ = 1;
                    camera.maxZ = 200;
                    const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                    const defaultLightRadius = light.radius;
                    // The plane faces -Z, toward the camera. It is large enough to fill the view at N.V = 0.1.
                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 24 }, scene);

                    // Odd, so that the center pixel sees the center of the plane, where the view and the light are exact even at
                    // a grazing angle.
                    const size = 17;
                    const target = new BABYLON.RenderTargetTexture("target", size, scene, false, true, BABYLON.Constants.TEXTURETYPE_FLOAT);
                    target.activeCamera = camera;
                    target.renderList = [plane];

                    const environmentSize = 4;
                    const face = new Float32Array(environmentSize * environmentSize * 4).fill(1);
                    const uniformEnvironment = new BABYLON.RawCubeTexture(
                        scene,
                        [face, face, face, face, face, face],
                        environmentSize,
                        BABYLON.Constants.TEXTUREFORMAT_RGBA,
                        BABYLON.Constants.TEXTURETYPE_FLOAT,
                        false,
                        false,
                        BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                    );

                    const renderCenter = async (name: string, material: InstanceType<typeof BABYLON.OpenPBRMaterial>) => {
                        const deadline = performance.now() + readyTimeoutMs;
                        while (!target.isReadyForRendering() || !scene.isReady()) {
                            if (performance.now() > deadline) {
                                throw new Error(`The "${name}" case did not become ready within ${readyTimeoutMs} ms`);
                            }
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        target.render();
                        const pixel = new Float32Array(4);
                        // A failed read leaves the buffer zeroed.
                        if (!(await target.readPixels(0, 0, pixel, true, false, (size - 1) / 2, (size - 1) / 2, 1, 1))) {
                            throw new Error(`The "${name}" case could not read its pixel`);
                        }
                        return { value: Array.from(pixel.slice(0, 3)), defines: material.getEffect()?.defines ?? "" };
                    };

                    const results: { name: string; value: number[]; defines: string; uncompensated: number[]; uncompensatedDefines: string }[] = [];
                    for (const { name, lobe, roughness, fresnel, environment, viewAngle, lightRadius, anisotropy } of cases) {
                        scene.environmentTexture = environment ? uniformEnvironment : null;
                        // The camera looks at the plane from the case's angle, and the light travels the mirrored direction, so
                        // the plane reflects it to the camera through microfacets along the normal. Head-on by default.
                        const angle = ((viewAngle ?? 0) * Math.PI) / 180;
                        camera.position.set(100 * Math.sin(angle), 0, -100 * Math.cos(angle));
                        camera.setTarget(BABYLON.Vector3.Zero());
                        light.direction = new BABYLON.Vector3(Math.sin(angle), 0, Math.cos(angle));
                        // Physical light falloff, OpenPBR's default, adds radius / distance to the roughness, with a distance of 1
                        // for a directional light of unit direction.
                        light.radius = lightRadius ?? defaultLightRadius;
                        const material = new BABYLON.OpenPBRMaterial(name, scene);
                        // Render with the shader the current inputs require, not the previous one while it compiles.
                        material.allowShaderHotSwapping = false;
                        if (lobe === "metal") {
                            material.baseMetalness = 1;
                            // A white edge tint makes the F82 Fresnel a plain Schlick curve starting at the base color.
                            const reflectance = fresnel ?? 1;
                            material.baseColor = new BABYLON.Color3(reflectance, reflectance, reflectance);
                            material.specularColor = new BABYLON.Color3(1, 1, 1);
                            material.specularRoughness = roughness;
                            material.specularRoughnessAnisotropy = anisotropy ?? 0;
                        } else if (lobe === "dielectric") {
                            // A black base leaves only the specular lobe.
                            material.baseColor = new BABYLON.Color3(0, 0, 0);
                            material.specularIor = 3;
                            material.specularRoughness = roughness;
                            material.specularRoughnessAnisotropy = anisotropy ?? 0;
                        } else if (lobe === "thin film") {
                            material.baseColor = new BABYLON.Color3(0, 0, 0);
                            material.specularIor = 1;
                            material.specularRoughness = roughness;
                            material.thinFilmWeight = 1;
                            material.thinFilmIor = 1.5;
                            // Near a quarter wave for green, where the film reflects the most.
                            material.thinFilmThickness = 0.09;
                        } else {
                            // A black base without specular leaves only the coat lobe.
                            material.baseColor = new BABYLON.Color3(0, 0, 0);
                            material.specularWeight = 0;
                            material.coatWeight = 1;
                            material.coatIor = 3;
                            material.coatRoughness = roughness;
                            material.coatRoughnessAnisotropy = anisotropy ?? 0;
                        }
                        plane.material = material;

                        const compensated = await renderCenter(name, material);
                        // The same material without the lookup table. Disabled reflection textures also turn anisotropy off, so
                        // an anisotropic material drops its own table instead.
                        let uncompensated;
                        if (anisotropy) {
                            material.environmentBRDFTexture = null;
                            uncompensated = await renderCenter(name, material);
                        } else {
                            BABYLON.MaterialFlags.ReflectionTextureEnabled = false;
                            try {
                                uncompensated = await renderCenter(name, material);
                            } finally {
                                BABYLON.MaterialFlags.ReflectionTextureEnabled = true;
                            }
                        }
                        results.push({
                            name,
                            ...compensated,
                            uncompensated: uncompensated.value,
                            uncompensatedDefines: uncompensated.defines,
                        });
                        material.dispose();
                    }
                    scene.dispose();
                    return { results };
                },
                { cases: Cases, readyTimeoutMs: ReadyTimeoutMs }
            );
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            expect(errors).toEqual([]);
            const hasDefine = (defines: string, define: string) => defines.split("\n").includes(`#define ${define}`);
            for (const [index, { name, value, defines, uncompensated, uncompensatedDefines }] of results.results.entries()) {
                const { lobe, roughness, fresnel, environment, viewAngle, lightRadius, anisotropy, analyticAlbedo: expectsAnalyticAlbedo } = Cases[index];
                // The compensation needs the BRDF lookup table, which OpenPBR binds even without an environment.
                expect(hasDefine(defines, "MS_BRDF_ENERGY_CONSERVATION"), name).toBe(true);
                expect(hasDefine(defines, "ENVIRONMENTBRDF"), name).toBe(true);
                expect(hasDefine(defines, "REFLECTION"), name).toBe(!!environment);
                // Without reflection textures or without its own table, neither the table nor the environment.
                expect(hasDefine(uncompensatedDefines, "ENVIRONMENTBRDF"), name).toBe(false);
                expect(hasDefine(uncompensatedDefines, "REFLECTION"), name).toBe(false);

                // An anisotropic lobe takes the anisotropic shader path, with and without the table.
                expect(hasDefine(defines, lobe === "coat" ? "ANISOTROPIC_COAT" : "ANISOTROPIC_BASE"), name).toBe(!!anisotropy);
                expect(hasDefine(uncompensatedDefines, lobe === "coat" ? "ANISOTROPIC_COAT" : "ANISOTROPIC_BASE"), name).toBe(!!anisotropy);
                // The lobe drawn, broadened by the light's radius, as the isotropic lobe of its average slope if anisotropic.
                const broadenedRoughness = Math.min(1, roughness + (lightRadius ?? 0));
                const drawnRoughness = anisotropy ? averageRoughness(broadenedRoughness, anisotropy) : broadenedRoughness;
                // N.V = N.L = V.H
                const cosine = Math.cos(((viewAngle ?? 0) * Math.PI) / 180);
                const albedo = expectsAnalyticAlbedo ? analyticAlbedo(cosine, drawnRoughness * drawnRoughness) : directionalAlbedo(cosine, drawnRoughness * drawnRoughness);
                for (let channel = 0; channel < 3; channel++) {
                    // Schlick's Fresnel at V.H, with F90 = 1. The Fresnel of a thin film is read back from the single-scattering lobe.
                    const channelFresnel =
                        fresnel === null ? uncompensated[channel] / singleScatteringLobe(1, drawnRoughness, cosine) : fresnel + (1 - fresnel) * (1 - cosine) ** 5;
                    const singleScattering = singleScatteringLobe(channelFresnel, drawnRoughness, cosine);
                    const factor = 1 + (channelFresnel * (1 - albedo)) / albedo;
                    const message = `${name}, channel ${channel}: read ${JSON.stringify(value)}, without the table ${JSON.stringify(uncompensated)}, F ${channelFresnel.toFixed(4)}, Ess ${albedo.toFixed(4)}, expected factor ${factor.toFixed(4)}`;
                    // Without the table, the single-scattering lobe alone, with no environment light. Only head-on does an
                    // anisotropic lobe reflect as the isotropic lobe of its average slope.
                    if (!anisotropy || !viewAngle) {
                        expect(Math.abs(uncompensated[channel] - singleScattering), message).toBeLessThanOrEqual(0.02 * singleScattering);
                    }
                    if (environment) {
                        // The environment adds light that this test doesn't predict.
                        expect(value[channel], message).toBeGreaterThan(uncompensated[channel] * factor);
                    } else {
                        // The compensation is the ratio of the two renders. 2% covers the 8-bit lookup table, and near grazing
                        // angles the analytic albedo of broadened lobes. The rough cases are compensated by 7% to 43%.
                        expect(Math.abs(value[channel] / uncompensated[channel] - factor), message).toBeLessThanOrEqual(0.02 * factor);
                    }
                }
                if (fresnel === null) {
                    // The film must reflect enough for the compensation to exceed the tolerance, or the case proves nothing.
                    expect(Math.max(...uncompensated) / singleScatteringLobe(1, drawnRoughness, cosine), name).toBeGreaterThan(0.1);
                }
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`OpenPBR attenuates the base under a thin film whether or not the lobe is compensated (${engineName})`, async ({ page }) => {
        const errors = await setUpPageAsync(page, engineName);
        try {
            const results = await page.evaluate(async (readyTimeoutMs) => {
                const BABYLON = window.BABYLON;
                if (!window.engine!.getCaps().textureFloatRender) {
                    return { unsupported: "Requires float render targets" };
                }
                const scene = new BABYLON.Scene(window.engine!);
                // Not black, so a plane that isn't drawn can't pass for a dark base.
                scene.clearColor = new BABYLON.Color4(0.3, 0.2, 0.1, 1);
                scene.imageProcessingConfiguration.applyByPostProcess = true;
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -100), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA;
                camera.orthoLeft = -1;
                camera.orthoRight = 1;
                camera.orthoTop = 1;
                camera.orthoBottom = -1;
                camera.minZ = 1;
                camera.maxZ = 200;
                // The light is 60 degrees off the normal and the view, so the center pixel sees the diffuse base, attenuated
                // by the Fresnel above it, and almost none of the specular lobe.
                new BABYLON.DirectionalLight("light", new BABYLON.Vector3(-Math.sin(Math.PI / 3), 0, Math.cos(Math.PI / 3)), scene);
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene, false, true, BABYLON.Constants.TEXTURETYPE_FLOAT);
                target.activeCamera = camera;
                target.renderList = [plane];

                const renderCenter = async (name: string) => {
                    const deadline = performance.now() + readyTimeoutMs;
                    while (!target.isReadyForRendering() || !scene.isReady()) {
                        if (performance.now() > deadline) {
                            throw new Error(`The "${name}" case did not become ready within ${readyTimeoutMs} ms`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Float32Array(4);
                    if (!(await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1))) {
                        throw new Error(`The "${name}" case could not read its pixel`);
                    }
                    return Array.from(pixel.slice(0, 3));
                };

                const results: Record<string, { compensated: number[]; uncompensated: number[]; defines: string }> = {};
                for (const thinFilmWeight of [1, 0]) {
                    const name = thinFilmWeight ? "thin film" : "no thin film";
                    const material = new BABYLON.OpenPBRMaterial(name, scene);
                    material.allowShaderHotSwapping = false;
                    material.baseColor = new BABYLON.Color3(0.8, 0.8, 0.8);
                    // A substrate of IOR 1 reflects nothing, so without a film the base is not attenuated at all.
                    material.specularIor = 1;
                    material.specularRoughness = 0.3;
                    material.thinFilmWeight = thinFilmWeight;
                    material.thinFilmIor = 1.5;
                    material.thinFilmThickness = 0.09;
                    plane.material = material;
                    const compensated = await renderCenter(name);
                    const defines = material.getEffect()?.defines ?? "";
                    // Without reflection textures, there is no lookup table and the lobe is not compensated.
                    BABYLON.MaterialFlags.ReflectionTextureEnabled = false;
                    let uncompensated;
                    try {
                        uncompensated = await renderCenter(name);
                    } finally {
                        BABYLON.MaterialFlags.ReflectionTextureEnabled = true;
                    }
                    results[name] = { compensated, uncompensated, defines };
                    material.dispose();
                }
                scene.dispose();
                return { results };
            }, ReadyTimeoutMs);
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            expect(errors).toEqual([]);
            const film = results.results["thin film"];
            const noFilm = results.results["no thin film"];
            const message = `with a film ${JSON.stringify([film.compensated, film.uncompensated])}, without ${JSON.stringify([noFilm.compensated, noFilm.uncompensated])}`;
            expect(film.defines.split("\n"), message).toEqual(expect.arrayContaining(["#define THIN_FILM", "#define ENVIRONMENTBRDF"]));
            for (let channel = 0; channel < 3; channel++) {
                // The base is drawn and lit: well above the clear color and the readback noise.
                expect(noFilm.uncompensated[channel], message).toBeGreaterThan(0.05);
                // The film reflects about 15% of the light, which the base must lose even without the compensation.
                expect(film.uncompensated[channel], message).toBeLessThan(0.95 * noFilm.uncompensated[channel]);
                // A lobe of roughness 0.3 is barely compensated, so the attenuated base must look the same either way.
                expect(Math.abs(film.compensated[channel] - film.uncompensated[channel]), message).toBeLessThanOrEqual(0.005 * film.uncompensated[channel]);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`OpenPBR binds the BRDF lookup table for every shader that reads it, whatever the texture toggles (${engineName})`, async ({ page }) => {
        const errors = await setUpPageAsync(page, engineName);
        try {
            const results = await page.evaluate(async (readyTimeoutMs) => {
                const BABYLON = window.BABYLON;
                if (!window.engine!.getCaps().textureFloatRender) {
                    return { unsupported: "Requires float render targets" };
                }
                const scene = new BABYLON.Scene(window.engine!);
                // Not black, so a frame that draws nothing can be told from one that draws.
                scene.clearColor = new BABYLON.Color4(0.3, 0.2, 0.1, 1);
                scene.imageProcessingConfiguration.applyByPostProcess = true;
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -100), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA;
                camera.orthoLeft = -1;
                camera.orthoRight = 1;
                camera.orthoTop = 1;
                camera.orthoBottom = -1;
                camera.minZ = 1;
                camera.maxZ = 200;
                new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene, false, true, BABYLON.Constants.TEXTURETYPE_FLOAT);
                target.activeCamera = camera;
                target.renderList = [plane];

                // A rough white metal, whose compensation is large. Shader hot swapping is left on, as by default.
                const material = new BABYLON.OpenPBRMaterial("hot swapped", scene);
                material.baseMetalness = 1;
                material.baseColor = new BABYLON.Color3(1, 1, 1);
                material.specularColor = new BABYLON.Color3(1, 1, 1);
                material.specularRoughness = 0.7;
                plane.material = material;

                // For each frame: the defines of the effect it draws with (null if it draws nothing), and whether the lookup
                // table was bound to that effect.
                let drawnDefines: string | null = null;
                let tableBound = false;
                material.onBindObservable.add(() => (drawnDefines = material.getEffect()?.defines ?? ""));
                const effectSetTexture = BABYLON.Effect.prototype.setTexture;
                BABYLON.Effect.prototype.setTexture = function (this: InstanceType<typeof BABYLON.Effect>, channel, texture) {
                    if (channel === "environmentBrdfSampler" && texture && this === material.getEffect()) {
                        tableBound = true;
                    }
                    effectSetTexture.call(this, channel, texture);
                };
                const renderFrameAsync = async () => {
                    drawnDefines = null;
                    tableBound = false;
                    // Renders what the material reports ready, as a frame does, without waiting for a shader to compile.
                    target.render();
                    const pixel = new Float32Array(4);
                    if (!(await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1))) {
                        throw new Error("Could not read the center pixel");
                    }
                    return { value: pixel[0], defines: drawnDefines as string | null, tableBound };
                };
                const deadline = performance.now() + readyTimeoutMs;
                const renderUntilAsync = async (lookupTable: boolean) => {
                    for (;;) {
                        const frame = await renderFrameAsync();
                        if (frame.defines !== null && frame.defines.split("\n").includes("#define ENVIRONMENTBRDF") === lookupTable) {
                            return frame;
                        }
                        if (performance.now() > deadline) {
                            throw new Error(`No shader ${lookupTable ? "with" : "without"} the lookup table drew within ${readyTimeoutMs} ms`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                };

                // Keeps every effect but the one drawing from being ready for a few frames, as a compilation in progress
                // does, so that shader hot swapping keeps the drawing effect whether the next one is cached or not.
                const effectIsReady = BABYLON.Effect.prototype.isReady;
                const renderHeldFramesAsync = async () => {
                    const drawing = material.getEffect();
                    BABYLON.Effect.prototype.isReady = function (this: InstanceType<typeof BABYLON.Effect>) {
                        return this === drawing && effectIsReady.call(this);
                    };
                    try {
                        const frames = [];
                        for (let frame = 0; frame < 3; frame++) {
                            frames.push(await renderFrameAsync());
                        }
                        return frames;
                    } finally {
                        BABYLON.Effect.prototype.isReady = effectIsReady;
                    }
                };

                try {
                    const enabled = await renderUntilAsync(true);
                    // Textures off: the lookup table is the material's own data and stays bound.
                    scene.texturesEnabled = false;
                    const texturesDisabled = await renderHeldFramesAsync();
                    // Reflection textures off as well: the defines drop the table, and while the shader without it compiles,
                    // shader hot swapping keeps drawing with the one that reads it, which must still get it.
                    BABYLON.MaterialFlags.ReflectionTextureEnabled = false;
                    const reflectionDisabling = await renderHeldFramesAsync();
                    const reflectionDisabled = await renderUntilAsync(false);
                    BABYLON.MaterialFlags.ReflectionTextureEnabled = true;
                    scene.texturesEnabled = true;
                    const reenabled = await renderUntilAsync(true);
                    // Without a table at all, nothing can be bound for the shader that reads it, so it must not keep drawing
                    // while its replacement compiles, and the replacement must draw without the table.
                    material.environmentBRDFTexture = null;
                    const tableRemoving = await renderHeldFramesAsync();
                    const tableRemoved = await renderUntilAsync(false);
                    return {
                        hotSwapping: material.allowShaderHotSwapping,
                        enabled,
                        texturesDisabled,
                        reflectionDisabling,
                        reflectionDisabled,
                        reenabled,
                        tableRemoving,
                        tableRemoved,
                    };
                } finally {
                    BABYLON.Effect.prototype.setTexture = effectSetTexture;
                    BABYLON.MaterialFlags.ReflectionTextureEnabled = true;
                    scene.dispose();
                }
            }, ReadyTimeoutMs);
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            expect(errors).toEqual([]);
            const message = JSON.stringify(results).replace(/"defines":"[^"]*"/g, (match) =>
                match.includes("#define ENVIRONMENTBRDF\\n") ? '"defines":"…ENVIRONMENTBRDF…"' : '"defines":"…"'
            );
            const readsLookupTable = (defines: string | null) => defines !== null && defines.split("\n").includes("#define ENVIRONMENTBRDF");
            expect(results.hotSwapping, message).toBe(true);
            // The compensated lobe of the rough white metal, and its single-scattering lobe F / (4 pi alpha^2) with F = 1.
            const alpha = 0.7 * 0.7 + MinimumVariance;
            const singleScattering = 1 / (4 * Math.PI * alpha * alpha);
            const compensated = singleScattering / directionalAlbedo(1, 0.7 * 0.7);
            const expectValue = (value: number, expected: number) => expect(Math.abs(value - expected), message).toBeLessThanOrEqual(0.02 * expected);
            // Every frame that draws with a shader that reads the table binds the table to it, and is compensated.
            for (const frame of [results.enabled, ...results.texturesDisabled, ...results.reflectionDisabling, results.reenabled]) {
                expect(readsLookupTable(frame.defines), message).toBe(true);
                expect(frame.tableBound, message).toBe(true);
                expectValue(frame.value, compensated);
            }
            // Once the shader without the table draws, the single-scattering lobe.
            for (const frame of [results.reflectionDisabled, results.tableRemoved]) {
                expect(readsLookupTable(frame.defines), message).toBe(false);
                expectValue(frame.value, singleScattering);
            }
            // With the table removed, the held frames draw nothing, which leaves the clear color.
            for (const frame of results.tableRemoving) {
                expect(frame.defines, message).toBeNull();
                expect(Math.abs(frame.value - 0.3), message).toBeLessThan(1e-3);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`OpenPBR compensates rough lobes under a rect area light and attenuates the base once (${engineName})`, async ({ page }) => {
        const errors = await setUpPageAsync(page, engineName);
        // Rough enough for a large compensation, with a dielectric and coat F0 of 0.25 (IOR 3) and a white metal.
        const roughness = 0.85;
        try {
            const results = await page.evaluate(
                async ({ roughness, readyTimeoutMs }) => {
                    const BABYLON = window.BABYLON;
                    if (!window.engine!.getCaps().textureFloatRender) {
                        return { unsupported: "Requires float render targets" };
                    }
                    const scene = new BABYLON.Scene(window.engine!);
                    // Not black, so a plane that isn't drawn can't pass for a dark lobe.
                    scene.clearColor = new BABYLON.Color4(0.3, 0.2, 0.1, 1);
                    scene.imageProcessingConfiguration.applyByPostProcess = true;
                    scene.imageProcessingConfiguration.skipFinalColorClamp = true;
                    // The scene of the coat area light tests, which the page's fixed LTC table lights deterministically: the light
                    // emits along -Z from between the camera and the plane, so the center of the plane mirrors it to the camera.
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 3), scene);
                    camera.setTarget(BABYLON.Vector3.Zero());
                    const light = new BABYLON.RectAreaLight("light", new BABYLON.Vector3(0, 0, 2), 1, 1, scene);
                    light.intensity = 3;
                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                    plane.rotation.y = Math.PI;
                    const size = 16;
                    const target = new BABYLON.RenderTargetTexture("target", size, scene, false, true, BABYLON.Constants.TEXTURETYPE_FLOAT);
                    target.activeCamera = camera;
                    target.renderList = [plane];

                    type Setup = (material: InstanceType<typeof BABYLON.OpenPBRMaterial>) => void;
                    const black = new BABYLON.Color3(0, 0, 0);
                    const white = new BABYLON.Color3(0.8, 0.8, 0.8);
                    const dielectric: Setup = (material) => {
                        material.specularIor = 3;
                        material.specularRoughness = roughness;
                    };
                    const coat: Setup = (material) => {
                        material.specularWeight = 0;
                        material.coatWeight = 1;
                        material.coatIor = 3;
                        material.coatRoughness = roughness;
                    };
                    const setups: Record<string, Setup> = {
                        metal: (material) => {
                            material.baseMetalness = 1;
                            material.baseColor = new BABYLON.Color3(1, 1, 1);
                            material.specularColor = new BABYLON.Color3(1, 1, 1);
                            material.specularRoughness = roughness;
                        },
                        // The lobe alone, over a black base.
                        dielectric: (material) => {
                            material.baseColor = black;
                            dielectric(material);
                        },
                        coat: (material) => {
                            material.baseColor = black;
                            coat(material);
                        },
                        // The lobe over a lit base.
                        "dielectric over the base": (material) => {
                            material.baseColor = white;
                            dielectric(material);
                        },
                        "coat over the base": (material) => {
                            material.baseColor = white;
                            coat(material);
                        },
                        // The base alone, without a specular lobe.
                        base: (material) => {
                            material.baseColor = white;
                            material.specularWeight = 0;
                        },
                    };

                    const results: Record<string, { value: number; defines: string }[]> = {};
                    try {
                        // With the BRDF lookup table, then without it.
                        for (const lookupTable of [true, false]) {
                            BABYLON.MaterialFlags.ReflectionTextureEnabled = lookupTable;
                            for (const [name, setup] of Object.entries(setups)) {
                                const material = new BABYLON.OpenPBRMaterial(name, scene);
                                material.allowShaderHotSwapping = false;
                                setup(material);
                                plane.material = material;
                                const deadline = performance.now() + readyTimeoutMs;
                                while (!target.isReadyForRendering() || !scene.isReady()) {
                                    if (performance.now() > deadline) {
                                        throw new Error(`The "${name}" case did not become ready within ${readyTimeoutMs} ms`);
                                    }
                                    await new Promise((resolve) => setTimeout(resolve, 16));
                                }
                                target.render();
                                const pixel = new Float32Array(4);
                                if (!(await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1))) {
                                    throw new Error(`The "${name}" case could not read its pixel`);
                                }
                                // The planes are gray, so one channel is enough.
                                (results[name] ??= []).push({ value: pixel[0], defines: material.getEffect()?.defines ?? "" });
                                material.dispose();
                            }
                        }
                    } finally {
                        BABYLON.MaterialFlags.ReflectionTextureEnabled = true;
                    }
                    scene.dispose();
                    return { results };
                },
                { roughness, readyTimeoutMs: ReadyTimeoutMs }
            );
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            expect(errors).toEqual([]);
            const message = JSON.stringify(results.results);
            const hasDefine = (defines: string, define: string) => defines.split("\n").includes(`#define ${define}`);
            for (const [name, [withTable, withoutTable]] of Object.entries(results.results)) {
                // The area light path, with its specular lighting, and the lookup table only when reflection textures are enabled.
                for (const define of ["AREALIGHT0", "AREALIGHTUSED", "SPECULARTERM", "MS_BRDF_ENERGY_CONSERVATION"]) {
                    expect(hasDefine(withTable.defines, define), `${name}: ${define}`).toBe(true);
                    expect(hasDefine(withoutTable.defines, define), `${name}: ${define}`).toBe(true);
                }
                expect(hasDefine(withTable.defines, "ENVIRONMENTBRDF"), name).toBe(true);
                expect(hasDefine(withoutTable.defines, "ENVIRONMENTBRDF"), name).toBe(false);
                // Every plane is lit: well away from the clear color and from black.
                expect(withoutTable.value, `${name}: ${message}`).toBeGreaterThan(0.01);
            }
            const value = (name: string, lookupTable: boolean) => results.results[name][lookupTable ? 0 : 1].value;
            const expectClose = (name: string, actual: number, expected: number, tolerance: number) =>
                expect(Math.abs(actual - expected), `${name}: ${actual.toFixed(4)}, expected ${expected.toFixed(4)}, ${message}`).toBeLessThanOrEqual(tolerance * expected);

            // At the center, N.V is 1 to within 1e-3, so the LTC Fresnel is F0: 1 for the white metal and 0.25 for IOR 3. The
            // white metal's lobe grows by 1 / Ess, about 2.06 here. 3% covers the 8-bit lookup table at this roughness.
            const metalFactor = value("metal", true) / value("metal", false);
            expectClose("metal lobe", metalFactor, 1 / directionalAlbedo(1, roughness * roughness), 0.03);
            // The other lobes must use the same Ess, 1 / metalFactor: 1 + F (1 - Ess) / Ess = 1 + F (metalFactor - 1).
            const factor = (fresnel: number) => 1 + fresnel * (metalFactor - 1);
            expectClose("dielectric lobe", value("dielectric", true) / value("dielectric", false), factor(0.25), 0.01);
            expectClose("coat lobe", value("coat", true) / value("coat", false), factor(0.25), 0.01);

            // The base under the dielectric lobe, without the lobe's own light, loses the Fresnel (0.25) without the lookup
            // table, and the compensated Fresnel (about 0.32) with it. A missing correction leaves 0.75, and one applied twice
            // about 0.6.
            const base = value("base", false);
            expectClose("base without a specular lobe", value("base", true), base, 0.005);
            const dielectricBase = (lookupTable: boolean) => (value("dielectric over the base", lookupTable) - value("dielectric", lookupTable)) / base;
            expectClose("base under the uncompensated dielectric", dielectricBase(false), 1 - 0.25, 0.01);
            expectClose("base under the compensated dielectric", dielectricBase(true), 1 - 0.25 * factor(0.25), 0.01);

            // Under the coat, the base also goes through the coat's absorption, which the lookup table doesn't change, so
            // compare the two: (1 - 0.25 k) / (1 - 0.25).
            const coatBase = (lookupTable: boolean) => value("coat over the base", lookupTable) - value("coat", lookupTable);
            expect(coatBase(false) / base, `the coat attenuates the base: ${message}`).toBeLessThan(0.8);
            expectClose("base under the coat", coatBase(true) / coatBase(false), (1 - 0.25 * factor(0.25)) / (1 - 0.25), 0.01);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
