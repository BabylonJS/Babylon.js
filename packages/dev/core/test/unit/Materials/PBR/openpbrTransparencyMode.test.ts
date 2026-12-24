import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { Material } from "core/Materials/material";
import { type MaterialDefines } from "core/Materials/materialDefines";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { type Mesh } from "core/Meshes/mesh";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { VertexBuffer } from "core/Meshes/buffer";
import { Scene } from "core/scene";
import { openpbrBaseLayerData } from "core/Shaders/ShadersInclude/openpbrBaseLayerData";
import { openpbrBaseLayerDataWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrBaseLayerData";
// Loaded up front so the effect that isReadyForSubMesh starts does not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";
// Serialization parses the image processing configuration, whose color curves register on import.
import "core/Materials/colorCurves";

const TransparencyModes = [
    ["unset", null],
    ["opaque", Material.MATERIAL_OPAQUE],
    ["alpha test", Material.MATERIAL_ALPHATEST],
    ["alpha blend", Material.MATERIAL_ALPHABLEND],
    ["alpha test and blend", Material.MATERIAL_ALPHATESTANDBLEND],
] as const;

type Inputs = { opacity: number; opacityTexture: boolean; baseColorAlpha: boolean };

// Every combination of the opacity inputs: the geometry opacity (alpha on PBRMaterial), a geometry opacity texture
// (opacity texture), and base color texture alpha (albedo texture alpha), each on or off.
const InputCombinations: Inputs[] = [];
for (const opacity of [1, 0.5]) {
    for (const opacityTexture of [false, true]) {
        for (const baseColorAlpha of [false, true]) {
            InputCombinations.push({ opacity, opacityTexture, baseColorAlpha });
        }
    }
}

const Cases = TransparencyModes.flatMap(([name, mode]) =>
    InputCombinations.map(
        (inputs) =>
            [
                name,
                `opacity ${inputs.opacity}, ${inputs.opacityTexture ? "an" : "no"} opacity texture and ${inputs.baseColorAlpha ? "" : "no "}base color alpha`,
                mode,
                inputs,
            ] as const
    )
);

describe("OpenPBRMaterial transparency mode", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    function createReadyTexture(hasAlpha: boolean) {
        const texture = new Texture(null, scene);
        texture.hasAlpha = hasAlpha;
        vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(true);
        return texture;
    }

    function createOpenPBR(mode: number | null, inputs: Inputs) {
        const material = new OpenPBRMaterial("openpbr", scene);
        material.transparencyMode = mode;
        material.geometryOpacity = inputs.opacity;
        material.geometryOpacityTexture = inputs.opacityTexture ? createReadyTexture(false) : null;
        if (inputs.baseColorAlpha) {
            // As the glTF loader sets up base color alpha.
            material.baseColorTexture = createReadyTexture(true);
            material._useAlphaFromBaseColorTexture = true;
        }
        return material;
    }

    function createPBR(mode: number | null, inputs: Inputs) {
        const material = new PBRMaterial("pbr", scene);
        material.transparencyMode = mode;
        material.alpha = inputs.opacity;
        material.opacityTexture = inputs.opacityTexture ? createReadyTexture(false) : null;
        if (inputs.baseColorAlpha) {
            material.albedoTexture = createReadyTexture(true);
            material.useAlphaFromAlbedoTexture = true;
        }
        return material;
    }

    function createMeshes() {
        const plain = CreatePlane("plain", {}, scene);
        const faded = CreatePlane("faded", {}, scene);
        faded.visibility = 0.5;
        const vertexAlpha = CreatePlane("vertexAlpha", {}, scene);
        vertexAlpha.setVerticesData(VertexBuffer.ColorKind, new Array(4).fill([1, 1, 1, 0.5]).flat());
        vertexAlpha.hasVertexAlpha = true;
        return { plain, faded, vertexAlpha };
    }

    function answers(material: Material, meshes: Record<string, Mesh>) {
        const result: Record<string, boolean> = {
            needAlphaBlending: material.needAlphaBlending(),
            needAlphaTesting: material.needAlphaTesting(),
        };
        for (const [name, mesh] of Object.entries(meshes)) {
            result[`needAlphaBlendingForMesh(${name})`] = material.needAlphaBlendingForMesh(mesh);
            result[`needAlphaTestingForMesh(${name})`] = material.needAlphaTestingForMesh(mesh);
        }
        return result;
    }

    it("reads an unset transparency mode as opaque, while the opacity decides", () => {
        const material = new OpenPBRMaterial("openpbr", scene);
        material.geometryOpacity = 0.5;
        // The getter keeps its numeric type and its value for a new material.
        const mode: number = material.transparencyMode;
        expect(mode).toBe(Material.MATERIAL_OPAQUE);
        expect(material.needAlphaBlending()).toBe(true);

        // Set explicitly, opaque wins over the opacity.
        material.transparencyMode = Material.MATERIAL_OPAQUE;
        expect(material.transparencyMode).toBe(Material.MATERIAL_OPAQUE);
        expect(material.needAlphaBlending()).toBe(false);

        // Unset again, the opacity decides.
        material.transparencyMode = null;
        expect(material.transparencyMode).toBe(Material.MATERIAL_OPAQUE);
        expect(material.needAlphaBlending()).toBe(true);
    });

    it.each(Cases)("in the %s transparency mode with %s, answers as PBRMaterial does", (_name, _inputs, mode, inputs) => {
        const meshes = createMeshes();
        expect(answers(createOpenPBR(mode, inputs), meshes)).toEqual(answers(createPBR(mode, inputs), meshes));
    });

    it.each(Cases)("in the %s transparency mode with %s, follows the mode when set, or else the opacity", (_name, _inputs, mode, inputs) => {
        const hasAlphaSource = inputs.opacityTexture || inputs.baseColorAlpha;
        const hasOpacity = inputs.opacity < 1 || hasAlphaSource;
        const blends = mode === Material.MATERIAL_ALPHABLEND || mode === Material.MATERIAL_ALPHATESTANDBLEND;
        const tests = mode === Material.MATERIAL_ALPHATEST || mode === Material.MATERIAL_ALPHATESTANDBLEND;
        // Unset: blend for any opacity below one, for a faded mesh and for vertex alpha, and blending wins over testing.
        // Set: the mode alone decides, whatever the opacity, mesh visibility or vertex alpha.
        const expected =
            mode === null
                ? {
                      needAlphaBlending: hasOpacity,
                      needAlphaTesting: hasAlphaSource,
                      "needAlphaBlendingForMesh(plain)": hasOpacity,
                      "needAlphaTestingForMesh(plain)": false,
                      "needAlphaBlendingForMesh(faded)": true,
                      "needAlphaTestingForMesh(faded)": false,
                      "needAlphaBlendingForMesh(vertexAlpha)": true,
                      "needAlphaTestingForMesh(vertexAlpha)": false,
                  }
                : {
                      needAlphaBlending: blends,
                      needAlphaTesting: tests,
                      "needAlphaBlendingForMesh(plain)": blends,
                      "needAlphaTestingForMesh(plain)": tests,
                      "needAlphaBlendingForMesh(faded)": blends,
                      "needAlphaTestingForMesh(faded)": tests,
                      "needAlphaBlendingForMesh(vertexAlpha)": blends,
                      "needAlphaTestingForMesh(vertexAlpha)": tests,
                  };

        expect(answers(createOpenPBR(mode, inputs), createMeshes())).toEqual(expected);
    });

    // Runs Babylon's shader preprocessor over the base layer include and returns every statement that assigns alpha,
    // and "discard" for the alpha test, in order.
    function alphaStatements(defines: MaterialDefines) {
        const shaderDefines = defines
            .toString()
            .split("\n")
            .filter((line) => line.length > 0);
        const results: string[][] = [];
        for (const [source, platformName] of [
            [openpbrBaseLayerData.shader, "WEBGL2"],
            [openpbrBaseLayerDataWGSL.shader, "WEBGPU"],
        ]) {
            const options = {
                defines: shaderDefines,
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
            results.push(
                code
                    .replace(/\s+/g, "")
                    .replace(/\b(?:uniforms|fragmentInputs)\./g, "")
                    .split(";")
                    .map((statement) => (statement.includes("discard") ? "discard" : statement.replace(/^[{}]+/, "")))
                    .filter((statement) => statement === "discard" || /^alpha\*?=/.test(statement))
            );
        }
        // GLSL and WGSL agree.
        expect(results[1]).toEqual(results[0]);
        return results[0];
    }

    function prepareDefines(material: OpenPBRMaterial, mesh: Mesh) {
        mesh.material = material;
        // Each preparation is a new frame, so the material checks its defines again.
        scene.incrementRenderId();
        material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
        return mesh.subMeshes[0].materialDefines!;
    }

    const Opacity = ["alpha*=vBaseColor.a", "alpha*=opacityFromTexture.r", "alpha*=vGeometryOpacityInfos.y"];

    it.each([
        // Unset, the opacity texture makes the material blend.
        ["unset", null, { ALPHABLEND: true, ALPHATEST: false, TRANSPARENCY_MODE_BLENDS: true }, Opacity],
        // Opaque: no blending and no test, and the surface writes no opacity.
        ["opaque", Material.MATERIAL_OPAQUE, { ALPHABLEND: false, ALPHATEST: false, TRANSPARENCY_MODE_BLENDS: false }, [...Opacity, "alpha=1.0"]],
        // Alpha test: the composed opacity is tested, and what is drawn is opaque.
        ["alpha test", Material.MATERIAL_ALPHATEST, { ALPHABLEND: false, ALPHATEST: true, TRANSPARENCY_MODE_BLENDS: false }, [...Opacity, "discard", "alpha=1.0"]],
        ["alpha blend", Material.MATERIAL_ALPHABLEND, { ALPHABLEND: true, ALPHATEST: false, TRANSPARENCY_MODE_BLENDS: true }, Opacity],
        ["alpha test and blend", Material.MATERIAL_ALPHATESTANDBLEND, { ALPHABLEND: true, ALPHATEST: true, TRANSPARENCY_MODE_BLENDS: true }, [...Opacity, "discard"]],
    ])("prepares the shader for the %s transparency mode with an opacity texture and opacity 0.5", (_name, mode, expectedDefines, expectedAlpha) => {
        const material = createOpenPBR(mode, { opacity: 0.5, opacityTexture: true, baseColorAlpha: false });
        const defines = prepareDefines(material, CreatePlane("plane", {}, scene));

        expect(defines["GEOMETRY_OPACITY"]).toBe(true);
        expect({ ALPHABLEND: defines["ALPHABLEND"], ALPHATEST: defines["ALPHATEST"], TRANSPARENCY_MODE_BLENDS: defines["TRANSPARENCY_MODE_BLENDS"] }).toEqual(expectedDefines);
        expect(alphaStatements(defines)).toEqual(expectedAlpha);
    });

    it.each([
        ["unset", null, true],
        ["opaque", Material.MATERIAL_OPAQUE, false],
        ["alpha test", Material.MATERIAL_ALPHATEST, true],
        ["alpha blend", Material.MATERIAL_ALPHABLEND, true],
    ])("reads base color alpha in the %s transparency mode only if it is not opaque", (_name, mode, expected) => {
        const material = createOpenPBR(mode, { opacity: 1, opacityTexture: false, baseColorAlpha: true });
        const defines = prepareDefines(material, CreatePlane("plane", {}, scene));

        expect(defines["ALPHA_FROM_BASE_COLOR_TEXTURE"]).toBe(expected);
        expect(alphaStatements(defines).includes("alpha*=baseColorFromTexture.a")).toBe(expected);
    });

    it("follows the transparency mode as it changes on a prepared material", () => {
        const material = createOpenPBR(null, { opacity: 0.5, opacityTexture: true, baseColorAlpha: false });
        const mesh = CreatePlane("plane", {}, scene);
        const state = () => {
            const defines = prepareDefines(material, mesh);
            return [defines["ALPHABLEND"], defines["ALPHATEST"], defines["TRANSPARENCY_MODE_BLENDS"], alphaStatements(defines).at(-1)];
        };

        expect(state()).toEqual([true, false, true, "alpha*=vGeometryOpacityInfos.y"]);
        material.transparencyMode = Material.MATERIAL_OPAQUE;
        expect(state()).toEqual([false, false, false, "alpha=1.0"]);
        material.transparencyMode = null;
        expect(state()).toEqual([true, false, true, "alpha*=vGeometryOpacityInfos.y"]);
        material.transparencyMode = Material.MATERIAL_ALPHATEST;
        expect(state()).toEqual([false, true, false, "alpha=1.0"]);
        material.transparencyMode = Material.MATERIAL_ALPHATESTANDBLEND;
        expect(state()).toEqual([true, true, true, "discard"]);
        material.transparencyMode = Material.MATERIAL_OPAQUE;
        expect(state()).toEqual([false, false, false, "alpha=1.0"]);
    });

    it.each(TransparencyModes)("keeps the %s transparency mode through serialization and cloning", (_name, mode) => {
        const material = createOpenPBR(mode, { opacity: 0.5, opacityTexture: false, baseColorAlpha: false });
        const blends = material.needAlphaBlending();

        // Serialization does not keep the geometry opacity: set it again on the parsed material.
        const serialized = material.serialize();
        expect(serialized.transparencyMode).toBe(mode ?? undefined);
        const parsed = OpenPBRMaterial.Parse(serialized, scene, "");
        parsed.geometryOpacity = 0.5;
        expect(parsed.transparencyMode).toBe(mode ?? Material.MATERIAL_OPAQUE);
        expect(parsed.needAlphaBlending()).toBe(blends);

        const clone = material.clone("clone");
        expect(clone.transparencyMode).toBe(mode ?? Material.MATERIAL_OPAQUE);
        expect(clone.needAlphaBlending()).toBe(blends);
    });

    it.each([
        ["opaque, as every material without a mode was serialized", Material.MATERIAL_OPAQUE, false],
        ["alpha blend", Material.MATERIAL_ALPHABLEND, true],
    ])("parses an older serialized material in the %s transparency mode as that explicit mode", (_name, mode, blends) => {
        const serialized = new OpenPBRMaterial("openpbr", scene).serialize();
        serialized.transparencyMode = mode;
        const parsed = OpenPBRMaterial.Parse(serialized, scene, "");
        parsed.geometryOpacity = 0.5;

        expect(parsed.transparencyMode).toBe(mode);
        expect(parsed.needAlphaBlending()).toBe(blends);
    });

    describe("_alphaTestDiscardsMesh", () => {
        // The alpha cutoff is 0.5. Each case sets up the material, and gives whether its alpha test discards the whole mesh.
        const cases: [string, (material: OpenPBRMaterial) => void, boolean][] = [
            ["alpha tested with a geometry opacity below the cutoff and no texture", () => {}, true],
            ["alpha tested and blended with a geometry opacity below the cutoff and no texture", (m) => (m.transparencyMode = Material.MATERIAL_ALPHATESTANDBLEND), true],
            ["alpha tested with a geometry opacity at the cutoff", (m) => (m.geometryOpacity = 0.5), false],
            ["alpha tested with a geometry opacity above the cutoff", (m) => (m.geometryOpacity = 0.75), false],
            ["alpha tested with a geometry opacity texture, which the passes test", (m) => (m.geometryOpacityTexture = createReadyTexture(false)), false],
            [
                "alpha tested with base color alpha, which the passes test",
                (m) => Object.assign(m, { baseColorTexture: createReadyTexture(true), _useAlphaFromBaseColorTexture: true }),
                false,
            ],
            [
                "alpha tested with a base color texture without alpha",
                (m) => Object.assign(m, { baseColorTexture: createReadyTexture(false), _useAlphaFromBaseColorTexture: true }),
                true,
            ],
            [
                "alpha tested with a geometry opacity texture while scene textures are disabled",
                (m) => {
                    m.geometryOpacityTexture = createReadyTexture(false);
                    scene.texturesEnabled = false;
                },
                true,
            ],
            ["opaque", (m) => (m.transparencyMode = Material.MATERIAL_OPAQUE), false],
            ["blended", (m) => (m.transparencyMode = Material.MATERIAL_ALPHABLEND), false],
            ["unset, which blends", (m) => (m.transparencyMode = null), false],
            ["in the alpha test debug view, which does not alpha test", (m) => (m.debugMode = 88), false],
            ["with a custom shader", (m) => (m.customShaderNameResolve = (name) => name), false],
        ];

        it.each(cases)("follows the alpha test of a material %s", (_name, configure, expected) => {
            const material = new OpenPBRMaterial("openpbr", scene);
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            material.alphaCutOff = 0.5;
            material.geometryOpacity = 0.25;
            configure(material);

            expect(material._alphaTestDiscardsMesh(CreatePlane("plane", {}, scene))).toBe(expected);
        });

        it("is false for PBRMaterial, whose passes keep their behavior", () => {
            const material = createPBR(Material.MATERIAL_ALPHATEST, { opacity: 0.25, opacityTexture: false, baseColorAlpha: false });
            expect(material._alphaTestDiscardsMesh(CreatePlane("plane", {}, scene))).toBe(false);
        });
    });
});
