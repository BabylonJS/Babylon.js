import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 10000;

// Size of the square render target the cases render to.
const TargetSize = 16;

// The emission color of the cases that don't set their own, in linear RGB. The emission luminance is 1.
const Emission: [number, number, number] = [0.8, 0.8, 0.8];

// The coat IOR of the cases that don't set their own. Its normal-incidence Fresnel reflectance is F0 = 0.04.
const CoatIor = 1.5;

// The clear color, which no case can render, so a plane that isn't drawn fails every check.
const ClearColor: [number, number, number] = [1, 0, 1];

// Allowed difference from the expected linear value: two 8-bit steps.
const Tolerance = 2 / 255;

/**
 * Textures for the emission and coat inputs. Each is a 1x1 RGBA texture of 8-bit values, sampled as linear data.
 */
interface ITextureInputs {
    /** The emission color texel, multiplied into the emission color. */
    emissionColor: [number, number, number];
    /** The coat color texel, multiplied into the coat color. */
    coatColor: [number, number, number];
    /** The level of the coat color texture, which scales the texel. */
    coatColorLevel: number;
    /** The coat weight texel, whose red channel scales the coat weight. */
    coatWeight: number;
}

/**
 * The material of a glTF quad, built in the test so that no asset is fetched.
 */
interface IGltfMaterial {
    /** The base color factor. Volumetric transmission moves it into a coat, as a tint over the whole surface. */
    baseColor: [number, number, number];
    /** Whether the material has volumetric transmission, from KHR_materials_transmission and KHR_materials_volume. */
    volumetricTransmission: boolean;
    /** The KHR_materials_clearcoat factor, if the material has a clearcoat. */
    clearcoat?: number;
}

/**
 * An emissive plane setup to render without any light.
 */
interface IEmissionCase {
    /** Names the case in failure messages. */
    name: string;
    /** The coat weight. */
    coatWeight: number;
    /** The coat color, as linear RGB. */
    coatColor: [number, number, number];
    /** The angle in degrees between the plane's normal and the direction to the camera. */
    viewAngleDegrees: number;
    /** The coat IOR. Defaults to CoatIor. */
    coatIor?: number;
    /** The emission color, as linear RGB. Defaults to Emission. */
    emissionColor?: [number, number, number];
    /** Textures for the emission and coat inputs, if any. */
    textures?: ITextureInputs;
    /** A tangent-space normal for geometryCoatNormalTexture, as an 8-bit RGB texel, if any. */
    coatNormalTexel?: [number, number, number];
    /** A tangent-space normal for geometryNormalTexture, the base normal, as an 8-bit RGB texel, if any. */
    baseNormalTexel?: [number, number, number];
    /** A glTF to load and render instead of the plane, as JSON. The coat inputs above are then those of its clearcoat. */
    gltf?: string;
}

/**
 * What a case rendered.
 */
interface IEmissionCaseResult {
    /** The linear RGB read at the center. */
    color: number[];
    /** The defines of the shader the case rendered with, among the emission, coat and normal texture defines and EMISSION_COAT. */
    checkedDefines: string[];
    /** The coat weight of the material the case rendered with. */
    coatWeight: number;
    /** The coat color of the material the case rendered with. */
    coatColor: number[];
}

/**
 * Builds a glTF of an 8x8 quad in the XY plane, facing +Z, with an emissive material.
 * @param name names the material
 * @param emission the emissive factor, as linear RGB
 * @param material the rest of the material
 * @returns the glTF as JSON, with its buffer embedded
 */
function createGltf(name: string, emission: [number, number, number], material: IGltfMaterial): string {
    const positions = new Float32Array([-4, -4, 0, 4, -4, 0, 4, 4, 0, -4, 4, 0]);
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const buffer = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(normals.buffer), Buffer.from(indices.buffer)]);
    const extensions: Record<string, object> = {};
    if (material.volumetricTransmission) {
        extensions.KHR_materials_transmission = { transmissionFactor: 1 };
        // A finite attenuation distance makes the volume absorb, which is when the base color goes into the coat.
        extensions.KHR_materials_volume = { thicknessFactor: 1, attenuationDistance: 1 };
    }
    if (material.clearcoat !== undefined) {
        extensions.KHR_materials_clearcoat = { clearcoatFactor: material.clearcoat };
    }
    return JSON.stringify({
        asset: { version: "2.0" },
        extensionsUsed: Object.keys(extensions),
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
        materials: [{ name, pbrMetallicRoughness: { baseColorFactor: [...material.baseColor, 1], metallicFactor: 0 }, emissiveFactor: emission, extensions }],
        buffers: [{ byteLength: buffer.length, uri: "data:application/octet-stream;base64," + buffer.toString("base64") }],
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
            { buffer: 0, byteOffset: positions.byteLength, byteLength: normals.byteLength, target: 34962 },
            { buffer: 0, byteOffset: positions.byteLength + normals.byteLength, byteLength: indices.byteLength, target: 34963 },
        ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-4, -4, 0], max: [4, 4, 0] },
            { bufferView: 1, componentType: 5126, count: 4, type: "VEC3" },
            { bufferView: 2, componentType: 5123, count: 6, type: "SCALAR" },
        ],
    });
}

/**
 * Returns a case that loads an emissive glTF quad. Its expected emission is that under its clearcoat alone, which has
 * glTF's IOR of 1.5 and no color.
 * @param name names the case
 * @param material the material of the quad
 * @param viewAngleDegrees the angle in degrees between the quad's normal and the direction to the camera
 * @returns the case
 */
function gltfCase(name: string, material: IGltfMaterial, viewAngleDegrees: number): IEmissionCase {
    return { name, coatWeight: material.clearcoat ?? 0, coatColor: [1, 1, 1], viewAngleDegrees, gltf: createGltf(name, Emission, material) };
}

/**
 * Loads Babylon.js in the page with the blue noise texture served locally, and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 */
async function prepareEmissionPageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<void> {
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
 * Renders each case as an emissive OpenPBR plane with no lights and no environment, so emission is all it shows, and
 * reads the linear color at the center of each.
 * @param page a page prepared by prepareEmissionPageAsync
 * @param cases the material setups to render, one after another
 * @returns what each case rendered, in order
 */
async function renderEmissionCasesAsync(page: Page, cases: IEmissionCase[]): Promise<IEmissionCaseResult[]> {
    return await page.evaluate(
        async ({ cases, emission, coatIor, clearColor, readyTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            const scene = new BABYLON.Scene(window.engine!);
            scene.clearColor = new BABYLON.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
            // Leave image processing to a post process that is never attached, so the target receives linear values.
            scene.imageProcessingConfiguration.applyByPostProcess = true;
            // A distant camera with a narrow field of view, so the view direction barely changes across the plane.
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 50), scene);
            camera.fov = 0.02;
            camera.setTarget(BABYLON.Vector3.Zero());
            const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 8 }, scene);
            // Turns the glTF cases, whose quad faces the camera as loaded.
            const pivot = new BABYLON.TransformNode("pivot", scene);

            const target = new BABYLON.RenderTargetTexture("target", size, scene);
            target.activeCamera = camera;

            // Creates a 1x1 texture of the given 8-bit RGB values, sampled as linear data rather than sRGB.
            const createTexelTexture = (rgb: number[]) => {
                const texture = BABYLON.RawTexture.CreateRGBATexture(
                    new Uint8Array([rgb[0], rgb[1], rgb[2], 255]),
                    1,
                    1,
                    scene,
                    false,
                    false,
                    BABYLON.Texture.NEAREST_SAMPLINGMODE
                );
                texture.gammaSpace = false;
                return texture;
            };

            // Renders the mesh alone and reads the center pixel and what the material rendered with.
            const renderMeshAsync = async (name: string, mesh: InstanceType<typeof BABYLON.AbstractMesh>, material: InstanceType<typeof BABYLON.OpenPBRMaterial>) => {
                target.renderList = [mesh];
                // Each render is a new frame, so the material prepares its defines again.
                scene.incrementRenderId();
                const deadline = performance.now() + readyTimeoutMs;
                while (!target.isReadyForRendering()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The "${name}" case did not become ready within ${readyTimeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                target.render();
                const pixel = new Uint8Array(4);
                const read = await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                if (!read) {
                    throw new Error(`The "${name}" case could not be read back`);
                }
                // Read the effect the target's render pass drew with, to check which inputs it used.
                const effect = mesh.subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect;
                if (!effect) {
                    throw new Error(`The "${name}" case has no effect for the render target's pass ${target.renderPassId}`);
                }
                const checkedDefines = effect.defines
                    .split("\n")
                    .map((line) => line.trim())
                    .filter((line) => /^#define (EMISSION_COLOR|COAT_COLOR|COAT_WEIGHT)(_GAMMA)?$|^#define (EMISSION_COAT|GEOMETRY_NORMAL|GEOMETRY_COAT_NORMAL)$/.test(line));
                return {
                    color: Array.from(pixel.subarray(0, 3), (value) => value / 255),
                    checkedDefines,
                    coatWeight: material.coatWeight,
                    coatColor: material.coatColor.asArray(),
                };
            };

            const results = [];
            for (const emissionCase of cases) {
                const viewAngle = (emissionCase.viewAngleDegrees * Math.PI) / 180;
                if (emissionCase.gltf) {
                    // The loader finishes the materials (OpenPBRMaterialLoadingAdapter.finalizeAsync) after the load
                    // resolves, by the time it completes.
                    let completed: Promise<void> | undefined;
                    BABYLON.SceneLoader.OnPluginActivatedObservable.addOnce((plugin) => {
                        completed = (plugin as unknown as { whenCompleteAsync(): Promise<void> }).whenCompleteAsync();
                    });
                    const options = { pluginExtension: ".gltf", pluginOptions: { gltf: { useOpenPBR: true } } } as Parameters<typeof BABYLON.LoadAssetContainerAsync>[2];
                    const container = await BABYLON.LoadAssetContainerAsync("data:" + emissionCase.gltf, scene, options);
                    if (!completed) {
                        throw new Error(`The "${emissionCase.name}" case did not activate a loader`);
                    }
                    await completed;
                    container.addAllToScene();
                    container.meshes[0].parent = pivot;
                    pivot.rotation.y = viewAngle;
                    const mesh = container.meshes.find((candidate) => candidate.getTotalVertices() > 0);
                    if (!mesh || mesh.material?.getClassName() !== "OpenPBRMaterial") {
                        throw new Error(`The "${emissionCase.name}" case did not load a quad with an OpenPBR material`);
                    }
                    (mesh.material as InstanceType<typeof BABYLON.OpenPBRMaterial>).allowShaderHotSwapping = false;
                    const result = await renderMeshAsync(emissionCase.name, mesh, mesh.material as InstanceType<typeof BABYLON.OpenPBRMaterial>);
                    container.dispose();
                    results.push(result);
                    continue;
                }
                // Face the plane toward the camera, then turn it away by the case's view angle.
                plane.rotation.y = Math.PI + viewAngle;
                const material = new BABYLON.OpenPBRMaterial(emissionCase.name, scene);
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                material.baseColor = BABYLON.Color3.Black();
                material.emissionColor = BABYLON.Color3.FromArray(emissionCase.emissionColor ?? emission);
                material.emissionLuminance = 1;
                material.coatWeight = emissionCase.coatWeight;
                material.coatColor = BABYLON.Color3.FromArray(emissionCase.coatColor);
                material.coatIor = emissionCase.coatIor ?? coatIor;
                const textures = emissionCase.textures;
                if (textures) {
                    material.emissionColorTexture = createTexelTexture(textures.emissionColor);
                    material.coatColorTexture = createTexelTexture(textures.coatColor);
                    material.coatColorTexture.level = textures.coatColorLevel;
                    material.coatWeightTexture = createTexelTexture([textures.coatWeight, 0, 0]);
                }
                if (emissionCase.coatNormalTexel) {
                    material.geometryCoatNormalTexture = createTexelTexture(emissionCase.coatNormalTexel);
                }
                if (emissionCase.baseNormalTexel) {
                    material.geometryNormalTexture = createTexelTexture(emissionCase.baseNormalTexel);
                }
                plane.material = material;
                results.push(await renderMeshAsync(emissionCase.name, plane, material));
                material.dispose(false, true);
            }
            return results;
        },
        { cases, emission: Emission, coatIor: CoatIor, clearColor: ClearColor, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Returns the emission OpenPBR expects to leave a coat: lerp(1, coat_color * (1 - F_coat), coat_weight) times the
 * emission, with F_coat the Schlick Fresnel reflectance of the coat for the view angle. The texture inputs are applied
 * as the shader applies them: the emission and coat colors are multiplied by their texels, the coat color also by its
 * texture level, and the coat weight by the red channel of its texel.
 * @param emissionCase the case to compute the emission of
 * @returns the expected linear RGB
 */
function expectedEmission(emissionCase: IEmissionCase): number[] {
    const textures = emissionCase.textures;
    const emission = (emissionCase.emissionColor ?? Emission).map((value, channel) => value * (textures ? textures.emissionColor[channel] / 255 : 1));
    const coatColor = emissionCase.coatColor.map((value, channel) => value * (textures ? (textures.coatColor[channel] / 255) * textures.coatColorLevel : 1));
    const coatWeight = emissionCase.coatWeight * (textures ? textures.coatWeight / 255 : 1);
    const coatIor = emissionCase.coatIor ?? CoatIor;
    const f0 = ((coatIor - 1) / (coatIor + 1)) ** 2;
    // Babylon scales the coat's grazing reflectance down below an IOR of 1.5 (dielectricReflectance), for the coat
    // reflection and the light it lets through alike.
    const f90 = Math.min(2 * Math.abs(coatIor - 1), 1);
    // The Fresnel follows the angle between the view direction and the coat normal. A coat normal texel tilts it from the
    // geometric normal, which faces the camera in these cases, so the cosine is the decoded normal's normalized z.
    let coatCosine = Math.cos((emissionCase.viewAngleDegrees * Math.PI) / 180);
    if (emissionCase.coatNormalTexel) {
        const normal = emissionCase.coatNormalTexel.map((value) => (value / 255) * 2 - 1);
        coatCosine = normal[2] / Math.hypot(normal[0], normal[1], normal[2]);
    }
    const fresnel = f0 + (f90 - f0) * (1 - coatCosine) ** 5;
    return emission.map((value, channel) => value * (1 - coatWeight + coatWeight * coatColor[channel] * (1 - fresnel)));
}

/**
 * Renders the cases and checks each against the expected emission.
 * @param page a page prepared by prepareEmissionPageAsync
 * @param cases the material setups to render and check
 * @returns what each case rendered, in order
 */
async function checkEmissionCasesAsync(page: Page, cases: IEmissionCase[]): Promise<IEmissionCaseResult[]> {
    const results = await renderEmissionCasesAsync(page, cases);
    for (let i = 0; i < cases.length; i++) {
        const expected = expectedEmission(cases[i]);
        const message = `"${cases[i].name}" renders ${JSON.stringify(results[i].color)}, expected ${JSON.stringify(expected)}`;
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(results[i].color[channel] - expected[channel]), message).toBeLessThanOrEqual(Tolerance);
        }
    }
    return results;
}

/**
 * Registers the OpenPBR emission under coat tests.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBREmissionUnderCoatTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`OpenPBR coat attenuates the emission beneath it (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const coatColor: [number, number, number] = [0.9, 0.6, 0.3];
        await checkEmissionCasesAsync(page, [
            // Without a coat the emission leaves unchanged.
            { name: "no coat", coatWeight: 0, coatColor, viewAngleDegrees: 0 },
            // A full coat tints it by coat_color and passes 1 - F0 = 0.96 of it head-on.
            { name: "full coat, head-on", coatWeight: 1, coatColor, viewAngleDegrees: 0 },
            // A half coat mixes the uncoated and coated emission.
            { name: "half coat, head-on", coatWeight: 0.5, coatColor, viewAngleDegrees: 0 },
            // Toward grazing the coat reflects more, here about 25%, and passes less.
            { name: "full coat, 75 degrees", coatWeight: 1, coatColor, viewAngleDegrees: 75 },
        ]);
    });

    test(`OpenPBR coat Fresnel on the emission follows the coat IOR (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const coatColor: [number, number, number] = [0.9, 0.6, 0.3];
        await checkEmissionCasesAsync(page, [
            // A coat IOR of 1.3 has F0 = 0.017, so it passes more of the emission head-on than the default 1.5.
            { name: "coat IOR 1.3, head-on", coatWeight: 1, coatColor, viewAngleDegrees: 0, coatIor: 1.3 },
            // Its grazing reflectance is scaled to 0.6, so at 75 degrees it reflects about 15% rather than 24%.
            { name: "coat IOR 1.3, 75 degrees", coatWeight: 1, coatColor, viewAngleDegrees: 75, coatIor: 1.3 },
            // A coat IOR of 2.0 has F0 = 0.11 and reflects about 31% at 75 degrees.
            { name: "coat IOR 2.0, head-on", coatWeight: 1, coatColor, viewAngleDegrees: 0, coatIor: 2 },
            { name: "coat IOR 2.0, 75 degrees", coatWeight: 1, coatColor, viewAngleDegrees: 75, coatIor: 2 },
        ]);
    });

    test(`OpenPBR coat attenuates textured emission with textured coat inputs (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        // Texel values that are exact in 8 bits: 204 = 0.8, 153 = 0.6, 102 = 0.4. The coat weight's 179 (about 0.702) matches no
        // other texel, so a coat weight sampled from another texture would show.
        const textures: ITextureInputs = { emissionColor: [204, 255, 102], coatColor: [255, 153, 255], coatColorLevel: 0.9, coatWeight: 179 };
        // The emission is (1, 0.8, 1) * (0.8, 1, 0.4) = (0.8, 0.8, 0.4), the coat color (1, 1, 0.5) * (1, 0.6, 1) * 0.9 =
        // (0.9, 0.54, 0.45), and the coat weight 0.75 * 179 / 255, about 0.53.
        const results = await checkEmissionCasesAsync(page, [
            { name: "textured, head-on", coatWeight: 0.75, coatColor: [1, 1, 0.5], emissionColor: [1, 0.8, 1], viewAngleDegrees: 0, textures },
            { name: "textured, 75 degrees", coatWeight: 0.75, coatColor: [1, 1, 0.5], emissionColor: [1, 0.8, 1], viewAngleDegrees: 75, textures },
        ]);
        // The shader sampled all three textures, as linear data.
        for (const result of results) {
            expect(result.checkedDefines.sort()).toEqual(["#define COAT_COLOR", "#define COAT_WEIGHT", "#define EMISSION_COLOR"]);
        }
    });

    test(`OpenPBR coat Fresnel on the emission follows the coat normal (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const coatColor: [number, number, number] = [0.9, 0.6, 0.3];
        // A normal tilted 75 degrees about the tangent-space y axis: (sin 75, 0, cos 75) encoded as 8-bit RGB. It decodes
        // to a normal about 75.3 degrees from the geometric one.
        const tilted: [number, number, number] = [251, 128, 160];
        const cases: IEmissionCase[] = [
            // The plane faces the camera, so the emission leaves through the coat head-on unless the coat normal turns.
            { name: "coat normal tilted, head-on plane", coatWeight: 1, coatColor, viewAngleDegrees: 0, coatNormalTexel: tilted },
            // The base normal doesn't affect the coat Fresnel, so tilting it alone leaves the head-on attenuation.
            { name: "base normal tilted, head-on plane", coatWeight: 1, coatColor, viewAngleDegrees: 0, baseNormalTexel: tilted },
        ];
        const results = await checkEmissionCasesAsync(page, cases);
        // Each case sampled the one normal texture it set.
        expect(results[0].checkedDefines).toContain("#define GEOMETRY_COAT_NORMAL");
        expect(results[0].checkedDefines).not.toContain("#define GEOMETRY_NORMAL");
        expect(results[1].checkedDefines).toContain("#define GEOMETRY_NORMAL");
        expect(results[1].checkedDefines).not.toContain("#define GEOMETRY_COAT_NORMAL");
    });

    test(`OpenPBR emission of a glTF with volumetric transmission lies under its clearcoat only (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        // For volumetric transmission the loader moves the base color into a coat over the whole surface, with weight 1. A
        // black base color makes that coat black, so the emission would vanish under it, and so would the transmitted
        // background, which leaves the emission alone in the image.
        const black: [number, number, number] = [0, 0, 0];
        const cases = [
            // Without transmission the base color stays the base color, and the clearcoat is the coat.
            gltfCase("glTF, no clearcoat", { baseColor: black, volumetricTransmission: false }, 0),
            gltfCase("glTF, clearcoat", { baseColor: black, volumetricTransmission: false, clearcoat: 1 }, 0),
            // With volumetric transmission the emission is left as it is without a clearcoat...
            gltfCase("glTF volume, no clearcoat, head-on", { baseColor: black, volumetricTransmission: true }, 0),
            gltfCase("glTF volume, no clearcoat, 75 degrees", { baseColor: black, volumetricTransmission: true }, 75),
            // ...and lies under the clearcoat, untinted, with one.
            gltfCase("glTF volume, clearcoat, head-on", { baseColor: black, volumetricTransmission: true, clearcoat: 1 }, 0),
            gltfCase("glTF volume, clearcoat, 75 degrees", { baseColor: black, volumetricTransmission: true, clearcoat: 1 }, 75),
            gltfCase("glTF volume, half clearcoat, 75 degrees", { baseColor: black, volumetricTransmission: true, clearcoat: 0.5 }, 75),
        ];
        const results = await checkEmissionCasesAsync(page, cases);
        for (let index = 0; index < cases.length; index++) {
            if (index < 2) {
                // Without transmission the coat is the clearcoat, and the emission lies under it.
                expect(results[index].coatWeight, cases[index].name).toBe(cases[index].coatWeight);
                expect(results[index].checkedDefines, cases[index].name).not.toContain("#define EMISSION_COAT");
            } else {
                // With volumetric transmission the loader made the black coat, and the emission has a coat of its own.
                expect(results[index].coatWeight, cases[index].name).toBe(1);
                expect(results[index].coatColor, cases[index].name).toEqual(black);
                expect(results[index].checkedDefines, cases[index].name).toContain("#define EMISSION_COAT");
            }
        }
    });
}
