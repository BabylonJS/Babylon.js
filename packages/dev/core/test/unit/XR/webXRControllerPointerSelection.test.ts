/**
 * @vitest-environment happy-dom
 */

import { PickingInfo as RayPick } from "core/Collisions/pickingInfo";
import { NullEngine } from "core/Engines";
import { type Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { TransformNode } from "core/Meshes/transformNode";
import { Observable } from "core/Misc/observable";
import { Scene } from "core/scene";
import { WebXRControllerPointerSelection, WebXRSessionManager, type IWebXRControllerPointerSelectionOptions } from "core/XR";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";

// jsdom does not provide PointerEvent; polyfill it for simulatePointerUp
if (typeof PointerEvent === "undefined") {
    (globalThis as any).PointerEvent = class PointerEvent extends MouseEvent {
        readonly pointerId: number;
        readonly pointerType: string;
        constructor(type: string, params: PointerEventInit = {}) {
            super(type, params);
            this.pointerId = params.pointerId ?? 0;
            this.pointerType = params.pointerType ?? "";
        }
    };
}

/**
 * Creates a minimal mock WebXRInput with an empty controllers array.
 */
function createMockXRInput() {
    return {
        controllers: [],
        xrCamera: {},
        onControllerAddedObservable: { add: vi.fn(), removeCallback: vi.fn() },
        onControllerRemovedObservable: { add: vi.fn(), removeCallback: vi.fn() },
    } as any;
}

/**
 * Creates a minimal mock controller data entry for use with _controllers map directly.
 */
function createMockController(uniqueId: string, handedness: XRHandedness) {
    return {
        uniqueId,
        inputSource: { handedness, targetRayMode: "tracked-pointer" as XRTargetRayMode },
        pointer: { position: { x: 0, y: 0, z: 0 } },
        grip: null,
    } as any;
}

describe("WebXRControllerPointerSelection", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function createFeature(overrides?: Partial<IWebXRControllerPointerSelectionOptions>): WebXRControllerPointerSelection {
        const options: IWebXRControllerPointerSelectionOptions = {
            xrInput: createMockXRInput(),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
            ...overrides,
        };
        return new WebXRControllerPointerSelection(sessionManager, options);
    }

    /**
     * Injects mock controllers directly into the feature's internal _controllers map
     * and sets the _attachedController. This avoids needing a full XR session.
     */
    function injectControllers(feature: WebXRControllerPointerSelection, controllers: Array<{ uniqueId: string; handedness: XRHandedness }>, attachedId: string) {
        const controllersMap = (feature as any)._controllers;
        for (const c of controllers) {
            controllersMap[c.uniqueId] = {
                xrController: createMockController(c.uniqueId, c.handedness),
                laserPointer: { isVisible: false, material: { alpha: 0 }, dispose: vi.fn() },
                selectionMesh: { isVisible: false, material: {}, dispose: vi.fn() },
                meshUnderPointer: null,
                pick: null,
                tmpRay: {},
                disabledByNearInteraction: false,
                id: 200 + controllers.indexOf(c),
                pointerDownTriggered: false,
                finalPointerUpTriggered: false,
            };
        }
        (feature as any)._attachedController = attachedId;
    }

    describe("setAttachedController", () => {
        it("switches active controller by handedness", () => {
            const feature = createFeature();
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            expect(feature.attachedControllerId).toBe("ctrl-left");

            const result = feature.setAttachedController("right");

            expect(result).toBe(true);
            expect(feature.attachedControllerId).toBe("ctrl-right");
        });

        it("switches active controller by unique id", () => {
            const feature = createFeature();
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            const result = feature.setAttachedController("ctrl-right");

            expect(result).toBe(true);
            expect(feature.attachedControllerId).toBe("ctrl-right");
        });

        it("returns false when the target controller is already attached", () => {
            const feature = createFeature();
            injectControllers(feature, [{ uniqueId: "ctrl-left", handedness: "left" }], "ctrl-left");

            const result = feature.setAttachedController("left");

            expect(result).toBe(false);
            expect(feature.attachedControllerId).toBe("ctrl-left");
        });

        it("returns false when no controller matches the handedness", () => {
            const feature = createFeature();
            injectControllers(feature, [{ uniqueId: "ctrl-left", handedness: "left" }], "ctrl-left");

            const result = feature.setAttachedController("right");

            expect(result).toBe(false);
            expect(feature.attachedControllerId).toBe("ctrl-left");
        });

        it("returns false when no controller matches the unique id", () => {
            const feature = createFeature();
            injectControllers(feature, [{ uniqueId: "ctrl-left", handedness: "left" }], "ctrl-left");

            const result = feature.setAttachedController("nonexistent-id");

            expect(result).toBe(false);
        });

        it("is a no-op when enablePointerSelectionOnAllControllers is true", () => {
            const feature = createFeature({ enablePointerSelectionOnAllControllers: true });
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            const result = feature.setAttachedController("right");

            expect(result).toBe(false);
            expect(feature.attachedControllerId).toBe("ctrl-left");
        });

        it("updates preferredHandedness when switching by handedness", () => {
            const feature = createFeature({ preferredHandedness: "left" });
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            feature.setAttachedController("right");

            expect((feature as any)._options.preferredHandedness).toBe("right");
        });

        it("updates preferredHandedness when switching by unique id", () => {
            const feature = createFeature({ preferredHandedness: "left" });
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            feature.setAttachedController("ctrl-right");

            expect((feature as any)._options.preferredHandedness).toBe("right");
        });

        it("simulates pointer up on previous controller if pointer was down", () => {
            const feature = createFeature();
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            // Simulate that the left controller has a pointer down in progress
            const leftData = (feature as any)._controllers["ctrl-left"];
            leftData.pointerDownTriggered = true;
            leftData.finalPointerUpTriggered = false;

            const simulatePointerUpSpy = vi.spyOn(scene, "simulatePointerUp");
            const isPointerCapturedSpy = vi.spyOn(scene, "isPointerCaptured").mockReturnValue(true);

            feature.setAttachedController("right");

            expect(simulatePointerUpSpy).toHaveBeenCalledTimes(1);
            expect(leftData.pointerDownTriggered).toBe(false);
            expect(leftData.finalPointerUpTriggered).toBe(true);

            simulatePointerUpSpy.mockRestore();
            isPointerCapturedSpy.mockRestore();
        });

        it("does not simulate pointer up if no pointer was down on previous controller", () => {
            const feature = createFeature();
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            const simulatePointerUpSpy = vi.spyOn(scene, "simulatePointerUp");

            feature.setAttachedController("right");

            expect(simulatePointerUpSpy).not.toHaveBeenCalled();

            simulatePointerUpSpy.mockRestore();
        });
    });

    describe("attachedControllerId", () => {
        it("returns empty string when no controller is attached", () => {
            const feature = createFeature();
            // No controllers injected, _attachedController is undefined by default
            // but the getter returns empty string per the public contract
            expect(feature.attachedControllerId).toBe("");
        });

        it("returns the unique id of the attached controller", () => {
            const feature = createFeature();
            injectControllers(feature, [{ uniqueId: "ctrl-left", handedness: "left" }], "ctrl-left");

            expect(feature.attachedControllerId).toBe("ctrl-left");
        });
    });

    describe("controller removal", () => {
        /**
         * An input source as WebXRInput hands it to the feature: a real pointer node to parent the
         * laser to, and a gamepad so selection is wired through the motion controller observable.
         */
        function createInputSource(uniqueId: string, handedness: XRHandedness) {
            return {
                uniqueId,
                inputSource: { handedness, targetRayMode: "tracked-pointer" as XRTargetRayMode, gamepad: {} },
                pointer: new TransformNode(`${uniqueId}-pointer`, scene),
                grip: null,
                motionController: null,
                onMotionControllerInitObservable: new Observable(),
            } as any;
        }

        /** Add an input source and remove it again, as happens whenever a hand loses and regains tracking. */
        function addAndRemoveInputSource(feature: WebXRControllerPointerSelection, uniqueId: string) {
            const inputSource = createInputSource(uniqueId, "right");
            (feature as any)._attachController(inputSource);
            (feature as any)._detachController(uniqueId);
            // The meshes are disposed on the next frame.
            scene.onBeforeRenderObservable.notifyObservers(scene);
            inputSource.pointer.dispose();
        }

        it("disposes the materials it gave the laser pointer and selection mesh", () => {
            const feature = createFeature();
            (feature as any)._attachController(createInputSource("ctrl-right", "right"));
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            expect(scene.materials).toContain(laserPointerMaterial);
            expect(scene.materials).toContain(selectionMeshMaterial);

            (feature as any)._detachController("ctrl-right");
            scene.onBeforeRenderObservable.notifyObservers(scene);

            expect(scene.materials).not.toContain(laserPointerMaterial);
            expect(scene.materials).not.toContain(selectionMeshMaterial);
        });

        it("leaves no meshes or materials behind when input sources come and go", () => {
            const feature = createFeature();
            const meshesBefore = scene.meshes.length;
            const materialsBefore = scene.materials.length;

            for (let i = 0; i < 5; i++) {
                addAndRemoveInputSource(feature, `ctrl-${i}`);
            }

            expect(scene.meshes.length).toBe(meshesBefore);
            expect(scene.materials.length).toBe(materialsBefore);
        });

        it("does not dispose a material the application assigned to the laser pointer", () => {
            const feature = createFeature();
            (feature as any)._attachController(createInputSource("ctrl-right", "right"));
            const { laserPointer } = (feature as any)._controllers["ctrl-right"];
            const featureMaterial = laserPointer.material;
            const applicationMaterial = new StandardMaterial("applicationMaterial", scene);
            laserPointer.material = applicationMaterial;

            (feature as any)._detachController("ctrl-right");
            scene.onBeforeRenderObservable.notifyObservers(scene);

            // A real material, so a teardown that disposed it (or threw part way) fails here instead of being swallowed.
            expect(scene.materials).toContain(applicationMaterial);
            expect(scene.materials).not.toContain(featureMaterial);
        });

        /** A feature attached the way the features manager attaches it, with input observables that really notify. */
        function createAttachedFeature(overrides?: Partial<IWebXRControllerPointerSelectionOptions>) {
            const xrInput = {
                controllers: [],
                xrCamera: {},
                onControllerAddedObservable: new Observable<any>(),
                onControllerRemovedObservable: new Observable<any>(),
            } as any;
            const feature = createFeature({ xrInput, ...overrides });
            feature.attach();
            return { feature, xrInput };
        }

        /** Counts scene material-removal notifications for each material. */
        function countMaterialRemovals() {
            const removals = new Map<Material, number>();
            scene.onMaterialRemovedObservable.add((material) => {
                removals.set(material, (removals.get(material) ?? 0) + 1);
            });
            return removals;
        }

        it("disposes each material once when the input source is removed and the feature detaches before the next frame", () => {
            const { feature, xrInput } = createAttachedFeature();
            sessionManager.inXRSession = true;
            const inputSource = createInputSource("ctrl-right", "right");
            xrInput.onControllerAddedObservable.notifyObservers(inputSource);
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();

            // Both lifecycle signals before a single frame.
            xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            feature.detach();
            scene.onBeforeRenderObservable.notifyObservers(scene);

            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
            expect(scene.materials).not.toContain(laserPointerMaterial);
            expect(scene.materials).not.toContain(selectionMeshMaterial);
        });

        it("releases the meshes and materials when the session ends without another frame", () => {
            const { feature, xrInput } = createAttachedFeature();
            sessionManager.inXRSession = true;
            const inputSource = createInputSource("ctrl-right", "right");
            xrInput.onControllerAddedObservable.notifyObservers(inputSource);
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();

            // The input source goes away during the session, so its teardown waits for the next frame...
            xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            expect(scene.materials).toContain(laserPointerMaterial);

            // ...but the session ends first, and the application stops rendering. No frame is delivered from here on.
            sessionManager.inXRSession = false;
            xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            feature.detach();

            expect(scene.meshes).not.toContain(laserPointer);
            expect(scene.meshes).not.toContain(selectionMesh);
            expect(scene.materials).not.toContain(laserPointerMaterial);
            expect(scene.materials).not.toContain(selectionMeshMaterial);
            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);

            // A frame that does come later finds nothing left to do.
            scene.onBeforeRenderObservable.notifyObservers(scene);
            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
        });

        it("disposes only the old gaze pair when the feature is detached and attached again before the next frame", () => {
            const gazeCamera = new TransformNode("gazeCamera", scene) as any;
            sessionManager.inXRSession = true;
            const { feature } = createAttachedFeature({ gazeCamera });
            const oldPair = (feature as any)._controllers["camera"];

            // The old pair's teardown is still waiting for a frame when the new pair takes its place.
            feature.detach();
            feature.attach();
            const newPair = (feature as any)._controllers["camera"];
            expect(newPair.laserPointer).not.toBe(oldPair.laserPointer);

            scene.onBeforeRenderObservable.notifyObservers(scene);

            expect(oldPair.laserPointer.isDisposed()).toBe(true);
            expect(oldPair.selectionMesh.isDisposed()).toBe(true);
            expect(newPair.laserPointer.isDisposed()).toBe(false);
            expect(newPair.selectionMesh.isDisposed()).toBe(false);
            expect((feature as any)._controllers["camera"]).toBe(newPair);
        });

        it("disposes each material once when the scene is disposed", () => {
            const { feature, xrInput } = createAttachedFeature();
            xrInput.onControllerAddedObservable.notifyObservers(createInputSource("ctrl-right", "right"));
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();

            scene.dispose();

            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
        });

        it("disposes each material once when a mesh is disposed together with its material", () => {
            const { feature, xrInput } = createAttachedFeature();
            xrInput.onControllerAddedObservable.notifyObservers(createInputSource("ctrl-right", "right"));
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();

            laserPointer.dispose(false, true);
            selectionMesh.dispose(false, true);

            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
        });
    });

    describe("utility scene picking", () => {
        function createPick(distance: number) {
            const pick = new RayPick();
            pick.hit = true;
            pick.distance = distance;
            return pick;
        }

        function prepareFrame(customUtilityLayerScene?: Scene) {
            const feature = createFeature({ customUtilityLayerScene });
            injectControllers(feature, [{ uniqueId: "right", handedness: "right" }], "right");
            const data = (feature as any)._controllers.right;
            data.xrController.getWorldPointerRayToRef = vi.fn();
            data.laserPointer.scaling = {};
            data.laserPointer.position = {};
            return () => {
                (feature as any)._onXRFrame({});
                return data.pick;
            };
        }

        it("picks the scene without creating a utility layer, and includes one created between frames", () => {
            const frame = prepareFrame();
            const main = createPick(2);
            vi.spyOn(scene, "pickWithRay").mockReturnValue(main);
            expect(frame()).toBe(main);
            expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();

            const utility = createPick(1);
            vi.spyOn(UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene, "pickWithRay").mockReturnValue(utility);
            expect(frame()).toBe(utility);
            utility.distance = 3;
            expect(frame()).toBe(main);
        });

        // What GUI3DManager.dispose() does on a live XR scene: the next frames must not bring an empty overlay back.
        it("does not create a replacement utility layer once the default one is disposed", () => {
            const frame = prepareFrame();
            const main = createPick(2);
            vi.spyOn(scene, "pickWithRay").mockReturnValue(main);
            const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            const utility = createPick(1);
            const utilityPick = vi.spyOn(layer.utilityLayerScene, "pickWithRay").mockReturnValue(utility);
            expect(frame()).toBe(utility);
            const afterCameraRenderObservers = scene.onAfterRenderCameraObservable.observers.length;
            const created = vi.spyOn(UtilityLayerRenderer, "_CreateDefaultUtilityLayerFromScene");

            layer.dispose();
            utilityPick.mockClear();
            for (let i = 0; i < 3; i++) {
                expect(frame()).toBe(main);
            }

            expect(created).not.toHaveBeenCalled();
            expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
            expect(utilityPick).not.toHaveBeenCalled();
            expect(scene.onAfterRenderCameraObservable.observers.filter((observer) => !observer._willBeUnregistered).length).toBe(afterCameraRenderObservers - 1);
        });

        it("picks the custom utility scene instead of the default", () => {
            const defaultPick = vi.spyOn(UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene, "pickWithRay");
            const customScene = new Scene(engine);
            try {
                const custom = createPick(1);
                vi.spyOn(customScene, "pickWithRay").mockReturnValue(custom);
                vi.spyOn(scene, "pickWithRay").mockReturnValue(null);
                expect(prepareFrame(customScene)()).toBe(custom);
                expect(defaultPick).not.toHaveBeenCalled();
            } finally {
                customScene.dispose();
            }
        });

        // The default layers are shared by every scene and are drawn over the scene they were created for.
        describe("with a second scene", () => {
            let otherScene: Scene;
            let lateScene: Scene | undefined;

            beforeEach(() => {
                otherScene = new Scene(engine);
                lateScene = undefined;
            });

            afterEach(() => {
                otherScene.dispose();
                lateScene?.dispose();
                UtilityLayerRenderer._DefaultUtilityLayer?.dispose();
                UtilityLayerRenderer._DefaultUtilityLayer = null;
                UtilityLayerRenderer._DefaultKeepDepthUtilityLayer?.dispose();
                UtilityLayerRenderer._DefaultKeepDepthUtilityLayer = null;
            });

            const defaultLayerFor = (owner: Scene) => UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(owner);
            const keepDepthLayerFor = (owner: Scene) => UtilityLayerRenderer._CreateDefaultKeepUtilityLayerFromScene(owner);

            interface IUtilityLayerCase {
                name: string;
                /** Sets up the layers after the XR scene has processed a frame, and returns the utility scene that holds the closer hit. */
                arrange: (xrScene: Scene, other: Scene) => Scene;
                /** A custom utility scene passed to the feature: the hit is placed there instead. */
                custom?: (xrScene: Scene, other: Scene) => Scene;
                picked: "utility scene" | "XR scene";
            }

            const cases: IUtilityLayerCase[] = [
                { name: "the default layer of the XR scene", arrange: (xrScene) => defaultLayerFor(xrScene).utilityLayerScene, picked: "utility scene" },
                {
                    name: "the default layer an app gets from the getter after creating another scene",
                    arrange: () => {
                        // the lazy default layer is created for the last scene created
                        lateScene = new Scene(engine);
                        const layer = UtilityLayerRenderer.DefaultUtilityLayer;
                        expect(layer.originalScene).toBe(lateScene);
                        return layer.utilityLayerScene;
                    },
                    picked: "XR scene",
                },
                {
                    name: "the default keep-depth layer of the XR scene, which pointer selection never picked",
                    arrange: (xrScene) => keepDepthLayerFor(xrScene).utilityLayerScene,
                    picked: "XR scene",
                },
                { name: "the default keep-depth layer of another scene", arrange: (_xrScene, other) => keepDepthLayerFor(other).utilityLayerScene, picked: "XR scene" },
                {
                    name: "both default layers of another scene",
                    arrange: (_xrScene, other) => {
                        vi.spyOn(keepDepthLayerFor(other).utilityLayerScene, "pickWithRay").mockReturnValue(createPick(0.5));
                        return defaultLayerFor(other).utilityLayerScene;
                    },
                    picked: "XR scene",
                },
                {
                    name: "the default layer of the XR scene, disposed and created again for another scene",
                    arrange: (xrScene, other) => {
                        defaultLayerFor(xrScene).dispose();
                        return defaultLayerFor(other).utilityLayerScene;
                    },
                    picked: "XR scene",
                },
                {
                    name: "the default layer of another scene, disposed and created again for the XR scene",
                    arrange: (xrScene, other) => {
                        defaultLayerFor(other).dispose();
                        return defaultLayerFor(xrScene).utilityLayerScene;
                    },
                    picked: "utility scene",
                },
                {
                    name: "the default layer of another scene that is disposed mid-session",
                    arrange: (_xrScene, other) => {
                        const utilityScene = defaultLayerFor(other).utilityLayerScene;
                        other.dispose();
                        return utilityScene;
                    },
                    picked: "XR scene",
                },
                {
                    name: "the default layer of the XR scene after another scene is disposed mid-session",
                    arrange: (xrScene, other) => {
                        const utilityScene = defaultLayerFor(xrScene).utilityLayerScene;
                        other.dispose();
                        return utilityScene;
                    },
                    picked: "utility scene",
                },
                {
                    name: "a custom utility scene, while the default layer belongs to the XR scene",
                    arrange: (xrScene) => defaultLayerFor(xrScene).utilityLayerScene,
                    custom: () => new Scene(engine),
                    picked: "utility scene",
                },
                {
                    name: "a custom utility scene that is another scene's default layer: the explicit option wins",
                    arrange: (_xrScene, other) => defaultLayerFor(other).utilityLayerScene,
                    custom: () => UtilityLayerRenderer._DefaultUtilityLayer!.utilityLayerScene,
                    picked: "utility scene",
                },
            ];

            for (const { name, arrange, custom, picked } of cases) {
                it(`${name}, with the closer hit: picks the ${picked}`, () => {
                    const main = createPick(2);
                    vi.spyOn(scene, "pickWithRay").mockReturnValue(main);

                    // The XR scene has already processed a frame without any utility layer.
                    const firstFrame = prepareFrame();
                    expect(firstFrame()).toBe(main);
                    expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
                    expect(UtilityLayerRenderer._DefaultKeepDepthUtilityLayer).toBeNull();

                    const implicitScene = arrange(scene, otherScene);
                    const implicitPick = vi.spyOn(implicitScene, "pickWithRay").mockReturnValue(createPick(1));
                    const customScene = custom?.(scene, otherScene);
                    const closer = createPick(1);
                    const closerPick = vi.spyOn(customScene ?? implicitScene, "pickWithRay").mockReturnValue(closer);
                    const defaultLayer = UtilityLayerRenderer._DefaultUtilityLayer;
                    const keepDepthLayer = UtilityLayerRenderer._DefaultKeepDepthUtilityLayer;
                    const sceneCount = engine.scenes.length + engine._virtualScenes.length;

                    const frame = customScene ? prepareFrame(customScene) : firstFrame;
                    expect(frame()).toBe(picked === "utility scene" ? closer : main);
                    expect(closerPick).toHaveBeenCalledTimes(picked === "utility scene" ? 1 : 0);
                    // an explicit utility scene replaces the default layer, it does not add to it
                    const picksImplicitScene = picked === "utility scene" && (!customScene || customScene === implicitScene);
                    expect(implicitPick).toHaveBeenCalledTimes(picksImplicitScene ? 1 : 0);

                    // picking neither creates nor replaces a layer
                    expect(UtilityLayerRenderer._DefaultUtilityLayer).toBe(defaultLayer);
                    expect(UtilityLayerRenderer._DefaultKeepDepthUtilityLayer).toBe(keepDepthLayer);
                    expect(engine.scenes.length + engine._virtualScenes.length).toBe(sceneCount);

                    if (customScene && customScene !== implicitScene) {
                        customScene.dispose();
                    }
                });
            }

            it("survives a default layer that was disposed without its scene", () => {
                const main = createPick(2);
                vi.spyOn(scene, "pickWithRay").mockReturnValue(main);
                const frame = prepareFrame();
                defaultLayerFor(scene).dispose();

                // the disposed layer is no longer the default one, and picking does not create another
                expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
                expect(frame()).toBe(main);
                expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
            });
        });
    });

    describe("scene pointer coordinates", () => {
        function prepareFrame() {
            const xrInput = createMockXRInput();
            xrInput.xrCamera = {
                viewport: { toGlobalToRef: vi.fn() },
                rigCameras: [{}],
                getTransformationMatrix: vi.fn(),
            };
            const feature = createFeature({ xrInput, disableScenePointerVectorUpdate: false });
            injectControllers(feature, [{ uniqueId: "right", handedness: "right" }], "right");
            const data = (feature as any)._controllers.right;
            data.xrController.getWorldPointerRayToRef = vi.fn();
            data.laserPointer.scaling = {};
            data.laserPointer.position = {};
            vi.spyOn(scene, "pickWithRay").mockReturnValue(null);
            return { data, frame: () => (feature as any)._onXRFrame({}) };
        }

        function projectTo(x: number, y: number) {
            vi.spyOn(Vector3, "ProjectToRef").mockImplementation((_v, _w, _t, _vp, result) => {
                result.set(x, y, 0);
                return result;
            });
        }

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("stores finite screen coordinates", () => {
            const { data, frame } = prepareFrame();
            projectTo(12, 34);
            frame();
            expect(data.screenCoordinates).toEqual({ x: 12, y: 34 });
            expect(scene.pointerX).toBe(12);
            expect(scene.pointerY).toBe(34);
        });

        it.each([
            [-Infinity, 5],
            [5, -Infinity],
            [Infinity, 5],
            [NaN, 5],
        ])("ignores non-finite screen coordinates (%s, %s) and keeps the last finite ones", (x, y) => {
            const { data, frame } = prepareFrame();
            projectTo(1, 2);
            frame();
            projectTo(x, y);
            frame();
            expect(data.screenCoordinates).toEqual({ x: 1, y: 2 });
            expect(scene.pointerX).toBe(1);
            expect(scene.pointerY).toBe(2);
        });
    });
});
