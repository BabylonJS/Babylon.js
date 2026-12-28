import { describe, expect, it } from "vitest";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorGLSL } from "core/Engines/WebGPU/webgpuShaderProcessorsGLSL";

describe("WebGPUShaderProcessorGLSL attributes", () => {
    const processAttribute = (declaration: string) => {
        const processor = new WebGPUShaderProcessorGLSL();
        const context = new WebGPUShaderProcessingContext(ShaderLanguage.GLSL);
        processor.initializeShaders(context);
        return { code: processor.attributeProcessor(declaration, {}), context };
    };

    it("should give a location to an attribute declared with a precision qualifier", () => {
        // GLSL ES shaders may ask for high precision where it matters; WebGPU has no precision qualifiers and ignores it
        for (const declaration of ["attribute highp float instanceSelectionId;", "attribute mediump vec2 uv;", "attribute lowp vec4 color;"]) {
            const { code, context } = processAttribute(declaration);
            const name = declaration.split(" ")[3].replace(";", "");
            expect(code).toMatch(new RegExp(`^layout\\(location = \\d+\\) in (float|vec2|vec4) ${name};$`));
            expect(context.availableAttributes[name]).toBeDefined();
        }
    });

    it("should keep giving a location to an attribute without a precision qualifier", () => {
        const { code, context } = processAttribute("attribute vec3 position;");
        expect(code).toBe(`layout(location = ${context.availableAttributes["position"]}) in vec3 position;`);
    });
});
