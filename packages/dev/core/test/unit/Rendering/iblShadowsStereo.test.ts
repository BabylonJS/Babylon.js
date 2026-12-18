import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Shaders/pass.fragment";
import "core/Shaders/iblShadowAccumulation.fragment";
import "core/Shaders/procedural.vertex";
import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { ProceduralTexture } from "core/Materials/Textures/Procedurals/proceduralTexture";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { type Texture } from "core/Materials/Textures/texture";
import { Constants } from "core/Engines/constants";
import { Vector3, type Vector4 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { Observable } from "core/Misc/observable";
import { _IblShadowsAccumulationPass } from "core/Rendering/IBLShadows/iblShadowsAccumulationPass";
import { IBLShadowsPluginMaterial } from "core/Rendering/IBLShadows/iblShadowsPluginMaterial";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Scene } from "core/scene";
import { CreateOffAxisStereoCamera } from "../PostProcesses/helpers/stereoCameras";

const Width = 256;
const Height = 128;

describe("IBL shadows plugin with the eyes of a stereo camera", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: Width, renderHeight: Height, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function bindViewport(plugin: IBLShadowsPluginMaterial): number[] {
        const updateFloat4 = vi.fn();
        const uniformBuffer = { bindTexture: vi.fn(), updateFloat4, updateFloat: vi.fn(), updateFloat2: vi.fn() };
        plugin.bindForSubMesh(uniformBuffer as never);
        const call = updateFloat4.mock.calls.find((args) => args[0] === "iblShadowsViewport")!;
        return call.slice(1);
    }

    function createPlugin(): IBLShadowsPluginMaterial {
        const material = new StandardMaterial("material", scene);
        const plugin = new IBLShadowsPluginMaterial(material);
        plugin.isEnabled = true;
        plugin.iblShadowsTexture = new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene).getInternalTexture()!;
        return plugin;
    }

    it("samples the shadows of the pipeline in the viewport the material renders in (the shadows of the eye fill the texture)", () => {
        const plugin = createPlugin();
        plugin._shadowsFillTexture = true;

        engine.setViewport(new Viewport(0, 0, 1, 1));
        expect(bindViewport(plugin)).toEqual([0, 0, Width, Height]);

        // the right eye of a side by side rig
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        expect(bindViewport(plugin)).toEqual([Width / 2, 0, Width / 2, Height]);
        engine.setViewport(new Viewport(0, 0, 0.5, 1));
        expect(bindViewport(plugin)).toEqual([0, 0, Width / 2, Height]);
    });

    it("samples the shadows of a frame graph over the whole render target (the eyes render side by side in its textures)", () => {
        const plugin = createPlugin();

        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        expect(bindViewport(plugin)).toEqual([0, 0, Width, Height]);
    });

    it("computes the texture coordinates relative to the viewport in GLSL and WGSL", () => {
        const plugin = createPlugin();
        for (const language of [ShaderLanguage.GLSL, ShaderLanguage.WGSL]) {
            const code = Object.values(plugin.getCustomCode("fragment", language)!).join("\n");
            expect(code).toContain("iblShadowsViewport.xy) / ");
            expect(code).not.toContain("renderTargetSize");
            const uniforms = plugin.getUniforms(language);
            expect(uniforms.ubo).toContainEqual({ name: "iblShadowsViewport", size: 4, type: "vec4" });
        }
    });

    it("does not render the shadows of one view under multiview", () => {
        const plugin = createPlugin();
        const defines = { RENDER_WITH_IBL_SHADOWS: false, COLORED_IBL_SHADOWS: false, MULTIVIEW: false };

        plugin.prepareDefines(defines as never);
        expect(defines.RENDER_WITH_IBL_SHADOWS).toBe(true);

        defines.MULTIVIEW = true;
        plugin.prepareDefines(defines as never);
        expect(defines.RENDER_WITH_IBL_SHADOWS).toBe(false);
    });
});

describe("IBL shadows accumulation with the eyes of a stereo camera", () => {
    let engine: NullEngine;
    let scene: Scene;
    let pass: _IblShadowsAccumulationPass;
    let rendered: Array<{ texture: ProceduralTexture; old?: Texture; prevPosition?: Texture; parameters?: Vector4 }>;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: Width, renderHeight: Height, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        const dummy = new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene);
        const position = new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene);
        const geometryBufferRenderer = {
            getTextureIndex: () => 0,
            getGBuffer: () => ({ textures: [position], onAfterRenderObservable: new Observable() }),
        };
        Object.defineProperty(scene, "geometryBufferRenderer", { value: geometryBufferRenderer, configurable: true });
        const pipeline = { onVoxelizationCompleteObservable: new Observable(), _getSpatialBlurTexture: () => dummy, voxelGridSize: 1, _dummyTexture2d: dummy };
        vi.spyOn(ProceduralTexture.prototype, "isReady").mockReturnValue(true);
        vi.spyOn(ProceduralTexture.prototype, "getEffect").mockReturnValue({ isReady: () => true } as never);
        rendered = [];
        vi.spyOn(ProceduralTexture.prototype, "render").mockImplementation(function (this: ProceduralTexture) {
            const textures = (this as unknown as { _textures: Record<string, Texture> })._textures;
            const vectors = (this as unknown as { _vectors4: Record<string, Vector4> })._vectors4;
            rendered.push({
                texture: this,
                old: textures["oldAccumulationSampler"],
                prevPosition: textures["prevPositionSampler"],
                parameters: vectors["accumulationParameters"]?.clone(),
            });
        });
        pass = new _IblShadowsAccumulationPass(scene, pipeline as never);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        pass.dispose();
        scene.dispose();
        engine.dispose();
    });

    function accumulate(camera: Camera) {
        scene._activeCamera = camera;
        rendered.length = 0;
        (pass as unknown as { _render: () => void })._render();
        const output = rendered.find((r) => r.texture === pass.getOutputTexture())!;
        const copies = rendered.filter((r) => r.texture !== pass.getOutputTexture()).map((r) => r.texture);
        return { old: output.old!, prevPosition: output.prevPosition!, reset: output.parameters!.y, remanence: output.parameters!.x, copies };
    }

    it("keeps a history per eye, each eye accumulating with its own previous accumulation and positions", () => {
        const { left, right } = CreateOffAxisStereoCamera(scene);

        const left1 = accumulate(left);
        const right1 = accumulate(right);
        // the first eye accumulates as a camera without rig (the pass consumed its initial reset when it was created), the other eye starts
        // its own history
        expect(left1.reset).toBe(0);
        expect(right1.reset).toBe(1);
        expect(right1.old).not.toBe(left1.old);
        expect(right1.prevPosition).not.toBe(left1.prevPosition);
        // after its accumulation, each eye copies its accumulation and its positions into its history
        expect(left1.copies).toEqual([left1.old, left1.prevPosition]);
        expect(right1.copies).toEqual([right1.old, right1.prevPosition]);

        const left2 = accumulate(left);
        const right2 = accumulate(right);
        expect(left2.old).toBe(left1.old);
        expect(right2.old).toBe(right1.old);
        expect(left2.reset).toBe(0);
        expect(right2.reset).toBe(0);

        // a reset (a resize) resets each eye
        pass.reset = true;
        expect(accumulate(left).reset).toBe(1);
        expect(accumulate(right).reset).toBe(1);
        expect(accumulate(left).reset).toBe(0);
    });

    it("detects the movement of each eye", () => {
        const { left, right } = CreateOffAxisStereoCamera(scene);
        accumulate(left);
        accumulate(right);
        const still = accumulate(left).remanence;
        accumulate(right);

        // the right eye moves (its view matrix changes): it accumulates as moving, the left eye does not
        right.getViewMatrix(true);
        expect(accumulate(left).remanence).toBe(still);
        expect(accumulate(right).remanence).not.toBe(still);
        expect(accumulate(right).remanence).toBe(still);

        // the camera tells the pass it moves: each eye accumulates once as moving
        pass.isMoving = true;
        expect(accumulate(left).remanence).not.toBe(still);
        expect(accumulate(right).remanence).not.toBe(still);
        expect(accumulate(left).remanence).toBe(still);
    });

    it("accumulates a camera without rig with one history, as before", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        const first = accumulate(camera);
        const second = accumulate(camera);

        // the pass consumed its initial reset when it was created
        expect(first.reset).toBe(0);
        expect(second.reset).toBe(0);
        expect(second.old).toBe(first.old);
        const internals = pass as unknown as { _oldAccumulationCopy: ProceduralTexture; _oldPositionCopy: ProceduralTexture };
        expect(first.old).toBe(internals._oldAccumulationCopy);
        expect(first.prevPosition).toBe(internals._oldPositionCopy);
    });

    it("releases the history of an eye with the eye", () => {
        const { left, right } = CreateOffAxisStereoCamera(scene);
        accumulate(left);
        const history = accumulate(right).old;
        const dispose = vi.spyOn(history, "dispose");

        right.dispose();

        expect(dispose).toHaveBeenCalled();
    });

    it("drops the accumulation of the eye taking over the copies of an eye that went away, until both are written for it", () => {
        const { camera, left, right } = CreateOffAxisStereoCamera(scene);
        accumulate(left);
        accumulate(right);
        expect(accumulate(left).reset).toBe(0);
        expect(accumulate(right).reset).toBe(0);

        // the eyes are replaced (an XR session reports its views again), the camera stays the active head
        camera.setCameraRigMode(FreeCamera.RIG_MODE_NONE, {});
        camera.setCameraRigMode(FreeCamera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
        const [newLeft, newRight] = camera.rigCameras;
        const internals = pass as unknown as { _oldAccumulationCopy: ProceduralTexture };

        // the new left eye gets the copies the old left eye wrote: it does not accumulate over them
        const takenOver = accumulate(newLeft);
        expect(takenOver.old).toBe(internals._oldAccumulationCopy);
        expect(takenOver.reset).toBe(1);
        expect(accumulate(newRight).reset).toBe(1);
        expect(accumulate(newLeft).reset).toBe(0);
        expect(accumulate(newRight).reset).toBe(0);

        // a copy that cannot be written keeps the accumulation of the eye dropped
        const positionCopy = accumulate(newLeft).prevPosition as ProceduralTexture;
        // (isReady is mocked for every procedural texture: this one gets its own)
        Object.defineProperty(positionCopy, "isReady", { value: () => false, configurable: true });
        accumulate(newLeft);
        expect(accumulate(newLeft).reset).toBe(1);
        delete (positionCopy as unknown as { isReady?: unknown }).isReady;
        accumulate(newLeft);
        expect(accumulate(newLeft).reset).toBe(0);
    });
});
