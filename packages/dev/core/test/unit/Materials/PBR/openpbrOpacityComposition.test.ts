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
    // statement that assigns alpha, in order, with whitespace and the WGSL uniforms/fragmentInputs prefixes removed.
    function alphaStatements(source: string, defines: string[], platformName: string): string[] {
        const options = {
            defines: defines.map((define) => `#define ${define}`),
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
            .map((statement) => statement.replace(/^[{}]+/, ""))
            .filter((statement) => /^alpha\*?=/.test(statement));
    }

    // Each case lists the material defines and every assignment to alpha they must leave, in order.
    const cases: [string, string[], string[]][] = [
        ["geometry opacity alone", [], ["alpha*=vBaseColor.a"]],
        ["vertex alpha on an opaque material", ["VERTEXALPHA"], ["alpha*=vBaseColor.a"]],
        ["vertex alpha with blending", ["VERTEXALPHA", "ALPHABLEND"], ["alpha*=vColor.a", "alpha*=vBaseColor.a"]],
        ["instance color alpha on an opaque material", ["INSTANCESCOLOR", "INSTANCES"], ["alpha*=vBaseColor.a"]],
        ["instance color alpha with blending", ["INSTANCESCOLOR", "INSTANCES", "ALPHABLEND"], ["alpha*=vColor.a", "alpha*=vBaseColor.a"]],
        ["instance color alpha with alpha testing", ["INSTANCESCOLOR", "INSTANCES", "ALPHATEST"], ["alpha*=vColor.a", "alpha*=vBaseColor.a", "alpha=1.0"]],
        ["instance color without instances", ["INSTANCESCOLOR", "ALPHABLEND"], ["alpha*=vBaseColor.a"]],
        ["base color texture alpha", ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE"], ["alpha*=vBaseColor.a", "alpha*=baseColorFromTexture.a"]],
        ["a geometry opacity texture", ["GEOMETRY_OPACITY"], ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y"]],
        [
            "base color texture alpha and a geometry opacity texture",
            ["BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY"],
            ["alpha*=vBaseColor.a", "alpha*=baseColorFromTexture.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y"],
        ],
        [
            "every opacity source",
            ["VERTEXALPHA", "BASE_COLOR", "ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY", "ALPHABLEND"],
            ["alpha*=vColor.a", "alpha*=vBaseColor.a", "alpha*=baseColorFromTexture.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y"],
        ],
        [
            "the base color alpha flag without a base color texture",
            ["ALPHA_FROM_BASE_COLOR_TEXTURE", "GEOMETRY_OPACITY"],
            ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y"],
        ],
        ["alpha testing without blending", ["VERTEXALPHA", "ALPHATEST"], ["alpha*=vColor.a", "alpha*=vBaseColor.a", "alpha=1.0"]],
        ["alpha testing with blending", ["VERTEXALPHA", "ALPHATEST", "ALPHABLEND"], ["alpha*=vColor.a", "alpha*=vBaseColor.a"]],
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
        ["from opaque to blended", Material.MATERIAL_OPAQUE, Material.MATERIAL_ALPHABLEND, ["alpha*=vColor.a", "alpha*=vBaseColor.a"]],
        ["from blended to opaque", Material.MATERIAL_ALPHABLEND, Material.MATERIAL_OPAQUE, ["alpha*=vBaseColor.a"]],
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
