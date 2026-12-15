import { expect, test, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** What a node material PBR block lit by a rect area light did. */
type NodePBRAreaLightResult = {
    /** The defines of the effect that drew the plane. */
    defines: string;
    /** The samplers of that effect, which the engine keeps only for those the compiled shaders declare. */
    samplers: string[];
    /** The green channel at the center of the plane: the plane is white and the clear color blue. */
    green: number;
    gpuErrors: string[];
};

/**
 * Render a white plane with a node material PBR block, lit by a rect area light in front of it, and read back the effect's
 * samplers and the center of the plane.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @returns the effect's defines and samplers, and the color of the plane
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

            // The LTC tables of area lights would load from the CDN: use constant ones (the identity transform) instead
            const ltcTexture = () => B.RawTexture.CreateRGBATexture(new Uint8Array([255, 0, 0, 255]), 1, 1, scene, false, false, B.Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            (scene as unknown as { _ltcTextures: unknown })._ltcTextures = { LTC1: ltcTexture(), LTC2: ltcTexture() };
            // A rect area light emits toward -z: turn it around, so that from between the camera and the plane it lights the plane
            const pivot = new B.TransformNode("pivot", scene);
            pivot.rotation.y = Math.PI;
            const light = new B.RectAreaLight("area", new B.Vector3(0, 0, 1), 4, 4, scene);
            light.parent = pivot;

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
            const metallic = new B.InputBlock("metallic", undefined, B.NodeMaterialBlockConnectionPointTypes.Float);
            metallic.value = 0;
            metallic.output.connectTo(pbr.metallic);
            const roughness = new B.InputBlock("roughness", undefined, B.NodeMaterialBlockConnectionPointTypes.Float);
            roughness.value = 0.5;
            roughness.output.connectTo(pbr.roughness);
            const fragmentOutput = new B.FragmentOutputBlock("fragment output");
            pbr.lighting.connectTo(fragmentOutput.rgb);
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
            let framesLeft = 5;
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
            const pixel = (await read!) as Uint8Array;

            const effect = plane.subMeshes[0].effect!;
            return {
                defines: effect.defines,
                samplers: effect.getSamplers().slice(),
                // The same in RGBA and BGRA readbacks
                green: pixel[1],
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
        // ...and the engine found them among the samplers the material listed, so it binds the textures the area light sets
        expect(result.samplers).toContain("areaLightsLTC1Sampler");
        expect(result.samplers).toContain("areaLightsLTC2Sampler");
        // The area light lights the plane, which is drawn
        expect(result.green).toBeGreaterThan(30);
    });
};
