import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { OpenPBRMaterial, type OpenPBRMaterialDefines } from "core/Materials/PBR/openpbrMaterial";
import { CubeTexture } from "core/Materials/Textures/cubeTexture";
import { Texture } from "core/Materials/Textures/texture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateSphere } from "core/Meshes/Builders/sphereBuilder";
import { Scene } from "core/scene";
import { openpbrEnvironmentLighting } from "core/Shaders/ShadersInclude/openpbrEnvironmentLighting";
import { openpbrIblFunctions } from "core/Shaders/ShadersInclude/openpbrIblFunctions";
import { openpbrEnvironmentLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrEnvironmentLighting";
import { openpbrIblFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrIblFunctions";
// Loaded up front so the effect that isReadyForSubMesh starts does not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

describe("OpenPBR transmission with a local cubemap environment", () => {
    let engine: Engine;
    let scene: Scene;
    let environment: CubeTexture;

    beforeEach(() => {
        vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
        engine = new NullEngine();
        scene = new Scene(engine);
        // Delayed loading keeps the constructor from requesting the faces.
        scene.useDelayedTextureLoading = true;
        environment = new CubeTexture("environment", scene);
        scene.useDelayedTextureLoading = false;
        vi.spyOn(environment, "isReadyOrNotBlocking").mockReturnValue(true);
        environment.boundingBoxSize = new Vector3(5, 5, 5);
        scene.environmentTexture = environment;
    });

    afterEach(() => {
        engine.dispose();
        vi.restoreAllMocks();
    });

    function prepareDefines(): OpenPBRMaterialDefines {
        const material = new OpenPBRMaterial("material", scene);
        material.transmissionWeight = 1;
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

    // The refraction takes the refracted view direction before mapping it.
    const refractedDirection = /iblRefractionDirection(?::vec3f)?=refractedViewVector;/;

    const languages = [
        {
            language: "GLSL",
            platformName: "WEBGL2",
            environmentLighting: openpbrEnvironmentLighting.shader,
            iblFunctions: openpbrIblFunctions.shader,
            refraction: "createReflectionCoordsFromDirection(vPositionW,iblRefractionDirection)",
            parallaxCorrection: "parallaxCorrectNormal(vPositionW,directionW,vReflectionSize,vReflectionPosition)",
        },
        {
            language: "WGSL",
            platformName: "WEBGPU",
            environmentLighting: openpbrEnvironmentLightingWGSL.shader,
            iblFunctions: openpbrIblFunctionsWGSL.shader,
            refraction: "createReflectionCoordsFromDirection(fragmentInputs.vPositionW,iblRefractionDirection)",
            parallaxCorrection: "parallaxCorrectNormal(vPositionW,directionW,uniforms.vReflectionSize,uniforms.vReflectionPosition)",
        },
    ];

    it.each(languages)(
        "in $language, parallax-corrects the refracted direction with the reflection's box",
        ({ platformName, environmentLighting, iblFunctions, refraction, parallaxCorrection }) => {
            const defines = prepareDefines();

            expect(defines.REFLECTIONMAP_CUBIC).toBe(true);
            expect(defines.USE_LOCAL_REFLECTIONMAP_CUBIC).toBe(true);
            expect(defines.REFRACTED_ENVIRONMENT).toBe(true);
            // The deprecated define is kept for compatibility but is never set, so it emits no #define.
            expect(defines.REFRACTED_ENVIRONMENT_LOCAL_CUBE).toBe(false);
            expect(defines.toString()).not.toContain("REFRACTED_ENVIRONMENT_LOCAL_CUBE");
            // The refraction maps its direction with the reflection's function, which corrects it with the reflection's box.
            const lighting = preprocess(environmentLighting, platformName, defines);
            expect(lighting).toMatch(refractedDirection);
            expect(lighting).toContain(refraction);
            expect(lighting).not.toMatch(/refractionSize|refractionPosition/);
            expect(preprocess(iblFunctions, platformName, defines)).toContain(parallaxCorrection);
        }
    );

    it.each(languages)(
        "in $language, doesn't parallax-correct the refraction of a cubemap that isn't sampled as a local cube",
        ({ platformName, environmentLighting, iblFunctions, refraction }) => {
            // A skybox-mode cube texture with a bounding box: the reflection declares and uses no box uniforms.
            environment.coordinatesMode = Constants.TEXTURE_SKYBOX_MODE;

            const defines = prepareDefines();

            expect(defines.REFLECTIONMAP_CUBIC).toBe(false);
            expect(defines.REFRACTED_ENVIRONMENT).toBe(true);
            const lighting = preprocess(environmentLighting, platformName, defines);
            expect(lighting).toMatch(refractedDirection);
            expect(lighting).toContain(refraction);
            expect(preprocess(iblFunctions, platformName, defines)).not.toContain("parallaxCorrectNormal");
        }
    );
});
