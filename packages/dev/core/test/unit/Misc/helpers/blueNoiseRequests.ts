import { expect, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { type ISceneLike } from "core/Engines/abstractEngine";
import { type Engine } from "core/Engines/engine";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { Texture } from "core/Materials/Textures/texture";
import { type Nullable } from "core/types";

/** A blue noise texture request that the test answers. */
export type NoiseRequest = {
    texture: InternalTexture;
    // the scene the request was made for, whose offline provider loads it
    scene: Nullable<ISceneLike>;
    load: () => void;
    fail: (message: string) => void;
};

/** The blue noise requests of an engine, and the number of blue noise textures generated in place of failed ones. */
export type NoiseRequests = { requests: NoiseRequest[]; generated: number };

/**
 * Holds back the blue noise texture requests of an engine until the test answers them, as a slow or blocked asset host
 * would. The NullEngine otherwise reports every texture loaded at once. Like the engines, a request reports its failure to
 * the internal texture, which the textures sharing it observe, and then to the texture that made it. load() then stands for
 * the engine's fallback image arriving in the same internal texture, or for a late success.
 * @param engine the engine
 * @param failAtOnce whether a request fails while the texture is constructed, instead of being held back
 * @returns the requests and the count of generated textures, kept up to date
 */
export function holdBlueNoiseRequests(engine: Engine, failAtOnce = false): NoiseRequests {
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

/**
 * Checks that a texture is the blue noise generated in place of a texture that failed to load.
 * @param texture the texture
 */
export function expectGeneratedNoise(texture: Nullable<BaseTexture> | undefined): void {
    expect(texture).toBeTruthy();
    expect(texture!.name).toBe("GeneratedBlueNoise");
    expect(texture!.isReady()).toBe(true);
    expect(texture!.getSize()).toEqual({ width: 256, height: 256 });
    expect(texture!.getInternalTexture()!.format).toBe(Constants.TEXTUREFORMAT_RGBA);
    expect((texture as Texture).samplingMode).toBe(Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    expect(texture!.wrapU).toBe(Texture.WRAP_ADDRESSMODE);
    expect(texture!.wrapV).toBe(Texture.WRAP_ADDRESSMODE);
}
