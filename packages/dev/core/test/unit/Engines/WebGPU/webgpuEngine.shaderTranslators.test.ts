import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type GlslangOptions, WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUPipelineContext } from "core/Engines/WebGPU/webgpuPipelineContext";
import { type WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { type TwgslOptions, WebGPUTintWASM } from "core/Engines/WebGPU/webgpuTintWASM";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Tools } from "core/Misc/tools";

describe("WebGPUEngine.prepareGlslangAndTintAsync", () => {
    const glslang = { compileGLSL: () => new Uint32Array() };
    const missing = { jsPath: "missing.js", wasmPath: "missing.wasm" };
    const scriptError = new Error("missing.js could not be loaded");

    beforeEach(() => {
        vi.stubGlobal("self", {});
        vi.spyOn(Tools, "LoadBabylonScriptAsync").mockRejectedValue(scriptError);
        Object.assign(WebGPUTintWASM, { _Twgsl: null, _LoadedTwgslOptions: undefined });
    });

    afterEach(() => {
        Object.assign(WebGPUTintWASM, { _Twgsl: null, _LoadedTwgslOptions: undefined });
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    const createEngine = (glslangOptions: GlslangOptions, twgslOptions: TwgslOptions): WebGPUEngine =>
        Object.assign(Object.create(WebGPUEngine.prototype), { _options: { glslangOptions, twgslOptions } });

    // "loaded", the error of the rejection, or "pending"
    const outcomeOf = async (promise: Promise<void>) =>
        await Promise.race([
            promise.then(
                () => "loaded",
                (error) => error
            ),
            new Promise((resolve) => setTimeout(resolve, 20, "pending")),
        ]);

    it.each<[string, GlslangOptions, TwgslOptions]>([
        ["glslang", missing, { twgsl: {} }],
        ["twgsl", { glslang: Promise.resolve(glslang) }, missing],
    ])("rejects all the callers when %s cannot be loaded, and loads again on the next call", async (_name, glslangOptions, twgslOptions) => {
        const engine = createEngine(glslangOptions, twgslOptions);

        expect(await Promise.all([outcomeOf(engine.prepareGlslangAndTintAsync()), outcomeOf(engine.prepareGlslangAndTintAsync())])).toEqual([scriptError, scriptError]);
        expect(Tools.LoadBabylonScriptAsync).toHaveBeenCalledTimes(1);

        Object.assign(engine, { _options: { glslangOptions: { glslang }, twgslOptions: { twgsl: {} } } });
        expect(await outcomeOf(engine.prepareGlslangAndTintAsync())).toBe("loaded");
    });

    it("loads again after there was no glslang to load, and then no twgsl", async () => {
        const engine = createEngine({ jsPath: "" }, { twgsl: {} });
        expect(await outcomeOf(engine.prepareGlslangAndTintAsync())).toEqual(new Error("glslang is not available"));

        Object.assign(engine, { _options: { glslangOptions: { glslang }, twgslOptions: missing } });
        expect(await outcomeOf(engine.prepareGlslangAndTintAsync())).toBe(scriptError);

        Object.assign(engine, { _options: { glslangOptions: { glslang }, twgslOptions: { twgsl: {} } } });
        expect(await outcomeOf(engine.prepareGlslangAndTintAsync())).toBe("loaded");
    });

    it("rejects the preparation of a GLSL effect with the error", async () => {
        const engine = createEngine(missing, missing);
        const pipelineContext = new WebGPUPipelineContext({ shaderLanguage: ShaderLanguage.GLSL } as WebGPUShaderProcessingContext, engine);
        const onReady = vi.fn();

        expect(await outcomeOf(engine._preparePipelineContextAsync(pipelineContext, "", "", false, "", "", null, null, null, "", onReady))).toBe(scriptError);
        expect(onReady).not.toHaveBeenCalled();
    });
});
