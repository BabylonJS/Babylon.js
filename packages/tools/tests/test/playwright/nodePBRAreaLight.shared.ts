import { expect, test, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** What a node material PBR block lit by a rect area light did. */
type NodePBRAreaLightResult = {
    /** The defines of the effect that drew the plane. */
    defines: string;
    /** The samplers of that effect, which the engine keeps only for those the compiled shaders declare. */
    samplers: string[];
    /** The green channel of the direct specular light at the center of the plane, with each pair of LTC textures. */
    specular: {
        /** LTC1 is the identity transform and LTC2 a Fresnel scale of 1 */
        identity: number;
        /** LTC2 halves the Fresnel scale */
        halfFresnel: number;
        /** LTC1 squeezes the light along the tangent of the plane */
        squeezed: number;
    };
    gpuErrors: string[];
};

/**
 * Render a white metallic plane with a node material PBR block whose output is the direct specular light, lit by a rect area
 * light in front of it, once for each of several constant LTC textures, and read back the effect's samplers and the center of
 * the plane. Only the LTC lookups shape the specular light of an area light: its diffuse light uses the identity transform.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @returns the effect's defines and samplers, and the specular light of the plane with each pair of LTC textures
 */
const renderNodePBRAreaLightAsync = async (page: Page, engineName: "webgl2" | "webgpu"): Promise<NodePBRAreaLightResult> => {
    const baseUrl = getGlobalConfig().baseUrl;
    await page.goto(baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName, baseUrl });

    try {
        return await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            const scene = new B.Scene(engine);
            scene.clearColor = new B.Color4(0, 0, 1, 1);
            const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -3), scene);
            camera.setTarget(B.Vector3.Zero());

            // The LTC tables of area lights would load from the CDN: use constant ones instead. LTC1 holds the inverse transform
            // (m00, m02, m20, m22) and LTC2 the Fresnel scale and bias that multiply the specular light.
            const ltcTexture = (texel: number[]) => B.RawTexture.CreateRGBATexture(new Uint8Array(texel), 1, 1, scene, false, false, B.Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            const identity = ltcTexture([255, 0, 0, 255]);
            const fullFresnel = ltcTexture([255, 0, 0, 255]);
            const halfFresnel = ltcTexture([128, 0, 0, 255]);
            const squeezed = ltcTexture([64, 0, 0, 255]);
            const ltcTextures = { LTC1: identity, LTC2: fullFresnel };
            // The area light binds the textures of the scene at every draw
            (scene as unknown as { _ltcTextures: typeof ltcTextures })._ltcTextures = ltcTextures;

            // A rect area light emits toward -z: turn it around, so that from between the camera and the plane it lights the plane
            const pivot = new B.TransformNode("pivot", scene);
            pivot.rotation.y = Math.PI;
            const light = new B.RectAreaLight("area", new B.Vector3(0, 0, 1), 2, 2, scene);
            light.parent = pivot;
            // At its default intensity, the 2 x 2 light 1 unit away leaves the specular light of the plane below 1, so that halving it shows

            // WebGPU compiles the native WGSL of node materials: the GLSL of area lights, which passes samplers to functions, does not convert
            const material = new B.NodeMaterial("node pbr", scene, { shaderLanguage: engine.isWebGPU ? B.ShaderLanguage.WGSL : B.ShaderLanguage.GLSL });
            const position = new B.InputBlock("position");
            position.setAsAttribute("position");
            const normal = new B.InputBlock("normal");
            normal.setAsAttribute("normal");
            const world = new B.InputBlock("world");
            world.setAsSystemValue(B.NodeMaterialSystemValues.World);
            const viewProjection = new B.InputBlock("viewProjection");
            viewProjection.setAsSystemValue(B.NodeMaterialSystemValues.ViewProjection);
            const worldPosition = new B.TransformBlock("world position");
            position.output.connectTo(worldPosition.vector);
            world.output.connectTo(worldPosition.transform);
            const worldNormal = new B.TransformBlock("world normal");
            normal.output.connectTo(worldNormal.vector);
            world.output.connectTo(worldNormal.transform);
            const clipPosition = new B.TransformBlock("clip position");
            worldPosition.output.connectTo(clipPosition.vector);
            viewProjection.output.connectTo(clipPosition.transform);
            const vertexOutput = new B.VertexOutputBlock("vertex output");
            clipPosition.output.connectTo(vertexOutput.vector);

            const pbr = new B.PBRMetallicRoughnessBlock("pbr");
            worldPosition.output.connectTo(pbr.worldPosition);
            worldNormal.output.connectTo(pbr.worldNormal);
            const baseColor = new B.InputBlock("base color", undefined, B.NodeMaterialBlockConnectionPointTypes.Color3);
            baseColor.value = new B.Color3(1, 1, 1);
            baseColor.output.connectTo(pbr.baseColor);
            // A white metal reflects everything specularly (F0 = 1), so the specular light is the LTC integral times the Fresnel scale
            const metallic = new B.InputBlock("metallic", undefined, B.NodeMaterialBlockConnectionPointTypes.Float);
            metallic.value = 1;
            metallic.output.connectTo(pbr.metallic);
            const roughness = new B.InputBlock("roughness", undefined, B.NodeMaterialBlockConnectionPointTypes.Float);
            roughness.value = 0.5;
            roughness.output.connectTo(pbr.roughness);
            const fragmentOutput = new B.FragmentOutputBlock("fragment output");
            pbr.specularDir.connectTo(fragmentOutput.rgb);
            material.addOutputNode(vertexOutput);
            material.addOutputNode(fragmentOutput);
            material.build();

            const plane = B.MeshBuilder.CreatePlane("plane", { size: 2 }, scene);
            plane.material = material;
            // Fail on a compilation error instead of waiting for a scene that never gets ready
            await new Promise<void>((resolve, reject) => {
                material.onError = (_effect, errors) => reject(new Error(errors));
                scene.whenReadyAsync().then(resolve, reject);
            });

            // Render through the engine's render loop, which begins and ends each frame, and read the canvas during a
            // frame: a WebGPU canvas texture cannot be read once the frame is presented.
            const renderGreenAsync = async () => {
                let framesLeft = 3;
                let read: Promise<ArrayBufferView> | null = null;
                await new Promise<void>((resolve, reject) => {
                    engine.runRenderLoop(() => {
                        try {
                            if (--framesLeft === 0) {
                                scene.onAfterRenderObservable.addOnce(() => {
                                    read = engine.readPixels(Math.floor(engine.getRenderWidth() / 2), Math.floor(engine.getRenderHeight() / 2), 1, 1);
                                });
                            }
                            scene.render();
                            if (framesLeft === 0) {
                                engine.stopRenderLoop();
                                resolve();
                            }
                        } catch (error) {
                            engine.stopRenderLoop();
                            reject(error);
                        }
                    });
                });
                // The same in RGBA and BGRA readbacks
                return ((await read!) as Uint8Array)[1];
            };

            const specularIdentity = await renderGreenAsync();
            ltcTextures.LTC2 = halfFresnel;
            const specularHalfFresnel = await renderGreenAsync();
            ltcTextures.LTC2 = fullFresnel;
            ltcTextures.LTC1 = squeezed;
            const specularSqueezed = await renderGreenAsync();

            const effect = plane.subMeshes[0].effect!;
            return {
                defines: effect.defines,
                samplers: effect.getSamplers().slice(),
                specular: { identity: specularIdentity, halfFresnel: specularHalfFresnel, squeezed: specularSqueezed },
                gpuErrors,
            };
        });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * The tests of a node material PBR block lit by a rect area light.
 * @param engineName "webgl2" or "webgpu"
 */
export const testNodePBRAreaLight = (engineName: "webgl2" | "webgpu") => {
    test("A node material PBR block can bind the LTC textures of a rect area light", async ({ page }) => {
        const result = await renderNodePBRAreaLightAsync(page, engineName);

        expect(result.gpuErrors).toEqual([]);
        // The effect samples the LTC textures...
        expect(result.defines).toContain("#define AREALIGHTUSED\n");
        expect(result.defines).toContain("#define SPECULARTERM\n");
        // ...and the engine found them among the samplers the material listed: WebGL binds only those (WebGPU also binds the
        // textures of the shader that are not listed, so only the list tells the fix apart there)
        expect(result.samplers).toContain("areaLightsLTC1Sampler");
        expect(result.samplers).toContain("areaLightsLTC2Sampler");

        // The area light lights the plane specularly, below saturation (the clear color has no green)
        const { identity, halfFresnel, squeezed } = result.specular;
        expect(identity).toBeGreaterThan(100);
        expect(identity).toBeLessThan(250);
        // The specular light follows the LTC textures the area light binds: half the Fresnel scale halves it...
        expect(Math.abs(halfFresnel - identity * (128 / 255))).toBeLessThanOrEqual(3);
        // ...and a squeezed transform changes it
        expect(Math.abs(squeezed - identity)).toBeGreaterThan(10);
    });
};
