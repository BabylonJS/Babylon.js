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
import { openpbrEnvironmentLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrEnvironmentLighting";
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

    it("parallax-corrects the refraction when the reflection is", () => {
        const defines = prepareDefines();

        expect(defines.REFLECTIONMAP_CUBIC).toBe(true);
        expect(defines.USE_LOCAL_REFLECTIONMAP_CUBIC).toBe(true);
        expect(defines.REFRACTED_ENVIRONMENT).toBe(true);
        expect(defines.REFRACTED_ENVIRONMENT_LOCAL_CUBE).toBe(true);
    });

    it("doesn't parallax-correct the refraction of a cubemap that isn't sampled as a local cube", () => {
        // A skybox-mode cube texture with a bounding box: the reflection declares and uses no box uniforms.
        environment.coordinatesMode = Constants.TEXTURE_SKYBOX_MODE;

        const defines = prepareDefines();

        expect(defines.REFLECTIONMAP_CUBIC).toBe(false);
        expect(defines.REFRACTED_ENVIRONMENT).toBe(true);
        expect(defines.REFRACTED_ENVIRONMENT_LOCAL_CUBE).toBe(false);
    });

    it.each([
        ["GLSL", openpbrEnvironmentLighting.shader, "WEBGL2", "parallaxCorrectNormal(vPositionW,iblRefractionCoords,vReflectionSize,vReflectionPosition)"],
        [
            "WGSL",
            openpbrEnvironmentLightingWGSL.shader,
            "WEBGPU",
            "parallaxCorrectNormal(fragmentInputs.vPositionW,iblRefractionCoords,uniforms.vReflectionSize,uniforms.vReflectionPosition)",
        ],
    ])("in %s, parallax-corrects the refracted direction with the reflection's box", (_language, source, platformName, expectedCall) => {
        const options = {
            defines: prepareDefines().toString().split("\n"),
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
        code = code.replace(/\s+/g, "");

        expect(code).toContain(expectedCall);
        expect(code).not.toMatch(/refractionSize|refractionPosition/);
    });
});
