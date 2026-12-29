import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinEngine } from "core/Engines/thinEngine";
import { type RenderTargetCreationOptions } from "core/Materials/Textures/textureCreationOptions";
import { WebGPUTextureHelper } from "core/Engines/WebGPU/webgpuTextureHelper";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { _KTXTextureLoader } from "core/Materials/Textures/Loaders/ktxTextureLoader";
import { MirrorTexture } from "core/Materials/Textures/mirrorTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Texture } from "core/Materials/Textures/texture";
import { StandardMaterial } from "core/Materials/standardMaterial";
import "core/Materials/colorCurves";
import { Scene } from "core/scene";

interface PendingTexture {
    texture: InternalTexture;
    complete(): void;
    fail(): void;
}

describe("Texture cache loading", () => {
    let engine: NullEngine;
    let scene: Scene;
    let pending: PendingTexture[];

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        pending = [];

        const createTexture = engine.createTexture.bind(engine);
        vi.spyOn(engine, "createTexture").mockImplementation((url, noMipmap, invertY, hostingScene, samplingMode, onLoad, onError, ...rest) => {
            const texture = createTexture(url, noMipmap, invertY, hostingScene, samplingMode, null, null, ...rest);
            texture.isReady = false;
            pending.push({
                texture,
                complete: () => {
                    texture.isReady = true;
                    onLoad?.(texture);
                    texture.onLoadedObservable.notifyObservers(texture);
                },
                fail: () => {
                    const message = "Texture request failed";
                    const exception = new Error("404 Not Found");
                    texture._setError(message, exception);
                    onError?.(message, exception);
                },
            });
            return texture;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("retains a wrapped image with no load URL for both texture lifetimes", () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        const source = new Texture(null, scene, { internalTexture: image });
        const release = vi.spyOn(engine, "_releaseTexture");

        const clone = source.clone();

        expect(clone).not.toBe(source);
        expect(clone.getInternalTexture()).toBe(image);
        expect(clone.isReady()).toBe(true);
        clone.dispose();
        expect(release).not.toHaveBeenCalled();
        expect(source.isReady()).toBe(true);
        source.dispose();
        expect(release).toHaveBeenCalledExactlyOnceWith(image);
    });

    it("notifies every wrapper sharing a pending internal texture when loading fails", () => {
        const firstError = vi.fn();
        const secondError = vi.fn();
        const first = new Texture("/assets/color.png", scene, { onError: firstError });
        const second = new Texture("/assets/color.png", scene, { onError: secondError });

        expect(pending).toHaveLength(1);
        expect(first.getInternalTexture()).toBe(second.getInternalTexture());

        pending[0].fail();

        expect(firstError).toHaveBeenCalledWith("Texture request failed", expect.any(Error));
        expect(secondError).toHaveBeenCalledWith("Texture request failed", expect.any(Error));
        expect(first.loadingError).toBe(true);
        expect(second.loadingError).toBe(true);
    });

    it("retries for an awaiting consumer after a non-waiting consumer's cached texture failed", async () => {
        const first = new Texture("/assets/color.png", scene);
        const failedInternalTexture = first.getInternalTexture();

        pending[0].fail();
        expect(first.loadingError).toBe(true);

        let resolveLoad!: () => void;
        let rejectLoad!: (error: Error) => void;
        const loading = new Promise<void>((resolve, reject) => {
            resolveLoad = resolve;
            rejectLoad = reject;
        });
        const second = new Texture("/assets/color.png", scene, {
            onLoad: resolveLoad,
            onError: (message, exception) => rejectLoad(new Error(exception?.message || message)),
        });

        expect(pending).toHaveLength(2);
        expect(second.getInternalTexture()).not.toBe(failedInternalTexture);
        pending[1].complete();

        await loading;
        expect(second.isReady()).toBe(true);
    });
});

describe("Texture.clone of a shared image", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const wrapImage = () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        return { image, source: new Texture(null, scene, { internalTexture: image }) };
    };

    // An HtmlElementTexture cannot be cloned: its clone() returns null.
    it.each([
        ["a texture", false],
        ["a texture that cannot be cloned", true],
    ])("leaves the source's irradiance texture in place when it is %s", (_, uncloneable) => {
        const { source } = wrapImage();
        const irradiance = new Texture(null, scene);
        const cloneIrradiance = uncloneable ? vi.spyOn(irradiance, "clone").mockReturnValue(null as unknown as Texture) : vi.spyOn(irradiance, "clone");
        source.irradianceTexture = irradiance;

        const clone = source.clone();

        expect(source.irradianceTexture).toBe(irradiance);
        expect(clone.irradianceTexture).toBe(irradiance);
        expect(cloneIrradiance).not.toHaveBeenCalled();
    });

    it("leaves the source's irradiance texture in place when the clone loads its image from the cache", () => {
        const source = new Texture("color.png", scene);
        const irradiance = new Texture(null, scene);
        source.irradianceTexture = irradiance;

        const clone = source.clone();

        expect(clone.getInternalTexture()).toBe(source.getInternalTexture());
        expect(source.irradianceTexture).toBe(irradiance);
        expect(clone.irradianceTexture).toBe(irradiance);
    });

    it("copies the irradiance texture to a clone that loads its own image", () => {
        const source = new Texture("color.png", scene);
        const irradiance = new Texture("irradiance.png", scene);
        source.irradianceTexture = irradiance;
        // Without a cached image, the clone loads its own.
        engine.getLoadedTexturesCache().length = 0;

        const clone = source.clone();

        expect(clone.getInternalTexture()).not.toBe(source.getInternalTexture());
        expect(source.irradianceTexture).toBe(irradiance);
        expect(clone.irradianceTexture).toBeInstanceOf(Texture);
        expect(clone.irradianceTexture).not.toBe(irradiance);
        expect(clone.irradianceTexture!.getInternalTexture()?.url).toBe("irradiance.png");
    });

    it("keeps the image and its settings when an observer disposes the source while the clone is constructed", () => {
        const { image, source } = wrapImage();
        source.gammaSpace = false;
        source.lodGenerationOffset = 0.3;
        source.lodGenerationScale = 0.8;
        source.linearSpecularLOD = true;
        const release = vi.spyOn(engine, "_releaseTexture");
        engine.onBeforeTextureInitObservable.addOnce(() => source.dispose());

        const clone = source.clone();

        expect(release).not.toHaveBeenCalled();
        expect(clone.getInternalTexture()).toBe(image);
        expect(clone.isReady()).toBe(true);
        expect(clone.gammaSpace).toBe(false);
        expect(clone.lodGenerationOffset).toBe(0.3);
        expect(clone.lodGenerationScale).toBe(0.8);
        expect(clone.linearSpecularLOD).toBe(true);
        clone.dispose();
        expect(release).toHaveBeenCalledExactlyOnceWith(image);
    });

    it("keeps the source's gamma space on a shared image when the clone is read first", () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        const source = new Texture(null, scene, { internalTexture: image, gammaSpace: false });

        const clone = source.clone();

        expect(clone.gammaSpace).toBe(false);
        expect(source.gammaSpace).toBe(false);
    });

    it("keeps the source's gamma space on a shared image when another wrapper of the image is read first", () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        const source = new Texture(null, scene, { internalTexture: image, gammaSpace: false });
        const clone = source.clone();
        image.incrementReferences();
        const other = new Texture(null, scene, { internalTexture: image });

        expect(other.gammaSpace).toBe(false);
        expect(clone.gammaSpace).toBe(false);
        expect(source.gammaSpace).toBe(false);
    });

    it("keeps the source's gamma space on a shared image when another wrapper of the image is read while the clone is constructed", () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        const source = new Texture(null, scene, { internalTexture: image, gammaSpace: false });
        image.incrementReferences();
        const other = new Texture(null, scene, { internalTexture: image });
        let otherGammaSpace: boolean | undefined;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            otherGammaSpace = other.gammaSpace;
        });

        const clone = source.clone();

        expect(otherGammaSpace).toBe(false);
        expect(clone.gammaSpace).toBe(false);
        expect(source.gammaSpace).toBe(false);
    });

    it("releases the clone's reference to the image, and leaves its gamma space unread, when constructing the clone fails", () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        const source = new Texture(null, scene, { internalTexture: image, gammaSpace: false });
        const release = vi.spyOn(engine, "_releaseTexture");
        engine.onBeforeTextureInitObservable.addOnce(() => {
            throw new Error("init failed");
        });

        expect(() => source.clone()).toThrow("init failed");

        expect(release).not.toHaveBeenCalled();
        // Another wrapper that reads the image first still gives it its own gamma space.
        image.incrementReferences();
        const other = new Texture(null, scene, { internalTexture: image });
        expect(other.gammaSpace).toBe(true);
        other.dispose();
        expect(release).not.toHaveBeenCalled();
        source.dispose();
        expect(release).toHaveBeenCalledExactlyOnceWith(image);
    });

    const wrapLinearImageWithOtherWrapper = () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        const source = new Texture(null, scene, { internalTexture: image, gammaSpace: false });
        image.incrementReferences();
        // a wrapper in the default gamma space (sRGB) that has not read the image yet
        const other = new Texture(null, scene, { internalTexture: image });
        return { image, source, other };
    };

    it("keeps the gamma space another wrapper of the image sets while the clone is constructed when constructing the clone fails", () => {
        const { source, other } = wrapLinearImageWithOtherWrapper();
        engine.onBeforeTextureInitObservable.addOnce(() => {
            other.gammaSpace = false;
            throw new Error("init failed");
        });

        expect(() => source.clone()).toThrow("init failed");

        expect(other.gammaSpace).toBe(false);
        expect(source.gammaSpace).toBe(false);
    });

    it("keeps the gamma space another wrapper of the image read while the clone is constructed when constructing the clone fails", () => {
        const { source, other } = wrapLinearImageWithOtherWrapper();
        let otherGammaSpace: boolean | undefined;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            otherGammaSpace = other.gammaSpace;
            throw new Error("init failed");
        });

        expect(() => source.clone()).toThrow("init failed");

        expect(otherGammaSpace).toBe(false);
        expect(other.gammaSpace).toBe(false);
        expect(source.gammaSpace).toBe(false);
    });

    it("keeps the source's gamma space on a shared image for a clone made while another clone is constructed when that other clone fails", () => {
        const { source, other } = wrapLinearImageWithOtherWrapper();
        let inner: Texture | undefined;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            inner = source.clone();
            throw new Error("init failed");
        });

        expect(() => source.clone()).toThrow("init failed");

        expect(other.gammaSpace).toBe(false);
        expect(inner!.gammaSpace).toBe(false);
        expect(source.gammaSpace).toBe(false);
    });

    it("gives a clone of another wrapper of the image, made while the clone is constructed, its own source's gamma space when the clone fails", () => {
        const { image, source, other } = wrapLinearImageWithOtherWrapper();
        const release = vi.spyOn(engine, "_releaseTexture");
        let inner: Texture | undefined;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            inner = other.clone();
            throw new Error("init failed");
        });

        expect(() => source.clone()).toThrow("init failed");

        expect(inner!.getInternalTexture()).toBe(image);
        expect(inner!.gammaSpace).toBe(true);
        expect(other.gammaSpace).toBe(true);
        expect(source.gammaSpace).toBe(true);
        // the failed clone released its reference, the inner clone keeps its own
        inner!.dispose();
        other.dispose();
        expect(release).not.toHaveBeenCalled();
        source.dispose();
        expect(release).toHaveBeenCalledExactlyOnceWith(image);
    });

    it.each([
        ["reads", (texture: Texture) => texture.gammaSpace],
        [
            "sets",
            (texture: Texture) => {
                texture.gammaSpace = false;
            },
        ],
    ])("keeps the gamma space another wrapper of the image %s before a clone of it is made while the clone is constructed when the clone fails", (_, useGammaSpace) => {
        const { source, other } = wrapLinearImageWithOtherWrapper();
        let inner: Texture | undefined;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            useGammaSpace(other);
            inner = other.clone();
            throw new Error("init failed");
        });

        expect(() => source.clone()).toThrow("init failed");

        expect(inner!.gammaSpace).toBe(false);
        expect(other.gammaSpace).toBe(false);
        expect(source.gammaSpace).toBe(false);
    });

    it("gives the image the gamma space of a clone of another wrapper made while the clone is constructed when both clones succeed", () => {
        const { image, source, other } = wrapLinearImageWithOtherWrapper();
        let inner: Texture | undefined;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            inner = other.clone();
        });

        const clone = source.clone();

        expect(clone.getInternalTexture()).toBe(image);
        expect(inner!.gammaSpace).toBe(true);
        expect(clone.gammaSpace).toBe(true);
        expect(other.gammaSpace).toBe(true);
        expect(source.gammaSpace).toBe(true);
    });

    // An observer can release the source's image and then set the gamma space of the source, which no longer wraps it.
    const detachSourceAndSetItsGammaSpace = (source: Texture) => {
        source.releaseInternalTexture();
        source.gammaSpace = true;
    };

    it("gives a shared image the source's gamma space from when the clone started when an observer detaches the source and sets its gamma space", () => {
        const { image, source, other } = wrapLinearImageWithOtherWrapper();
        engine.onBeforeTextureInitObservable.addOnce(() => detachSourceAndSetItsGammaSpace(source));

        const clone = source.clone();

        expect(source.getInternalTexture()).toBeNull();
        expect(clone.getInternalTexture()).toBe(image);
        expect(clone.gammaSpace).toBe(false);
        expect(other.gammaSpace).toBe(false);
    });

    it("leaves a shared image's gamma space unread when an observer detaches the source and sets its gamma space and the clone fails", () => {
        const { image, source, other } = wrapLinearImageWithOtherWrapper();
        const release = vi.spyOn(engine, "_releaseTexture");
        engine.onBeforeTextureInitObservable.addOnce(() => {
            detachSourceAndSetItsGammaSpace(source);
            throw new Error("init failed");
        });

        expect(() => source.clone()).toThrow("init failed");

        // the other wrapper, which reads the image first, gives it its own gamma space
        expect(other.gammaSpace).toBe(true);
        expect(release).not.toHaveBeenCalled();
        other.dispose();
        expect(release).toHaveBeenCalledExactlyOnceWith(image);
    });

    // An observer can load data into the shared image: the KTX loader gives an image with compressed sRGB data the sRGB gamma space.
    const loadSRGBKtxData = (image: InternalTexture) => {
        const data = new Uint8Array(64);
        data.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x31, 0x31, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
        const header = new DataView(data.buffer, 12);
        header.setUint32(0, 0x04030201, true); // endianness
        header.setUint32(4, 0, true); // glType: compressed
        header.setUint32(8, 1, true); // glTypeSize
        header.setUint32(16, Constants.TEXTUREFORMAT_COMPRESSED_SRGB8_ALPHA8_ETC2_EAC, true); // glInternalFormat
        header.setUint32(24, 4, true); // pixelWidth
        header.setUint32(28, 4, true); // pixelHeight
        header.setUint32(40, 1, true); // numberOfFaces
        header.setUint32(44, 1, true); // numberOfMipmapLevels
        new _KTXTextureLoader().loadData(data, image, () => {});
        expect(image._gammaSpace).toBe(true);
    };

    it("keeps the gamma space a loader gives a shared image while the clone is constructed", () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        const source = new Texture(null, scene, { internalTexture: image, gammaSpace: false });
        // sRGB data in a buffer that is not sRGB, so the gamma space is what the wrappers report
        vi.spyOn(engine, "_getUseSRGBBuffer").mockReturnValue(false);
        engine.onBeforeTextureInitObservable.addOnce(() => loadSRGBKtxData(image));

        const clone = source.clone();

        expect(clone.getInternalTexture()).toBe(image);
        expect(clone.gammaSpace).toBe(true);
        expect(source.gammaSpace).toBe(true);
    });

    it("keeps the gamma space a loader gives a shared image while the clone is constructed when the clone fails", () => {
        const image = new InternalTexture(engine, InternalTextureSource.External);
        image.isReady = true;
        // the loader gives the image the same gamma space as the source's, sRGB
        const source = new Texture(null, scene, { internalTexture: image });
        image.incrementReferences();
        const other = new Texture(null, scene, { internalTexture: image, gammaSpace: false });
        vi.spyOn(engine, "_getUseSRGBBuffer").mockReturnValue(false);
        engine.onBeforeTextureInitObservable.addOnce(() => {
            loadSRGBKtxData(image);
            throw new Error("init failed");
        });

        expect(() => source.clone()).toThrow("init failed");

        expect(other.gammaSpace).toBe(true);
        expect(source.gammaSpace).toBe(true);
    });

    it("keeps the source's gamma space on a shared image when a clone made while the clone is constructed fails", () => {
        const { source, other } = wrapLinearImageWithOtherWrapper();
        let failInit = false;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            failInit = true;
            expect(() => source.clone()).toThrow("init failed");
            failInit = false;
        });
        engine.onBeforeTextureInitObservable.add(() => {
            if (failInit) {
                throw new Error("init failed");
            }
        });

        const clone = source.clone();

        expect(other.gammaSpace).toBe(false);
        expect(clone.gammaSpace).toBe(false);
        expect(source.gammaSpace).toBe(false);
    });

    it("releases the clone's reference to the image when copying settings to the clone fails", () => {
        const { image, source } = wrapImage();
        const release = vi.spyOn(engine, "_releaseTexture");
        const textures = scene.textures.length;
        Object.defineProperty(source, "level", {
            get: () => {
                throw new Error("copy failed");
            },
        });

        expect(() => source.clone()).toThrow("copy failed");

        expect(release).not.toHaveBeenCalled();
        expect(scene.textures.length).toBe(textures);
        source.dispose();
        expect(release).toHaveBeenCalledExactlyOnceWith(image);
    });

    it("releases the clone's reference to the image when copying settings fails and disposing the clone throws", () => {
        const { image, source } = wrapImage();
        const release = vi.spyOn(engine, "_releaseTexture");
        const textures = scene.textures.length;
        engine.onBeforeTextureInitObservable.addOnce((texture) => {
            texture.onDisposeObservable.add(() => {
                throw new Error("dispose failed");
            });
        });
        Object.defineProperty(source, "level", {
            get: () => {
                throw new Error("copy failed");
            },
        });

        expect(() => source.clone()).toThrow("copy failed");

        expect(release).not.toHaveBeenCalled();
        expect(scene.textures.length).toBe(textures);
        source.dispose();
        expect(release).toHaveBeenCalledExactlyOnceWith(image);
    });
});

describe("Texture serialization of how the image is loaded", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const loadArguments = (create: { mock: { lastCall?: unknown[] } }) => {
        const args = create.mock.lastCall!;
        return { url: args[0], format: args[9], forcedExtension: args[10], mimeType: args[11] };
    };

    it("loads a parsed deferred texture with the format, forced extension and mime type of the serialized deferred texture", () => {
        scene.useDelayedTextureLoading = true;
        const source = new Texture("color.bin", scene, { format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });
        expect(source.delayLoadState).toBe(Constants.DELAYLOADSTATE_NOTLOADED);

        const serialized = JSON.parse(JSON.stringify(source.serialize()));
        expect(serialized.format).toBe(Constants.TEXTUREFORMAT_R);
        expect(serialized.forcedExtension).toBe(".ktx2");
        expect(serialized.mimeType).toBe("image/ktx2");

        const create = vi.spyOn(engine, "createTexture");
        const parsed = Texture.Parse(serialized, scene, "") as Texture;
        expect(parsed.delayLoadState).toBe(Constants.DELAYLOADSTATE_NOTLOADED);
        expect(create).not.toHaveBeenCalled();
        parsed.delayLoad();

        expect(loadArguments(create)).toEqual({ url: "color.bin", format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });
        // and serializing the parsed texture gives the same description
        expect(JSON.parse(JSON.stringify(parsed.serialize()))).toMatchObject({ format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });
    });

    it("loads a parsed texture with the format, forced extension and mime type of the serialized loaded texture", () => {
        const source = new Texture("color.bin", scene, { format: Constants.TEXTUREFORMAT_RG, forcedExtension: ".png", mimeType: "image/png" });
        expect(source.getInternalTexture()).not.toBeNull();
        const serialized = JSON.parse(JSON.stringify(source.serialize()));

        // another engine, so that the parsed texture loads its image instead of taking it from the cache
        const otherEngine = new NullEngine();
        const otherScene = new Scene(otherEngine);
        try {
            const create = vi.spyOn(otherEngine, "createTexture");
            Texture.Parse(serialized, otherScene, "");

            expect(create).toHaveBeenCalledTimes(1);
            expect(loadArguments(create)).toEqual({ url: "color.bin", format: Constants.TEXTUREFORMAT_RG, forcedExtension: ".png", mimeType: "image/png" });
        } finally {
            otherScene.dispose();
            otherEngine.dispose();
        }
    });

    it("loads a deferred texture of a parsed material with the serialized format and forced extension", () => {
        scene.useDelayedTextureLoading = true;
        const material = new StandardMaterial("material", scene);
        material.diffuseTexture = new Texture("color.bin", scene, { format: Constants.TEXTUREFORMAT_R, forcedExtension: ".png" });
        const serialized = JSON.parse(JSON.stringify(material.serialize()));

        const create = vi.spyOn(engine, "createTexture");
        const parsed = StandardMaterial.Parse(serialized, scene, "");
        const texture = parsed.diffuseTexture as Texture;
        expect(texture.delayLoadState).toBe(Constants.DELAYLOADSTATE_NOTLOADED);
        texture.delayLoad();

        expect(loadArguments(create)).toEqual({ url: "color.bin", format: Constants.TEXTUREFORMAT_R, forcedExtension: ".png", mimeType: undefined });
    });

    it("loads a texture parsed from a base64 string with the serialized format, forced extension and mime type", () => {
        const buffer = "data:image/ktx2;base64,AAAA";
        scene.useDelayedTextureLoading = true;
        const source = new Texture("data:color", scene, { buffer, format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });
        const serialized = JSON.parse(JSON.stringify(source.serialize()));
        expect(serialized.base64String).toBe(buffer);
        scene.useDelayedTextureLoading = false;

        const create = vi.spyOn(engine, "createTexture");
        Texture.Parse(serialized, scene, "");

        expect(create).toHaveBeenCalledTimes(1);
        // the bytes of the data, which a binary loader reads from the buffer
        expect(create.mock.lastCall?.[7]).toEqual(new Uint8Array([0, 0, 0]));
        expect(loadArguments(create)).toMatchObject({ url: buffer, format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });
    });

    const serializeWithForcedBuffers = (texture: Texture) => {
        const forceSerializeBuffers = Texture.ForceSerializeBuffers;
        Texture.ForceSerializeBuffers = true;
        try {
            return texture.serialize();
        } finally {
            Texture.ForceSerializeBuffers = forceSerializeBuffers;
        }
    };

    const png = "data:image/png;base64,AAAA";
    const serializeWithReadBack = (texture: Texture) => {
        engine._features.supportSyncTextureRead = true;
        vi.spyOn(texture, "_readPixelsSync").mockReturnValue(new Uint8Array(4 * 256 * 256));
        vi.stubGlobal("document", {
            createElement: () => ({
                getContext: () => ({
                    createImageData: (width: number, height: number) => ({ data: new Uint8Array(4 * width * height) }),
                    putImageData: () => {},
                    translate: () => {},
                    scale: () => {},
                    drawImage: () => {},
                }),
                toDataURL: () => png,
            }),
        });
        try {
            return JSON.parse(JSON.stringify(serializeWithForcedBuffers(texture)));
        } finally {
            vi.unstubAllGlobals();
        }
    };

    it("loads a texture parsed from a read back base64 string with the serialized format but not the source's loader", () => {
        const source = new Texture("color.bin", scene, { format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });
        const serialized = serializeWithReadBack(source);
        expect(serialized.base64String).toBe(png);
        // the read back is a PNG: the forced extension and the mime type would pick a loader that cannot read it
        expect(serialized).not.toHaveProperty("forcedExtension");
        expect(serialized).not.toHaveProperty("mimeType");
        expect(serialized.format).toBe(Constants.TEXTUREFORMAT_R);

        const create = vi.spyOn(engine, "createTexture");
        Texture.Parse(serialized, scene, "");
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.lastCall?.[7]).toBe(png);
        expect(loadArguments(create)).toMatchObject({ format: Constants.TEXTUREFORMAT_R, forcedExtension: undefined, mimeType: undefined });
    });

    it("does not give a texture parsed from a read back base64 string the compressed format a cloned texture requested", () => {
        const source = new Texture("color.ktx2", scene, { format: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM });
        // a clone requests the format its source requested
        const clone = source.clone();
        expect(clone.serialize().format).toBe(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM);

        const serialized = serializeWithReadBack(clone);
        expect(serialized.base64String).toBe(png);
        // a PNG cannot be decoded into a compressed format
        expect(serialized).not.toHaveProperty("format");

        const create = vi.spyOn(engine, "createTexture");
        Texture.Parse(serialized, scene, "");
        expect(create).toHaveBeenCalledTimes(1);
        expect(loadArguments(create)).toMatchObject({ format: null, forcedExtension: undefined, mimeType: undefined });
    });

    it("gives the loader picked by the forced extension and the mime type the bytes of a texture parsed from its embedded data", async () => {
        scene.useDelayedTextureLoading = true;
        const bytes = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x31, 0x31, 0xbb]);
        const source = new Texture("data:color", scene, { buffer: bytes, forcedExtension: ".ktx", mimeType: "image/ktx" });
        // a name of its own: a texture named by its data url is serialized by name, without its data
        source.name = "color.ktx";
        const serialized = JSON.parse(JSON.stringify(source.serialize()));
        expect(serialized.base64String).toMatch(/^data:image\/ktx;base64,/);
        scene.useDelayedTextureLoading = false;

        // the engine's own loading, which picks the loader
        vi.spyOn(engine, "createTexture").mockImplementation((...args) => ThinEngine.prototype.createTexture.call(engine, ...args));
        const loadData = vi.spyOn(_KTXTextureLoader.prototype, "loadData").mockImplementation(() => {});
        const parsed = Texture.Parse(serialized, scene, "") as Texture;

        await vi.waitFor(() => expect(loadData).toHaveBeenCalledTimes(1));
        expect(Array.from(loadData.mock.calls[0][0] as Uint8Array)).toEqual(Array.from(bytes));
        expect(parsed.loadingError).toBe(false);
    });

    it.each([true, false])(
        "loads a parsed texture with the source's loader when a deferred texture has nothing to read back (synchronous read back: %s)",
        async (supportSyncTextureRead) => {
            engine._features.supportSyncTextureRead = supportSyncTextureRead;
            scene.useDelayedTextureLoading = true;
            const source = new Texture("color.bin", scene, { format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });
            const serializationObject = serializeWithForcedBuffers(source);
            serializationObject.base64String = await serializationObject.base64String;
            const serialized = JSON.parse(JSON.stringify(serializationObject));
            expect(serialized.base64String).toBeNull();
            expect(serialized).toMatchObject({ format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });

            const create = vi.spyOn(engine, "createTexture");
            Texture.Parse(serialized, scene, "")!.delayLoad();
            expect(loadArguments(create)).toEqual({ url: "color.bin", format: Constants.TEXTUREFORMAT_R, forcedExtension: ".ktx2", mimeType: "image/ktx2" });
        }
    );

    it("parses a serialized texture without these fields as before", () => {
        const create = vi.spyOn(engine, "createTexture");
        const parsed = Texture.Parse({ name: "color.png", invertY: true, samplingMode: Texture.TRILINEAR_SAMPLINGMODE, noMipmap: false }, scene, "assets/") as Texture;

        expect(create).toHaveBeenCalledTimes(1);
        expect(loadArguments(create)).toEqual({ url: "assets/color.png", format: null, forcedExtension: undefined, mimeType: undefined });
        expect(parsed.serialize()).not.toHaveProperty("format");

        // and from a base64 string, which stays the buffer
        const base64String = "data:image/png;base64,AAAA";
        Texture.Parse({ name: "color.png", base64String }, scene, "");
        expect(create).toHaveBeenCalledTimes(2);
        expect(create.mock.lastCall?.[7]).toBe(base64String);
        expect(loadArguments(create)).toEqual({ url: base64String, format: null, forcedExtension: undefined, mimeType: undefined });
    });

    it("loads a parsed texture with an explicitly requested RGBA format", () => {
        // a JPEG loaded without a format gets an RGB texture
        scene.useDelayedTextureLoading = true;
        const source = new Texture("color.bin", scene, { format: Constants.TEXTUREFORMAT_RGBA, forcedExtension: ".jpg" });
        const serialized = JSON.parse(JSON.stringify(source.serialize()));
        expect(serialized.format).toBe(Constants.TEXTUREFORMAT_RGBA);

        const create = vi.spyOn(engine, "createTexture");
        const parsed = Texture.Parse(serialized, scene, "") as Texture;
        parsed.delayLoad();
        expect(loadArguments(create)).toEqual({ url: "color.bin", format: Constants.TEXTUREFORMAT_RGBA, forcedExtension: ".jpg", mimeType: undefined });
    });

    it.each([
        { name: "the RGB format a JPEG is given", imageFormat: Constants.TEXTUREFORMAT_RGB },
        { name: "no format yet, while it loads", imageFormat: -1 },
    ])("does not write a format for a clone of a texture loaded without one, when its image has $name", ({ imageFormat }) => {
        const source = new Texture("color.jpg", scene);
        source.getInternalTexture()!.format = imageFormat;

        const clone = source.clone();
        expect(clone.getInternalTexture()).toBe(source.getInternalTexture());
        // RGB does not exist on WebGPU: a parse there would fail to create the texture
        expect(JSON.parse(JSON.stringify(clone.serialize()))).not.toHaveProperty("format");

        // without a cached image, the clone loads the url as its source did, and the engine picks the format again
        engine.getLoadedTexturesCache().length = 0;
        const create = vi.spyOn(engine, "createTexture");
        source.clone();
        expect(loadArguments(create)).toEqual({ url: "color.jpg", format: null, forcedExtension: undefined, mimeType: undefined });
    });

    it("parses a render target texture with the format of the serialized render target texture", () => {
        const source = new RenderTargetTexture("target", 4, scene, { format: Constants.TEXTUREFORMAT_R });
        const serialized = JSON.parse(JSON.stringify(source.serialize()));
        expect(serialized.format).toBe(Constants.TEXTUREFORMAT_R);

        const create = vi.spyOn(engine, "createRenderTargetTexture");
        const parsed = Texture.Parse(serialized, scene, "");
        expect(parsed).toBeInstanceOf(RenderTargetTexture);
        // the texture it renders into has the format
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0][1]).toMatchObject({ format: Constants.TEXTUREFORMAT_R });
        expect(parsed!.serialize().format).toBe(Constants.TEXTUREFORMAT_R);
    });

    it("parses a render target texture with the packed format and type of the serialized render target texture", () => {
        const format = Constants.TEXTUREFORMAT_RGB;
        const type = Constants.TEXTURETYPE_UNSIGNED_INT_10F_11F_11F_REV;
        const source = new RenderTargetTexture("target", 4, scene, { format, type });
        const serialized = JSON.parse(JSON.stringify(source.serialize()));
        expect(serialized).toMatchObject({ format, textureType: type });

        const create = vi.spyOn(engine, "createRenderTargetTexture");
        const parsed = Texture.Parse(serialized, scene, "");
        expect(parsed).toBeInstanceOf(RenderTargetTexture);
        expect(create).toHaveBeenCalledTimes(1);
        const options = create.mock.calls[0][1] as RenderTargetCreationOptions;
        expect(options).toMatchObject({ format, type });
        // WebGPU has RGB only packed with this type: with the default type, creating the texture fails
        expect(WebGPUTextureHelper.GetWebGPUTextureFormat(options.type!, options.format!)).toBe("rg11b10ufloat");
        expect(() => WebGPUTextureHelper.GetWebGPUTextureFormat(Constants.TEXTURETYPE_UNSIGNED_BYTE, format)).toThrow();
        expect(parsed!.serialize()).toMatchObject({ format, textureType: type });
    });

    it("parses a mirror texture with the type of the serialized mirror texture", () => {
        const source = new MirrorTexture("mirror", 4, scene, false, Constants.TEXTURETYPE_HALF_FLOAT);
        const serialized = JSON.parse(JSON.stringify(source.serialize()));
        expect(serialized.textureType).toBe(Constants.TEXTURETYPE_HALF_FLOAT);

        const create = vi.spyOn(engine, "createRenderTargetTexture");
        const parsed = Texture.Parse(serialized, scene, "");
        expect(parsed).toBeInstanceOf(MirrorTexture);
        expect(create.mock.calls[0][1]).toMatchObject({ type: Constants.TEXTURETYPE_HALF_FLOAT });
    });

    it("does not write the RGBA format and the unsigned byte type a render target texture creates its texture with", () => {
        for (const options of [{}, { format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_UNSIGNED_BYTE }]) {
            const serialized = new RenderTargetTexture("target", 4, scene, options).serialize();
            expect(serialized).not.toHaveProperty("format");
            expect(serialized).not.toHaveProperty("textureType");
        }
        expect(new MirrorTexture("mirror", 4, scene).serialize()).not.toHaveProperty("textureType");
    });

    it.each([
        { name: "no options", options: {} },
        { name: "an empty forced extension and mime type", options: { forcedExtension: "", mimeType: "" } },
    ])("does not write the format, forced extension or mime type for $name", ({ options }) => {
        for (const delayed of [false, true]) {
            scene.useDelayedTextureLoading = delayed;
            const serialized = new Texture("color.png", scene, options).serialize();
            expect(serialized).not.toHaveProperty("format");
            expect(serialized).not.toHaveProperty("forcedExtension");
            expect(serialized).not.toHaveProperty("mimeType");
        }
    });
});
