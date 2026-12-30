import * as fs from "fs";
import * as path from "path";
import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { expectOpenPBRShadows, LastPublishedVersionWithoutOpenPBRShadows, renderOpenPBRShadowsAsync } from "./openpbrShadows.shared";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

test("OpenPBRMaterial receives every kind of shadow as PBRMaterial does", async ({ page }) => {
    expectOpenPBRShadows(await renderOpenPBRShadowsAsync(page, "webgl2"));
});

/** The last published version whose fallbacks switch a mesh skinned on the GPU to CPU skinning before they drop OpenPBR's shadows. */
const LastPublishedVersionWithCPUSkinningBeforeShadowFallback = "9.40.0";

/** The last published version whose PBRMaterial has no fallback that drops its shadows alone, before switching a mesh skinned on the GPU to CPU skinning. */
const LastPublishedVersionWithoutPBRShadowFallback = "9.40.0";

/** How the sampler-limit tests set up the floor and its shadow. */
type SamplerLimitOptions = {
    /** The material of the floor, OpenPBRMaterial by default. */
    materialName?: "OpenPBRMaterial" | "PBRMaterial";
    /** Whether a cascaded shadow tints each cascade, which the fallback must drop with the shadow. */
    cascadeDebug?: boolean;
};

/** A single 1x1 pixel PNG, served in place of OpenPBR's blue noise texture so the test does not depend on the asset host. */
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/** What the floor's effect compiled to once its shadow was added. */
type ShadowCompilation = {
    /** The samplers the floor's effect used without the shadow, the environment's included. */
    samplersWithoutShadow: number;
    /** Whether the floor's effect compiled once the shadow was added. */
    compiled: boolean;
    /** How many times the fallbacks reduced the defines of the floor's effect before it compiled or gave up. */
    fallbacks: number;
    /** The defines the material asked for that the compiled effect left out, and those it added. */
    removedDefines: string[];
    addedDefines: string[];
    /** The shadow defines of light 0 the compiled effect has, SHADOW0 and SHADOWCSM0. */
    shadowDefines: string[];
    /** The shadow samplers the compiled effect uses. */
    shadowSamplers: string[];
};

/** A floor whose textures stopped short of using all but one of the fragment shader's texture units. */
type UnreachedLimit = {
    unreached: true;
    /** The fragment shader's texture units. */
    maxTextureUnits: number;
    /** The most samplers the floor's effect used without the shadow. */
    samplersWithoutShadow: number;
};

/** An environment-lit floor whose shadow takes it past the fragment shader's texture units. */
type SamplerLimitResult = ShadowCompilation & {
    unreached?: undefined;
    /** The fragment shader's texture units. */
    maxTextureUnits: number;
    /** The same floor with two texture units free for the shadow, or undefined if its textures never left exactly two free. */
    control?: ShadowCompilation;
    /** The floor's brightness where the box would shadow it and where it is lit, with the light on and with the light at zero intensity. */
    shadowedWithLight: number;
    litWithLight: number;
    shadowedWithoutLight: number;
    litWithoutLight: number;
    /** For a skinned floor: the bone influencers its compiled effect skins it with on the GPU, whether the floor is still skinned on
     * the GPU once rendered, whether its effect forced it to CPU skinning, and its brightness at the lit point with its bone at rest. */
    boneInfluencers?: number;
    gpuSkinning?: boolean;
    bonesForcedToCPU?: boolean;
    litWithBoneAtRest?: number;
};

/**
 * Render an environment-lit OpenPBR or PBR floor under a box with a contact-hardening (PCSS) shadow, after giving the floor
 * enough textures that its effect uses all but one of the fragment shader's texture units without the shadow. The
 * shadow's two samplers then take it past the limit. To exercise the fallback rather than the proactive shadow budget,
 * the test overrides the engine's reported limit while compiling with the shadow. The driver still enforces the real
 * limit. As a control, the shadow is also added while the floor's textures leave exactly two units free, where it fits.
 * @param page the page whose engine renders
 * @param cascaded whether the shadow is a cascaded one from a directional light, rather than one from a spot light
 * @param skinned whether a one-bone skeleton skins the floor on the GPU and places it: without the bone, the floor is out of view
 * @param options the material of the floor, and whether a cascaded shadow tints its cascades
 * @returns what the floor's effect compiled to and how the floor renders, or how far the floor's textures got if they could not reach the limit
 */
const renderSamplerLimitAsync = async (
    page: Page,
    cascaded: boolean,
    skinned = false,
    { materialName = "OpenPBRMaterial", cascadeDebug = false }: SamplerLimitOptions = {}
): Promise<SamplerLimitResult | UnreachedLimit> => {
    const envData = fs.readFileSync(path.resolve(__dirname, "../../../playground/public/textures/environment.env")).toString("base64");
    // The material's readiness waits for its blue noise texture, which the floor does not sample: serve it locally.
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(
        page,
        materialName === "PBRMaterial"
            ? LastPublishedVersionWithoutPBRShadowFallback
            : skinned
              ? LastPublishedVersionWithCPUSkinningBeforeShadowFallback
              : LastPublishedVersionWithoutOpenPBRShadows
    );
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName: "webgl2" });

    try {
        return await page.evaluate(
            async ({ envData, cascaded, skinned, materialName, cascadeDebug }) => {
                const B = window.BABYLON;
                const engine = window.engine!;
                const maxTextureUnits = engine.getCaps().maxTexturesImageUnits;

                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(0, 0, 0, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 12, -0.001), scene);
                camera.setTarget(B.Vector3.Zero());
                scene.activeCamera = camera;
                const bytes = Uint8Array.from(atob(envData), (c) => c.charCodeAt(0));
                await new Promise<void>((resolve, reject) => {
                    setTimeout(() => reject(new Error("the .env texture did not load")), 10000);
                    scene.environmentTexture = new B.CubeTexture("environment.env", scene, {
                        buffer: bytes,
                        prefiltered: true,
                        forcedExtension: ".env",
                        onLoad: () => resolve(),
                        onError: (message, exception) => reject(new Error(`${message}: ${String(exception)}`)),
                    });
                });

                const floor = B.MeshBuilder.CreateGround("floor", { width: 10, height: 10 }, scene);
                floor.receiveShadows = true;
                // A white floor without specular reflection, and texture slots that leave its lighting unchanged: each multiplies
                // a factor that is 1, or one that is 0 and stays 0. A slot that a zero weight leaves out of the shader adds no sampler.
                let material: InstanceType<typeof B.OpenPBRMaterial> | InstanceType<typeof B.PBRMaterial>;
                // A slot's name, and what puts a texture in it.
                type Slot = [string, (texture: InstanceType<typeof B.BaseTexture>) => void];
                let slots: Slot[];
                if (materialName === "PBRMaterial") {
                    const pbr = new B.PBRMaterial("floor", scene);
                    pbr.albedoColor = new B.Color3(1, 1, 1);
                    pbr.metallic = 0;
                    pbr.roughness = 1;
                    pbr.metallicF0Factor = 0;
                    pbr.clearCoat.isEnabled = true;
                    pbr.clearCoat.intensity = 0;
                    pbr.clearCoat.useRoughnessFromMainTexture = false;
                    pbr.sheen.isEnabled = true;
                    pbr.sheen.intensity = 0;
                    pbr.sheen.useRoughnessFromMainTexture = false;
                    pbr.sheen.roughness = 1;
                    pbr.anisotropy.isEnabled = true;
                    pbr.anisotropy.intensity = 0;
                    pbr.iridescence.isEnabled = true;
                    pbr.iridescence.intensity = 0;
                    const pbrSlots = [
                        "albedoTexture",
                        "baseWeightTexture",
                        "baseDiffuseRoughnessTexture",
                        "ambientTexture",
                        "metallicTexture",
                        "metallicReflectanceTexture",
                        "emissiveTexture",
                    ] as const;
                    slots = [
                        ...pbrSlots.map((slot): Slot => [slot, (texture) => (pbr[slot] = texture)]),
                        ["clearCoat.texture", (texture) => (pbr.clearCoat.texture = texture)],
                        ["clearCoat.textureRoughness", (texture) => (pbr.clearCoat.textureRoughness = texture)],
                        ["sheen.texture", (texture) => (pbr.sheen.texture = texture)],
                        ["sheen.textureRoughness", (texture) => (pbr.sheen.textureRoughness = texture)],
                        ["iridescence.texture", (texture) => (pbr.iridescence.texture = texture)],
                        ["iridescence.thicknessTexture", (texture) => (pbr.iridescence.thicknessTexture = texture)],
                        ["anisotropy.texture", (texture) => (pbr.anisotropy.texture = texture)],
                    ];
                    material = pbr;
                } else {
                    const openpbr = new B.OpenPBRMaterial("floor", scene);
                    openpbr.baseColor = new B.Color3(1, 1, 1);
                    openpbr.specularWeight = 0;
                    const openpbrSlots = [
                        "baseColorTexture",
                        "baseWeightTexture",
                        "ambientOcclusionTexture",
                        "baseDiffuseRoughnessTexture",
                        "baseMetalnessTexture",
                        "specularWeightTexture",
                        "specularColorTexture",
                        "specularRoughnessTexture",
                        "specularRoughnessAnisotropyTexture",
                        "coatWeightTexture",
                        "coatColorTexture",
                        "coatRoughnessTexture",
                        "coatRoughnessAnisotropyTexture",
                        "coatDarkeningTexture",
                        "fuzzWeightTexture",
                        "fuzzColorTexture",
                        "fuzzRoughnessTexture",
                        "emissionColorTexture",
                        "thinFilmWeightTexture",
                        "thinFilmThicknessTexture",
                        "transmissionWeightTexture",
                        "subsurfaceWeightTexture",
                        "geometryThicknessTexture",
                    ] as const;
                    slots = openpbrSlots.map((slot): Slot => [slot, (texture) => (openpbr[slot] = texture)]);
                    material = openpbr;
                }
                // Keep the environment's share of the floor's brightness low enough that the direct light shows: the floor's
                // color is in gamma space, where a little linear light already reads bright.
                material.environmentIntensity = 0.1;
                // Without rendering between changes, the material would report the readiness it cached for this frame.
                material.checkReadyOnEveryCall = true;
                // Keep the effect that compiles, or fails to, on the floor rather than the one it replaces.
                material.allowShaderHotSwapping = false;
                floor.material = material;
                let bone: InstanceType<typeof B.Bone> | undefined;
                if (skinned) {
                    // The floor's vertices sit 30 units along x, out of the camera's view, and its one bone moves them back in place.
                    floor.bakeTransformIntoVertices(B.Matrix.Translation(30, 0, 0));
                    const vertexCount = floor.getTotalVertices();
                    const weights = new Float32Array(vertexCount * 4);
                    for (let i = 0; i < vertexCount; i++) {
                        weights[i * 4] = 1;
                    }
                    floor.setVerticesData(B.VertexBuffer.MatricesIndicesKind, new Float32Array(vertexCount * 4));
                    floor.setVerticesData(B.VertexBuffer.MatricesWeightsKind, weights);
                    const skeleton = new B.Skeleton("skeleton", "skeleton", scene);
                    // Bone matrices in uniforms rather than a vertex texture, so that every sampler of the floor's effect is a fragment one.
                    skeleton.useTextureToStoreBoneMatrices = false;
                    bone = new B.Bone("bone", skeleton, null, B.Matrix.Translation(-30, 0, 0), null, B.Matrix.Identity());
                    floor.skeleton = skeleton;
                    floor.numBoneInfluencers = 1;
                    // Its bounding box is that of the vertices out of view.
                    floor.alwaysSelectAsActiveMesh = true;
                    if (!floor.computeBonesUsingShaders) {
                        throw new Error("The floor is not skinned on the GPU");
                    }
                }
                const box = B.MeshBuilder.CreateBox("box", { size: 2 }, scene);
                box.position.y = 2;

                // The light shines from x = -3 toward +x and down, so the box over the origin shadows the floor around
                // (2, 0, 0), and (2, 0, 3) is lit at nearly the same distance and angle.
                let light: InstanceType<typeof B.DirectionalLight> | InstanceType<typeof B.SpotLight>;
                let generator: InstanceType<typeof B.ShadowGenerator>;
                if (cascaded) {
                    light = new B.DirectionalLight("light", new B.Vector3(1, -1, 0), scene);
                    light.position = new B.Vector3(-6, 6, 0);
                    light.shadowMinZ = 1;
                    light.shadowMaxZ = 20;
                    const cascadedGenerator = new B.CascadedShadowGenerator(512, light);
                    cascadedGenerator.numCascades = 2;
                    cascadedGenerator.shadowMaxZ = 20;
                    cascadedGenerator.debug = cascadeDebug;
                    generator = cascadedGenerator;
                } else {
                    light = new B.SpotLight("light", new B.Vector3(-3, 3, 0), new B.Vector3(1, -1, 0), Math.PI / 2, 1, scene);
                    light.intensity = 100;
                    generator = new B.ShadowGenerator(512, light);
                }
                generator.useContactHardeningShadow = true;
                generator.addShadowCaster(box);

                const subMesh = floor.subMeshes[0];
                // The floor's effect and defines in the camera's render pass.
                const drawWrapper = () => subMesh._getDrawWrapper(camera.renderPassId);
                const effect = () => drawWrapper()?.effect ?? null;
                // Resolves to false once the floor's effect has run out of fallbacks, or if it takes too long.
                const compileAsync = async () => {
                    const start = performance.now();
                    for (;;) {
                        if (scene.isReady()) {
                            return true;
                        }
                        const current = effect();
                        if ((current && !current.isReady() && current.allFallbacksProcessed()) || performance.now() - start > 20000) {
                            return false;
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                };

                const shadowSamplerNames = ["shadowTexture0", "depthTexture0"];
                // Adds the shadow to the floor, counting the fallbacks that reduce each effect's defines, and reports what the floor's effect compiled to.
                const compileWithShadowAsync = async (samplersWithoutShadow: number): Promise<ShadowCompilation> => {
                    const reductions = new Map<object, number>();
                    const prototype = B.EffectFallbacks.prototype;
                    const reduce = prototype.reduce;
                    prototype.reduce = function (this: InstanceType<typeof B.EffectFallbacks>, currentDefines, reducedEffect) {
                        reductions.set(reducedEffect, (reductions.get(reducedEffect) ?? 0) + 1);
                        return reduce.call(this, currentDefines, reducedEffect);
                    };
                    light.shadowEnabled = true;
                    let compiled: boolean;
                    try {
                        engine.getCaps().maxTexturesImageUnits = Number.POSITIVE_INFINITY;
                        compiled = await compileAsync();
                    } finally {
                        engine.getCaps().maxTexturesImageUnits = maxTextureUnits;
                        prototype.reduce = reduce;
                    }
                    // The material's defines are those it created the effect with, before any fallback.
                    const requested = drawWrapper()!.defines!.toString().split("\n");
                    // PBRMaterial adds this define to its effect when the material doesn't use a uniform buffer, as on some CI devices.
                    if (material instanceof B.PBRMaterial && !material._uniformBuffer.useUbo) {
                        requested.push("#define DISABLE_MATERIAL_UNIFORM_BUFFER");
                    }
                    const current = effect()!;
                    const compiledDefines = current.defines.split("\n");
                    return {
                        samplersWithoutShadow,
                        compiled,
                        fallbacks: reductions.get(current) ?? 0,
                        removedDefines: requested.filter((line) => line.trim() && !compiledDefines.includes(line)),
                        addedDefines: compiledDefines.filter((line) => line.trim() && !requested.includes(line)),
                        shadowDefines: compiledDefines.filter((line) => line === "#define SHADOW0" || line === "#define SHADOWCSM0"),
                        // An effect that did not compile still has the samplers it was created with.
                        shadowSamplers: compiled ? current.getSamplers().filter((name) => shadowSamplerNames.includes(name)) : shadowSamplerNames,
                    };
                };

                // Measure the floor's samplers without the shadow, and add textures until they use all but one texture unit.
                light.shadowEnabled = false;
                if (!(await compileAsync())) {
                    throw new Error("The floor did not compile without its shadow");
                }
                const white = () => B.RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene);
                let samplersWithoutShadow = effect()!.getSamplers().length;
                let control: ShadowCompilation | undefined;
                for (const [slot, setTexture] of slots) {
                    if (samplersWithoutShadow >= maxTextureUnits - 1) {
                        break;
                    }
                    if (samplersWithoutShadow === maxTextureUnits - 2) {
                        // With two units free, the shadow fits: its effect must compile as it is, keeping its samplers.
                        control = await compileWithShadowAsync(samplersWithoutShadow);
                        light.shadowEnabled = false;
                        if (!(await compileAsync())) {
                            throw new Error("The floor did not compile again without its shadow");
                        }
                    }
                    setTexture(white());
                    if (!(await compileAsync())) {
                        throw new Error(`The floor did not compile without its shadow, with ${slot}`);
                    }
                    samplersWithoutShadow = effect()!.getSamplers().length;
                }
                if (samplersWithoutShadow < maxTextureUnits - 1) {
                    scene.dispose();
                    const unreached: UnreachedLimit = { unreached: true, maxTextureUnits, samplersWithoutShadow };
                    return unreached;
                }

                const result: SamplerLimitResult = {
                    maxTextureUnits,
                    control,
                    ...(await compileWithShadowAsync(samplersWithoutShadow)),
                    shadowedWithLight: 0,
                    litWithLight: 0,
                    shadowedWithoutLight: 0,
                    litWithoutLight: 0,
                };
                if (result.compiled) {
                    const width = engine.getRenderWidth();
                    const height = engine.getRenderHeight();
                    const renderAndReadAsync = async (points: InstanceType<typeof B.Vector3>[]) => {
                        for (let frame = 0; frame < 5; frame++) {
                            scene.render();
                        }
                        const viewport = camera.viewport.toGlobal(width, height);
                        const pixels = await Promise.all(
                            points.map((point) => {
                                const projected = B.Vector3.Project(point, B.Matrix.Identity(), scene.getTransformMatrix(), viewport);
                                return engine.readPixels(Math.round(projected.x), height - 1 - Math.round(projected.y), 1, 1);
                            })
                        );
                        return pixels.map((data) => {
                            const pixel = new Uint8Array(data.buffer, data.byteOffset, 4);
                            return (pixel[0] + pixel[1] + pixel[2]) / 3;
                        });
                    };
                    const shadowedPoint = new B.Vector3(2, 0, 0);
                    const litPoint = new B.Vector3(2, 0, 3);
                    [result.shadowedWithLight, result.litWithLight] = await renderAndReadAsync([shadowedPoint, litPoint]);
                    // Turning the light down keeps the defines, and so the effect that compiled.
                    light.intensity = 0;
                    [result.shadowedWithoutLight, result.litWithoutLight] = await renderAndReadAsync([shadowedPoint, litPoint]);
                    if (bone) {
                        const compiledEffect = effect()!;
                        result.boneInfluencers = Number(/#define NUM_BONE_INFLUENCERS (\d+)/.exec(compiledEffect.defines)?.[1] ?? 0);
                        // Read once rendered: binding the bones switches the floor to CPU skinning when its effect forced it to.
                        result.gpuSkinning = floor.computeBonesUsingShaders;
                        result.bonesForcedToCPU = compiledEffect._bonesComputationForcedToCPU;
                        // The positive control for the skinning: at rest, the bone leaves the floor out of view.
                        bone.position = B.Vector3.Zero();
                        [result.litWithBoneAtRest] = await renderAndReadAsync([litPoint]);
                    }
                }
                scene.dispose();
                return result;
            },
            { envData, cascaded, skinned, materialName, cascadeDebug }
        );
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * Expect the floor's effect to compile with its shadow while two texture units are free, and past the limit to have
 * retried once, without its shadow, and to still be lit by the light as well as the environment.
 * @param result what the floor's effect compiled to and how the floor renders
 * @param cascaded whether the shadow is a cascaded one
 * @param skinned whether a bone skins the floor on the GPU, which the retry must keep
 * @param cascadeDebug whether the cascaded shadow tints its cascades, which the retry must drop with it
 */
const expectSamplerLimitRecovery = (result: SamplerLimitResult | UnreachedLimit, cascaded: boolean, skinned = false, cascadeDebug = false) => {
    const summary = JSON.stringify(result);
    if (result.unreached) {
        // The floor's textures reach 15 of 16 units, the limit WebGL2 guarantees: a GPU with more is one the floor cannot fill.
        test.skip(result.maxTextureUnits > 16, `The floor's textures cannot use enough of this GPU's ${result.maxTextureUnits} texture units to reach the limit`);
        throw new Error(`The floor's textures did not use all but one of the ${result.maxTextureUnits} texture units without the shadow: ${summary}`);
    }
    const { control, compiled, fallbacks, removedDefines, addedDefines, shadowSamplers, shadowedWithLight, litWithLight, shadowedWithoutLight, litWithoutLight } = result;
    // The control: with two units free, the shadow fits, so a shadow that only compiles once it is dropped fails here.
    expect(control, `the floor's textures leave exactly two units free: ${summary}`).toBeDefined();
    expect.soft(control!.compiled, `the floor's effect compiles with its shadow and two units free: ${summary}`).toBe(true);
    expect.soft(control!.fallbacks, `fallbacks tried with two units free: ${summary}`).toBe(0);
    expect.soft(control!.removedDefines, `defines removed with two units free: ${summary}`).toEqual([]);
    expect.soft(control!.addedDefines, `defines added with two units free: ${summary}`).toEqual([]);
    const shadowDefines = cascaded ? ["#define SHADOW0", "#define SHADOWCSM0"] : ["#define SHADOW0"];
    expect.soft(control!.shadowDefines.sort(), `shadow defines with two units free: ${summary}`).toEqual(shadowDefines);
    expect.soft(control!.shadowSamplers.sort(), `shadow samplers with two units free: ${summary}`).toEqual(["depthTexture0", "shadowTexture0"]);
    expect(compiled, `the floor's effect compiles once its shadow does not fit: ${summary}`).toBe(true);
    // The first fallback drops the shadow, and only the shadow: the light and every other feature stay.
    expect.soft(fallbacks, `fallbacks tried: ${summary}`).toBe(1);
    // lightFragment reads the cascade debug color, which is declared with the shadow, so it goes with the shadow.
    const removedShadowDefines = cascadeDebug ? [...shadowDefines, "#define SHADOWCSMDEBUG0"] : shadowDefines;
    expect.soft(removedDefines.sort(), `defines the fallback removed: ${summary}`).toEqual(removedShadowDefines);
    expect.soft(addedDefines, `defines the compiled effect added: ${summary}`).toEqual([]);
    expect.soft(shadowSamplers, `shadow samplers left in the compiled effect: ${summary}`).toEqual([]);
    // The environment lights the floor, and the light still adds to it.
    expect.soft(litWithoutLight, `floor lit by the environment alone: ${summary}`).toBeGreaterThan(10);
    expect.soft(litWithLight, `floor lit by the light and the environment: ${summary}`).toBeGreaterThan(litWithoutLight + 10);
    // Without its shadow, the light reaches the floor where the box would shadow it: in the shadow, the environment alone would light it.
    expect.soft(shadowedWithLight, `floor where the dropped shadow would fall: ${summary}`).toBeGreaterThan(shadowedWithoutLight + 40);
    if (skinned) {
        // Dropping the shadow is enough, so the floor stays skinned on the GPU: CPU skinning would not have freed a fragment texture unit.
        expect.soft(result.boneInfluencers, `bone influencers the compiled effect skins the floor with: ${summary}`).toBe(1);
        expect.soft(result.gpuSkinning, `the floor is still skinned on the GPU: ${summary}`).toBe(true);
        expect.soft(result.bonesForcedToCPU, `the floor's effect forced CPU skinning: ${summary}`).toBe(false);
        // The bone is what draws the floor in place, where the lit point reads it; at rest, the point reads the clear color.
        expect.soft(result.litWithBoneAtRest, `lit point with the bone at rest: ${summary}`).toBe(0);
    }
};

test("OpenPBRMaterial drops a PCSS shadow that takes it past the texture units, and keeps its light", async ({ page }) => {
    expectSamplerLimitRecovery(await renderSamplerLimitAsync(page, false), false);
});

test("OpenPBRMaterial drops a cascaded PCSS shadow that takes it past the texture units, and keeps its light", async ({ page }) => {
    expectSamplerLimitRecovery(await renderSamplerLimitAsync(page, true), true);
});

test("OpenPBRMaterial drops a PCSS shadow that takes a mesh skinned on the GPU past the texture units, and keeps it skinned on the GPU", async ({ page }) => {
    expectSamplerLimitRecovery(await renderSamplerLimitAsync(page, false, true), false, true);
});

test("PBRMaterial drops a PCSS shadow that takes it past the texture units, and keeps its light", async ({ page }) => {
    expectSamplerLimitRecovery(await renderSamplerLimitAsync(page, false, false, { materialName: "PBRMaterial" }), false);
});

test("PBRMaterial drops a cascaded PCSS shadow that takes it past the texture units with its cascade debug colors, and keeps its light", async ({ page }) => {
    expectSamplerLimitRecovery(await renderSamplerLimitAsync(page, true, false, { materialName: "PBRMaterial", cascadeDebug: true }), true, false, true);
});

test("PBRMaterial drops a PCSS shadow that takes a mesh skinned on the GPU past the texture units, and keeps it skinned on the GPU", async ({ page }) => {
    expectSamplerLimitRecovery(await renderSamplerLimitAsync(page, false, true, { materialName: "PBRMaterial" }), false, true);
});
