import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Initialize, Process } from "core/Engines/Processors/shaderProcessor";
import { WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorGLSL } from "core/Engines/WebGPU/webgpuShaderProcessorsGLSL";
import { ShaderLanguage } from "core/Materials/shaderLanguage";

describe("WebGPUShaderProcessorGLSL uniform blocks", () => {
    let engine: NullEngine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    // the vertex shader as it is given to glslang, and the bindings the engine knows
    function processed(block: string) {
        const processor = new WebGPUShaderProcessorGLSL();
        const context = new WebGPUShaderProcessingContext(ShaderLanguage.GLSL);
        const options = {
            defines: [],
            indexParameters: {},
            isFragment: false,
            shouldUseHighPrecisionShader: false,
            supportsUniformBuffers: true,
            shadersRepository: "",
            includesShadersStore: {},
            processor,
            version: "",
            platformName: "WEBGPU",
            processingContext: context,
            isNDCHalfZRange: true,
            useReverseDepthBuffer: false,
        };
        Initialize(options as any);
        let vertex = "";
        Process(
            `attribute vec3 position;\n${block}\nuniform float after;\nvoid main(void) { gl_Position = vec4(position * scale, after); }`,
            options as any,
            (code) => (vertex = code),
            engine
        );
        return { vertex, buffers: context.availableBuffers, leftOver: context.leftOverUniforms.map((uniform) => uniform.name) };
    }

    const body = "{\nfloat scale;\n};";

    it.each([
        ["with std140", `layout(std140) uniform Settings ${body}`],
        ["with blanks in the layout", `layout ( std140 )  uniform Settings ${body}`],
        ["with its bracket on the next line", `layout(std140) uniform Settings\n${body}`],
    ])("gives a binding to a block %s", (_name, block) => {
        const { vertex, buffers, leftOver } = processed(block);

        const { groupIndex, bindingIndex } = buffers["Settings"].binding;
        expect(vertex).toContain(`layout(std140, set = ${groupIndex}, binding = ${bindingIndex}) uniform Settings`);
        expect(vertex.match(/uniform Settings/g)).toHaveLength(1);
        // the members stay in the block, and the uniforms after it are still found
        expect(vertex).toContain("float scale;");
        expect(leftOver).toEqual(["after"]);
    });

    it("keeps the other qualifiers of the layout", () => {
        expect(processed(`layout(std140, row_major) uniform Settings ${body}`).vertex).toContain("layout(std140, row_major, set = ");
    });

    it("gives a binding to a block without a layout, as before", () => {
        const { vertex, buffers } = processed(`uniform Settings ${body}`);

        const { groupIndex, bindingIndex } = buffers["Settings"].binding;
        expect(vertex).toContain(`layout(set = ${groupIndex}, binding = ${bindingIndex}) uniform Settings`);
    });

    it("leaves a block that has a binding as it is", () => {
        const { vertex, buffers } = processed(`layout(std140, set = 3, binding = 2) uniform Settings ${body}`);

        expect(vertex).toContain("layout(std140, set = 3, binding = 2) uniform Settings");
        expect(buffers["Settings"]).toBeUndefined();
    });
});
