import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinNativeEngine } from "core/Engines/thinNativeEngine";
import { WebGL2ShaderProcessor } from "core/Engines/WebGL/webGL2ShaderProcessors";
import { Effect, type IEffectCreationOptions } from "core/Materials/effect";
import { EffectFallbacks } from "core/Materials/effectFallbacks";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Logger } from "core/Misc/logger";
import { ShaderStore } from "core/Engines/shaderStore";

describe("Effect shader preparation", () => {
    let engine: NullEngine;
    let fallbacks: EffectFallbacks;

    beforeEach(() => {
        engine = new NullEngine();
        fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
    });

    afterEach(() => {
        engine.dispose();
        vi.restoreAllMocks();
    });

    function createEffect(options: Partial<IEffectCreationOptions> = {}) {
        return new Effect(
            { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: "void main() { gl_FragColor = vec4(1.0); }" },
            { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks, ...options } as IEffectCreationOptions,
            engine
        );
    }

    it("reports unsupported Native WGSL without compiling empty sources or consuming fallbacks", async () => {
        const nativeEngine = Object.create(ThinNativeEngine.prototype) as ThinNativeEngine;
        vi.spyOn(engine, "_getShaderProcessingContext").mockImplementation((language) => nativeEngine._getShaderProcessingContext(language));
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync");
        const reduce = vi.spyOn(fallbacks, "reduce");
        const unbind = vi.spyOn(fallbacks, "unBindMesh");
        const onError = vi.fn();
        engine.onEffectErrorObservable.add(onError);

        const effect = createEffect({ shaderLanguage: ShaderLanguage.WGSL });
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

        expect(effect.isReady()).toBe(false);
        expect(effect.allFallbacksProcessed()).toBe(true);
        expect(effect.getCompilationError()).toContain("NativeEngine does not support WGSL graphics shaders.");
        expect(onError.mock.calls[0][0].effect).toBe(effect);
        expect(prepare).not.toHaveBeenCalled();
        expect(reduce).not.toHaveBeenCalled();
        expect(unbind).toHaveBeenCalledOnce();
    });

    it("preserves an asynchronous shader initialization error without trying define fallbacks", async () => {
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync");
        const onError = vi.fn();
        engine.onEffectErrorObservable.add(onError);

        const effect = createEffect({
            extraInitializationsAsync: async () => {
                throw new Error("Shader import failed");
            },
        });
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

        expect(effect.getCompilationError()).toContain("Shader import failed");
        expect(effect.allFallbacksProcessed()).toBe(true);
        expect(prepare).not.toHaveBeenCalled();
    });

    it("compiles the depth-order variant requested before asynchronous initialization", async () => {
        engine.useReverseDepthBuffer = true;
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const sources = {
            vertexSource: "void main() { gl_Position = vec4(0.0); }",
            fragmentSource: `void main() {
#ifdef USE_REVERSE_DEPTHBUFFER
    gl_FragColor = vec4(0.25);
#else
    gl_FragColor = vec4(0.75);
#endif
}`,
        };
        const options: IEffectCreationOptions = {
            attributes: [],
            uniformsNames: [],
            samplers: [],
            defines: "",
            fallbacks: null,
            onCompiled: null,
            onError: null,
            extraInitializationsAsync: async () => {},
        };
        const reversed = engine.createEffect(sources, options, engine);
        engine.useReverseDepthBuffer = false;
        const standard = engine.createEffect(sources, options, engine);

        await vi.waitFor(() => expect(reversed.isReady() && standard.isReady()).toBe(true));
        expect(reversed.fragmentSourceCode).toContain("vec4(0.25)");
        expect(standard.fragmentSourceCode).toContain("vec4(0.75)");
        expect(reversed.fragmentSourceCode).not.toContain("vec4(0.75)");
        expect(standard.fragmentSourceCode).not.toContain("vec4(0.25)");
    });

    it("still recovers from a compiler failure using prepared-source fallbacks", async () => {
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        const reduce = vi.spyOn(fallbacks, "reduce");
        const onError = vi.fn();
        engine.onEffectErrorObservable.add(onError);

        const effect = createEffect();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(prepare).toHaveBeenCalledTimes(2);
        expect(reduce).toHaveBeenCalledOnce();
        expect(effect.getCompilationError()).toBe("");
        expect(onError).not.toHaveBeenCalled();
    });

    it("prepares the sources again without the define a fallback removes", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        // The first program fails, as one using more samplers than the hardware has would.
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("FRAGMENT shader texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)");
        });

        const effect = new Effect(
            {
                vertexSource: "void main() { gl_Position = vec4(0.0); }",
                fragmentSource: `void main() {
#ifdef OPTIONAL
    gl_FragColor = vec4(0.25);
#else
    gl_FragColor = vec4(0.75);
#endif
}`,
            },
            { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks } as unknown as IEffectCreationOptions,
            engine
        );
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(prepare).toHaveBeenCalledTimes(2);
        // The preprocessor resolves the defines when the sources are prepared, so the retry only drops the feature
        // if they are prepared again.
        const sourcesOf = (call: unknown[]) => call.filter((argument) => typeof argument === "string").join("\n");
        expect(sourcesOf(prepare.mock.calls[0])).toContain("vec4(0.25)");
        expect(sourcesOf(prepare.mock.calls[1])).not.toContain("vec4(0.25)");
        expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
        expect(effect.fragmentSourceCode).not.toContain("vec4(0.25)");
    });

    it("prepares the sources it already loaded again, without loading them a second time", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const store = ShaderStore.GetShadersStore();
        store["fallbackReuseVertexShader"] = "void main() { gl_Position = vec4(0.0); }";
        store["fallbackReuseFragmentShader"] = `void main() {
#ifdef OPTIONAL
    gl_FragColor = vec4(0.25);
#else
    gl_FragColor = vec4(0.75);
#endif
}`;
        // The first program fails, and the shaders are gone from the store by the time the effect retries.
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            delete store["fallbackReuseVertexShader"];
            delete store["fallbackReuseFragmentShader"];
            throw new Error("Optional shader feature is unsupported");
        });

        const effect = new Effect(
            "fallbackReuse",
            { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks } as unknown as IEffectCreationOptions,
            engine
        );
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
        expect(effect.fragmentSourceCode).not.toContain("vec4(0.25)");
        // The shader name survives the retry.
        expect(effect.fragmentSourceCode).toContain("SHADER_NAME fragment:fallbackReuse");
    });

    it("prepares the sources again for the integer vertex inputs it was prepared for", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        // Processing contexts as the Native and WebGPU engines give, the first one asking for an integer input.
        const first: { vertexBufferKindToNumberOfComponents: { [kind: string]: number } } = { vertexBufferKindToNumberOfComponents: { matricesIndices: 4 } };
        const retries: { vertexBufferKindToNumberOfComponents: { [kind: string]: number } }[] = [];
        vi.spyOn(engine, "_getShaderProcessingContext")
            .mockReturnValueOnce(first)
            .mockImplementation(() => {
                retries.push({ vertexBufferKindToNumberOfComponents: {} });
                return retries[retries.length - 1];
            });
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            // The WebGPU shader processors clear the integer inputs from the context once they have prepared the sources.
            first.vertexBufferKindToNumberOfComponents = {};
            throw new Error("Optional shader feature is unsupported");
        });

        const effect = createEffect();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(retries).toHaveLength(1);
        expect(retries[0].vertexBufferKindToNumberOfComponents).toEqual({ matricesIndices: 4 });
    });

    it("tries the remaining fallbacks when a retry's defines fail to prepare", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        fallbacks.addFallback(1, "SECOND");
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        const onError = vi.fn();
        engine.onEffectErrorObservable.add(onError);

        // Preparing the sources rejects SECOND without OPTIONAL, the variant the first fallback leaves.
        const effect = createEffect({
            defines: "#define OPTIONAL\n#define SECOND",
            processCodeAfterIncludes: (_shaderType: string, code: string, defines?: string[]) => {
                if (defines?.includes("#define SECOND") && !defines.includes("#define OPTIONAL")) {
                    throw new Error("SECOND requires OPTIONAL");
                }
                return code;
            },
        });
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(prepare).toHaveBeenCalledTimes(2);
        expect(effect.defines).not.toContain("#define SECOND");
        expect(onError).not.toHaveBeenCalled();
    });

    // Preparing the sources rejects every variant without OPTIONAL.
    const requireOptional = (_shaderType: string, code: string, defines?: string[]) => {
        if (!defines?.includes("#define OPTIONAL")) {
            throw new Error("The shader requires OPTIONAL");
        }
        return code;
    };

    it("is neither ready nor pending once the last fallback of a ready effect fails to prepare", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const effect = createEffect({ processCodeAfterIncludes: requireOptional });
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });

        // Compiling the ready effect again fails, and so does preparing the variant its fallback leaves.
        effect._prepareEffect();
        await vi.waitFor(() => expect(effect.allFallbacksProcessed()).toBe(true));

        expect(effect.isReady()).toBe(false);
        expect(effect.getPipelineContext()).toBeNull();
        expect(effect._isShaderCodeProcessingPending).toBe(false);
    });

    it("ignores a fallback that fails to prepare once the effect is disposed", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        const onError = vi.fn();
        engine.onEffectErrorObservable.add(onError);
        let disposed = false;

        const effect = createEffect({
            processCodeAfterIncludes: (shaderType: string, code: string, defines?: string[]) => {
                if (!defines?.includes("#define OPTIONAL") && !disposed) {
                    // The effect is disposed while its fallback is being prepared.
                    disposed = true;
                    effect.dispose();
                }
                return requireOptional(shaderType, code, defines);
            },
            // Defers the first preparation, and the retry that follows it, until createEffect returns.
            extraInitializationsAsync: async () => {},
        });
        await vi.waitFor(() => expect(disposed).toBe(true));
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(onError).not.toHaveBeenCalled();
        expect(effect._isShaderCodeProcessingPending).toBe(false);
    });

    it("compiles its prepared sources again for a fallback rank that leaves the defines unchanged", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        // Rank 1 has no fallback.
        fallbacks.addFallback(2, "SECOND");
        const prepare = vi
            .spyOn(engine, "_preparePipelineContextAsync")
            .mockImplementationOnce(() => {
                throw new Error("Optional shader feature is unsupported");
            })
            .mockImplementationOnce(() => {
                throw new Error("Optional shader feature is unsupported");
            });
        const processCodeAfterIncludes = vi.fn((_shaderType: string, code: string) => code);

        const effect = createEffect({ defines: "#define OPTIONAL\n#define SECOND", processCodeAfterIncludes });
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(prepare).toHaveBeenCalledTimes(3);
        // The sources are prepared for the original defines and for the first fallback, once for each shader.
        expect(processCodeAfterIncludes).toHaveBeenCalledTimes(4);
        expect(effect.defines).toContain("#define SECOND");
    });

    it("compiles again as before when it was restored from a cached pipeline and has no sources to prepare", async () => {
        const effect = createEffect({ existingPipelineContext: engine.createPipelineContext(null) });
        expect(effect._rawVertexSourceCode).toBe("");
        expect(effect._rawFragmentSourceCode).toBe("");
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });

        // As the engine rebuilds its effects after a context loss.
        effect._prepareEffect();
        await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));

        // The retry does not wait for sources it cannot load.
        expect(effect._isShaderCodeProcessingPending).toBe(false);
        expect(effect.defines).not.toContain("#define OPTIONAL");
    });

    it("handles an asynchronous pipeline preparation failure (as WebGPU reports them) like a synchronous one", async () => {
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
            throw new Error("Optional shader feature is unsupported");
        });
        const reduce = vi.spyOn(fallbacks, "reduce");
        const onError = vi.fn();
        engine.onEffectErrorObservable.add(onError);

        const effect = createEffect();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(prepare).toHaveBeenCalledTimes(2);
        expect(reduce).toHaveBeenCalledOnce();
        expect(effect.getCompilationError()).toBe("");
        expect(onError).not.toHaveBeenCalled();
    });

    it("reports an asynchronous pipeline preparation failure when no fallback is left", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(async () => {
            throw new Error("Shader stage creation failed");
        });
        const onError = vi.fn();
        engine.onEffectErrorObservable.add(onError);

        const effect = createEffect({ fallbacks: null });
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

        expect(onError.mock.calls[0][0].effect).toBe(effect);
        expect(effect.getCompilationError()).toContain("Shader stage creation failed");
        expect(effect.isReady()).toBe(false);
        expect(effect.allFallbacksProcessed()).toBe(true);
    });
});
