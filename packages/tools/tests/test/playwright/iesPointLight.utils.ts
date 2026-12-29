import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// How long each case may take to compile its shaders and load its profile before the test fails.
const ReadyTimeoutMs = 10000;

// Size of the square render target. With the orthographic camera's half size of 2.05, each pixel covers 0.1.
const TargetSize = 41;

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/** The engines the tests run on: WebGL1 runs in the WebGL2 project, with WebGL2 disabled. */
type IESEngineName = "webgl1" | "webgl1-without-texture-lod" | "webgl2" | "webgpu";

/** Whether an engine of the tests is WebGL1, with or without EXT_shader_texture_lod. */
const IsWebGL1 = (engineName: IESEngineName) => engineName === "webgl1" || engineName === "webgl1-without-texture-lod";

/** The materials that support IES profiles. */
type IESMaterialKind = "standard" | "pbr" | "openpbr" | "node";

/**
 * A rotationally symmetric type C profile that covers the whole sphere: a relative intensity of 1 from straight down to 45
 * degrees, 0.5 at the horizon and 0.2 from 135 degrees to straight up.
 */
const SphereProfile = `IES:LM-63-2002
[TEST] Downlight with some uplight
TILT=NONE
1 1000 1 5 1 1 1 0 0 0
1 1 10
0 45 90 135 180
0
10 10 5 2 2`;

/**
 * A type C profile without horizontal symmetry, the same at every vertical angle, with relative intensities of 1, 0.6, 0.1
 * and 0.3 at the horizontal angles 0, 90, 180 and 270.
 */
const AsymmetricProfile = `IES:LM-63-2002
[TEST] Asymmetric horizontal profile
TILT=NONE
1 1000 1 2 5 1 1 0 0 0
1 1 10
0 180
0 90 180 270 360
10 10
6 6
1 1
3 3
10 10`;

/** A setup to render. */
interface IPointCase {
    /** The material of the wall. */
    material: IESMaterialKind;
    /** The rotation around X of the parent of the light, which turns its profile. */
    pitch: number;
    /** Whether a small box between the light and the wall casts a shadow on the wall below the light. */
    shadow: boolean;
    /** Leaves the profile out, for a plain point light. */
    withoutProfile?: boolean;
    /**
     * The anisotropic filtering level of the profile texture: the maximum, which explicit-LOD lookups ignore, or 1 on WebGL1
     * without EXT_shader_texture_lod, as the documentation asks.
     */
    anisotropy: number;
    /** The profile of the light: the sphere profile by default. */
    profile?: "sphere" | "asymmetric";
    /** The rotation around Y of the parent of the light, after its pitch. */
    yaw?: number;
}

/** What a case rendered. */
interface IPointResult {
    /** The defines of the effect that drew the wall. */
    defines: string;
    /** The red channel of the wall at (0, -1, 1), 45 degrees below the light, in the space the material lights in. */
    below: number;
    /** The red channel of the wall at (0, 1, 1), 45 degrees above the light, in the space the material lights in. */
    above: number;
    /** The red channel of the wall at (0, 0, 1), straight ahead of the light, in the space the material lights in. */
    center: number;
}

/**
 * Loads Babylon.js in the page and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 */
async function preparePageAsync(page: Page, engineName: IESEngineName): Promise<void> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    if (engineName === "webgl1-without-texture-lod") {
        // A WebGL1 device without EXT_shader_texture_lod
        await page.addInitScript(() => {
            const getExtension = WebGLRenderingContext.prototype.getExtension as (this: WebGLRenderingContext, name: string) => unknown;
            (WebGLRenderingContext.prototype as unknown as { getExtension(name: string): unknown }).getExtension = function (this: WebGLRenderingContext, name: string) {
                return name === "EXT_shader_texture_lod" ? null : getExtension.call(this, name);
            };
        });
    }
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName: IsWebGL1(engineName) ? "webgl1" : engineName });
    const textureLod = await page.evaluate(() => !!window.engine!.getCaps().textureLOD);
    if (engineName === "webgl1") {
        test.skip(!textureLod, "The WebGL1 device has no EXT_shader_texture_lod: the run without it covers that case");
    } else if (engineName === "webgl1-without-texture-lod") {
        expect(textureLod, "EXT_shader_texture_lod is hidden").toBe(false);
    }
    const floatRender = await page.evaluate(() => window.engine!.getCaps().textureFloatRender);
    test.skip(!floatRender, "These tests read linear values from a float render target");
}

/**
 * Renders a white wall at z = 1 lit by an IES point light at the origin, seen by an orthographic camera from the side of the
 * light, and reads the wall at (0, -1, 1) and (0, 1, 1). The camera is rolled a quarter turn so that the two points lie on the
 * same row of the render target.
 * @param page a page prepared by preparePageAsync
 * @param pointCase the setup to render
 * @returns what the case rendered
 */
async function renderCaseAsync(page: Page, pointCase: IPointCase): Promise<IPointResult> {
    return await page.evaluate(
        async ({ pointCase, profiles, readyTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            const engine = window.engine!;
            const scene = new BABYLON.Scene(engine);
            // A blue background, so that a wall that isn't drawn reads as dark in the red channel.
            scene.clearColor = new BABYLON.Color4(0, 0, 1, 1);
            // Leave the output linear: the materials skip image processing when a post process is expected to apply it.
            scene.imageProcessingConfiguration.applyByPostProcess = true;

            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -10), scene);
            camera.rotation.z = Math.PI / 2;
            camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA;
            camera.orthoLeft = -2.05;
            camera.orthoRight = 2.05;
            camera.orthoTop = 2.05;
            camera.orthoBottom = -2.05;
            camera.minZ = 1;
            camera.maxZ = 100;

            // The wall faces -Z, toward the light and the camera.
            const wall = BABYLON.MeshBuilder.CreatePlane("wall", { size: 10 }, scene);
            wall.position.z = 1;
            wall.receiveShadows = true;

            const parent = new BABYLON.TransformNode("parent", scene);
            parent.rotation.x = pointCase.pitch;
            parent.rotation.y = pointCase.yaw ?? 0;
            const light = new BABYLON.PointLight("point", BABYLON.Vector3.Zero(), scene);
            light.parent = parent;
            light.range = 1000;
            light.specular = new BABYLON.Color3(0, 0, 0);
            // The shadow map would otherwise clip at the camera's near plane, beyond the box.
            light.shadowMinZ = 0.05;
            light.shadowMaxZ = 10;
            const profileTexture = pointCase.withoutProfile
                ? null
                : new BABYLON.Texture(
                      "profile",
                      scene,
                      // With mipmaps, so that the trilinear sampler filters anisotropically, which the explicit-LOD lookup ignores
                      false,
                      undefined,
                      undefined,
                      null,
                      null,
                      new TextEncoder().encode(profiles[pointCase.profile ?? "sphere"]),
                      true,
                      undefined,
                      undefined,
                      undefined,
                      undefined,
                      ".ies"
                  );
            if (profileTexture) {
                profileTexture.anisotropicFilteringLevel = pointCase.anisotropy;
            }
            light.iesProfileTexture = profileTexture;

            let shadowMap: InstanceType<typeof BABYLON.RenderTargetTexture> | null = null;
            if (pointCase.shadow) {
                // Halfway to the wall point below the light. The render target draws the wall alone, so the box doesn't hide it.
                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 0.2 }, scene);
                box.position = new BABYLON.Vector3(0, -0.5, 0.5);
                box.computeWorldMatrix(true);
                const shadowGenerator = new BABYLON.ShadowGenerator(256, light);
                shadowGenerator.addShadowCaster(box);
                shadowMap = shadowGenerator.getShadowMap();
            }

            switch (pointCase.material) {
                case "standard": {
                    const material = new BABYLON.StandardMaterial("standard", scene);
                    material.diffuseColor = new BABYLON.Color3(1, 1, 1);
                    material.specularColor = new BABYLON.Color3(0, 0, 0);
                    wall.material = material;
                    break;
                }
                case "pbr": {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = new BABYLON.Color3(1, 1, 1);
                    material.metallic = 0;
                    material.roughness = 1;
                    wall.material = material;
                    break;
                }
                case "openpbr": {
                    const material = new BABYLON.OpenPBRMaterial("openpbr", scene);
                    material.baseColor = new BABYLON.Color3(1, 1, 1);
                    material.specularWeight = 0;
                    wall.material = material;
                    break;
                }
                case "node": {
                    const material = new BABYLON.NodeMaterial("node", scene, { shaderLanguage: engine.isWebGPU ? BABYLON.ShaderLanguage.WGSL : BABYLON.ShaderLanguage.GLSL });
                    const position = new BABYLON.InputBlock("position");
                    position.setAsAttribute("position");
                    const normal = new BABYLON.InputBlock("normal");
                    normal.setAsAttribute("normal");
                    const world = new BABYLON.InputBlock("world");
                    world.setAsSystemValue(BABYLON.NodeMaterialSystemValues.World);
                    const viewProjection = new BABYLON.InputBlock("viewProjection");
                    viewProjection.setAsSystemValue(BABYLON.NodeMaterialSystemValues.ViewProjection);
                    const worldPosition = new BABYLON.TransformBlock("world position");
                    position.output.connectTo(worldPosition.vector);
                    world.output.connectTo(worldPosition.transform);
                    const worldNormal = new BABYLON.TransformBlock("world normal");
                    normal.output.connectTo(worldNormal.vector);
                    world.output.connectTo(worldNormal.transform);
                    const clipPosition = new BABYLON.TransformBlock("clip position");
                    worldPosition.output.connectTo(clipPosition.vector);
                    viewProjection.output.connectTo(clipPosition.transform);
                    const vertexOutput = new BABYLON.VertexOutputBlock("vertex output");
                    clipPosition.output.connectTo(vertexOutput.vector);
                    const lighting = new BABYLON.LightBlock("lighting");
                    worldPosition.output.connectTo(lighting.worldPosition);
                    worldNormal.output.connectTo(lighting.worldNormal);
                    const fragmentOutput = new BABYLON.FragmentOutputBlock("fragment output");
                    lighting.diffuseOutput.connectTo(fragmentOutput.rgb);
                    material.addOutputNode(vertexOutput);
                    material.addOutputNode(fragmentOutput);
                    material.build();
                    wall.material = material;
                    break;
                }
            }
            // Render with the shader the current inputs require, not the previous one while it compiles.
            wall.material!.allowShaderHotSwapping = false;

            const target = new BABYLON.RenderTargetTexture("target", size, scene, { type: BABYLON.Constants.TEXTURETYPE_FLOAT });
            target.activeCamera = camera;
            target.renderList = [wall];
            target.clearColor = scene.clearColor;

            // The render targets render outside of the scene's render, which computes the world matrices.
            parent.computeWorldMatrix(true);
            wall.computeWorldMatrix(true);
            const deadline = performance.now() + readyTimeoutMs;
            while ((profileTexture && !profileTexture.isReady()) || (shadowMap && !shadowMap.isReadyForRendering()) || !target.isReadyForRendering()) {
                if (performance.now() > deadline) {
                    throw new Error(`The "${pointCase.material}" case did not become ready within ${readyTimeoutMs} ms`);
                }
                scene.incrementRenderId();
                await new Promise((resolve) => setTimeout(resolve, 16));
            }
            shadowMap?.render();
            target.render();

            // The columns of the two wall points: the roll of the camera puts them on the center row.
            const viewport = new BABYLON.Viewport(0, 0, size, size);
            const transform = camera.getTransformationMatrix();
            const column = (point: InstanceType<typeof BABYLON.Vector3>) => Math.floor(BABYLON.Vector3.Project(point, BABYLON.Matrix.IdentityReadOnly, transform, viewport).x);
            const belowColumn = column(new BABYLON.Vector3(0, -1, 1));
            const aboveColumn = column(new BABYLON.Vector3(0, 1, 1));
            const row = Math.floor(size / 2);
            const pixels = (await target.readPixels(0, 0, null, true, false, 0, row, size, 1)) as Float32Array | null;
            if (!pixels) {
                throw new Error("The render target could not be read");
            }
            if (Math.abs(belowColumn - aboveColumn) !== 20) {
                throw new Error(`The wall points project to the columns ${belowColumn} and ${aboveColumn}`);
            }
            const defines = wall.subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect?.defines ?? "";
            // StandardMaterial lights in gamma space and converts its output to linear space for the post process: undo it.
            const toLightingSpace = (value: number) => (pointCase.material === "standard" ? Math.pow(value, 1 / 2.2) : value);
            const result = {
                defines,
                below: toLightingSpace(pixels[belowColumn * 4]),
                above: toLightingSpace(pixels[aboveColumn * 4]),
                center: toLightingSpace(pixels[Math.floor(size / 2) * 4]),
            };
            scene.dispose();
            return result;
        },
        { pointCase, profiles: { sphere: SphereProfile, asymmetric: AsymmetricProfile }, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Registers the IES point light tests.
 * @param engineName the engine to run the tests with
 */
export function evaluateIESPointLightTests(engineName: IESEngineName) {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    // OpenPBRMaterial needs WebGL2
    const materials: IESMaterialKind[] = IsWebGL1(engineName) ? ["standard", "pbr", "node"] : ["standard", "pbr", "openpbr", "node"];
    const anisotropy = engineName === "webgl1-without-texture-lod" ? 1 : 16;
    for (const material of materials) {
        test(`An IES point light lights a wall below and above it by its profile (${material}, ${engineName})`, async ({ page }) => {
            await preparePageAsync(page, engineName);
            // The wall points below and above the light are at the vertical angles 45 and 135 of the profile, where it has the
            // relative intensities 1 and 0.2. Half a turn of the parent around X turns the profile upside down.
            const upright = await renderCaseAsync(page, { material, pitch: 0, shadow: false, anisotropy });
            const upsideDown = await renderCaseAsync(page, { material, pitch: Math.PI, shadow: false, anisotropy });
            const message = JSON.stringify({ upright: { below: upright.below, above: upright.above }, upsideDown: { below: upsideDown.below, above: upsideDown.above } });

            // The profile must be in use, and the wall lit, so that the ratios below measure the profile.
            expect(upright.defines, message).toContain("#define IESLIGHTTEXTURE0");
            expect(upright.above, message).toBeGreaterThan(0.001);
            expect(upsideDown.below, message).toBeGreaterThan(0.001);
            // A point light without the profile lights both points the same.
            expect(upright.below / upright.above, `the light shines down five times as much as up: ${message}`).toBeGreaterThan(4.8);
            expect(upright.below / upright.above, `the light shines down five times as much as up: ${message}`).toBeLessThan(5.2);
            expect(upsideDown.above / upsideDown.below, `turned upside down, it shines up five times as much: ${message}`).toBeGreaterThan(4.8);
            expect(upsideDown.above / upsideDown.below, `turned upside down, it shines up five times as much: ${message}`).toBeLessThan(5.2);
        });

        test(`An IES point light reads its profile at the poles (${material}, ${engineName})`, async ({ page }) => {
            await preparePageAsync(page, engineName);
            // A quarter turn of the parent around X points the light's vertical angle 0 (local -Y) at the wall, the other way
            // its vertical angle 180, where the profile is 1 and 0.2, compared with a point light without a profile.
            const withoutProfile = await renderCaseAsync(page, { material, pitch: 0, shadow: false, withoutProfile: true, anisotropy });
            const nadir = await renderCaseAsync(page, { material, pitch: -Math.PI / 2, shadow: false, anisotropy });
            const zenith = await renderCaseAsync(page, { material, pitch: Math.PI / 2, shadow: false, anisotropy });
            const message = JSON.stringify({ withoutProfile: withoutProfile.center, nadir: nadir.center, zenith: zenith.center });

            expect(nadir.defines, message).toContain("#define IESLIGHTTEXTURE0");
            expect(withoutProfile.center, message).toBeGreaterThan(0.001);
            // A texture that wraps blends the two poles there, giving about 0.6 for both.
            expect(nadir.center / withoutProfile.center, `the vertical angle 0 reads 1: ${message}`).toBeCloseTo(1, 2);
            expect(zenith.center / withoutProfile.center, `the vertical angle 180 reads 0.2: ${message}`).toBeCloseTo(0.2, 2);
        });

        test(`An IES point light reads the horizontal angles 90 and 270 (${material}, ${engineName})`, async ({ page }) => {
            await preparePageAsync(page, engineName);
            // The wall straight ahead (+Z) is at the horizontal angle 90 of the light, counterclockwise from its local X seen
            // from above, and at 270 with the parent turned half a turn around Y. Both directions have an x of 0 in the light's
            // photometric frame. The profile has 0.6 at 90 and 0.3 at 270.
            const at90 = await renderCaseAsync(page, { material, pitch: 0, shadow: false, profile: "asymmetric", anisotropy });
            const at270 = await renderCaseAsync(page, { material, pitch: 0, yaw: Math.PI, shadow: false, profile: "asymmetric", anisotropy });
            const message = JSON.stringify({ at90: at90.center, at270: at270.center });

            expect(at90.defines, message).toContain("#define IESLIGHTTEXTURE0");
            expect(at270.center, message).toBeGreaterThan(0.001);
            expect(at90.center / at270.center, `the horizontal angle 90 is twice as bright as 270: ${message}`).toBeCloseTo(2, 1);
        });
    }

    test(`An IES point light casts shadows from its cube shadow map (${engineName})`, async ({ page }) => {
        await preparePageAsync(page, engineName);
        const lit = await renderCaseAsync(page, { material: "pbr", pitch: 0, shadow: false, anisotropy });
        const shadowed = await renderCaseAsync(page, { material: "pbr", pitch: 0, shadow: true, anisotropy });
        const message = JSON.stringify({ lit, shadowed });

        expect(shadowed.defines, message).toContain("#define IESLIGHTTEXTURE0");
        expect(shadowed.defines, message).toContain("#define SHADOWCUBE0");
        // The profile shapes the light that reaches the wall, and the box hides the light from the point below.
        expect(lit.below / lit.above, message).toBeGreaterThan(4.8);
        expect(shadowed.above / lit.above, `the point above is out of the shadow: ${message}`).toBeCloseTo(1, 2);
        expect(shadowed.below, `the point below is in the shadow: ${message}`).toBeLessThan(lit.below * 0.05);
    });
}
