import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// How long each case may take to compile its shaders and load its profile before the test fails.
const ReadyTimeoutMs = 10000;

// Size of the square render target. With the orthographic camera's half size of 2.05, each pixel covers 0.1, the center
// pixel sees x = 0 and the pixels 10 to each side see x = -1 and x = 1.
const TargetSize = 41;

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/** The engines the tests run on: WebGL1 runs in the WebGL2 project, with WebGL2 disabled. */
export type IESEngineName = "webgl1" | "webgl2" | "webgpu";

/** The materials that support IES profiles. */
export type IESMaterialKind = "standard" | "pbr" | "openpbr" | "node";

/**
 * A type C profile without horizontal symmetry: the same at every vertical angle from 0 to 90 degrees, with relative
 * intensities of 1, 0.6, 0.1 and 0.3 at the horizontal angles 0, 90, 180 and 270.
 */
const AsymmetricProfile = `IES:LM-63-2002
[TEST] Asymmetric horizontal profile
TILT=NONE
1 1000 1 2 5 1 1 0 0 0
1 1 10
0 90
0 90 180 270 360
10 10
6 6
1 1
3 3
10 10`;

/** A rotationally symmetric profile that falls linearly from 1 straight down (the vertical angle 0) to 0.25 straight up. */
const PolesProfile = `IES:LM-63-2002
[TEST] Different poles
TILT=NONE
1 1000 1 2 1 1 1 0 0 0
1 1 10
0 180
0
4 1`;

/** A setup to render. */
interface IIESCase {
    /** The material of the wall. */
    material: IESMaterialKind;
    /** The rotation around Z of the parent of the light, which turns the profile around the light's direction. */
    roll: number;
    /** The profile of the light, or none for a spot light without one. */
    profile: "asymmetric" | "poles" | "none";
    /** Whether the light points away from the wall, along -Z, instead of at it. */
    away?: boolean;
}

/** What a case rendered. */
interface IIESResult {
    /** The defines of the effect that drew the wall. */
    defines: string;
    /** The red channel of the wall at x = -1, in the space the material lights in. */
    left: number;
    /** The red channel of the wall at x = 1, in the space the material lights in. */
    right: number;
    /** The red channel of the wall at x = 0, on the light's axis, in the space the material lights in. */
    center: number;
}

/**
 * Loads Babylon.js in the page and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 */
async function preparePageAsync(page: Page, engineName: IESEngineName): Promise<void> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
    const floatRender = await page.evaluate(() => window.engine!.getCaps().textureFloatRender);
    test.skip(!floatRender, "These tests read linear values from a float render target");
}

/**
 * Renders a white wall at z = 1 lit by an IES spot light at the origin that points at it, seen by an orthographic camera from
 * the side of the light, and reads the wall at x = -1 and x = 1, both 45 degrees from the light's direction.
 * @param page a page prepared by preparePageAsync
 * @param iesCase the setup to render
 * @returns what the case rendered
 */
async function renderCaseAsync(page: Page, iesCase: IIESCase): Promise<IIESResult> {
    return await page.evaluate(
        async ({ iesCase, profiles, readyTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            const engine = window.engine!;
            const scene = new BABYLON.Scene(engine);
            // A blue background, so that a wall that isn't drawn reads as dark in the red channel.
            scene.clearColor = new BABYLON.Color4(0, 0, 1, 1);
            // Leave the output linear: the materials skip image processing when a post process is expected to apply it.
            scene.imageProcessingConfiguration.applyByPostProcess = true;

            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -10), scene);
            camera.setTarget(BABYLON.Vector3.Zero());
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

            const parent = new BABYLON.TransformNode("parent", scene);
            parent.rotation.z = iesCase.roll;
            // StandardMaterial keeps the cone test with a profile: a cone of a full turn reaches the wall behind the light.
            const angle = iesCase.away ? 2 * Math.PI : Math.PI;
            const light = new BABYLON.SpotLight("spot", BABYLON.Vector3.Zero(), new BABYLON.Vector3(0, 0, iesCase.away ? -1 : 1), angle, 1, scene);
            light.parent = parent;
            light.range = 1000;
            light.specular = new BABYLON.Color3(0, 0, 0);
            // The default invertY, which must not flip the horizontal angles
            const profileTexture =
                iesCase.profile === "none"
                    ? null
                    : new BABYLON.Texture(
                          "profile",
                          scene,
                          // The default mipmaps of the poles profile, and none for the other, which the glTF loader uses
                          iesCase.profile === "asymmetric",
                          undefined,
                          undefined,
                          null,
                          null,
                          new TextEncoder().encode(profiles[iesCase.profile]),
                          true,
                          undefined,
                          undefined,
                          undefined,
                          undefined,
                          ".ies"
                      );
            light.iesProfileTexture = profileTexture;

            switch (iesCase.material) {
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

            const deadline = performance.now() + readyTimeoutMs;
            while ((profileTexture && !profileTexture.isReady()) || !target.isReadyForRendering()) {
                if (performance.now() > deadline) {
                    throw new Error(`The "${iesCase.material}" case did not become ready within ${readyTimeoutMs} ms`);
                }
                scene.incrementRenderId();
                await new Promise((resolve) => setTimeout(resolve, 16));
            }
            // The render target renders outside of the scene's render, which computes the world matrices.
            parent.computeWorldMatrix(true);
            wall.computeWorldMatrix(true);
            target.render();

            const row = Math.floor(size / 2);
            const pixels = (await target.readPixels(0, 0, null, true, false, 0, row, size, 1)) as Float32Array | null;
            if (!pixels) {
                throw new Error("The render target could not be read");
            }
            const defines = wall.subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect?.defines ?? "";
            // StandardMaterial lights in gamma space and converts its output to linear space for the post process: undo it.
            const toLightingSpace = (value: number) => (iesCase.material === "standard" ? Math.pow(value, 1 / 2.2) : value);
            const result = {
                defines,
                left: toLightingSpace(pixels[(row - 10) * 4]),
                right: toLightingSpace(pixels[(row + 10) * 4]),
                center: toLightingSpace(pixels[row * 4]),
            };
            scene.dispose();
            return result;
        },
        { iesCase, profiles: { asymmetric: AsymmetricProfile, poles: PolesProfile }, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Registers the IES profile tests.
 * @param engineName the engine to run the tests with
 */
export function evaluateIESProfileTests(engineName: IESEngineName) {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    // OpenPBRMaterial needs WebGL2
    const materials: IESMaterialKind[] = engineName === "webgl1" ? ["standard", "pbr", "node"] : ["standard", "pbr", "openpbr", "node"];
    for (const material of materials) {
        test(`An IES spot light lights a wall by the horizontal angles of its profile (${material}, ${engineName})`, async ({ page }) => {
            await preparePageAsync(page, engineName);
            // The light points at the wall along +Z. Its horizontal angle 0 is along its local X axis, so the wall at x = 1 gets
            // the intensity of the horizontal angle 0 and the wall at x = -1 that of 180, ten times less. A quarter turn of the
            // parent around Z takes the horizontal angle 0 to +Y and 90, counterclockwise seen from behind the light, to -X: the
            // wall at x = -1 then gets the intensity of 90 and the wall at x = 1 that of 270, half as much.
            const unrolled = await renderCaseAsync(page, { material, roll: 0, profile: "asymmetric" });
            const rolled = await renderCaseAsync(page, { material, roll: Math.PI / 2, profile: "asymmetric" });
            const message = JSON.stringify({ unrolled: { left: unrolled.left, right: unrolled.right }, rolled: { left: rolled.left, right: rolled.right } });

            // The profile must be in use, and the wall lit, so that the ratios below measure the profile.
            expect(unrolled.defines, message).toContain("#define IESLIGHTTEXTURE0");
            expect(unrolled.left, message).toBeGreaterThan(0.001);
            expect(rolled.right, message).toBeGreaterThan(0.001);
            // About 9.8 and 0.5, the profile at the angles of the texels around 0, 180, 90 and 270. A profile sampled at the
            // horizontal angle 0 only gives 1 for both.
            expect(unrolled.right / unrolled.left, `x = 1 gets the horizontal angle 0 and x = -1 the angle 180: ${message}`).toBeGreaterThan(9.3);
            expect(unrolled.right / unrolled.left, `x = 1 gets the horizontal angle 0 and x = -1 the angle 180: ${message}`).toBeLessThan(10.3);
            expect(rolled.right / rolled.left, `x = 1 gets the horizontal angle 270 and x = -1 the angle 90: ${message}`).toBeGreaterThan(0.48);
            expect(rolled.right / rolled.left, `x = 1 gets the horizontal angle 270 and x = -1 the angle 90: ${message}`).toBeLessThan(0.52);
        });

        test(`An IES spot light reads its profile at the poles (${material}, ${engineName})`, async ({ page }) => {
            await preparePageAsync(page, engineName);
            // The profile is 1 at the vertical angle 0 and 0.25 at 180. The wall on the light's axis is at the vertical angle 0
            // when the light points at it and at 180 when it points away, at the same distance and angle as for a spot light
            // without a profile pointing at it, which lights it fully.
            const withoutProfile = await renderCaseAsync(page, { material, roll: 0, profile: "none" });
            const towards = await renderCaseAsync(page, { material, roll: 0, profile: "poles" });
            const away = await renderCaseAsync(page, { material, roll: 0, profile: "poles", away: true });
            const message = JSON.stringify({ withoutProfile: withoutProfile.center, towards: towards.center, away: away.center });

            expect(towards.defines, message).toContain("#define IESLIGHTTEXTURE0");
            expect(withoutProfile.center, message).toBeGreaterThan(0.001);
            // A texture that wraps blends the two poles there, giving about 0.63 for both.
            expect(towards.center / withoutProfile.center, `the vertical angle 0 reads 1: ${message}`).toBeCloseTo(1, 2);
            expect(away.center / withoutProfile.center, `the vertical angle 180 reads 0.25: ${message}`).toBeCloseTo(0.25, 2);
        });
    }

    test(`A profile loaded from an .ies file binds at an anisotropic level of 1, which isn't set again (${engineName})`, async ({ page }) => {
        test.skip(engineName === "webgpu", "WebGL texture parameters");
        await page.route("**/anisotropy-profile.ies", async (route) => await route.fulfill({ contentType: "application/octet-stream", body: PolesProfile }));
        await preparePageAsync(page, engineName);
        const result = await page.evaluate(
            async ({ url, readyTimeoutMs }) => {
                const BABYLON = window.BABYLON;
                const engine = window.engine!;
                const gl = (engine as unknown as { _gl: WebGLRenderingContext })._gl;
                const extension = engine.getCaps().textureAnisotropicFilterExtension;
                if (!extension) {
                    return null;
                }
                const scene = new BABYLON.Scene(engine);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -10), scene);
                const wall = BABYLON.MeshBuilder.CreatePlane("wall", { size: 10 }, scene);
                wall.position.z = 1;
                wall.material = new BABYLON.StandardMaterial("standard", scene);
                const light = new BABYLON.SpotLight("spot", BABYLON.Vector3.Zero(), new BABYLON.Vector3(0, 0, 1), Math.PI, 1, scene);
                const profile = new BABYLON.Texture(url, scene);
                light.iesProfileTexture = profile;
                const target = new BABYLON.RenderTargetTexture("target", 8, scene);
                target.activeCamera = camera;
                target.renderList = [wall];
                wall.computeWorldMatrix(true);
                const deadline = performance.now() + readyTimeoutMs;
                while (!profile.isReady() || !target.isReadyForRendering()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The profile did not become ready within ${readyTimeoutMs} ms`);
                    }
                    scene.incrementRenderId();
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                target.render();

                // Count the anisotropy settings of the next draws, which bind the profile again
                let anisotropySettings = 0;
                const texParameterf = gl.texParameterf.bind(gl);
                gl.texParameterf = (textureTarget: number, parameter: number, value: number) => {
                    if (parameter === extension.TEXTURE_MAX_ANISOTROPY_EXT) {
                        anisotropySettings++;
                    }
                    texParameterf(textureTarget, parameter, value);
                };
                for (let draw = 0; draw < 3; draw++) {
                    scene.incrementRenderId();
                    target.render();
                }
                gl.texParameterf = texParameterf;

                const internalTexture = profile.getInternalTexture()!;
                gl.bindTexture(gl.TEXTURE_2D, internalTexture._hardwareTexture!.underlyingResource as WebGLTexture);
                const level = gl.getTexParameter(gl.TEXTURE_2D, extension.TEXTURE_MAX_ANISOTROPY_EXT) as number;
                const result = { level, anisotropySettings, textureLevel: profile.anisotropicFilteringLevel };
                scene.dispose();
                return result;
            },
            { url: getGlobalConfig().baseUrl + "/anisotropy-profile.ies", readyTimeoutMs: ReadyTimeoutMs }
        );
        test.skip(!result, "No anisotropic filtering extension");

        // The texture keeps its own, default, level; the engine binds the profile at 1 and keeps it there
        expect(result!.textureLevel).toBe(4);
        expect(result!.level, JSON.stringify(result)).toBe(1);
        expect(result!.anisotropySettings, JSON.stringify(result)).toBe(0);
    });

    test(`Two default loads of the same IES file share one texture (${engineName})`, async ({ page }) => {
        await page.route("**/shared-profile.ies", async (route) => await route.fulfill({ contentType: "application/octet-stream", body: PolesProfile }));
        await preparePageAsync(page, engineName);
        const result = await page.evaluate(
            async ({ url, readyTimeoutMs }) => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                const first = new BABYLON.Texture(url, scene);
                const deadline = performance.now() + readyTimeoutMs;
                while (!first.isReady()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The profile did not load within ${readyTimeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                // A second light with the same profile, created the same way once the first has loaded
                const second = new BABYLON.Texture(url, scene);
                const shared = { loaded: !!first.getInternalTexture(), shared: first.getInternalTexture() === second.getInternalTexture() };
                scene.dispose();
                return shared;
            },
            { url: getGlobalConfig().baseUrl + "/shared-profile.ies", readyTimeoutMs: ReadyTimeoutMs }
        );

        expect(result.loaded).toBe(true);
        expect(result.shared, "the second load finds the first in the texture cache").toBe(true);
    });
}
