import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { EXRCubeTexture } from "core/Materials/Textures/exrCubeTexture";
import { HDRCubeTexture } from "core/Materials/Textures/hdrCubeTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

describe.each([
    { name: "HDRCubeTexture", type: HDRCubeTexture, url: "environment.hdr" },
    { name: "EXRCubeTexture", type: EXRCubeTexture, url: "environment.exr" },
])("$name local cubemap settings", ({ type, url }) => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        // Keep the textures from requesting their files
        scene.useDelayedTextureLoading = true;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function CreateLocalCubemap() {
        const texture = new type(url, scene, 128);
        texture.boundingBoxPosition = new Vector3(1, 2, 3);
        texture.boundingBoxSize = new Vector3(10, 20, 30);
        texture.rotationY = 0.5;
        return texture;
    }

    it("keeps the bounding box through serialize and Parse", () => {
        const serialized = CreateLocalCubemap().serialize();

        expect(serialized.boundingBoxPosition).toEqual([1, 2, 3]);
        expect(serialized.boundingBoxSize).toEqual([10, 20, 30]);

        const parsed = type.Parse(serialized, scene, "")!;

        expect(parsed.boundingBoxPosition.asArray()).toEqual([1, 2, 3]);
        expect(parsed.boundingBoxSize.asArray()).toEqual([10, 20, 30]);
        expect(parsed.rotationY).toBe(0.5);
    });

    it("does not write a bounding box size that was never set", () => {
        const serialized = new type(url, scene, 128).serialize();

        expect(serialized.boundingBoxSize).toBeUndefined();
        expect(type.Parse(serialized, scene, "")!.boundingBoxSize).toBeUndefined();
    });

    it("keeps the bounding box when cloned", () => {
        const texture = CreateLocalCubemap();
        const clone = texture.clone();

        expect(clone.boundingBoxPosition.asArray()).toEqual([1, 2, 3]);
        expect(clone.boundingBoxSize.asArray()).toEqual([10, 20, 30]);

        // Skyboxes cloned from a rotated environment stay unrotated
        expect(clone.rotationY).toBe(0);

        // The clone has its own vectors
        expect(clone.boundingBoxPosition).not.toBe(texture.boundingBoxPosition);
        expect(clone.boundingBoxSize).not.toBe(texture.boundingBoxSize);
    });
});
