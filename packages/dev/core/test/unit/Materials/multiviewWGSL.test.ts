import { afterEach, describe, expect, it, vi } from "vitest";

import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { Finalize, Initialize, Process } from "core/Engines/Processors/shaderProcessor";
import { WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorWGSL } from "core/Engines/WebGPU/webgpuShaderProcessorsWGSL";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { type ShaderMaterial } from "core/Materials/shaderMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { CreateLines } from "core/Meshes/Builders/linesBuilder";

import "core/ShadersWGSL/color.fragment";
import "core/ShadersWGSL/color.vertex";

import { type IProcessedWGSL, ProcessEffectWGSL, TextureViewDimension } from "./helpers/effectWGSL";
import { CompileVariant, CreateWebGPUStereoScene, type IMaterialVariant, type IWebGPUStereoScene, MaterialVariants } from "./helpers/multiviewMaterials";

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

// The code outside of the comments the processor leaves (the in-code defines it replaced)
function Code(source: string): string {
    return source
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("//"))
        .join("\n");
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

describe("Material WGSL shaders in multiview", () => {
    let stereoScene: IWebGPUStereoScene | null = null;

    afterEach(() => {
        stereoScene?.scene.dispose();
        stereoScene?.engine.dispose();
        stereoScene = null;
        vi.restoreAllMocks();
    });

    function Compile(variant: IMaterialVariant, multiview: boolean, eyeLayers = false, viewInstancing = false): { defines: string; processed: IProcessedWGSL } {
        stereoScene = CreateWebGPUStereoScene(multiview);
        const { effect } = CompileVariant(stereoScene, variant, eyeLayers);
        return { defines: effect.defines, processed: ProcessEffectWGSL(effect, stereoScene.engine, viewInstancing) };
    }

    describe.each(MaterialVariants.map((variant) => [variant.name, variant] as const))("%s", (_name, variant) => {
        it("renders each eye with its view-projection, and passes the eye to the fragment stage", () => {
            const { defines, processed } = Compile(variant, true);
            const vertexCode = Code(processed.vertexCode);

            expect(defines).toContain("#define MULTIVIEW\n");
            expect(vertexCode).toContain("@builtin(view_index) viewIndex : u32");
            expect(vertexCode).not.toContain("gl_ViewID_OVR");
            expect(vertexCode).toMatch(/if \(vertexInputs\.viewIndex==0u\) \{vertexOutputs\.position=scene\.viewProjection\*/);
            expect(vertexCode).toContain("vertexOutputs.vEyeLayer=vertexInputs.viewIndex;");
            expect(Code(processed.fragmentCode)).toMatch(/@location\(\d+\) @interpolate\(flat\) vEyeLayer : u32,/);
        });

        it("reads the position of the eye rendered in both stages", () => {
            const { processed } = Compile(variant, true);

            for (const [code, eye] of [
                [Code(processed.vertexCode), "vertexInputs.viewIndex"],
                [Code(processed.fragmentCode), "fragmentInputs.vEyeLayer"],
            ]) {
                expect(code).toContain(`multiviewEyePosition=select(scene.vEyePosition,scene.vEyePositionR,${eye} != 0u).xyz;`);
                // the position read is the eye's: the head's (the left eye's) is read for the selection only
                expect(code.match(/scene\.vEyePosition\b/g)).toHaveLength(code.match(/multiviewEyePosition=select/g)!.length);
            }
            expect(Code(processed.fragmentCode)).toMatch(/[^=]multiviewEyePosition[^=]/);
        });

        it("enables the view instancing extension of a device with the feature", () => {
            const { processed } = Compile(variant, true, false, true);

            expect(processed.vertexCode).toMatch(/^(\/\/[^\n]*\n)*enable view_instancing;\n/);
            expect(processed.fragmentCode).not.toContain("view_instancing");
        });

        it("keeps the shaders of a single view free of the views", () => {
            for (const viewInstancing of [false, true]) {
                const { defines, processed } = Compile(variant, false, false, viewInstancing);

                expect(defines).not.toContain("MULTIVIEW");
                for (const code of [processed.vertexCode, processed.fragmentCode]) {
                    expect(code).not.toMatch(/view_index|viewIndex|view_instancing|vEyeLayer|multiviewEyePosition|viewProjectionR|vEyePositionR|texture_2d_array/);
                }
                expect(Code(processed.fragmentCode)).toContain("scene.vEyePosition");
                stereoScene!.scene.dispose();
                stereoScene!.engine.dispose();
            }
            stereoScene = null;
        });
    });

    describe.each(MaterialVariants.filter((variant) => variant.eyeLayers).map((variant) => [variant.name, variant] as const))("%s", (_name, variant) => {
        const { define, sampler } = variant.eyeLayers!;

        it("samples the view of the eye it renders from the layers of a texture array", () => {
            const { defines, processed } = Compile(variant, true, true);
            const fragmentCode = Code(processed.fragmentCode);

            expect(defines).toContain(`#define ${define}\n`);
            expect(fragmentCode).toMatch(new RegExp(`var ${sampler}: texture_2d_array<f32>;`));
            expect(TextureViewDimension(processed, sampler)).toBe("2d-array");
            // each sample reads the layer of the eye, at the projection of the eye
            const samples = fragmentCode.match(new RegExp(`textureSample(Level)?\\(${sampler},[^;]*`, "g"))!;
            expect(samples.length).toBeGreaterThan(0);
            for (const sample of samples) {
                // the layer follows the coordinates (the level follows the layer)
                expect(sample).toMatch(/^textureSample(Level)?\([^,]+,[^,]+,[^,]+,fragmentInputs\.vEyeLayer[,)]/);
            }
            expect(fragmentCode).toContain("fn eyeLayerProjectionCoords(");
            expect(fragmentCode).toMatch(/if \(fragmentInputs\.vEyeLayer==0u\) \{clip=scene\.viewProjection\*/);
            expect(fragmentCode).toMatch(/clip=scene\.viewProjectionR\*/);
            expect(fragmentCode).not.toMatch(/backgroundRefractionMatrix\*\(scene\.view\*|refractionMatrix\*\(view\*/);
        });

        it("samples a 2D texture without the layers", () => {
            for (const multiview of [true, false]) {
                const { defines, processed } = Compile(variant, multiview, false);
                const fragmentCode = Code(processed.fragmentCode);

                expect(defines).not.toContain(define);
                expect(fragmentCode).toMatch(new RegExp(`var ${sampler}: texture_2d<f32>;`));
                expect(TextureViewDimension(processed, sampler)).toBe("2d");
                expect(fragmentCode).not.toContain("eyeLayerProjectionCoords");
                stereoScene!.scene.dispose();
                stereoScene!.engine.dispose();
            }
            stereoScene = null;
        });
    });

    async function CompileLines(multiview: boolean): Promise<{ material: ShaderMaterial; vertexCode: string }> {
        stereoScene = CreateWebGPUStereoScene(multiview);
        const lines = CreateLines("lines", { points: [Vector3.Zero(), Vector3.One()] }, stereoScene.scene);
        const material = lines.material as ShaderMaterial;
        // the material loads its shaders first
        await vi.waitFor(() => expect(material.isReady(lines)).toBe(true));
        return { material, vertexCode: Code(ProcessEffectWGSL(material.getEffect()!, stereoScene.engine).vertexCode) };
    }

    it("renders each eye of lines with its view-projection", async () => {
        const { material, vertexCode } = await CompileLines(true);

        expect(material.isMultiview).toBe(true);
        expect(vertexCode).toContain("@builtin(view_index) viewIndex : u32");
        expect(vertexCode).toMatch(/viewProjectionR : mat4x4f,/);
        expect(vertexCode).toMatch(/if \(vertexInputs\.viewIndex==0u\) \{vertexOutputs\.position=uniforms\.viewProjection\*worldPos;/);
        expect(vertexCode).toMatch(/vertexOutputs\.position=uniforms\.viewProjectionR\*worldPos;/);
    });

    it("renders lines of a single view with the view-projection alone", async () => {
        const { material, vertexCode } = await CompileLines(false);

        expect(material.isMultiview).toBe(false);
        expect(vertexCode).not.toMatch(/viewIndex|viewProjectionR/);
    });
});
