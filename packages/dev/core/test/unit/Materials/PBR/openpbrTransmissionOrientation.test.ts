import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { OpenPBRMaterial, type OpenPBRMaterialDefines } from "core/Materials/PBR/openpbrMaterial";
import { CubeTexture } from "core/Materials/Textures/cubeTexture";
import { Texture } from "core/Materials/Textures/texture";
import { CreateSphere } from "core/Meshes/Builders/sphereBuilder";
import { Scene } from "core/scene";
import { openpbrEnvironmentLighting } from "core/Shaders/ShadersInclude/openpbrEnvironmentLighting";
import { openpbrIblFunctions } from "core/Shaders/ShadersInclude/openpbrIblFunctions";
import { reflectionFunction } from "core/Shaders/ShadersInclude/reflectionFunction";
import { openpbrEnvironmentLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrEnvironmentLighting";
import { openpbrIblFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrIblFunctions";
import { reflectionFunctionWGSL } from "core/ShadersWGSL/ShadersInclude/reflectionFunction";
// Loaded up front so the effect that isReadyForSubMesh starts does not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

describe("OpenPBR environment refraction orientation", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
        engine = new NullEngine();
        scene = new Scene(engine);
        // A right-handed scene and an inverted cubic map: the reflection flips both Z and Y.
        scene.useRightHandedSystem = true;
        // Delayed loading keeps the constructor from requesting the faces.
        scene.useDelayedTextureLoading = true;
        const environment = new CubeTexture("environment", scene);
        scene.useDelayedTextureLoading = false;
        vi.spyOn(environment, "isReadyOrNotBlocking").mockReturnValue(true);
        environment.coordinatesMode = Constants.TEXTURE_INVCUBIC_MODE;
        environment.rotationY = Math.PI / 2;
        scene.environmentTexture = environment;
    });

    afterEach(() => {
        engine.dispose();
        vi.restoreAllMocks();
    });

    function prepareDefines(setUp: (material: OpenPBRMaterial) => void = () => {}): OpenPBRMaterialDefines {
        const material = new OpenPBRMaterial("material", scene);
        material.transmissionWeight = 1;
        setUp(material);
        const mesh = CreateSphere("sphere", {}, scene);
        mesh.material = material;
        material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
        return mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
    }

    function preprocess(source: string, platformName: string, defines: OpenPBRMaterialDefines): string {
        const options = {
            defines: defines.toString().split("\n"),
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
        return code.replace(/\s+/g, "");
    }

    const languages = [
        {
            language: "GLSL",
            platformName: "WEBGL2",
            environmentLighting: openpbrEnvironmentLighting.shader,
            iblFunctions: openpbrIblFunctions.shader,
            reflectionFunction: reflectionFunction.shader,
            positionW: "vPositionW",
            rotation: "coords=vec3(reflectionMatrix*vec4(direction,0));",
        },
        {
            language: "WGSL",
            platformName: "WEBGPU",
            environmentLighting: openpbrEnvironmentLightingWGSL.shader,
            iblFunctions: openpbrIblFunctionsWGSL.shader,
            reflectionFunction: reflectionFunctionWGSL.shader,
            positionW: "fragmentInputs.vPositionW",
            rotation: "coords:vec3f=(reflectionMatrix*vec4f(direction,0)).xyz;",
        },
    ];

    it("flips the refraction for opposite Z and an inverted cubic map with the reflection's defines", () => {
        const defines = prepareDefines();

        expect(defines.REFRACTED_ENVIRONMENT).toBe(true);
        expect(defines.REFLECTIONMAP_CUBIC).toBe(true);
        expect(defines.REFLECTIONMAP_OPPOSITEZ).toBe(true);
        expect(defines.INVERTCUBICMAP).toBe(true);
        // The deprecated define is kept for compatibility but is never set, so it emits no #define.
        expect(defines.REFRACTED_ENVIRONMENT_OPPOSITEZ).toBe(false);
        expect(defines.toString()).toContain("#define REFRACTED_ENVIRONMENT\n");
        expect(defines.toString()).not.toContain("REFRACTED_ENVIRONMENT_OPPOSITEZ");
    });

    it.each(languages)(
        "in $language, maps each refracted direction as the reflection maps its own: rotated, then flipped",
        ({ platformName, environmentLighting, iblFunctions, reflectionFunction, positionW, rotation }) => {
            const defines = prepareDefines();
            const dispersionDefines = prepareDefines((material) => (material.transmissionDispersionScale = 1));
            expect(dispersionDefines.DISPERSION).toBe(true);

            // The refraction, with and without dispersion, takes the refracted direction and maps it with the helper, and doesn't
            // rotate or flip it itself.
            const lighting = preprocess(environmentLighting, platformName, defines);
            expect(lighting).toMatch(/iblRefractionDirection(?::vec3f)?=refractedViewVector;/);
            expect(lighting).toContain(`createReflectionCoordsFromDirection(${positionW},iblRefractionDirection)`);
            expect(lighting).not.toMatch(/iblRefractionCoords\.z\*=|reflectionMatrix\*vec4f?\(iblRefractionCoords/);
            const dispersionLighting = preprocess(environmentLighting, platformName, dispersionDefines);
            expect(dispersionLighting).toMatch(/iblRefractionDirection(?::vec3f)?=refractedViewVectors\[i\];/);
            expect(dispersionLighting).toContain(`createReflectionCoordsFromDirection(${positionW},iblRefractionDirection)`);

            // The helper rotates and flips Y with the reflection's cubic mapping, then flips Z as createReflectionCoords does.
            const functions = preprocess(iblFunctions, platformName, defines);
            const helper = functions.slice(functions.indexOf("createReflectionCoordsFromDirection("));
            const cubicMapping = helper.indexOf("computeCubicCoordsFromDirection(directionW");
            expect(cubicMapping).toBeGreaterThan(0);
            expect(helper.indexOf("reflectionCoords.z*=-1.0")).toBeGreaterThan(cubicMapping);

            const cubic = preprocess(reflectionFunction, platformName, defines);
            const fromDirection = cubic.slice(cubic.indexOf("computeCubicCoordsFromDirection("));
            expect(fromDirection.indexOf(rotation)).toBeGreaterThan(0);
            expect(fromDirection.indexOf("coords.y*=-1.0")).toBeGreaterThan(fromDirection.indexOf(rotation));
        }
    );
});
