import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { ShaderStore } from "core/Engines/shaderStore";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Viewport } from "core/Maths/math.viewport";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";

import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/openpbr.fragment";
import "core/Shaders/pbr.fragment";
import "core/Shaders/imageProcessing.fragment";
import "core/ShadersWGSL/openpbr.fragment";
import "core/ShadersWGSL/default.fragment";
import "core/ShadersWGSL/imageProcessing.fragment";

// What is indexed by the position of a fragment on the screen (blue noise, dithering, vignette) must be indexed relative to the viewport:
// eyes rendered side by side in one framebuffer then get the same pattern at the same place in each eye.
describe("Scene viewport info", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        // with uniform buffers (which multiview implies)
        engine = new NullEngine({ renderWidth: 128, renderHeight: 64, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const viewportInfo = (update: ReturnType<typeof vi.spyOn>) => {
        const call = update.mock.calls.filter((args: any[]) => args[0] === "viewportInfo").pop();
        return call ? call.slice(1, 5) : null;
    };

    it("writes the viewport of the pass to the scene UBO: its origin and the inverse of its size", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        scene.activeCamera = camera;
        const update = vi.spyOn(scene.getSceneUniformBuffer(), "updateFloat4");

        // the whole canvas: as before (gl_FragCoord * (1 / size))
        engine.setViewport(new Viewport(0, 0, 1, 1));
        scene.finalizeSceneUbo();
        expect(viewportInfo(update)).toEqual([0, 0, 1 / 128, 1 / 64]);

        // the right half
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        scene.finalizeSceneUbo();
        expect(viewportInfo(update)).toEqual([64, 0, 1 / 64, 1 / 64]);
    });

    it("binds the viewport of each eye rendered side by side", async () => {
        const head = new FreeCamera("head", Vector3.Zero(), scene);
        head.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        const eyes = [0, 1].map((index) => {
            const eye = new TargetCamera(`eye${index}`, Vector3.Zero(), scene);
            eye.isRigCamera = true;
            eye.rigParent = head;
            eye.viewport = new Viewport(index * 0.5, 0, 0.5, 1);
            return eye;
        });
        head._rigCameras = eyes;
        scene.activeCamera = head;
        const mesh = CreateBox("box", {}, scene);
        mesh.position.z = 3;
        mesh.material = new StandardMaterial("material", scene);
        await scene.whenReadyAsync();

        const bound: Array<{ eye: number; info: number[] }> = [];
        const finalize = scene.finalizeSceneUbo.bind(scene);
        vi.spyOn(scene, "finalizeSceneUbo").mockImplementation(() => {
            const ubo = finalize();
            const eye = eyes.indexOf(scene.activeCamera as TargetCamera);
            if (eye >= 0) {
                bound.push({
                    eye,
                    info: Array.from((ubo as any)._bufferData.subarray((ubo as any)._uniformLocations["viewportInfo"], (ubo as any)._uniformLocations["viewportInfo"] + 4)),
                });
            }
            return ubo;
        });
        scene.render();

        expect(new Set(bound.map(({ eye }) => eye))).toEqual(new Set([0, 1]));
        for (const { eye, info } of bound) {
            expect(info).toEqual([eye * 64, 0, 1 / 64, 1 / 64]);
        }
    });

    it("binds the viewport without uniform buffers", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        scene.activeCamera = camera;
        const effect = { setFloat4: vi.fn() } as any;
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        scene._bindViewportInfo(effect);
        expect(effect.setFloat4).toHaveBeenCalledWith("viewportInfo", 64, 0, 1 / 64, 1 / 64);
    });

    describe("shaders", () => {
        // Babylon's shader preprocessor (includes, #if) over a shader
        const preprocess = (shader: string, defines: string[], wgsl = false) => {
            const options = {
                defines,
                indexParameters: { maxSimultaneousLights: 4 },
                isFragment: true,
                shouldUseHighPrecisionShader: true,
                supportsUniformBuffers: true,
                shadersRepository: "",
                includesShadersStore: wgsl ? ShaderStore.IncludesShadersStoreWGSL : ShaderStore.IncludesShadersStore,
                processor: null,
                version: "300",
                platformName: wgsl ? "WEBGPU" : "WEBGL2",
                processingContext: null,
            } as unknown as _IProcessingOptions;
            let code = "";
            PreProcess((wgsl ? ShaderStore.ShadersStoreWGSL : ShaderStore.ShadersStore)[shader + "PixelShader"], options, (result) => (code = result), engine);
            return code.replace(/\s+/g, "");
        };

        it.each([
            ["GLSL", false, "TEXRD(blueNoiseSampler,(gl_FragCoord.xy-viewportInfo.xy)/256.0)"],
            ["WGSL", true, "textureSample(blueNoiseSampler,blueNoiseSamplerSampler,(fragmentInputs.position.xy-scene.viewportInfo.xy)/256.0)"],
        ])("indexes the blue noise of OpenPBR from the viewport (%s)", (_language, wgsl, expected) => {
            for (const ubo of wgsl ? [true] : [true, false]) {
                const defines = ["#define ANISOTROPIC", ...(ubo ? ["#define UBO"] : [])];
                expect(preprocess("openpbr", defines, wgsl)).toContain(expected);
            }
        });

        it.each([
            ["GLSL", false, ["(gl_FragCoord.xy-viewportInfo.xy)*viewportInfo.zw", "getRand((gl_FragCoord.xy-viewportInfo.xy)*viewportInfo.zw)"]],
            [
                "WGSL",
                true,
                ["(fragmentInputs.position.xy-scene.viewportInfo.xy)*scene.viewportInfo.zw", "getRand((fragmentInputs.position.xy-scene.viewportInfo.xy)*scene.viewportInfo.zw)"],
            ],
        ])("dithers and vignettes from the viewport in the materials, not in the post-process (%s)", (_language, wgsl, expected) => {
            const defines = ["#define IMAGEPROCESSING", "#define DITHER", "#define VIGNETTE", "#define VIGNETTEBLENDMODEMULTIPLY", "#define UBO"];
            for (const shader of ["default", "openpbr"]) {
                const code = preprocess(shader, defines, wgsl);
                for (const part of expected) {
                    expect(code).toContain(part);
                }
            }
            // the post-process has no viewport of the scene: as before
            const postProcess = preprocess("imageProcessing", defines, wgsl);
            expect(postProcess).not.toContain("viewportInfo");
            expect(postProcess).toContain(wgsl ? "getRand(fragmentInputs.position.xy*uniforms.vInverseScreenSize)" : "getRand(gl_FragCoord.xy*vInverseScreenSize)");
        });
    });
});
