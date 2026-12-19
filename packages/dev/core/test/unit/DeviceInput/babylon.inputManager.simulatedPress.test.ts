/**
 * @vitest-environment happy-dom
 */

import { ActionManager, ExecuteCodeAction } from "core/Actions";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines";
import { type IPointerEvent } from "core/Events/deviceInputEvents";
import { PointerEventTypes } from "core/Events/pointerEvents";
import { Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { Sprite } from "core/Sprites/sprite";
import { SpriteManager } from "core/Sprites/spriteManager";
import "core/Sprites/spriteSceneComponent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom does not provide PointerEvent; polyfill it for the simulated pointer events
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

type Target = "A" | "B" | "none";
/** A simulated pointer event of one pointer over a target, and (when given) exactly what that step alone must deliver. */
type Step = ["down" | "up" | "cancel", number, Target, string[]?];

describe("InputManager simulated presses", () => {
    let engine: NullEngine;
    let scene: Scene;
    let meshes: { A: Mesh; B: Mesh };
    let picks: Record<Target, PickingInfo>;
    /** What the scene delivered, in order: action triggers as "A:out", pointer events as "up#1" (type#pointerId). */
    let log: string[];

    const pressedMeshes = () => (scene._inputManager as any)._simulatedPressedMeshes as Map<number, unknown>;
    const pressedSpritePicks = () => (scene._inputManager as any)._simulatedPressedSpritePicks as Map<number, unknown>;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        log = [];

        const createTarget = (name: "A" | "B", x: number) => {
            const mesh = MeshBuilder.CreateBox(name, { size: 1 }, scene);
            mesh.position.x = x;
            mesh.computeWorldMatrix(true);
            mesh.actionManager = new ActionManager(scene);
            const triggers: Array<[number, string]> = [
                [ActionManager.OnPickDownTrigger, "down"],
                [ActionManager.OnPickUpTrigger, "up"],
                [ActionManager.OnPickTrigger, "pick"],
                [ActionManager.OnPickOutTrigger, "out"],
            ];
            for (const [trigger, label] of triggers) {
                mesh.actionManager.registerAction(new ExecuteCodeAction(trigger, () => log.push(`${name}:${label}`)));
            }
            return mesh;
        };
        meshes = { A: createTarget("A", -2), B: createTarget("B", 2) };
        const pickAt = (x: number) => scene.pickWithRay(new Ray(new Vector3(x, 0, -5), new Vector3(0, 0, 1)))!;
        picks = { A: pickAt(-2), B: pickAt(2), none: pickAt(0) };
        if (picks.A.pickedMesh !== meshes.A || picks.B.pickedMesh !== meshes.B || picks.none.hit) {
            throw new Error("The picks of this test's setup are not the ones it relies on.");
        }

        const names: Array<[number, string]> = [
            [PointerEventTypes.POINTERUP, "up"],
            [PointerEventTypes.POINTERPICK, "POINTERPICK"],
            [PointerEventTypes.POINTERTAP, "tap"],
        ];
        for (const [type, name] of names) {
            scene.onPointerObservable.add((pointerInfo) => log.push(`${name}#${(pointerInfo.event as IPointerEvent).pointerId}`), type);
        }
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    /** Runs one step and returns what it delivered. */
    function run([kind, pointerId, target]: Step): string[] {
        const before = log.length;
        const pointerEventInit = { pointerId, pointerType: "xr" };
        if (kind === "down") {
            scene.simulatePointerDown(picks[target], pointerEventInit);
        } else if (kind === "up") {
            scene.simulatePointerUp(picks[target], pointerEventInit);
        } else {
            scene._inputManager._simulatePointerCancel(picks[target], pointerEventInit);
        }
        return log.slice(before);
    }

    function runAll(steps: Step[]) {
        for (const step of steps) {
            const delivered = run(step);
            if (step[3]) {
                expect(delivered, `${step[0]} of pointer ${step[1]} over ${step[2]}`).toEqual(step[3]);
            }
        }
    }

    const canceledPresses: Array<[string, Step[]]> = [
        [
            "a press on a mesh",
            [
                ["down", 1, "A"],
                ["cancel", 1, "A", ["A:out", "up#1"]],
            ],
        ],
        [
            "a press on a mesh, after the pointer moved onto another mesh",
            [
                ["down", 1, "A"],
                ["cancel", 1, "B", ["A:out", "up#1"]],
            ],
        ],
        [
            "a click on a mesh, then a press on nothing by the same pointer (hit, then miss)",
            [
                ["down", 1, "A"],
                ["up", 1, "A"],
                ["down", 1, "none"],
                ["cancel", 1, "none", ["up#1"]],
            ],
        ],
        [
            "a click on a mesh, then a press on nothing by another pointer",
            [
                ["down", 1, "A"],
                ["up", 1, "A"],
                ["down", 2, "none"],
                ["cancel", 2, "none", ["up#2"]],
            ],
        ],
        [
            "a press that a pointer up already completed",
            [
                ["down", 1, "A"],
                ["up", 1, "A"],
                ["cancel", 1, "A", ["up#1"]],
            ],
        ],
        [
            "a pointer that never pressed, after another pointer's click",
            [
                ["down", 2, "A"],
                ["up", 2, "A"],
                ["cancel", 1, "A", ["up#1"]],
            ],
        ],
        [
            "a second cancel of the same press",
            [
                ["down", 1, "A"],
                ["cancel", 1, "A", ["A:out", "up#1"]],
                ["cancel", 1, "A", ["up#1"]],
            ],
        ],
        [
            "two pointers holding two meshes, canceled in the order they pressed",
            [
                ["down", 1, "A"],
                ["down", 2, "B"],
                ["cancel", 1, "A", ["A:out", "up#1"]],
                ["cancel", 2, "B", ["B:out", "up#2"]],
            ],
        ],
        [
            "two pointers holding two meshes, canceled in the opposite order",
            [
                ["down", 1, "A"],
                ["down", 2, "B"],
                ["cancel", 2, "B", ["B:out", "up#2"]],
                ["cancel", 1, "A", ["A:out", "up#1"]],
            ],
        ],
        [
            "two pointers, the later one holding nothing",
            [
                ["down", 1, "A"],
                ["down", 2, "none"],
                ["cancel", 2, "none", ["up#2"]],
                ["cancel", 1, "A", ["A:out", "up#1"]],
            ],
        ],
        [
            "two pointers, the earlier one holding nothing",
            [
                ["down", 1, "none"],
                ["down", 2, "B"],
                ["cancel", 1, "none", ["up#1"]],
                ["cancel", 2, "B", ["B:out", "up#2"]],
            ],
        ],
        [
            "two pointers holding the same mesh",
            [
                ["down", 1, "A"],
                ["down", 2, "A"],
                ["cancel", 1, "A", ["A:out", "up#1"]],
                ["cancel", 2, "A", ["A:out", "up#2"]],
            ],
        ],
        [
            "two pointers holding two meshes, one canceled and then the other released",
            [
                ["down", 1, "A"],
                ["down", 2, "B"],
                ["cancel", 1, "A", ["A:out", "up#1"]],
                ["up", 2, "B", ["POINTERPICK#2", "B:up", "B:pick", "up#2", "tap#2"]],
            ],
        ],
    ];

    it.each(canceledPresses)("a cancel tells only the mesh its own pointer pressed that the pointer left: %s", (_, steps) => {
        runAll(steps);

        // Every press has ended, so none is tracked any more.
        expect(pressedMeshes().size).toBe(0);
        expect(pressedSpritePicks().size).toBe(0);
    });

    it("a cancel is a pointer up that nothing completes, and its event says so", () => {
        const ups: Array<{ canceled: unknown; pick: unknown }> = [];
        const preUps: unknown[] = [];
        scene.onPointerObservable.add(
            (pointerInfo) => ups.push({ canceled: (pointerInfo.event as IPointerEvent)._pressCanceled, pick: pointerInfo.pickInfo }),
            PointerEventTypes.POINTERUP
        );
        scene.onPrePointerObservable.add((pointerInfo) => preUps.push((pointerInfo.event as IPointerEvent)._pressCanceled), PointerEventTypes.POINTERUP);
        const onPointerUp = vi.fn();
        scene.onPointerUp = onPointerUp;

        runAll([
            ["down", 1, "A"],
            ["up", 1, "A"],
            ["down", 1, "A"],
            ["cancel", 1, "A", ["A:out", "up#1"]],
        ]);

        // Observers hear both pointer ups with the pick; only the cancel's is marked.
        expect(ups.map((up) => !!up.canceled)).toEqual([false, true]);
        expect(preUps.map((canceled) => !!canceled)).toEqual([false, true]);
        expect(ups[1].pick).toBe(picks.A);
        expect(onPointerUp).toHaveBeenCalledTimes(2);
    });

    it("a mesh disposed while it is pressed is not told of the cancel", () => {
        runAll([["down", 1, "A"]]);
        meshes.A.dispose();
        runAll([["cancel", 1, "none", ["up#1"]]]);
        expect(pressedMeshes().size).toBe(0);
    });

    /** What a pre-pointer observer of pointer 1's cancel does, once, and what that cancel then delivers. */
    const duringCancel: Array<[string, () => void, string[], { pressedBy1?: Target }]> = [
        ["nothing", () => {}, ["A:out", "up#1"], {}],
        ["disposes the pressed mesh", () => meshes.A.dispose(), ["up#1"], {}],
        ["removes the pressed mesh from the scene", () => scene.removeMesh(meshes.A), ["up#1"], {}],
        ["disposes another mesh", () => meshes.B.dispose(), ["A:out", "up#1"], {}],
        [
            // The new press is pointer 1's own, and outlives the cancel.
            "starts a new press of the same pointer on another mesh",
            () => scene.simulatePointerDown(picks.B, { pointerId: 1, pointerType: "xr" }),
            ["B:down", "A:out", "up#1"],
            { pressedBy1: "B" },
        ],
        [
            "starts a new press of the same pointer on the pressed mesh, then disposes it",
            () => {
                scene.simulatePointerDown(picks.A, { pointerId: 1, pointerType: "xr" });
                meshes.A.dispose();
            },
            ["A:down", "up#1"],
            { pressedBy1: "none" },
        ],
        [
            // The nested cancel tells B; the removal it causes still reaches the outer cancel.
            "cancels pointer 2's press on another mesh, whose own pre-pointer observer disposes pointer 1's mesh",
            () => {
                const disposeA = scene.onPrePointerObservable.add(() => {
                    scene.onPrePointerObservable.remove(disposeA);
                    meshes.A.dispose();
                }, PointerEventTypes.POINTERUP);
                scene._inputManager._simulatePointerCancel(picks.B, { pointerId: 2, pointerType: "xr" });
            },
            ["B:out", "up#2", "up#1"],
            {},
        ],
    ];

    it.each(duringCancel)("a cancel whose pre-pointer observer %s tells what its pointer pressed only if it is still in the scene", (_, action, expected, after) => {
        runAll([
            ["down", 1, "A"],
            ["down", 2, "B"],
        ]);
        let ran = false;
        scene.onPrePointerObservable.add((pointerInfo) => {
            if (!ran && (pointerInfo.event as IPointerEvent).pointerId === 1) {
                ran = true;
                action();
            }
        }, PointerEventTypes.POINTERUP);

        runAll([["cancel", 1, "none", expected]]);

        expect(ran).toBe(true);
        if (after.pressedBy1) {
            expect(pressedMeshes().get(1)).toBe(after.pressedBy1 === "none" ? null : meshes[after.pressedBy1]);
        } else {
            expect(pressedMeshes().has(1)).toBe(false);
        }
        expect((scene._inputManager as any)._cancelingPressedMeshes).toEqual([]);
    });

    it.each([
        ["no other press", [] as Step[]],
        [
            "another pointer's click on the mesh before it",
            [
                ["down", 2, "A"],
                ["up", 2, "A"],
            ] as Step[],
        ],
    ])("a press whose pointer down a pre-pointer observer skipped is not a press of this scene's mesh (%s)", (_, before) => {
        runAll(before);
        const skipDown = scene.onPrePointerObservable.add((pointerInfo) => {
            pointerInfo.skipOnPointerObservable = true;
        }, PointerEventTypes.POINTERDOWN);
        runAll([["down", 1, "A", []]]);
        scene.onPrePointerObservable.remove(skipDown);

        runAll([["cancel", 1, "A", ["up#1"]]]);
        expect(pressedMeshes().size).toBe(0);
    });

    const endings: Array<[string, (pointerId: number) => void]> = [
        ["a pointer up", (pointerId) => scene.simulatePointerUp(picks.A, { pointerId })],
        ["a cancel", (pointerId) => scene._inputManager._simulatePointerCancel(picks.A, { pointerId })],
        [
            "a pointer up that a pre-pointer observer skips",
            (pointerId) => {
                scene.onPrePointerObservable.add((pointerInfo) => {
                    pointerInfo.skipOnPointerObservable = true;
                }, PointerEventTypes.POINTERUP);
                scene.simulatePointerUp(picks.A, { pointerId });
            },
        ],
        [
            "a cancel that a pre-pointer observer skips",
            (pointerId) => {
                scene.onPrePointerObservable.add((pointerInfo) => {
                    pointerInfo.skipOnPointerObservable = true;
                }, PointerEventTypes.POINTERUP);
                scene._inputManager._simulatePointerCancel(picks.A, { pointerId });
            },
        ],
        [
            "a new press by the same pointer that a pre-pointer observer skips",
            (pointerId) => {
                scene.onPrePointerObservable.add((pointerInfo) => {
                    pointerInfo.skipOnPointerObservable = true;
                }, PointerEventTypes.POINTERDOWN);
                scene.simulatePointerDown(picks.B, { pointerId });
            },
        ],
        ["the scene's disposal", () => scene.dispose()],
    ];

    it.each(endings)("a simulated press is tracked from its pointer down until %s", (_, end) => {
        scene.simulatePointerDown(picks.A, { pointerId: 1 });
        scene.simulatePointerDown(picks.none, { pointerId: 2 });
        expect(pressedMeshes().size).toBe(2);
        expect(pressedMeshes().get(1)).toBe(meshes.A);
        expect(pressedMeshes().get(2)).toBeNull();

        end(1);
        end(2);

        expect(pressedMeshes().size).toBe(0);
    });

    /**
     * The presses of an owner (e.g. an XR session that is over) are canceled, each once, with no target: the presses it
     * dispatched, and only those, whatever their pointer ids and types. Another owner's press goes on, and so does a press of
     * no owner that reuses the pointer id of one of the owner's ended presses.
     * A press an observer of one of those cancels starts, or ends, is left to it; a throwing observer does not keep the other
     * presses from being canceled.
     */
    it("canceling the presses of an owner cancels each of them once, on nothing, and leaves every other press going", () => {
        const owner = {};
        const otherOwner = {};
        const inputManager = scene._inputManager;
        inputManager._simulatePointerDown(picks.A, { pointerId: 1, pointerType: "xr" }, owner);
        inputManager._simulatePointerDown(picks.B, { pointerId: 2, pointerType: "xr-near" }, owner);
        inputManager._simulatePointerDown(picks.A, { pointerId: 3, pointerType: "xr" }, otherOwner);
        scene.simulatePointerDown(picks.A, { pointerId: 10, pointerType: "mouse" });
        // The owner's pointer 4 is retired; an application then presses with that id, and with an XR-like pointer type
        inputManager._simulatePointerDown(picks.none, { pointerId: 4, pointerType: "xr" }, owner);
        scene.simulatePointerUp(picks.none, { pointerId: 4, pointerType: "xr" });
        scene.simulatePointerDown(picks.B, { pointerId: 4, pointerType: "mouse" });
        scene.simulatePointerDown(picks.B, { pointerId: 11, pointerType: "xr-custom" });
        const canceled: string[] = [];
        scene.onPointerObservable.add((pointerInfo) => {
            const event = pointerInfo.event as IPointerEvent;
            canceled.push(`${event.pointerType}#${event.pointerId} on ${pointerInfo.pickInfo?.pickedMesh?.name ?? "nothing"}${event._pressCanceled ? " canceled" : ""}`);
        }, PointerEventTypes.POINTERUP);
        log.length = 0;

        inputManager._cancelSimulatedPresses(owner);

        expect(canceled).toEqual(["xr#1 on nothing canceled", "xr-near#2 on nothing canceled"]);
        expect(log).toEqual(["A:out", "up#1", "B:out", "up#2"]);
        expect([...pressedMeshes().keys()]).toEqual([3, 10, 4, 11]);
        inputManager._cancelSimulatedPresses(owner);
        expect(canceled.length).toBe(2);
        // The other owner's press is its own to cancel
        inputManager._cancelSimulatedPresses(otherOwner);
        expect(canceled).toEqual(["xr#1 on nothing canceled", "xr-near#2 on nothing canceled", "xr#3 on nothing canceled"]);
    });

    it("a press is its owner's from its pointer down, even when a pre-pointer observer consumes that pointer down", () => {
        const owner = {};
        const consume = scene.onPrePointerObservable.add((pointerInfo) => {
            pointerInfo.skipOnPointerObservable = true;
        }, PointerEventTypes.POINTERDOWN);
        scene._inputManager._simulatePointerDown(picks.A, { pointerId: 1, pointerType: "xr-near" }, owner);
        scene.onPrePointerObservable.remove(consume);
        expect(log).toEqual([]);
        const heard: string[] = [];
        scene.onPrePointerObservable.add((pointerInfo) => {
            const event = pointerInfo.event as IPointerEvent;
            heard.push(`pre up#${event.pointerId}${event._pressCanceled ? " canceled" : ""}`);
        }, PointerEventTypes.POINTERUP);

        scene._inputManager._cancelSimulatedPresses(owner);

        // The canceled pointer up reaches the pre-pointer observer that took the down; the scene never pressed the mesh.
        expect(heard).toEqual(["pre up#1 canceled"]);
        expect(log).toEqual(["up#1"]);
        expect((scene._inputManager as any)._simulatedPresses.size).toBe(0);
    });

    it("canceling the presses of an owner: each press even after an observer throws, and not one an observer starts or ends meanwhile", () => {
        const owner = {};
        for (const pointerId of [1, 2, 3]) {
            scene._inputManager._simulatePointerDown(picks.A, { pointerId, pointerType: "xr" }, owner);
        }
        const error = new Error("observer");
        scene.onPointerObservable.add((pointerInfo) => {
            const pointerId = (pointerInfo.event as IPointerEvent).pointerId;
            if (pointerId === 1) {
                // A new press of the canceled pointer, and the end of another pointer's press
                scene._inputManager._simulatePointerDown(picks.B, { pointerId: 1, pointerType: "xr" }, owner);
                scene.simulatePointerUp(picks.A, { pointerId: 2, pointerType: "xr" });
                throw error;
            }
        }, PointerEventTypes.POINTERUP);
        log.length = 0;

        expect(() => scene._inputManager._cancelSimulatedPresses(owner)).toThrow(error);

        // Pointer 1 was canceled once and pressed B again; pointer 2's press ended with its own up; pointer 3 was canceled.
        expect(log.filter((entry) => entry.startsWith("up#"))).toEqual(["up#1", "up#2", "up#3"]);
        expect([...pressedMeshes()]).toEqual([[1, meshes.B]]);
    });

    it("pointer moves track nothing", () => {
        for (let i = 0; i < 3; i++) {
            scene.simulatePointerMove(picks.A, { pointerId: 1 });
            scene.simulatePointerMove(picks.none, { pointerId: 2 });
        }
        expect(pressedMeshes().size).toBe(0);
        expect(pressedSpritePicks().size).toBe(0);
    });

    // What a simulated pointer up delivers, pinned before and after presses were tracked by pointer.
    const releases: Array<[string, Step[]]> = [
        [
            "on the pressed mesh",
            [
                ["down", 1, "A", ["A:down"]],
                ["up", 1, "A", ["POINTERPICK#1", "A:up", "A:pick", "up#1", "tap#1"]],
            ],
        ],
        [
            "on another mesh",
            [
                ["down", 1, "A"],
                ["up", 1, "B", ["B:up", "B:pick", "A:out", "up#1", "tap#1"]],
            ],
        ],
        [
            "on nothing",
            [
                ["down", 1, "A"],
                ["up", 1, "none", ["A:out", "up#1", "tap#1"]],
            ],
        ],
        [
            "on a mesh, of a press on nothing",
            [
                ["down", 1, "none", []],
                ["up", 1, "A", ["A:up", "A:pick", "up#1", "tap#1"]],
            ],
        ],
        ["on the pressed mesh, without a pointer down before it", [["up", 1, "A", ["A:up", "A:pick", "up#1", "tap#1"]]]],
        [
            "on the pressed mesh, twice in a row",
            [
                ["down", 1, "A"],
                ["up", 1, "A", ["POINTERPICK#1", "A:up", "A:pick", "up#1", "tap#1"]],
                ["up", 1, "A", ["POINTERPICK#1", "A:up", "A:pick", "up#1", "tap#1"]],
            ],
        ],
    ];

    it.each(releases)("a simulated pointer up delivers what it did before: %s", (_, steps) => {
        runAll(steps);
        expect(pressedMeshes().size).toBe(0);
    });

    describe("with sprites", () => {
        let sprite: Sprite;
        let manager: SpriteManager;
        /** The sprite the pointer is over, for the scene's sprite picking. */
        let spriteUnderPointer: Sprite | null;

        beforeEach(async () => {
            manager = new SpriteManager("sprites", "", 1, 64, scene);
            // The renderer loads its shaders asynchronously; let it finish before the test ends.
            await vi.waitUntil(() => (manager.spriteRenderer as any)._shadersLoaded === true);
            // The scene registers a new component's pointer stages the next time it renders.
            (scene as any)._registerTransientComponents();
            sprite = new Sprite("S", manager);
            sprite.actionManager = new ActionManager(scene);
            const triggers: Array<[number, string]> = [
                [ActionManager.OnPickDownTrigger, "down"],
                [ActionManager.OnPickUpTrigger, "up"],
                [ActionManager.OnPickTrigger, "pick"],
                [ActionManager.OnPickOutTrigger, "out"],
            ];
            for (const [trigger, label] of triggers) {
                sprite.actionManager.registerAction(new ExecuteCodeAction(trigger, () => log.push(`S:${label}`)));
            }
            spriteUnderPointer = null;
            vi.spyOn(scene, "pickSprite").mockImplementation(() => {
                const pick = new PickingInfo();
                if (spriteUnderPointer) {
                    pick.hit = true;
                    pick.pickedSprite = spriteUnderPointer;
                }
                return pick;
            });
        });

        /** Runs steps; "over"/"off" move the pointer onto or off the sprite before the steps that follow. */
        function runSpriteSteps(steps: Array<Step | "over" | "off">) {
            for (const step of steps) {
                if (step === "over" || step === "off") {
                    spriteUnderPointer = step === "over" ? sprite : null;
                } else {
                    runAll([step]);
                }
            }
        }

        const spritePresses: Array<[string, Array<Step | "over" | "off">]> = [
            ["a sprite press canceled after the pointer moved off it", ["over", ["down", 1, "none", ["S:down"]], "off", ["cancel", 1, "none", ["S:out", "up#1"]]]],
            ["a sprite press canceled while the pointer is still on it", ["over", ["down", 1, "none", ["S:down"]], ["cancel", 1, "none", ["S:out", "up#1"]]]],
            ["a second cancel of the same sprite press", ["over", ["down", 1, "none"], "off", ["cancel", 1, "none", ["S:out", "up#1"]], ["cancel", 1, "none", ["up#1"]]]],
            [
                "a sprite press and another pointer's mesh press, each canceled",
                ["over", ["down", 1, "none", ["S:down"]], ["down", 2, "A", ["A:down"]], ["cancel", 2, "A", ["A:out", "up#2"]], ["cancel", 1, "none", ["S:out", "up#1"]]],
            ],
            [
                "a click on a sprite, then a mesh press by the same pointer, canceled",
                ["over", ["down", 1, "none"], ["up", 1, "none", ["S:up", "S:pick", "up#1", "tap#1"]], ["down", 1, "A"], ["cancel", 1, "A", ["A:out", "up#1"]]],
            ],
            ["a sprite press released off the sprite, as before", ["over", ["down", 1, "none", ["S:down"]], "off", ["up", 1, "none", ["S:out", "up#1", "tap#1"]]]],
            ["a sprite press released on the sprite, as before", ["over", ["down", 1, "none", ["S:down"]], ["up", 1, "none", ["S:up", "S:pick", "up#1", "tap#1"]]]],
        ];

        it.each(spritePresses)("%s", (_, steps) => {
            runSpriteSteps(steps);

            expect(pressedMeshes().size).toBe(0);
            expect(pressedSpritePicks().size).toBe(0);
        });

        it("a canceled sprite press is no longer the scene's pressed sprite", () => {
            runSpriteSteps(["over", ["down", 1, "none"]]);
            expect(scene._pickedDownSprite).toBe(sprite);

            runSpriteSteps(["off", ["cancel", 1, "none"]]);
            expect(scene._pickedDownSprite).toBeNull();
        });

        // Two pointers press the sprite; one is canceled, then the other is released off it. The scene's pressed sprite is the
        // last one pressed: it stays pressed for the pointer still holding it, so that release is a pointer-out, as before.
        const twoPointerSpritePresses: Array<[string, Array<Step | "over" | "off">]> = [
            [
                "the pointer that pressed first is canceled",
                [
                    "over",
                    ["down", 1, "none", ["S:down"]],
                    ["down", 2, "none", ["S:down"]],
                    "off",
                    ["cancel", 1, "none", ["S:out", "up#1"]],
                    ["up", 2, "none", ["S:out", "up#2", "tap#2"]],
                ],
            ],
            [
                "the pointer that pressed last is canceled",
                [
                    "over",
                    ["down", 1, "none", ["S:down"]],
                    ["down", 2, "none", ["S:down"]],
                    "off",
                    ["cancel", 2, "none", ["S:out", "up#2"]],
                    ["up", 1, "none", ["S:out", "up#1", "tap#1"]],
                ],
            ],
            [
                "both are released, as before",
                [
                    "over",
                    ["down", 1, "none", ["S:down"]],
                    ["down", 2, "none", ["S:down"]],
                    "off",
                    ["up", 1, "none", ["S:out", "up#1", "tap#1"]],
                    ["up", 2, "none", ["S:out", "up#2", "tap#2"]],
                ],
            ],
        ];

        it.each(twoPointerSpritePresses)("two pointers press the sprite, and %s: a release off the sprite still tells it the pointer left", (_, steps) => {
            runSpriteSteps(steps);

            expect(pressedSpritePicks().size).toBe(0);
        });

        const disposals: Array<[string, () => void]> = [
            ["the sprite is disposed", () => sprite.dispose()],
            ["its sprite manager is disposed", () => manager.dispose()],
        ];

        it.each(disposals)("a sprite press is not told of its cancel when %s while it is pressed", (_, dispose) => {
            runSpriteSteps(["over", ["down", 1, "none", ["S:down"]], "off"]);
            dispose();

            runSpriteSteps([["cancel", 1, "none", ["up#1"]]]);

            expect(pressedSpritePicks().size).toBe(0);
        });

        // After the cancel, a disposed sprite is no longer the scene's pressed sprite: another pointer's ordinary up, from a
        // pointer that also pressed it or from one that did not, does not tell it the pointer left.
        it.each(disposals.flatMap(([name, dispose]) => [[name, true, dispose] as const, [name, false, dispose] as const]))(
            "when %s while it is pressed and its press is canceled, a later ordinary up of another pointer (that also pressed it: %s) does not reach it",
            (_, secondPressed, dispose) => {
                runSpriteSteps(["over", ["down", 1, "none", ["S:down"]]]);
                if (secondPressed) {
                    runSpriteSteps([["down", 2, "none", ["S:down"]]]);
                }
                runSpriteSteps(["off"]);
                dispose();

                runSpriteSteps([["cancel", 1, "none", ["up#1"]]]);
                expect(scene._pickedDownSprite).toBeNull();

                const before = log.length;
                runSpriteSteps([["up", 2, "none"]]);
                expect(log.slice(before)).toContain("up#2");
                expect(log.slice(before).filter((entry) => entry.startsWith("S:"))).toEqual([]);
                expect(pressedSpritePicks().size).toBe(0);
            }
        );

        it.each(disposals)("a sprite press is not told of its cancel when a pre-pointer observer of that cancel finds %s", (_, dispose) => {
            runSpriteSteps(["over", ["down", 1, "none", ["S:down"]], "off"]);
            // Disposes during the pre-pointer notification of the cancel's pointer up (and of nothing else), once.
            let disposeCount = 0;
            const observer = scene.onPrePointerObservable.add(() => {
                scene.onPrePointerObservable.remove(observer);
                disposeCount++;
                dispose();
            }, PointerEventTypes.POINTERUP);

            runSpriteSteps([["cancel", 1, "none", ["up#1"]]]);

            expect(disposeCount).toBe(1);
            expect(pressedSpritePicks().size).toBe(0);
        });
    });

    describe("reentrant pre-pointer observers during simulated pointer down", () => {
        it("drops a superseded down when a pre-pointer observer starts a replacement press of the same pointer", () => {
            const downEvents: string[] = [];
            scene.onPointerObservable.add((pointerInfo) => {
                downEvents.push(pointerInfo.pickInfo?.pickedMesh?.name ?? "none");
            }, PointerEventTypes.POINTERDOWN);
            let replaced = false;
            scene.onPrePointerObservable.add(() => {
                if (!replaced) {
                    replaced = true;
                    scene.simulatePointerDown(picks.B, { pointerId: 1, pointerType: "xr" });
                }
            }, PointerEventTypes.POINTERDOWN);

            runAll([["down", 1, "A"]]);

            expect(downEvents).toEqual(["B"]);
            expect(log).toEqual(["B:down"]);
            expect(pressedMeshes().get(1)).toBe(meshes.B);

            runAll([["cancel", 1, "B", ["B:out", "up#1"]]]);
            expect(pressedMeshes().size).toBe(0);
            expect((scene._inputManager as any)._simulatedPresses.size).toBe(0);
        });

        it("drops a superseded down when a pre-pointer observer ends the press with a pointer up", () => {
            const downEvents: string[] = [];
            scene.onPointerObservable.add((pointerInfo) => {
                downEvents.push(pointerInfo.pickInfo?.pickedMesh?.name ?? "none");
            }, PointerEventTypes.POINTERDOWN);
            let ended = false;
            scene.onPrePointerObservable.add(() => {
                if (!ended) {
                    ended = true;
                    scene.simulatePointerUp(picks.A, { pointerId: 1, pointerType: "xr" });
                }
            }, PointerEventTypes.POINTERDOWN);

            runAll([["down", 1, "A"]]);

            expect(downEvents).toEqual([]);
            expect(log).not.toContain("A:down");
            expect(pressedMeshes().size).toBe(0);
            expect((scene._inputManager as any)._simulatedPresses.size).toBe(0);
        });
    });

    describe("simulated pointer out detachment and hover ownership", () => {
        it("detaches _meshUnderPointerId before OnPointerOutTrigger so throwing actions leave no stale hover and nested same-ID moves are preserved", () => {
            // 1. Throwing OnPointerOutTrigger still clears _meshUnderPointerId and notifies _onSimulatedPointerOutObservable
            const throwError = new Error("out trigger boom");
            meshes.A.actionManager!.registerAction(
                new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                    throw throwError;
                })
            );
            const simulatedOutHeard: number[] = [];
            const outObs = scene._inputManager._onSimulatedPointerOutObservable.add((id) => simulatedOutHeard.push(id));

            scene.simulatePointerMove(picks.A, { pointerId: 401, pointerType: "xr" });
            expect(scene.meshUnderPointer).toBe(meshes.A);
            expect(() => scene._inputManager._simulatePointerOut(401)).toThrow(throwError);
            expect((scene._inputManager as any)._meshUnderPointerId[401]).toBeUndefined();
            expect(simulatedOutHeard).toEqual([401]);

            // 2. Synchronous same-ID move inside OnPointerOutTrigger neither redispatches out on B nor clobbers the new hover
            let bOutCount = 0;
            meshes.B.actionManager!.registerAction(
                new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                    bOutCount++;
                    scene.simulatePointerMove(picks.A, { pointerId: 402, pointerType: "xr" });
                })
            );
            simulatedOutHeard.length = 0;
            scene.simulatePointerMove(picks.B, { pointerId: 402, pointerType: "xr" });
            expect((scene._inputManager as any)._meshUnderPointerId[402]).toBe(meshes.B);
            scene._inputManager._simulatePointerOut(402);

            expect(bOutCount).toBe(1);
            expect((scene._inputManager as any)._meshUnderPointerId[402]).toBe(meshes.A);
            expect(simulatedOutHeard).toEqual([]);
            scene._inputManager._onSimulatedPointerOutObservable.remove(outObs);
        });

        it("only retires hover still owned by the retiring input or session across feature handoff and app pointer-id reuse", () => {
            const session = { kind: "xr-session" };
            const nearOwner = { kind: "near-controller" };
            const farOwner = { kind: "far-controller" };

            // Near hovers A, then hands off to far on the same pointer id: near retirement must not end far's hover
            scene._inputManager._simulatePointerMove(picks.A, { pointerId: 403, pointerType: "xr-near" }, nearOwner, session);
            scene._inputManager._simulatePointerMove(picks.B, { pointerId: 403, pointerType: "xr" }, farOwner, session);
            scene._inputManager._simulatePointerOut(403, nearOwner);
            expect((scene._inputManager as any)._meshUnderPointerId[403]).toBe(meshes.B);

            // Session retirement still retires far's hover because far belongs to the same session
            scene._inputManager._simulatePointerOut(403, session);
            expect((scene._inputManager as any)._meshUnderPointerId[403]).toBeUndefined();

            // App reuses the same pointer id via public simulatePointerMove: session retirement must not end app's hover
            scene._inputManager._simulatePointerMove(picks.A, { pointerId: 404, pointerType: "xr" }, farOwner, session);
            scene.simulatePointerMove(picks.B, { pointerId: 404, pointerType: "mouse" });
            scene._inputManager._simulatePointerOut(404, session);
            expect((scene._inputManager as any)._meshUnderPointerId[404]).toBe(meshes.B);
        });

        it("does not let a vetoed pre-pointer move steal XR hover ownership, while an accepted move does", () => {
            const session = { kind: "xr-session" };
            const xrOwner = { kind: "xr-controller" };

            scene._inputManager._simulatePointerMove(picks.A, { pointerId: 405, pointerType: "xr" }, xrOwner, session);
            expect((scene._inputManager as any)._meshUnderPointerId[405]).toBe(meshes.A);

            // A pre-pointer observer vetoes the same-ID app move without claiming hover
            const vetoObserver = scene.onPrePointerObservable.add((preInfo) => {
                if (preInfo.type === PointerEventTypes.POINTERMOVE) {
                    preInfo.skipOnPointerObservable = true;
                }
            });
            scene.simulatePointerMove(picks.B, { pointerId: 405, pointerType: "mouse" });
            scene.onPrePointerObservable.remove(vetoObserver);

            // XR still owns hover, so XR retirement still clears meshes.A
            expect((scene._inputManager as any)._meshUnderPointerId[405]).toBe(meshes.A);
            expect(scene._inputManager._isHoverOwnedBy(405, xrOwner)).toBe(true);
            scene._inputManager._simulatePointerOut(405, xrOwner);
            expect((scene._inputManager as any)._meshUnderPointerId[405]).toBeUndefined();

            // Once an unowned move is accepted (not vetoed), XR retirement no longer clears the app's hover
            scene._inputManager._simulatePointerMove(picks.A, { pointerId: 406, pointerType: "xr" }, xrOwner, session);
            scene.simulatePointerMove(picks.B, { pointerId: 406, pointerType: "mouse" });
            expect(scene._inputManager._isHoverOwnedBy(406, xrOwner)).toBe(false);
            scene._inputManager._simulatePointerOut(406, xrOwner);
            expect((scene._inputManager as any)._meshUnderPointerId[406]).toBe(meshes.B);
        });

        it("keeps _simulatedHovers bounded across synthetic touch ids and reuses XR owner records without per-frame allocations", () => {
            const simulatedHovers: Map<number, unknown> = (scene._inputManager as any)._simulatedHovers;
            simulatedHovers.clear();

            // Unowned synthetic touch ids (hit, miss, press, release) must never accumulate entries in _simulatedHovers
            for (let id = 1000; id < 1100; id++) {
                scene.simulatePointerMove(picks.A, { pointerId: id, pointerType: "touch" });
                scene.simulatePointerDown(picks.A, { pointerId: id, pointerType: "touch" });
                scene.simulatePointerUp(picks.A, { pointerId: id, pointerType: "touch" });
                scene.simulatePointerMove(picks.none, { pointerId: id, pointerType: "touch" });
            }
            expect(simulatedHovers.size).toBe(0);

            // Owned XR moves reuse the same owner record across frames and drop the map entry on miss
            const session = { kind: "xr-session" };
            const xrOwner = { kind: "xr-controller" };
            scene._inputManager._simulatePointerMove(picks.A, { pointerId: 1200, pointerType: "xr" }, xrOwner, session);
            const firstRecord = simulatedHovers.get(1200);
            expect(firstRecord).toBeDefined();

            scene._inputManager._simulatePointerMove(picks.B, { pointerId: 1200, pointerType: "xr" }, xrOwner, session);
            expect(simulatedHovers.get(1200)).toBe(firstRecord);

            scene._inputManager._simulatePointerMove(picks.none, { pointerId: 1200, pointerType: "xr" }, xrOwner, session);
            expect(simulatedHovers.size).toBe(0);
        });

        it("retires per-pointer mesh hover during _simulatePointerOut even when OnPointerOutTrigger throws, while preserving any reentrant replacement", () => {
            const failure = new Error("pointer-out action failed");
            meshes.A.actionManager!.registerAction(
                new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                    throw failure;
                })
            );
            const simulatedOutObserver = vi.fn();
            scene._inputManager._onSimulatedPointerOutObservable.add(simulatedOutObserver);

            scene.simulatePointerMove(picks.A, { pointerId: 7, pointerType: "xr" });
            expect(scene._inputManager.getMeshUnderPointerByPointerId(7)).toBe(meshes.A);

            expect(() => scene._inputManager._simulatePointerOut(7)).toThrow(failure);
            expect(scene._inputManager.getMeshUnderPointerByPointerId(7)).toBeNull();
            expect(simulatedOutObserver).toHaveBeenCalledWith(7, expect.anything());

            // If the out action installs a replacement mesh before throwing, that replacement is preserved
            const replacementError = new Error("out failed after replacement");
            meshes.B.actionManager!.registerAction(
                new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                    scene.setPointerOverMesh(meshes.A, 8);
                    throw replacementError;
                })
            );
            scene.simulatePointerMove(picks.B, { pointerId: 8, pointerType: "xr" });
            expect(scene._inputManager.getMeshUnderPointerByPointerId(8)).toBe(meshes.B);

            expect(() => scene._inputManager._simulatePointerOut(8)).toThrow(replacementError);
            expect(scene._inputManager.getMeshUnderPointerByPointerId(8)).toBe(meshes.A);
        });

        it("preserves the original pointer-out action error when onMeshUnderPointerUpdatedObservable also throws during retirement", () => {
            const actionError = new Error("original out action error");
            const observerError = new Error("mesh-under-pointer observer error");
            meshes.A.actionManager!.registerAction(
                new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                    throw actionError;
                })
            );
            const observer = scene.onMeshUnderPointerUpdatedObservable.add((evt) => {
                if (evt.pointerId === 11 && evt.mesh === null) {
                    throw observerError;
                }
            });

            scene.simulatePointerMove(picks.A, { pointerId: 11, pointerType: "xr" });
            expect(scene._inputManager.getMeshUnderPointerByPointerId(11)).toBe(meshes.A);

            expect(() => scene._inputManager._simulatePointerOut(11)).toThrow(actionError);
            expect(scene._inputManager.getMeshUnderPointerByPointerId(11)).toBeNull();
            scene.onMeshUnderPointerUpdatedObservable.remove(observer);
        });

        it("preserves ordinary A-to-B move callback ordering so A's out action still reads A as hovered", () => {
            let hoveredDuringAOut: unknown = "not-called";
            meshes.A.actionManager!.registerAction(
                new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                    hoveredDuringAOut = scene._inputManager.getMeshUnderPointerByPointerId(12);
                })
            );

            scene.simulatePointerMove(picks.A, { pointerId: 12, pointerType: "mouse" });
            expect(scene._inputManager.getMeshUnderPointerByPointerId(12)).toBe(meshes.A);

            scene.simulatePointerMove(picks.B, { pointerId: 12, pointerType: "mouse" });
            expect(hoveredDuringAOut).toBe(meshes.A);
            expect(scene._inputManager.getMeshUnderPointerByPointerId(12)).toBe(meshes.B);
        });
    });
});
