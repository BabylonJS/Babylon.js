import { describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { Constants } from "core/Engines/constants";
import { IblCdfGenerator } from "core/Rendering/iblCdfGenerator";

// Regression coverage for the scaled-luminance texture format: r32float mip generation requires
// filtered sampling, which on WebGPU hard-fails bind group validation (dropping the whole command
// buffer) when the optional `float32-filterable` adapter feature is absent. r16float is filterable
// everywhere but loses range/precision that the CDF importance-sampling ratio does NOT cancel out
// (see iblIcdf.fragment: it divides a fresh full-precision iblSource sample by the mip-averaged
// scaled-luminance value, which are independently sampled). So the r16float fallback must only
// apply to the WebGPU adapters that actually need it.
describe("IblCdfGenerator scaled-luminance texture format", () => {
    function createScaledLuminanceType(configureEngine: (engine: NullEngine) => void): number | undefined {
        const engine = new NullEngine();
        engine.getCaps().texelFetch = true; // required by IblCdfGenerator.isSupported
        configureEngine(engine);
        const scene = new Scene(engine);

        const generator = new IblCdfGenerator(scene);
        (generator as any)._createTextures();
        const type = (generator as any)._scaledLuminancePT.getInternalTexture()?.type;

        scene.dispose();
        engine.dispose();
        return type;
    }

    it("uses r32float when float32 linear filtering is supported", () => {
        const type = createScaledLuminanceType((engine) => {
            engine.getCaps().textureFloatLinearFiltering = true;
        });
        expect(type).toBe(Constants.TEXTURETYPE_FLOAT);
    });

    it("falls back to r16float on WebGPU adapters lacking float32-filterable", () => {
        const type = createScaledLuminanceType((engine) => {
            (engine as any)._isWebGPU = true;
            engine.getCaps().textureFloatLinearFiltering = false;
        });
        expect(type).toBe(Constants.TEXTURETYPE_HALF_FLOAT);
    });

    it("keeps r32float on non-WebGPU engines even without float32 linear filtering", () => {
        const type = createScaledLuminanceType((engine) => {
            engine.getCaps().textureFloatLinearFiltering = false;
        });
        expect(type).toBe(Constants.TEXTURETYPE_FLOAT);
    });
});

describe("IblCdfGenerator order of the maps", () => {
    // The maps are drawn only once and read from each other, so this must be the order
    const maps = [
        ["cdfyTexture", "iblCdfy"],
        ["cdfxTexture", "iblCdfx"],
        ["iblScaledLuminance", "iblScaledLuminance"],
        ["icdfTexture", "iblIcdf"],
        ["iblDominantDirection", "iblDominantDirection"],
    ];

    it.each(maps)("draws them in order when the shader of %s is compiled last", async (_, lateShader) => {
        const engine = new NullEngine();
        engine.getCaps().texelFetch = true; // required by IblCdfGenerator.isSupported
        const scene = new Scene(engine);
        scene.activeCamera = new FreeCamera("camera", Vector3.Zero(), scene);
        const source = RawTexture.CreateRTexture(new Uint8Array([255]), 1, 1, scene, false);
        source.getInternalTexture()!.isReady = true;

        // As with KHR_parallel_shader_compile: the shaders are compiled at the same time, and this one takes longer
        let compileLateShader: (() => void) | undefined;
        vi.spyOn(engine, "_executeWhenRenderingStateIsCompiled").mockImplementation((context, action) => {
            if (!context._name?.includes(lateShader)) {
                action();
                return;
            }
            const isReady = vi.spyOn(context, "isReady", "get").mockReturnValue(false);
            compileLateShader = () => {
                isReady.mockRestore();
                action();
            };
        });

        const drawn: string[] = [];
        new IblCdfGenerator(scene).iblSource = source;
        for (const texture of scene.proceduralTextures) {
            texture.onGeneratedObservable.add(() => drawn.push(texture.name));
        }
        const render = async () => {
            for (let i = 0; i < 3; i++) {
                scene.render();
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        };

        await vi.waitFor(async () => {
            await render();
            expect(compileLateShader).toBeDefined();
        });
        await render();
        compileLateShader!();
        await render();

        expect(drawn).toEqual(maps.map(([name]) => name));

        scene.dispose();
        engine.dispose();
    });
});
