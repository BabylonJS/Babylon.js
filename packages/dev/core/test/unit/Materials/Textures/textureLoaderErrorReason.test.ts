import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngineStore } from "core/Engines/engineStore";
import { NullEngine } from "core/Engines/nullEngine";
import { registerTextureLoader, unregisterTextureLoader } from "core/Materials/Textures/Loaders/textureLoaderManager";
import { Texture } from "core/Materials/Textures/texture";
import { KhronosTextureContainer2 } from "core/Misc/khronosTextureContainer2";
import { Logger } from "core/Misc/logger";
import { Scene } from "core/scene";

const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
const VK_FORMAT_BC7_UNORM_BLOCK = 145;

/**
 * Writes the header of a 4x4 KTX2 file of one level, with no data format descriptor and no level data
 * @param vkFormat the vkFormat of the file: 0 is Basis Universal, which the decoder reads
 * @returns the bytes of the file
 */
function createKtx2(vkFormat: number): Uint8Array {
    const data = new Uint8Array(104);
    const view = new DataView(data.buffer);
    data.set(KTX2_IDENTIFIER);
    view.setUint32(12, vkFormat, true);
    view.setUint32(16, 1, true); // typeSize
    view.setUint32(20, 4, true); // width
    view.setUint32(24, 4, true); // height
    view.setUint32(36, 1, true); // faceCount
    view.setUint32(40, 1, true); // levelCount
    return data;
}

interface ILoadError {
    message?: string;
    exception?: any;
}

describe("The reason a texture loader fails", () => {
    let engine: NullEngine;
    let scene: Scene;
    let useFallbackTexture: boolean;

    beforeEach(() => {
        // the fallback texture is an image, which can't load here
        useFallbackTexture = EngineStore.UseFallbackTexture;
        EngineStore.UseFallbackTexture = false;
        engine = new NullEngine();
        // NullEngine creates its textures without loading them: load them through the loaders, as the other engines do, with no upload
        vi.spyOn(engine, "createTexture").mockImplementation((...args: Parameters<NullEngine["createTexture"]>) => {
            const [url, noMipmap, invertY, textureScene, samplingMode, onLoad, onError, buffer, fallback, format, forcedExtension, mimeType] = args;
            return (engine as any)._createTextureBase(
                url,
                noMipmap,
                invertY,
                textureScene,
                samplingMode,
                onLoad,
                onError,
                () => {},
                () => false,
                buffer,
                fallback,
                format,
                forcedExtension,
                mimeType
            );
        });
        scene = new Scene(engine);
        vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
    });

    afterEach(() => {
        EngineStore.UseFallbackTexture = useFallbackTexture;
        KhronosTextureContainer2.WorkerPool = undefined;
        (KhronosTextureContainer2 as any)._WorkerPoolPromise = undefined;
        unregisterTextureLoader(".test");
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    const loadTexture = async (url: string, buffer: ArrayBufferView | null = null) =>
        await new Promise<ILoadError>((resolve, reject) => {
            new Texture(url, scene, {
                buffer,
                onLoad: () => reject(new Error("the texture loaded")),
                onError: (message, exception) => resolve({ message, exception }),
            });
        });

    it("reaches onError when the KTX2 loader rejects the format of the file", async () => {
        const { message, exception } = await loadTexture("texture.ktx2", createKtx2(1234));

        expect(message).toBe("TextureLoader failed to load data: KTX2 container - vkFormat 1234 is not supported.");
        expect(exception).toBeInstanceOf(Error);
        expect(exception.message).toBe("KTX2 container - vkFormat 1234 is not supported.");
    });

    it("reaches onError when the engine lacks the capability the KTX2 format needs", async () => {
        engine.getCaps().bptc = null;

        const { message } = await loadTexture("texture.ktx2", createKtx2(VK_FORMAT_BC7_UNORM_BLOCK));

        expect(message).toBe(
            `TextureLoader failed to load data: KTX2 container - vkFormat ${VK_FORMAT_BC7_UNORM_BLOCK} needs the "bptc" capability, which the engine does not have.`
        );
    });

    it("reaches onError when the KTX2 decoder fails", async () => {
        // a worker that fails each decode, as the KTX2 decoder worker reports it
        const listeners: Record<string, (event: any) => void> = {};
        const worker = {
            addEventListener: (type: string, listener: (event: any) => void) => (listeners[type] = listener),
            removeEventListener: (type: string) => delete listeners[type],
            postMessage: (message: any) => {
                if (message.action === "decode") {
                    queueMicrotask(() => listeners.message({ data: { action: "decoded", success: false, msg: "the decoder can't read the file" } }));
                }
            },
        };
        KhronosTextureContainer2.WorkerPool = { push: (task: (worker: any, onComplete: () => void) => void) => task(worker, () => {}) } as any;

        const { message, exception } = await loadTexture("texture.ktx2", createKtx2(0));

        expect(message).toBe("TextureLoader failed to load data: the decoder can't read the file");
        expect(exception).toEqual({ message: "the decoder can't read the file" });
    });

    it("reaches onError when the data is not a KTX file", async () => {
        const { message, exception } = await loadTexture("texture.ktx", new Uint8Array(16));

        expect(message).toBe("TextureLoader failed to load data: texture missing KTX identifier");
        expect(exception).toBe("texture missing KTX identifier");
    });

    it("reaches onError when the IES loader can't read the profile", async () => {
        const { message, exception } = await loadTexture("light.ies", new TextEncoder().encode("IESNA:LM-63-2002\n"));

        expect(message).toBe("TextureLoader failed to load data: Invalid IES data: no TILT line");
        expect(exception).toBeInstanceOf(Error);
    });

    it("keeps the generic message for a loader that gives no reason", async () => {
        registerTextureLoader(".test", () => ({
            supportCascades: false,
            loadCubeData: () => {},
            loadData: (_data, _texture, callback) => callback(0, 0, false, false, () => {}, true),
        }));

        const { message, exception } = await loadTexture("texture.test", new Uint8Array(4));

        expect(message).toBe("TextureLoader failed to load data");
        expect(exception).toBeUndefined();
    });

    it("reports the reason of the original url after the transformed url fails", async () => {
        engine._transformTextureUrl = (url) => url.replace("texture.ktx2", "transformed.ktx2");
        const loadFile = vi.spyOn(engine, "_loadFile").mockImplementation((url, onSuccess) => {
            // the transformed url serves a format the loader rejects, the original one a capability the engine lacks
            onSuccess(createKtx2(url === "transformed.ktx2" ? 1234 : VK_FORMAT_BC7_UNORM_BLOCK).buffer as ArrayBuffer);
            return {} as any;
        });
        engine.getCaps().bptc = null;
        const onError = vi.fn();

        const { message } = await new Promise<ILoadError>((resolve) => {
            new Texture("texture.ktx2", scene, {
                onError: (message, exception) => {
                    onError();
                    resolve({ message, exception });
                },
            });
        });

        expect(loadFile.mock.calls.map((call) => call[0])).toEqual(["transformed.ktx2", "texture.ktx2"]);
        expect(Logger.Warn).toHaveBeenCalledWith("Failed to load transformed.ktx2, falling back to texture.ktx2");
        expect(message).toContain(`vkFormat ${VK_FORMAT_BC7_UNORM_BLOCK} needs the "bptc" capability`);
        expect(onError).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["with", { responseURL: "https://example.com/texture.ktx2" }, "https://example.com/texture.ktx2"],
        ["without", undefined, "texture.ktx2"],
    ])("names the url and passes the exception when the file request fails %s a request", async (_, request, expectedUrl) => {
        const requestError = new Error("the request failed");
        vi.spyOn(engine, "_loadFile").mockImplementation((_url, _onSuccess, _onProgress, _offlineProvider, _useArrayBuffer, onError) => {
            onError?.(request as any, requestError);
            return {} as any;
        });

        const { message, exception } = await loadTexture("texture.ktx2");

        expect(message).toBe(`Unable to load ${expectedUrl}`);
        expect(exception).toBe(requestError);
    });
});
