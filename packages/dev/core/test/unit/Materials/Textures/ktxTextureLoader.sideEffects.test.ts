import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const VK_FORMAT_R16G16B16A16_SFLOAT = 97;

/**
 * Writes a KTX2 file of a 1x1 RGBA16F cube texture with one level, whose faces are all the color.
 * @param color the color, with channels that half floats store exactly: 0, or a power of two
 * @returns the bytes of the file
 */
function createCubeKtx2(color: number[]): Uint8Array {
    const texel = color.map((value) => (value === 0 ? 0 : (Math.log2(value) + 15) << 10));
    const level = new Uint8Array(Uint16Array.from(Array.from({ length: 6 }, () => texel).flat()).buffer);
    const data = new Uint8Array(80 + 24 + level.byteLength);
    const view = new DataView(data.buffer);
    data.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
    [VK_FORMAT_R16G16B16A16_SFLOAT, 2, 1, 1, 0, 0, 6, 1, 0].forEach((value, index) => view.setUint32(12 + index * 4, value, true));
    view.setUint32(80, 104, true); // byteOffset
    view.setUint32(88, level.byteLength, true); // byteLength
    view.setUint32(96, level.byteLength, true); // uncompressedByteLength
    data.set(level, 104);
    return data;
}

describe("KTX2 cube texture polynomial registration", () => {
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
    ])("exposes $backend prefiltered coefficients before onLoadObservable without readback (createPolynomials=$createPolynomials)", async ({ backend, createPolynomials }) => {
        const { BaseTexture } = await import("core/Materials/Textures/baseTexture.pure");
        const { CubeTexture } = await import("core/Materials/Textures/cubeTexture.pure");
        const { InternalTexture, InternalTextureSource } = await import("core/Materials/Textures/internalTexture");
        const { NullEngine } = await import("core/Engines/nullEngine.pure");
        const { ThinEngine } = await import("core/Engines/thinEngine.pure");
        const { WebGPUEngine } = await import("core/Engines/webgpuEngine.pure");
        const { RegisterEnginePrefilteredCubeTexture } = await import("core/Engines/Extensions/engine.prefilteredCubeTexture.pure");
        const { _KTXTextureLoader } = await import("core/Materials/Textures/Loaders/ktxTextureLoader");
        const { CubeMapToSphericalPolynomialTools } = await import("core/Misc/HighDynamicRange/cubemapToSphericalPolynomial");
        const { SphericalPolynomial } = await import("core/Maths/sphericalPolynomial.pure");
        RegisterEnginePrefilteredCubeTexture();

        const engine = new NullEngine();
        const internalTexture = new InternalTexture(engine, InternalTextureSource.Cube);
        internalTexture.isCube = true;
        internalTexture.generateMipMaps = true;
        const probe = new BaseTexture(engine, internalTexture);
        const loader = new _KTXTextureLoader();
        const buffer = createCubeKtx2([1, 0.5, 0.25, 1]);

        vi.spyOn(engine, "getCaps").mockReturnValue({ ...engine.getCaps(), textureLOD: true, textureHalfFloat: true, textureHalfFloatLinearFiltering: true });
        vi.spyOn(engine, "_uploadDataToTextureDirectly").mockImplementation(() => {});
        Object.assign(engine, { _setCubeMapTextureParams: vi.fn() });
        const convertSpy = vi.spyOn(CubeMapToSphericalPolynomialTools, "ConvertCubeMapTextureToSphericalPolynomial");
        const createPrefiltered = backend === "WebGL" ? ThinEngine.prototype.createPrefilteredCubeTexture : WebGPUEngine.prototype.createPrefilteredCubeTexture;
        engine.createPrefilteredCubeTexture = (...args) => createPrefiltered.apply(engine, args);
        let runLoad!: () => void;
        engine.createCubeTexture = (_url, _scene, _files, _noMipmap, onLoad, onError, _format, _extension, generatePolynomials = false) => {
            runLoad = () => loader.loadCubeData(buffer, internalTexture, !!generatePolynomials, onLoad ?? null, onError ?? null);
            return internalTexture;
        };

        let cube: InstanceType<typeof CubeTexture> | undefined;
        try {
            // nothing has registered the accessor yet, as in a tree-shaken build
            expect(probe.sphericalPolynomial).toBeUndefined();

            const onLoad = vi.fn(() => cube?.sphericalPolynomial);
            cube = new CubeTexture("environment.ktx2", engine, {
                prefiltered: true,
                forcedExtension: ".ktx2",
                createPolynomials,
                buffer,
                onLoad,
            });
            const observableRead = vi.fn((loaded: InstanceType<typeof CubeTexture>) => loaded.sphericalPolynomial);
            cube.onLoadObservable.add(observableRead);

            runLoad();

            expect(observableRead).toHaveBeenCalledTimes(1);
            expect(onLoad).toHaveBeenCalledTimes(1);
            expect(convertSpy).not.toHaveBeenCalled();
            expect(observableRead.mock.results[0].value).toBe(internalTexture._sphericalPolynomial);
            expect(onLoad.mock.results[0].value).toBe(internalTexture._sphericalPolynomial);
            // the irradiance of the faces, or an empty polynomial
            const irradiance = observableRead.mock.results[0].value?.preScaledHarmonics.l00.asArray().map((value: number) => Math.round(value * 100) / 100);
            expect(irradiance).toEqual(createPolynomials ? [1, 0.5, 0.25] : [0, 0, 0]);
            expect(internalTexture._source).toBe(InternalTextureSource.CubePrefiltered);
            expect(cube.sphericalPolynomial).toBeInstanceOf(SphericalPolynomial);
        } finally {
            cube?.dispose();
            probe.dispose();
            engine.dispose();
        }
    });
});
