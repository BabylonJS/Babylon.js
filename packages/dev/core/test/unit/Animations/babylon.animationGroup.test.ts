import { AnimationGroup } from "core/Animations";
import { Engine, NullEngine } from "core/Engines";
import { Quaternion, Vector3 } from "core/Maths";
import { TransformNode } from "core/Meshes";
import { Scene } from "core/scene";
import { Animation } from "core/Animations/animation";
import { FlowGraphCoordinator } from "core/FlowGraph/flowGraphCoordinator";
import { FlowGraphStopAnimationBlock } from "core/FlowGraph/Blocks/Execution/Animation/flowGraphStopAnimationBlock";
import { FlowGraphPlayAnimationBlock } from "core/FlowGraph/Blocks/Execution/Animation/flowGraphPlayAnimationBlock";
import { FlowGraphConstantBlock } from "core/FlowGraph/Blocks/Data/flowGraphConstantBlock";
import { AnimationGroupMask } from "core/Animations/animationGroupMask";
import { ParseFlowGraphBlockWithClassType } from "core/FlowGraph/flowGraphParser";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Describes the test suite.
 */
describe("Babylon Animation Group", function () {
    let subject: Engine;

    /**
     * Create a new engine subject before each test.
     */
    beforeEach(function () {
        subject = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });

        // Avoid creating normals in PBR materials.
        subject.getCaps().standardDerivatives = true;
    });

    /**
     * Animation group tests.
     */
    describe("#AnimationGroup", () => {
        it("start and stop", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);

            const animationGroup = new AnimationGroup("animationGroup0", scene);

            const length = 10;
            for (let i = 0; i < length; i++) {
                const animation = new Animation(`animation${i}`, "position", 1, Animation.ANIMATIONTYPE_VECTOR3);
                animation.setKeys([
                    {
                        frame: 0,
                        value: Vector3.Zero(),
                    },
                    {
                        frame: 1,
                        value: Vector3.Zero(),
                    },
                ]);

                animationGroup.addTargetedAnimation(animation, node);
            }

            animationGroup.start();
            expect(animationGroup.animatables).toHaveLength(length);
            expect(scene.animatables).toHaveLength(length);

            animationGroup.stop();
            expect(animationGroup.animatables).toHaveLength(0);
            expect(scene.animatables).toHaveLength(0);
        });

        it("tracks and retains the unbounded requested frame", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 600, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);

            animationGroup.start(true, 2, 120, 600);
            scene._animationTime = 500;
            expect(animationGroup.getVirtualCurrentFrame()).toBe(180);

            animationGroup.pause();
            scene._animationTime = 1000;
            expect(animationGroup.getVirtualCurrentFrame()).toBe(180);

            animationGroup.restart();
            scene._animationTime = 1250;
            expect(animationGroup.getVirtualCurrentFrame()).toBe(210);

            animationGroup.stop();
            scene._animationTime = 2000;
            expect(animationGroup.getVirtualCurrentFrame()).toBe(210);
        });

        it.each([
            [-30, 30],
            [90, 30],
            [150, 30],
        ])("starts requested frame %i at effective frame %i", (requestedFrom, effectiveFrom) => {
            const scene = new Scene(subject);
            const target = { value: -1 };
            const animation = new Animation("animation", "value", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 60 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, target);

            animationGroup.startWithVirtualTimeline(false, 1, requestedFrom, requestedFrom + 30);

            expect(animationGroup.getVirtualCurrentFrame()).toBe(requestedFrom);
            expect(animationGroup.getRetainedCurrentFrame()).toBe(effectiveFrom);
            expect(target.value).toBe(effectiveFrom);
        });

        it.each([
            [-30, 30, 0, 0, 30],
            [90, 150, 120, 60, 30],
            [90, 30, 60, 60, 30],
        ])("samples finite requested interval %i to %i through effective frame %i", (from, to, requestedHalfway, effectiveHalfway, effectiveEnd) => {
            const scene = new Scene(subject);
            const target = { value: -1 };
            const animation = new Animation("animation", "value", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 60 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, target);
            animationGroup.startWithVirtualTimeline(false, 1, from, to);

            scene._animate(500);
            scene.onAfterAnimationsObservable.notifyObservers(scene);

            expect(animationGroup.getVirtualCurrentFrame()).toBe(requestedHalfway);
            expect(animationGroup.getRetainedCurrentFrame()).toBe(effectiveHalfway);
            expect(target.value).toBe(effectiveHalfway);

            scene._animate(500);
            scene.onAfterAnimationsObservable.notifyObservers(scene);

            expect(animationGroup.getVirtualCurrentFrame()).toBe(to);
            expect(animationGroup.getRetainedCurrentFrame()).toBe(effectiveEnd);
            expect(animationGroup.isPlaying).toBe(false);
        });

        it("skips mask-excluded targets during virtual sampling without changing public goToFrame behavior", () => {
            const scene = new Scene(subject);
            const included = new TransformNode("included", scene);
            const excluded = new TransformNode("excluded", scene);
            included.position.x = -1;
            excluded.position.x = -1;
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 60 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, included);
            animationGroup.addTargetedAnimation(animation, excluded);
            animationGroup.mask = new AnimationGroupMask(["included"]);

            animationGroup.startWithVirtualTimeline(false, 1, 90, 150);

            expect(included.position.x).toBe(30);
            expect(excluded.position.x).toBe(-1);

            scene._animate(500);
            scene.onAfterAnimationsObservable.notifyObservers(scene);

            expect(included.position.x).toBe(60);
            expect(excluded.position.x).toBe(-1);

            animationGroup.goToFrame(15);

            expect(included.position.x).toBe(15);
            expect(excluded.position.x).toBe(15);
        });

        it("passes an explicitly connected zero end frame to reverse playback", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            const startSpy = vi.spyOn(animationGroup, "start");
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            const zero = new FlowGraphConstantBlock({ value: 0 });
            const playBlock = new FlowGraphPlayAnimationBlock();
            zero.output.connectTo(playBlock.to);
            playBlock.animationGroup.setValue(animationGroup, context);
            playBlock.from.setValue(60, context);

            playBlock._execute(context);

            expect(startSpy).toHaveBeenCalledWith(false, 1, 60, 0);
            expect(animationGroup.animatables[0].fromFrame).toBe(60);
            expect(animationGroup.animatables[0].toFrame).toBe(0);
        });

        it.each([
            [0, 60, 60],
            [60, 0, 0],
        ])("snaps natural completion from %i to the exact %i endpoint", (from, to, expected) => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            animationGroup.start(false, 1, from, to);
            scene._animationTime = 1250;

            animationGroup.animatables[0].onAnimationEnd?.();

            expect(animationGroup.getVirtualCurrentFrame()).toBe(expected);
            expect(animationGroup.getRetainedCurrentFrame()).toBe(expected);
            expect(animationGroup.getCurrentFrame()).toBe(0);
        });

        it.each([
            [0, Infinity, 120, 60],
            [60, -Infinity, -60, 0],
        ])("stops a looping virtual timeline from %s toward %s exactly at %s", (from, to, stopAt, effectiveStop) => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            animationGroup.startWithVirtualTimeline(true, 1, from, to);
            scene._animationTime = 2500;

            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            context._setGlobalContextVariable("currentlyRunningAnimationGroups", [animationGroup.uniqueId]);
            const stopBlock = new FlowGraphStopAnimationBlock({ useVirtualStopAt: true });
            stopBlock.animationGroup.setValue(animationGroup, context);
            stopBlock.stopAtFrame.setValue(stopAt, context);
            const activationOrder: string[] = [];
            vi.spyOn(stopBlock.out, "_activateSignal").mockImplementation(() => activationOrder.push("out"));
            vi.spyOn(stopBlock.done, "_activateSignal").mockImplementation(() => activationOrder.push("done"));
            stopBlock._execute(context);

            expect(animationGroup.isPlaying).toBe(false);
            expect(animationGroup.getVirtualCurrentFrame()).toBe(stopAt);
            expect(animationGroup.getRetainedCurrentFrame()).toBe(effectiveStop);
            expect(animationGroup.getCurrentFrame()).toBe(0);
            expect(activationOrder).toEqual(["out", "done"]);
        });

        it("replaces a previously scheduled virtual stop", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            animationGroup.startWithVirtualTimeline(true, 1, 0, Infinity);

            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            context._setGlobalContextVariable("currentlyRunningAnimationGroups", [animationGroup.uniqueId]);
            const firstStop = new FlowGraphStopAnimationBlock({ useVirtualStopAt: true });
            firstStop.animationGroup.setValue(animationGroup, context);
            firstStop.stopAtFrame.setValue(120, context);
            firstStop._execute(context);
            const replacementStop = new FlowGraphStopAnimationBlock({ useVirtualStopAt: true });
            replacementStop.animationGroup.setValue(animationGroup, context);
            replacementStop.stopAtFrame.setValue(180, context);
            replacementStop._execute(context);

            scene._animationTime = 3500;
            replacementStop._executeOnTick(context);

            expect(animationGroup.getVirtualCurrentFrame()).toBe(180);
            expect(animationGroup.isPlaying).toBe(false);
        });

        it("uses legacy positive-frame scheduling without virtual stop mode", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            animationGroup.start(true, 1, 0, 60);
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            context._setGlobalContextVariable("currentlyRunningAnimationGroups", [animationGroup.uniqueId]);
            const stopBlock = new FlowGraphStopAnimationBlock();
            stopBlock.animationGroup.setValue(animationGroup, context);
            stopBlock.stopAtFrame.setValue(30, context);

            stopBlock._execute(context);
            expect(animationGroup.isPlaying).toBe(true);

            animationGroup.animatables[0].goToFrame(30);
            stopBlock._executeOnTick(context);

            expect(animationGroup.isPlaying).toBe(false);
        });

        it.each([0, -1])("stops immediately at legacy connected frame %i", (stopAtFrame) => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            animationGroup.start(true, 1, 0, 60);
            const stopSpy = vi.spyOn(animationGroup, "stop");
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            context._setGlobalContextVariable("currentlyRunningAnimationGroups", [animationGroup.uniqueId]);
            const stopBlock = new FlowGraphStopAnimationBlock();
            stopBlock.animationGroup.setValue(animationGroup, context);
            stopBlock.stopAtFrame.setValue(stopAtFrame, context);

            stopBlock._execute(context);

            expect(animationGroup.isPlaying).toBe(false);
            expect(stopSpy).toHaveBeenCalledWith(true);
        });

        it("maps every virtual frame to zero for a zero-duration animation", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([{ frame: 0, value: 0 }]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            animationGroup.startWithVirtualTimeline(true, 1, 0, Infinity);

            animationGroup.setVirtualCurrentFrame(5);

            expect(animationGroup.getVirtualCurrentFrame()).toBe(5);
            expect(animationGroup.getRetainedCurrentFrame()).toBe(0);
        });

        it("retains the effective frame when stopped without end notifications", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            animationGroup.start();
            animationGroup.animatables[0].goToFrame(30);

            animationGroup.stop(true);

            expect(animationGroup.getRetainedCurrentFrame()).toBe(30);
            expect(animationGroup.getCurrentFrame()).toBe(0);
        });

        describe("when an observer of the end event starts the group again", () => {
            const createGroup = (scene: Scene) => {
                const animationGroup = new AnimationGroup("animationGroup", scene);
                for (let i = 0; i < 2; i++) {
                    const animation = new Animation(`animation${i}`, "position.x", 10, Animation.ANIMATIONTYPE_FLOAT);
                    animation.setKeys([
                        { frame: 0, value: 0 },
                        { frame: 10, value: 10 },
                    ]);
                    animationGroup.addTargetedAnimation(animation, new TransformNode(`node${i}`, scene));
                }
                return animationGroup;
            };

            it("keeps one set of animatables and notifies one end per run", () => {
                const scene = new Scene(subject);
                const animationGroup = createGroup(scene);
                let endCount = 0;
                animationGroup.onAnimationGroupEndObservable.add(() => {
                    endCount++;
                    animationGroup.start();
                });

                animationGroup.start();
                for (let i = 0; i < 45; i++) {
                    scene._animate(100);
                }

                expect(endCount).toBe(4);
                expect(animationGroup.animatables.length).toBe(2);
                expect(scene._activeAnimatables.length).toBe(2);

                animationGroup.stop(true);
                expect(scene._activeAnimatables.length).toBe(0);
            });

            it("stays started after a call to stop", () => {
                const scene = new Scene(subject);
                const animationGroup = createGroup(scene);
                animationGroup.onAnimationGroupEndObservable.addOnce(() => animationGroup.start(true));

                animationGroup.start();
                scene._animate(100);
                animationGroup.stop();

                expect(animationGroup.isStarted).toBe(true);
                expect(animationGroup.animatables.length).toBe(2);

                animationGroup.stop();
                expect(animationGroup.isStarted).toBe(false);
                expect(scene._activeAnimatables.length).toBe(0);
            });

            it("leaves no animatable in the scene when the group is disposed", () => {
                const scene = new Scene(subject);
                const animationGroup = createGroup(scene);
                animationGroup.onAnimationGroupEndObservable.add(() => animationGroup.start());

                animationGroup.start();
                scene._animate(100);
                animationGroup.dispose();

                expect(scene._activeAnimatables.length).toBe(0);
            });

            it("does not accumulate the animatables excluded by the mask", () => {
                const scene = new Scene(subject);
                const animationGroup = createGroup(scene);
                animationGroup.mask = new AnimationGroupMask(["node1"]);
                let endCount = 0;
                animationGroup.onAnimationGroupEndObservable.add(() => {
                    endCount++;
                    animationGroup.start();
                });

                animationGroup.start();
                for (let i = 0; i < 45; i++) {
                    scene._animate(100);
                }

                expect(endCount).toBe(4);
                expect(animationGroup.animatables.length).toBe(2);
                expect(scene._activeAnimatables.length).toBe(2);

                animationGroup.dispose();
                expect(scene._activeAnimatables.length).toBe(0);
            });
        });

        it("releases the animatables excluded by the mask when it ends, without holding up the other animations", () => {
            const scene = new Scene(subject);
            const createAnimation = (lastFrame: number) => {
                const animation = new Animation("animation", "position.x", 10, Animation.ANIMATIONTYPE_FLOAT);
                animation.setKeys([
                    { frame: 0, value: 0 },
                    { frame: lastFrame, value: lastFrame },
                ]);
                return animation;
            };
            const animationGroup = new AnimationGroup("animationGroup", scene);
            for (const name of ["excluded0", "included", "excluded1"]) {
                animationGroup.addTargetedAnimation(createAnimation(10), new TransformNode(name, scene));
            }
            animationGroup.mask = new AnimationGroupMask(["included"]);
            const other = new TransformNode("other", scene);

            animationGroup.start();
            scene.beginDirectAnimation(other, [createAnimation(100)], 0, 100);
            for (let frame = 0; frame < 15; frame++) {
                scene._animate(100);
                expect(other.position.x).toBeCloseTo(frame);
            }

            expect(animationGroup.isStarted).toBe(false);
            expect(scene._activeAnimatables.length).toBe(1);
        });

        describe("normalize", () => {
            it.each([
                { type: "float", dataType: Animation.ANIMATIONTYPE_FLOAT, from: 0, to: 1, tangent: 0.05 },
                { type: "vector", dataType: Animation.ANIMATIONTYPE_VECTOR3, from: Vector3.Zero(), to: Vector3.One(), tangent: new Vector3(0.05, 0.05, 0.05) },
                {
                    type: "quaternion",
                    dataType: Animation.ANIMATIONTYPE_QUATERNION,
                    from: Quaternion.Identity(),
                    to: new Quaternion(0, 1, 0, 0),
                    tangent: new Quaternion(0, 0.05, 0, 0),
                },
            ])("holds the first and the last value of a shorter $type animation with tangents", ({ dataType, from, to, tangent }) => {
                const scene = new Scene(subject);
                const node = new TransformNode("node", scene);
                const short = new Animation("short", "metadata", 60, dataType);
                short.setKeys([
                    { frame: 60, value: from, inTangent: tangent, outTangent: tangent },
                    { frame: 120, value: to, inTangent: tangent, outTangent: tangent },
                ]);
                const animationGroup = new AnimationGroup("group", scene);
                animationGroup.addTargetedAnimation(short, node);
                const halfway = short.evaluate(90);

                animationGroup.normalize(0, 240);

                expect([0, 20, 40, 60].map((frame) => short.evaluate(frame))).toEqual([from, from, from, from]);
                expect(short.evaluate(90)).toEqual(halfway);
                expect([120, 160, 200, 240].map((frame) => short.evaluate(frame))).toEqual([to, to, to, to]);
            });
        });

        it("preserves out-of-range frames for the public legacy start contract", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            const beginDirectAnimation = vi.spyOn(scene, "beginDirectAnimation");

            animationGroup.start(false, 1, 90, 150);

            expect(beginDirectAnimation.mock.calls[0].slice(2, 6)).toEqual([90, 150, false, 1]);
        });

        it("suppresses stale completion when another block replaces the same animation", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            const first = new FlowGraphPlayAnimationBlock({ useVirtualTimeline: true });
            const second = new FlowGraphPlayAnimationBlock({ useVirtualTimeline: true });
            first.animationGroup.setValue(animationGroup, context);
            second.animationGroup.setValue(animationGroup, context);
            first.speed.setValue(1, context);
            second.speed.setValue(1, context);
            first.to.setValue(60, context);
            second.to.setValue(60, context);
            const firstDone = vi.spyOn(first.done, "_activateSignal");
            const secondDone = vi.spyOn(second.done, "_activateSignal");

            first._execute(context);
            second._execute(context);

            expect(firstDone).not.toHaveBeenCalled();
            expect(
                (context._getGlobalContextVariable("animationGroupObserverSets", new Map()) as Map<number, { block: FlowGraphPlayAnimationBlock }>).get(animationGroup.uniqueId)
                    ?.block
            ).toBe(second);
            animationGroup.stop();
            expect(firstDone).not.toHaveBeenCalled();
            expect(secondDone).toHaveBeenCalledTimes(1);
        });

        it("cleans the originating play block when a stop block ends its animation", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            const first = new FlowGraphPlayAnimationBlock({ useVirtualTimeline: true });
            first.animationGroup.setValue(animationGroup, context);
            first.speed.setValue(1, context);
            first.to.setValue(60, context);
            const firstDone = vi.spyOn(first.done, "_activateSignal");
            first._execute(context);
            expect(context.hasPendingBlocks).toBe(true);

            const stop = new FlowGraphStopAnimationBlock({ skipOnAnimationEnd: true });
            stop.animationGroup.setValue(animationGroup, context);
            stop._execute(context);

            expect(context.hasPendingBlocks).toBe(false);
            expect(firstDone).not.toHaveBeenCalled();
            expect((context._getGlobalContextVariable("animationGroupObserverSets", new Map()) as Map<number, unknown>).has(animationGroup.uniqueId)).toBe(false);
        });

        it("suppresses the originating done flow for a serialized legacy generic stop block", () => {
            const scene = new Scene(subject);
            const node = new TransformNode("node0", scene);
            const animation = new Animation("animation", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 60, value: 1 },
            ]);
            const animationGroup = new AnimationGroup("animationGroup0", scene);
            animationGroup.addTargetedAnimation(animation, node);
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            const play = new FlowGraphPlayAnimationBlock();
            play.animationGroup.setValue(animationGroup, context);
            const done = vi.spyOn(play.done, "_activateSignal");
            play._execute(context);
            const serializedStop: any = {};
            new FlowGraphStopAnimationBlock().serialize(serializedStop);
            const stop = ParseFlowGraphBlockWithClassType(serializedStop, { scene }, FlowGraphStopAnimationBlock) as FlowGraphStopAnimationBlock;
            stop.animationGroup.setValue(animationGroup, context);

            stop._execute(context);

            expect(done).not.toHaveBeenCalled();
            expect(context.hasPendingBlocks).toBe(false);
        });

        it("does not register an empty animation group as a pending task", () => {
            const scene = new Scene(subject);
            const animationGroup = new AnimationGroup("empty", scene);
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            const play = new FlowGraphPlayAnimationBlock();
            play.animationGroup.setValue(animationGroup, context);
            const error = vi.spyOn(play.error, "_activateSignal");
            const out = vi.spyOn(play.out, "_activateSignal");

            play._execute(context);

            expect(error).toHaveBeenCalledTimes(1);
            expect(out).not.toHaveBeenCalled();
            expect(context.hasPendingBlocks).toBe(false);
            expect(context._getGlobalContextVariable("currentlyRunningAnimationGroups", [])).toEqual([]);
            expect((context._getGlobalContextVariable("animationGroupObserverSets", new Map()) as Map<number, unknown>).size).toBe(0);
        });

        it("keeps other running animations tracked when one animation is stopped", () => {
            const scene = new Scene(subject);
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            const groups = [0, 1].map((index) => {
                const node = new TransformNode(`node${index}`, scene);
                const animation = new Animation(`animation${index}`, "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
                animation.setKeys([
                    { frame: 0, value: 0 },
                    { frame: 60, value: 1 },
                ]);
                const group = new AnimationGroup(`group${index}`, scene);
                group.addTargetedAnimation(animation, node);
                const play = new FlowGraphPlayAnimationBlock({ useVirtualTimeline: true });
                play.animationGroup.setValue(group, context);
                play.speed.setValue(1, context);
                play.to.setValue(60, context);
                play._execute(context);
                return group;
            });
            const stop = new FlowGraphStopAnimationBlock({ skipOnAnimationEnd: true });
            stop.animationGroup.setValue(groups[0], context);

            stop._execute(context);

            expect(context._getGlobalContextVariable("currentlyRunningAnimationGroups", [])).toEqual([groups[1].uniqueId]);
            expect(groups[1].isPlaying).toBe(true);
        });

        it("cancels every pending animation from a stable pending-block snapshot", () => {
            const scene = new Scene(subject);
            const coordinator = new FlowGraphCoordinator({ scene });
            const context = coordinator.createGraph().createContext();
            const groups = [0, 1].map((index) => {
                const node = new TransformNode(`node${index}`, scene);
                const animation = new Animation(`animation${index}`, "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
                animation.setKeys([
                    { frame: 0, value: 0 },
                    { frame: 60, value: 1 },
                ]);
                const group = new AnimationGroup(`group${index}`, scene);
                group.addTargetedAnimation(animation, node);
                const play = new FlowGraphPlayAnimationBlock();
                play.animationGroup.setValue(group, context);
                play._execute(context);
                return group;
            });

            context._clearPendingBlocks();

            expect(groups.every((group) => !group.isPlaying)).toBe(true);
            expect(context.hasPendingBlocks).toBe(false);
        });
    });
});
