import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { type Mesh } from "core/Meshes/mesh";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { Scene } from "core/scene";
import { openpbrBaseLayerData } from "core/Shaders/ShadersInclude/openpbrBaseLayerData";
import { openpbrBaseLayerDataWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrBaseLayerData";
// Serializing a material serializes its image processing configuration, which needs the color curves.
import "core/Materials/colorCurves";
// Loaded up front so the effect that isReadyForSubMesh starts does not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

/**
 * The public properties that select which channel of a texture an OpenPBR input reads: each sets a define of the
 * material once the texture it applies to is assigned, and is serialized under its own name.
 */
const ChannelProperties = [
    { property: "useSpecularWeightFromTextureAlpha", define: "SPECULAR_WEIGHT_IN_ALPHA", texture: "specularWeightTexture" },
    { property: "useCoatRoughnessFromGreenChannel", define: "COAT_ROUGHNESS_FROM_GREEN_CHANNEL", texture: "coatRoughnessTexture" },
    { property: "useAlphaFromBaseColorTexture", define: "ALPHA_FROM_BASE_COLOR_TEXTURE", texture: "baseColorTexture" },
    { property: "useGeometryOpacityFromTextureAlpha", define: "GEOMETRY_OPACITY_FROM_TEXTURE_ALPHA", texture: "geometryOpacityTexture" },
] as const;

type ChannelProperty = (typeof ChannelProperties)[number]["property"];

describe("OpenPBRMaterial texture channels", () => {
    let engine: Engine;
    let scene: Scene;
    let mesh: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        mesh = CreatePlane("plane", {}, scene);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    // A texture with a URL, so that the material serializes it.
    const createTexture = (targetScene = scene) => {
        const texture = new Texture("texture.png", targetScene);
        texture.hasAlpha = true;
        vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(true);
        return texture;
    };

    // A material with a texture on each input whose channel can be selected.
    const createMaterial = (targetScene = scene) => {
        const material = new OpenPBRMaterial("mat", targetScene);
        for (const { texture } of ChannelProperties) {
            material[texture] = createTexture(targetScene);
        }
        return material;
    };

    // Prepares the material's defines for the plane on a new frame, as rendering does.
    const prepareDefines = (material: OpenPBRMaterial) => {
        mesh.material = material;
        scene.incrementRenderId();
        material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
        return mesh.subMeshes[0].materialDefines! as unknown as Record<string, unknown>;
    };

    describe.each(ChannelProperties)("$property", ({ property, define }) => {
        it(`sets ${define}, and clears it again, each time it changes`, () => {
            const material = createMaterial();
            expect(material[property]).toBe(false);
            expect(prepareDefines(material)[define]).toBe(false);

            material[property] = true;
            expect(prepareDefines(material)[define]).toBe(true);

            material[property] = false;
            expect(prepareDefines(material)[define]).toBe(false);

            material[property] = true;
            expect(prepareDefines(material)[define]).toBe(true);
        });

        it("round-trips through serialize and Parse, under its own name", () => {
            const material = createMaterial();
            material[property] = true;

            const serialized = JSON.parse(JSON.stringify(material.serialize()));
            expect(serialized[property]).toBe(true);
            // Written once, under the name of the property, not also under that of the field behind it.
            expect(serialized).not.toHaveProperty(`_${property}`);

            const target = new Scene(engine);
            const parsed = OpenPBRMaterial.Parse(serialized, target, "");
            expect(parsed[property]).toBe(true);
            for (const other of ChannelProperties.filter((other) => other.property !== property)) {
                expect({ property: other.property, value: parsed[other.property] }).toEqual({ property: other.property, value: false });
            }
            target.dispose();
        });

        it("is kept by clone", () => {
            const material = createMaterial();
            material[property] = true;

            expect(material.clone("clone")[property]).toBe(true);
        });
    });

    it("selects the channels of a material that is parsed and drawn", () => {
        const material = createMaterial();
        for (const { property } of ChannelProperties) {
            material[property] = true;
        }
        const serialized = JSON.parse(JSON.stringify(material.serialize()));
        mesh.material = null;
        material.dispose();

        const parsed = OpenPBRMaterial.Parse(serialized, scene, "");
        for (const { texture } of ChannelProperties) {
            // Parse creates the textures, which the null engine never loads.
            vi.spyOn(parsed[texture]!, "isReadyOrNotBlocking").mockReturnValue(true);
            parsed[texture]!.hasAlpha = true;
        }

        const defines = prepareDefines(parsed);
        for (const { define } of ChannelProperties) {
            expect({ define, value: defines[define] }).toEqual({ define, value: true });
        }
    });

    // Development builds wrote these two flags under the names of their fields before they became serializable properties.
    describe.each([
        ["useCoatRoughnessFromGreenChannel", "_useCoatRoughnessFromGreenChannel"],
        ["useAlphaFromBaseColorTexture", "_useAlphaFromBaseColorTexture"],
    ] as const)("%s, from a file that holds it as %s", (property, field) => {
        const serializedWith = (values: Record<string, boolean>) => {
            const serialized = JSON.parse(JSON.stringify(createMaterial().serialize()));
            delete serialized[property];
            return { ...serialized, ...values };
        };

        it("is read from that field", () => {
            expect(OpenPBRMaterial.Parse(serializedWith({ [field]: true }), scene, "")[property]).toBe(true);
            expect(OpenPBRMaterial.Parse(serializedWith({ [field]: false }), scene, "")[property]).toBe(false);
        });

        it("is read from the property when the file holds both", () => {
            expect(OpenPBRMaterial.Parse(serializedWith({ [field]: true, [property]: false }), scene, "")[property]).toBe(false);
            expect(OpenPBRMaterial.Parse(serializedWith({ [field]: false, [property]: true }), scene, "")[property]).toBe(true);
        });
    });

    // The glTF loader sets the fields behind the properties, which the properties read.
    it.each([
        ["useCoatRoughnessFromGreenChannel", "_useCoatRoughnessFromGreenChannel"],
        ["useAlphaFromBaseColorTexture", "_useAlphaFromBaseColorTexture"],
    ] as const)("reads %s from the field the glTF loader sets", (property, field) => {
        const material = createMaterial();
        material[field] = true;
        expect(material[property as ChannelProperty]).toBe(true);
    });

    it("reads the specular weight from the alpha of every specular weight texture assigned, unlike the glTF loader's choice for one texture", () => {
        const material = createMaterial();
        material.useSpecularWeightFromTextureAlpha = true;

        material.specularWeightTexture = createTexture();
        expect(prepareDefines(material)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        // The loader's per-texture flag is reset by the assignment, and the property still applies.
        expect(material._useSpecularWeightFromAlpha).toBe(false);

        material.useSpecularWeightFromTextureAlpha = false;
        material._setSpecularWeightTextureFromAlpha(createTexture());
        expect(prepareDefines(material)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        material.specularWeightTexture = createTexture();
        expect(prepareDefines(material)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);
    });

    it("makes the material blend with the alpha of its base color texture", () => {
        const material = createMaterial();
        material.geometryOpacityTexture = null;
        expect(material.needAlphaBlending()).toBe(false);

        material.useAlphaFromBaseColorTexture = true;
        expect(material.needAlphaBlending()).toBe(true);
        // The blend is a misc define, which the property marks dirty as well as the textures.
        expect(prepareDefines(material)["ALPHABLEND"]).toBe(true);

        material.useAlphaFromBaseColorTexture = false;
        expect(material.needAlphaBlending()).toBe(false);
        expect(prepareDefines(material)["ALPHABLEND"]).toBe(false);
    });

    describe("geometry opacity shader", () => {
        const Languages = [
            ["GLSL", openpbrBaseLayerData.shader, "WEBGL2"],
            ["WGSL", openpbrBaseLayerDataWGSL.shader, "WEBGPU"],
        ] as const;

        // Runs the shader preprocessor over the include and returns the right-hand side of every statement that scales
        // alpha, with whitespace removed.
        const alphaFactors = (source: string, defines: string[], platformName: string): string[] => {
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
                .split(";")
                .filter((statement) => statement.startsWith("alpha*="))
                .map((statement) => statement.substring("alpha*=".length));
        };

        it.each(Languages)("in %s, reads the red channel, or the alpha channel when selected", (_language, source, platformName) => {
            const opacityFactors = (defines: string[]) => alphaFactors(source, defines, platformName).filter((factor) => factor.includes("opacityFromTexture"));
            expect(opacityFactors(["GEOMETRY_OPACITY"])).toEqual(["opacityFromTexture.r"]);
            expect(opacityFactors(["GEOMETRY_OPACITY", "GEOMETRY_OPACITY_FROM_TEXTURE_ALPHA"])).toEqual(["opacityFromTexture.a"]);
            // Without a geometry opacity texture, the selection reads nothing.
            expect(opacityFactors(["GEOMETRY_OPACITY_FROM_TEXTURE_ALPHA"])).toEqual([]);
        });
    });
});
