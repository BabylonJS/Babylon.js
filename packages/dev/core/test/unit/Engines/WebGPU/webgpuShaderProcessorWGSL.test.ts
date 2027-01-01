import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { ShouldUseVertexEyePosition, WebGPUShaderProcessorWGSL } from "core/Engines/WebGPU/webgpuShaderProcessorsWGSL.pure";
import { WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { ShaderLanguage } from "core/Materials/shaderLanguage";

describe("WebGPUShaderProcessorWGSL", () => {
    let processor: WebGPUShaderProcessorWGSL;
    let context: WebGPUShaderProcessingContext;

    beforeEach(() => {
        processor = new WebGPUShaderProcessorWGSL();
        context = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
        processor.pureMode = true;
        processor.initializeShaders(context);
    });

    describe("storage texture access mode parsing", () => {
        it("should parse write-only storage texture", () => {
            const line = "var outputTex : texture_storage_2d<rgba8unorm, write>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["outputTex"];
            expect(textureInfo).toBeDefined();
            expect(textureInfo.isStorageTexture).toBe(true);
            expect(textureInfo.storageTextureAccess).toBe("write-only");

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture).toBeDefined();
            expect(layoutEntry.storageTexture!.access).toBe("write-only");
            expect(layoutEntry.storageTexture!.format).toBe("rgba8unorm");
            expect(layoutEntry.storageTexture!.viewDimension).toBe("2d");
        });

        it("should parse read-only storage texture", () => {
            const line = "var inputTex : texture_storage_2d<rgba8unorm, read>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["inputTex"];
            expect(textureInfo).toBeDefined();
            expect(textureInfo.isStorageTexture).toBe(true);
            expect(textureInfo.storageTextureAccess).toBe("read-only");

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture).toBeDefined();
            expect(layoutEntry.storageTexture!.access).toBe("read-only");
            expect(layoutEntry.storageTexture!.format).toBe("rgba8unorm");
        });

        it("should parse read_write storage texture", () => {
            const line = "var rwTex : texture_storage_2d<r32float, read_write>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["rwTex"];
            expect(textureInfo).toBeDefined();
            expect(textureInfo.isStorageTexture).toBe(true);
            expect(textureInfo.storageTextureAccess).toBe("read-write");

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture).toBeDefined();
            expect(layoutEntry.storageTexture!.access).toBe("read-write");
            expect(layoutEntry.storageTexture!.format).toBe("r32float");
        });

        it("should parse read_write with r32uint format", () => {
            const line = "var rwTex : texture_storage_2d<r32uint, read_write>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["rwTex"];
            expect(textureInfo.storageTextureAccess).toBe("read-write");

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture!.format).toBe("r32uint");
        });

        it("should parse read_write with r32sint format", () => {
            const line = "var rwTex : texture_storage_2d<r32sint, read_write>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["rwTex"];
            expect(textureInfo.storageTextureAccess).toBe("read-write");

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture!.format).toBe("r32sint");
        });

        it("should parse 3d storage texture with write access", () => {
            const line = "var voxelTex : texture_storage_3d<rgba8unorm, write>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["voxelTex"];
            expect(textureInfo.isStorageTexture).toBe(true);
            expect(textureInfo.storageTextureAccess).toBe("write-only");

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture!.viewDimension).toBe("3d");
        });

        it("should parse 1d storage texture", () => {
            const line = "var lineTex : texture_storage_1d<rgba8unorm, write>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["lineTex"];
            expect(textureInfo.isStorageTexture).toBe(true);

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture!.viewDimension).toBe("1d");
        });

        it("should parse 2d_array storage texture", () => {
            const line = "var arrayTex : texture_storage_2d_array<rgba8unorm, write>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["arrayTex"];
            expect(textureInfo.isStorageTexture).toBe(true);

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture!.viewDimension).toBe("2d-array");
        });

        it("should not set storageTextureAccess for non-storage textures", () => {
            const line = "var myTex : texture_2d<f32>;";
            processor.textureProcessor(line, true, {});

            const textureInfo = context.availableTextures["myTex"];
            expect(textureInfo).toBeDefined();
            expect(textureInfo.isStorageTexture).toBe(false);
            expect(textureInfo.storageTextureAccess).toBeUndefined();

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture).toBeUndefined();
            expect(layoutEntry.texture).toBeDefined();
        });

        it("should assign different bindings to multiple storage textures", () => {
            processor.textureProcessor("var texA : texture_storage_2d<rgba8unorm, write>;", true, {});
            processor.textureProcessor("var texB : texture_storage_2d<rgba8unorm, read>;", true, {});
            processor.textureProcessor("var texC : texture_storage_2d<r32float, read_write>;", true, {});

            expect(context.availableTextures["texA"].storageTextureAccess).toBe("write-only");
            expect(context.availableTextures["texB"].storageTextureAccess).toBe("read-only");
            expect(context.availableTextures["texC"].storageTextureAccess).toBe("read-write");

            // Each texture should have a unique binding
            const entryA = context.bindGroupLayoutEntries[0][0];
            const entryB = context.bindGroupLayoutEntries[0][1];
            const entryC = context.bindGroupLayoutEntries[0][2];

            expect(entryA.storageTexture!.access).toBe("write-only");
            expect(entryB.storageTexture!.access).toBe("read-only");
            expect(entryC.storageTexture!.access).toBe("read-write");

            expect(entryA.binding).not.toBe(entryB.binding);
            expect(entryB.binding).not.toBe(entryC.binding);
        });

        it("should set fragment visibility when isFragment is true", () => {
            processor.textureProcessor("var tex : texture_storage_2d<rgba8unorm, write>;", true, {});

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            // isFragment=true means isVertex is false, so Fragment visibility should be set
            expect(layoutEntry.visibility & 0x2).toBe(0x2); // GPUShaderStage.FRAGMENT = 0x2
        });

        it("should set vertex visibility when isFragment is false", () => {
            processor.textureProcessor("var tex : texture_storage_2d<rgba8unorm, read>;", false, {});

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            // isFragment=false means isVertex is true, so Vertex visibility should be set
            expect(layoutEntry.visibility & 0x1).toBe(0x1); // GPUShaderStage.VERTEX = 0x1
        });

        it("should inject @group and @binding attributes into the output", () => {
            const result = processor.textureProcessor("var outputTex : texture_storage_2d<rgba8unorm, write>;", true, {});

            expect(result).toContain("@group(");
            expect(result).toContain("@binding(");
        });

        it("should handle rgba32float format with read access", () => {
            const line = "var hdrTex : texture_storage_2d<rgba32float, read>;";
            processor.textureProcessor(line, true, {});

            const layoutEntry = context.bindGroupLayoutEntries[0][0];
            expect(layoutEntry.storageTexture!.access).toBe("read-only");
            expect(layoutEntry.storageTexture!.format).toBe("rgba32float");
        });
    });

    describe("cascaded shadow vertex include", () => {
        it("should use uniforms.view when the scene uniform buffer is not declared", () => {
            const shadowsVertex = readFileSync(new URL("../../../../src/ShadersWGSL/ShadersInclude/shadowsVertex.fx", import.meta.url), "utf8");

            expect(shadowsVertex).toContain("#ifdef SCENE_UBO");
            expect(shadowsVertex).toContain("vertexOutputs.vPositionFromCamera{X} = scene.view * worldPos;");
            expect(shadowsVertex).toContain("#else");
            expect(shadowsVertex).toContain("vertexOutputs.vPositionFromCamera{X} = uniforms.view * worldPos;");
        });
    });

    describe("integer fragData outputs (render-to-integer-texture)", () => {
        const vtx = "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0);\n}\n";

        it("defaults a fragData location to vec4<f32> (backward compatible)", () => {
            const frag = "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.fragData0 = vec4<f32>(1.0);\n}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<f32>");
            expect(fragmentCode).not.toContain("vec4<u32>");
        });

        it("emits vec4<u32> for a fragData location assigned a uint vector (RGBA_INTEGER target)", () => {
            const frag =
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  fragmentOutputs.fragData0 = vec4<u32>(1u, 2u, 3u, 4u);\n" +
                "  fragmentOutputs.fragData1 = vec4<f32>(0.5);\n" +
                "}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<u32>");
            expect(fragmentCode).toContain("@location(1) fragData1 : vec4<f32>");
        });

        it("emits vec4<i32> for a vec4i(...) assignment and vec4<u32> for vec4u(...)", () => {
            const frag =
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  fragmentOutputs.fragData0 = vec4i(1);\n" +
                "  fragmentOutputs.fragData1 = vec4u(2u);\n" +
                "}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<i32>");
            expect(fragmentCode).toContain("@location(1) fragData1 : vec4<u32>");
        });

        it("emits vec4<u32> when the fragData RHS is an identifier with a typed integer declaration", () => {
            const frag =
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  var computedUintColor : vec4<u32> = vec4<u32>(1u);\n" +
                "  fragmentOutputs.fragData0 = computedUintColor;\n" +
                "}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<u32>");
        });

        it("emits vec4<u32> when the fragData RHS is an identifier initialized from a uint constructor", () => {
            const frag =
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let packed = vec4<u32>(1u, 2u, 3u, 4u);\n" +
                "  fragmentOutputs.fragData0 = packed;\n" +
                "}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<u32>");
        });

        it("still defaults to vec4<f32> for a float identifier RHS", () => {
            const frag = "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" + "  let color = vec4<f32>(0.5);\n" + "  fragmentOutputs.fragData0 = color;\n" + "}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<f32>");
        });

        it("ignores a commented-out integer fragData write above the real float write", () => {
            // A stale commented-out `= vec4<u32>(...)` above a real float write must not flip the output to integer.
            const frag =
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  // fragmentOutputs.fragData0 = vec4<u32>(1u);\n" +
                "  /* fragmentOutputs.fragData0 = vec4<u32>(2u); */\n" +
                "  fragmentOutputs.fragData0 = vec4<f32>(1.0);\n" +
                "}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<f32>");
            // The retained comment still contains "vec4<u32>", so assert on the emitted struct declaration.
            expect(fragmentCode).not.toContain("fragData0 : vec4<u32>");
        });

        it("does not let a same-named integer local in a helper function flip a float fragData output", () => {
            // An integer `color` local in a helper must not resolve the type of main's float `color` RHS.
            const frag =
                "fn helper() -> vec4<u32> {\n  var color : vec4<u32> = vec4<u32>(1u);\n  return color;\n}\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let color = vec4<f32>(0.5);\n" +
                "  fragmentOutputs.fragData0 = color;\n" +
                "}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<f32>");
        });

        it("scopes to the exact entry point, not a `main`-prefixed helper declared before it", () => {
            // `fn mainHelper` must not be mistaken for the entry point (a substring boundary would start the scope at
            // index 0, swallowing the helper's integer `color` and flipping main's float output).
            const frag =
                "fn mainHelper() -> vec4<u32> {\n  var color : vec4<u32> = vec4<u32>(1u);\n  return color;\n}\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let color = vec4<f32>(0.5);\n" +
                "  fragmentOutputs.fragData0 = color;\n" +
                "}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<f32>");
        });

        it("does not let an integer local in a helper declared after main flip a float fragData output", () => {
            const frag =
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let color = vec4<f32>(0.5);\n" +
                "  fragmentOutputs.fragData0 = color;\n" +
                "}\n" +
                "fn helper() -> vec4<u32> {\n  var color : vec4<u32> = vec4<u32>(1u);\n  return color;\n}\n";
            const { fragmentCode } = processor.finalizeShaders(vtx, frag);
            expect(fragmentCode).toContain("@location(0) fragData0 : vec4<f32>");
        });
    });

    describe("vertex-forwarded vEyePosition workaround", () => {
        const sceneUbo =
            "struct Scene {\n  viewProjection : mat4x4<f32>,\n  view : mat4x4<f32>,\n  projection : mat4x4<f32>,\n  vEyePosition : vec4<f32>,\n};\n" +
            "var<uniform> scene : Scene;\n";
        const sceneVtx = sceneUbo + "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" + "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" + "}\n";
        const sceneFrag =
            sceneUbo +
            "fn computeReflection(pos : vec3f) -> vec3f {\n" +
            "  return normalize(scene.vEyePosition.xyz - pos);\n" +
            "}\n" +
            "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
            "  let dir = computeReflection(vec3f(0.0));\n" +
            "  let side = scene.vEyePosition.w;\n" +
            "  fragmentOutputs.color = vec4<f32>(dir, side);\n" +
            "}\n";

        it("leaves shaders unchanged when useVertexEyePosition is false (default)", () => {
            expect(processor.useVertexEyePosition).toBe(false);
            const { vertexCode, fragmentCode } = processor.finalizeShaders(sceneVtx, sceneFrag);
            expect(vertexCode).not.toContain("vEyePositionVertex_");
            expect(fragmentCode).toContain("scene.vEyePosition.xyz");
            expect(fragmentCode).toContain("scene.vEyePosition.w");
        });

        it("forwards scene.vEyePosition via flat varying in both main and helper functions", () => {
            processor.useVertexEyePosition = true;
            const { vertexCode, fragmentCode } = processor.finalizeShaders(sceneVtx, sceneFrag);
            expect(vertexCode).toContain("@location(0) @interpolate(flat) vEyePositionVertex_ : vec4<f32>,");
            expect(vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
            expect(fragmentCode).toContain("@location(0) @interpolate(flat) vEyePositionVertex_ : vec4<f32>,");
            expect(fragmentCode).toContain("normalize(fragmentInputs.vEyePositionVertex_.xyz - pos)");
            expect(fragmentCode).toContain("let side = fragmentInputs.vEyePositionVertex_.w;");
            expect(fragmentCode).not.toMatch(/scene\.vEyePosition\b/);
        });

        it("forwards real UBO reads while leaving member accesses on unrelated receivers intact", () => {
            processor.useVertexEyePosition = true;
            processor.uniformProcessor("uniform vEyePosition: vec4f;", true, {});
            const customFrag =
                sceneUbo +
                "struct InnerScene { vEyePosition : vec4<f32>, };\n" +
                "struct CustomState { scene : InnerScene, uniforms : InnerScene, };\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  var state : CustomState;\n" +
                "  let a = scene.vEyePosition;\n" +
                "  let b = state.scene.vEyePosition;\n" +
                "  let c = state . /* comment */ scene.vEyePosition;\n" +
                "  let d = uniforms.vEyePosition;\n" +
                "  let e = state.uniforms.vEyePosition;\n" +
                "  fragmentOutputs.color = a + b + c + d + e;\n" +
                "}\n";
            const { vertexCode, fragmentCode } = processor.finalizeShaders(sceneVtx, customFrag);
            expect(vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
            expect(vertexCode).toContain("vertexOutputs.vUniformEyePositionVertex_ = uniforms.vEyePosition;");
            expect(fragmentCode).toContain("let a = fragmentInputs.vEyePositionVertex_;");
            expect(fragmentCode).toContain("let b = state.scene.vEyePosition;");
            expect(fragmentCode).toContain("let c = state . /* comment */ scene.vEyePosition;");
            expect(fragmentCode).toContain("let d = fragmentInputs.vUniformEyePositionVertex_;");
            expect(fragmentCode).toContain("let e = state.uniforms.vEyePosition;");
            expect(fragmentCode).not.toContain("state.fragmentInputs");
        });

        it("does not forward when vEyePosition belongs to a different struct or is shadowed locally", () => {
            processor.useVertexEyePosition = true;
            const mismatchedVtx =
                "struct Other { vEyePosition : vec4<f32>, };\n" +
                "struct Scene { viewProjection : mat4x4<f32>, };\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const resMismatch = processor.finalizeShaders(mismatchedVtx, sceneFrag);
            expect(resMismatch.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resMismatch.vertexCode).not.toContain("scene.vEyePosition");
            expect(resMismatch.fragmentCode).toContain("scene.vEyePosition.xyz");

            const processor2 = new WebGPUShaderProcessorWGSL();
            const context2 = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            processor2.pureMode = true;
            processor2.useVertexEyePosition = true;
            processor2.initializeShaders(context2);
            const shadowedFrag =
                sceneUbo +
                "fn helper(scene : Scene) -> vec4<f32> { return scene.vEyePosition; }\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  fragmentOutputs.color = helper(scene);\n" +
                "}\n";
            const resShadow = processor2.finalizeShaders(sceneVtx, shadowedFrag);
            expect(resShadow.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resShadow.fragmentCode).toContain("return scene.vEyePosition;");
        });

        it("forwards uniforms.vEyePosition for leftover-UBO material shaders", () => {
            processor.useVertexEyePosition = true;
            processor.uniformProcessor("uniform vEyePosition: vec4f;", true, {});
            const matVtx = "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" + "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" + "}\n";
            const matFrag =
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let dir = normalize(uniforms.vEyePosition.xyz);\n" +
                "  fragmentOutputs.color = vec4<f32>(dir, 1.0);\n" +
                "}\n";
            const { vertexCode, fragmentCode } = processor.finalizeShaders(matVtx, matFrag);
            expect(vertexCode).toContain("@interpolate(flat) vUniformEyePositionVertex_ : vec4<f32>,");
            expect(vertexCode).toContain("vertexOutputs.vUniformEyePositionVertex_ = uniforms.vEyePosition;");
            expect(fragmentCode).toContain("normalize(fragmentInputs.vUniformEyePositionVertex_.xyz)");
            expect(fragmentCode).not.toMatch(/uniforms\.vEyePosition\b/);
        });

        it("preserves original UBO reads when inter-stage variable budget is exhausted", () => {
            // Default WebGPU limit is 16 inter-stage variables; FragmentInputs already includes @builtin(front_facing) (1 slot).
            // With 15 user varyings (locations 0..14), 15 + 1 = 16 slots are used, leaving 0 slots.
            processor.useVertexEyePosition = true;
            processor.uniformProcessor("uniform vEyePosition: vec4f;", true, {});
            for (let i = 0; i < 15; i++) {
                processor.varyingProcessor(`varying vCustom${i} : vec4<f32>;`, false, {});
            }
            const bothFrag =
                sceneUbo + "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" + "  fragmentOutputs.color = scene.vEyePosition + uniforms.vEyePosition;\n" + "}\n";
            const atLimit = processor.finalizeShaders(sceneVtx, bothFrag);
            expect(atLimit.vertexCode).not.toContain("vEyePositionVertex_");
            expect(atLimit.vertexCode).not.toContain("vUniformEyePositionVertex_");
            expect(atLimit.fragmentCode).toContain("scene.vEyePosition");
            expect(atLimit.fragmentCode).toContain("uniforms.vEyePosition");

            // With 14 user varyings (14 + 1 front_facing = 15), only 1 slot remains: scene.vEyePosition fits at location 14,
            // while uniforms.vEyePosition stays on the UBO rather than exceeding maxInterStageShaderVariables.
            const processorOneSlot = new WebGPUShaderProcessorWGSL();
            const contextOneSlot = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            processorOneSlot.pureMode = true;
            processorOneSlot.useVertexEyePosition = true;
            processorOneSlot.initializeShaders(contextOneSlot);
            processorOneSlot.uniformProcessor("uniform vEyePosition: vec4f;", true, {});
            for (let i = 0; i < 14; i++) {
                processorOneSlot.varyingProcessor(`varying vCustom${i} : vec4<f32>;`, false, {});
            }
            const oneSlot = processorOneSlot.finalizeShaders(sceneVtx, bothFrag);
            expect(oneSlot.vertexCode).toContain("@location(14) @interpolate(flat) vEyePositionVertex_ : vec4<f32>,");
            expect(oneSlot.vertexCode).not.toContain("vUniformEyePositionVertex_");
            expect(oneSlot.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_ + uniforms.vEyePosition");

            // With a higher device limit (e.g. 32), both varyings fit after 15 user varyings.
            const processorHighLimit = new WebGPUShaderProcessorWGSL();
            const contextHighLimit = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            processorHighLimit.pureMode = true;
            processorHighLimit.useVertexEyePosition = true;
            processorHighLimit.maxInterStageShaderVariables = 32;
            processorHighLimit.initializeShaders(contextHighLimit);
            processorHighLimit.uniformProcessor("uniform vEyePosition: vec4f;", true, {});
            for (let i = 0; i < 15; i++) {
                processorHighLimit.varyingProcessor(`varying vCustom${i} : vec4<f32>;`, false, {});
            }
            const highLimit = processorHighLimit.finalizeShaders(sceneVtx, bothFrag);
            expect(highLimit.vertexCode).toContain("@location(15) @interpolate(flat) vEyePositionVertex_ : vec4<f32>,");
            expect(highLimit.vertexCode).toContain("@location(16) @interpolate(flat) vUniformEyePositionVertex_ : vec4<f32>,");
            expect(highLimit.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_ + fragmentInputs.vUniformEyePositionVertex_");
        });

        it("skips forwarding when vEyePosition only appears in comments or when vertex lacks Scene UBO", () => {
            processor.useVertexEyePosition = true;
            const commentFrag =
                sceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  // scene.vEyePosition.xyz is only in a comment\n" +
                "  /* /* nested */ scene.vEyePosition.w */\n" +
                "  fragmentOutputs.color = vec4<f32>(1.0);\n" +
                "}\n";
            const res1 = processor.finalizeShaders(sceneVtx, commentFrag);
            expect(res1.vertexCode).not.toContain("vEyePositionVertex_");

            const processor2 = new WebGPUShaderProcessorWGSL();
            const context2 = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            processor2.pureMode = true;
            processor2.useVertexEyePosition = true;
            processor2.initializeShaders(context2);
            const noSceneVtx = "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" + "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" + "}\n";
            const res2 = processor2.finalizeShaders(noSceneVtx, sceneFrag);
            expect(res2.vertexCode).not.toContain("vEyePositionVertex_");
            expect(res2.fragmentCode).toContain("scene.vEyePosition.xyz");
        });

        it("preserves custom viewIndex vertex attributes without injecting @builtin(view_index) when disabled or enabled", () => {
            const customAttrVtx =
                sceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  let idx = vertexInputs.viewIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(idx, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const customAttrFrag =
                sceneUbo + "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" + "  fragmentOutputs.color = vec4<f32>(scene.vEyePosition.xyz, 1.0);\n" + "}\n";

            // Disabled workaround (default): custom `viewIndex` vertex attribute must NOT get a duplicate `@builtin(view_index)`.
            processor.useVertexEyePosition = false;
            processor.attributeProcessor("attribute viewIndex : f32;", {});
            const disabledRes = processor.finalizeShaders(customAttrVtx, customAttrFrag);
            expect(disabledRes.vertexCode).not.toContain("@builtin(view_index)");
            expect(disabledRes.vertexCode.match(/\bviewIndex\s*:/g)?.length).toBe(1);

            // Enabled workaround: still must NOT inject `@builtin(view_index)` or duplicate `viewIndex`.
            const procEnabled = new WebGPUShaderProcessorWGSL();
            const ctxEnabled = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            procEnabled.pureMode = true;
            procEnabled.useVertexEyePosition = true;
            procEnabled.initializeShaders(ctxEnabled);
            procEnabled.attributeProcessor("attribute viewIndex : f32;", {});
            const enabledRes = procEnabled.finalizeShaders(customAttrVtx, customAttrFrag);
            expect(enabledRes.vertexCode).not.toContain("@builtin(view_index)");
            expect(enabledRes.vertexCode.match(/\bviewIndex\s*:/g)?.length).toBe(1);
            expect(enabledRes.vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
        });

        it("skips forwarding on UBO layout mismatch between stages and preserves address-of expressions", () => {
            const makeProc = () => {
                const p = new WebGPUShaderProcessorWGSL();
                const c = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
                p.pureMode = true;
                p.useVertexEyePosition = true;
                p.initializeShaders(c);
                return p;
            };

            // 1. Different field offset (extra preceding field in vertex vs fragment).
            const offsetMismatchVtx =
                "struct Scene {\n  extraPad : vec4<f32>,\n  viewProjection : mat4x4<f32>,\n  view : mat4x4<f32>,\n  projection : mat4x4<f32>,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const resOffset = makeProc().finalizeShaders(offsetMismatchVtx, sceneFrag);
            expect(resOffset.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resOffset.fragmentCode).toContain("scene.vEyePosition.xyz");

            // 2. Different `@align(...)` on preceding/target field.
            const alignMismatchVtx =
                "struct Scene {\n  viewProjection : mat4x4<f32>,\n  view : mat4x4<f32>,\n  projection : mat4x4<f32>,\n  @align(32) vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const resAlign = makeProc().finalizeShaders(alignMismatchVtx, sceneFrag);
            expect(resAlign.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resAlign.fragmentCode).toContain("scene.vEyePosition.xyz");

            // 3. Address-of expressions (`&scene . vEyePosition`, `&(scene.vEyePosition)`) must NOT be rewritten.
            const addrOfFrag =
                sceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let a = &scene . vEyePosition;\n" +
                "  let b = &(scene.vEyePosition);\n" +
                "  fragmentOutputs.color = (*a) + (*b);\n" +
                "}\n";
            const resAddrOf = makeProc().finalizeShaders(sceneVtx, addrOfFrag);
            expect(resAddrOf.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resAddrOf.fragmentCode).toContain("&scene . vEyePosition");
            expect(resAddrOf.fragmentCode).toContain("&(scene.vEyePosition)");

            // 4. Logical AND (`&&`) is a value read, not address-of, and still forwards cleanly.
            const logicalAndFrag =
                sceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let ok = true && scene.vEyePosition.x > 0.0;\n" +
                "  fragmentOutputs.color = select(vec4<f32>(0.0), vec4<f32>(1.0), ok);\n" +
                "}\n";
            const resLogicalAnd = makeProc().finalizeShaders(sceneVtx, logicalAndFrag);
            expect(resLogicalAnd.vertexCode).toContain("vEyePositionVertex_");
            expect(resLogicalAnd.fragmentCode).toContain("true && fragmentInputs.vEyePositionVertex_.x > 0.0");
        });

        it("forwards multiview eye selection via vertexOutputs.vEyeLayer while preserving the explicit head's scene.vEyePosition.w", () => {
            const mvSceneUbo =
                "struct Scene {\n" +
                "  viewProjection : mat4x4<f32>,\n" +
                "  vEyePosition : vec4<f32>,\n" +
                "  vEyePositionL : vec4<f32>,\n" +
                "  vEyePositionR : vec4<f32>,\n" +
                "};\n" +
                "var<uniform> scene : Scene;\n";
            const instancedVtx =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";

            // 1. Swizzled `.xyz` select + standalone `scene.vEyePosition.w`: packs per-eye `.xyz` with the head's `.w` in 1 varying.
            const xyzSelectFrag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eyePos = select(scene.vEyePositionR.xyz, scene.vEyePositionL.xyz, fragmentInputs.vEyeLayer == 0u);\n" +
                "  fragmentOutputs.color = vec4<f32>(eyePos, scene.vEyePosition.w);\n" +
                "}\n";

            processor.useVertexEyePosition = true;
            processor.varyingProcessor("flat varying vEyeLayer : u32;", false, {});
            const packedRes = processor.finalizeShaders(instancedVtx, xyzSelectFrag);
            expect(packedRes.vertexCode).not.toContain("view_index");
            expect(packedRes.vertexCode).not.toContain("vEyePositionWVertex_");
            expect(packedRes.vertexCode).not.toContain("select(");
            expect(packedRes.vertexCode).toContain(
                "  if (vertexOutputs.vEyeLayer != 0u) {\n" +
                    "    vertexOutputs.vEyePositionVertex_ = scene.vEyePositionR;\n" +
                    "  } else {\n" +
                    "    vertexOutputs.vEyePositionVertex_ = scene.vEyePositionL;\n" +
                    "  }\n" +
                    "  vertexOutputs.vEyePositionVertex_.w = scene.vEyePosition.w;"
            );
            const writeLayerIdx = packedRes.vertexCode.indexOf("vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;");
            const writeEyeIdx = packedRes.vertexCode.indexOf("if (vertexOutputs.vEyeLayer != 0u)");
            const returnIdx = packedRes.vertexCode.indexOf("return vertexOutputs;");
            expect(writeEyeIdx).toBeGreaterThan(writeLayerIdx);
            expect(returnIdx).toBeGreaterThan(writeEyeIdx);
            expect(packedRes.fragmentCode).toContain("let eyePos = fragmentInputs.vEyePositionVertex_.xyz;");
            expect(packedRes.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_.w");
            expect(packedRes.fragmentCode).not.toMatch(/scene\.vEyePosition/);

            // 2. Trailing `.xyz` swizzle (`select(scene.vEyePositionL, scene.vEyePositionR, ...).xyz`) also packs into 1 varying.
            const trailingProc = new WebGPUShaderProcessorWGSL();
            const trailingCtx = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            trailingProc.pureMode = true;
            trailingProc.useVertexEyePosition = true;
            trailingProc.initializeShaders(trailingCtx);
            trailingProc.varyingProcessor("flat varying vEyeLayer : u32;", false, {});
            const trailingFrag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eyePos = select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u).xyz;\n" +
                "  fragmentOutputs.color = vec4<f32>(eyePos, scene.vEyePosition.w);\n" +
                "}\n";
            const trailingRes = trailingProc.finalizeShaders(instancedVtx, trailingFrag);
            expect(trailingRes.vertexCode).not.toContain("select(");
            expect(trailingRes.vertexCode).toContain(
                "  if (vertexOutputs.vEyeLayer != 0u) {\n" +
                    "    vertexOutputs.vEyePositionVertex_ = scene.vEyePositionR;\n" +
                    "  } else {\n" +
                    "    vertexOutputs.vEyePositionVertex_ = scene.vEyePositionL;\n" +
                    "  }\n" +
                    "  vertexOutputs.vEyePositionVertex_.w = scene.vEyePosition.w;"
            );
            expect(trailingRes.fragmentCode).not.toMatch(/scene\.vEyePosition/);

            // 3. Full-vec4 `select(...)` + standalone `scene.vEyePosition.w`: preserves right-eye `.w` on `select` and forwards
            //    the head's `.w` in a separate flat scalar varying `vEyePositionWVertex_` (never aliasing an eye's `.w`).
            const fullProc = new WebGPUShaderProcessorWGSL();
            const fullCtx = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            fullProc.pureMode = true;
            fullProc.useVertexEyePosition = true;
            fullProc.initializeShaders(fullCtx);
            fullProc.varyingProcessor("flat varying vEyeLayer : u32;", false, {});
            const fullVec4Frag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eye = select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u);\n" +
                "  fragmentOutputs.color = vec4<f32>(eye.xy, eye.w, scene.vEyePosition.w);\n" +
                "}\n";
            const fullRes = fullProc.finalizeShaders(instancedVtx, fullVec4Frag);
            expect(fullRes.vertexCode).not.toContain("select(");
            expect(fullRes.vertexCode).toContain(
                "  if (vertexOutputs.vEyeLayer != 0u) {\n" +
                    "    vertexOutputs.vEyePositionVertex_ = scene.vEyePositionR;\n" +
                    "  } else {\n" +
                    "    vertexOutputs.vEyePositionVertex_ = scene.vEyePositionL;\n" +
                    "  }"
            );
            expect(fullRes.vertexCode).toContain("@interpolate(flat) vEyePositionWVertex_ : f32,");
            expect(fullRes.vertexCode).toContain("vertexOutputs.vEyePositionWVertex_ = scene.vEyePosition.w;");
            expect(fullRes.fragmentCode).toContain("let eye = fragmentInputs.vEyePositionVertex_;");
            expect(fullRes.fragmentCode).toContain("fragmentInputs.vEyePositionWVertex_");
            expect(fullRes.fragmentCode).not.toMatch(/scene\.vEyePosition/);

            // 4. Full-vec4 `select(...)` + standalone `scene.vEyePosition.w` when only 1 inter-stage slot remains:
            //    forwards `select(...)` and leaves standalone `scene.vEyePosition.w` intact rather than corrupting right-eye `.w`.
            const tightProc = new WebGPUShaderProcessorWGSL();
            const tightCtx = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            tightProc.pureMode = true;
            tightProc.useVertexEyePosition = true;
            tightProc.initializeShaders(tightCtx);
            tightProc.varyingProcessor("flat varying vEyeLayer : u32;", false, {});
            for (let i = 0; i < 13; i++) {
                tightProc.varyingProcessor(`varying vCustom${i} : vec4<f32>;`, false, {});
            }
            const tightRes = tightProc.finalizeShaders(instancedVtx, fullVec4Frag);
            expect(tightRes.vertexCode).toContain("vEyePositionVertex_");
            expect(tightRes.vertexCode).not.toContain("vEyePositionWVertex_");
            expect(tightRes.fragmentCode).toContain("let eye = fragmentInputs.vEyePositionVertex_;");
            expect(tightRes.fragmentCode).toContain("scene.vEyePosition.w");
        });

        it("doesn't take the head's position for an eye's in a multiview select", () => {
            const mvSceneUbo =
                "struct Scene {\n" +
                "  viewProjection : mat4x4<f32>,\n" +
                "  vEyePosition : vec4<f32>,\n" +
                "  vEyePositionL : vec4<f32>,\n" +
                "  vEyePositionR : vec4<f32>,\n" +
                "};\n" +
                "var<uniform> scene : Scene;\n";
            const vertex =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            // the head and the right eye: not an eye selection, so it keeps both reads
            const fragment =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  fragmentOutputs.color = select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u);\n" +
                "}\n";
            processor.useVertexEyePosition = true;
            processor.varyingProcessor("flat varying vEyeLayer: u32;", false, {});
            const result = processor.finalizeShaders(vertex, fragment);
            expect(result.fragmentCode).toContain("select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");
            expect(result.vertexCode).not.toContain("vEyePositionVertex_");
        });

        it("preserves fragment multiview select untouched when vertex-side multiview checks fail or fragment has non-select vEyePositionR reads", () => {
            const mvSceneUbo =
                "struct Scene {\n" +
                "  viewProjection : mat4x4<f32>,\n" +
                "  vEyePosition : vec4<f32>,\n" +
                "  vEyePositionL : vec4<f32>,\n" +
                "  vEyePositionR : vec4<f32>,\n" +
                "};\n" +
                "var<uniform> scene : Scene;\n";
            const mvFrag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eyePos = select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u).xyz;\n" +
                "  fragmentOutputs.color = vec4<f32>(eyePos, 1.0);\n" +
                "}\n";

            // 1. Vertex lacks the eyes' positions in its Scene struct -> must NOT rewrite select to one eye only.
            const makeProcessor = () => {
                const p = new WebGPUShaderProcessorWGSL();
                const c = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
                p.pureMode = true;
                p.useVertexEyePosition = true;
                p.initializeShaders(c);
                p.varyingProcessor("flat varying vEyeLayer : u32;", false, {});
                return p;
            };

            const resNoRight = makeProcessor().finalizeShaders(sceneVtx, mvFrag);
            expect(resNoRight.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resNoRight.fragmentCode).toContain("select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");

            // 2. Vertex has vEyePositionR but never writes vertexOutputs.vEyeLayer -> must NOT rewrite select.
            const vtxNoLayerWrite = mvSceneUbo + "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const resNoLayerWrite = makeProcessor().finalizeShaders(vtxNoLayerWrite, mvFrag);
            expect(resNoLayerWrite.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resNoLayerWrite.fragmentCode).toContain("select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");

            // 3. Vertex has an early return -> must NOT inject end-of-main select (for any eye-layer source).
            const vtxEarlyReturn =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  if (vertexInputs.instanceIndex == 0u) { return vertexOutputs; }\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const resEarlyReturn = makeProcessor().finalizeShaders(vtxEarlyReturn, mvFrag);
            expect(resEarlyReturn.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resEarlyReturn.fragmentCode).toContain("select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");

            // 4. Fragment reads scene.vEyePositionR directly outside select(...) -> must leave shader untouched.
            const mvVtx =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const customRightFrag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let a = select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u);\n" +
                "  let b = scene.vEyePositionR;\n" +
                "  fragmentOutputs.color = a + b;\n" +
                "}\n";
            const resCustomRight = makeProcessor().finalizeShaders(mvVtx, customRightFrag);
            expect(resCustomRight.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resCustomRight.fragmentCode).toContain("select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");
            expect(resCustomRight.fragmentCode).toContain("let b = scene.vEyePositionR;");

            // 5. Multiview vertex whose fragment reads ONLY scene.vEyePosition (same offset) keeps the exact head's value.
            const singleEyeFragMatchingMvUbo =
                "struct Scene {\n  viewProjection : mat4x4<f32>,\n  vEyePosition : vec4<f32>,\n};\nvar<uniform> scene : Scene;\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const resSingleInMv = makeProcessor().finalizeShaders(mvVtx, singleEyeFragMatchingMvUbo);
            expect(resSingleInMv.vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
            expect(resSingleInMv.vertexCode).not.toContain("scene.vEyePositionR");

            // 6. Fragment-side shadowing of `select` must still skip forwarding because fragment `select(...)` may not be the builtin.
            const fragShadowSelectFn =
                mvSceneUbo +
                "fn select(a : vec4<f32>, b : vec4<f32>, c : bool) -> vec4<f32> { return a; }\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eyePos = select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u).xyz;\n" +
                "  fragmentOutputs.color = vec4<f32>(eyePos, 1.0);\n" +
                "}\n";
            const resFragShadowSelect = makeProcessor().finalizeShaders(mvVtx, fragShadowSelectFn);
            expect(resFragShadowSelect.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resFragShadowSelect.fragmentCode).toContain("select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");

            // 7. Vertex-side `select` bindings (closed-block local, main-scope local, and module-level fn) cannot interfere
            //    with stereo forwarding because vertex selection emits `if/else` instead of calling `select`.
            const vtxClosedBlockSelect =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  var x = 0.0;\n" +
                "  {\n" +
                "    let select = 1.0;\n" +
                "    x = select;\n" +
                "  }\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(x, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const resClosedBlockSelect = makeProcessor().finalizeShaders(vtxClosedBlockSelect, mvFrag);
            expect(resClosedBlockSelect.vertexCode).toContain("if (vertexOutputs.vEyeLayer != 0u)");
            expect(resClosedBlockSelect.vertexCode).not.toContain("select(");
            expect(resClosedBlockSelect.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_.xyz");
            expect(resClosedBlockSelect.fragmentCode).not.toMatch(/scene\.vEyePosition/);

            const vtxShadowSelectLocal =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  let select = 1.0;\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(select, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const mvPackedFragWithW =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eyePos = select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u).xyz;\n" +
                "  fragmentOutputs.color = vec4<f32>(eyePos, scene.vEyePosition.w);\n" +
                "}\n";
            const resShadowSelectLocal = makeProcessor().finalizeShaders(vtxShadowSelectLocal, mvPackedFragWithW);
            expect(resShadowSelectLocal.vertexCode).toContain("if (vertexOutputs.vEyeLayer != 0u)");
            expect(resShadowSelectLocal.vertexCode).toContain("vertexOutputs.vEyePositionVertex_.w = scene.vEyePosition.w;");
            expect(resShadowSelectLocal.vertexCode).not.toContain("select(");
            expect(resShadowSelectLocal.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_.xyz");
            expect(resShadowSelectLocal.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_.w");
            expect(resShadowSelectLocal.fragmentCode).not.toMatch(/scene\.vEyePosition/);

            const vtxShadowSelectFn =
                mvSceneUbo +
                "fn select(a : vec4<f32>, b : vec4<f32>, c : bool) -> vec4<f32> { return a; }\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const resShadowSelectFn = makeProcessor().finalizeShaders(vtxShadowSelectFn, mvFrag);
            expect(resShadowSelectFn.vertexCode).toContain("if (vertexOutputs.vEyeLayer != 0u)");
            expect(resShadowSelectFn.vertexCode).not.toContain("select(scene.vEyePosition");
            expect(resShadowSelectFn.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_.xyz");
            expect(resShadowSelectFn.fragmentCode).not.toMatch(/scene\.vEyePosition/);
        });

        it("handles Object.prototype-named structs, reused nested structs, and shadowed predeclared WGSL type names", () => {
            const makeProc = () => {
                const p = new WebGPUShaderProcessorWGSL();
                const c = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
                p.pureMode = true;
                p.useVertexEyePosition = true;
                p.initializeShaders(c);
                return p;
            };

            // 1. Struct types named after Object.prototype properties (`toString`, `constructor`, `valueOf`) before `vEyePosition`
            //    must not collide with inherited properties in the alias lookup table and must forward cleanly.
            for (const structName of ["toString", "constructor", "valueOf"]) {
                const protoUbo =
                    `struct ${structName} {\n  pad : vec4<f32>,\n};\n` +
                    `struct Scene {\n  header : ${structName},\n  vEyePosition : vec4<f32>,\n};\n` +
                    "var<uniform> scene : Scene;\n";
                const vtx = protoUbo + "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
                const frag = protoUbo + "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
                const res = makeProc().finalizeShaders(vtx, frag);
                expect(res.vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
                expect(res.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_");
                expect(res.fragmentCode).not.toMatch(/scene\.vEyePosition\b/);
            }

            // 2. Reusing the same nested struct type multiple times before `vEyePosition` (directly and inside another nested struct)
            //    must NOT be misclassified as recursion.
            const reusedNestedUbo =
                "struct Block {\n  a : vec4<f32>,\n  b : mat4x4f,\n};\n" +
                "struct Outer {\n  left : Block,\n  right : Block,\n};\n" +
                "struct Scene {\n  p : Block,\n  q : Block,\n  o : Outer,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n";
            const reusedVtx = reusedNestedUbo + "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const reusedFrag = reusedNestedUbo + "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const resReused = makeProc().finalizeShaders(reusedVtx, reusedFrag);
            expect(resReused.vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
            expect(resReused.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_");
            expect(resReused.fragmentCode).not.toMatch(/scene\.vEyePosition\b/);

            // 3. Malformed cyclic struct declarations must still terminate safely and skip forwarding.
            const cyclicUbo = "struct Loop {\n  selfRef : Loop,\n};\nstruct Scene {\n  loop : Loop,\n  vEyePosition : vec4<f32>,\n};\nvar<uniform> scene : Scene;\n";
            const cyclicVtx = cyclicUbo + "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const cyclicFrag = cyclicUbo + "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const resCyclic = makeProc().finalizeShaders(cyclicVtx, cyclicFrag);
            expect(resCyclic.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resCyclic.fragmentCode).toContain("scene.vEyePosition");

            // 4. Stage-local `alias` or `struct` shadowing a predeclared WGSL type name (e.g. `alias mat4x4f = mat2x2<f32>`)
            //    must skip forwarding rather than assuming the predeclared layout.
            const aliasShadowVtx =
                "alias mat4x4f = mat2x2<f32>;\n" +
                "struct Scene {\n  viewProjection : mat4x4f,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const unshadowedFrag =
                "struct Scene {\n  viewProjection : mat4x4<f32>,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const resAliasShadow = makeProc().finalizeShaders(aliasShadowVtx, unshadowedFrag);
            expect(resAliasShadow.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resAliasShadow.fragmentCode).toContain("scene.vEyePosition");

            const structShadowFrag =
                "struct vec4f {\n  x : f32,\n};\n" +
                "struct Scene {\n  pad : vec4f,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const unshadowedVtx =
                "struct Scene {\n  pad : vec4<f32>,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const resStructShadow = makeProc().finalizeShaders(unshadowedVtx, structShadowFrag);
            expect(resStructShadow.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resStructShadow.fragmentCode).toContain("scene.vEyePosition");

            // 4b. Referenced shadowed predeclared types inside an array element, nested struct, or target field must still skip.
            const arrayAliasShadowVtx =
                "alias mat4x4f = mat2x2<f32>;\n" +
                "struct Scene {\n  mats : array<mat4x4f, 2>,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const arrayUnshadowedFrag =
                "struct Scene {\n  mats : array<mat4x4<f32>, 2>,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const resArrayAliasShadow = makeProc().finalizeShaders(arrayAliasShadowVtx, arrayUnshadowedFrag);
            expect(resArrayAliasShadow.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resArrayAliasShadow.fragmentCode).toContain("scene.vEyePosition");

            const nestedAliasShadowVtx =
                "alias mat4x4f = mat2x2<f32>;\n" +
                "struct Block {\n  m : mat4x4f,\n};\n" +
                "struct Scene {\n  block : Block,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const nestedUnshadowedFrag =
                "struct Block {\n  m : mat4x4<f32>,\n};\n" +
                "struct Scene {\n  block : Block,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const resNestedAliasShadow = makeProc().finalizeShaders(nestedAliasShadowVtx, nestedUnshadowedFrag);
            expect(resNestedAliasShadow.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resNestedAliasShadow.fragmentCode).toContain("scene.vEyePosition");

            const targetAliasShadowVtx =
                "alias vec4f = vec2<f32>;\n" +
                "struct Scene {\n  viewProjection : mat4x4<f32>,\n  vEyePosition : vec4f,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const resTargetAliasShadow = makeProc().finalizeShaders(targetAliasShadowVtx, unshadowedFrag);
            expect(resTargetAliasShadow.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resTargetAliasShadow.fragmentCode).toContain("scene.vEyePosition");

            const scalarAliasShadowVtx =
                "alias f32 = i32;\n" +
                "struct Scene {\n  viewProjection : mat4x4<f32>,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const resScalarAliasShadow = makeProc().finalizeShaders(scalarAliasShadowVtx, unshadowedFrag);
            expect(resScalarAliasShadow.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resScalarAliasShadow.fragmentCode).toContain("scene.vEyePosition");

            // 5. Unrelated / unused shadowed predeclared type aliases or structs (not referenced in the compared layout)
            //    must NOT disable forwarding.
            const unusedAliasVtx =
                "alias mat4x4f = mat2x2<f32>;\n" +
                "struct UnusedHelper {\n  m : mat4x4f,\n};\n" +
                "struct Scene {\n  viewProjection : mat4x4<f32>,\n  vEyePosition : vec4<f32>,\n  afterEye : mat4x4f,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const resUnusedAlias = makeProc().finalizeShaders(unusedAliasVtx, unshadowedFrag);
            expect(resUnusedAlias.vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
            expect(resUnusedAlias.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_");
            expect(resUnusedAlias.fragmentCode).not.toMatch(/scene\.vEyePosition\b/);

            // Fragment using the unshadowed predeclared `mat4x4f` still matches vertex's `mat4x4<f32>` despite vertex's unused `alias mat4x4f`.
            const fragUsingPredeclaredMat4x4f =
                "struct Scene {\n  viewProjection : mat4x4f,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const resCrossStageUnusedAlias = makeProc().finalizeShaders(unusedAliasVtx, fragUsingPredeclaredMat4x4f);
            expect(resCrossStageUnusedAlias.vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
            expect(resCrossStageUnusedAlias.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_");
            expect(resCrossStageUnusedAlias.fragmentCode).not.toMatch(/scene\.vEyePosition\b/);

            const unusedStructShadowFrag =
                "struct vec4f {\n  x : f32,\n};\n" +
                "struct Scene {\n  pad : vec4<f32>,\n  vEyePosition : vec4<f32>,\n};\n" +
                "var<uniform> scene : Scene;\n" +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = scene.vEyePosition;\n}\n";
            const resUnusedStructShadow = makeProc().finalizeShaders(unshadowedVtx, unusedStructShadowFrag);
            expect(resUnusedStructShadow.vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
            expect(resUnusedStructShadow.fragmentCode).toContain("fragmentInputs.vEyePositionVertex_");
            expect(resUnusedStructShadow.fragmentCode).not.toMatch(/scene\.vEyePosition\b/);
        });

        it("detects Qualcomm Adreno 5xx numeric SKUs and family identifiers without matching newer Adreno or other vendors", () => {
            // Privacy-sanitized Chromium WebGPU adapter.info on Quest 1 (Adreno 540): architecture only, blank description/device.
            expect(ShouldUseVertexEyePosition({ vendor: "qualcomm", architecture: "adreno-5xx", description: "", device: "" })).toBe(true);
            expect(ShouldUseVertexEyePosition({ architecture: "adreno 5xx" })).toBe(true);
            // Unredacted / native adapter.info with numeric SKU.
            expect(ShouldUseVertexEyePosition({ vendor: "qualcomm", description: "Adreno (TM) 540", architecture: "", device: "" })).toBe(true);
            expect(ShouldUseVertexEyePosition({ architecture: "adreno-530" })).toBe(true);
            expect(ShouldUseVertexEyePosition({ device: "Adreno 512" })).toBe(true);
            // Non-5xx / other vendors must not match.
            expect(ShouldUseVertexEyePosition({ vendor: "qualcomm", architecture: "adreno-6xx", description: "", device: "" })).toBe(false);
            expect(ShouldUseVertexEyePosition({ vendor: "qualcomm", description: "Adreno (TM) 740" })).toBe(false);
            expect(ShouldUseVertexEyePosition({ vendor: "qualcomm", description: "Adreno (TM) 650" })).toBe(false);
            expect(ShouldUseVertexEyePosition({ vendor: "qualcomm", description: "Adreno 1540" })).toBe(false);
            expect(ShouldUseVertexEyePosition({ vendor: "qualcomm", description: "Adreno 5400" })).toBe(false);
            expect(ShouldUseVertexEyePosition({ vendor: "apple", architecture: "metal-3" })).toBe(false);
            expect(ShouldUseVertexEyePosition({ vendor: "arm", description: "Mali-G52 MC2" })).toBe(false);
            expect(ShouldUseVertexEyePosition(undefined)).toBe(false);
        });

        it("snapshots useVertexEyePosition at engine construction across initAsync and device recovery", async () => {
            const descriptor = Object.getOwnPropertyDescriptor(WebGPUEngine.prototype, "useVertexEyePosition");
            expect(descriptor?.get).toBeTypeOf("function");
            expect(descriptor?.set).toBeUndefined();

            const prevNavigator = globalThis.navigator;
            const adapterInfo = { vendor: "apple", architecture: "metal-3", description: "", device: "" };
            const fakeDevice = {
                features: new Set<string>(),
                limits: { maxInterStageShaderVariables: 16 },
                lost: new Promise(() => {}),
                addEventListener: () => {},
            };
            const fakeAdapter = {
                features: new Set<string>(),
                limits: { maxInterStageShaderVariables: 16 },
                info: adapterInfo,
                requestDevice: async () => fakeDevice,
            };
            Object.defineProperty(globalThis, "navigator", {
                configurable: true,
                value: {
                    userAgent: "",
                    gpu: {
                        getPreferredCanvasFormat: () => "bgra8unorm",
                        requestAdapter: async () => fakeAdapter,
                    },
                },
            });

            try {
                const fakeCanvas = {
                    width: 64,
                    height: 64,
                    addEventListener: () => {},
                    removeEventListener: () => {},
                    getContext: () => null,
                } as unknown as HTMLCanvasElement;

                const callerOptions: { useVertexEyePosition?: boolean } = { useVertexEyePosition: true };
                const engine = new WebGPUEngine(fakeCanvas, callerOptions);
                expect(engine.useVertexEyePosition).toBe(true);

                // Mutate caller-owned options BEFORE initAsync: the engine must retain its creation-time choice.
                callerOptions.useVertexEyePosition = false;
                try {
                    await engine.initAsync();
                } catch {
                    // Mocked canvas/device stops after adapter + useVertexEyePosition initialization.
                }
                expect(engine.useVertexEyePosition).toBe(true);

                // Mutate caller-owned options again and rerun initAsync (simulating device-lost recovery).
                callerOptions.useVertexEyePosition = undefined;
                try {
                    await engine.initAsync();
                } catch {
                    // Mocked canvas/device stops after adapter + useVertexEyePosition initialization.
                }
                expect(engine.useVertexEyePosition).toBe(true);

                // Explicit `false` also stays pinned even on an Adreno 540 adapter after mutating caller options.
                adapterInfo.vendor = "qualcomm";
                adapterInfo.architecture = "adreno-5xx";
                const optOutOptions: { useVertexEyePosition?: boolean } = { useVertexEyePosition: false };
                const optOutEngine = new WebGPUEngine(fakeCanvas, optOutOptions);
                optOutOptions.useVertexEyePosition = true;
                try {
                    await optOutEngine.initAsync();
                } catch {
                    // Mocked canvas/device stops after adapter + useVertexEyePosition initialization.
                }
                expect(optOutEngine.useVertexEyePosition).toBe(false);
            } finally {
                Object.defineProperty(globalThis, "navigator", {
                    configurable: true,
                    value: prevNavigator,
                });
            }
        });
    });
});
