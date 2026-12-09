import { beforeEach, describe, expect, it, vi } from "vitest";
import { type IHardwareTextureWrapper } from "core/Materials/Textures/hardwareTextureWrapper";

describe("ThinNativeEngine cube texture polynomial registration", () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it.each(["env", "dds"])("exposes supplied %s coefficients with only pure imports", async (extension) => {
        const { ThinNativeEngine } = await import("core/Engines/thinNativeEngine.pure");
        const { RegisterNativeEngineCubeTexture } = await import("core/Engines/Native/Extensions/nativeEngine.cubeTexture.pure");
        const { CubeTexture } = await import("core/Materials/Textures/cubeTexture.pure");
        const { BaseTexture } = await import("core/Materials/Textures/baseTexture.pure");

        expect(BaseTexture.prototype.sphericalPolynomial).toBeUndefined();
        RegisterNativeEngineCubeTexture();

        const components = ["x", "y", "z", "xx", "yy", "zz", "yz", "zx", "xy"] as const;
        const coefficients = Array.from({ length: 27 }, (_, index) => index + 1);
        const irradiance = Object.fromEntries(components.map((component, index) => [component, coefficients.slice(index * 3, index * 3 + 3)]));
        const manifest = JSON.stringify({
            version: 2,
            width: 1,
            imageType: "image/png",
            irradiance,
            specular: { mipmaps: [0, 1, 2, 3, 4, 5].map((position) => ({ position, length: 1 })) },
        });
        // Native decoding is mocked; each face only needs a byte for the ENV parser.
        const buffer = new Uint8Array([0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36, ...Array.from(manifest, (c) => c.charCodeAt(0)), 0, 1, 2, 3, 4, 5, 6]);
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
                loadCubeTexture: vi.fn((_texture, _data, _generateMipMaps, _invertY, _srgb, onSuccess: (sp: ArrayLike<number>) => void) => onSuccess(coefficients)),
                getTextureWidth: () => 1,
                getTextureHeight: () => 1,
            },
        }) as InstanceType<typeof ThinNativeEngine>;

        const onLoad = vi.fn();
        const cube = new CubeTexture(`environment.${extension}`, engine, { buffer, prefiltered: true, createPolynomials: true, onLoad });
        // DDS container loading completes through nested promises.
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
        }

        expect(onLoad).toHaveBeenCalledOnce();
        expect(cube.getInternalTexture()?._sphericalPolynomial).toBeDefined();
        expect(cube.sphericalPolynomial).toBeDefined();
        expect(components.flatMap((component) => cube.sphericalPolynomial![component].asArray())).toEqual(coefficients);
    });
});
