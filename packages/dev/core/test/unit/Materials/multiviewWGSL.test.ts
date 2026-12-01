import { describe, expect, it } from "vitest";

import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { Finalize, Initialize, Process } from "core/Engines/Processors/shaderProcessor";
import { WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorWGSL } from "core/Engines/WebGPU/webgpuShaderProcessorsWGSL";
import { ShaderLanguage } from "core/Materials/shaderLanguage";

// A vertex shader reading the view it renders (with a vertex buffer of integers bound to a float attribute, or not), and a fragment
// shader reading the eye from the vertex stage
const VertexShader = `
attribute position: vec3f;
flat varying vEyeLayer: u32;
@vertex
fn main(input : VertexInputs) -> FragmentInputs {
    vertexOutputs.vEyeLayer = vertexInputs.viewIndex;
    vertexOutputs.position = vec4f(vertexInputs.position, 1.0);
}
`;
const FragmentShader = `
flat varying vEyeLayer: u32;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
    fragmentOutputs.color = vec4f(f32(fragmentInputs.vEyeLayer));
}
`;

function ProcessShaders(vertexSource: string, options: { viewInstancing?: boolean; integerPositions?: boolean } = {}): { vertexCode: string; fragmentCode: string } {
    const processor = new WebGPUShaderProcessorWGSL();
    processor.viewInstancing = !!options.viewInstancing;
    const processingContext = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL);
    if (options.integerPositions) {
        processingContext.vertexBufferKindToNumberOfComponents = { position: 3 };
    }
    const processingOptions = {
        defines: [],
        indexParameters: {},
        isFragment: false,
        shouldUseHighPrecisionShader: true,
        processor,
        supportsUniformBuffers: true,
        shadersRepository: "",
        includesShadersStore: {},
        version: "200",
        platformName: "WEBGPU",
        processingContext,
        isNDCHalfZRange: true,
        useReverseDepthBuffer: false,
    } as unknown as _IProcessingOptions;
    let vertexCode = "";
    let fragmentCode = "";
    Initialize(processingOptions);
    Process(vertexSource, processingOptions, (code) => (vertexCode = code));
    processingOptions.isFragment = true;
    Process(FragmentShader, processingOptions, (code) => (fragmentCode = code));
    return Finalize(vertexCode, fragmentCode, processingOptions);
}

describe("WGSL view index", () => {
    it("declares the view a vertex shader renders only for a shader reading it", () => {
        const { vertexCode } = ProcessShaders(VertexShader);
        expect(vertexCode).toMatch(/struct VertexInputs \{[^}]*@builtin\(view_index\) viewIndex : u32,/);

        const single = ProcessShaders(VertexShader.replace("vertexInputs.viewIndex", "0u"));
        expect(single.vertexCode).not.toContain("view_index");
        expect(single.vertexCode).not.toContain("viewIndex");
    });

    it("copies the view into the inputs of a shader converting integer vertex buffers", () => {
        const { vertexCode } = ProcessShaders(VertexShader, { integerPositions: true });

        // the entry point gets the built-in, the shader reads the copy
        expect(vertexCode).toMatch(/struct VertexInputs \{[^}]*@builtin\(view_index\) viewIndex : u32,/);
        expect(vertexCode).toMatch(/struct VertexInputs_ \{[^}]*viewIndex : u32,/);
        expect(vertexCode).toContain("vertexInputs.viewIndex = vertexInputs_.viewIndex;");
    });

    it("enables the view instancing extension first, only on a device with the feature, only for a shader reading the view", () => {
        const withFeature = ProcessShaders(VertexShader, { viewInstancing: true });
        expect(withFeature.vertexCode.startsWith("enable view_instancing;\n")).toBe(true);
        // the fragment stage gets the view from the vertex stage
        expect(withFeature.fragmentCode).not.toContain("view_instancing");
        expect(withFeature.fragmentCode).toMatch(/@location\(0\) @interpolate\(flat\) vEyeLayer : u32,/);

        // an implementation giving the built-in without the extension (Babylon Native)
        expect(ProcessShaders(VertexShader).vertexCode).not.toContain("view_instancing");
        expect(ProcessShaders(VertexShader.replace("vertexInputs.viewIndex", "0u"), { viewInstancing: true }).vertexCode).not.toContain("view_instancing");
    });
});
