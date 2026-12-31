import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/colorCurves";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { PBRMetallicRoughnessMaterial } from "core/Materials/PBR/pbrMetallicRoughnessMaterial";
import { PBRSpecularGlossinessMaterial } from "core/Materials/PBR/pbrSpecularGlossinessMaterial";
import { Scene } from "core/scene";

describe("PBR realtime filtering serialization", () => {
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

    describe.each([
        { name: "PBRMaterial", materialType: PBRMaterial },
        { name: "PBRMetallicRoughnessMaterial", materialType: PBRMetallicRoughnessMaterial },
        { name: "PBRSpecularGlossinessMaterial", materialType: PBRSpecularGlossinessMaterial },
    ])("$name", ({ materialType }) => {
        it.each(["clone", "Parse"])("keeps the realtime filtering and its quality with %s", (method) => {
            const material = new materialType("pbr", scene);
            material.realTimeFiltering = true;
            material.realTimeFilteringQuality = Constants.TEXTURE_FILTERING_QUALITY_HIGH;

            const copy = method === "clone" ? material.clone("copy") : materialType.Parse(material.serialize(), scene, "");

            expect(copy.realTimeFiltering).toBe(true);
            expect(copy.realTimeFilteringQuality).toBe(Constants.TEXTURE_FILTERING_QUALITY_HIGH);
        });

        it("keeps the defaults for data saved without these values", () => {
            const serialized = new materialType("pbr", scene).serialize();
            delete serialized.realTimeFiltering;
            delete serialized.realTimeFilteringQuality;

            const parsed = materialType.Parse(serialized, scene, "");

            expect(parsed.realTimeFiltering).toBe(false);
            expect(parsed.realTimeFilteringQuality).toBe(Constants.TEXTURE_FILTERING_QUALITY_LOW);
        });
    });
});
