/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { PickingInfo } from "core/Collisions/pickingInfo";
import "core/Culling/ray";
import { DeviceType, PointerInput } from "core/DeviceInput";
import { InternalDeviceSourceManager } from "core/DeviceInput/internalDeviceSourceManager";
import { NullEngine } from "core/Engines/nullEngine";
import { type Engine } from "core/Engines/engine";
import { type IPointerEvent, type IUIEvent, type PointerInfo, PointerEventTypes } from "core/Events";
import { Vector3 } from "core/Maths/math.vector";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { type ITestDeviceInputSystem, TestDeviceInputSystem } from "./testDeviceInputSystem";
import { Sprite, SpriteManager } from "core/Sprites";
import { Mesh } from "core/Meshes/mesh";
import { ActionEvent, ActionManager, ExecuteCodeAction } from "core/Actions";

// Add function to NullEngine to allow for getting the canvas rect properties
NullEngine.prototype.getInputElementClientRect = function (): Nullable<DOMRect> {
    const rect = {
        bottom: this.getRenderHeight(),
        height: this.getRenderHeight(),
        left: 0,
        right: this.getRenderWidth(),
        top: 0,
        width: this.getRenderWidth(),
        x: 0,
        y: 0,
        toJSON: () => {},
    };
    return rect;
};

// Required for timers (eg. setTimeout) to work
vi.useFakeTimers();
vi.mock("core/DeviceInput/webDeviceInputSystem", () => {
    return {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        WebDeviceInputSystem: function (
            engine: Engine,
            onDeviceConnected: (deviceType: DeviceType, deviceSlot: number) => void,
            onDeviceDisconnected: (deviceType: DeviceType, deviceSlot: number) => void,
            onInputChanged: (deviceType: DeviceType, deviceSlot: number, eventData: IUIEvent) => void
        ) {
            return new TestDeviceInputSystem(engine, onDeviceConnected, onDeviceDisconnected, onInputChanged);
        },
    };
});

describe("InputManager", () => {
    let engine: Nullable<NullEngine> = null;
    let scene: Nullable<Scene> = null;
    let camera: Nullable<FreeCamera> = null;
    let deviceInputSystem: Nullable<ITestDeviceInputSystem> = null;

    beforeEach(() => {
        // So that GetPointerPrefix knows we are going to simulate pointer events
        window.PointerEvent = vi.fn() as any;

        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        engine!._deviceSourceManager = new InternalDeviceSourceManager(engine!);
        scene = new Scene(engine);
        camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        camera.setTarget(Vector3.Zero());
        camera.attachControl();

        deviceInputSystem = TestDeviceInputSystem.ConvertToITestDISRef(engine!._deviceSourceManager!._deviceInputSystem);
        deviceInputSystem.connectDevice(DeviceType.Mouse, 0, TestDeviceInputSystem.MAX_POINTER_INPUTS);
    });

    afterEach(() => {
        camera?.dispose();
        scene?.dispose();
        engine?.dispose();
    });

    describe("when a OnPickDownTrigger is used in a touch device", () => {
        // Note: touch devices raise down then move (see webDeviceInputSystem _pointerDownEvent)

        let meshA: Nullable<Mesh>;
        let meshB: Nullable<Mesh>;
        let onPickDownCallback: Mock;

        beforeEach(() => {
            onPickDownCallback = vi.fn();

            meshA = MeshBuilder.CreateSphere("meshA", { diameter: 2, segments: 32 }, scene);
            meshA.isPickable = true;
            meshA.actionManager = new ActionManager(scene);
            meshA.actionManager.registerAction(
                new ExecuteCodeAction(
                    {
                        trigger: ActionManager.OnPickDownTrigger,
                    },
                    onPickDownCallback
                )
            );

            meshB = MeshBuilder.CreateSphere("meshB", { diameter: 2, segments: 32 }, scene);
            meshB.isPickable = true;
            meshB.actionManager = new ActionManager(scene);
            meshB.actionManager.registerAction(
                new ExecuteCodeAction(
                    {
                        trigger: ActionManager.OnPickDownTrigger,
                    },
                    onPickDownCallback
                )
            );
        });

        afterEach(() => {
            meshA?.dispose();
            meshB?.dispose();
        });

        it("should set the evt source and meshUnderPointer values correctly", () => {
            // Arrange
            const pickResult = new PickingInfo();
            pickResult.pickedMesh = meshA;

            // Act
            scene?.simulatePointerDown(pickResult);
            scene?.simulatePointerMove(pickResult);

            // Assert
            expect(onPickDownCallback).toHaveBeenCalledTimes(1);
            const evt: ActionEvent = onPickDownCallback.mock.calls[0][0];
            expect(evt.source).toEqual(meshA);
            expect(evt.meshUnderPointer).toEqual(meshA);
        });

        describe("when bouncing back and forth between picking different meshes", () => {
            it("should set the evt source and meshUnderPointer values correctly", () => {
                // Arrange
                let pickResult: PickingInfo;
                let evt: ActionEvent;
                function pickMesh(mesh: Mesh) {
                    // Act
                    pickResult = new PickingInfo();
                    pickResult.pickedMesh = mesh;
                    scene?.simulatePointerDown(pickResult);
                    scene?.simulatePointerMove(pickResult);

                    // Assert
                    expect(onPickDownCallback).toHaveBeenCalledTimes(1);
                    evt = onPickDownCallback.mock.calls[0][0];
                    expect(evt.source.name).toEqual(mesh.name);
                    expect(evt.meshUnderPointer).toBeDefined();
                    expect(evt.meshUnderPointer!.name).toEqual(mesh.name);
                    onPickDownCallback.mockReset();
                }

                pickMesh(meshA!);
                pickMesh(meshB!);
                pickMesh(meshA!);
                pickMesh(meshB!);
            });
        });
    });

    it("callbacks can pick and fire", () => {
        let moveCt = 0;
        let moveHitCt = 0;
        let downCt = 0;
        let downHitCt = 0;
        let upCt = 0;
        let upHitCt = 0;
        let pickCt = 0;
        const downFn = (evt: IPointerEvent, pickInfo: PickingInfo) => {
            if (pickInfo.hit) {
                downHitCt++;
            }
            downCt++;
        };
        const moveFn = (evt: IPointerEvent, pickInfo: PickingInfo) => {
            if (pickInfo.hit) {
                moveHitCt++;
            }
            moveCt++;
        };
        const upFn = (evt: IPointerEvent, pickInfo: Nullable<PickingInfo>, type: PointerEventTypes) => {
            if (pickInfo?.hit) {
                upHitCt++;
            }
            upCt++;
        };
        const pickFn = () => {
            pickCt++;
        };
        const box = MeshBuilder.CreateBox("box", { size: 1 }, scene);
        box.enablePointerMoveEvents = true;

        if (deviceInputSystem && scene) {
            scene.onPointerDown = downFn;
            scene.onPointerMove = moveFn;
            scene.onPointerUp = upFn;
            // Perform single move over mesh, then click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Move away from mesh, then click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Click down first, move, then click up
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 15, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 15, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Since the pick checks for up and down also include checking for onPointerPick, we need to check with the callback not defined
            // This is the check with the callback defined
            scene.onPointerPick = pickFn;

            // Repeat the above tests with the onPointerPick callback defined
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Test just down
            scene.onPointerUp = undefined;
            scene.onPointerMove = undefined;
            scene.onPointerPick = undefined;

            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Test just move
            scene.onPointerDown = undefined;
            scene.onPointerMove = moveFn;

            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Test just up
            scene.onPointerUp = upFn;
            scene.onPointerMove = undefined;

            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
        }

        expect(downCt).toBe(6);
        expect(upCt).toBe(6);
        expect(moveCt).toBe(6);
        expect(pickCt).toBe(1);
        // Check that picking on other callbacks is working
        expect(downHitCt).toBe(3);
        expect(upHitCt).toBe(3);
        expect(moveHitCt).toBe(3);
    });

    it("re-picks hover targets each frame using pointer-move eligibility", () => {
        scene!.constantlyUpdateMeshUnderPointer = true;
        const front = MeshBuilder.CreateBox("front", { size: 2 }, scene);
        const rear = MeshBuilder.CreateBox("rear", { size: 2 }, scene);
        rear.position.z = 3;

        deviceInputSystem!.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
        deviceInputSystem!.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
        deviceInputSystem!.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
        expect(scene!.meshUnderPointer).toBe(front);

        front._isPointerMovePickable = false;
        scene!.render();
        expect(scene!.meshUnderPointer).toBe(rear);
        expect(scene!.pick(128, 128).pickedMesh).toBe(front);

        front._isPointerMovePickable = true;
        scene!.render();
        expect(scene!.meshUnderPointer).toBe(front);

        front.position.x = 10;
        scene!.render();
        expect(scene!.meshUnderPointer).toBe(rear);
    });

    it("retains independent coordinates for each tracked hover pointer", () => {
        scene!.constantlyUpdateMeshUnderPointer = true;
        const box = MeshBuilder.CreateBox("box", { size: 2 }, scene);
        const manager = scene!._inputManager as any;
        manager._onPointerMove({ pointerId: 1, pointerType: "touch", clientX: 128, clientY: 128, offsetX: 128, offsetY: 128 });
        manager._onPointerMove({ pointerId: 2, pointerType: "touch", clientX: 0, clientY: 0, offsetX: 0, offsetY: 0 });

        manager._updateMeshUnderPointer();

        expect(scene!._inputManager.getMeshUnderPointerByPointerId(1)).toBe(box);
        expect(scene!._inputManager.getMeshUnderPointerByPointerId(2)).toBeNull();
    });

    it("onPointerObservable can pick only when necessary", () => {
        let lazyPickCt = 0;
        let lazyPickHitCt = 0;
        const box = MeshBuilder.CreateBox("box", { size: 1 }, scene);
        box.enablePointerMoveEvents = true;

        const pickSpy = vi.spyOn(scene!, "pick");

        const observer = scene?.onPointerObservable.add((eventData) => {
            const gen = eventData._generatePickInfo.bind(eventData);
            let haveNotPicked = false;
            let lazyPicked = false;
            const genFunc = () => {
                gen();
                // Check that we have not picked yet, lazy or otherwise
                if (haveNotPicked && !lazyPicked) {
                    lazyPicked = true;
                    lazyPickCt++;
                    // Check that we have pickInfo, also indirectly used to check for double lazy picking
                    if (!eventData.pickInfo) {
                        // eslint-disable-next-line no-throw-literal
                        throw "Error: pickInfo should not be null";
                    }
                } else {
                    // eslint-disable-next-line no-throw-literal
                    throw "Error: Tried to lazy pick twice";
                }
            };
            eventData._generatePickInfo = genFunc;

            if (!lazyPicked) {
                haveNotPicked = true;
                const pickInfo = eventData.pickInfo;

                // Check that the box we created is the one we picked
                if (pickInfo?.pickedMesh === box && lazyPicked && haveNotPicked) {
                    lazyPickHitCt++;
                }
            }
        }, PointerEventTypes.POINTERMOVE);

        if (deviceInputSystem) {
            // Perform single move over mesh, then click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Move away from mesh, then click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Clear the observable and try the same actions again
            scene?.onPointerObservable.remove(observer!);
            // Since the remove function uses setTimeout (with a time of 0), we need to force it to run the timer.
            vi.runOnlyPendingTimers();

            // Perform single move over mesh, then click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Move away from mesh, then click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
        }

        expect(lazyPickCt).toBe(2);
        expect(lazyPickHitCt).toBe(1);
        expect(pickSpy).toHaveBeenCalledTimes(6);
    });

    describe("pointer-up picking after a drag", () => {
        function releaseMouse(drag: boolean, beforeRelease: () => void): void {
            const input = deviceInputSystem!;
            input.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            input.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            input.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            if (drag) {
                input.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 129 + Scene.DragMovementThreshold, false);
                input.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
                input.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
                input.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            }
            beforeRelease();
            input.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
        }

        it.each([
            { name: "click", lazy: true, drag: false, readHit: true, skip: false, beforeRead: 1, total: 1 },
            { name: "unread drag", lazy: true, drag: true, readHit: false, skip: false, beforeRead: 0, total: 0 },
            { name: "read drag", lazy: true, drag: true, readHit: true, skip: false, beforeRead: 0, total: 1 },
            { name: "default drag", lazy: false, drag: true, readHit: false, skip: false, beforeRead: 1, total: 1 },
            { name: "skipped drag", lazy: true, drag: true, readHit: true, skip: true, beforeRead: 0, total: 0 },
        ])("picks $total time(s) on release for a $name", ({ lazy, drag, readHit, skip, beforeRead, total }) => {
            const box = MeshBuilder.CreateBox("box", {}, scene);
            const pick = vi.spyOn(scene!, "pick");
            scene!.lazyPointerUpPicking = lazy;
            scene!.skipPointerUpPicking = skip;
            const firstObserver = vi.fn(() => {
                expect(pick).toHaveBeenCalledTimes(beforeRead);
            });
            scene!.onPointerObservable.add(firstObserver, PointerEventTypes.POINTERUP);
            if (readHit) {
                let hit: Nullable<PickingInfo>;
                scene!.onPointerObservable.add((info) => {
                    hit = info.pickInfo;
                    expect(hit?.pickedMesh ?? null).toBe(skip ? null : box);
                }, PointerEventTypes.POINTERUP);
                scene!.onPointerObservable.add((info) => {
                    expect(info.pickInfo).toBe(hit);
                }, PointerEventTypes.POINTERUP);
            }

            releaseMouse(drag, () => pick.mockClear());

            expect(firstObserver).toHaveBeenCalledOnce();
            expect(pick).toHaveBeenCalledTimes(total);
        });

        it("uses the release coordinates and pointer-up settings even if another input arrives before the first read", () => {
            const box = MeshBuilder.CreateBox("box", {}, scene);
            const pick = vi.spyOn(scene!, "pick");
            const predicate: Scene["pointerUpPredicate"] = (mesh) => mesh === box;
            const trianglePredicate = () => true;
            scene!.lazyPointerUpPicking = true;
            scene!.pointerUpPredicate = predicate;
            scene!.pointerUpTrianglePredicate = trianglePredicate;
            scene!.pointerUpFastCheck = true;
            scene!.cameraToUseForPointers = camera;
            const observer = vi.fn<(info: PointerInfo) => void>();
            scene!.onPointerObservable.add(observer, PointerEventTypes.POINTERUP);

            releaseMouse(true, () => pick.mockClear());
            deviceInputSystem!.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem!.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            expect(pick).not.toHaveBeenCalled();

            expect(observer.mock.calls[0][0].pickInfo?.pickedMesh).toBe(box);
            expect(pick).toHaveBeenCalledExactlyOnceWith(128, 128, predicate, true, camera, trianglePredicate);
        });

        it("uses the release camera for default layer-mask filtering after the pointer camera changes", () => {
            const box = MeshBuilder.CreateBox("box", {}, scene);
            box.layerMask = 0x1;
            camera!.layerMask = 0x1;
            const otherCamera = new FreeCamera("other", new Vector3(10, 0, -10), scene);
            otherCamera.layerMask = 0x2;
            scene!.lazyPointerUpPicking = true;
            scene!.cameraToUseForPointers = camera;

            const observer = vi.fn<(info: PointerInfo) => void>();
            scene!.onPointerObservable.add(observer, PointerEventTypes.POINTERUP);
            const pick = vi.spyOn(scene!, "pick");
            releaseMouse(true, () => pick.mockClear());
            expect(pick).not.toHaveBeenCalled();

            scene!.cameraToUseForPointers = otherCamera;
            expect(observer.mock.calls[0][0].pickInfo?.pickedMesh).toBe(box);
            expect(pick).toHaveBeenCalledOnce();
        });

        it("picks camera-relative meshes using the release camera after the pointer camera changes", () => {
            const releaseCamera = camera!;
            const otherCamera = new FreeCamera("other", new Vector3(10, 0, -10), scene);
            scene!.activeCameras = [releaseCamera, otherCamera];
            scene!.cameraToUseForPointers = releaseCamera;
            scene!.lazyPointerUpPicking = true;
            const box = MeshBuilder.CreateBox("camera-relative box", {}, scene);
            box.position.z = 10;
            box.infiniteDistance = true;

            const observer = vi.fn<(info: PointerInfo) => void>();
            scene!.onPointerObservable.add(observer, PointerEventTypes.POINTERUP);
            const pick = vi.spyOn(scene!, "pick");
            releaseMouse(true, () => pick.mockClear());
            expect(pick).not.toHaveBeenCalled();

            scene!.cameraToUseForPointers = otherCamera;
            box.computeWorldMatrix(true, otherCamera);
            expect(observer.mock.calls[0][0].pickInfo?.pickedMesh).toBe(box);
            expect(pick).toHaveBeenCalledOnce();
        });

        it("processes OnPickUpTrigger before notifying observers of the drag release", () => {
            const box = MeshBuilder.CreateBox("box", {}, scene);
            box.actionManager = new ActionManager(scene);
            const onPickUp = vi.fn();
            box.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickUpTrigger, onPickUp));
            const pick = vi.spyOn(scene!, "pick");
            scene!.lazyPointerUpPicking = true;
            const observer = vi.fn(() => {
                expect(onPickUp).toHaveBeenCalledOnce();
                expect(pick).toHaveBeenCalledOnce();
            });
            scene!.onPointerObservable.add(observer, PointerEventTypes.POINTERUP);

            releaseMouse(true, () => pick.mockClear());

            expect(observer).toHaveBeenCalledOnce();
        });

        it("defers drag-release picking again after the last action manager is disposed", () => {
            const box = MeshBuilder.CreateBox("box", {}, scene);
            const firstManager = new ActionManager(scene);
            firstManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickUpTrigger, vi.fn()));
            firstManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickTrigger, vi.fn()));
            const lastManager = new ActionManager(scene);
            lastManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickUpTrigger, vi.fn()));
            box.actionManager = lastManager;

            scene!.lazyPointerUpPicking = true;
            const observer = vi.fn();
            scene!.onPointerObservable.add(observer, PointerEventTypes.POINTERUP);
            const pick = vi.spyOn(scene!, "pick");

            firstManager.dispose();
            releaseMouse(true, () => pick.mockClear());
            expect(pick).toHaveBeenCalledOnce();

            lastManager.dispose();
            releaseMouse(true, () => pick.mockClear());
            expect(observer).toHaveBeenCalledTimes(2);
            expect(pick).not.toHaveBeenCalled();
        });

        it("provides an eager hit to the legacy callback even when the pointer-up observer ignores it", () => {
            const box = MeshBuilder.CreateBox("box", {}, scene);
            const pick = vi.spyOn(scene!, "pick");
            scene!.lazyPointerUpPicking = true;
            scene!.onPointerObservable.add(() => {
                expect(pick).toHaveBeenCalledOnce();
            }, PointerEventTypes.POINTERUP);
            const onPointerUp = vi.fn((_evt: IPointerEvent, hit: Nullable<PickingInfo>) => {
                expect(hit?.pickedMesh).toBe(box);
            });
            scene!.onPointerUp = onPointerUp;

            releaseMouse(true, () => pick.mockClear());

            expect(onPointerUp).toHaveBeenCalledOnce();
        });
    });

    it("onPointerObservable returns correct PointerEventTypes", () => {
        let moveCt = 0;
        let downCt = 0;
        let upCt = 0;
        let pickCt = 0;
        let tapCt = 0;
        let dblTapCt = 0;
        const box = MeshBuilder.CreateBox("box", { size: 1 }, scene);
        box.enablePointerMoveEvents = true;

        scene?.onPointerObservable.add((eventData) => {
            const type = eventData.type;

            switch (type) {
                case PointerEventTypes.POINTERMOVE:
                    moveCt++;
                    break;
                case PointerEventTypes.POINTERDOWN:
                    downCt++;
                    break;
                case PointerEventTypes.POINTERUP:
                    upCt++;
                    break;
                case PointerEventTypes.POINTERPICK:
                    pickCt++;
                    break;
                case PointerEventTypes.POINTERTAP:
                    tapCt++;
                    break;
                case PointerEventTypes.POINTERDOUBLETAP:
                    dblTapCt++;
                    break;
            }
        });

        if (deviceInputSystem) {
            // Perform single move over mesh, then double-click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Move away from mesh, then double-click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Move to Mesh, press down LMB, move away and back to exact spot, release LMB
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 129 + Scene.DragMovementThreshold, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 129 + Scene.DragMovementThreshold, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Next, we test that the skipNextObservers flag is working correctly
            let testObserver = scene?.onPrePointerObservable.add((eventData) => {
                eventData.skipOnPointerObservable = true;
            }, PointerEventTypes.POINTERDOWN);

            // Expect nothing because we skipped the DOWN and no capture was made
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            scene?.onPrePointerObservable.remove(testObserver!);

            testObserver = scene?.onPrePointerObservable.add((eventData) => {
                eventData.skipOnPointerObservable = true;
            }, PointerEventTypes.POINTERMOVE);

            // Expect a DOWN and UP
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            scene?.onPrePointerObservable.remove(testObserver!);

            testObserver = scene?.onPrePointerObservable.add((eventData) => {
                eventData.skipOnPointerObservable = true;
            }, PointerEventTypes.POINTERTAP);

            // Expect 2 DOWNs, 2 UPs, and a DOUBLETAP
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            scene?.onPrePointerObservable.remove(testObserver!);

            testObserver = scene?.onPrePointerObservable.add((eventData) => {
                eventData.skipOnPointerObservable = true;
            }, PointerEventTypes.POINTERDOUBLETAP);

            // Expect 2 DOWNs, 2 UPs, and a TAP
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            scene?.onPrePointerObservable.remove(testObserver!);

            testObserver = scene?.onPrePointerObservable.add((eventData) => {
                eventData.skipOnPointerObservable = true;
            }, PointerEventTypes.POINTERUP);

            // Expect 2 DOWNs
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
        }

        expect(downCt).toBe(12);
        expect(upCt).toBe(10);
        expect(moveCt).toBe(5);
        expect(pickCt).toBe(1);
        expect(tapCt).toBe(3);
        expect(dblTapCt).toBe(3);
    });

    it("Does not fire POINTERTAP events during multi-touch gesture", () => {
        let tapCt = 0;

        scene?.onPointerObservable.add(() => {
            tapCt++;
        }, PointerEventTypes.POINTERTAP);

        if (deviceInputSystem) {
            // Connect touches
            deviceInputSystem.connectDevice(DeviceType.Touch, 0, TestDeviceInputSystem.MAX_POINTER_INPUTS);
            deviceInputSystem.connectDevice(DeviceType.Touch, 1, TestDeviceInputSystem.MAX_POINTER_INPUTS);
            // Perform Single Tap
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 0);

            // Perform Multi-Touch Gesture (2 fingers; FIFO release order)
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.LeftClick, 0);

            // Perform Single Tap
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 0);

            // Perform Multi-Touch Gesture (2 fingers; LIFO release order)
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 0);

            // Perform Single Tap
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 0);

            // Perform Single Touch Move (no tap)
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 0);

            // Perform Pinch Gesture
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.Horizontal, 63, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.Vertical, 63, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Horizontal, 127, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Vertical, 127, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.LeftClick, 0);
        }

        expect(tapCt).toBe(3);
    });

    it("Doesn't let TAPs pass through utility layer", () => {
        let tapCt = 0;

        // Move camera to overhead so that sphere is guaranteed to be over ground
        // If there's a pass thru issue, any click will also hit the ground
        camera!.position = new Vector3(0, 10, 0);
        camera!.setTarget(Vector3.Zero());

        if (scene) {
            const utilityLayer = new UtilityLayerRenderer(scene);
            const ground = MeshBuilder.CreateGround("ground", { width: 6, height: 6 }, scene);
            const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 32 }, utilityLayer.utilityLayerScene);
            sphere.position.y = 1;

            scene.onPointerObservable.add((eventData) => {
                if (eventData.pickInfo?.hit && eventData.pickInfo.pickedMesh === ground) {
                    tapCt++;
                }
            }, PointerEventTypes.POINTERTAP);

            if (deviceInputSystem) {
                deviceInputSystem.connectDevice(DeviceType.Mouse, 0, TestDeviceInputSystem.MAX_POINTER_INPUTS);

                // Move mouse over sphere and tap, expect no increment of tapCt
                deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 64, false);
                deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 64, false);
                deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
                deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

                // Move mouse over ground and tap, should increment tapCt once
                deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 50, false);
                deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 50, false);
                deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
                deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            }
        }
        expect(tapCt).toBe(1);
    });

    // Flaky test, disabling until we can figure out why
    /*it("Doesn't fire onPointerOberservable for POINTERTAP when ExclusiveDoubleClickMode is enabled", async () => {
        let tapCt = 0;
        let dblTapCt = 0;
        const t = InputManager.DoubleClickDelay + 300; // Time to wait for all inputs to resolve

        scene!.onPointerObservable.add(() => {
            tapCt++;
        }, PointerEventTypes.POINTERTAP);

        scene!.onPointerObservable.add(() => {
            dblTapCt++;
        }, PointerEventTypes.POINTERDOUBLETAP);

        if (deviceInputSystem) {
            // Expect a single tap and double tap
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Expect only a double tap
            InputManager.ExclusiveDoubleClickMode = true;
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Because the input manager uses the system clock, we need to use real timers
            // and wait for the double click delay to pass so that we can work with a clean slate
            vi.useRealTimers();
            await new Promise((resolve) => setTimeout(resolve, t));

            // Expect a single tap only
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Wait for the double click delay to pass again
            await new Promise((resolve) => setTimeout(resolve, t));

            // Expect two single taps
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.RightClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.RightClick, 0);

            await new Promise((resolve) => setTimeout(resolve, t));

            // Double click, immediately followed by a single click, should still fire a double click and a single click
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.RightClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.RightClick, 0);

            await new Promise((resolve) => setTimeout(resolve, t));

            // Single click, immediately followed by a double click, should still fire a single click and a double click
            // With no additional clicks
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.RightClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.RightClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            await new Promise((resolve) => setTimeout(resolve, t));

            // Three single clicks alternating between left and right
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.RightClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.RightClick, 0);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            await new Promise((resolve) => setTimeout(resolve, t));

            // Reset to fake timers
            vi.useFakeTimers();
        }
        // Since this is static, we should reset it to false for other tests
        InputManager.ExclusiveDoubleClickMode = false;

        expect(tapCt).toBe(9);
        expect(dblTapCt).toBe(4);
    });*/

    it("can fire onViewMatrixObservable on camera.update", () => {
        let viewMatrixChangedCt = 0;

        if (deviceInputSystem && camera && scene) {
            // Setting inertia to 0 so that all movements are immediate with no carry over
            camera.inertia = 0;
            camera.onViewMatrixChangedObservable.add(() => {
                viewMatrixChangedCt++;
            });
            // Perform basic mouse move (should trigger observable because of down pick)
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Perform basic mouse move (shouldn't trigger observable because neither update() or render() were called)
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 127, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 127, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Perform mouse move and then run render() (should trigger observable)
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            scene.render();

            // Perform basic mouse move (shouldn't trigger observable because neither update() or render() were called)
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 127, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 127, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);

            // Perform mouse move and then run update() (should trigger observable)
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 96, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 96, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            camera.update();

            // Perform basic mouse move and then call update() and render() (should trigger observable ONLY ONCE)
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 127, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 127, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            // This should trigger the observable
            camera.update();
            // This should NOT trigger the observable
            scene.render();
        }

        expect(viewMatrixChangedCt).toBe(4);
    });

    it("can fire onProjectionMatrixObservable on camera.update", () => {
        let projectionMatrixChangedCt = 0;

        if (deviceInputSystem && camera && scene) {
            camera.onProjectionMatrixChangedObservable.add(() => {
                projectionMatrixChangedCt++;
            });

            // Change FOV and then run render() (should trigger observable)
            camera.fov = 0.8;
            scene.render();

            // Change FOV and then run update() (should trigger observable)
            camera.fov = 0.7;
            camera.update();

            // Change FOV and then run update() then render() (should trigger observable only once)
            camera.fov = 0.6;
            camera.update();
            // This should NOT trigger the observable
            scene.render();
        }

        expect(projectionMatrixChangedCt).toBe(3);
    });

    it("stops movement when pointerlock is released", () => {
        // Create a canvas that we can use to test our isPointerLock logic
        const emptyCanvas = document.createElement("canvas");
        let passedTest = false;

        // Since the NullEngine can't actually use the renderingCanvas, we have to manually add it
        Object.defineProperty(engine, "_renderingCanvas", {
            value: emptyCanvas,
            writable: true,
        });

        expect(engine?.isPointerLock).toBe(false);

        if (deviceInputSystem && scene && engine) {
            const arcCamera = new ArcRotateCamera("camera", 0, 0, 0, Vector3.Zero(), scene);
            scene.activeCamera = arcCamera;
            arcCamera.attachControl();

            // Set initial point
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
            arcCamera.inertialAlphaOffset = 0;
            arcCamera.inertialBetaOffset = 0;

            // Set pointerlockElement to our canvas element, this will enable pointerlock
            Object.defineProperty(document, "pointerLockElement", {
                value: emptyCanvas,
                writable: true,
            });

            // Since the NullEngine is unable to assign and call this we'll just set it manually
            // This will allow it to be called by _verifyPointerLock (used by InputManager)
            Object.defineProperty(engine, "_onPointerLockChange", {
                value: () => {
                    engine!.isPointerLock = document.pointerLockElement === emptyCanvas;
                },
                writable: true,
            });

            // Manually set isPointerLock to true
            engine.isPointerLock = true;

            // Move left a bit and see if there's a change in the alpha offset
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, 10, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            // Check that the offset has changed
            const testOffset = arcCamera.inertialAlphaOffset;
            passedTest = testOffset !== 0;

            // Remove the element to disable pointerlock
            // As a side note, disabling pointerlock will clear the pointerlockElement
            // so this should resolve isPointerLock to false (which is why we're not explicitly setting it to false)
            Object.defineProperty(document, "pointerLockElement", {
                value: undefined,
                writable: true,
            });

            // Next, we're attempting to move the camera with no pointerLockElement
            // The check for isPointerLock in the InputManager's _onPointerMove function should
            // force isPointerLock to false, which should prevent the camera from moving.
            // There should be no change.
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, 10, -640, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);

            // If we passed the previous test and there was no change, this should pass too.
            passedTest = passedTest && !engine.isPointerLock && arcCamera.inertialAlphaOffset === testOffset;

            // Get rid of the ArcRotateCamera
            arcCamera.detachControl();
            arcCamera.dispose();
        }

        expect(passedTest).toBe(true);
    });

    it.each([
        ["alone", false],
        ["while an XR pointer that pressed the sprite first is canceled before the mouse's release", true],
    ])("a sprite pressed by the mouse and released off it is told the pointer left, as before (%s)", (_, withXRPointer) => {
        const log: string[] = [];
        if (deviceInputSystem && scene) {
            new SpriteManager("sprites", "", 1, 1, scene);
            // The scene registers a new component's pointer stages the next time it renders.
            (scene as any)._registerTransientComponents();
            const sprite = new Sprite("S", scene.spriteManagers![0]);
            sprite.actionManager = new ActionManager(scene);
            sprite.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickDownTrigger, () => log.push("down")));
            sprite.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickOutTrigger, () => log.push("out")));
            let overSprite = true;
            vi.spyOn(scene, "pickSprite").mockImplementation(() => {
                const pick = new PickingInfo();
                if (overSprite) {
                    pick.hit = true;
                    pick.pickedSprite = sprite;
                }
                return pick;
            });
            const xrPointer = { pointerId: 200, pointerType: "xr" };
            if (withXRPointer) {
                scene.simulatePointerDown(new PickingInfo(), xrPointer);
            }

            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 128, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 1);
            overSprite = false;
            if (withXRPointer) {
                scene._inputManager._simulatePointerCancel(new PickingInfo(), xrPointer);
            }
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.LeftClick, 0);
        }

        // The XR pointer's press and its cancel, then the mouse's press and its release off the sprite.
        expect(log).toEqual(withXRPointer ? ["down", "down", "out", "out"] : ["down", "out"]);
    });

    it("doesn't use lazy picking with SpriteManager", () => {
        // This specific scenario is to test if the picking is working properly when there is a sprite manager
        // and the constantlyUpdateMeshUnderPointer flag is set to true
        expect.assertions(2);
        let pickedTestMesh = null;

        if (deviceInputSystem && scene && engine) {
            // Create a SpriteManager to test if it affects the picking behavior
            new SpriteManager("name", "", 1, 1, scene);
            MeshBuilder.CreateBox("box", { size: 5 }, scene);

            // Set flag to constantly update the mesh that's under the pointer (not use lazy picking)
            scene.constantlyUpdateMeshUnderPointer = true;
            scene.onPointerObservable.add((pointerInfo) => {
                const generateSpy = vi.spyOn(pointerInfo, "_generatePickInfo");
                if (pointerInfo.pickInfo?.hit) {
                    pickedTestMesh = pointerInfo.pickInfo.pickedMesh;
                }
                // We expect this to not be called at all as the picking should already be done by this point
                // eslint-disable-next-line vitest/no-conditional-expect
                expect(generateSpy).toHaveBeenCalledTimes(0);
            });

            // Set initial point
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Mouse, 0, PointerInput.Move, 1);
        }

        expect(pickedTestMesh).not.toBe(null);
    });

    it("can reset touch inputs on detachControl", () => {
        let deltaX1 = 0;
        let deltaY1 = 0;
        let deltaX2 = 0;
        let deltaY2 = 0;

        if (deviceInputSystem && camera && scene) {
            camera.attachControl();

            // Connect the first touch and move down and right
            deviceInputSystem.connectDevice(DeviceType.Touch, 1, TestDeviceInputSystem.MAX_POINTER_INPUTS);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.Move, 1);

            // Both should be positive values based on movement
            deltaX1 = camera.cameraRotation.x;
            deltaY1 = camera.cameraRotation.y;

            // Detach and reattach the camera
            // Note: Detaching the controls will zero out the camera rotation
            camera.detachControl();

            // We need to trigger the up after the controls are detached
            // This enables us to check if the inputs are reset properly on detach
            // because the up code normally will reset things when controls are attached
            deviceInputSystem.changeInput(DeviceType.Touch, 1, PointerInput.LeftClick, 0);

            camera.attachControl();

            // Connect the second touch and move down and right
            deviceInputSystem.connectDevice(DeviceType.Touch, 2, TestDeviceInputSystem.MAX_POINTER_INPUTS);
            deviceInputSystem.changeInput(DeviceType.Touch, 2, PointerInput.Horizontal, 0, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 2, PointerInput.Vertical, 0, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 2, PointerInput.LeftClick, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 2, PointerInput.Horizontal, 64, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 2, PointerInput.Vertical, 64, false);
            deviceInputSystem.changeInput(DeviceType.Touch, 2, PointerInput.Move, 1);
            deviceInputSystem.changeInput(DeviceType.Touch, 2, PointerInput.LeftClick, 0);
            expect((scene._inputManager as any)._latestPointerMoveEvents.has(2)).toBe(false);

            // Both should be positive values based on movement
            deltaX2 = camera.cameraRotation.x;
            deltaY2 = camera.cameraRotation.y;
        }

        expect(deltaX1).toBeGreaterThan(0);
        expect(deltaY1).toBeGreaterThan(0);
        expect(deltaX2).toBeGreaterThan(0);
        expect(deltaY2).toBeGreaterThan(0);
    });
});
