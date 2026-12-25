import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { type Engine } from "core/Engines/engine";
import { type ISceneLike } from "core/Engines/abstractEngine";
import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { Texture } from "core/Materials/Textures/texture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Logger } from "core/Misc/logger";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
// Loaded up front so the effects that isReadyForSubMesh starts do not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

// The blue noise textures of the scenes, by scene id.
const NoiseTextures = (OpenPBRMaterial as unknown as { _noiseTextures: Record<number, BaseTexture | undefined> })._noiseTextures;

/** A blue noise texture request that the test answers. */
type NoiseRequest = {
    texture: InternalTexture;
    // the scene the request was made for, whose offline provider loads it
    scene: Nullable<ISceneLike>;
    load: () => void;
    fail: (message: string) => void;
};

/** The blue noise requests of an engine, and the number of blue noise textures generated in place of failed ones. */
type NoiseRequests = { requests: NoiseRequest[]; generated: number };

/**
 * Holds back the blue noise texture requests of an engine until the test answers them, as a slow or blocked asset host
 * would. The NullEngine otherwise reports every texture loaded at once. Like the engines, a request reports its failure to
 * the internal texture, which the textures sharing it observe, and then to the texture that made it. load() then stands for
 * the engine's fallback image arriving in the same internal texture, or for a late success.
 * @param engine the engine
 * @param failAtOnce whether a request fails while the texture is constructed, instead of being held back
 * @returns the requests and the count of generated textures, kept up to date
 */
function holdBlueNoiseRequests(engine: Engine, failAtOnce = false): NoiseRequests {
    const state: NoiseRequests = { requests: [], generated: 0 };
    const createTexture = engine.createTexture.bind(engine);
    vi.spyOn(engine, "createTexture").mockImplementation((...args: Parameters<Engine["createTexture"]>) => {
        if (!String(args[0]).endsWith("blue_noise_rgb.png")) {
            return createTexture(...args);
        }
        const [url, noMipmap, invertY, scene, samplingMode, onLoad, onError] = args;
        const texture = createTexture(url, noMipmap, invertY, scene, samplingMode);
        texture.isReady = false;
        if (onLoad) {
            texture.onLoadedObservable.add(onLoad);
        }
        const fail = (message: string) => {
            texture._setError(message);
            onError?.(message, null);
        };
        if (failAtOnce) {
            fail("blocked");
        }
        state.requests.push({
            texture,
            scene,
            load: () => {
                texture.isReady = true;
                texture.onLoadedObservable.notifyObservers(texture);
                texture.onLoadedObservable.clear();
            },
            fail,
        });
        return texture;
    });
    // The WebGL and WebGPU engines upload the data of a raw texture at once and report it ready, which the NullEngine doesn't.
    const createRawTexture = engine.createRawTexture.bind(engine);
    vi.spyOn(engine, "createRawTexture").mockImplementation((...args: Parameters<Engine["createRawTexture"]>) => {
        const texture = createRawTexture(...args);
        texture.isReady = true;
        if (args[1] === 256 && args[2] === 256) {
            state.generated++;
        }
        return texture;
    });
    return state;
}

describe("OpenPBR blue noise texture", () => {
    let engine: Engine;
    let scene: Scene;
    let noise: NoiseRequests;
    let warn: ReturnType<typeof vi.spyOn>;

    const createEngine = (failAtOnce = false) => {
        engine = new NullEngine();
        noise = holdBlueNoiseRequests(engine, failAtOnce);
        warn = vi.spyOn(Logger, "Warn");
        scene = createScene();
    };

    const createScene = () => {
        const newScene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), newScene);
        return newScene;
    };

    beforeEach(() => createEngine());

    afterEach(() => {
        engine.dispose();
        vi.restoreAllMocks();
    });

    const createMaterial = (name: string, features: { fuzz?: boolean; anisotropy?: boolean } = {}, inScene = scene) => {
        const material = new OpenPBRMaterial(name, inScene);
        if (features.fuzz) {
            material.fuzzWeight = 1;
        }
        if (features.anisotropy) {
            material.specularRoughnessAnisotropy = 0.8;
        }
        const mesh = CreateBox(name, {}, inScene);
        mesh.material = material;
        return { material, mesh };
    };

    // Checks the readiness of a material over a few frames, long enough for its effect to compile, and returns the last result.
    const settleAsync = async ({ material, mesh }: { material: OpenPBRMaterial; mesh: Mesh }) => {
        let ready = false;
        for (let frame = 0; frame < 10 && !ready; frame++) {
            mesh.getScene().incrementRenderId();
            ready = material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            if (!ready) {
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        }
        return ready;
    };

    const samplesNoise = (effect: Effect | undefined | null) =>
        ["ANISOTROPIC", "REFRACTED_BACKGROUND", "USE_IRRADIANCE_TEXTURE_FOR_SCATTERING"].some((define) => effect?.defines.split("\n").includes(`#define ${define}`));

    // Binds the material for the mesh and returns the texture it binds to the blue noise sampler, if any.
    const boundNoise = ({ material, mesh }: { material: OpenPBRMaterial; mesh: Mesh }) => {
        const subMesh = mesh.subMeshes[0];
        const setTexture = vi.spyOn(subMesh.effect!, "setTexture");
        mesh.getScene().updateTransformMatrix(true);
        material.bindForSubMesh(mesh.getWorldMatrix(), mesh, subMesh);
        const call = setTexture.mock.calls.find(([name]) => name === "blueNoiseSampler");
        setTexture.mockRestore();
        return call?.[1];
    };

    const expectGeneratedNoise = (texture: BaseTexture | undefined) => {
        expect(texture).toBeDefined();
        expect(texture!.name).toBe("OpenPBRGeneratedBlueNoise");
        expect(texture!.isReady()).toBe(true);
        expect(texture!.getSize()).toEqual({ width: 256, height: 256 });
        expect(texture!.getInternalTexture()!.format).toBe(Constants.TEXTUREFORMAT_RGBA);
        expect((texture as Texture).samplingMode).toBe(Constants.TEXTURE_NEAREST_SAMPLINGMODE);
        expect(texture!.wrapU).toBe(Texture.WRAP_ADDRESSMODE);
        expect(texture!.wrapV).toBe(Texture.WRAP_ADDRESSMODE);
    };

    it("isn't requested by a scene whose materials don't sample it", async () => {
        const plain = createMaterial("plain");
        expect(await settleAsync(plain)).toBe(true);
        expect(samplesNoise(plain.mesh.subMeshes[0].effect)).toBe(false);
        expect(boundNoise(plain)).toBeUndefined();
        expect(noise.requests).toHaveLength(0);
        expect(NoiseTextures[scene.uniqueId]).toBeUndefined();

        // The fuzz layer evaluates analytic fits, so a material with fuzz doesn't sample it either.
        const fuzz = createMaterial("fuzz", { fuzz: true });
        expect(await settleAsync(fuzz)).toBe(true);
        expect(fuzz.mesh.subMeshes[0].effect!.defines.split("\n")).toContain("#define FUZZ");
        expect(samplesNoise(fuzz.mesh.subMeshes[0].effect)).toBe(false);
        expect(boundNoise(fuzz)).toBeUndefined();
        expect(noise.requests).toHaveLength(0);

        // Positive control: a material with anisotropy requests it.
        await settleAsync(createMaterial("anisotropic", { anisotropy: true }));
        expect(noise.requests).toHaveLength(1);
        expect(noise.requests[0].scene).toBe(scene);
    });

    it("isn't requested by a scene with delayed texture loading until a material samples it", async () => {
        scene.useDelayedTextureLoading = true;
        const plain = createMaterial("plain");
        expect(await settleAsync(plain)).toBe(true);
        expect(noise.requests).toHaveLength(0);
        expect(NoiseTextures[scene.uniqueId]).toBeUndefined();

        plain.material.specularRoughnessAnisotropy = 0.8;
        expect(await settleAsync(plain)).toBe(false);
        expect(noise.requests).toHaveLength(1);
        expect(noise.generated).toBe(0);

        noise.requests[0].fail("404");
        expect(noise.generated).toBe(1);
        expect(await settleAsync(plain)).toBe(true);
    });

    it("is requested through the scene, so that the scene's offline provider can load it", async () => {
        const offlineProvider = { enableSceneOffline: false, enableTexturesOffline: true, open: vi.fn(), loadImage: vi.fn(), loadFile: vi.fn() };
        scene.offlineProvider = offlineProvider;
        await settleAsync(createMaterial("anisotropic", { anisotropy: true }));
        expect(noise.requests).toHaveLength(1);
        expect(noise.requests[0].scene).toBe(scene);
        expect((noise.requests[0].scene as Scene).offlineProvider).toBe(offlineProvider);
    });

    it("isn't waited for by a material that doesn't sample it, while it loads or after it fails", async () => {
        const anisotropic = createMaterial("anisotropic", { anisotropy: true });
        expect(await settleAsync(anisotropic)).toBe(false);
        expect(noise.requests).toHaveLength(1);

        const plain = createMaterial("plain");
        expect(await settleAsync(plain)).toBe(true);
        expect(boundNoise(plain)).toBeUndefined();

        noise.requests[0].fail("404");
        expect(await settleAsync(plain)).toBe(true);
        expect(await settleAsync(anisotropic)).toBe(true);
    });

    it.each([["anisotropy", { anisotropy: true }]])("is waited for by a material with %s, which uses generated blue noise once it fails to load", async (_name, features) => {
        const noisy = createMaterial("noisy", features);

        expect(await settleAsync(noisy)).toBe(false);
        // The effect compiled, so the material waits for the noise alone.
        expect(noisy.mesh.subMeshes[0].effect!.isReady()).toBe(true);
        expect(samplesNoise(noisy.mesh.subMeshes[0].effect)).toBe(true);
        expect(noise.requests).toHaveLength(1);
        const failed = NoiseTextures[scene.uniqueId]!;
        expect(failed.isReady()).toBe(false);
        expect(warn).not.toHaveBeenCalled();
        expect(noise.generated).toBe(0);

        noise.requests[0].fail("404");
        const generated = NoiseTextures[scene.uniqueId];
        expectGeneratedNoise(generated);
        expect(noise.generated).toBe(1);
        expect(warn).toHaveBeenCalledOnce();
        expect(warn.mock.calls[0][0]).toContain("404");

        expect(await settleAsync(noisy)).toBe(true);
        expect(boundNoise(noisy)).toBe(generated);
    });

    it.each([["anisotropy", { anisotropy: true }]])(
        "is requested, waited for and bound for a material with %s while the scene's textures are disabled",
        async (_name, features) => {
            // Anisotropy doesn't depend on the scene's textures, and samples the noise either way.
            scene.texturesEnabled = false;
            const noisy = createMaterial("noisy", features);

            expect(await settleAsync(noisy)).toBe(false);
            expect(noisy.mesh.subMeshes[0].effect!.isReady()).toBe(true);
            expect(samplesNoise(noisy.mesh.subMeshes[0].effect)).toBe(true);
            expect(noise.requests).toHaveLength(1);

            noise.requests[0].load();
            expect(await settleAsync(noisy)).toBe(true);
            const bound = boundNoise(noisy);
            expect(bound).toBe(NoiseTextures[scene.uniqueId]);
            expect(bound!.isReady()).toBe(true);
        }
    );

    it("keeps the texture that failed until the scene is disposed, while the engine's fallback image can still load into it", async () => {
        const anisotropic = createMaterial("anisotropic", { anisotropy: true });
        await settleAsync(anisotropic);
        const failed = NoiseTextures[scene.uniqueId]!;
        const request = noise.requests[0];
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");

        request.fail("404");
        const generated = NoiseTextures[scene.uniqueId];
        expectGeneratedNoise(generated);
        expect(failed.getInternalTexture()).toBe(request.texture);
        expect(scene.textures).toContain(failed);

        // The engine's fallback image arrives in the internal texture of the texture that failed.
        request.load();
        expect(releaseTexture).not.toHaveBeenCalledWith(request.texture);
        expect(request.texture._references).toBe(1);
        expect(NoiseTextures[scene.uniqueId]).toBe(generated);
        expect(await settleAsync(anisotropic)).toBe(true);
        expect(boundNoise(anisotropic)).toBe(generated);

        scene.dispose();
        expect(releaseTexture).toHaveBeenCalledWith(request.texture);
        expect(request.texture._references).toBe(0);
        expect(generated!.getInternalTexture()).toBeNull();
    });

    it("binds the loaded texture to a material with anisotropy once it loads", async () => {
        const anisotropic = createMaterial("anisotropic", { anisotropy: true });
        expect(await settleAsync(anisotropic)).toBe(false);
        const loaded = NoiseTextures[scene.uniqueId]!;

        noise.requests[0].load();
        expect(NoiseTextures[scene.uniqueId]).toBe(loaded);
        expect(await settleAsync(anisotropic)).toBe(true);
        expect(boundNoise(anisotropic)).toBe(loaded);
        expect(warn).not.toHaveBeenCalled();
        expect(noise.generated).toBe(0);
    });

    it("is requested and waited for once a ready material turns anisotropy on, and the generated noise is used after a failure", async () => {
        const material = createMaterial("plain");
        material.material.allowShaderHotSwapping = false;
        expect(await settleAsync(material)).toBe(true);
        expect(noise.requests).toHaveLength(0);

        material.material.specularRoughnessAnisotropy = 0.8;
        expect(await settleAsync(material)).toBe(false);
        expect(noise.requests).toHaveLength(1);
        expect(samplesNoise(material.mesh.subMeshes[0].effect)).toBe(true);

        noise.requests[0].fail("404");
        expect(await settleAsync(material)).toBe(true);
        expect(boundNoise(material)).toBe(NoiseTextures[scene.uniqueId]);

        material.material.specularRoughnessAnisotropy = 0;
        expect(await settleAsync(material)).toBe(true);
        expect(boundNoise(material)).toBeUndefined();
    });

    it("shares the generated noise with the materials that sample it after the failure", async () => {
        await settleAsync(createMaterial("first", { anisotropy: true }));
        noise.requests[0].fail("404");
        const generated = NoiseTextures[scene.uniqueId];

        const anisotropic = createMaterial("anisotropic", { anisotropy: true });
        expect(await settleAsync(anisotropic)).toBe(true);
        expect(boundNoise(anisotropic)).toBe(generated);
        expect(noise.requests).toHaveLength(1);
        expect(noise.generated).toBe(1);
    });

    it("uses generated noise when the load fails while the texture is constructed", async () => {
        engine.dispose();
        vi.restoreAllMocks();
        createEngine(true);

        const anisotropic = createMaterial("anisotropic", { anisotropy: true });
        expect(await settleAsync(anisotropic)).toBe(true);
        expectGeneratedNoise(NoiseTextures[scene.uniqueId]);
        expect(warn).toHaveBeenCalledOnce();
    });

    it("gives each scene its own generated noise, disposed with the scene", async () => {
        await settleAsync(createMaterial("first", { anisotropy: true }));
        const second = createScene();
        await settleAsync(createMaterial("second", { anisotropy: true }, second));
        // The scenes share the engine's request while it is pending.
        expect(noise.requests).toHaveLength(1);
        const secondNoise = NoiseTextures[second.uniqueId]!;
        expect(secondNoise).not.toBe(NoiseTextures[scene.uniqueId]);

        noise.requests[0].fail("404");
        const generated = NoiseTextures[scene.uniqueId]!;
        const secondGenerated = NoiseTextures[second.uniqueId]!;
        expectGeneratedNoise(generated);
        expectGeneratedNoise(secondGenerated);
        expect(secondGenerated).not.toBe(generated);
        expect(noise.requests[0].texture._references).toBe(2);

        // A scene that samples the texture after the failure requests it again.
        const third = createScene();
        await settleAsync(createMaterial("third", { anisotropy: true }, third));
        expect(noise.requests).toHaveLength(2);
        expect(NoiseTextures[third.uniqueId]!.isReady()).toBe(false);

        scene.dispose();
        expect(NoiseTextures[scene.uniqueId]).toBeUndefined();
        expect(generated.getInternalTexture()).toBeNull();
        expect(secondGenerated.getInternalTexture()).not.toBeNull();
        expect(noise.requests[0].texture._references).toBe(1);

        second.dispose();
        expect(NoiseTextures[second.uniqueId]).toBeUndefined();
        expect(secondGenerated.getInternalTexture()).toBeNull();
        expect(noise.requests[0].texture._references).toBe(0);

        third.dispose();
        expect(NoiseTextures[third.uniqueId]).toBeUndefined();
        expect(noise.requests[1].texture._references).toBe(0);
    });

    it("ignores a failure reported after the scene was disposed", async () => {
        await settleAsync(createMaterial("anisotropic", { anisotropy: true }));
        const sceneId = scene.uniqueId;
        scene.dispose();

        noise.requests[0].fail("404");
        expect(NoiseTextures[sceneId]).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
        expect(noise.generated).toBe(0);
    });
});
