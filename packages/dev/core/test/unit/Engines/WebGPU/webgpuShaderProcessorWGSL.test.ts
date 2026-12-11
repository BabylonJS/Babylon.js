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
                processor.varyingProcessor(`varying vCustom${i} : vec4<f32>;`, false, {}, undefined);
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
                processorOneSlot.varyingProcessor(`varying vCustom${i} : vec4<f32>;`, false, {}, undefined);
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
                processorHighLimit.varyingProcessor(`varying vCustom${i} : vec4<f32>;`, false, {}, undefined);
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

        it("forwards multiview view_index eye selection with declared @builtin(view_index) and supports non-float attributes", () => {
            const mvSceneUbo =
                "struct Scene {\n" +
                "  viewProjection : mat4x4<f32>,\n" +
                "  viewProjectionR : mat4x4<f32>,\n" +
                "  view : mat4x4<f32>,\n" +
                "  projection : mat4x4<f32>,\n" +
                "  vEyePosition : vec4<f32>,\n" +
                "  vEyePositionR : vec4<f32>,\n" +
                "};\n" +
                "var<uniform> scene : Scene;\n";
            const mvVtx =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.viewIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const mvFrag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eyePos = select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u).xyz;\n" +
                "  let side = scene.vEyePosition.w;\n" +
                "  fragmentOutputs.color = vec4<f32>(eyePos, side);\n" +
                "}\n";

            processor.useVertexEyePosition = true;
            processor.varyingProcessor("flat varying vEyeLayer : u32;", false, {}, undefined);
            const { vertexCode, fragmentCode } = processor.finalizeShaders(mvVtx, mvFrag);
            expect(vertexCode).toMatch(/struct VertexInputs \{[^}]*@builtin\(view_index\) viewIndex : u32,/);
            expect(vertexCode).toContain("@location(1) @interpolate(flat) vEyePositionVertex_ : vec4<f32>,");
            expect(vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = select(scene.vEyePosition, scene.vEyePositionR, vertexInputs.viewIndex != 0u);");
            expect(fragmentCode).toContain("@location(1) @interpolate(flat) vEyePositionVertex_ : vec4<f32>,");
            expect(fragmentCode).toContain("let eyePos = fragmentInputs.vEyePositionVertex_.xyz;");
            expect(fragmentCode).toContain("let side = fragmentInputs.vEyePositionVertex_.w;");
            expect(fragmentCode).not.toMatch(/scene\.vEyePosition/);

            // Non-float vertex buffer conversion copies viewIndex into VertexInputs_ before forwarding.
            const procInt = new WebGPUShaderProcessorWGSL();
            const ctxInt = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
            ctxInt.vertexBufferKindToNumberOfComponents = { position: 3 };
            procInt.pureMode = true;
            procInt.useVertexEyePosition = true;
            procInt.initializeShaders(ctxInt);
            procInt.attributeProcessor("attribute position : vec3<f32>;", {}, undefined);
            procInt.varyingProcessor("flat varying vEyeLayer : u32;", false, {}, undefined);
            const intRes = procInt.finalizeShaders(mvVtx, mvFrag);
            expect(intRes.vertexCode).toMatch(/struct VertexInputs \{[^}]*@builtin\(view_index\) viewIndex : u32,/);
            expect(intRes.vertexCode).toMatch(/struct VertexInputs_ \{[^}]*viewIndex : u32,/);
            const copyIdx = intRes.vertexCode.indexOf("vertexInputs.viewIndex = vertexInputs_.viewIndex;");
            const fwdIdx = intRes.vertexCode.indexOf("vertexOutputs.vEyePositionVertex_ = select(scene.vEyePosition, scene.vEyePositionR, vertexInputs.viewIndex != 0u);");
            expect(copyIdx).toBeGreaterThan(-1);
            expect(fwdIdx).toBeGreaterThan(copyIdx);
        });

        it("forwards instanced-stereo multiview eye selection via vertexOutputs.vEyeLayer without requiring view_index", () => {
            const mvSceneUbo =
                "struct Scene {\n" +
                "  viewProjection : mat4x4<f32>,\n" +
                "  vEyePosition : vec4<f32>,\n" +
                "  vEyePositionR : vec4<f32>,\n" +
                "};\n" +
                "var<uniform> scene : Scene;\n";
            const instancedVtx =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const mvFrag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eyePos = select(scene.vEyePositionR.xyz, scene.vEyePosition.xyz, fragmentInputs.vEyeLayer == 0u);\n" +
                "  fragmentOutputs.color = vec4<f32>(eyePos, scene.vEyePosition.w);\n" +
                "}\n";

            processor.useVertexEyePosition = true;
            processor.varyingProcessor("flat varying vEyeLayer : u32;", false, {}, undefined);
            const { vertexCode, fragmentCode } = processor.finalizeShaders(instancedVtx, mvFrag);
            expect(vertexCode).not.toContain("view_index");
            expect(vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = select(scene.vEyePosition, scene.vEyePositionR, vertexOutputs.vEyeLayer != 0u);");
            const writeLayerIdx = vertexCode.indexOf("vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;");
            const writeEyeIdx = vertexCode.indexOf("vertexOutputs.vEyePositionVertex_ = select(scene.vEyePosition, scene.vEyePositionR, vertexOutputs.vEyeLayer != 0u);");
            const returnIdx = vertexCode.indexOf("return vertexOutputs;");
            expect(writeEyeIdx).toBeGreaterThan(writeLayerIdx);
            expect(returnIdx).toBeGreaterThan(writeEyeIdx);
            expect(fragmentCode).toContain("let eyePos = fragmentInputs.vEyePositionVertex_.xyz;");
            expect(fragmentCode).toContain("fragmentInputs.vEyePositionVertex_.w");
            expect(fragmentCode).not.toMatch(/scene\.vEyePosition/);
        });

        it("preserves fragment multiview select untouched when vertex-side multiview checks fail or fragment has non-select vEyePositionR reads", () => {
            const mvSceneUbo =
                "struct Scene {\n" +
                "  viewProjection : mat4x4<f32>,\n" +
                "  vEyePosition : vec4<f32>,\n" +
                "  vEyePositionR : vec4<f32>,\n" +
                "};\n" +
                "var<uniform> scene : Scene;\n";
            const mvFrag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let eyePos = select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u).xyz;\n" +
                "  fragmentOutputs.color = vec4<f32>(eyePos, 1.0);\n" +
                "}\n";

            // 1. Vertex lacks vEyePositionR in its Scene struct -> must NOT rewrite select to left-eye-only.
            const makeProcessor = () => {
                const p = new WebGPUShaderProcessorWGSL();
                const c = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL, true);
                p.pureMode = true;
                p.useVertexEyePosition = true;
                p.initializeShaders(c);
                p.varyingProcessor("flat varying vEyeLayer : u32;", false, {}, undefined);
                return p;
            };

            const resNoRight = makeProcessor().finalizeShaders(sceneVtx, mvFrag);
            expect(resNoRight.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resNoRight.fragmentCode).toContain("select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");

            // 2. Vertex has vEyePositionR but never writes vertexOutputs.vEyeLayer -> must NOT rewrite select.
            const vtxNoLayerWrite = mvSceneUbo + "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n}\n";
            const resNoLayerWrite = makeProcessor().finalizeShaders(vtxNoLayerWrite, mvFrag);
            expect(resNoLayerWrite.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resNoLayerWrite.fragmentCode).toContain("select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");

            // 3. Vertex uses non-viewIndex vEyeLayer with an early return -> must NOT inject end-of-main select.
            const vtxEarlyReturn =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.instanceIndex;\n" +
                "  if (vertexInputs.instanceIndex == 0u) { return vertexOutputs; }\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const resEarlyReturn = makeProcessor().finalizeShaders(vtxEarlyReturn, mvFrag);
            expect(resEarlyReturn.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resEarlyReturn.fragmentCode).toContain("select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");

            // 4. Fragment reads scene.vEyePositionR directly outside select(...) -> must leave shader untouched.
            const mvVtx =
                mvSceneUbo +
                "@vertex\nfn main(input : VertexInputs) -> FragmentInputs {\n" +
                "  vertexOutputs.vEyeLayer = vertexInputs.viewIndex;\n" +
                "  vertexOutputs.position = vec4<f32>(0.0, 0.0, 0.0, 1.0);\n" +
                "}\n";
            const customRightFrag =
                mvSceneUbo +
                "@fragment\nfn main(input : FragmentInputs) -> FragmentOutputs {\n" +
                "  let a = select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u);\n" +
                "  let b = scene.vEyePositionR;\n" +
                "  fragmentOutputs.color = a + b;\n" +
                "}\n";
            const resCustomRight = makeProcessor().finalizeShaders(mvVtx, customRightFrag);
            expect(resCustomRight.vertexCode).not.toContain("vEyePositionVertex_");
            expect(resCustomRight.fragmentCode).toContain("select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)");
            expect(resCustomRight.fragmentCode).toContain("let b = scene.vEyePositionR;");

            // 5. Multiview vertex whose fragment reads ONLY scene.vEyePosition (single-eye read) keeps exact left-eye value.
            const resSingleInMv = makeProcessor().finalizeShaders(mvVtx, sceneFrag);
            expect(resSingleInMv.vertexCode).toContain("vertexOutputs.vEyePositionVertex_ = scene.vEyePosition;");
            expect(resSingleInMv.vertexCode).not.toContain("select(scene.vEyePosition, scene.vEyePositionR");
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

        it("exposes useVertexEyePosition on WebGPUEngine as a read-only creation-time setting", () => {
            const descriptor = Object.getOwnPropertyDescriptor(WebGPUEngine.prototype, "useVertexEyePosition");
            expect(descriptor?.get).toBeTypeOf("function");
            expect(descriptor?.set).toBeUndefined();
        });
    });
});
