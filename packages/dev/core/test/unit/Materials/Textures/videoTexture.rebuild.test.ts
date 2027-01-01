/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Texture } from "core/Materials/Textures/texture";
import { VideoTexture, type VideoTextureSettings } from "core/Materials/Textures/videoTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

describe("VideoTexture after a context loss", () => {
    let engine: NullEngine;
    let scene: Scene;
    let video: HTMLVideoElement;
    let paused: boolean;

    beforeEach(() => {
        engine = new NullEngine();
        // The null engine has no dynamic and video textures. As on the other engines, a dynamic texture is ready once it has a picture
        engine.createDynamicTexture = vi.fn(() => {
            const texture = new InternalTexture(engine, InternalTextureSource.Dynamic);
            engine.getLoadedTexturesCache().push(texture);
            return texture;
        });
        engine.updateVideoTexture = vi.fn((texture) => {
            texture!.isReady = true;
        });
        scene = new Scene(engine);
        new FreeCamera("camera", Vector3.Zero(), scene);

        video = document.createElement("video");
        paused = false;
        vi.spyOn(video, "paused", "get").mockImplementation(() => paused);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // A texture that shows a picture of the video, in a frame that already updated it
    function createTexture(settings: Partial<VideoTextureSettings>): VideoTexture {
        const texture = new VideoTexture("video", video, scene, false, false, Texture.BILINEAR_SAMPLINGMODE, settings);
        video.dispatchEvent(new Event("canplay"));
        scene.render();
        texture.updateTexture(true);
        expect(texture.isReady()).toBe(true);
        vi.mocked(engine.updateVideoTexture).mockClear();
        return texture;
    }

    async function restoreAsync(): Promise<void> {
        const restored = vi.fn();
        engine.onContextRestoredObservable.add(restored);
        engine["_restoreEngineAfterContextLost"](() => {});
        await vi.waitFor(() => expect(restored).toHaveBeenCalledOnce());
    }

    for (const autoUpdateTexture of [true, false]) {
        for (const state of ["playing", "paused"]) {
            it(`shows the picture of a ${state} video again (autoUpdateTexture: ${autoUpdateTexture})`, async () => {
                const texture = createTexture({ autoUpdateTexture });
                paused = state === "paused";

                await restoreAsync();

                expect(engine.updateVideoTexture).toHaveBeenCalledTimes(1);
                expect(vi.mocked(engine.updateVideoTexture).mock.calls[0][0]).toBe(texture.getInternalTexture());
                expect(texture.isReady()).toBe(true);
            });
        }
    }
});
