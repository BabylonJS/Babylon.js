import { beforeEach, describe, expect, it, vi } from "vitest";
import { type IHardwareTextureWrapper } from "core/Materials/Textures/hardwareTextureWrapper";

const Components = ["x", "y", "z", "xx", "yy", "zz", "yz", "zx", "xy"] as const;
const Coefficients = Array.from({ length: 27 }, (_, index) => index + 1);

async function LoadPureNativeModulesAsync() {
    const { ThinNativeEngine } = await import("core/Engines/thinNativeEngine.pure");
    const { RegisterNativeEngineCubeTexture } = await import("core/Engines/Native/Extensions/nativeEngine.cubeTexture.pure");
    const { CubeTexture } = await import("core/Materials/Textures/cubeTexture.pure");
    const { BaseTexture } = await import("core/Materials/Textures/baseTexture.pure");

    expect(BaseTexture.prototype.sphericalPolynomial).toBeUndefined();
    RegisterNativeEngineCubeTexture();

    const engine = Object.assign(Object.create(ThinNativeEngine.prototype), {
        _internalTexturesCache: [],
        _doNotHandleContextLost: true,
        _getUseSRGBBuffer: () => false,
        _createHardwareTexture: (): IHardwareTextureWrapper => ({
            underlyingResource: {},
            setUsage() {},
            set() {},
            reset() {},
            release() {},
        }),
        updateTextureSamplingMode: vi.fn(),
        _engine: {
            loadCubeTextureWithMips: vi.fn((_texture, _data, _invertY, _srgb, onSuccess: () => void) => onSuccess()),
            loadCubeTexture: vi.fn((_texture, _data, _generateMipMaps, _invertY, _srgb, onSuccess: (sp: ArrayLike<number>) => void) => onSuccess(Coefficients)),
            getTextureWidth: () => 1,
            getTextureHeight: () => 1,
        },
    }) as InstanceType<typeof ThinNativeEngine>;

    return { CubeTexture, engine };
}

async function FlushLoadAsync() {
    // DDS container loading completes through nested promises.
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
}

describe("ThinNativeEngine cube texture polynomial registration", () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it.each(["env", "dds"])("exposes supplied %s coefficients with only pure imports", async (extension) => {
        const { CubeTexture, engine } = await LoadPureNativeModulesAsync();

        const irradiance = Object.fromEntries(Components.map((component, index) => [component, Coefficients.slice(index * 3, index * 3 + 3)]));
        const manifest = JSON.stringify({
            version: 2,
            width: 1,
            imageType: "image/png",
            irradiance,
            specular: { mipmaps: [0, 1, 2, 3, 4, 5].map((position) => ({ position, length: 1 })) },
        });
        // Native decoding is mocked; each face only needs a byte for the ENV parser.
        const buffer = new Uint8Array([0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36, ...Array.from(manifest, (c) => c.charCodeAt(0)), 0, 1, 2, 3, 4, 5, 6]);

        const onLoad = vi.fn();
        const cube = new CubeTexture(`environment.${extension}`, engine, { buffer, prefiltered: true, createPolynomials: true, onLoad });
        await FlushLoadAsync();

        expect(onLoad).toHaveBeenCalledOnce();
        expect(cube.getInternalTexture()?._sphericalPolynomial).toBeDefined();
        expect(cube.sphericalPolynomial).toBeDefined();
        expect(Components.flatMap((component) => cube.sphericalPolynomial![component].asArray())).toEqual(Coefficients);
    });

    it("exposes the empty fallback when the first texture is a DDS loaded without polynomial generation", async () => {
        const { CubeTexture, engine } = await LoadPureNativeModulesAsync();

        let polynomialOnLoad: unknown;
        const onLoad = vi.fn(() => {
            polynomialOnLoad = cube.sphericalPolynomial;
        });
        const cube = new CubeTexture("environment.dds", engine, { buffer: new Uint8Array([0]), prefiltered: true, createPolynomials: false, onLoad });
        await FlushLoadAsync();

        expect(onLoad).toHaveBeenCalledOnce();
        expect(polynomialOnLoad).toBeDefined();
        expect(polynomialOnLoad).toBe(cube.getInternalTexture()?._sphericalPolynomial);
        expect(Components.flatMap((component) => cube.sphericalPolynomial![component].asArray())).toEqual(new Array(27).fill(0));
    });
});
