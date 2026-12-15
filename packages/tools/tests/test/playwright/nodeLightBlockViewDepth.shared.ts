import { expect, test, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** How the LightBlock of a case is set up. */
type LightBlockCase = {
    /** The handedness of the scene */
    useRightHandedSystem: boolean;
    /** Whether the block computes the lighting in the fragment shader only */
    generateOnlyFragmentCode: boolean;
};

/** What a LightBlock without a view input, lit by clustered lights, drew. */
type LightBlockResult = {
    /** Whether the engine supports clustered lights */
    supported: boolean;
    /** The defines of the effect that drew the plane */
    defines: string;
    /** Whether the view input of the block is connected */
    viewConnected: boolean;
    /** The green channel at the center of the plane (the clear color has no green) */
    green: number;
    gpuErrors: string[];
};

/**
 * Render a white plane with a node material whose LightBlock has no view input, lit by a clustered light container of point lights
 * at several depths between the camera and the plane, and read back the center of the plane. Only a light of the right depth slice
 * reaches the plane, so the lighting depends on the view depth the block computes.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @param lightBlockCase how the LightBlock is set up
 * @returns the effect's defines and the green channel at the center of the plane
 */
const renderAsync = async (page: Page, engineName: "webgl2" | "webgpu", lightBlockCase: LightBlockCase): Promise<LightBlockResult> => {
    const baseUrl = getGlobalConfig().baseUrl;
    await page.goto(baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName, baseUrl });

    try {
        return await page.evaluate(async ({ useRightHandedSystem, generateOnlyFragmentCode }) => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            const scene = new B.Scene(engine);
            scene.useRightHandedSystem = useRightHandedSystem;
            scene.clearColor = new B.Color4(0, 0, 1, 1);
            // In front of the plane, which faces -z, in both handednesses
            const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -4), scene);
            camera.setTarget(B.Vector3.Zero());
            camera.minZ = 0.1;
            camera.maxZ = 100;

            // Lights close to the plane, which light it, and lights far from it, which don't: the depth slice of a fragment holds
            // only the lights whose range reaches its depth, so a wrong view depth picks a slice without the lights of the plane
            const lights = [];
            for (const z of [-0.3, -3]) {
                const light = new B.PointLight("point " + z, new B.Vector3(0, 0, z), scene);
                light.range = 0.6;
                light.diffuse = new B.Color3(1, 1, 1);
                light.specular = new B.Color3(0, 0, 0);
                lights.push(light);
            }
            const container = new B.ClusteredLightContainer("clustered lights", lights, scene);
            if (!container.isSupported) {
                return { supported: false, defines: "", viewConnected: false, green: 0, gpuErrors };
            }

            const material = new B.NodeMaterial("lighting", scene, { shaderLanguage: engine.isWebGPU ? B.ShaderLanguage.WGSL : B.ShaderLanguage.GLSL });
            material.backFaceCulling = false;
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

            const lighting = new B.LightBlock("lighting");
            if (generateOnlyFragmentCode) {
                // As the property page of the editor does
                lighting.generateOnlyFragmentCode = true;
                lighting._setInitialTarget(B.NodeMaterialBlockTargets.Fragment);
                lighting.worldPosition.target = B.NodeMaterialBlockTargets.Fragment;
            }
            worldPosition.output.connectTo(lighting.worldPosition);
            worldNormal.output.connectTo(lighting.worldNormal);
            const fragmentOutput = new B.FragmentOutputBlock("fragment output");
            lighting.diffuseOutput.connectTo(fragmentOutput.rgb);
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

            // Render through the engine's render loop, which begins and ends each frame, and read the canvas during a frame: a WebGPU
            // canvas texture cannot be read once the frame is presented. The clustered lights are sorted in the first frames.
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
            // The same in RGBA and BGRA readbacks
            const green = ((await read!) as Uint8Array)[1];

            return { supported: true, defines: plane.subMeshes[0].effect!.defines, viewConnected: lighting.view.isConnected, green, gpuErrors };
        }, lightBlockCase);
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * The tests of the view depth that a LightBlock without a view input computes for clustered lights.
 * @param engineName "webgl2" or "webgpu"
 */
export const testNodeLightBlockViewDepth = (engineName: "webgl2" | "webgpu") => {
    const cases: [string, LightBlockCase][] = [
        ["left-handed", { useRightHandedSystem: false, generateOnlyFragmentCode: false }],
        ["right-handed", { useRightHandedSystem: true, generateOnlyFragmentCode: false }],
        ["left-handed, fragment only", { useRightHandedSystem: false, generateOnlyFragmentCode: true }],
        ["right-handed, fragment only", { useRightHandedSystem: true, generateOnlyFragmentCode: true }],
    ];
    for (const [name, lightBlockCase] of cases) {
        test(`A LightBlock without a view input lights a plane with clustered lights (${name})`, async ({ page }) => {
            const result = await renderAsync(page, engineName, lightBlockCase);
            test.skip(!result.supported, "Clustered lights are not supported");

            expect(result.gpuErrors).toEqual([]);
            expect(result.viewConnected).toBe(false);
            // The effect reads the view depth for its clustered lights...
            expect(result.defines).toContain("#define CLUSTLIGHT0\n");
            expect(result.defines).toMatch(/#define CLUSTLIGHT_BATCH [1-9]/);
            // ...and the lights of the plane's depth slice light it (the clear color has no green)
            expect(result.green).toBeGreaterThan(64);
        });
    }
};
