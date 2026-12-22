import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { Engine, NullEngine, ThinEngine, WebGPUEngine } from "core/Engines";
import { AbstractEngine } from "core/Engines/abstractEngine";
import { CubeTexture } from "core/Materials";
import { Scene } from "core/scene";
import { CreateMockWebGL2Canvas } from "./mockWebGL2Canvas";
// Side-effect import: registers the texture-selector augmentation on AbstractEngine.prototype.
import "core/Engines/AbstractEngine/abstractEngine.textureSelector";

describe("AbstractEngine texture selector", () => {
    describe("Prototype augmentation", () => {
        it("registers methods on AbstractEngine.prototype (not Engine.prototype)", () => {
            // This is the core regression check: the methods must live on AbstractEngine so
            // they are inherited by every engine implementation, including WebGPU and Native
            // engines that do not extend Engine.
            expect(typeof (AbstractEngine.prototype as any).setTextureFormatToUse).toBe("function");
            expect(typeof (AbstractEngine.prototype as any).setCompressedTextureExclusions).toBe("function");
            expect(Object.getOwnPropertyDescriptor(AbstractEngine.prototype, "texturesSupported")).toBeDefined();
            expect(Object.getOwnPropertyDescriptor(AbstractEngine.prototype, "textureFormatInUse")).toBeDefined();
        });
    });

    describe("setTextureFormatToUse", () => {
        let engine: NullEngine;

        beforeEach(() => {
            engine = new NullEngine();
            // Reset state from any previous test.
            engine._transformTextureUrl = null;
            (engine as any)._textureFormatInUse = "";
        });

        it("selects the matching format and sets the URL transform when caps are supported", () => {
            engine.getCaps().astc = true as any;

            const result = engine.setTextureFormatToUse(["-astc.ktx", "-dxt.ktx"]);

            expect(result).toBe("-astc.ktx");
            expect(engine.textureFormatInUse).toBe("-astc.ktx");
            expect(engine._transformTextureUrl).not.toBeNull();
        });

        it("clears the URL transform and returns null when no format matches", () => {
            engine.getCaps().astc = undefined as any;
            engine.getCaps().s3tc = undefined as any;
            engine.getCaps().etc1 = undefined as any;
            engine.getCaps().etc2 = undefined as any;
            engine.getCaps().pvrtc = undefined as any;
            // Pre-set state to verify it gets reset.
            engine._transformTextureUrl = (url: string) => url;
            (engine as any)._textureFormatInUse = "-astc.ktx";

            const result = engine.setTextureFormatToUse(["-astc.ktx"]);

            expect(result).toBeNull();
            expect(engine.textureFormatInUse).toBeNull();
            expect(engine._transformTextureUrl).toBeNull();
        });

        it("rewrites texture URLs based on the selected format", () => {
            engine.getCaps().s3tc = true as any;
            engine.setTextureFormatToUse(["-dxt.ktx"]);

            expect(engine._transformTextureUrl).not.toBeNull();
            const transformed = engine._transformTextureUrl!("https://example.com/path/texture.png?v=1");
            expect(transformed).toBe("https://example.com/path/texture-dxt.ktx?v=1");
        });

        it.each([
            { url: "../textures/grass.PNG", expected: "../textures/grass-dxt.ktx" },
            { url: "https://example.com/textures/grass.png?v=1.2", expected: "https://example.com/textures/grass-dxt.ktx?v=1.2" },
            { url: "textures/grass.png?v=1.2#a.b", expected: "textures/grass-dxt.ktx?v=1.2#a.b" },
            { url: "textures/grass.png?a=1?b=2", expected: "textures/grass-dxt.ktx?a=1?b=2" },
            { url: "textures/grass.png#a.b", expected: "textures/grass-dxt.ktx" },
            { url: "textures/grass.png#a", expected: "textures/grass-dxt.ktx" },
            { url: "https://assets.example.com/textures/skybox", expected: "https://assets.example.com/textures/skybox-dxt.ktx" },
            { url: "https://assets.example.com/textures/skybox?v=1.2", expected: "https://assets.example.com/textures/skybox-dxt.ktx?v=1.2" },
            { url: "textures.v2/skybox", expected: "textures.v2/skybox-dxt.ktx" },
            { url: "./skybox", expected: "./skybox-dxt.ktx" },
            { url: "../textures/skybox", expected: "../textures/skybox-dxt.ktx" },
        ])("rewrites $url to $expected", ({ url, expected }) => {
            engine.getCaps().s3tc = true as any;
            engine.setTextureFormatToUse(["-dxt.ktx"]);

            expect(engine._transformTextureUrl!(url)).toBe(expected);
        });

        it("setCompressedTextureExclusions skips the URL rewrite for excluded files", () => {
            engine.getCaps().s3tc = true as any;
            engine.setTextureFormatToUse(["-dxt.ktx"]);
            engine.setCompressedTextureExclusions([".env"]);

            const transformed = engine._transformTextureUrl!("https://example.com/skybox.env");
            expect(transformed).toBe("https://example.com/skybox.env");
        });
    });

    describe("createTexture", () => {
        beforeEach(() => {
            vi.stubGlobal("WebGL2RenderingContext", { SRGB: 0x8c40, SRGB8: 0x8c41, SRGB8_ALPHA8: 0x8c43 });
        });

        afterEach(() => {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
        });

        it("loads the compressed texture when the query string has a dot", () => {
            const { canvas, context } = CreateMockWebGL2Canvas();
            (context as unknown as { createTexture: () => object }).createTexture = () => ({});
            const engine = new Engine(canvas, false);
            const pendingLoader = new Promise<never>(() => {});
            const getLoader = vi.spyOn(AbstractEngine, "GetCompatibleTextureLoader").mockImplementation((extension) => (extension === ".ktx" ? pendingLoader : null));
            const loadFile = vi.spyOn(engine, "_loadFile").mockImplementation(vi.fn());
            const loadImage = vi.spyOn(AbstractEngine, "_FileToolsLoadImage").mockImplementation(() => null);

            try {
                engine.getCaps().s3tc = true as any;
                engine.setTextureFormatToUse(["-dxt.ktx"]);
                engine.createTexture("textures/grass.png?v=1.2", true, false, null);

                expect(getLoader).toHaveLastReturnedWith(pendingLoader);
                expect(getLoader).toHaveBeenLastCalledWith(".ktx", undefined);
                expect(loadFile).toHaveBeenCalledOnce();
                expect(loadFile.mock.calls[0][0]).toBe("textures/grass-dxt.ktx?v=1.2");
                expect(loadImage).not.toHaveBeenCalled();
            } finally {
                engine.dispose();
            }
        });
    });

    describe.each([
        { name: "WebGL", createCubeTexture: ThinEngine.prototype.createCubeTexture },
        { name: "WebGPU", createCubeTexture: WebGPUEngine.prototype.createCubeTexture },
    ])("$name cube texture", ({ createCubeTexture }) => {
        const faces = ["px", "py", "pz", "nx", "ny", "nz"].map((face) => `textures/skybox_${face}.jpg`);
        let engine: NullEngine;
        let scene: Scene;

        beforeEach(() => {
            engine = new NullEngine();
            scene = new Scene(engine);
            vi.spyOn(engine, "createCubeTexture").mockImplementation((...args) => createCubeTexture.call(engine, ...args));
            engine.getCaps().s3tc = true as any;
            engine.setTextureFormatToUse(["-dxt.ktx"]);
        });

        afterEach(() => {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        });

        it.each(["textures/skybox?v=2", "textures/skybox?v=1.2", "textures/skybox"])("loads the six face images of %s", async (rootUrl) => {
            const loadImage = vi.spyOn(engine, "_partialLoadImg").mockImplementation(vi.fn());
            const loadFile = vi.spyOn(engine, "_loadFile").mockImplementation(vi.fn());
            const onError = vi.fn();

            new CubeTexture(rootUrl, scene, { files: faces, onError });

            await vi.waitFor(() => expect(loadImage.mock.calls.length + onError.mock.calls.length).toBeGreaterThan(0));
            expect(onError).not.toHaveBeenCalled();
            expect(loadImage.mock.calls.map((call) => call[0])).toEqual(faces);
            expect(loadFile).not.toHaveBeenCalled();
        });

        it("still loads the compressed cube when no face files are given", async () => {
            const loadImage = vi.spyOn(engine, "_partialLoadImg").mockImplementation(vi.fn());
            const loadFile = vi.spyOn(engine, "_loadFile").mockImplementation(vi.fn());

            engine.createCubeTexture("textures/skybox?v=2", scene, null, false, null, null, undefined, null);

            await vi.waitFor(() => expect(loadFile).toHaveBeenCalledOnce());
            expect(loadFile.mock.calls[0][0]).toBe("textures/skybox-dxt.ktx?v=2");
            expect(loadImage).not.toHaveBeenCalled();
        });
    });
});
