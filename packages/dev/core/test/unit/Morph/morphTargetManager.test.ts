import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { Scene } from "core/scene";

const switches = ["enablePositionMorphing", "enableNormalMorphing", "enableTangentMorphing", "enableUVMorphing", "enableUV2Morphing", "enableColorMorphing"] as const;

describe("MorphTargetManager serialization", () => {
    let engine: NullEngine;
    let scene: Scene;
    let manager: MorphTargetManager;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        manager = new MorphTargetManager(scene);
        manager.addTarget(MorphTarget.FromMesh(CreateBox("target", { size: 2 }, scene), "target", 0.5));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    for (const name of switches) {
        it(`keeps ${name} when it is turned off`, () => {
            manager[name] = false;

            const parsed = MorphTargetManager.Parse(JSON.parse(JSON.stringify(manager.serialize())), scene);

            for (const other of switches) {
                expect(parsed[other], other).toBe(other !== name);
            }
        });
    }

    it("does not morph the normals after a round trip when normal morphing is turned off", () => {
        expect(manager.supportsNormals).toBe(true);
        manager.enableNormalMorphing = false;

        const parsed = MorphTargetManager.Parse(manager.serialize(), scene);

        expect(parsed.supportsPositions).toBe(true);
        expect(parsed.supportsNormals).toBe(false);
    });

    it("turns every kind of morphing on for data saved without these values", () => {
        const serialized = manager.serialize();
        for (const name of switches) {
            delete serialized[name];
        }

        const parsed = MorphTargetManager.Parse(serialized, scene);

        for (const name of switches) {
            expect(parsed[name], name).toBe(true);
        }
    });
});
