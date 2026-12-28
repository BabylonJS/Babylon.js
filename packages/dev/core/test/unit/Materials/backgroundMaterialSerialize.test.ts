import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { BackgroundMaterial } from "core/Materials/Background/backgroundMaterial";
import "core/Materials/colorCurves";
import { Scene } from "core/scene";

describe("BackgroundMaterial serialization", () => {
    let engine: NullEngine;
    let scene: Scene;
    let material: BackgroundMaterial;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        material = new BackgroundMaterial("background", scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it.each([
        ["clone", () => material.clone("copy")],
        ["Parse", () => BackgroundMaterial.Parse(material.serialize(), scene, "")],
    ])("keeps the field of view settings and the BGR switch with %s", (_name, copyMaterial) => {
        material.useEquirectangularFOV = true;
        material.fovMultiplier = 0.5;
        material.switchToBGR = true;

        const copy = copyMaterial();

        expect(copy.useEquirectangularFOV).toBe(true);
        expect(copy.fovMultiplier).toBe(0.5);
        expect(copy.switchToBGR).toBe(true);
    });

    it("keeps the defaults for data saved without these values", () => {
        const serialized = material.serialize();
        delete serialized.useEquirectangularFOV;
        delete serialized.fovMultiplier;
        delete serialized.switchToBGR;

        const parsed = BackgroundMaterial.Parse(serialized, scene, "");

        expect(parsed.useEquirectangularFOV).toBe(false);
        expect(parsed.fovMultiplier).toBe(1);
        expect(parsed.switchToBGR).toBe(false);
    });
});
