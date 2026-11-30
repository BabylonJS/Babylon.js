import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VertexBuffer } from "core/Buffers/buffer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { ShaderStore } from "core/Engines/shaderStore";
import { Effect } from "core/Materials/effect";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

import "core/Rendering/depthRendererSceneComponent";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import "core/ShadersWGSL/depth.fragment";
import "core/Shaders/geometry.vertex";
import "core/ShadersWGSL/geometry.vertex";

describe("Alpha test in the depth passes", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    function preprocess(source: string, defines: string[], isFragment: boolean, includesShadersStore: Record<string, string>, platformName: string): string {
        const options = {
            defines: defines.map((define) => `#define ${define}`),
            indexParameters: {},
            isFragment,
            shouldUseHighPrecisionShader: true,
            supportsUniformBuffers: true,
            shadersRepository: "",
            includesShadersStore,
            processor: null,
            version: "300",
            platformName,
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        } as unknown as _IProcessingOptions;
        let out = "";
        PreProcess(source, options, (code) => (out = code), engine);
        return out;
    }

    describe("DepthRenderer", () => {
        let mesh: Mesh;
        let material: StandardMaterial;
        let texture: RawTexture;

        beforeEach(() => {
            const camera = new FreeCamera("camera", new Vector3(0, 5, -0.001), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;
            mesh = CreateGround("ground", { width: 1, height: 1 }, scene);
            mesh.setVerticesData(VertexBuffer.UV2Kind, mesh.getVerticesData(VertexBuffer.UVKind)!);
            texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
            texture.hasAlpha = true;
            material = new StandardMaterial("mat", scene);
            material.diffuseTexture = texture;
            material.transparencyMode = Material.MATERIAL_ALPHATEST;
            mesh.material = material;
        });

        const createdEffectOptionsAsync = async () => {
            const createEffect = vi.spyOn(engine, "createEffect");
            const depthRenderer = scene.enableDepthRenderer();
            // The depth shaders load asynchronously.
            await vi.waitFor(() => {
                depthRenderer.isReady(mesh.subMeshes[0], false);
                expect(createEffect).toHaveBeenCalled();
            });
            return createEffect.mock.calls[createEffect.mock.calls.length - 1][1] as { defines: string; uniformsNames: string[] };
        };

        it.each([
            [0, false],
            [1, true],
        ])("reads the UV set of the alpha test texture, with coordinates index %d, when the mesh has two", async (coordinatesIndex, definesSecondUVSet) => {
            texture.coordinatesIndex = coordinatesIndex;

            const { defines } = await createdEffectOptionsAsync();
            expect(defines).toContain("#define ALPHATEST");
            expect(defines).toContain("#define UV1");
            // The depth vertex shader reads the second UV set whenever UV2 is defined.
            expect(defines.split("\n").includes("#define UV2")).toBe(definesSecondUVSet);
        });

        it("reads the second UV set of a mesh that has no first one", async () => {
            mesh.removeVerticesData(VertexBuffer.UVKind);

            const { defines } = await createdEffectOptionsAsync();
            const lines = defines.split("\n");
            expect(lines).toContain("#define ALPHATEST");
            expect(lines).not.toContain("#define UV1");
            expect(lines).toContain("#define UV2");
        });

        it("declares the alpha cutoff uniform", async () => {
            const { uniformsNames } = await createdEffectOptionsAsync();
            expect(uniformsNames).toContain("alphaCutOff");
        });

        it("binds the material's alpha cutoff", async () => {
            material.alphaCutOff = 0.25;
            scene.enableDepthRenderer();
            const setFloat = vi.spyOn(Effect.prototype, "setFloat");

            // Count only the depth renderer's effect, so a cutoff bound by another pass can't satisfy the test.
            const depthCutOffs = () =>
                setFloat.mock.calls.filter(([name], call) => name === "alphaCutOff" && (setFloat.mock.contexts[call] as Effect).name === "depth").map(([, value]) => value);
            await vi.waitFor(() => {
                scene.render();
                expect(depthCutOffs()).toContain(0.25);
            });
        });
    });

    describe.each([
        ["GLSL", () => ShaderStore.ShadersStore, () => ShaderStore.IncludesShadersStore, "WEBGL2"],
        ["WGSL", () => ShaderStore.ShadersStoreWGSL, () => ShaderStore.IncludesShadersStoreWGSL, "WEBGPU"],
    ] as const)("%s shaders", (_language, getShaders, getIncludes, platformName) => {
        it("compare the depth alpha test against the alpha cutoff uniform", () => {
            const code = preprocess(getShaders()["depthPixelShader"], ["ALPHATEST"], true, getIncludes(), platformName);
            expect(code).toMatch(/\.a<(uniforms\.)?alphaCutOff/);
            expect(code).not.toContain("<0.4");
        });

        // The preprocessor strips most whitespace from the code.
        const geometryVertex = (defines: string[]) =>
            preprocess(getShaders()["geometryVertexShader"], ["NEED_UV", "UV1", "UV2", "ALPHATEST", ...defines], false, getIncludes(), platformName);

        it("keep the first UV set for a geometry buffer alpha test texture on it, when the mesh has two", () => {
            const code = geometryVertex(["ALPHATEST_UV1"]);
            expect(code).toMatch(/vUV=(vec2\()?\(?(uniforms\.)?diffuseMatrix\*\s*vec4f?\(uvUpdated/);
            expect(code).not.toMatch(/vUV=uv2Updated/);
        });

        it("use the second UV set for a geometry buffer alpha test texture on it", () => {
            const code = geometryVertex(["ALPHATEST_UV2"]);
            expect(code).toMatch(/vUV=(vec2\()?\(?(uniforms\.)?diffuseMatrix\*\s*vec4f?\(uv2Updated/);
        });
    });
});
