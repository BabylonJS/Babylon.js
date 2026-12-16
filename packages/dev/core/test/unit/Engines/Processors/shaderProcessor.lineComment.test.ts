import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { WebGPUShaderProcessorWGSL } from "core/Engines/WebGPU/webgpuShaderProcessorsWGSL.pure";
import { WebGL2ShaderProcessor } from "core/Engines/WebGL/webGL2ShaderProcessors";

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

    // a WGSL processor that only lowers the uniform declarations, found as the production one finds them
    function createProcessor() {
        return { shaderLanguage: ShaderLanguage.WGSL, uniformRegexp: new WebGPUShaderProcessorWGSL().uniformRegexp, uniformProcessor: vi.fn((_uniform: string) => "lowered") };
    }

    // the code as the compiler reads it: no comments, no blanks
    function tokens(code: string): string {
        return code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, " ").replace(/\s+/g, "");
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

    it("splits the statements after a nested WGSL block comment that holds a //, on one line or more", () => {
        for (const comment of ["/* outer /* inner */ // note; */", "/* outer /* inner */\n// note; */"]) {
            const processor = createProcessor();
            const result = processed("#include<test>\nfn foo() {}", processor, { test: comment + " const KEEP_VALUE = 1.0; uniform tint: f32;" });
            expect(result).toContain("const KEEP_VALUE = 1.0;");
            expect(result).toContain("lowered");
            expect(processor.uniformProcessor).toHaveBeenCalledTimes(1);
            expect(processor.uniformProcessor.mock.calls[0][0]).toBe("uniform tint: f32;");
        }
    });

    it("reads a declaration without the comments inside it, and writes the rest out as it is", () => {
        const processor = createProcessor();
        const kept = "const VALUE = 1.0 /* old syntax: uniform tint:; */ + 2.0;";
        const result = processed("#include<test>\nfn foo() {}", processor, { test: kept + "\nuniform /* the tint; */ tint: f32;" });
        expect(result).toContain(kept);
        expect(result).toContain("lowered");
        expect(processor.uniformProcessor).toHaveBeenCalledTimes(1);
        expect(processor.uniformProcessor.mock.calls[0][0]).toBe("uniform   tint: f32;");
    });

    it("keeps the semicolon of an empty statement after a comment", () => {
        for (const comment of ["/* intentionally empty */", "/* intentionally\nempty */ ", "/* one */ /* two */"]) {
            const result = processed(`void main() {\nif (tint < 0.0)\n${comment};\ncolor = vec4(1.0);\n}`);
            expect(tokens(result)).toContain("if(tint<0.0);color=vec4(1.0);");
        }
    });

    it("keeps a macro whole, its directive indented or not, when a line it goes on to has a comment or a semicolon", () => {
        for (const indent of ["", "    "]) {
            const macro = `${indent}#define PICK(c) \\\n    /* choose; the color */ \\\n    color = c; alpha = 1.0; \\\n    vec4(c)`;
            const result = processed(macro + "\nvoid main() { gl_FragColor = PICK(1.0); }");
            expect(result).toContain("#define PICK(c) \\\n/* choose; the color */ \\\ncolor = c; alpha = 1.0; \\\nvec4(c)\n");
        }
    });

    it("migrates each declaration on a line a macro goes on to, and keeps both ends of a comment there, with the real WebGL2 processor", () => {
        const macro = "#define DECLARE_UV \\\n    varying vec2 vUV; /* note \\\n    continued note */ \\\n    varying vec2 firstUV; varying vec2 secondUV;";
        for (const indent of ["", "    "]) {
            const result = processed(`${indent}${macro}\nDECLARE_UV\nvoid main() {}`, new WebGL2ShaderProcessor());
            expect(result).toContain("#define DECLARE_UV \\\nin vec2 vUV; /* note \\\ncontinued note */ \\\nin vec2 firstUV; in vec2 secondUV;\n");
        }
    });

    it("migrates a declaration on the line of its directive, and keeps both ends of a comment that goes on after it, with the real WebGL2 processor", () => {
        for (const indent of ["", "    "]) {
            const migrated = (code: string) => processed(`${indent}${code}\nDECLARE\nvoid main() {}`, new WebGL2ShaderProcessor());

            expect(migrated("#define DECLARE varying vec2 vUV; /* note\ncontinued note */")).toContain("#define DECLARE in vec2 vUV; /* note\ncontinued note */\nDECLARE\n");
            expect(migrated("#define DECLARE varying vec2 vUV; // note \\\ncontinued note")).toContain("#define DECLARE in vec2 vUV; // note \\\ncontinued note\nDECLARE\n");
            // the macro goes on after the comment, on the line the comment ends at
            expect(migrated("#define DECLARE varying vec2 vUV; /* note\n\ncontinued note */ varying vec2 vUV2; float f;")).toContain(
                "#define DECLARE in vec2 vUV; /* note\ncontinued note */ in vec2 vUV2; float f;\nDECLARE\n"
            );
        }
    });

    it("keeps both ends of a comment that goes on after a condition, with the branch it is in", () => {
        for (const indent of ["", "    "]) {
            const source = ["#ifdef FOO /* one; #else", "more */", "foo();", "#else // two \\", "more", "bar();", "#endif /* three", "more */", "void main() {}"].join(
                "\n" + indent
            );
            const taken = processed("#define FOO\n" + indent + source);
            expect(taken).toContain("#define FOO\n/* one; #else\nmore */\nfoo();\n/* three\nmore */\nvoid main() {}\n");
            const other = processed(indent + source);
            expect(other).toContain("// two \\\nmore\nbar();\n/* three\nmore */\nvoid main() {}\n");
            expect(other).not.toContain("one");
        }
    });

    it("migrates only the varying qualifier on a line a macro goes on to, not a name that holds the word, with the real WebGL2 processor", () => {
        const macro = "#define DECLARE \\\n    varying vec2 vUV; float f(float varyingValue) { return varyingValue; }";
        for (const indent of ["", "    "]) {
            const result = processed(`${indent}${macro}\nDECLARE\nvoid main() {}`, new WebGL2ShaderProcessor());
            expect(result).toContain("#define DECLARE \\\nin vec2 vUV; float f(float varyingValue) { return varyingValue; }\n");
        }
        // and on lines of their own
        const own = processed("flat varying float vIndex;\nfloat g(float varyingValue) { return varyingValue; }\nvoid main() {}", new WebGL2ShaderProcessor());
        expect(own).toContain("flat in float vIndex;");
        expect(own).toContain("float g(float varyingValue) { return varyingValue;");
    });

    it("keeps an empty statement a macro goes on to on its own line, so the macro ends there", () => {
        for (const indent of ["", "    "]) {
            const result = processed(`${indent}#define EMPTY \\\n;\nvoid main() {}`);
            expect(result).toContain("#define EMPTY \\\n;\nvoid main() {}\n");
        }
    });

    it("reads an indented directive without its comment, and writes it out whole with the code after it", () => {
        for (const indent of ["", "    "]) {
            const result = processed(`${indent}#define FACTOR 1.0 // example: #else\nvoid main() {}`);
            expect(result).toContain("#define FACTOR 1.0 // example: #else\n");
            expect(result).toContain("void main() {}");
        }
        const branch = processed("#define FOO\n    #ifdef FOO // or #else\nfoo();\n    #else /* #endif */\nbar();\n    #endif\nvoid main() {}");
        expect(branch).toContain("foo();");
        expect(branch).not.toContain("bar();");
        expect(branch).toContain("void main() {}");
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
