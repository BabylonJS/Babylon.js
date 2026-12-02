import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
import { WebXRNearControllerMode, WebXRNearInteraction } from "core/XR/features/WebXRNearInteraction";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";

// Near picking looks for utility content in the layer that exists; only what renders into the default layer creates it.
describe("WebXRNearInteraction and the default utility layer", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;

    beforeEach(() => {
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
        UtilityLayerRenderer._DefaultUtilityLayer = null;
    });

    afterEach(() => {
        UtilityLayerRenderer._DefaultUtilityLayer?.dispose();
        UtilityLayerRenderer._DefaultUtilityLayer = null;
        scene.dispose();
        engine.dispose();
    });

    // A feature with one motion controller, as attaching it sets it up, and the scenes each frame picks in.
    function prepareFrame(useUtilityLayer: boolean, customUtilityLayerScene?: Scene) {
        const feature = new WebXRNearInteraction(sessionManager, {
            xrInput: { controllers: [], xrCamera: {} } as any,
            useUtilityLayer,
            customUtilityLayerScene,
            enableNearInteractionOnAllControllers: true,
            nearInteractionControllerMode: WebXRNearControllerMode.CENTERED_ON_CONTROLLER,
        });
        (feature as any)._controllers.right = {
            xrController: {
                uniqueId: "right",
                inputSource: { handedness: "right", gamepad: {} },
                pointer: { position: new Vector3(0, 1, 0), rotationQuaternion: Quaternion.Identity() },
            },
            id: 200,
            pick: null,
            stalePick: null,
            meshUnderPointer: null,
            grabRay: new Ray(Vector3.Zero(), Vector3.Forward()),
            touchCollisionMesh: { position: new Vector3() },
            pickedPointVisualCue: { position: new Vector3(), isVisible: false },
            grabInteraction: false,
            hoverInteraction: false,
            nearInteraction: false,
        };
        vi.spyOn(feature as any, "_handleTransitionAnimation").mockImplementation(() => {});
        const pickWithSphere = vi.spyOn(feature as any, "_pickWithSphere").mockReturnValue(null);
        return () => {
            pickWithSphere.mockClear();
            (feature as any)._onXRFrame({});
            return pickWithSphere.mock.calls.map((call) => call[2] as Scene);
        };
    }

    it("picks the scene without creating a utility layer, and includes one created between frames", () => {
        const frame = prepareFrame(true);
        expect(frame()).toEqual([scene]);
        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();

        const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
        expect(frame()).toEqual([layer.utilityLayerScene, scene]);
    });

    // What GUI3DManager.dispose() does on a live XR scene: the next frames must not bring an empty overlay back.
    it("does not create a replacement utility layer once the default one is disposed", () => {
        const frame = prepareFrame(true);
        const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
        expect(frame()).toEqual([layer.utilityLayerScene, scene]);
        const created = vi.spyOn(UtilityLayerRenderer, "_CreateDefaultUtilityLayerFromScene");

        layer.dispose();
        for (let i = 0; i < 3; i++) {
            expect(frame()).toEqual([scene]);
        }

        expect(created).not.toHaveBeenCalled();
        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
    });

    it("picks the custom utility scene instead of the default", () => {
        const customScene = new Scene(engine);
        try {
            UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            expect(prepareFrame(true, customScene)()).toEqual([customScene, scene]);
        } finally {
            customScene.dispose();
        }
    });

    it("does not pick a utility scene when the feature does not use the utility layer", () => {
        UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
        expect(prepareFrame(false)()).toEqual([scene]);
    });
});
