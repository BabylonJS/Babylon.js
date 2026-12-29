import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { Material } from "core/Materials/material";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { VertexBuffer } from "core/Meshes/buffer";
import { Scene } from "core/scene";
import { openpbrBaseLayerData } from "core/Shaders/ShadersInclude/openpbrBaseLayerData";
import { openpbrBaseLayerDataWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrBaseLayerData";
// Loaded up front so the effect that isReadyForSubMesh starts does not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

const Languages = [
    ["GLSL", openpbrBaseLayerData.shader, "WEBGL2"],
    ["WGSL", openpbrBaseLayerDataWGSL.shader, "WEBGPU"],
] as const;

describe("OpenPBR opacity composition", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        engine.dispose();
    });

    // Runs Babylon's shader preprocessor (the stage that resolves #if/#ifdef) over the include and returns every
    // statement that assigns alpha, and "discard" for the alpha test, in order, with whitespace and the WGSL
    // uniforms/fragmentInputs prefixes removed.
    function alphaStatements(source: string, defines: string[], platformName: string): string[] {
        const options = {
            // The material always defines DEBUGMODE, which the alpha test checks.
            defines: [...defines, ...(defines.some((define) => define.startsWith("DEBUGMODE")) ? [] : ["DEBUGMODE 0"])].map((define) => `#define ${define}`),
            indexParameters: {},
            isFragment: true,
            shouldUseHighPrecisionShader: true,
            supportsUniformBuffers: true,
            shadersRepository: "",
            includesShadersStore: {},
            processor: null,
            version: "300",
            platformName,
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        } as unknown as _IProcessingOptions;
        let code = "";
        PreProcess(source, options, (processed) => (code = processed), engine);
        return code
            .replace(/\s+/g, "")
            .replace(/\b(?:uniforms|fragmentInputs)\./g, "")
            .split(";")
            .map((statement) => (statement.includes("discard") ? "discard" : statement.replace(/^[{}]+/, "")))
            .filter((statement) => statement === "discard" || /^alpha\*?=/.test(statement));
    }

    // Each case lists the material defines and every assignment to alpha they must leave, in order. Vertex and instance color
    // alpha, and base color alpha next to an opacity texture, only apply to blending, after the alpha test. Unless the
    // transparency mode blends and the material blends, the surface is opaque, so its alpha ends at one.
    const opaque = "alpha=1.0";
    const cases: [string, string[], string[]][] = [
        ["geometry opacity alone", [], ["alpha*=vBaseColor.a", opaque]],
        ["geometry opacity with blending", ["ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"], ["alpha*=vBaseColor.a"]],
        ["vertex alpha on an opaque material", ["VERTEXALPHA"], ["alpha*=vBaseColor.a", opaque]],
        ["vertex alpha on a material blended only to fade with the mesh visibility", ["VERTEXALPHA", "ALPHABLEND"], ["alpha*=vBaseColor.a", opaque]],
        ["vertex alpha with a blending transparency mode", ["VERTEXALPHA", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"], ["alpha*=vBaseColor.a", "alpha*=vColor.a"]],
        ["vertex alpha with a blending transparency mode but no blending", ["VERTEXALPHA", "TRANSPARENCY_MODE_BLENDS"], ["alpha*=vBaseColor.a", opaque]],
        ["instance color alpha on an opaque material", ["INSTANCESCOLOR", "INSTANCES"], ["alpha*=vBaseColor.a", opaque]],
        ["instance color alpha with blending", ["INSTANCESCOLOR", "INSTANCES", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"], ["alpha*=vBaseColor.a", "alpha*=vColor.a"]],
        ["instance color without instances", ["INSTANCESCOLOR", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"], ["alpha*=vBaseColor.a"]],
        ["base color texture alpha without blending", ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE"], ["alpha*=vBaseColor.a", "alpha*=baseColorFromTexture.a", opaque]],
        [
            "base color texture alpha",
            ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"],
            ["alpha*=vBaseColor.a", "alpha*=baseColorFromTexture.a"],
        ],
        ["a geometry opacity texture without blending", ["GEOMETRY_OPACITY"], ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y", opaque]],
        [
            "a geometry opacity texture",
            ["GEOMETRY_OPACITY", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y"],
        ],
        [
            "base color texture alpha and a geometry opacity texture without blending",
            ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y", opaque],
        ],
        [
            "base color texture alpha and a geometry opacity texture",
            ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y", "alpha*=baseColorFromTexture.a"],
        ],
        [
            "base color texture alpha and a geometry opacity texture on a material blended only to fade with the mesh visibility",
            ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY", "ALPHABLEND"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y", opaque],
        ],
        [
            "every opacity source",
            ["VERTEXALPHA", "BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y", "alpha*=baseColorFromTexture.a", "alpha*=vColor.a"],
        ],
        [
            "the base color alpha flag without a base color texture",
            ["ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y"],
        ],
        ["alpha testing without blending", ["VERTEXALPHA", "TRANSPARENCY_MODE_BLENDS", "ALPHATEST"], ["alpha*=vBaseColor.a", "discard", opaque]],
        ["alpha testing with blending", ["VERTEXALPHA", "TRANSPARENCY_MODE_BLENDS", "ALPHATEST", "ALPHABLEND"], ["alpha*=vBaseColor.a", "discard", "alpha*=vColor.a"]],
        [
            "alpha testing both textures with a blending transparency mode",
            ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY", "ALPHATEST", "ALPHABLEND", "TRANSPARENCY_MODE_BLENDS"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y", "discard", "alpha*=baseColorFromTexture.a"],
        ],
        [
            "alpha testing both textures on a material blended only to fade with the mesh visibility",
            ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY", "ALPHATEST", "ALPHABLEND"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y", "discard", opaque],
        ],
    ];

    for (const [language, source, platformName] of Languages) {
        it.each(cases)(`in ${language}, multiplies alpha by every source for %s`, (_name, defines, expected) => {
            expect(alphaStatements(source, defines, platformName)).toEqual(expected);
        });
    }

    function createReadyTexture(hasAlpha: boolean) {
        const texture = new Texture(null, scene);
        texture.hasAlpha = hasAlpha;
        vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(true);
        return texture;
    }

    function prepareDefines(material: OpenPBRMaterial, mesh = CreatePlane("plane", {}, scene)) {
        mesh.material = material;
        material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
        return mesh.subMeshes[0].materialDefines!;
    }

    // A plane whose vertex colors have an alpha of one half.
    function createVertexAlphaPlane() {
        const mesh = CreatePlane("plane", {}, scene);
        mesh.setVerticesData(VertexBuffer.ColorKind, new Array(4).fill([1, 1, 1, 0.5]).flat());
        mesh.hasVertexAlpha = true;
        return mesh;
    }

    it.each([
        ["from opaque to blended", Material.MATERIAL_OPAQUE, Material.MATERIAL_ALPHABLEND, ["alpha*=vBaseColor.a", "alpha*=vColor.a"]],
        ["from blended to opaque", Material.MATERIAL_ALPHABLEND, Material.MATERIAL_OPAQUE, ["alpha*=vBaseColor.a", "alpha=1.0"]],
    ])("follows the transparency mode for vertex alpha when it changes %s", (_name, before, after, expected) => {
        const material = new OpenPBRMaterial("mat", scene);
        material.transparencyMode = before;
        const mesh = createVertexAlphaPlane();
        prepareDefines(material, mesh);

        // The mode changes on a later frame.
        scene.incrementRenderId();
        material.transparencyMode = after;
        const defines = prepareDefines(material, mesh);
        expect(defines["VERTEXALPHA"]).toBe(true);

        for (const [, source, platformName] of Languages) {
            const shaderDefines = defines
                .toString()
                .split("\n")
                .map((line) => line.replace(/^#define /, ""));
            expect(alphaStatements(source, shaderDefines, platformName)).toEqual(expected);
        }
    });

    it.each([
        ["an opaque", Material.MATERIAL_OPAQUE, false],
        ["an alpha-tested", Material.MATERIAL_ALPHATEST, false],
        ["an alpha-blended", Material.MATERIAL_ALPHABLEND, true],
        ["an alpha-tested and blended", Material.MATERIAL_ALPHATESTANDBLEND, true],
    ])("with a geometry opacity texture, blends %s material, with its vertex alpha, only if its transparency mode blends", (_name, transparencyMode, expected) => {
        const material = new OpenPBRMaterial("mat", scene);
        material.geometryOpacityTexture = createReadyTexture(false);
        material.transparencyMode = transparencyMode;
        const mesh = createVertexAlphaPlane();

        const defines = prepareDefines(material, mesh);

        // An explicit transparency mode wins over the geometry opacity texture.
        expect(defines["ALPHABLEND"]).toBe(expected);
        expect(defines["TRANSPARENCY_MODE_BLENDS"]).toBe(expected);
        const shaderDefines = defines
            .toString()
            .split("\n")
            .map((line) => line.replace(/^#define /, ""));
        for (const [, source, platformName] of Languages) {
            const statements = alphaStatements(source, shaderDefines, platformName);
            expect(statements.includes("alpha*=vColor.a")).toBe(expected);
            expect(statements.at(-1) === "alpha=1.0").toBe(!expected);
        }

        // Changing the mode on the prepared material refreshes the choice.
        scene.incrementRenderId();
        material.transparencyMode = expected ? Material.MATERIAL_OPAQUE : Material.MATERIAL_ALPHABLEND;
        const changed = prepareDefines(material, mesh);
        expect(changed["ALPHABLEND"]).toBe(!expected);
        expect(changed["TRANSPARENCY_MODE_BLENDS"]).toBe(!expected);
    });

    it("uses base color texture alpha together with a geometry opacity texture", () => {
        const material = new OpenPBRMaterial("mat", scene);
        material.baseColorTexture = createReadyTexture(true);
        material._useAlphaFromBaseColorTexture = true;
        material.geometryOpacityTexture = createReadyTexture(false);
        material.transparencyMode = Material.MATERIAL_ALPHABLEND;

        const defines = prepareDefines(material);

        expect(defines["ALPHA_FROM_BASE_COLOR_TEXTURE"]).toBe(true);
        expect(defines["GEOMETRY_OPACITY"]).toBe(true);
    });

    it.each([
        ["the base color texture has no alpha", false, true, Material.MATERIAL_ALPHABLEND],
        ["base color alpha is not requested", true, false, Material.MATERIAL_ALPHABLEND],
        ["the material is opaque", true, true, Material.MATERIAL_OPAQUE],
    ])("does not use base color texture alpha next to a geometry opacity texture when %s", (_name, hasAlpha, useAlpha, transparencyMode) => {
        const material = new OpenPBRMaterial("mat", scene);
        material.baseColorTexture = createReadyTexture(hasAlpha);
        material._useAlphaFromBaseColorTexture = useAlpha;
        material.geometryOpacityTexture = createReadyTexture(false);
        material.transparencyMode = transparencyMode;

        const defines = prepareDefines(material);

        expect(defines["ALPHA_FROM_BASE_COLOR_TEXTURE"]).toBe(false);
        expect(defines["GEOMETRY_OPACITY"]).toBe(true);
    });
});
