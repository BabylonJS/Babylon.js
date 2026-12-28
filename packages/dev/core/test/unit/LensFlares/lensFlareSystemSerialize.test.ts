import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { LensFlareSystem } from "core/LensFlares/lensFlareSystem";
import { TransformNode } from "core/Meshes/transformNode";
import { Scene } from "core/scene";

describe("LensFlareSystem serialization", () => {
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

    // Let the systems load their shaders before the scene is disposed
    async function WaitForShadersAsync(...systems: LensFlareSystem[]) {
        for (const system of systems) {
            await vi.waitFor(() => expect((system as any)._shadersLoaded).toBe(true));
        }
    }

    it("keeps the viewport border, the layer mask and the enabled state", async () => {
        const system = new LensFlareSystem("flares", new TransformNode("sun", scene), scene);
        system.borderLimit = 100;
        system.viewportBorder = 50;
        system.layerMask = 0x10000000;
        system.isEnabled = false;

        const parsed = LensFlareSystem.Parse(system.serialize(), scene, "");

        expect(parsed.borderLimit).toBe(100);
        expect(parsed.viewportBorder).toBe(50);
        expect(parsed.layerMask).toBe(0x10000000);
        expect(parsed.isEnabled).toBe(false);

        await WaitForShadersAsync(system, parsed);
    });

    it("keeps the defaults for data saved without these values", async () => {
        const system = new LensFlareSystem("flares", new TransformNode("sun", scene), scene);
        const serialized = system.serialize();
        delete serialized.viewportBorder;
        delete serialized.layerMask;
        delete serialized.isEnabled;
        scene.defaultRenderableLayerMask = 0x0000ffff;

        const parsed = LensFlareSystem.Parse(serialized, scene, "");

        expect(parsed.viewportBorder).toBe(0);
        expect(parsed.layerMask).toBe(0x0000ffff);
        expect(parsed.isEnabled).toBe(true);

        await WaitForShadersAsync(system, parsed);
    });
});
