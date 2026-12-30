import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { type Engine, NullEngine, ThinEngine, WebGPUEngine } from "core/Engines";
import { Constants } from "core/Engines/constants";
import { BaseTexture, CubeTexture, InternalTexture } from "core/Materials";
import { InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Scene } from "core/scene";
import { _KTXTextureLoader } from "core/Materials/Textures/Loaders/ktxTextureLoader";
import { type IWebRequest } from "core/Misc/interfaces/iWebRequest";

/**
 * Helper to create a CubeTexture with a manually configured InternalTexture
 * in the engine's cache, avoiding network requests in tests.
 */
function createCachedCubeTexture(engine: Engine, scene: Scene, url: string): { cubeTexture: CubeTexture; internalTexture: InternalTexture } {
    // Use delayed loading to prevent the constructor from triggering XMLHttpRequest
    scene.useDelayedTextureLoading = true;
    const cubeTexture = new CubeTexture(url, scene);
    scene.useDelayedTextureLoading = false;

    // Create an InternalTexture and configure it to match the cache lookup keys
    const internalTexture = new InternalTexture(engine, InternalTextureSource.Unknown);
    internalTexture.url = url;
    internalTexture.generateMipMaps = true;
    internalTexture.isCube = true;
    internalTexture.isReady = true;

    // Assign the InternalTexture to the CubeTexture and register it in the engine's cache
    cubeTexture._texture = internalTexture;
    engine.getLoadedTexturesCache().push(internalTexture);

    return { cubeTexture, internalTexture };
}

describe("CubeTexture", () => {
    let engine: Engine;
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
        scene.dispose();
        engine.dispose();
    });

    describe.each([
        { name: "WebGL", createCubeTexture: ThinEngine.prototype.createCubeTexture, createPrefilteredCubeTexture: ThinEngine.prototype.createPrefilteredCubeTexture },
        { name: "WebGPU", createCubeTexture: WebGPUEngine.prototype.createCubeTexture, createPrefilteredCubeTexture: WebGPUEngine.prototype.createPrefilteredCubeTexture },
    ])("$name cube loading", ({ createCubeTexture, createPrefilteredCubeTexture }) => {
        it.each([
            { url: "environment.ktx", forcedExtension: undefined },
            { url: "environment.ktx?version=1", forcedExtension: undefined },
            { url: "environment.bin", forcedExtension: ".ktx" },
            { url: "environment.ktx2", forcedExtension: undefined },
            { url: "environment.ktx2?version=1", forcedExtension: undefined },
            { url: "environment.bin", forcedExtension: ".ktx2" },
        ])("does not route $url as a single-file KTX cube", async ({ url, forcedExtension }) => {
            vi.spyOn(engine, "createCubeTexture").mockImplementation((...args) => createCubeTexture.call(engine, ...args));
            const loadFile = vi.spyOn(engine, "_loadFile").mockImplementation(vi.fn());
            const loadCubeData = vi.spyOn(_KTXTextureLoader.prototype, "loadCubeData");
            const onLoad = vi.fn();
            const onError = vi.fn();
            const cube = new CubeTexture(url, scene, { forcedExtension, onLoad, onError });

            await vi.waitFor(() => expect(onError).toHaveBeenCalled());

            expect(onError).toHaveBeenCalledWith("Textures type does not support cascades.", undefined);
            expect(loadFile).not.toHaveBeenCalled();
            expect(loadCubeData).not.toHaveBeenCalled();
            expect(onLoad).not.toHaveBeenCalled();
            expect(cube.isReady()).toBe(false);
        });

        it("reports a request that throws once the loader is ready through onError, once and without an unhandled rejection", async () => {
            const unhandledRejections: unknown[] = [];
            const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);
            process.on("unhandledRejection", onUnhandledRejection);
            try {
                vi.spyOn(engine, "createCubeTexture").mockImplementation((...args) => createCubeTexture.call(engine, ...args));
                // as in Node, where there is no XMLHttpRequest
                const failure = new ReferenceError("XMLHttpRequest is not defined");
                const loadFile = vi.spyOn(engine, "_loadFile").mockImplementation(() => {
                    throw failure;
                });
                const onLoad = vi.fn();
                const onError = vi.fn();
                const cube = new CubeTexture("environment.env", scene, { onLoad, onError });
                const internalTexture = cube.getInternalTexture()!;

                await vi.waitFor(() => expect(onError).toHaveBeenCalled());
                // Let an unhandled rejection, or a second report, surface.
                await new Promise((resolve) => setTimeout(resolve, 10));

                expect(loadFile).toHaveBeenCalledTimes(1);
                expect(onError).toHaveBeenCalledTimes(1);
                expect(onError).toHaveBeenCalledWith("Failed to load the cube texture", failure);
                expect(onLoad).not.toHaveBeenCalled();
                expect(cube.isReady()).toBe(false);
                expect(cube.loadingError).toBe(true);
                // disposed once, like the texture of any other failed load
                expect(internalTexture._references).toBe(0);
                expect(unhandledRejections).toEqual([]);
            } finally {
                process.off("unhandledRejection", onUnhandledRejection);
            }
        });

        it("reports a cascade whose second request throws once, and not again when its first request fails later", async () => {
            vi.spyOn(engine, "createCubeTexture").mockImplementation((...args) => createCubeTexture.call(engine, ...args));
            const failure = new ReferenceError("XMLHttpRequest is not defined");
            const requestErrors: Array<(request?: IWebRequest, exception?: any) => void> = [];
            const loadFile = vi.spyOn(engine, "_loadFile").mockImplementation((_url, _onSuccess, _onProgress, _offlineProvider, _useArrayBuffer, onRequestError) => {
                if (requestErrors.length > 0) {
                    throw failure;
                }
                requestErrors.push(onRequestError!);
                return {} as any;
            });
            const onError = vi.fn();
            const files = ["px", "py", "pz", "nx", "ny", "nz"].map((face) => `sky_${face}.dds`);
            const cube = new CubeTexture("sky.dds", scene, { files, onError });
            const internalTexture = cube.getInternalTexture()!;

            await vi.waitFor(() => expect(onError).toHaveBeenCalled());
            // the request of the first face, which started, fails after the second one threw
            requestErrors[0]({ status: 404, statusText: "Not Found" } as IWebRequest);

            expect(loadFile).toHaveBeenCalledTimes(2);
            expect(onError).toHaveBeenCalledExactlyOnceWith("Failed to load the cube texture", failure);
            // disposed once
            expect(internalTexture._references).toBe(0);
        });

        it("forwards a public prefiltered buffer to the cube loader", () => {
            vi.spyOn(engine, "createPrefilteredCubeTexture").mockImplementation((...args) => createPrefilteredCubeTexture.call(engine, ...args));
            const createCube = vi.spyOn(engine, "createCubeTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.Cube));
            const buffer = new DataView(new ArrayBuffer(8), 1, 3);

            new CubeTexture("prefiltered.dds", scene, { prefiltered: true, buffer, createPolynomials: false });

            expect(createCube).toHaveBeenCalledTimes(1);
            expect(createCube).toHaveBeenCalledWith(
                "prefiltered.dds",
                scene,
                null,
                false,
                expect.any(Function),
                expect.any(Function),
                Constants.TEXTUREFORMAT_RGBA,
                null,
                false,
                0.8,
                0,
                null,
                undefined,
                false,
                buffer
            );
        });
    });

    describe("single-file extension from the URL", () => {
        it.each(["environment.env", "environment.env?v=1.2", "environment.ENV?v=1.2", "getEnvironment.php?file=environment.env"])(
            "hands no face files to the engine for %s",
            (url) => {
                const createCube = vi.spyOn(engine, "createCubeTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.Cube));

                const cube = new CubeTexture(url, scene, { createPolynomials: false });

                expect(createCube).toHaveBeenCalledTimes(1);
                expect(createCube.mock.calls[0][0]).toBe(url);
                // no "_px.jpg", ... face URLs: the .env file holds all the faces
                expect(createCube.mock.calls[0][2]).toEqual([]);
                expect(cube.gammaSpace).toBe(false);
            }
        );
    });

    describe("misleading extension in the URL", () => {
        it.each([undefined, ["px.jpg", "py.jpg", "pz.jpg", "nx.jpg", "ny.jpg", "nz.jpg"]])("keeps the faces of sky.environment?v=1.2 (files=%s)", (files) => {
            const createCube = vi.spyOn(engine, "createCubeTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.Cube));
            const url = "sky.environment?v=1.2";

            const cube = new CubeTexture(url, scene, { files, createPolynomials: false });

            expect(createCube).toHaveBeenCalledTimes(1);
            // ".environment" is not ".env": the faces are loaded, in gamma space
            expect(createCube.mock.calls[0][2]).toEqual(files ?? ["_px.jpg", "_py.jpg", "_pz.jpg", "_nx.jpg", "_ny.jpg", "_nz.jpg"].map((suffix) => url + suffix));
            expect(cube.gammaSpace).toBe(true);
        });
    });

    describe("clone", () => {
        it("should preserve irradianceTexture on both original and clone when InternalTexture is shared", () => {
            const { cubeTexture, internalTexture } = createCachedCubeTexture(engine, scene, "test-env.env");

            // Simulate what the environment texture loader does:
            // set _irradianceTexture on the InternalTexture
            const irradianceInternalTexture = new InternalTexture(engine, InternalTextureSource.RenderTarget);
            const irradianceBaseTexture = new BaseTexture(engine, irradianceInternalTexture);
            internalTexture._irradianceTexture = irradianceBaseTexture;

            // Verify irradianceTexture is set before cloning
            expect(cubeTexture.irradianceTexture).toBe(irradianceBaseTexture);

            // Clone the CubeTexture — the clone's constructor finds the same
            // InternalTexture from cache, so both share it.
            const clonedTexture = cubeTexture.clone();

            // Both original and clone should still reference the same irradianceTexture
            expect(cubeTexture.irradianceTexture).toBe(irradianceBaseTexture);
            expect(clonedTexture.irradianceTexture).toBe(irradianceBaseTexture);
        });
    });

    describe("serialization of the format", () => {
        const parseAndLoad = (serialized: any) => {
            const createCube = vi.spyOn(engine, "createCubeTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.Cube));
            scene.useDelayedTextureLoading = true;
            const parsed = CubeTexture.Parse(serialized, scene, "");
            expect(parsed.delayLoadState).toBe(Constants.DELAYLOADSTATE_NOTLOADED);
            expect(createCube).not.toHaveBeenCalled();
            parsed.delayLoad();
            expect(createCube).toHaveBeenCalledTimes(1);
            // url, format, forced extension
            return [createCube.mock.calls[0][0], createCube.mock.calls[0][6], createCube.mock.calls[0][7]];
        };

        it("loads a parsed deferred cube texture with the format and forced extension of the serialized deferred cube texture", () => {
            scene.useDelayedTextureLoading = true;
            const source = new CubeTexture("sky.bin", scene, { format: Constants.TEXTUREFORMAT_RGB, forcedExtension: ".dds" });
            expect(source.delayLoadState).toBe(Constants.DELAYLOADSTATE_NOTLOADED);

            const serialized = JSON.parse(JSON.stringify(source.serialize()));
            expect(serialized.format).toBe(Constants.TEXTUREFORMAT_RGB);

            expect(parseAndLoad(serialized)).toEqual(["sky.bin", Constants.TEXTUREFORMAT_RGB, ".dds"]);
        });

        it("parses a serialized cube texture without a format as RGBA, and does not write the RGBA format", () => {
            expect(parseAndLoad({ name: "sky.bin", isCube: true, forcedExtension: ".dds" })).toEqual(["sky.bin", Constants.TEXTUREFORMAT_RGBA, ".dds"]);

            scene.useDelayedTextureLoading = true;
            expect(new CubeTexture("sky.bin", scene).serialize()).not.toHaveProperty("format");
            expect(new CubeTexture("sky.bin", scene, { format: Constants.TEXTUREFORMAT_RGBA }).serialize()).not.toHaveProperty("format");
        });
    });
});
