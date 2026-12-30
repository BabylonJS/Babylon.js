import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ShaderStore } from "core/Engines/shaderStore";
import { PointLight } from "core/Lights/pointLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { SpotLight } from "core/Lights/spotLight";
import { DitheredTileFadeMaterialPlugin } from "core/Materials/ditheredTileFadeMaterialPlugin";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { ShadowDepthWrapper } from "core/Materials/shadowDepthWrapper";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import { ProcessEffectWGSL } from "./helpers/effectWGSL";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import "core/ShadersWGSL/gaussianSplattingDepth.fragment";
import "core/ShadersWGSL/gaussianSplattingDepth.vertex";

describe("ShadowDepthWrapper WGSL fragment declarations", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().textureFloatRender = true;
        vi.spyOn(engine, "isWebGPU", "get").mockReturnValue(true);
        scene = new Scene(engine);
        ShaderStore.IncludesShadersStoreWGSL["helpersOfTheTest"] = "// for the @fragment entry point\n";
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        delete ShaderStore.IncludesShadersStoreWGSL["helpersOfTheTest"];
        vi.restoreAllMocks();
    });

    const createSplats = () => {
        const mesh = new GaussianSplattingMesh("splats", null, scene);
        mesh.disableDepthSort = true; // no worker in the unit tests
        mesh.updateData(new ArrayBuffer(32));
        return mesh;
    };

    const createBox = (fragmentDeclarations = "", remappedVariables?: string[]) => {
        const material = new ShaderMaterial(
            "custom",
            scene,
            {
                vertexSource: `
attribute position: vec3f;
uniform world: mat4x4f;
uniform viewProjection: mat4x4f;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
    let worldPos = uniforms.world * vec4f(vertexInputs.position, 1.0);
    vertexOutputs.position = uniforms.viewProjection * worldPos;
}`,
                fragmentSource: `
${fragmentDeclarations}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
    let alpha = 0.5;
    fragmentOutputs.color = vec4f(1.0, 0.0, 0.0, alpha);
}`,
            },
            { attributes: ["position"], uniforms: ["world", "viewProjection"], needAlphaBlending: true, shaderLanguage: ShaderLanguage.WGSL }
        );
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene, { remappedVariables });
        const mesh = CreateBox("box", {}, scene);
        mesh.material = material;
        return mesh;
    };

    // The plugin includes the dither functions, which soft transparent shadows include as well
    const createDitheredBox = () => {
        const material = new PBRMaterial("pbr", scene);
        material.alpha = 0.5;
        DitheredTileFadeMaterialPlugin.GetOrCreate(material).isEnabled = true;
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);
        const mesh = CreateBox("box", {}, scene);
        mesh.material = material;
        return mesh;
    };

    // The fragment code the WebGPU engine compiles to render the mesh in the shadow map of the generator
    const getDepthFragmentCodeAsync = async (mesh: Mesh, generator: ShadowGenerator) => {
        const subMesh = mesh.subMeshes[0];
        await vi.waitFor(() => expect(generator.isReady(subMesh, false, true)).toBe(true));
        const { effect } = mesh.material!.shadowDepthWrapper!.getEffect(subMesh, generator, engine.currentRenderPassId)!;
        return ProcessEffectWGSL(effect!, engine).fragmentCode;
    };

    const countMatches = (code: string, regex: RegExp) => code.match(regex)?.length ?? 0;

    const casters: [string, () => Mesh][] = [
        ["splats", createSplats],
        ["a custom shader", createBox],
        ["a custom shader that includes the dither functions", () => createBox("#include<bayerDitherFunctions>")],
        ["a custom shader with an include that names the entry point in a comment", () => createBox("#include<helpersOfTheTest>")],
        ["a PBR material with a dithered tile fade", createDitheredBox],
    ];

    it.each(casters)("declares what the depth of a point light reads once in %s", async (_name, createCaster) => {
        const generator = new ShadowGenerator(16, new PointLight("light", Vector3.Zero(), scene));

        const code = await getDepthFragmentCodeAsync(createCaster(), generator);

        expect(code).toContain("fragmentInputs.vPositionWSM-uniforms.lightDataSM");
        expect(countMatches(code, /\bvPositionWSM\s*:\s*vec3f/g)).toBe(1);
        expect(countMatches(code, /\blightDataSM\s*:\s*vec3f/g)).toBe(1);
        // Nothing is inserted in a comment: the rest of its line would become code
        expect(countMatches(code, /^@fragment\b/gm)).toBe(1);
    });

    // The helpers an application can declare in its shader, as it had to for soft transparent shadows: their names must not be taken
    const dither2 = "fn bayerDither2(p: vec2f) -> f32 { return (2.0 * p.y + p.x + 1.0) % 4.0; }";
    const dither8 = "fn bayerDither8(p: vec2f) -> f32 { return (p.x + 8.0 * p.y) % 64.0; }";
    const castersWithDitherHelpers: [string, () => Mesh][] = [
        ["a custom shader with its own dither helpers and softness", () => createBox(`uniform softTransparentShadowSM: vec2f;\n${dither2}\n${dither8}`)],
        ["a custom shader with its own bayerDither2", () => createBox(dither2)],
        ["a custom shader with its own bayerDither8", () => createBox(dither8)],
        ["a custom shader with its own dither helper of another signature", () => createBox("fn bayerDither8(p: vec2u, scale: f32) -> f32 { return f32(p.x) * scale; }")],
    ];

    it.each([...casters, ...castersWithDitherHelpers])("declares what soft transparent shadows read once in %s", async (_name, createCaster) => {
        const generator = new ShadowGenerator(16, new SpotLight("light", Vector3.Zero(), Vector3.Forward(), 1, 1, scene));
        generator.transparencyShadow = true;
        generator.enableSoftTransparentShadow = true;

        const code = await getDepthFragmentCodeAsync(createCaster(), generator);

        expect(code).toContain("uniforms.softTransparentShadowSM");
        expect(countMatches(code, /\bsoftTransparentShadowSM\s*:\s*vec2f/g)).toBe(1);
        expect(countMatches(code, /\bfn bayerDitherSM8\b/g)).toBe(1);
        const functionNames = code.match(/\bfn\s+\w+/g)!;
        expect(functionNames).toEqual([...new Set(functionNames)]);
        // The shadow code calls its own helper, whatever the shader of the material declares
        expect(code).toMatch(/\bbayerDitherSM8\(floor\(\(\(fragmentInputs\.position/);
        expect(code).not.toMatch(/\bbayerDither8\(floor\(\(\(fragmentInputs\.position/);
    });

    it("remaps the variables of the material in the soft transparent shadow code", async () => {
        const generator = new ShadowGenerator(16, new SpotLight("light", Vector3.Zero(), Vector3.Forward(), 1, 1, scene));
        generator.transparencyShadow = true;
        generator.enableSoftTransparentShadow = true;

        const code = await getDepthFragmentCodeAsync(createBox("", ["alpha", "myAlpha"]), generator);

        expect(code).toMatch(/\bbayerDitherSM8\(.*uniforms\.softTransparentShadowSM\.x\s*\*\s*myAlpha\b/);
    });
});
