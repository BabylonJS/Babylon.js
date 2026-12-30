/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Texture } from "core/Materials/Textures/texture";
import { VideoTexture } from "core/Materials/Textures/videoTexture";
import { Scene } from "core/scene";

describe("VideoTexture dispose", () => {
    let engine: NullEngine;
    let scene: Scene;
    let video: HTMLVideoElement;

    beforeEach(() => {
        engine = new NullEngine();
        // The null engine has no dynamic and video textures
        engine.createDynamicTexture = vi.fn(() => new InternalTexture(engine, InternalTextureSource.Dynamic));
        engine.updateVideoTexture = vi.fn();
        scene = new Scene(engine);

        video = document.createElement("video");
        vi.spyOn(video, "pause");
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("does not react to the size changes of an independent video any more, and does not pause it", () => {
        const texture = new VideoTexture("video", video, scene, false, false, Texture.BILINEAR_SAMPLINGMODE, { independentVideoSource: true });
        video.dispatchEvent(new Event("canplay"));
        video.dispatchEvent(new Event("resize"));
        expect(engine.createDynamicTexture).toHaveBeenCalledTimes(2);

        texture.dispose();
        video.dispatchEvent(new Event("resize"));

        expect(engine.createDynamicTexture).toHaveBeenCalledTimes(2);
        expect(video.pause).not.toHaveBeenCalled();
    });
});
