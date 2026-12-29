/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { PickingInfo } from "core/Collisions/pickingInfo";
import "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { AdvancedDynamicTexture } from "gui/2D/advancedDynamicTexture";

describe("GUI with an OffscreenCanvas", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        // Like an OffscreenCanvas, it receives events but is not a DOM element: it has no style
        vi.spyOn(engine, "getInputElement").mockReturnValue(new EventTarget() as HTMLElement);
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("moves the pointer over a fullscreen UI", () => {
        AdvancedDynamicTexture.CreateFullscreenUI("ui", true, scene);

        expect(() => scene.simulatePointerMove(new PickingInfo())).not.toThrow();
    });
});
