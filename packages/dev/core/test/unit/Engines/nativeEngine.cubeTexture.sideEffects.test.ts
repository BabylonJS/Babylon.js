import { beforeEach, describe, expect, it, vi } from "vitest";

describe("Native cube texture polynomial registration", () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it.each(["explicit", "wrapper"])("exposes stored coefficients through %s registration", async (registration) => {
        const { BaseTexture } = await import("core/Materials/Textures/baseTexture.pure");
        const { InternalTexture, InternalTextureSource } = await import("core/Materials/Textures/internalTexture");
        const { NullEngine } = await import("core/Engines/nullEngine.pure");
        const { SphericalPolynomial } = await import("core/Maths/sphericalPolynomial.pure");
        const { RegisterNativeEngineCubeTexture } = await import("core/Engines/Native/Extensions/nativeEngine.cubeTexture.pure");
        const engine = new NullEngine();
        const internalTexture = new InternalTexture(engine, InternalTextureSource.Cube);
        const polynomial = new SphericalPolynomial();
        polynomial.x.copyFromFloats(1, 2, 3);
        internalTexture._sphericalPolynomial = polynomial;
        const texture = new BaseTexture(engine, internalTexture);

        try {
            expect(texture.sphericalPolynomial).toBeUndefined();

            if (registration === "wrapper") {
                await import("core/Engines/Native/Extensions/nativeEngine.cubeTexture");
            } else {
                RegisterNativeEngineCubeTexture();
            }

            expect(texture.sphericalPolynomial).toBe(polynomial);
            const getter = Object.getOwnPropertyDescriptor(BaseTexture.prototype, "sphericalPolynomial")?.get;
            RegisterNativeEngineCubeTexture();
            expect(Object.getOwnPropertyDescriptor(BaseTexture.prototype, "sphericalPolynomial")?.get).toBe(getter);
            expect(texture.sphericalPolynomial).toBe(polynomial);

            const replacement = new SphericalPolynomial();
            texture.sphericalPolynomial = replacement;
            expect(internalTexture._sphericalPolynomial).toBe(replacement);
        } finally {
            texture.dispose();
            engine.dispose();
        }
    });
});
