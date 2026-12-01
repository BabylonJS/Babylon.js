import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Texture } from "core/Materials/Textures/texture";
import { SerializationHelper } from "core/Misc/decorators.serialization";
import { Scene } from "core/scene";

describe("RawTexture.clone", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        engine.dispose();
    });

    const createSource = (sceneOrEngine: Scene | NullEngine = scene) =>
        new RawTexture(
            new Uint8Array(2 * 4 * 4),
            2,
            4,
            Constants.TEXTUREFORMAT_RGBA,
            sceneOrEngine,
            false,
            true,
            Texture.NEAREST_SAMPLINGMODE,
            Constants.TEXTURETYPE_UNSIGNED_BYTE
        );

    it("shares the source's internal texture without allocating or releasing storage", () => {
        const source = createSource();
        const createRawTexture = vi.spyOn(engine, "createRawTexture");
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");

        const clone = source.clone();

        expect(clone).toBeInstanceOf(RawTexture);
        expect(clone.getInternalTexture()).toBe(source.getInternalTexture());
        expect(createRawTexture).not.toHaveBeenCalled();
        expect(releaseTexture).not.toHaveBeenCalled();
    });

    it("releases the shared internal texture once, after both textures are disposed", () => {
        const source = createSource();
        const internalTexture = source.getInternalTexture()!;
        const clone = source.clone();
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");

        clone.dispose();

        expect(releaseTexture).not.toHaveBeenCalled();
        expect(source.getInternalTexture()).toBe(internalTexture);

        source.dispose();

        expect(releaseTexture).toHaveBeenCalledExactlyOnceWith(internalTexture);
    });

    it("keeps the shared internal texture when the source is disposed first", () => {
        const source = createSource();
        const internalTexture = source.getInternalTexture()!;
        const clone = source.clone();
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");

        source.dispose();

        expect(releaseTexture).not.toHaveBeenCalled();
        expect(clone.getInternalTexture()).toBe(internalTexture);

        clone.dispose();

        expect(releaseTexture).toHaveBeenCalledExactlyOnceWith(internalTexture);
    });

    it("gives a raw texture created while the clone is constructed its own storage", () => {
        const source = createSource();
        const createRawTexture = vi.spyOn(engine, "createRawTexture");
        let created: RawTexture | undefined;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            created = new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene);
        });

        const clone = source.clone();

        expect(clone.getInternalTexture()).toBe(source.getInternalTexture());
        expect(createRawTexture).toHaveBeenCalledOnce();
        expect(created!.getInternalTexture()).toBe(createRawTexture.mock.results[0].value);
        expect(created!.getSize()).toEqual({ width: 1, height: 1 });
    });

    it("gives a raw texture created while the clone's arguments are read its own storage", () => {
        const source = createSource();
        let created: RawTexture | undefined;
        Object.defineProperty(source, "format", {
            get: () => {
                created ??= new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene);
                return Constants.TEXTUREFORMAT_RGBA;
            },
        });
        const createRawTexture = vi.spyOn(engine, "createRawTexture");

        const clone = source.clone();

        expect(clone.getInternalTexture()).toBe(source.getInternalTexture());
        expect(createRawTexture).toHaveBeenCalledOnce();
        expect(created!.getInternalTexture()).toBe(createRawTexture.mock.results[0].value);
    });

    it("gives a raw texture created after a clone its own storage", () => {
        const source = createSource();
        source.clone();
        const createRawTexture = vi.spyOn(engine, "createRawTexture");

        const created = new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene);

        expect(createRawTexture).toHaveBeenCalledOnce();
        expect(created.getInternalTexture()).toBe(createRawTexture.mock.results[0].value);
    });

    it("keeps the shared data when an observer disposes the source during construction", () => {
        const source = createSource();
        const internalTexture = source.getInternalTexture()!;
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");
        engine.onBeforeTextureInitObservable.addOnce(() => source.dispose());

        const clone = source.clone();

        expect(releaseTexture).not.toHaveBeenCalledWith(internalTexture);
        expect(clone.getInternalTexture()).toBe(internalTexture);
        releaseTexture.mockClear();

        clone.dispose();

        expect(releaseTexture).toHaveBeenCalledExactlyOnceWith(internalTexture);
    });

    it("keeps settings stored on the shared texture when an observer disposes the source during construction", () => {
        const source = createSource();
        source.gammaSpace = false;
        source.lodGenerationScale = 0.35;
        engine.onBeforeTextureInitObservable.addOnce(() => source.dispose());

        const clone = source.clone();

        expect(clone.gammaSpace).toBe(false);
        expect(clone.lodGenerationScale).toBe(0.35);
    });

    it("shows observers the irradiance texture and keeps one they assign during construction", () => {
        const source = createSource();
        source.irradianceTexture = createSource();
        const replacement = createSource();
        let observed: unknown;
        engine.onBeforeTextureInitObservable.addOnce(() => {
            observed = source.irradianceTexture;
            source.irradianceTexture = replacement;
        });
        const irradiance = source.irradianceTexture;

        const clone = source.clone();

        expect(observed).toBe(irradiance);
        expect(source.irradianceTexture).toBe(replacement);
        expect(clone.irradianceTexture).toBe(replacement);
    });

    it("shows the irradiance texture to a settings copy that reads and replaces it, and does not clone it", () => {
        const source = createSource();
        const irradiance = createSource();
        source.irradianceTexture = irradiance;
        const existingClone = source.clone();
        const replacement = createSource();
        const observed: unknown[] = [];
        source.metadata = {
            slice: () => {
                observed.push(source.irradianceTexture, existingClone.irradianceTexture);
                source.irradianceTexture = replacement;
                return {};
            },
        };
        const textureCount = scene.textures.length;

        const clone = source.clone();

        expect(observed).toEqual([irradiance, irradiance]);
        expect(source.irradianceTexture).toBe(replacement);
        expect(existingClone.irradianceTexture).toBe(replacement);
        expect(clone.irradianceTexture).toBe(replacement);
        // Only the clone itself is added; neither irradiance texture is copied.
        expect(scene.textures.length).toBe(textureCount + 1);
    });

    it("leaves the source's irradiance texture on both textures", () => {
        const source = createSource();
        const irradiance = createSource();
        source.irradianceTexture = irradiance;
        const textureCount = scene.textures.length;

        const clone = source.clone();

        expect(source.irradianceTexture).toBe(irradiance);
        expect(clone.irradianceTexture).toBe(irradiance);
        // Only the clone itself is added; the irradiance texture is not copied.
        expect(scene.textures.length).toBe(textureCount + 1);
    });

    it("keeps the clone's own unique ID when unique IDs are copied", () => {
        const source = createSource();
        const allowLoadingUniqueId = SerializationHelper.AllowLoadingUniqueId;
        SerializationHelper.AllowLoadingUniqueId = true;
        try {
            const clone = source.clone();

            expect(clone.uniqueId).not.toBe(source.uniqueId);
            expect(scene.getTextureByUniqueId(clone.uniqueId)).toBe(clone);
        } finally {
            SerializationHelper.AllowLoadingUniqueId = allowLoadingUniqueId;
        }
    });

    it("keeps the clone's own unique ID when unique IDs are copied and copying the settings fails", () => {
        const source = createSource();
        const removedIds: number[] = [];
        scene.onTextureRemovedObservable.add((texture) => removedIds.push(texture.uniqueId));
        source.metadata = {
            slice: () => {
                throw new Error("copy failed");
            },
        };
        const allowLoadingUniqueId = SerializationHelper.AllowLoadingUniqueId;
        SerializationHelper.AllowLoadingUniqueId = true;
        try {
            expect(() => source.clone()).toThrow("copy failed");
        } finally {
            SerializationHelper.AllowLoadingUniqueId = allowLoadingUniqueId;
        }

        expect(removedIds).toHaveLength(1);
        expect(removedIds[0]).not.toBe(source.uniqueId);
    });

    it("releases the clone's reference when copying the settings fails", () => {
        const source = createSource();
        const internalTexture = source.getInternalTexture()!;
        source.metadata = {
            slice: () => {
                throw new Error("copy failed");
            },
        };
        const textureCount = scene.textures.length;

        expect(() => source.clone()).toThrow("copy failed");

        expect(scene.textures.length).toBe(textureCount);
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");
        source.dispose();
        expect(releaseTexture).toHaveBeenCalledExactlyOnceWith(internalTexture);
    });

    it("releases the clone's reference when copying the settings fails and disposing the clone throws", () => {
        const source = createSource();
        const internalTexture = source.getInternalTexture()!;
        engine.onBeforeTextureInitObservable.addOnce((texture) => {
            texture.onDisposeObservable.add(() => {
                throw new Error("dispose failed");
            });
        });
        source.metadata = {
            slice: () => {
                throw new Error("copy failed");
            },
        };
        const textureCount = scene.textures.length;

        expect(() => source.clone()).toThrow();

        expect(scene.textures.length).toBe(textureCount);
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");
        source.dispose();
        expect(releaseTexture).toHaveBeenCalledExactlyOnceWith(internalTexture);
    });

    it("releases the shared texture with its irradiance texture when a failed copy held the last reference", () => {
        const source = createSource();
        const internalTexture = source.getInternalTexture()!;
        const irradiance = createSource();
        source.irradianceTexture = irradiance;
        // Engines dispose the irradiance texture stored on an internal texture when they release it.
        let irradianceAtRelease: unknown;
        const releaseTexture = vi.spyOn(engine, "_releaseTexture").mockImplementation((texture) => {
            if (texture === internalTexture) {
                irradianceAtRelease = texture._irradianceTexture;
            }
        });
        source.metadata = {
            slice: () => {
                source.dispose();
                throw new Error("copy failed");
            },
        };

        expect(() => source.clone()).toThrow("copy failed");

        expect(releaseTexture).toHaveBeenCalledWith(internalTexture);
        expect(irradianceAtRelease).toBe(irradiance);
    });

    it("copies the source's texture settings", () => {
        const source = createSource();
        source.name = "source";
        source.wrapU = Texture.WRAP_ADDRESSMODE;
        source.wrapV = Texture.MIRROR_ADDRESSMODE;
        source.level = 0.5;
        source.coordinatesIndex = 1;
        source.uScale = 2;
        source.vOffset = 0.25;
        source.hasAlpha = true;
        source.anisotropicFilteringLevel = 8;

        const clone = source.clone() as RawTexture;

        expect(clone.name).toBe("source");
        expect(clone.wrapU).toBe(Texture.WRAP_ADDRESSMODE);
        expect(clone.wrapV).toBe(Texture.MIRROR_ADDRESSMODE);
        expect(clone.level).toBe(0.5);
        expect(clone.coordinatesIndex).toBe(1);
        expect(clone.uScale).toBe(2);
        expect(clone.vOffset).toBe(0.25);
        expect(clone.hasAlpha).toBe(true);
        expect(clone.anisotropicFilteringLevel).toBe(8);
        expect(clone.format).toBe(Constants.TEXTUREFORMAT_RGBA);
        expect(clone.samplingMode).toBe(Texture.NEAREST_SAMPLINGMODE);
        expect(clone.invertY).toBe(true);
        expect(clone.getSize()).toEqual({ width: 2, height: 4 });
    });

    it("belongs to the source's engine when the source has no scene", () => {
        const source = createSource(engine);

        const clone = source.clone() as RawTexture;

        expect(clone.getScene()).toBeNull();
        expect(clone.getInternalTexture()).toBe(source.getInternalTexture());
        const updateRawTexture = vi.spyOn(engine, "updateRawTexture");
        clone.update(new Uint8Array(2 * 4 * 4));
        expect(updateRawTexture.mock.calls[0][0]).toBe(source.getInternalTexture());
    });
});
