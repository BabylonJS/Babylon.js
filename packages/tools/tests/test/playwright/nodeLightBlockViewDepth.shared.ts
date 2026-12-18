import { expect, test, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** How the LightBlock of a case is set up. */
type LightBlockCase = {
    /** The handedness of the scene */
    useRightHandedSystem: boolean;
    /** Whether the block computes the lighting in the fragment shader only */
    generateOnlyFragmentCode: boolean;
    /** The light assigned to the block: none (it lights with every light of the scene), the clustered light container, or a point light */
    assign: "none" | "container" | "point";
    /** Whether a light is close enough to the plane to light it: without one, the plane stays dark */
    nearLight: boolean;
};

/** What a LightBlock without a view input, lit by clustered lights, drew. */
type LightBlockResult = {
    /** Whether the engine supports clustered lights */
    supported: boolean;
    /** The defines of the effect that drew the plane */
    defines: string;
    /** The samplers of that effect, which the engine keeps only for those the compiled shaders declare */
    samplers: string[];
    /** Whether the view input of the block is connected */
    viewConnected: boolean;
    /** The green channel at the center of the plane */
    green: number;
    gpuErrors: string[];
};

/**
 * Render a white plane with a node material whose LightBlock has no view input, lit by a clustered light container of point lights
 * at several depths between the camera and the plane (or by a single point light), and read back the center of the plane. Only a
 * light of the right depth slice reaches the plane, so the lighting depends on the view depth the block computes.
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
        return await page.evaluate(async ({ useRightHandedSystem, generateOnlyFragmentCode, assign, nearLight }) => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            const scene = new B.Scene(engine);
            scene.useRightHandedSystem = useRightHandedSystem;
            // A green that neither the lit nor the dark plane has (the same in RGBA and BGRA readbacks), so that the plane must cover the
            // center of the canvas
            scene.clearColor = new B.Color4(0.25, 0.75, 0.25, 1);
            // In front of the plane, which faces -z, in both handednesses
            const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -4), scene);
            camera.setTarget(B.Vector3.Zero());
            camera.minZ = 0.1;
            camera.maxZ = 100;

            // A light close to the plane, which lights it, and one far from it, which doesn't: the depth slice of a fragment holds
            // only the lights whose range reaches its depth, so a wrong view depth picks a slice without the light of the plane. At
            // 0.3 from the plane, half its range, the near light lights it with half its color.
            const createLight = (z: number) => {
                const light = new B.PointLight("point " + z, new B.Vector3(0, 0, z), scene);
                light.range = 0.6;
                light.diffuse = new B.Color3(1, 1, 1);
                light.specular = new B.Color3(0, 0, 0);
                return light;
            };
            const nearZ = nearLight ? -0.3 : -3;
            const point = assign === "point" ? createLight(nearZ) : null;
            const container = assign === "point" ? null : new B.ClusteredLightContainer("clustered lights", [createLight(nearZ), createLight(-3)], scene);
            if (assign !== "none") {
                // A light of the scene that the block must not light with: as close to the plane as the near light, with half its green,
                // it would give the plane 64 alone or 192 with the assigned light, so the assigned light alone is the only way to 128
                const unassigned = new B.PointLight("unassigned", new B.Vector3(0, 0, -0.3), scene);
                unassigned.range = 0.6;
                unassigned.diffuse = new B.Color3(0, 0.5, 0);
                unassigned.specular = new B.Color3(0, 0, 0);
            }
            if (container && !container.isSupported) {
                return { supported: false, defines: "", samplers: [], viewConnected: false, green: 0, gpuErrors };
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
            lighting.light = assign === "container" ? container : point;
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

            const effect = plane.subMeshes[0].effect!;
            return { supported: true, defines: effect.defines, samplers: effect.getSamplers().slice(), viewConnected: lighting.view.isConnected, green, gpuErrors };
        }, lightBlockCase);
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * The tests of the view depth that a LightBlock without a view input computes for clustered lights, and of the lights assigned to
 * the block.
 * @param engineName "webgl2" or "webgpu"
 */
export const testNodeLightBlockViewDepth = (engineName: "webgl2" | "webgpu") => {
    const lit = { assign: "none", nearLight: true } as const;
    const cases: [string, LightBlockCase][] = [
        ["left-handed", { useRightHandedSystem: false, generateOnlyFragmentCode: false, ...lit }],
        ["right-handed", { useRightHandedSystem: true, generateOnlyFragmentCode: false, ...lit }],
        ["left-handed, fragment only", { useRightHandedSystem: false, generateOnlyFragmentCode: true, ...lit }],
        ["right-handed, fragment only", { useRightHandedSystem: true, generateOnlyFragmentCode: true, ...lit }],
        ["no light near the plane", { useRightHandedSystem: false, generateOnlyFragmentCode: false, assign: "none", nearLight: false }],
        ["assigned the container", { useRightHandedSystem: false, generateOnlyFragmentCode: false, assign: "container", nearLight: true }],
        ["assigned the container, right-handed, fragment only", { useRightHandedSystem: true, generateOnlyFragmentCode: true, assign: "container", nearLight: true }],
        ["assigned the container, no light near the plane", { useRightHandedSystem: false, generateOnlyFragmentCode: false, assign: "container", nearLight: false }],
        ["assigned a point light", { useRightHandedSystem: false, generateOnlyFragmentCode: false, assign: "point", nearLight: true }],
    ];
    for (const [name, lightBlockCase] of cases) {
        test(`A LightBlock without a view input lights a plane with its lights (${name})`, async ({ page }) => {
            const result = await renderAsync(page, engineName, lightBlockCase);
            test.skip(!result.supported, "Clustered lights are not supported");

            expect(result.gpuErrors).toEqual([]);
            expect(result.viewConnected).toBe(false);
            if (lightBlockCase.assign === "point") {
                expect(result.defines).toContain("#define POINTLIGHT0\n");
                expect(result.defines).not.toMatch(/#define CLUSTLIGHT\d|#define CLUSTLIGHT_BATCH [1-9]/);
            } else {
                // The effect reads the view depth for its clustered lights...
                expect(result.defines).toContain("#define CLUSTLIGHT0\n");
                expect(result.defines).toMatch(/#define CLUSTLIGHT_BATCH [1-9]/);
                // ...and the engine binds the container's light data and tile masks (a storage buffer on WebGPU, which binds it by name)
                expect(result.samplers).toContain("lightDataTexture0");
                if (engineName === "webgl2") {
                    expect(result.samplers).toContain("tileMaskTexture0");
                }
            }
            // The near light lights the plane with half its color, and nothing else does: neither another light of the scene, nor the
            // clear color (green 191), which an undrawn plane would leave
            if (lightBlockCase.nearLight) {
                expect(Math.abs(result.green - 128)).toBeLessThanOrEqual(4);
            } else {
                expect(result.green).toBeLessThanOrEqual(2);
            }
        });
    }
};
