/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { VideoTexture } from "core/Materials/Textures/videoTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

describe("VideoTexture of a paused video", () => {
    let engine: NullEngine;
    let scene: Scene;
    let video: HTMLVideoElement;
    let texture: VideoTexture;

    beforeEach(() => {
        engine = new NullEngine();
        // The null engine has no dynamic and video textures
        engine.createDynamicTexture = vi.fn(() => new InternalTexture(engine, InternalTextureSource.Dynamic));
        engine.updateVideoTexture = vi.fn();
        scene = new Scene(engine);
        new FreeCamera("camera", Vector3.Zero(), scene);

        video = document.createElement("video");
        texture = new VideoTexture("video", video, scene);
        video.dispatchEvent(new Event("canplay"));
        scene.render();
        vi.mocked(engine.updateVideoTexture).mockClear();
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("takes the picture of the pause, also when no mesh shows the texture, until it is disposed", () => {
        video.dispatchEvent(new Event("pause"));
        expect(engine.updateVideoTexture).toHaveBeenCalledTimes(1);

        texture.dispose();
        video.dispatchEvent(new Event("pause"));
        expect(engine.updateVideoTexture).toHaveBeenCalledTimes(1);
    });

    it("takes the pictures of a pause and of a seek in a frame that already updated the texture", () => {
        texture.update();
        expect(engine.updateVideoTexture).toHaveBeenCalledTimes(1);

        video.dispatchEvent(new Event("pause"));
        expect(engine.updateVideoTexture).toHaveBeenCalledTimes(2);

        video.dispatchEvent(new Event("seeked"));
        expect(engine.updateVideoTexture).toHaveBeenCalledTimes(3);
    });
});
