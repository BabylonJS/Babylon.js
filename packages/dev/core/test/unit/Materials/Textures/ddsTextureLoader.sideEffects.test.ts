import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("DDS cube texture polynomial registration", () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each([
        { backend: "WebGL", createPolynomials: true },
        { backend: "WebGL", createPolynomials: false },
        { backend: "WebGPU", createPolynomials: true },
        { backend: "WebGPU", createPolynomials: false },
    ])("exposes $backend prefiltered coefficients (createPolynomials=$createPolynomials)", async ({ backend, createPolynomials }) => {
        const { BaseTexture } = await import("core/Materials/Textures/baseTexture.pure");
        const { InternalTexture, InternalTextureSource } = await import("core/Materials/Textures/internalTexture");
        const { NullEngine } = await import("core/Engines/nullEngine.pure");
        const { ThinEngine } = await import("core/Engines/thinEngine.pure");
        const { WebGPUEngine } = await import("core/Engines/webgpuEngine.pure");
        const { RegisterEnginePrefilteredCubeTexture } = await import("core/Engines/Extensions/engine.prefilteredCubeTexture.pure");
        const { _DDSTextureLoader } = await import("core/Materials/Textures/Loaders/ddsTextureLoader");
        const { DDSTools } = await import("core/Misc/dds.pure");
        const { SphericalPolynomial } = await import("core/Maths/sphericalPolynomial.pure");
        RegisterEnginePrefilteredCubeTexture();

        const engine = new NullEngine();
        const internalTexture = new InternalTexture(engine, InternalTextureSource.Cube);
        const texture = new BaseTexture(engine, internalTexture);
        const loader = new _DDSTextureLoader();
        const polynomial = new SphericalPolynomial();
        polynomial.x.copyFromFloats(1, 2, 3);
        const header = new Int32Array(36);
        header[3] = header[4] = 1;
        header[7] = 1;
        header[20] = 4;
        const buffer = new Uint8Array(header.buffer);

        vi.spyOn(engine, "getCaps").mockReturnValue({ ...engine.getCaps(), textureLOD: true });
        vi.spyOn(engine, "_unpackFlipY").mockImplementation(() => {});
        Object.assign(engine, { _setCubeMapTextureParams: vi.fn() });
        vi.spyOn(DDSTools, "UploadDDSLevels").mockImplementation((_engine, _texture, _data, info) => {
            if (info.sphericalPolynomial) {
                info.sphericalPolynomial = polynomial;
            }
        });
        engine.createCubeTexture = (_url, _scene, _files, _noMipmap, onLoad, _onError, _format, _extension, generatePolynomials = false) => {
            loader.loadCubeData(buffer, internalTexture, !!generatePolynomials, onLoad ?? null);
            return internalTexture;
        };
        const onLoad = vi.fn(() => texture.sphericalPolynomial);

        try {
            expect(texture.sphericalPolynomial).toBeUndefined();
            const createPrefiltered = backend === "WebGL" ? ThinEngine.prototype.createPrefilteredCubeTexture : WebGPUEngine.prototype.createPrefilteredCubeTexture;
            createPrefiltered.call(engine, "environment.dds", null, 0.8, 0, onLoad, null, undefined, ".dds", createPolynomials, buffer);

            expect(onLoad).toHaveBeenCalledTimes(1);
            expect(onLoad.mock.results[0].value).toBe(createPolynomials ? polynomial : internalTexture._sphericalPolynomial);
            expect(onLoad.mock.results[0].value?.x.asArray()).toEqual(createPolynomials ? [1, 2, 3] : [0, 0, 0]);
            expect(internalTexture._source).toBe(InternalTextureSource.CubePrefiltered);
            expect(texture.sphericalPolynomial).toBe(internalTexture._sphericalPolynomial);
            expect(texture.sphericalPolynomial).toBeInstanceOf(SphericalPolynomial);
        } finally {
            texture.dispose();
            engine.dispose();
        }
    });
});
