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

    // the include defines OMIT_KEEP only if what is in its comment is read
    function keepsDeclaration(comment: string, shaderLanguage: ShaderLanguage): boolean {
        const processor = { ...createProcessor(), shaderLanguage };
        return processed("#include<test>\nfn foo() {}", processor, { test: comment + "\n#ifndef OMIT_KEEP\nconst KEEP_VALUE = 1.0;\n#endif" }).includes("const KEEP_VALUE = 1.0;");
    }

    it("does not read a directive in a block comment, nested or not", () => {
        for (const comment of [
            "/* outer /* inner */ // note; #define OMIT_KEEP 1; */",
            "/* outer /* inner */\n// note; #define OMIT_KEEP 1; */",
            "/* outer /* inner */\n// note;\n#define OMIT_KEEP 1\n*/",
            "/* outer /* inner */\n#if FOO\n#define OMIT_KEEP 1\n*/",
        ]) {
            expect(keepsDeclaration(comment, ShaderLanguage.WGSL)).toBe(true);
        }
        for (const comment of [
            "/* note; #define OMIT_KEEP 1; */",
            "/* note\n// more; #define OMIT_KEEP 1;\n*/",
            "/*\n#if FOO\n#define OMIT_KEEP 1\n*/",
            "/* outer /* not nested */",
        ]) {
            expect(keepsDeclaration(comment, ShaderLanguage.GLSL)).toBe(true);
            // one that is not a comment is still read
            expect(keepsDeclaration(comment + "\n#define OMIT_KEEP 1", ShaderLanguage.GLSL)).toBe(false);
        }
        expect(keepsDeclaration("let a = 1.0; /* #if FOO */ let b = 2.0;", ShaderLanguage.WGSL)).toBe(true);
        expect(keepsDeclaration("let a = /* #if FOO */ 1.0;", ShaderLanguage.WGSL)).toBe(true);
    });

    it("does not read a declaration in a block comment, and keeps the code on its line", () => {
        const processor = createProcessor();
        const result = processed("let a = 1.0; /* uniform tint: f32; */ let b = 2.0; /* open\nuniform tone: f32;\n*/ uniform kept: f32;\nfn foo() {}", processor);
        expect(result).toContain("let a = 1.0;");
        expect(result).toContain("let b = 2.0;");
        expect(result).toContain("lowered");
        expect(processor.uniformProcessor).toHaveBeenCalledTimes(1);
    });
});
