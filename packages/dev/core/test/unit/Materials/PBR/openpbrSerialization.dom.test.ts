/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { HtmlElementTexture } from "core/Materials/Textures/htmlElementTexture";
import { Texture } from "core/Materials/Textures/texture";
import { VideoTexture } from "core/Materials/Textures/videoTexture";
import { Scene } from "core/scene";
// Serializing a material serializes its image processing configuration, which needs the color curves.
import "core/Materials/colorCurves";

/**
 * Serializing an OpenPBR material writes the textures of its inputs that Texture.Parse recreates, and leaves out those
 * made around an element. These need a DOM for their video and canvas elements.
 */
describe("OpenPBRMaterial serialization of element textures", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const videoSettings = { autoPlay: false, autoUpdateTexture: false, loop: false };

    function serializeWith(texture: Texture | HtmlElementTexture): any {
        const material = new OpenPBRMaterial("mat", scene);
        material.baseColorTexture = texture;
        material.specularRoughnessTexture = new Texture("roughness.png", scene);
        return JSON.parse(JSON.stringify(material.serialize()));
    }

    it("round-trips a video texture loaded from a URL", () => {
        const serialized = serializeWith(new VideoTexture("video", "https://example.invalid/movie.mp4", scene, false, false, Texture.TRILINEAR_SAMPLINGMODE, videoSettings));

        expect(serialized.baseColorTexture).toMatchObject({ isVideo: true, src: "https://example.invalid/movie.mp4" });
        const parsed = OpenPBRMaterial.Parse(serialized, new Scene(engine), "");
        const video = parsed.baseColorTexture as VideoTexture;
        expect(video.getClassName()).toBe("VideoTexture");
        expect(video.video.src).toBe("https://example.invalid/movie.mp4");
        video.dispose();
    });

    it("leaves out a video texture made around a video element", () => {
        const serialized = serializeWith(new VideoTexture("element", document.createElement("video"), scene, false, false, Texture.TRILINEAR_SAMPLINGMODE, videoSettings));

        expect(serialized).not.toHaveProperty("baseColorTexture");
        expect(serialized.specularRoughnessTexture?.name).toBe("roughness.png");
    });

    it("leaves out an element texture", () => {
        const serialized = serializeWith(new HtmlElementTexture("canvas", document.createElement("canvas"), { engine, scene }));

        expect(serialized).not.toHaveProperty("baseColorTexture");
        expect(serialized.specularRoughnessTexture?.name).toBe("roughness.png");
    });
});
