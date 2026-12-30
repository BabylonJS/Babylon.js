import { NullEngine } from "core/Engines/nullEngine";
import { type Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Scene } from "core/scene";
import { GaussianSplattingStream, type ISOGLODMetadata } from "loaders/SPLAT/gaussianSplattingStream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const METADATA: ISOGLODMetadata = {
    lodLevels: 1,
    filenames: ["base/meta.json"],
    tree: { bound: { min: [-1, -1, -1], max: [1, 1, 1] }, lods: { "0": { file: 0, offset: 0, count: 10 } } },
};

describe("Material of a GaussianSplattingStream", () => {
    let engine: NullEngine;
    let scene: Scene;
    let removed: Material[];

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        removed = [];
        scene.onMaterialRemovedObservable.add((material) => removed.push(material));
        vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it.each([false, true])("is disposed with the stream: its own always, the one of the user only on request (%s)", (disposeMaterial) => {
        const stream = new GaussianSplattingStream("stream", METADATA, "", scene);
        const ownMaterial = stream.material;
        const material = new StandardMaterial("user", scene);
        stream.material = material;

        stream.dispose(false, disposeMaterial);

        expect(removed).toContain(ownMaterial);
        expect(removed.includes(material)).toBe(disposeMaterial);
    });
});
