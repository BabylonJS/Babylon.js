/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { Texture } from "core/Materials/Textures/texture";
import { VideoTexture } from "core/Materials/Textures/videoTexture";
import { Scene } from "core/scene";

describe("VideoTexture serialization of its format", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const createVideoTexture = (format?: number) =>
        new VideoTexture("video", "video.mp4", scene, false, false, Texture.TRILINEAR_SAMPLINGMODE, { autoPlay: false, autoUpdateTexture: false }, null, format);

    it("parses a video texture with the format of the serialized video texture", () => {
        const source = createVideoTexture(Constants.TEXTUREFORMAT_RG);
        const serialized = JSON.parse(JSON.stringify(source.serialize()));
        expect(serialized.isVideo).toBe(true);
        expect(serialized.format).toBe(Constants.TEXTUREFORMAT_RG);

        const create = vi.spyOn(Texture, "_CreateVideoTexture");
        const parsed = Texture.Parse(serialized, scene, "");
        expect(parsed).toBeInstanceOf(VideoTexture);
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0][8]).toBe(Constants.TEXTUREFORMAT_RG);
        // the video texture keeps it, and writes it again
        expect(parsed!.serialize().format).toBe(Constants.TEXTUREFORMAT_RG);
    });

    it("does not write the RGBA format of a video texture, and parses a video texture without a format as RGBA", () => {
        const serialized = JSON.parse(JSON.stringify(createVideoTexture().serialize()));
        expect(serialized).not.toHaveProperty("format");

        const create = vi.spyOn(Texture, "_CreateVideoTexture");
        const parsed = Texture.Parse(serialized, scene, "");
        expect(parsed).toBeInstanceOf(VideoTexture);
        expect(create.mock.calls[0][8]).toBeUndefined();
        expect(parsed!.serialize()).not.toHaveProperty("format");
    });
});
