import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinNativeEngine } from "core/Engines/thinNativeEngine";
import { WebGL2ShaderProcessor } from "core/Engines/WebGL/webGL2ShaderProcessors";
import { Effect, type IEffectCreationOptions } from "core/Materials/effect";
import { EffectFallbacks } from "core/Materials/effectFallbacks";
import { type IEffectFallbacks } from "core/Materials/iEffectFallbacks";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Logger } from "core/Misc/logger";
import { ShaderStore } from "core/Engines/shaderStore";
import { _FunctionContainer } from "core/Engines/Processors/shaderProcessor";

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

    // The code under OPTIONAL is in an include that is gone from the store by the time the first fallback is prepared.
    function createEffectWithInclude(options: Partial<IEffectCreationOptions> = {}) {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackOptionalColor"] = `#ifdef OPTIONAL
    gl_FragColor = vec4(0.25);
#else
    gl_FragColor = vec4(0.75);
#endif`;
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            delete includes["fallbackOptionalColor"];
            throw new Error("Optional shader feature is unsupported");
        });
        // An include missing from the store is loaded from a file, and this one never arrives.
        const loadFile = vi.spyOn(_FunctionContainer, "loadFile").mockImplementation(() => ({}) as ReturnType<typeof _FunctionContainer.loadFile>);
        const effect = new Effect(
            { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: "void main() {\n#include<fallbackOptionalColor>\n}" },
            { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks, ...options } as IEffectCreationOptions,
            engine
        );
        return { effect, loadFile };
    }

    it("prepares a fallback with the includes it already expanded, without loading them again", async () => {
        const { effect, loadFile } = createEffectWithInclude();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(loadFile).not.toHaveBeenCalled();
        expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
        expect(effect.fragmentSourceCode).not.toContain("vec4(0.25)");
    });

    it("settles when a fallback whose include is gone from the store fails to prepare", async () => {
        const onError = vi.fn();
        engine.onEffectErrorObservable.add(onError);
        const { effect, loadFile } = createEffectWithInclude({
            // Rejects the fragment shader, which has the include, once its includes are expanded.
            processCodeAfterIncludes: (shaderType: string, code: string, defines?: string[]) => {
                if (shaderType === "fragment" && !defines?.includes("#define OPTIONAL")) {
                    throw new Error("The shader requires OPTIONAL");
                }
                return code;
            },
        });
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

        expect(loadFile).not.toHaveBeenCalled();
        expect(effect.allFallbacksProcessed()).toBe(true);
        expect(effect.isReady()).toBe(false);
        expect(effect._isShaderCodeProcessingPending).toBe(false);
        expect(effect.getCompilationError()).toContain("The shader requires OPTIONAL");
    });

    it("keeps no include for another retry but those its sources expanded, and none once the code cache is cleared", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        fallbacks.addFallback(1, "SECOND");
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackRetainedUsed"] = "// retained used include";
        includes["fallbackRetainedUnused"] = "// retained unused include";
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        // Whether a string is reachable from a value through its properties.
        const reaches = (root: unknown, text: string) => {
            const seen = new Set<unknown>();
            const visit = (value: unknown): boolean => {
                if (typeof value === "string") {
                    return value.includes(text);
                }
                if (!value || typeof value !== "object" || seen.has(value)) {
                    return false;
                }
                seen.add(value);
                return Object.values(value).some(visit);
            };
            return visit(root);
        };

        try {
            const effect = new Effect(
                {
                    vertexSource: "void main() { gl_Position = vec4(0.0); }",
                    fragmentSource:
                        "#include<fallbackRetainedUsed>\nvoid main() {\n#ifdef OPTIONAL\n    gl_FragColor = vec4(0.25);\n#else\n    gl_FragColor = vec4(0.75);\n#endif\n}",
                },
                { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL\n#define SECOND", fallbacks } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            // The retry prepared the sources again.
            expect(prepare).toHaveBeenCalledTimes(2);
            expect(effect.fragmentSourceCode).toContain("0.75");
            expect(reaches(effect._preparedSources, "retained unused include")).toBe(false);
            expect(effect._preparedSources?.includes).toEqual({ vertex: {}, fragment: { fallbackRetainedUsed: includes["fallbackRetainedUsed"] } });

            effect.clearCodeCache();
            expect(reaches(effect._preparedSources, "retained used include")).toBe(false);
        } finally {
            delete includes["fallbackRetainedUsed"];
            delete includes["fallbackRetainedUnused"];
        }
    });

    it("records what its sources were prepared with only for fallbacks that prepare them again, and what they used only while a fallback rank remains", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackRecordedWeight"] = "uniform float weight{X};";
        // A custom fallback with a rank left, which only compiles the prepared sources again.
        const compileOnly: IEffectFallbacks = { hasMoreFallbacks: true, reduce: (defines) => defines, unBindMesh: () => {} };
        const createEffectWithFallbacks = (effectFallbacks: IEffectFallbacks | null) =>
            new Effect(
                {
                    vertexSource: "void main() { gl_Position = vec4(0.0); }",
                    fragmentSource: "#include<fallbackRecordedWeight>[0..weightCount]\nvoid main() { gl_FragColor = vec4(1.0); }",
                },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "#define OPTIONAL",
                    fallbacks: effectFallbacks,
                    indexParameters: { weightCount: 2 },
                } as unknown as IEffectCreationOptions,
                engine
            );

        try {
            const withoutFallbacks = createEffectWithFallbacks(null);
            const withCompileOnly = createEffectWithFallbacks(compileOnly);
            const withoutRanks = createEffectWithFallbacks(new EffectFallbacks());
            const withRanks = createEffectWithFallbacks(fallbacks);
            await vi.waitFor(() => expect([withoutFallbacks, withCompileOnly, withoutRanks, withRanks].every((effect) => effect.isReady())).toBe(true));

            expect(withoutFallbacks._preparedSources).toBeUndefined();
            expect(withCompileOnly._preparedSources).toBeUndefined();
            expect(withoutRanks._preparedSources?.defines).toBe("#define OPTIONAL");
            expect(withoutRanks._preparedSources?.includes).toBeUndefined();
            expect(withoutRanks._preparedSources?.indexParameters).toBeUndefined();
            expect(withRanks._preparedSources?.includes).toEqual({ vertex: {}, fragment: { fallbackRecordedWeight: includes["fallbackRecordedWeight"] } });
            expect(withRanks._preparedSources?.indexParameters).toEqual({
                vertex: [],
                fragment: [{ include: "fallbackRecordedWeight", parameter: "weightCount", count: 2 }],
            });
        } finally {
            delete includes["fallbackRecordedWeight"];
        }
    });

    it("compiles the prepared sources again with the defines a custom fallback reduces, without running the hooks again", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        // A custom fallback, which has no way to prepare the sources again.
        const custom: IEffectFallbacks = {
            hasMoreFallbacks: true,
            reduce: (defines) => {
                custom.hasMoreFallbacks = false;
                return defines.replace("#define OPTIONAL", "#define REDUCED");
            },
            unBindMesh: () => {},
        };
        const processCodeAfterIncludes = vi.fn((_shaderType: string, code: string) => code);
        const processFinalCode = vi.fn((_shaderType: string, code: string) => code);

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
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define OPTIONAL",
                fallbacks: custom,
                processCodeAfterIncludes,
                processFinalCode,
            } as unknown as IEffectCreationOptions,
            engine
        );
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(prepare).toHaveBeenCalledTimes(2);
        // The compiler gets the reduced defines.
        expect(prepare.mock.calls[0][7]).toBe("#define OPTIONAL");
        expect(prepare.mock.calls[1][7]).toBe("#define REDUCED");
        // Babylon evaluated the conditionals of the sources with the original defines, and they are not prepared again.
        expect(effect.fragmentSourceCode).toContain("vec4(0.25)");
        expect(effect.fragmentSourceCode).not.toContain("#ifdef");
        // The hooks ran once for each shader, when the sources were first prepared.
        expect(processCodeAfterIncludes).toHaveBeenCalledTimes(2);
        expect(processFinalCode).toHaveBeenCalledTimes(2);
        expect(effect._preparedSources).toBeUndefined();
    });

    it("prepares a fallback with the index parameters it was first prepared with", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        // Each copy of the indexed include expands a nested include, which is never registered.
        includes["fallbackIndexedLight"] = "#include<fallbackIndexedLightBody>";
        const indexParameters = { lightCount: 0 };
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
            // The caller's index parameters grow before the compiler failure is reported.
            indexParameters.lightCount = 2;
            throw new Error("Optional shader feature is unsupported");
        });
        // An include missing from the store is loaded from a file, and this one never arrives.
        const loadFile = vi.spyOn(_FunctionContainer, "loadFile").mockImplementation(() => ({}) as ReturnType<typeof _FunctionContainer.loadFile>);

        try {
            const effect = new Effect(
                {
                    vertexSource: "void main() { gl_Position = vec4(0.0); }",
                    fragmentSource:
                        "void main() {\n#include<fallbackIndexedLight>[0..lightCount]\n#ifdef OPTIONAL\n    gl_FragColor = vec4(0.25);\n#else\n    gl_FragColor = vec4(0.75);\n#endif\n}",
                },
                { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks, indexParameters } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(loadFile).not.toHaveBeenCalled();
            expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
            expect(effect.fragmentSourceCode).not.toContain("fallbackIndexedLightBody");
            // The caller's object is left as it is.
            expect(effect.getIndexParameters()).toBe(indexParameters);
        } finally {
            delete includes["fallbackIndexedLight"];
        }
    });

    it("expands an indexed include with a count an index parameter getter gives", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackGetterLight"] = "uniform float weight{X};";
        class LightCounts {
            public get lightCount() {
                return 2;
            }
        }

        try {
            const effect = new Effect(
                {
                    vertexSource: "void main() { gl_Position = vec4(0.0); }",
                    fragmentSource: "#include<fallbackGetterLight>[0..lightCount]\nvoid main() { gl_FragColor = vec4(weight1); }",
                },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "#define OPTIONAL",
                    fallbacks,
                    indexParameters: new LightCounts(),
                } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(effect.fragmentSourceCode).toContain("uniform float weight0");
            expect(effect.fragmentSourceCode).toContain("uniform float weight1");
        } finally {
            delete includes["fallbackGetterLight"];
        }
    });

    class WeightCounts {
        public get weightCount() {
            return 2;
        }
    }

    it.each([
        ["a plain object", () => ({ weightCount: 2 }), 2],
        ["a class getter", () => new WeightCounts(), 2],
        // Without index parameters, a named range expands no copies, as it did before the retry read them by name.
        ["none", () => undefined, 0],
    ])("expands an include a retry no longer has recorded with the caller's index parameters, given by %s", async (_, createIndexParameters, expandedWeights) => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackReplacedWeights"] = "uniform float weight;";
        const effect = new Effect(
            { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: "#include<fallbackReplacedWeights>\nvoid main() { gl_FragColor = vec4(1.0); }" },
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define OPTIONAL",
                fallbacks,
                indexParameters: createIndexParameters(),
            } as unknown as IEffectCreationOptions,
            engine
        );

        try {
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));
            // Clearing the code cache drops the recorded includes, and the registered one now expands an index parameter the sources did not use.
            effect.clearCodeCache();
            includes["fallbackReplacedWeights"] = "#include<fallbackReplacedWeight>[0..weightCount]";
            includes["fallbackReplacedWeight"] = "uniform float weight{X};";
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
                throw new Error("Optional shader feature is unsupported");
            });

            effect._prepareEffect();
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            for (let i = 0; i < 2; i++) {
                if (i < expandedWeights) {
                    expect(effect.fragmentSourceCode).toContain(`uniform float weight${i}`);
                } else {
                    expect(effect.fragmentSourceCode).not.toContain(`uniform float weight${i}`);
                }
            }
        } finally {
            delete includes["fallbackReplacedWeights"];
            delete includes["fallbackReplacedWeight"];
        }
    });

    it("prepares a fallback with the index parameters each stage was first prepared with", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackStageWeight"] = "uniform float weight{X};";
        const indexParameters = { weightCount: 1 };
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });

        try {
            const effect = new Effect(
                {
                    vertexSource: "#include<fallbackStageWeight>[0..weightCount]\nvoid main() { gl_Position = vec4(weight0); }",
                    fragmentSource: "#include<fallbackStageWeight>[0..weightCount]\nvoid main() { gl_FragColor = vec4(weight1); }",
                },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "#define OPTIONAL",
                    fallbacks,
                    indexParameters,
                    // The vertex stage expands one weight, then sets the count to two for the fragment stage.
                    processCodeAfterIncludes: (shaderType: string, code: string) => {
                        if (shaderType === "vertex") {
                            indexParameters.weightCount = 2;
                        }
                        return code;
                    },
                } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            // The retry expands each stage with the count that stage used, not the one the other stage left.
            expect(effect.vertexSourceCode).toContain("uniform float weight0");
            expect(effect.vertexSourceCode).not.toContain("uniform float weight1");
            expect(effect.fragmentSourceCode).toContain("uniform float weight1");
        } finally {
            delete includes["fallbackStageWeight"];
        }
    });

    // An index parameter that gives a greater count each time it is read.
    class GrowingCounts {
        public reads = 0;
        public get weightCount() {
            return ++this.reads;
        }
    }

    // The names of the uniforms that the expanded copies of the indexed includes declare.
    const declaredWeights = (code: string) => (code.match(/uniform float \w+/g) ?? []).sort();

    it("prepares a fallback with the count each indexed include of a stage was first expanded with", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackFirstWeight"] = "uniform float first{X};";
        includes["fallbackSecondWeight"] = "uniform float second{X};";
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        const indexParameters = new GrowingCounts();

        try {
            const effect = new Effect(
                {
                    vertexSource: "void main() { gl_Position = vec4(0.0); }",
                    // Both includes of the fragment shader read the same index parameter, which gives one, then two.
                    fragmentSource:
                        "#include<fallbackFirstWeight>[0..weightCount]\n#include<fallbackSecondWeight>[0..weightCount]\nvoid main() {\n#ifdef OPTIONAL\n    gl_FragColor = vec4(0.25);\n#else\n    gl_FragColor = vec4(0.75);\n#endif\n}",
                },
                { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks, indexParameters } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(prepare).toHaveBeenCalledTimes(2);
            expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
            // The retry expands the first include once and the second twice, as the first preparation did, without reading the counts again.
            expect(declaredWeights(effect.fragmentSourceCode)).toEqual(["uniform float first0", "uniform float second0", "uniform float second1"]);
            expect(indexParameters.reads).toBe(2);
        } finally {
            delete includes["fallbackFirstWeight"];
            delete includes["fallbackSecondWeight"];
        }
    });

    it("keeps the counts its sources were first expanded with for the next fallback when a retry fails to prepare", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        fallbacks.addFallback(1, "SECOND");
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackKeptWeight"] = "uniform float weight{X};";
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        const indexParameters = new GrowingCounts();
        let rejected = 0;

        try {
            const effect = new Effect(
                {
                    vertexSource: "void main() { gl_Position = vec4(0.0); }",
                    // The same include, expanded once, then twice, under two names.
                    fragmentSource:
                        "#include<fallbackKeptWeight>(weight,first)[0..weightCount]\n#include<fallbackKeptWeight>(weight,second)[0..weightCount]\nvoid main() { gl_FragColor = vec4(1.0); }",
                },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "#define OPTIONAL\n#define SECOND",
                    fallbacks,
                    indexParameters,
                    // Rejects the fragment shader of the variant the first fallback leaves, once its includes are expanded.
                    processCodeAfterIncludes: (shaderType: string, code: string, defines?: string[]) => {
                        if (shaderType === "fragment" && defines?.includes("#define SECOND") && !defines.includes("#define OPTIONAL")) {
                            rejected++;
                            throw new Error("SECOND requires OPTIONAL");
                        }
                        return code;
                    },
                } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(rejected).toBe(1);
            expect(effect.defines).not.toContain("#define SECOND");
            // The second fallback still expands the include with the counts the sources were first prepared with.
            expect(declaredWeights(effect.fragmentSourceCode)).toEqual(["uniform float first0", "uniform float second0", "uniform float second1"]);
            expect(indexParameters.reads).toBe(2);
        } finally {
            delete includes["fallbackKeptWeight"];
        }
    });

    // The fragment shader of an effect whose fallback leaves OPTIONAL out: it expands the include that a test registers as
    // fallbackOuterWeights, then one loaded from a file, then the given indexed include.
    const fragmentSourceWithLoadedInclude = (indexedInclude: string) =>
        `#include<fallbackOuterWeights>\n#include<fallbackLoadedWeights>\n${indexedInclude}\nvoid main() {\n#ifdef OPTIONAL\n    gl_FragColor = vec4(0.25);\n#else\n    gl_FragColor = vec4(0.75);\n#endif\n}`;

    // Loads every include missing from the store from a file, after a tick.
    const loadIncludesLater = () =>
        vi.spyOn(_FunctionContainer, "loadFile").mockImplementation((_url, onSuccess) => {
            setTimeout(() => onSuccess("// loaded include"));
            return {} as ReturnType<typeof _FunctionContainer.loadFile>;
        });

    it("prepares a fallback with the count each occurrence of an indexed include was first expanded with when an include loads from a file", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        // The same indexed include, under two substitutions: nested in another include, and in the shader after the loaded include.
        includes["fallbackOuterWeights"] = "#include<fallbackWeight>(weight,first)[0..weightCount]";
        includes["fallbackWeight"] = "uniform float weight{X};";
        const loadFile = loadIncludesLater();
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        // Gives two, then one.
        const indexParameters = {
            reads: 0,
            get weightCount() {
                return ++this.reads === 1 ? 2 : 1;
            },
        };

        try {
            const effect = new Effect(
                {
                    vertexSource: "void main() { gl_Position = vec4(0.0); }",
                    fragmentSource: fragmentSourceWithLoadedInclude("#include<fallbackWeight>(weight,second)[0..weightCount]"),
                },
                { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks, indexParameters } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(loadFile).toHaveBeenCalledOnce();
            expect(prepare).toHaveBeenCalledTimes(2);
            expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
            // The shader's own occurrence expands before the nested one, whether or not an include before it loads from a file, and
            // the retry expands each occurrence as many times as the first preparation did.
            const expected = ["uniform float first0", "uniform float second0", "uniform float second1"];
            expect(declaredWeights(prepare.mock.calls[0][2])).toEqual(expected);
            expect(declaredWeights(effect.fragmentSourceCode)).toEqual(expected);
            expect(indexParameters.reads).toBe(2);
        } finally {
            delete includes["fallbackOuterWeights"];
            delete includes["fallbackWeight"];
            delete includes["fallbackLoadedWeights"];
        }
    });

    it("prepares a fallback with the count of each indexed include whose include and parameter names join into the same text", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        // "fallbackPair:x" with "count", and "fallbackPair" with "x:count".
        includes["fallbackOuterWeights"] = "#include<fallbackPair:x>[0..count]";
        includes["fallbackPair:x"] = "uniform float named{X};";
        includes["fallbackPair"] = "uniform float pair{X};";
        const loadFile = loadIncludesLater();
        const indexParameters = { count: 1, "x:count": 2 };
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            // The caller's counts change before the compiler failure is reported.
            indexParameters.count = 3;
            indexParameters["x:count"] = 3;
            throw new Error("Optional shader feature is unsupported");
        });

        try {
            const effect = new Effect(
                { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: fragmentSourceWithLoadedInclude("#include<fallbackPair>[0..x:count]") },
                { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks, indexParameters } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(loadFile).toHaveBeenCalledOnce();
            expect(prepare).toHaveBeenCalledTimes(2);
            expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
            const expected = ["uniform float named0", "uniform float pair0", "uniform float pair1"];
            expect(declaredWeights(prepare.mock.calls[0][2])).toEqual(expected);
            expect(declaredWeights(effect.fragmentSourceCode)).toEqual(expected);
        } finally {
            delete includes["fallbackOuterWeights"];
            delete includes["fallbackPair:x"];
            delete includes["fallbackPair"];
            delete includes["fallbackLoadedWeights"];
        }
    });

    it.each([
        ["without fallbacks", () => null],
        ["with fallbacks", () => fallbacks],
    ])("reads the count of an indexed include once when an include after it loads from a file, %s", async (_, createFallbacks) => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackFirstWeight"] = "uniform float first{X};";
        const loadFile = vi.spyOn(_FunctionContainer, "loadFile").mockImplementation((_url, onSuccess) => {
            setTimeout(() => onSuccess("// loaded include"));
            return {} as ReturnType<typeof _FunctionContainer.loadFile>;
        });
        const indexParameters = new GrowingCounts();

        try {
            const effect = new Effect(
                {
                    vertexSource: "void main() { gl_Position = vec4(0.0); }",
                    fragmentSource: "#include<fallbackFirstWeight>[0..weightCount]\n#include<fallbackLoadedWeights>\nvoid main() { gl_FragColor = vec4(1.0); }",
                },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "#define OPTIONAL",
                    fallbacks: createFallbacks(),
                    indexParameters,
                } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(loadFile).toHaveBeenCalledOnce();
            expect(declaredWeights(effect.fragmentSourceCode)).toEqual(["uniform float first0"]);
            expect(indexParameters.reads).toBe(1);
        } finally {
            delete includes["fallbackFirstWeight"];
            delete includes["fallbackLoadedWeights"];
        }
    });

    it("prepares each stage of each fallback with the includes and counts it first expanded when a hook changes an include between the stages", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        fallbacks.addFallback(1, "SECOND");
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackSharedWeights"] = "#include<fallbackFirstWeight>[0..firstCount]\n#include<fallbackSecondWeight>[0..secondCount]";
        includes["fallbackFirstWeight"] = "uniform float first{X};";
        includes["fallbackSecondWeight"] = "uniform float second{X};";
        includes["fallbackThirdWeight"] = "uniform float third{X};";
        const indexParameters = { firstCount: 1, secondCount: 2 };
        const prepare = vi
            .spyOn(engine, "_preparePipelineContextAsync")
            .mockImplementationOnce(() => {
                // The caller's count changes before the compiler failure is reported.
                indexParameters.firstCount = 3;
                throw new Error("Optional shader feature is unsupported");
            })
            .mockImplementationOnce(() => {
                throw new Error("Second shader feature is unsupported");
            });
        let vertexExpansions = 0;

        try {
            const effect = new Effect(
                {
                    vertexSource: "#include<fallbackSharedWeights>\nvoid main() { gl_Position = vec4(second1); }",
                    fragmentSource:
                        "#include<fallbackSharedWeights>\nvoid main() {\n#ifdef OPTIONAL\n    gl_FragColor = vec4(0.25);\n#else\n    gl_FragColor = vec4(0.75);\n#endif\n}",
                },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "#define OPTIONAL\n#define SECOND",
                    fallbacks,
                    indexParameters,
                    // Once the vertex shader is first expanded, the shared include replaces its first indexed include with another one,
                    // after the second, for the fragment shader. Each later time, it replaces it with one that is not registered.
                    processCodeAfterIncludes: (shaderType: string, code: string) => {
                        if (shaderType === "vertex") {
                            includes["fallbackSharedWeights"] =
                                ++vertexExpansions === 1
                                    ? "#include<fallbackSecondWeight>[0..secondCount]\n#include<fallbackThirdWeight>[0..firstCount]"
                                    : "#include<fallbackMissingWeight>[0..firstCount]";
                        }
                        return code;
                    },
                } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(prepare).toHaveBeenCalledTimes(3);
            expect(vertexExpansions).toBe(3);
            expect(effect.defines).not.toContain("#define SECOND");
            expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
            // Each fallback expands each stage from the includes that stage first expanded, with the counts it first expanded them with.
            const expectedVertex = ["uniform float first0", "uniform float second0", "uniform float second1"];
            const expectedFragment = ["uniform float second0", "uniform float second1", "uniform float third0"];
            expect(declaredWeights(prepare.mock.calls[0][1])).toEqual(expectedVertex);
            expect(declaredWeights(prepare.mock.calls[0][2])).toEqual(expectedFragment);
            for (const [vertexCode, fragmentCode] of [
                [prepare.mock.calls[1][1], prepare.mock.calls[1][2]],
                [effect.vertexSourceCode, effect.fragmentSourceCode],
            ]) {
                expect(declaredWeights(vertexCode)).toEqual(expectedVertex);
                expect(declaredWeights(fragmentCode)).toEqual(expectedFragment);
            }
        } finally {
            delete includes["fallbackSharedWeights"];
            delete includes["fallbackFirstWeight"];
            delete includes["fallbackSecondWeight"];
            delete includes["fallbackThirdWeight"];
        }
    });

    it("expands an indexed include with the caller's count when a retry without the recorded includes expands another one in its place", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackPlacedWeights"] = "#include<fallbackPlacedFirst>[0..firstCount]";
        includes["fallbackPlacedFirst"] = "uniform float first{X};";
        includes["fallbackPlacedSecond"] = "uniform float second{X};";
        const effect = new Effect(
            { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: "#include<fallbackPlacedWeights>\nvoid main() { gl_FragColor = vec4(1.0); }" },
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define OPTIONAL",
                fallbacks,
                indexParameters: { firstCount: 1, secondCount: 2 },
            } as unknown as IEffectCreationOptions,
            engine
        );

        try {
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));
            // Clearing the code cache drops the recorded includes, and the registered one now expands another indexed include.
            effect.clearCodeCache();
            includes["fallbackPlacedWeights"] = "#include<fallbackPlacedSecond>[0..secondCount]";
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
                throw new Error("Optional shader feature is unsupported");
            });

            effect._prepareEffect();
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            // The count recorded for the first include does not apply to the second one.
            expect(declaredWeights(effect.fragmentSourceCode)).toEqual(["uniform float second0", "uniform float second1"]);
        } finally {
            delete includes["fallbackPlacedWeights"];
            delete includes["fallbackPlacedFirst"];
            delete includes["fallbackPlacedSecond"];
        }
    });

    it("keeps the recorded count of an indexed include when a retry without the recorded includes expands another one before it", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackShiftedWeights"] = "#include<fallbackShiftedFirst>[0..firstCount]";
        includes["fallbackShiftedFirst"] = "uniform float first{X};";
        includes["fallbackShiftedSecond"] = "uniform float second{X};";
        const indexParameters = { firstCount: 1, secondCount: 2 };
        const effect = new Effect(
            { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: "#include<fallbackShiftedWeights>\nvoid main() { gl_FragColor = vec4(1.0); }" },
            { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks, indexParameters } as unknown as IEffectCreationOptions,
            engine
        );

        try {
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));
            // Clearing the code cache drops the recorded includes, the registered one now expands another indexed include before the
            // first one, and the caller's count of the first one changes.
            effect.clearCodeCache();
            includes["fallbackShiftedWeights"] = "#include<fallbackShiftedSecond>[0..secondCount]\n#include<fallbackShiftedFirst>[0..firstCount]";
            indexParameters.firstCount = 3;
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
                throw new Error("Optional shader feature is unsupported");
            });

            effect._prepareEffect();
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            // The first include keeps the count it was expanded with, and the new one reads the caller's.
            expect(declaredWeights(effect.fragmentSourceCode)).toEqual(["uniform float first0", "uniform float second0", "uniform float second1"]);
        } finally {
            delete includes["fallbackShiftedWeights"];
            delete includes["fallbackShiftedFirst"];
            delete includes["fallbackShiftedSecond"];
        }
    });

    it.each([
        ["when an include after it loads from a file", "#include<fallbackTabOuter>\n#include<fallbackTabLoaded>", 1],
        ["when every include is registered", "#include<fallbackTabOuter>", 0],
    ])("expands an include that another include brings in with a tab before its name, %s", async (_, includeDirectives, loads) => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackTabOuter"] = "#include\t<fallbackTabInner>";
        includes["fallbackTabInner"] = "uniform float tabbed;";
        const loadFile = loadIncludesLater();

        try {
            const effect = new Effect(
                { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: `${includeDirectives}\nvoid main() { gl_FragColor = vec4(tabbed); }` },
                { attributes: [], uniformsNames: [], samplers: [], defines: "", fallbacks: null } as unknown as IEffectCreationOptions,
                engine
            );
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(loadFile).toHaveBeenCalledTimes(loads);
            expect(effect.fragmentSourceCode).toContain("uniform float tabbed;");
            expect(effect.fragmentSourceCode).not.toContain("#include");
        } finally {
            delete includes["fallbackTabOuter"];
            delete includes["fallbackTabInner"];
            delete includes["fallbackTabLoaded"];
        }
    });

    it("prepares a fallback without a define that Babylon's preprocessor reads from a line a block comment continues", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        fallbacks.addFallback(0, "BROKEN");
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });

        const effect = new Effect(
            {
                vertexSource: "void main() { gl_Position = vec4(0.0); }",
                fragmentSource: "void main() {\n#ifdef BROKEN\n    gl_FragColor = vec4(0.25);\n#else\n    gl_FragColor = vec4(0.75);\n#endif\n}",
            },
            // Babylon's preprocessor reads BROKEN as the first word of the line that the comment continues, and the driver from the directive.
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define GREEN\n/* optional feature\nBROKEN */ #define BROKEN",
                fallbacks,
            } as unknown as IEffectCreationOptions,
            engine
        );
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(prepare).toHaveBeenCalledTimes(2);
        expect(prepare.mock.calls[0][2]).toContain("vec4(0.25)");
        expect(effect.defines).toBe("#define GREEN\n/* optional feature\n*/");
        expect(effect.fragmentSourceCode).toContain("vec4(0.75)");
        expect(effect.fragmentSourceCode).not.toContain("vec4(0.25)");
    });

    it("settles through the fallbacks when an include a retry needs is neither recorded nor registered", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const includes = ShaderStore.GetIncludesShadersStore();
        includes["fallbackClearedColor"] = "gl_FragColor = vec4(0.75);";
        const effect = new Effect(
            { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: "void main() {\n#include<fallbackClearedColor>\n}" },
            { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks } as unknown as IEffectCreationOptions,
            engine
        );
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));
        // Clearing the code cache drops the recorded includes, and the include is gone from the store too.
        effect.clearCodeCache();
        delete includes["fallbackClearedColor"];
        const loadFile = vi.spyOn(_FunctionContainer, "loadFile").mockImplementation(() => ({}) as ReturnType<typeof _FunctionContainer.loadFile>);
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });

        // Compiling the ready effect again fails, and the variant its fallback leaves cannot be prepared.
        effect._prepareEffect();
        await vi.waitFor(() => expect(effect.allFallbacksProcessed()).toBe(true));

        expect(loadFile).not.toHaveBeenCalled();
        expect(effect.allFallbacksProcessed()).toBe(true);
        expect(effect.isReady()).toBe(false);
        expect(effect._isShaderCodeProcessingPending).toBe(false);
        expect(effect.getCompilationError()).toContain("fallbackClearedColor");
    });

    it("compiles GLSL ES 3 sources, whose conditionals WebGL leaves to the driver, again with the reduced defines without preparing them again", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        const processCodeAfterIncludes = vi.fn((_shaderType: string, code: string) => code);
        const processFinalCode = vi.fn((_shaderType: string, code: string) => code);

        const effect = new Effect(
            {
                vertexSource: "#version 300 es\nvoid main() { gl_Position = vec4(0.0); }",
                fragmentSource: `#version 300 es
out vec4 color;
void main() {
#ifdef OPTIONAL
    color = vec4(0.25);
#else
    color = vec4(0.75);
#endif
}`,
            },
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define OPTIONAL",
                fallbacks,
                processCodeAfterIncludes,
                processFinalCode,
            } as unknown as IEffectCreationOptions,
            engine
        );
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(prepare).toHaveBeenCalledTimes(2);
        // The driver resolves the conditionals with the defines the program is compiled with.
        expect(prepare.mock.calls[0][7]).toContain("#define OPTIONAL");
        expect(prepare.mock.calls[1][7]).not.toContain("#define OPTIONAL");
        expect(effect.fragmentSourceCode).toContain("#ifdef OPTIONAL");
        // The hooks ran once for each shader, when the sources were first prepared.
        expect(processCodeAfterIncludes).toHaveBeenCalledTimes(2);
        expect(processFinalCode).toHaveBeenCalledTimes(2);
    });

    type IntegerInputsContext = { vertexBufferKindToNumberOfComponents: { [kind: string]: number } };
    it.each<[string, (context: IntegerInputsContext) => void]>([
        // The WebGPU shader processors replace the map once they have prepared the sources.
        [
            "replaces them",
            (context) => {
                context.vertexBufferKindToNumberOfComponents = {};
            },
        ],
        [
            "changes them in place",
            (context) => {
                delete context.vertexBufferKindToNumberOfComponents["matricesIndices"];
            },
        ],
    ])("prepares the sources again for the integer vertex inputs it was prepared for when the processing context %s", async (_, clearInputs) => {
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
            clearInputs(first);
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

    it("skips a fallback rank that leaves the defines of a variant that failed to prepare unchanged", async () => {
        vi.spyOn(engine, "_getShaderProcessor").mockReturnValue(new WebGL2ShaderProcessor());
        // Rank 1 has no fallback.
        fallbacks.addFallback(2, "SECOND");
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Optional shader feature is unsupported");
        });
        let rejected = 0;

        // Preparing the sources rejects SECOND without OPTIONAL, the variant the first fallback leaves.
        const effect = createEffect({
            defines: "#define OPTIONAL\n#define SECOND",
            processCodeAfterIncludes: (_shaderType: string, code: string, defines?: string[]) => {
                if (defines?.includes("#define SECOND") && !defines.includes("#define OPTIONAL")) {
                    rejected++;
                    throw new Error("SECOND requires OPTIONAL");
                }
                return code;
            },
        });
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        expect(rejected).toBe(1);
        expect(prepare).toHaveBeenCalledTimes(2);
        expect(effect.defines).not.toContain("#define SECOND");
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

    it("stops waiting for the compilation once an asynchronous pipeline preparation failure is reported", async () => {
        vi.useFakeTimers();
        try {
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(async () => {
                throw new Error("FRAGMENT SHADER ERROR: unresolved call target 'mixx'");
            });
            const onError = vi.fn();
            engine.onEffectErrorObservable.add(onError);
            const onCompiled = vi.fn();

            // Waits for the pipeline context while the shader code is processed
            const effect = createEffect({ fallbacks: null, extraInitializationsAsync: async () => await new Promise<void>((resolve) => setTimeout(resolve, 10)) });
            effect.executeWhenCompiled(onCompiled);
            // Longer than the timeout of the wait, which would report a timeout error replacing the compilation error
            await vi.advanceTimersByTimeAsync(130000);

            expect(onError).toHaveBeenCalledOnce();
            expect(effect.getCompilationError()).toContain("unresolved call target 'mixx'");
            expect(effect.isReady()).toBe(false);
            expect(onCompiled).not.toHaveBeenCalled();

            // A later wait does not time out either
            effect.executeWhenCompiled(onCompiled);
            await vi.advanceTimersByTimeAsync(130000);

            expect(onError).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    // An engine that prepares the pipeline contexts asynchronously (as WebGPU): each preparation completes when the test says so
    function prepareAsynchronously(onCompleted: (onReady: () => void) => void) {
        const completions: Array<() => void> = [];
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(async (...args: unknown[]) => {
            await new Promise<void>((resolve) => completions.push(resolve));
            onCompleted(args[10] as () => void);
        });
        return async () => {
            completions.shift()!();
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        };
    }

    // An engine that reports the context compiled, then finds an error in it (WebGPU validates the shader modules once they compiled)
    function failAfterCompiled(error: string) {
        return vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            throw new Error(error);
        });
    }

    it("reports an error found after the effect was compiled, and is no longer ready", async () => {
        failAfterCompiled("FRAGMENT SHADER ERROR: 4:12: unresolved call target 'mixx'");
        const onError = vi.fn();
        const onCompiled = vi.fn();
        engine.onEffectErrorObservable.add(onError);

        const effect = createEffect({ fallbacks: null, onCompiled });
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
        // the context is not ready either on WebGPU (WebGPUPipelineContext.compilationFailed)
        vi.spyOn(effect.getPipelineContext()!, "isReady", "get").mockReturnValue(false);

        expect(onCompiled).toHaveBeenCalledOnce();
        expect(effect.getCompilationError()).toContain("unresolved call target 'mixx'");
        expect(effect.isReady()).toBe(false);
        expect(effect.allFallbacksProcessed()).toBe(true);
    });

    it("keeps the context and tries no fallback when an error is found after the effect was compiled", async () => {
        // the draws of a ready effect can be cached with its context (render pipelines, bind groups, bundles), and materials that do not
        // check it again (frozen) still bind it: the context of a ready effect is not replaced
        const prepare = failAfterCompiled("FRAGMENT SHADER ERROR: unsupported optional feature");
        const reduce = vi.spyOn(fallbacks, "reduce");
        const deletePipelineContext = vi.spyOn(engine, "_deletePipelineContext");
        const onError = vi.fn();
        const onCompiled = vi.fn();
        engine.onEffectErrorObservable.add(onError);

        const effect = createEffect({ onCompiled });
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
        const failed = effect.getPipelineContext();
        await new Promise<void>((resolve) => setTimeout(resolve, 10));

        expect(prepare).toHaveBeenCalledOnce();
        expect(reduce).not.toHaveBeenCalled();
        expect(effect.defines).toContain("#define OPTIONAL");
        expect(failed).not.toBeNull();
        expect(effect.getPipelineContext()).toBe(failed);
        expect(deletePipelineContext).not.toHaveBeenCalledWith(failed);
        expect(onCompiled).toHaveBeenCalledOnce();
        expect(effect.allFallbacksProcessed()).toBe(true);
    });
    it("does not complete the compilation of an effect force-disposed (releaseEffects) while its pipeline context is prepared", async () => {
        const complete = prepareAsynchronously((onReady) => onReady());
        const onCompiled = vi.fn();

        const effect = createEffect({ fallbacks: null, onCompiled });
        await vi.waitFor(() => expect(effect._isShaderCodeProcessingPending).toBe(false));
        effect.dispose(true);
        await complete();

        expect(onCompiled).not.toHaveBeenCalled();
        expect(effect.isReady()).toBe(false);
    });
});
