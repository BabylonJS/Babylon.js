import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { PrePassRenderTarget } from "core/Materials/Textures/prePassRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("PrePassRenderTarget size", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: FreeCamera;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 640, renderHeight: 360, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine.getCaps().drawBuffersExtension = true;
        scene = new Scene(engine);
        camera = new FreeCamera("camera", Vector3.Zero(), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // The prepass renderer selects the target of the scene for a camera by the size of the camera's output, and records that output on
    // the target (see prePassRendererSceneTargets.test.ts): the target then follows the output, or the canvas, when it is resized.
    it("sizes a scene pre-pass for the output it renders for and returns to the canvas", () => {
        const prePass = new PrePassRenderTarget("scene pre-pass", null, { width: 640, height: 360 }, 0, scene);
        const eye = new RenderTargetTexture("camera output", { width: 96, height: 128 }, scene);
        prePass._output = eye;
        prePass._checkSize();
        expect([prePass.getRenderWidth(), prePass.getRenderHeight()]).toEqual([96, 128]);
        expect(prePass._internalTextureDirty).toBe(true);

        prePass._internalTextureDirty = false;
        prePass._checkSize();
        expect(prePass._internalTextureDirty).toBe(false);
        eye.resize({ width: 160, height: 128 });
        prePass._checkSize();
        expect([prePass.getRenderWidth(), prePass.getRenderHeight()]).toEqual([160, 128]);

        prePass._output = null;
        prePass._checkSize();
        expect([prePass.getRenderWidth(), prePass.getRenderHeight()]).toEqual([640, 360]);
    });

    it("does not follow the output of the active camera by itself", () => {
        const prePass = new PrePassRenderTarget("scene pre-pass", null, { width: 640, height: 360 }, 0, scene);
        camera.outputRenderTarget = new RenderTargetTexture("camera output", 128, scene);
        prePass._checkSize();
        expect([prePass.getRenderWidth(), prePass.getRenderHeight()]).toEqual([640, 360]);
        expect(prePass._internalTextureDirty).toBe(false);
    });

    it("falls back to canvas dimensions when the destination has no framebuffer", () => {
        const target = new RenderTargetTexture("pending", 80, scene, { delayAllocation: true });
        const prePass = new PrePassRenderTarget("offscreen pre-pass", target, 32, 0, scene);
        camera.outputRenderTarget = new RenderTargetTexture("other output", 128, scene);
        prePass._checkSize();
        expect([prePass.getRenderWidth(), prePass.getRenderHeight()]).toEqual([640, 360]);
    });

    it("sizes an independent render target's pre-pass from that target, not the active camera", () => {
        camera.outputRenderTarget = new RenderTargetTexture("camera output", 128, scene);
        const target = new RenderTargetTexture("offscreen", { width: 80, height: 60 }, scene);
        const prePass = new PrePassRenderTarget("offscreen pre-pass", target, 128, 0, scene);
        prePass._checkSize();
        expect([prePass.getRenderWidth(), prePass.getRenderHeight()]).toEqual([80, 60]);
        scene.activeCamera = null;
        target.resize(32);
        prePass._checkSize();
        expect([prePass.getRenderWidth(), prePass.getRenderHeight()]).toEqual([32, 32]);
    });
});
