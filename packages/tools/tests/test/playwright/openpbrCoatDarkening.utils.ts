import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 10000;

// Size of the square render target the cases render to. It is odd, so the center pixel looks straight down the view axis.
const TargetSize = 17;

// A diffuse base with a different albedo in each channel, so the albedo-dependent darkening differs per channel.
const BaseColor: [number, number, number] = [0.8, 0.4, 0.1];

const CoatIor = 1.5;

// The cosine of the angle between the light and the normal when the light is offset from the mirror direction.
const OffsetNdotL = Math.SQRT1_2;

/**
 * The Fresnel-weighted hemispherical albedo of a dielectric interface, from the d'Eon (2021) fit the OpenPBR spec gives.
 * @param eta the IOR relative to the outside medium, in [1, 3]
 * @returns the albedo
 */
function fresnelAlbedo(eta: number): number {
    return Math.log((10893 * eta - 1438.2) / (-774.4 * eta * eta + 10212 * eta + 1));
}

/**
 * The coat darkening factor of the OpenPBR 1.1 spec (coat darkening section): Delta = (1 - K) / (1 - E_b * K).
 * @param baseAlbedo the albedo of the base at normal incidence, E_b
 * @param k the fraction of the light leaving the base that the coat returns to it
 * @returns the darkening factor
 */
function specCoatDarkening(baseAlbedo: number, k: number): number {
    return (1 - k) / (1 - baseAlbedo * k);
}

/**
 * The spec's internal reflection coefficient of a coat over a rough base: K_r = 1 - (1 - E_F(eta)) / eta^2.
 * @param eta the coat IOR relative to the outside medium
 * @returns K_r
 */
function roughBaseK(eta: number): number {
    return 1 - (1 - fresnelAlbedo(eta)) / (eta * eta);
}

/**
 * The multi-scatter albedo of a volume from its single-scatter albedo, with the fit the OpenPBR shader uses for its volumes.
 * @param singleScatterAlbedo the volume's single-scatter albedo
 * @returns the multi-scatter albedo
 */
function multiScatterAlbedo(singleScatterAlbedo: number): number {
    const s = Math.sqrt(1 - singleScatterAlbedo);
    return ((1 - s) * (1 - 0.139 * s)) / (1 + 1.17 * s);
}

/** OpenPBRMaterial properties to set, by name. Colors are linear RGB triplets. */
type MaterialInputs = Record<string, number | [number, number, number]>;

/**
 * One material, rendered after each stage of inputs is applied to it in turn.
 */
interface ICoatCase {
    /** Names the case in failure messages. */
    name: string;
    /** The inputs to apply before each render; every stage after the first changes the same material. */
    stages: MaterialInputs[];
}

/**
 * How the plane is seen and lit.
 */
interface ICoatSceneSetup {
    /** The cosine of the angle between the view direction and the plane's normal at the center pixel. */
    ndotV: number;
    /** Where the light comes from: 45 degrees off the normal away from the mirror direction, the mirror direction of the view, or behind the plane. */
    light: "offset" | "mirror" | "behind";
    /** The light's intensity. Defaults to pi, which makes a white Lambert base under a light along its normal read 1. */
    intensity?: number;
    /**
     * Uniform gray light for the transmission slab to refract, from either an environment whose irradiance is zero (so only
     * its refracted radiance reaches the base) or a background refraction texture with no environment.
     */
    refracted?: "environment" | "background";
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
 * Renders each case on an OpenPBR plane lit by a directional light, into a float target with linear
 * output, and reads the center pixel after each stage. Skips the test when the engine cannot render to float textures.
 * @param page a page prepared by preparePageAsync
 * @param setup how the plane is seen and lit
 * @param cases the materials to render
 * @returns the center pixel's linear RGB after each stage of each case, by case name
 */
async function renderCoatCasesAsync(page: Page, setup: ICoatSceneSetup, cases: ICoatCase[]): Promise<Record<string, number[][]>> {
    const result = await page.evaluate(
        async ({ setup, cases, offsetNdotL, readyTimeoutMs, size }) => {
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
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
            camera.setTarget(BABYLON.Vector3.Zero());
            // The plane faces -Z, toward the camera, then turns about Y until its normal makes the requested angle with the view.
            const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 2 }, scene);
            plane.rotation.y = Math.acos(setup.ndotV);
            const normal = BABYLON.Vector3.TransformNormal(new BABYLON.Vector3(0, 0, -1), plane.computeWorldMatrix(true)).normalize();
            const toCamera = new BABYLON.Vector3(0, 0, -1);
            const tangent = BABYLON.Vector3.Cross(normal, BABYLON.Vector3.Up()).normalize();
            let toLight: InstanceType<typeof BABYLON.Vector3>;
            if (setup.light === "mirror") {
                toLight = normal.scale(2 * BABYLON.Vector3.Dot(normal, toCamera)).subtract(toCamera);
            } else if (setup.light === "behind") {
                toLight = normal.scale(-Math.cos(Math.PI / 6)).add(tangent.scale(Math.sin(Math.PI / 6)));
            } else {
                toLight = normal.scale(offsetNdotL).add(tangent.scale(Math.sqrt(1 - offsetNdotL * offsetNdotL)));
            }
            const light = new BABYLON.DirectionalLight("light", toLight.normalize().negate(), scene);
            light.intensity = setup.intensity ?? Math.PI;

            // A 4x4 gray texture, the same in every texel, so every lookup reads the same light.
            const gray = () => new Uint8Array(4 * 4 * 4).fill(128);
            let backgroundTexture: InstanceType<typeof BABYLON.RawTexture> | null = null;
            if (setup.refracted === "environment") {
                const environment = new BABYLON.RawCubeTexture(scene, [gray(), gray(), gray(), gray(), gray(), gray()], 4);
                // No irradiance, so the scattered and diffuse environment light is zero and only refracted radiance remains.
                environment.sphericalPolynomial = new BABYLON.SphericalPolynomial();
                scene.environmentTexture = environment;
            } else if (setup.refracted === "background") {
                backgroundTexture = BABYLON.RawTexture.CreateRGBATexture(gray(), 4, 4, scene, false);
            }

            const target = new BABYLON.RenderTargetTexture("target", size, scene, false, true, BABYLON.Constants.TEXTURETYPE_FLOAT);
            target.activeCamera = camera;
            target.renderList = [plane];

            const readings: Record<string, number[][]> = {};
            for (const coatCase of cases) {
                const material = new BABYLON.OpenPBRMaterial(coatCase.name, scene);
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                material.backgroundRefractionTexture = backgroundTexture;
                plane.material = material;
                readings[coatCase.name] = [];
                for (const stage of coatCase.stages) {
                    for (const [name, value] of Object.entries(stage)) {
                        (material as unknown as Record<string, unknown>)[name] = Array.isArray(value) ? BABYLON.Color3.FromArray(value) : value;
                    }
                    // Each render is a new frame, so the material prepares its defines again.
                    scene.incrementRenderId();
                    const deadline = performance.now() + readyTimeoutMs;
                    while (!target.isReadyForRendering()) {
                        if (performance.now() > deadline) {
                            throw new Error(`The "${coatCase.name}" case did not become ready within ${readyTimeoutMs} ms`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Float32Array(4);
                    const read = await target.readPixels(0, 0, pixel, true, false, (size - 1) / 2, (size - 1) / 2, 1, 1);
                    if (!read) {
                        throw new Error(`The "${coatCase.name}" case could not be read back`);
                    }
                    // Every stage must draw the plane: the clear color showing means nothing was rendered.
                    if (Math.abs(pixel[0] - 0.9) < 1e-3 && Math.abs(pixel[1]) < 1e-3 && Math.abs(pixel[2] - 0.9) < 1e-3) {
                        throw new Error(`Stage ${readings[coatCase.name].length} of the "${coatCase.name}" case shows the clear color, so nothing was drawn`);
                    }
                    readings[coatCase.name].push(Array.from(pixel).slice(0, 3));
                }
                material.dispose();
            }
            scene.dispose();
            return readings;
        },
        { setup, cases, offsetNdotL: OffsetNdotL, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
    test.skip(result === null, "Rendering to float textures is not supported");
    return result!;
}

// A purely diffuse base under a full clear coat: no specular lobe of its own, and an albedo that equals the base color.
const CoatedDiffuse: MaterialInputs = { baseColor: BaseColor, specularWeight: 0, coatWeight: 1, coatIor: CoatIor, coatRoughness: 0.1 };

/**
 * Registers the OpenPBR coat darkening tests.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRCoatDarkeningTests(engineName: "webgl2" | "webgpu") {
    test.beforeEach(async ({ page }) => {
        await preparePageAsync(page, engineName);
    });

    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`OpenPBR coat darkening follows the base albedo as the spec defines (${engineName})`, async ({ page }) => {
        const readings = await renderCoatCasesAsync(page, { ndotV: 1, light: "offset" }, [
            { name: "uncoated", stages: [{ ...CoatedDiffuse, coatWeight: 0 }] },
            { name: "darkened", stages: [{ ...CoatedDiffuse, coatDarkening: 1 }] },
            { name: "undarkened", stages: [{ ...CoatedDiffuse, coatDarkening: 0 }] },
            // A black base leaves only the coat's own reflection, which both coated cases share.
            { name: "coatOnly", stages: [{ ...CoatedDiffuse, baseColor: [0, 0, 0] }] },
        ]);
        const [uncoated, darkened, undarkened, coatOnly] = ["uncoated", "darkened", "undarkened", "coatOnly"].map((name) => readings[name][0]);
        const message = JSON.stringify(readings);

        for (let channel = 0; channel < 3; channel++) {
            // Without a coat, the base is plain Lambert: albedo / pi * irradiance, with the light's intensity of pi.
            // This also fails when the plane is not drawn and the clear color shows.
            expect(uncoated[channel], `uncoated channel ${channel}: ${message}`).toBeCloseTo(BaseColor[channel] * OffsetNdotL, 3);
            // The coat's own reflection is small here, so the base dominates the coated cases.
            expect(coatOnly[channel], message).toBeLessThan(0.01);
        }

        // coat_darkening = 0 must leave no albedo-dependent darkening: the coat then dims every channel of the base by
        // the same transmission.
        const undarkenedBase = undarkened.map((value, channel) => value - coatOnly[channel]);
        const transmission = undarkenedBase.map((value, channel) => value / uncoated[channel]);
        expect(transmission[0], message).toBeGreaterThan(0.9);
        for (let channel = 1; channel < 3; channel++) {
            expect(transmission[channel], `coat transmission of channel ${channel} without darkening: ${message}`).toBeCloseTo(transmission[0], 3);
        }

        // With coat_darkening = 1, the base is further scaled by the spec's Delta, which darkens a dark base more. The base
        // has no specular lobe, so it counts as rough and K = K_r.
        for (let channel = 0; channel < 3; channel++) {
            const darkening = (darkened[channel] - coatOnly[channel]) / undarkenedBase[channel];
            const expected = specCoatDarkening(BaseColor[channel], roughBaseK(CoatIor));
            expect(Math.abs(darkening - expected), `darkening of channel ${channel}, expected ${expected}: ${message}`).toBeLessThan(0.005);
        }
    });

    test(`OpenPBR coat darkening ignores the subsurface inputs once subsurface is disabled (${engineName})`, async ({ page }) => {
        const readings = await renderCoatCasesAsync(page, { ndotV: 1, light: "offset" }, [
            // A green subsurface color, then a subsurface weight of 0 on the same material. The subsurface uniforms are not
            // uploaded once SUBSURFACE_SLAB is off, so the shader must not read them.
            { name: "disabled", stages: [{ ...CoatedDiffuse, subsurfaceWeight: 1, subsurfaceColor: [0.1, 0.9, 0.1] }, { subsurfaceWeight: 0 }] },
            { name: "fresh", stages: [CoatedDiffuse] },
        ]);
        const [withSubsurface, disabled] = readings.disabled;
        const [fresh] = readings.fresh;
        const message = JSON.stringify(readings);

        // The subsurface slab really rendered first, and the fresh material really is lit.
        expect(Math.max(...withSubsurface.map((value, channel) => Math.abs(value - fresh[channel]))), message).toBeGreaterThan(0.01);
        expect(fresh[0], message).toBeGreaterThan(0.1);
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(disabled[channel] - fresh[channel]), `channel ${channel} after disabling subsurface: ${message}`).toBeLessThan(1e-4);
        }
    });

    test(`OpenPBR coat darkening leaves the light a fully transmitting base passes through (${engineName})`, async ({ page }) => {
        // A clear dielectric that transmits fully, lit from behind: its diffuse slab, and so its base color, has no weight.
        const transmitting: MaterialInputs = { ...CoatedDiffuse, specularWeight: 1, baseMetalness: 0, transmissionWeight: 1, baseColor: [0.9, 0.05, 0.05] };
        const readings = await renderCoatCasesAsync(page, { ndotV: 1, light: "behind", intensity: 10 * Math.PI }, [
            { name: "red", stages: [transmitting] },
            { name: "blue", stages: [{ ...transmitting, baseColor: [0.05, 0.05, 0.9] }] },
            { name: "undarkened", stages: [{ ...transmitting, coatDarkening: 0 }] },
            { name: "uncoated", stages: [{ ...transmitting, coatWeight: 0 }] },
            { name: "tinted", stages: [{ ...transmitting, coatColor: [1, 0.5, 0.25] }] },
        ]);
        const [red, blue, undarkened, uncoated, tinted] = ["red", "blue", "undarkened", "uncoated", "tinted"].map((name) => readings[name][0]);
        const message = JSON.stringify(readings);

        // Light reaches the camera through the plane.
        expect(uncoated[1], message).toBeGreaterThan(0.01);
        // The coat's own Fresnel transmission still dims the transmitted light, equally in every channel.
        const coatTransmission = red.map((value, channel) => value / uncoated[channel]);
        expect(coatTransmission[0], message).toBeGreaterThan(0.5);
        expect(coatTransmission[0], message).toBeLessThan(0.999);
        for (let channel = 0; channel < 3; channel++) {
            const tolerance = 1e-4 + 1e-3 * red[channel];
            expect(coatTransmission[channel], `coat transmission of channel ${channel}: ${message}`).toBeCloseTo(coatTransmission[0], 3);
            // No darkening factor reaches the transmitted light, so neither coat_darkening nor the base color changes it.
            expect(Math.abs(red[channel] - undarkened[channel]), `channel ${channel} with and without coat darkening: ${message}`).toBeLessThan(tolerance);
            expect(Math.abs(red[channel] - blue[channel]), `channel ${channel} with a red and a blue base color: ${message}`).toBeLessThan(tolerance);
        }
        // The coat color still tints it; at normal incidence the path through the coat is its thickness, so by exactly the coat color.
        [1, 0.5, 0.25].forEach((coatColor, channel) => {
            expect(tinted[channel] / red[channel], `coat tint of channel ${channel}: ${message}`).toBeCloseTo(coatColor, 3);
        });
    });

    test(`OpenPBR coat darkening follows the albedo of the light a scattering transmission volume sends back (${engineName})`, async ({ page }) => {
        // Lit from the front: a clear glass passes the light through, while an optically thick, strongly scattering volume
        // scatters much of it back toward the viewer. The geometry is a thickness of 1 deep, 100 times the transmission
        // depth, so the volume scatters all the light (the shader's scatter density is 1 - exp(-0.2 * 80), within 2e-7 of 1)
        // and passes none of it straight through.
        const glass: MaterialInputs = { ...CoatedDiffuse, specularWeight: 1, baseMetalness: 0, transmissionWeight: 1 };
        const transmissionDepth = 0.01;
        const transmissionScatter = 0.8;
        const milky: MaterialInputs = { ...glass, transmissionDepth, transmissionScatter: [transmissionScatter, transmissionScatter, transmissionScatter] };
        // The transmission color sets the extinction, -ln(color) / depth, of which the scatter, 0.8 / depth, is the
        // single-scatter albedo's share. A different absorption in each channel gives each a different albedo.
        const transmissionColor: [number, number, number] = [0.44, 0.3, 0.1];
        const absorbing: MaterialInputs = { ...milky, transmissionColor };
        const readings = await renderCoatCasesAsync(page, { ndotV: 1, light: "offset" }, [
            { name: "glass", stages: [glass] },
            { name: "glassUndarkened", stages: [{ ...glass, coatDarkening: 0 }] },
            { name: "milky", stages: [milky] },
            { name: "milkyUndarkened", stages: [{ ...milky, coatDarkening: 0 }] },
            { name: "absorbing", stages: [absorbing] },
            { name: "absorbingUndarkened", stages: [{ ...absorbing, coatDarkening: 0 }] },
            // A black base leaves only the coat's own reflection, which the coated cases share.
            { name: "coatOnly", stages: [{ ...CoatedDiffuse, baseColor: [0, 0, 0] }] },
        ]);
        const [glassDarkened, glassUndarkened, milkyDarkened, milkyUndarkened, absorbingDarkened, absorbingUndarkened, coatOnly] = [
            "glass",
            "glassUndarkened",
            "milky",
            "milkyUndarkened",
            "absorbing",
            "absorbingUndarkened",
            "coatOnly",
        ].map((name) => readings[name][0]);
        const message = JSON.stringify(readings);

        // The absorbing volume's E_b is its multi-scatter albedo: the specular F0 is zero against a coat of the same IOR, and
        // the transmission slab has the whole dielectric weight. It reflects no specular light, so it counts as rough and K = K_r.
        // Brighter channels are darkened less.
        const darkenings: number[] = [];
        for (let channel = 0; channel < 3; channel++) {
            const singleScatterAlbedo = transmissionScatter / -Math.log(transmissionColor[channel]);
            const expected = specCoatDarkening(multiScatterAlbedo(singleScatterAlbedo), roughBaseK(CoatIor));
            const undarkenedBase = absorbingUndarkened[channel] - coatOnly[channel];
            expect(undarkenedBase, `absorbing volume channel ${channel} without darkening: ${message}`).toBeGreaterThan(0.01);
            const darkening = (absorbingDarkened[channel] - coatOnly[channel]) / undarkenedBase;
            expect(Math.abs(darkening - expected), `darkening of the absorbing volume's channel ${channel}, expected ${expected}: ${message}`).toBeLessThan(0.005);
            darkenings.push(darkening);
        }
        expect(darkenings[0], message).toBeGreaterThan(darkenings[1] + 0.05);
        expect(darkenings[1], message).toBeGreaterThan(darkenings[2] + 0.02);

        // A volume that absorbs nothing scatters all the light back: its albedo is 1, so the coat returns nothing that the
        // base loses, and there is no darkening.
        expect(milkyUndarkened[1], message).toBeGreaterThan(0.1);
        for (let channel = 0; channel < 3; channel++) {
            const darkening = (milkyDarkened[channel] - coatOnly[channel]) / (milkyUndarkened[channel] - coatOnly[channel]);
            expect(Math.abs(darkening - 1), `darkening of the non-absorbing volume's channel ${channel}: ${message}`).toBeLessThan(0.005);
        }

        // The clear glass sends nothing back but its Fresnel reflection, which is zero against a coat of the same IOR, so
        // coat darkening leaves it unchanged.
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(glassDarkened[channel] - glassUndarkened[channel]), `glass channel ${channel}: ${message}`).toBeLessThan(1e-4 + 1e-3 * glassUndarkened[channel]);
        }
    });

    test(`OpenPBR coat darkening leaves the transmission share of a thin wall's light alone when blended with subsurface (${engineName})`, async ({ page }) => {
        // A thin wall lit from behind, half transmission over a full isotropic subsurface. The lighting blends both into one
        // volume whose anisotropy is 0.5: the transmission slab's own (1 on thin walls) and the subsurface slab's (0) by
        // weight. It passes (1 + 0.5) / 2 = 0.75 of the light through: 0.5 from the transmission slab and 0.25 from the
        // subsurface slab, which scatters the other 0.25 back toward the light.
        const subsurfaceColor: [number, number, number] = [0.8, 0.4, 0.1];
        const wall: MaterialInputs = {
            ...CoatedDiffuse,
            specularWeight: 1,
            baseMetalness: 0,
            geometryThinWalled: 1,
            transmissionWeight: 0.5,
            subsurfaceWeight: 1,
            subsurfaceColor,
        };
        const readings = await renderCoatCasesAsync(page, { ndotV: 1, light: "behind", intensity: 10 * Math.PI }, [
            { name: "darkened", stages: [wall] },
            { name: "undarkened", stages: [{ ...wall, coatDarkening: 0 }] },
        ]);
        const [darkened, undarkened] = ["darkened", "undarkened"].map((name) => readings[name][0]);
        const message = JSON.stringify(readings);

        // Only the subsurface slab's third of the transmitted light is darkened. Its E_b is the subsurface color over half
        // the dielectric weight (the transmission slab sends nothing back on a thin wall), and with no specular reflection
        // against a coat of the same IOR, K = K_r.
        for (let channel = 0; channel < 3; channel++) {
            expect(undarkened[channel], `channel ${channel} without darkening: ${message}`).toBeGreaterThan(0.01);
            const delta = specCoatDarkening(0.5 * subsurfaceColor[channel], roughBaseK(CoatIor));
            const expected = (0.5 + 0.25 * delta) / 0.75;
            const darkening = darkened[channel] / undarkened[channel];
            expect(Math.abs(darkening - expected), `darkening of channel ${channel}, expected ${expected}: ${message}`).toBeLessThan(0.005);
        }
    });

    test(`OpenPBR coat darkening exempts the transmission share of each refraction path's straight-through light under backward scattering (${engineName})`, async ({ page }) => {
        // Half transmission scattering backward (g = -0.8) over a full isotropic subsurface, thick, lit only by refracted gray
        // light. The lighting blends the slabs into one volume with g = -0.4 and a scatter density d of about 0.4, and with no
        // scattered light coming in, all of its translucent light is straight-through light. Each path composes that light from
        // the anisotropy in its own way, so the transmission slab's share of it differs:
        // - the environment passes 1 - d of the light whenever g <= 0, so both slabs pass the same and the share is 0.5;
        // - the refracted background alone passes (1 + g)(1 - d), so the transmission slab passes 0.2 of what the subsurface
        //   slab does, and the share is 0.2 / 1.2.
        const expectedShares = { environment: 0.5, background: 0.2 / 1.2 };
        const volume: MaterialInputs = {
            ...CoatedDiffuse,
            transmissionWeight: 0.5,
            transmissionScatterAnisotropy: -0.8,
            subsurfaceWeight: 1,
            subsurfaceColor: [0.8, 0.8, 0.8],
            subsurfaceRadiusScale: [1, 1, 1],
            geometryThickness: 0.5,
        };
        // The base has no specular weight, so it counts as rough (K = K_r) and E_b does not depend on the coat's IOR.
        const coatIors = [1.5, 2.5];
        for (const refracted of ["environment", "background"] as const) {
            const readings = await renderCoatCasesAsync(
                page,
                { ndotV: 1, light: "offset", intensity: 0, refracted },
                coatIors.flatMap((coatIor) => [
                    { name: `darkened${coatIor}`, stages: [{ ...volume, coatIor }] },
                    { name: `undarkened${coatIor}`, stages: [{ ...volume, coatIor, coatDarkening: 0 }] },
                    // A black base leaves only the coat's own reflection.
                    { name: `coatOnly${coatIor}`, stages: [{ ...CoatedDiffuse, coatIor, baseColor: [0, 0, 0] }] },
                ])
            );
            const message = `${refracted}: ${JSON.stringify(readings)}`;
            const [k1, k2] = coatIors.map(roughBaseK);
            for (let channel = 0; channel < 3; channel++) {
                // The darkening is share + (1 - share) * Delta, so the loss q = 1 - darkening = (1 - share)(1 - Delta), with
                // 1 - Delta = K (1 - E) / (1 - E K). E is the same under both coats, so the two losses give E, then the share.
                const [q1, q2] = coatIors.map((coatIor) => {
                    const coatOnly = readings[`coatOnly${coatIor}`][0][channel];
                    const undarkened = readings[`undarkened${coatIor}`][0][channel] - coatOnly;
                    expect(undarkened, `undarkened channel ${channel} under a coat of IOR ${coatIor}, ${message}`).toBeGreaterThan(0.01);
                    return 1 - (readings[`darkened${coatIor}`][0][channel] - coatOnly) / undarkened;
                });
                const c = (q1 / q2) * (k2 / k1);
                const albedo = (1 - c) / (k2 - c * k1);
                const share = 1 - (q1 * (1 - albedo * k1)) / (k1 * (1 - albedo));
                // Positive control: the darkening is real, and the base albedo it implies is a plausible one.
                expect(q1, message).toBeGreaterThan(0.05);
                expect(albedo, message).toBeGreaterThanOrEqual(0);
                expect(albedo, message).toBeLessThan(1);
                expect(
                    Math.abs(share - expectedShares[refracted]),
                    `${refracted} share of channel ${channel} (albedo ${albedo}), expected ${expectedShares[refracted]}: ${message}`
                ).toBeLessThan(0.01);
            }
        }
    });

    test(`OpenPBR coat darkening takes a coated metal's albedo as its F0 scaled by the specular weight (${engineName})`, async ({ page }) => {
        // A metal at half specular weight, seen head-on. It reflects specular_weight * F82(base_color, specular_color), so
        // its albedo at normal incidence, the E_b of the darkening, is specular_weight * base_color: the Emetal of the
        // MaterialX reference. The light is off the mirror direction, where the smooth coat reflects next to nothing.
        const specularWeight = 0.5;
        const specularRoughness = 0.5;
        const metal: MaterialInputs = { baseColor: BaseColor, baseMetalness: 1, specularWeight, specularRoughness, coatWeight: 1, coatIor: CoatIor, coatRoughness: 0.1 };
        const readings = await renderCoatCasesAsync(page, { ndotV: 1, light: "offset", intensity: 10 * Math.PI }, [
            { name: "darkened", stages: [metal] },
            { name: "undarkened", stages: [{ ...metal, coatDarkening: 0 }] },
            // Without specular weight the metal reflects nothing, which leaves the coat's own reflection.
            { name: "coatOnly", stages: [{ ...metal, specularWeight: 0 }] },
        ]);
        const [darkened, undarkened, coatOnly] = ["darkened", "undarkened", "coatOnly"].map((name) => readings[name][0]);
        const message = JSON.stringify(readings);

        // Head-on, the smooth-base K_s is the coat's F0, 0.04; the metal blends it with K_r by its roughness.
        const smoothK = 0.04;
        const k = smoothK + (roughBaseK(CoatIor) - smoothK) * specularRoughness;
        const darkenings = [0, 1, 2].map((channel) => {
            const undarkenedBase = undarkened[channel] - coatOnly[channel];
            expect(undarkenedBase, `channel ${channel} without darkening: ${message}`).toBeGreaterThan(0.01);
            return (darkened[channel] - coatOnly[channel]) / undarkenedBase;
        });
        for (let channel = 0; channel < 3; channel++) {
            const expected = specCoatDarkening(specularWeight * BaseColor[channel], k);
            expect(Math.abs(darkenings[channel] - expected), `darkening of channel ${channel}, expected ${expected}: ${message}`).toBeLessThan(0.005);
        }
        // Positive control: base_color alone as the albedo would darken the brightest channel much less.
        expect(specCoatDarkening(BaseColor[0], k) - darkenings[0], message).toBeGreaterThan(0.1);
    });

    test(`OpenPBR coat darkening vanishes for an index-matched coat at grazing incidence (${engineName})`, async ({ page }) => {
        // A gray metal seen at N.V = 0.1, lit from the mirror direction. Its own roughness keeps the highlight broad.
        const ndotV = 0.1;
        const metal: MaterialInputs = { baseColor: [0.5, 0.5, 0.5], baseMetalness: 1, specularRoughness: 0.3, coatWeight: 1, coatRoughness: 0.2 };
        const readings = await renderCoatCasesAsync(page, { ndotV, light: "mirror", intensity: 0.01 }, [
            { name: "matchedDarkened", stages: [{ ...metal, coatIor: 1, coatDarkening: 1 }] },
            { name: "matchedUndarkened", stages: [{ ...metal, coatIor: 1, coatDarkening: 0 }] },
            { name: "coatedDarkened", stages: [{ ...metal, coatIor: CoatIor, coatDarkening: 1 }] },
            { name: "coatedUndarkened", stages: [{ ...metal, coatIor: CoatIor, coatDarkening: 0 }] },
            // Without specular weight the metal reflects nothing, which leaves the coat's own reflection.
            { name: "coatOnly", stages: [{ ...metal, coatIor: CoatIor, specularWeight: 0 }] },
        ]);
        const [matchedDarkened, matchedUndarkened, coatedDarkened, coatedUndarkened, coatOnly] = [
            "matchedDarkened",
            "matchedUndarkened",
            "coatedDarkened",
            "coatedUndarkened",
            "coatOnly",
        ].map((name) => readings[name][0]);
        const message = JSON.stringify(readings);

        // Positive control: a real coat does darken this metal, by the spec's Delta. The metal is smooth enough to blend
        // in the smooth-base K_s = F(N.V), here Schlick with F0 = 0.04, by 1 - roughness.
        const smoothK = 0.04 + 0.96 * Math.pow(1 - ndotV, 5);
        const k = smoothK + (roughBaseK(CoatIor) - smoothK) * 0.3;
        const expected = specCoatDarkening(0.5, k);
        const coatedDarkening = (coatedDarkened[1] - coatOnly[1]) / (coatedUndarkened[1] - coatOnly[1]);
        expect(coatedUndarkened[1] - coatOnly[1], message).toBeGreaterThan(0.01);
        expect(Math.abs(coatedDarkening - expected), `darkening by a coat of IOR ${CoatIor}, expected ${expected}: ${message}`).toBeLessThan(0.01);

        // A coat with the IOR of air reflects nothing, so it returns nothing to the base. Only the rough-base term's fit
        // residual, about 0.2% of the rough part, remains.
        expect(matchedUndarkened[1], message).toBeGreaterThan(0.01);
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(matchedDarkened[channel] / matchedUndarkened[channel] - 1), `channel ${channel} under an index-matched coat: ${message}`).toBeLessThan(0.002);
        }
    });
}
