import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { _KTXTextureLoader } from "core/Materials/Textures/Loaders/ktxTextureLoader";
import { Texture } from "core/Materials/Textures/texture";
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
