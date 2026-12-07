import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { ShaderLanguage } from "core/Materials/shaderLanguage";

describe("ShaderProcessor: comments that hold semicolons", () => {
    let engine: NullEngine;

    function processed(code: string, processor: any = null, includesShadersStore: { [name: string]: string } = {}): string {
        let result = "";
        const options = {
            defines: [],
            indexParameters: {},
            isFragment: true,
            shouldUseHighPrecisionShader: false,
            supportsUniformBuffers: true,
            lookForClosingBracketForUniformBuffer: false,
            shadersRepository: "",
            includesShadersStore,
            processor,
            version: "",
            platformName: "",
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        };
        PreProcess(code, options as any, (migrated) => (result = migrated), engine);
        return result;
    }

    // a WGSL processor that only lowers the uniform declarations
    function createProcessor() {
        return { shaderLanguage: ShaderLanguage.WGSL, uniformRegexp: /uniform\s+(\w+)\s*:/, uniformProcessor: vi.fn(() => "lowered") };
    }

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    it("does not read a directive in the comment", () => {
        const result = processed("float a = 0.0; // example; #if FOO; #endif\ngl_Position = vec4(a);");
        expect(result).toContain("float a = 0.0;");
        expect(result).toContain("// example; #if FOO; #endif");
        expect(result).toContain("gl_Position = vec4(a);");
    });

    it("does not read a declaration in the comment, and keeps the code before it", () => {
        const processor = createProcessor();
        const result = processed("let a = foo( // first; uniform tint: f32;\nb);", processor);
        expect(result).toContain("let a = foo(");
        expect(result).toContain("// first; uniform tint: f32;");
        expect(processor.uniformProcessor).not.toHaveBeenCalled();
    });

    it("splits the statements after a nested WGSL block comment that holds a //", () => {
        const processor = createProcessor();
        const result = processed("#include<test>\nfn foo() {}", processor, { test: "/* outer /* inner */ // note; */ const KEEP_VALUE = 1.0; uniform tint: f32;" });
        expect(result).toContain("const KEEP_VALUE = 1.0;");
        expect(result).toContain("lowered");
        expect(processor.uniformProcessor).toHaveBeenCalledTimes(1);
    });
});
