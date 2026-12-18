import { FreeCamera } from "core/Cameras/freeCamera";
import { AbstractEngine } from "core/Engines/abstractEngine";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { ThinEngine } from "core/Engines/thinEngine";
import { WebGPUEngine } from "core/Engines/webgpuEngine";
import { StandardMaterial } from "core/Materials/standardMaterial";
import type { Effect } from "core/Materials/effect";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Mesh } from "core/Meshes/mesh";
import type { EventState } from "core/Misc/observable";
import { PrecisionDate } from "core/Misc/precisionDate";
import { SmartArray } from "core/Misc/smartArray";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Scene.executeWhenReady and whenReadyAsync poll isReady(). The tests check what an app can observe: how late the ready
 * notification is, how the number of checks evolves while the scene stays busy, and that the timeout and disposal are honoured.
 */
describe("Scene readiness polling", () => {
    let engine: NullEngine;
    let scene: Scene;
    let checks: number;

    // becomes ready after the given time, like effects whose shaders are still compiling when they are first checked
    const readyAfter = (ms: number) => {
        const readyTime = performance.now() + ms;
        scene.addIsReadyCheck({
            isReady: () => {
                checks++;
                return performance.now() >= readyTime;
            },
        });
    };

    beforeEach(() => {
        vi.useFakeTimers();
        engine = new NullEngine();
        scene = new Scene(engine);
        checks = 0;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("resolves whenReadyAsync shortly after the scene becomes ready", async () => {
        readyAfter(150);

        let resolved = false;
        void scene.whenReadyAsync().then(() => (resolved = true));

        await vi.advanceTimersByTimeAsync(149);
        expect(resolved).toBe(false);

        await vi.advanceTimersByTimeAsync(31);
        expect(resolved).toBe(true);
    });

    it("runs the callbacks of every executeWhenReady call once and stops checking", () => {
        readyAfter(40);
        const first = vi.fn();
        const second = vi.fn();

        scene.executeWhenReady(first);
        scene.executeWhenReady(second);
        vi.advanceTimersByTime(200);
        const checksWhenReady = checks;
        vi.advanceTimersByTime(1000);

        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
        expect(checks).toBe(checksWhenReady);
    });

    it("checks a scene that stays busy less and less often as the wait gets longer", () => {
        readyAfter(Infinity);
        scene.onReadyTimeoutDuration = 0;
        scene.executeWhenReady(() => {});

        vi.advanceTimersByTime(1000);
        const checksInFirstSecond = checks;
        vi.advanceTimersByTime(1000);
        const checksInSecondSecond = checks - checksInFirstSecond;
        vi.advanceTimersByTime(1000);
        const checksInThirdSecond = checks - checksInFirstSecond - checksInSecondSecond;

        expect(checksInSecondSecond).toBeLessThan(checksInFirstSecond);
        expect(checksInThirdSecond).toBeLessThanOrEqual(checksInSecondSecond);
        // generous absolute bound: a backed-off interval of 32 ms would traverse a large scene about three times as often as intended
        expect(checksInThirdSecond).toBeLessThanOrEqual(15);
    });

    it("keeps checking a scene that becomes ready late", async () => {
        readyAfter(3050);

        let resolved = false;
        void scene.whenReadyAsync().then(() => (resolved = true));

        await vi.advanceTimersByTimeAsync(3049);
        expect(resolved).toBe(false);

        await vi.advanceTimersByTimeAsync(150);
        expect(resolved).toBe(true);
    });

    it("still notifies onReadyTimeoutObservable when the scene does not get ready in time", () => {
        readyAfter(Infinity);
        scene.onReadyTimeoutDuration = 500;
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        const onReady = vi.fn();

        scene.executeWhenReady(onReady);
        vi.advanceTimersByTime(1000);

        expect(onTimeout).toHaveBeenCalledTimes(1);
        expect(onReady).not.toHaveBeenCalled();
    });

    it("reports a scene that becomes ready just before the deadline as ready, not as timed out", () => {
        scene.onReadyTimeoutDuration = 105;
        readyAfter(104);
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        const onReady = vi.fn();

        scene.executeWhenReady(onReady);
        vi.advanceTimersByTime(105);

        expect(onReady).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(300);
        expect(onTimeout).not.toHaveBeenCalled();
    });

    it("checks readiness before the timeout when the timer is delivered after the deadline", () => {
        // a timer that fires late, like a busy main thread: the clock jumps past the deadline before the retry runs
        let now = 1000;
        vi.spyOn(PrecisionDate, "Now", "get").mockImplementation(() => now);
        scene.onReadyTimeoutDuration = 105;
        let ready = false;
        scene.addIsReadyCheck({ isReady: () => ready });
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        const onReady = vi.fn();

        scene.executeWhenReady(onReady);
        ready = true;
        now = 1112;
        vi.runOnlyPendingTimers();

        expect(onReady).toHaveBeenCalledTimes(1);
        expect(onTimeout).not.toHaveBeenCalled();
    });

    it("treats a scene that is still unready at the deadline as timed out, even if it gets ready right after", () => {
        scene.onReadyTimeoutDuration = 105;
        readyAfter(106);
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        const onReady = vi.fn();

        scene.executeWhenReady(onReady);
        vi.advanceTimersByTime(300);

        expect(onTimeout).toHaveBeenCalledTimes(1);
        expect(onReady).not.toHaveBeenCalled();
    });

    it("does not keep pushing the next check back while short loads keep finishing", () => {
        const loading = {};
        scene.addPendingData(loading);
        let ready = false;
        scene.addIsReadyCheck({ isReady: () => ready });
        const onReady = vi.fn();
        scene.executeWhenReady(onReady);
        vi.advanceTimersByTime(2000);
        scene.removePendingData(loading);

        // the scene becomes ready while loads finish every 10 ms, which is more often than the 16 ms fast interval
        ready = true;
        for (let i = 0; i < 4; i++) {
            vi.advanceTimersByTime(10);
            const shortLoad = {};
            scene.addPendingData(shortLoad);
            scene.removePendingData(shortLoad);
        }

        expect(onReady).toHaveBeenCalledTimes(1);
    });

    it("serves a wait with the ordinary check without waiting for the render targets of a later strict wait", () => {
        // the default loading screen wait does not check render targets, a later strict wait joins the poll that is already running
        let renderTargetReady = false;
        scene.customRenderTargets.push({ isReadyForRendering: () => renderTargetReady } as unknown as RenderTargetTexture);
        // still busy at the first check, so that the default wait is pending when the strict one joins
        readyAfter(50);
        const defaultWait = vi.fn();
        const strictWait = vi.fn();
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);

        scene.executeWhenReady(defaultWait);
        scene.executeWhenReady(strictWait, true);
        vi.advanceTimersByTime(48);

        expect(defaultWait).not.toHaveBeenCalled();

        vi.advanceTimersByTime(20);

        expect(defaultWait).toHaveBeenCalledTimes(1);
        expect(strictWait).not.toHaveBeenCalled();

        // the render targets are still polled for the strict wait, and only then it is served
        vi.advanceTimersByTime(200);
        expect(strictWait).not.toHaveBeenCalled();
        renderTargetReady = true;
        vi.advanceTimersByTime(110);

        expect(strictWait).toHaveBeenCalledTimes(1);
        expect(defaultWait).toHaveBeenCalledTimes(1);
        expect(onTimeout).not.toHaveBeenCalled();
        scene.customRenderTargets.length = 0;
    });

    it("lets removeCallback on onReadyObservable cancel a strict wait", () => {
        let renderTargetReady = false;
        scene.customRenderTargets.push({ isReadyForRendering: () => renderTargetReady } as unknown as RenderTargetTexture);
        const strictWait = vi.fn();
        const observer = vi.fn();
        scene.onReadyObservable.addOnce(observer);

        scene.executeWhenReady(strictWait, true);
        expect(scene.onReadyObservable.removeCallback(strictWait)).toBe(true);
        vi.advanceTimersByTime(100);
        renderTargetReady = true;
        vi.advanceTimersByTime(200);

        expect(observer).toHaveBeenCalledTimes(1);
        expect(strictWait).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        scene.customRenderTargets.length = 0;
    });

    it("notifies an observer added to onReadyObservable once, with the strict wait it shares the render targets check with", () => {
        let renderTargetReady = false;
        scene.customRenderTargets.push({ isReadyForRendering: () => renderTargetReady } as unknown as RenderTargetTexture);
        const permanent = vi.fn();
        const defaultWait = vi.fn();
        const strictWait = vi.fn();
        scene.onReadyObservable.add(permanent);

        scene.executeWhenReady(strictWait, true);
        scene.executeWhenReady(defaultWait);
        vi.advanceTimersByTime(100);
        expect(defaultWait).toHaveBeenCalledTimes(1);
        expect(permanent).not.toHaveBeenCalled();
        expect(strictWait).not.toHaveBeenCalled();

        renderTargetReady = true;
        vi.advanceTimersByTime(200);

        expect(permanent).toHaveBeenCalledTimes(1);
        expect(strictWait).toHaveBeenCalledTimes(1);
        expect(defaultWait).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        scene.customRenderTargets.length = 0;
    });

    it("calls the observers in the order they were added when no wait asked for the render targets", () => {
        const order: string[] = [];
        scene.onReadyObservable.add(() => order.push("direct"));
        scene.onReadyObservable.add(() => order.push("direct first"), -1, true);

        scene.executeWhenReady(() => order.push("wait"));

        expect(order).toEqual(["direct first", "direct", "wait"]);
    });

    it("calls a waiter once when its callback registers another wait on a scene that is ready", () => {
        let calls = 0;
        scene.executeWhenReady(() => {
            calls++;
            if (calls < 5) {
                scene.executeWhenReady(() => {});
            }
        });

        expect(calls).toBe(1);
    });

    it("does not call the waiters that follow a callback which disposes the scene", () => {
        const after = vi.fn();
        readyAfter(50);
        scene.executeWhenReady(() => scene.dispose());
        scene.executeWhenReady(after);
        vi.advanceTimersByTime(100);

        expect(after).not.toHaveBeenCalled();
    });

    it("calls an observer added to onReadyObservable with its scope and lets it skip the observers after it", () => {
        const owner = {
            calls: 0,
            onReady() {
                this.calls++;
            },
        };
        const skipped = vi.fn();
        scene.onReadyObservable.add(owner.onReady, -1, false, owner);
        scene.onReadyObservable.add((_, state) => (state.skipNextObservers = true));
        scene.onReadyObservable.add(skipped);
        scene.executeWhenReady(vi.fn());

        expect(owner.calls).toBe(1);
        expect(skipped).not.toHaveBeenCalled();
        // The observers are taken out of the list on the next tick, and no readiness check is left scheduled
        vi.advanceTimersByTime(200);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("does not call the observers after a callback that cleared onReadyObservable", () => {
        const after = vi.fn();
        const directAfter = vi.fn();
        readyAfter(50);
        scene.executeWhenReady(() => scene.onReadyObservable.clear());
        scene.executeWhenReady(after);
        scene.onReadyObservable.add(directAfter);
        vi.advanceTimersByTime(100);

        expect(after).not.toHaveBeenCalled();
        expect(directAfter).not.toHaveBeenCalled();
    });

    it("does not call an observer that an earlier callback removed with its handle", () => {
        const after = vi.fn();
        readyAfter(50);
        scene.executeWhenReady(() => scene.onReadyObservable.remove(next));
        const next = scene.onReadyObservable.add(after);
        vi.advanceTimersByTime(100);

        expect(after).not.toHaveBeenCalled();
    });

    it("does not call an observer that an earlier callback removed with its own remove", () => {
        const after = vi.fn();
        readyAfter(50);
        scene.executeWhenReady(() => handle.remove());
        const handle = scene.onReadyObservable.add(after);
        vi.advanceTimersByTime(100);

        expect(after).not.toHaveBeenCalled();
    });

    it("does not report the timeout to the observers of a wait that completed when a callback starts the next wait", () => {
        let ready = false;
        scene.addIsReadyCheck({ isReady: () => ready });
        scene.onReadyTimeoutDuration = 100;
        const onTimeout = vi.fn();
        const second = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        scene.executeWhenReady(() => {
            ready = false;
            scene.executeWhenReady(second);
        });
        vi.advanceTimersByTime(30);
        ready = true;
        vi.advanceTimersByTime(20);
        expect(second).not.toHaveBeenCalled();
        vi.advanceTimersByTime(500);

        expect(second).not.toHaveBeenCalled();
        expect(onTimeout).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("probes the render targets in the same poll as the ordinary check, so that a target that starts initializing on its first probe is ready in time", () => {
        // the target needs 100 ms from its first probe, the ordinary check passes at 300 ms, and the wait has 350 ms
        let firstProbe = -1;
        scene.customRenderTargets.push({
            isReadyForRendering: () => {
                firstProbe = firstProbe < 0 ? performance.now() : firstProbe;
                return performance.now() - firstProbe >= 100;
            },
        } as unknown as RenderTargetTexture);
        readyAfter(300);
        scene.onReadyTimeoutDuration = 350;
        const defaultWait = vi.fn();
        const strictWait = vi.fn();
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);

        scene.executeWhenReady(defaultWait);
        scene.executeWhenReady(strictWait, true);
        vi.advanceTimersByTime(400);

        expect(defaultWait).toHaveBeenCalledTimes(1);
        expect(strictWait).toHaveBeenCalledTimes(1);
        expect(onTimeout).not.toHaveBeenCalled();
        scene.customRenderTargets.length = 0;
    });

    it("calls a wait on the render targets when a target that finishes on the last check makes a registered check pass", () => {
        // the render target is the first to see that the deadline poll is due, and the check registered with addIsReadyCheck follows it
        let flag = false;
        const readyTime = performance.now() + 99;
        scene.customRenderTargets.push({
            isReadyForRendering: () => {
                flag ||= performance.now() >= readyTime;
                return flag;
            },
        } as unknown as RenderTargetTexture);
        scene.addIsReadyCheck({ isReady: () => flag });
        scene.onReadyTimeoutDuration = 100;
        const strictWait = vi.fn();
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        scene.executeWhenReady(strictWait, true);
        vi.advanceTimersByTime(300);

        expect(strictWait).toHaveBeenCalledTimes(1);
        expect(onTimeout).not.toHaveBeenCalled();
        scene.customRenderTargets.length = 0;
    });

    it("gives a wait that a callback requests on the last check a check of its own", () => {
        // the scene is first ready at the check that runs at the deadline
        readyAfter(99);
        scene.onReadyTimeoutDuration = 100;
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        const second = vi.fn();
        scene.executeWhenReady(() => scene.executeWhenReady(second));
        vi.advanceTimersByTime(99);
        expect(second).not.toHaveBeenCalled();
        vi.advanceTimersByTime(200);

        expect(second).toHaveBeenCalledTimes(1);
        expect(onTimeout).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("gives a wait that an ordinary callback requests on the last check a check of its own when a strict wait times out there", () => {
        // the render target never gets ready, the ordinary check passes at 99 ms and the deadline is 100 ms
        scene.customRenderTargets.push({ isReadyForRendering: () => false } as unknown as RenderTargetTexture);
        readyAfter(99);
        scene.onReadyTimeoutDuration = 100;
        const strictWait = vi.fn();
        const second = vi.fn();
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        scene.executeWhenReady(() => scene.executeWhenReady(second));
        scene.executeWhenReady(strictWait, true);
        vi.advanceTimersByTime(300);

        expect(second).toHaveBeenCalledTimes(1);
        expect(strictWait).not.toHaveBeenCalled();
        expect(onTimeout).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        scene.customRenderTargets.length = 0;
    });

    it("lets an observer added first suppress a waiter that is ready in the same poll, strict wait or not", () => {
        scene.customRenderTargets.push({ isReadyForRendering: () => true } as unknown as RenderTargetTexture);
        readyAfter(50);
        const ordinary = vi.fn();
        const strict = vi.fn();
        scene.executeWhenReady(ordinary);
        scene.executeWhenReady(strict, true);
        scene.onReadyObservable.add((_, state) => (state.skipNextObservers = true), -1, true);
        vi.advanceTimersByTime(100);

        expect(ordinary).not.toHaveBeenCalled();
        expect(strict).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        scene.customRenderTargets.length = 0;
    });

    it("hands the scene as the last return value, and never calls an observer whose mask is zero", () => {
        const seen: unknown[] = [];
        const masked = vi.fn();
        readyAfter(50);
        scene.executeWhenReady(vi.fn());
        scene.onReadyObservable.add(
            (_, state) => {
                seen.push(state.lastReturnValue);
            },
            -1,
            true
        );
        scene.onReadyObservable.add(masked, 0);
        vi.advanceTimersByTime(100);

        expect(seen).toEqual([scene]);
        expect(masked).not.toHaveBeenCalled();
    });

    it("still times out a strict wait on its render targets after the ordinary wait was served", () => {
        scene.onReadyTimeoutDuration = 500;
        readyAfter(50);
        let renderTargetReady = false;
        scene.customRenderTargets.push({ isReadyForRendering: () => renderTargetReady } as unknown as RenderTargetTexture);
        const defaultWait = vi.fn();
        const strictWait = vi.fn();
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);

        scene.executeWhenReady(defaultWait);
        scene.executeWhenReady(strictWait, true);
        vi.advanceTimersByTime(1000);

        expect(defaultWait).toHaveBeenCalledTimes(1);
        expect(strictWait).not.toHaveBeenCalled();
        expect(onTimeout).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);

        // the strict wait that timed out is gone: a later wait does not run it
        renderTargetReady = true;
        scene.executeWhenReady(() => {});
        vi.advanceTimersByTime(100);

        expect(strictWait).not.toHaveBeenCalled();
        scene.customRenderTargets.length = 0;
    });

    it("keeps a strict wait that joins during an ordinary check pending until the render targets are checked", () => {
        let renderTargetReady = false;
        scene.customRenderTargets.push({ isReadyForRendering: () => renderTargetReady } as unknown as RenderTargetTexture);
        const defaultWait = vi.fn();
        const strictWait = vi.fn();
        // the scene gets ready at 30 ms, and a check joins a strict wait once while that check runs, after the check has skipped the render targets
        const readyTime = performance.now() + 30;
        let joined = false;
        scene.addIsReadyCheck({
            isReady: () => {
                if (performance.now() < readyTime) {
                    return false;
                }
                if (!joined) {
                    joined = true;
                    scene.executeWhenReady(strictWait, true);
                }
                return true;
            },
        });

        scene.executeWhenReady(defaultWait);
        vi.advanceTimersByTime(100);

        expect(joined).toBe(true);
        expect(defaultWait).toHaveBeenCalledTimes(1);
        expect(strictWait).not.toHaveBeenCalled();

        renderTargetReady = true;
        vi.advanceTimersByTime(20);

        expect(strictWait).toHaveBeenCalledTimes(1);
        scene.customRenderTargets.length = 0;
    });

    it("runs no check and no callback after the scene is disposed", () => {
        scene.onReadyTimeoutDuration = 105;
        readyAfter(Infinity);
        const onReady = vi.fn();
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);

        scene.executeWhenReady(onReady);
        vi.advanceTimersByTime(98);
        scene.dispose();
        const checksAtDispose = checks;
        const timersAtDispose = vi.getTimerCount();
        vi.advanceTimersByTime(1000);

        expect(timersAtDispose).toBe(0);
        expect(checks).toBe(checksAtDispose);
        expect(onReady).not.toHaveBeenCalled();
        expect(onTimeout).not.toHaveBeenCalled();
    });

    it("reports a wait that started before a long load shortly after the load has finished", async () => {
        // the loading screen of AppendSceneAsync starts waiting before the data is requested
        const loading = {};
        scene.addPendingData(loading);
        scene.executeWhenReady(() => {});
        await vi.advanceTimersByTimeAsync(2000);

        // the app waits for the scene once its own load is done, and shaders need a few more milliseconds
        scene.removePendingData(loading);
        readyAfter(40);
        let resolved = false;
        void scene.whenReadyAsync().then(() => (resolved = true));

        await vi.advanceTimersByTimeAsync(39);
        expect(resolved).toBe(false);

        await vi.advanceTimersByTimeAsync(31);
        expect(resolved).toBe(true);
    });

    it("wakes a backed-off wait up when a long load finishes right after one of its checks", async () => {
        // the loading screen of AppendSceneAsync starts waiting before the data is requested, and its last check before the load ends was at 2008 ms, the next one is due at 2108 ms
        const loading = {};
        scene.addPendingData(loading);
        scene.executeWhenReady(() => {});
        await vi.advanceTimersByTimeAsync(2030);

        scene.removePendingData(loading);
        readyAfter(40);
        let resolved = false;
        void scene.whenReadyAsync().then(() => (resolved = true));

        await vi.advanceTimersByTimeAsync(39);
        expect(resolved).toBe(false);

        await vi.advanceTimersByTimeAsync(31);
        expect(resolved).toBe(true);
    });

    it("does not extend the timeout when the load finishes", () => {
        scene.onReadyTimeoutDuration = 3000;
        readyAfter(Infinity);
        const loading = {};
        scene.addPendingData(loading);
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);

        scene.executeWhenReady(() => {});
        vi.advanceTimersByTime(2000);
        scene.removePendingData(loading);
        vi.advanceTimersByTime(1100);

        expect(onTimeout).toHaveBeenCalledTimes(1);
    });

    it("keeps a single retry timer when data is loaded and removed from a ready callback", () => {
        let busy = false;
        scene.addIsReadyCheck({ isReady: () => !busy });
        readyAfter(30);

        scene.executeWhenReady(() => {
            // a new load starts and ends while the ready notification is being delivered, then the scene gets busy again
            const loading = {};
            scene.addPendingData(loading);
            scene.removePendingData(loading);
            busy = true;
        });
        vi.advanceTimersByTime(35);

        // the next wait must be the only one polling
        scene.executeWhenReady(() => {});
        expect(vi.getTimerCount()).toBe(1);
    });

    it("keeps a single retry timer when a readiness check removes the last pending data", () => {
        const loading = {};
        scene.addPendingData(loading);
        let armed = false;
        scene.addIsReadyCheck({
            isReady: () => {
                if (armed) {
                    armed = false;
                    scene.removePendingData(loading);
                }
                return false;
            },
        });

        scene.executeWhenReady(() => {});
        armed = true;
        vi.advanceTimersByTime(20);

        expect(armed).toBe(false);
        expect(vi.getTimerCount()).toBe(1);
    });

    // Creates the effect, or gets it from the cache of the engine, the way a material does. Its readiness is the given one.
    const requestEffect = (key: string, isReady: () => boolean) => {
        const effect = engine.createEffect(
            { vertexSource: key, fragmentSource: key },
            { attributes: [], uniformsNames: [], uniformBuffersNames: [], samplers: [], defines: "" } as any,
            engine
        );
        if (!vi.isMockFunction(effect.isReady)) {
            vi.spyOn(effect, "isReady").mockImplementation(isReady);
        }
        return effect;
    };

    const removeEffect = (effect?: Effect) => {
        if (effect) {
            delete (engine as unknown as { _compiledEffects: { [key: string]: Effect } })._compiledEffects[effect._key];
        }
    };

    // NullEngine reports every effect ready: use the WebGL check, and let the first probe of a render target start an effect that stays pending
    const renderTargetStartingAnEffect = () => {
        const state: { ready: boolean; probes: number; effect?: Effect } = { ready: false, probes: 0 };
        engine.areAllEffectsReady = ThinEngine.prototype.areAllEffectsReady;
        const texture = new RenderTargetTexture("starting", 8, scene);
        texture._objectRenderer._checkReadiness = () => {
            state.probes++;
            state.effect ??= requestEffect("renderTargetOnly", () => state.ready);
            return state.ready;
        };
        scene.customRenderTargets.push(texture);
        return {
            state,
            release: () => {
                removeEffect(state.effect);
                scene.customRenderTargets.length = 0;
                texture.dispose();
            },
        };
    };

    it.each([
        ["the wait on the render targets starts first", true],
        ["the ordinary wait starts first", false],
    ])("does not hold an ordinary wait back for an effect that only a render target started, when %s", (_, strictFirst) => {
        const target = renderTargetStartingAnEffect();
        readyAfter(50);
        const probesWhenOrdinaryRan: number[] = [];
        const ordinary = vi.fn(() => probesWhenOrdinaryRan.push(target.state.probes));
        const strict = vi.fn();

        if (strictFirst) {
            scene.executeWhenReady(strict, true);
            scene.executeWhenReady(ordinary);
        } else {
            scene.executeWhenReady(ordinary);
            scene.executeWhenReady(strict, true);
        }
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();
        // the effect was started by the first probe and was still pending when the ordinary check passed, on a later poll
        expect(probesWhenOrdinaryRan[0]).toBeGreaterThan(1);

        target.state.ready = true;
        vi.advanceTimersByTime(200);

        expect(strict).toHaveBeenCalledTimes(1);
        target.release();
    });

    it("keeps a strict wait pending when an isReady override accepts false and refuses true", () => {
        scene.customRenderTargets.push({ isReadyForRendering: () => true } as unknown as RenderTargetTexture);
        let strictAnswer = false;
        scene.isReady = (checkRenderTargets = true) => (checkRenderTargets ? strictAnswer : true);
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();

        strictAnswer = true;
        vi.advanceTimersByTime(200);

        expect(strict).toHaveBeenCalledTimes(1);
        scene.customRenderTargets.length = 0;
    });

    it("serves a strict wait when an isReady override accepts true and refuses false", () => {
        scene.customRenderTargets.push({ isReadyForRendering: () => true } as unknown as RenderTargetTexture);
        scene.isReady = (checkRenderTargets = true) => checkRenderTargets;
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(ordinary);
        scene.executeWhenReady(strict, true);
        vi.advanceTimersByTime(200);

        expect(strict).toHaveBeenCalledTimes(1);
        expect(ordinary).toHaveBeenCalledTimes(1);
        scene.customRenderTargets.length = 0;
    });

    it("does not hold an ordinary wait back for an effect that a render target started when isReady is overridden", () => {
        const target = renderTargetStartingAnEffect();
        const isReady = scene.isReady;
        scene.isReady = (checkRenderTargets) => isReady.call(scene, checkRenderTargets);
        readyAfter(50);
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();

        target.state.ready = true;
        vi.advanceTimersByTime(200);

        expect(strict).toHaveBeenCalledTimes(1);
        target.release();
    });

    it("does not hold an ordinary wait back for an effect of a render target that an isReady override probes through the scene", () => {
        const target = renderTargetStartingAnEffect();
        const own = scene.customRenderTargets.pop()!;
        const isReady = scene.isReady;
        scene.isReady = (checkRenderTargets) => {
            const ready = isReady.call(scene, checkRenderTargets);
            return checkRenderTargets ? scene.isRenderTargetReadyForRendering(own) && ready : ready;
        };
        readyAfter(50);
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();

        target.state.ready = true;
        vi.advanceTimersByTime(200);

        expect(strict).toHaveBeenCalledTimes(1);
        target.release();
    });

    it("gives the direct observers the ordinary result when a callback cancels the last strict wait on the last check", () => {
        scene.customRenderTargets.push({ isReadyForRendering: () => false } as unknown as RenderTargetTexture);
        readyAfter(99);
        scene.onReadyTimeoutDuration = 100;
        const strict = vi.fn();
        const direct = vi.fn();
        const onTimeout = vi.fn();
        scene.onReadyTimeoutObservable.add(onTimeout);
        scene.executeWhenReady(() => scene.onReadyObservable.removeCallback(strict));
        scene.executeWhenReady(strict, true);
        scene.onReadyObservable.add(direct);
        vi.advanceTimersByTime(300);

        expect(direct).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();
        expect(onTimeout).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        scene.customRenderTargets.length = 0;
    });

    it("keeps the direct observers skipped when the callback that cancels the last strict wait skips the observers after itself", () => {
        scene.customRenderTargets.push({ isReadyForRendering: () => false } as unknown as RenderTargetTexture);
        readyAfter(50);
        const before = vi.fn();
        const after = vi.fn();
        const strict = vi.fn();
        scene.executeWhenReady(strict, true);
        scene.onReadyObservable.add(before);
        scene.executeWhenReady((...args: unknown[]) => {
            scene.onReadyObservable.removeCallback(strict);
            (args[1] as EventState).skipNextObservers = true;
        });
        scene.onReadyObservable.add(after);
        vi.advanceTimersByTime(100);

        expect(before).toHaveBeenCalledTimes(1);
        expect(after).not.toHaveBeenCalled();
        expect(strict).not.toHaveBeenCalled();
        expect(scene.onReadyObservable.hasObservers()).toBe(false);
        // the removed observers are unregistered on a zero delay timer
        expect(vi.getTimerCount()).toBe(0);
        scene.customRenderTargets.length = 0;
    });

    it("keeps the direct observers waiting for the strict wait when an ordinary callback skips without cancelling it", () => {
        let targetReady = false;
        scene.customRenderTargets.push({ isReadyForRendering: () => targetReady } as unknown as RenderTargetTexture);
        const strict = vi.fn();
        const direct = vi.fn();
        scene.executeWhenReady(strict, true);
        scene.executeWhenReady((...args: unknown[]) => ((args[1] as EventState).skipNextObservers = true));
        scene.onReadyObservable.add(direct);
        vi.advanceTimersByTime(100);

        expect(direct).not.toHaveBeenCalled();
        targetReady = true;
        vi.advanceTimersByTime(200);

        expect(strict).toHaveBeenCalledTimes(1);
        expect(direct).toHaveBeenCalledTimes(1);
        scene.customRenderTargets.length = 0;
    });

    it("does not leave a skipped direct observer for a wait that the skipping callback starts", () => {
        scene.customRenderTargets.push({ isReadyForRendering: () => false } as unknown as RenderTargetTexture);
        const strict = vi.fn();
        const after = vi.fn();
        const next = vi.fn();
        let ready = false;
        scene.addIsReadyCheck({ isReady: () => ready });
        scene.executeWhenReady(strict, true);
        scene.executeWhenReady((...args: unknown[]) => {
            scene.onReadyObservable.removeCallback(strict);
            scene.executeWhenReady(next);
            (args[1] as EventState).skipNextObservers = true;
        });
        scene.onReadyObservable.add(after);
        ready = true;
        vi.advanceTimersByTime(200);

        expect(next).toHaveBeenCalledTimes(1);
        expect(after).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        scene.customRenderTargets.length = 0;
    });

    it.each([
        ["an ordinary callback on the last check", false],
        ["a timeout observer", true],
    ])("keeps the timeout observer of a wait that %s starts for the deadline of that wait", (_, fromTimeoutObserver) => {
        scene.customRenderTargets.push({ isReadyForRendering: () => false } as unknown as RenderTargetTexture);
        let ready = false;
        scene.addIsReadyCheck({ isReady: () => ready });
        scene.onReadyTimeoutDuration = 100;
        const firstTimeout = vi.fn();
        const secondTimeout = vi.fn();
        const startNextWait = () => {
            ready = false;
            scene.onReadyTimeoutObservable.addOnce(secondTimeout);
            scene.executeWhenReady(() => {});
        };
        scene.onReadyTimeoutObservable.addOnce(() => {
            firstTimeout();
            if (fromTimeoutObserver) {
                startNextWait();
            }
        });
        scene.executeWhenReady(() => {
            if (!fromTimeoutObserver) {
                startNextWait();
            }
        });
        scene.executeWhenReady(() => {}, true);
        vi.advanceTimersByTime(99);
        ready = !fromTimeoutObserver;
        vi.advanceTimersByTime(1);

        expect(firstTimeout).toHaveBeenCalledTimes(1);
        expect(secondTimeout).not.toHaveBeenCalled();

        vi.advanceTimersByTime(99);
        expect(secondTimeout).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);

        expect(secondTimeout).toHaveBeenCalledTimes(1);
        expect(firstTimeout).toHaveBeenCalledTimes(1);
        // removed observers are unregistered on a zero delay timer
        vi.advanceTimersByTime(10);
        expect(vi.getTimerCount()).toBe(0);
        scene.customRenderTargets.length = 0;
    });

    it.each([
        ["removes it", (_state: EventState, remove: () => void) => remove()],
        ["skips the observers after itself", (state: EventState) => (state.skipNextObservers = true)],
    ])("does not call a later timeout observer when an earlier one %s", (_, stop) => {
        readyAfter(Infinity);
        scene.onReadyTimeoutDuration = 100;
        const later = vi.fn();
        const earlier = vi.fn((_scene: Scene, state: EventState) => {
            stop(state, () => scene.onReadyTimeoutObservable.removeCallback(later));
        });
        scene.onReadyTimeoutObservable.add(earlier);
        scene.onReadyTimeoutObservable.add(later);
        scene.executeWhenReady(() => {});
        vi.advanceTimersByTime(100);

        expect(earlier).toHaveBeenCalledTimes(1);
        expect(later).not.toHaveBeenCalled();
    });

    it.each([
        [
            "the override itself, after the built-in check",
            (_: { probes: number }, create: () => void) => {
                const isReady = scene.isReady;
                scene.isReady = (checkRenderTargets) => {
                    const ready = isReady.call(scene, checkRenderTargets);
                    if (checkRenderTargets) {
                        create();
                    }
                    return ready;
                };
            },
        ],
        [
            "a shared check that runs after the probes",
            (state: { probes: number }, create: () => void) => {
                const isReady = scene.isReady;
                scene.isReady = (checkRenderTargets) => isReady.call(scene, checkRenderTargets);
                scene.addIsReadyCheck({
                    isReady: () => {
                        if (state.probes > 0) {
                            create();
                        }
                        return true;
                    },
                });
            },
        ],
    ])("holds an ordinary wait back for an effect of the strict check that no render target probe created: %s", (_, install) => {
        const target = renderTargetStartingAnEffect();
        let sharedReady = false;
        let shared: Effect | undefined;
        install(target.state, () => (shared ??= requestEffect("shared", () => sharedReady)));
        // the first ordinary check fails, so that the shared effect exists before an ordinary check can pass
        readyAfter(50);
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).not.toHaveBeenCalled();
        expect(strict).not.toHaveBeenCalled();

        sharedReady = true;
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();

        target.state.ready = true;
        vi.advanceTimersByTime(200);

        expect(strict).toHaveBeenCalledTimes(1);
        removeEffect(shared);
        target.release();
    });

    it("restores the render pass id and stops recording effects when an isReady override throws in the strict check", () => {
        const target = renderTargetStartingAnEffect();
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        camera.renderPassId = 7;
        const isReady = scene.isReady;
        let fail = true;
        scene.isReady = (checkRenderTargets) => {
            if (checkRenderTargets && fail) {
                throw new Error("strict check failed");
            }
            return isReady.call(scene, checkRenderTargets);
        };
        engine.currentRenderPassId = 3;

        expect(() => scene.executeWhenReady(vi.fn(), true)).toThrow("strict check failed");
        expect(engine.currentRenderPassId).toBe(3);

        // the effect that this call of the application starts must not be left out of a later wait
        fail = false;
        scene.isReady(true);
        const ordinary = vi.fn();
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).not.toHaveBeenCalled();
        target.release();
    });

    it.each(["a mixed wait", "a wait on the render targets alone"])("runs the shared checks once for each probe of the render targets while %s stays busy", (waits) => {
        let probes = 0;
        scene.customRenderTargets.push({
            isReadyForRendering: () => {
                probes++;
                return false;
            },
        } as unknown as RenderTargetTexture);
        readyAfter(Infinity);
        scene.onReadyTimeoutDuration = 0;
        if (waits === "a mixed wait") {
            scene.executeWhenReady(() => {});
        }
        scene.executeWhenReady(() => {}, true);
        const probesAtStart = probes;
        const checksAtStart = checks;
        vi.advanceTimersByTime(1000);

        expect(probes).toBeGreaterThan(probesAtStart);
        expect(checks - checksAtStart).toBeLessThanOrEqual(probes - probesAtStart);
        scene.customRenderTargets.length = 0;
    });

    it("holds a strict wait back for a render target of a material", () => {
        const material = new StandardMaterial("material", scene);
        const box = CreateBox("box", {}, scene);
        box.material = material;
        // keeps the shader of the material from being loaded and compiled
        vi.spyOn(box, "isReady").mockReturnValue(true);
        let ready = false;
        const targets = new SmartArray<RenderTargetTexture>(1);
        targets.push({ isReadyForRendering: () => ready } as unknown as RenderTargetTexture);
        Object.defineProperty(material, "hasRenderTargetTextures", { get: () => true });
        material.getRenderTargetTextures = () => targets;
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        vi.advanceTimersByTime(200);
        expect(strict).not.toHaveBeenCalled();

        ready = true;
        vi.advanceTimersByTime(200);
        expect(strict).toHaveBeenCalledTimes(1);
    });

    it("does not probe the render targets of a material while its mesh is not ready", () => {
        const material = new StandardMaterial("material", scene);
        const box = CreateBox("box", {}, scene);
        box.material = material;
        let meshReady = false;
        vi.spyOn(box, "isReady").mockImplementation(() => meshReady);
        const probe = vi.fn(() => true);
        const targets = new SmartArray<RenderTargetTexture>(1);
        targets.push({ isReadyForRendering: probe } as unknown as RenderTargetTexture);
        Object.defineProperty(material, "hasRenderTargetTextures", { get: () => true });
        material.getRenderTargetTextures = () => targets;
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        vi.advanceTimersByTime(200);
        expect(probe).not.toHaveBeenCalled();
        expect(strict).not.toHaveBeenCalled();

        meshReady = true;
        vi.advanceTimersByTime(200);
        expect(probe).toHaveBeenCalled();
        expect(strict).toHaveBeenCalledTimes(1);
    });

    it("keeps every effect in an isReady(false) call of the application during a wait on the render targets", () => {
        const target = renderTargetStartingAnEffect();
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        vi.advanceTimersByTime(100);

        expect(strict).not.toHaveBeenCalled();
        expect(scene.isReady(false)).toBe(false);

        target.state.ready = true;
        vi.advanceTimersByTime(100);

        expect(strict).toHaveBeenCalledTimes(1);
        expect(scene.isReady(false)).toBe(true);
        target.release();
    });

    it("holds an ordinary wait back for a render target effect that another object of the scene checks itself", () => {
        const target = renderTargetStartingAnEffect();
        // a mesh, a particle system or a layer reports the effect it was given, which is the cached object when the key is shared
        scene.addIsReadyCheck({ isReady: () => target.state.effect?.isReady() ?? true });
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).not.toHaveBeenCalled();
        expect(strict).not.toHaveBeenCalled();

        target.state.ready = true;
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).toHaveBeenCalledTimes(1);
        target.release();
    });

    it("holds an ordinary wait back for a pending effect that a render target probe and a check of the scene both request", () => {
        engine.areAllEffectsReady = ThinEngine.prototype.areAllEffectsReady;
        // the check returns true without testing the effect, so only the effect cache can hold the ordinary wait back
        scene.customRenderTargets.push({
            isReadyForRendering: () => {
                requestEffect("shared", () => false);
                return false;
            },
            dispose: () => {},
        } as unknown as RenderTargetTexture);
        scene.addIsReadyCheck({
            isReady: () => {
                requestEffect("shared", () => false);
                return true;
            },
        });
        const strict = vi.fn();
        const ordinary = vi.fn();

        scene.executeWhenReady(strict, true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(500);

        expect(ordinary).not.toHaveBeenCalled();
        expect(strict).not.toHaveBeenCalled();
        scene.customRenderTargets.length = 0;
    });

    it("leaves a pending render target effect out of the ordinary wait that a callback starts after a nested strict wait", () => {
        const target = renderTargetStartingAnEffect();
        const strict = vi.fn();
        const ordinary = vi.fn();
        scene.executeWhenReady(() => {
            // the strict wait polls at once and starts the effect before the outer poll has finished
            scene.executeWhenReady(strict, true);
            scene.executeWhenReady(ordinary);
        });

        vi.advanceTimersByTime(200);
        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();
        target.release();
    });

    it("leaves a pending render target effect out of the ordinary wait that a strict timeout callback starts with a new strict wait", () => {
        const target = renderTargetStartingAnEffect();
        scene.onReadyTimeoutDuration = 100;
        const strict = vi.fn();
        const ordinary = vi.fn();
        scene.onReadyTimeoutObservable.addOnce(() => {
            scene.executeWhenReady(strict, true);
            scene.executeWhenReady(ordinary);
        });
        scene.executeWhenReady(vi.fn(), true);

        vi.advanceTimersByTime(170);
        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();
        target.release();
    });

    it("keeps the condition of an isReady override on both kinds of waiters", () => {
        scene.customRenderTargets.push({ isReadyForRendering: () => true } as unknown as RenderTargetTexture);
        const isReady = scene.isReady;
        let allowed = false;
        scene.isReady = (checkRenderTargets) => isReady.call(scene, checkRenderTargets) && allowed;
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(ordinary);
        scene.executeWhenReady(strict, true);
        vi.advanceTimersByTime(200);
        expect(ordinary).not.toHaveBeenCalled();
        expect(strict).not.toHaveBeenCalled();

        allowed = true;
        vi.advanceTimersByTime(200);
        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).toHaveBeenCalledTimes(1);
        scene.customRenderTargets.length = 0;
    });

    const renderTarget = (isReadyForRendering: () => boolean) => ({ isReadyForRendering, dispose: () => {} }) as unknown as RenderTargetTexture;

    it("keeps an ordinary wait pending while the engine has its own reason not to be ready", () => {
        const target = renderTargetStartingAnEffect();
        let busy = true;
        // an engine subclass that adds a condition of its own to the built-in check
        engine.areAllEffectsReady = () => ThinEngine.prototype.areAllEffectsReady.call(engine) && !busy;
        const ordinary = vi.fn();

        scene.executeWhenReady(vi.fn(), true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);
        expect(ordinary).not.toHaveBeenCalled();

        // everything the built-in check looks at is ready, only the engine's own condition is left
        target.state.ready = true;
        vi.advanceTimersByTime(200);
        expect(ordinary).not.toHaveBeenCalled();

        busy = false;
        vi.advanceTimersByTime(200);
        expect(ordinary).toHaveBeenCalledTimes(1);
        target.release();
    });

    it("reports the timeout to a listener that an ordinary callback adds on the last check", () => {
        scene.onReadyTimeoutDuration = 100;
        readyAfter(100);
        scene.customRenderTargets.push(renderTarget(() => false));
        const listener = vi.fn();

        scene.executeWhenReady(vi.fn(), true);
        scene.executeWhenReady(() => scene.onReadyTimeoutObservable.add(listener));
        vi.advanceTimersByTime(200);

        expect(listener).toHaveBeenCalledTimes(1);
    });

    it("ends the timeout dispatch when a listener subscribes a new function each time it runs", () => {
        scene.onReadyTimeoutDuration = 100;
        readyAfter(1000);
        let calls = 0;
        const arm = () => {
            scene.onReadyTimeoutObservable.addOnce(() => {
                // bounded, so that a dispatch that keeps going fails the test instead of hanging it
                if (++calls < 5) {
                    arm();
                }
            });
        };
        arm();

        scene.executeWhenReady(vi.fn());
        vi.advanceTimersByTime(200);

        expect(calls).toBe(1);
    });

    it("answers about every effect to a callback that runs while the poll checks the effects", () => {
        const target = renderTargetStartingAnEffect();
        const answers: boolean[] = [];
        let asking = false;
        // stands for an effect whose compile callback asks the engine whether everything is ready
        const compiling = requestEffect("compiling", () => {
            if (!asking && target.state.probes > 0) {
                asking = true;
                answers.push(engine.areAllEffectsReady());
                asking = false;
            }
            return true;
        });
        const ordinary = vi.fn();
        // the first ordinary check fails, so that a render target has been probed before an ordinary check passes
        readyAfter(10);

        scene.executeWhenReady(vi.fn(), true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(50);

        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(answers.length).toBeGreaterThan(0);
        expect(answers).not.toContain(true);
        removeEffect(compiling);
        target.release();
    });

    it("restores the render pass id when a render target throws during the poll", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        camera.renderPassId = 7;
        scene.customRenderTargets.push(
            renderTarget(() => {
                throw new Error("probe failed");
            })
        );
        engine.currentRenderPassId = 3;

        expect(() => scene.executeWhenReady(vi.fn(), true)).toThrow("probe failed");
        expect(engine.currentRenderPassId).toBe(3);
        scene.customRenderTargets.length = 0;
    });

    it("restores the render pass id when a check throws in the ordinary check of an isReady override", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        camera.renderPassId = 7;
        const isReady = scene.isReady;
        scene.isReady = (checkRenderTargets) => isReady.call(scene, checkRenderTargets);
        scene.addIsReadyCheck({
            isReady: () => {
                throw new Error("check failed");
            },
        });
        engine.currentRenderPassId = 3;

        expect(() => scene.executeWhenReady(vi.fn())).toThrow("check failed");
        expect(engine.currentRenderPassId).toBe(3);
    });

    it("keeps every effect in an isReady(false) call that a render target makes while it is probed", () => {
        const target = renderTargetStartingAnEffect();
        const answers: boolean[] = [];
        scene.customRenderTargets.push(
            renderTarget(() => {
                answers.push(scene.isReady(false));
                return true;
            })
        );

        scene.executeWhenReady(vi.fn(), true);
        vi.advanceTimersByTime(50);

        expect(answers.length).toBeGreaterThan(1);
        expect(answers).not.toContain(true);
        target.release();
    });

    it("answers an isReady(false) call made by a readiness check during the poll as an ordinary call", () => {
        const target = renderTargetStartingAnEffect();
        const answers: boolean[] = [];
        const probesAround: number[][] = [];
        let nested = false;
        scene.addIsReadyCheck({
            isReady: () => {
                if (!nested) {
                    nested = true;
                    const probes = target.state.probes;
                    answers.push(scene.isReady(false));
                    probesAround.push([probes, target.state.probes]);
                    nested = false;
                }
                return true;
            },
        });

        scene.executeWhenReady(vi.fn(), true);
        vi.advanceTimersByTime(50);

        expect(answers.length).toBeGreaterThan(1);
        // the effect of the render target is still pending, and the nested call does not probe the render targets again
        expect(answers).not.toContain(true);
        for (const [before, after] of probesAround) {
            expect(after).toBe(before);
        }
        target.release();
    });

    it.each(["records its effects", "runs the probes directly, as WebGPUEngine does"])(
        "does not list the effect cache to probe the render targets with an engine that %s",
        (engineKind) => {
            // WebGPUEngine keeps the pass-through of AbstractEngine
            expect(WebGPUEngine.prototype._collectCreatedEffects).toBe(AbstractEngine.prototype._collectCreatedEffects);
            if (engineKind !== "records its effects") {
                engine._collectCreatedEffects = AbstractEngine.prototype._collectCreatedEffects;
            } else {
                // An engine opts in to leaving effects out by saying how it does it
                engine._areAllEffectsReadyExcept = () => true;
            }
            const holder = engine as unknown as { _compiledEffects: object };
            let listings = 0;
            holder._compiledEffects = new Proxy(holder._compiledEffects, {
                ownKeys: (effects) => {
                    listings++;
                    return Reflect.ownKeys(effects);
                },
            });
            scene.customRenderTargets.push(renderTarget(() => false));

            scene.executeWhenReady(vi.fn(), true);
            vi.advanceTimersByTime(200);

            expect(listings).toBe(0);
            scene.customRenderTargets.length = 0;
        }
    );

    // A render target whose own shader stays pending, requested by its probes and by whatever the test makes its renders do
    const liveRenderTarget = () => {
        const state: { ready: boolean; effect?: Effect } = { ready: false };
        engine.areAllEffectsReady = ThinEngine.prototype.areAllEffectsReady;
        const request = () => (state.effect = requestEffect("renderTargetOnly", () => state.ready));
        const texture = new RenderTargetTexture("live", 8, scene);
        texture._objectRenderer._checkReadiness = () => {
            request();
            return state.ready;
        };
        (texture as unknown as { _renderToTarget: () => void })._renderToTarget = request;
        scene.customRenderTargets.push(texture);
        return {
            state,
            texture,
            request,
            release: () => {
                removeEffect(state.effect);
                scene.customRenderTargets.length = 0;
                texture.dispose();
            },
        };
    };

    it.each([
        ["the render target renders", (texture: RenderTargetTexture) => texture.render()],
        ["the application checks the whole scene", () => scene.isReady()],
    ])("keeps the effect of a render target out of the ordinary wait when %s between two polls", (_, retry) => {
        const target = liveRenderTarget();
        readyAfter(50);
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(20);
        expect(target.state.effect).toBeDefined();
        retry(target.texture);
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();
        target.release();
    });

    it("holds the ordinary wait back once the scene requests the effect of a render target itself", () => {
        const target = liveRenderTarget();
        readyAfter(50);
        const ordinary = vi.fn();

        scene.executeWhenReady(vi.fn(), true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(20);
        target.request();
        vi.advanceTimersByTime(200);

        expect(ordinary).not.toHaveBeenCalled();
        target.release();
    });

    it.each(["onBeforeBindObservable", "onAfterUnbindObservable"] as const)("holds the ordinary wait back when an %s callback requests the effect during a probe", (observable) => {
        const target = liveRenderTarget();
        target.texture[observable].add(target.request);
        readyAfter(50);
        const ordinary = vi.fn();

        scene.executeWhenReady(vi.fn(), true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).not.toHaveBeenCalled();
        target.release();
    });

    it.each(["onBeforeBindObservable", "onAfterUnbindObservable"] as const)(
        "holds the ordinary wait back when an %s callback requests the effect during a render",
        (observable) => {
            const target = liveRenderTarget();
            readyAfter(50);
            const ordinary = vi.fn();

            scene.executeWhenReady(vi.fn(), true);
            scene.executeWhenReady(ordinary);
            vi.advanceTimersByTime(20);
            target.texture[observable].addOnce(target.request);
            target.texture.render();
            vi.advanceTimersByTime(200);

            expect(ordinary).not.toHaveBeenCalled();
            target.release();
        }
    );

    it("keeps the effect out of the ordinary wait when a render target renders another one that requests it while it is probed", () => {
        const target = liveRenderTarget();
        const inner = new RenderTargetTexture("inner", 8, scene);
        (inner as unknown as { _renderToTarget: () => void })._renderToTarget = target.request;
        target.texture._objectRenderer._checkReadiness = () => {
            inner.render();
            return target.state.ready;
        };
        readyAfter(50);
        const ordinary = vi.fn();

        scene.executeWhenReady(vi.fn(), true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        inner.dispose();
        target.release();
    });

    it.each(["onBeforeBindObservable", "onAfterUnbindObservable"] as const)(
        "holds the ordinary wait back when an %s callback of a nested render target requests a main pass effect during a probe",
        (observable) => {
            const target = liveRenderTarget();
            const inner = new RenderTargetTexture("inner", 8, scene);
            (inner as unknown as { _renderToTarget: () => void })._renderToTarget = () => {};
            const main: { ready: boolean; effect?: Effect } = { ready: false };
            inner[observable].add(() => (main.effect = requestEffect("mainPass", () => main.ready)));
            target.texture._objectRenderer._checkReadiness = () => {
                target.request();
                inner.render();
                return target.state.ready;
            };
            readyAfter(50);
            const ordinary = vi.fn();

            scene.executeWhenReady(vi.fn(), true);
            scene.executeWhenReady(ordinary);
            vi.advanceTimersByTime(200);

            expect(main.effect).toBeDefined();
            expect(ordinary).not.toHaveBeenCalled();

            main.ready = true;
            vi.advanceTimersByTime(200);

            expect(ordinary).toHaveBeenCalledTimes(1);
            removeEffect(main.effect);
            inner.dispose();
            target.release();
        }
    );

    it("holds the ordinary wait back when an unbind callback of a nested render target requests an effect that the outer one created", () => {
        const target = liveRenderTarget();
        const inner = new RenderTargetTexture("inner", 8, scene);
        (inner as unknown as { _renderToTarget: () => void })._renderToTarget = () => {};
        inner.onAfterUnbindObservable.add(target.request);
        target.texture._objectRenderer._checkReadiness = () => {
            target.request();
            inner.render();
            return target.state.ready;
        };
        readyAfter(50);
        const ordinary = vi.fn();

        scene.executeWhenReady(vi.fn(), true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(ordinary).not.toHaveBeenCalled();
        inner.dispose();
        target.release();
    });

    it("keeps the effect of an isReadyForRendering override out of the ordinary wait when the scene probes the target", () => {
        const state: { ready: boolean; effect?: Effect } = { ready: false };
        engine.areAllEffectsReady = ThinEngine.prototype.areAllEffectsReady;
        const texture = new RenderTargetTexture("override", 8, scene);
        // compiles a shader of its own and never calls the base class
        texture.isReadyForRendering = () => {
            state.effect ??= requestEffect("overrideOnly", () => state.ready);
            return state.ready;
        };
        scene.customRenderTargets.push(texture);
        readyAfter(50);
        const ordinary = vi.fn();
        const strict = vi.fn();

        scene.executeWhenReady(strict, true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(200);

        expect(state.effect).toBeDefined();
        expect(ordinary).toHaveBeenCalledTimes(1);
        expect(strict).not.toHaveBeenCalled();

        state.ready = true;
        vi.advanceTimersByTime(200);

        expect(strict).toHaveBeenCalledTimes(1);
        removeEffect(state.effect);
        scene.customRenderTargets.length = 0;
        texture.dispose();
    });

    it.each([
        ["a probe", (texture: RenderTargetTexture) => texture.isReadyForRendering()],
        ["a render", (texture: RenderTargetTexture) => texture.render()],
    ])("keeps the effect that a render list predicate requests out of the ordinary wait during %s", (_, run) => {
        const state: { ready: boolean; effect?: Effect } = { ready: false };
        let predicateRequests = false;
        engine.areAllEffectsReady = ThinEngine.prototype.areAllEffectsReady;
        const mesh = new Mesh("empty", scene);
        const texture = new RenderTargetTexture("predicate", 8, scene);
        const request = () => (state.effect = requestEffect("predicateOnly", () => state.ready));
        texture.renderListPredicate = () => {
            if (predicateRequests) {
                request();
            }
            return false;
        };
        texture._objectRenderer._checkReadiness = () => {
            request();
            return state.ready;
        };
        (texture as unknown as { _renderToTarget: () => void })._renderToTarget = () => {};
        scene.customRenderTargets.push(texture);
        readyAfter(50);
        const ordinary = vi.fn();

        scene.executeWhenReady(vi.fn(), true);
        scene.executeWhenReady(ordinary);
        vi.advanceTimersByTime(20);
        expect(state.effect).toBeDefined();
        // the retry between two polls: the predicate requests the pending effect again, and it must stay a request of the target
        predicateRequests = true;
        run(texture);
        vi.advanceTimersByTime(200);

        expect(ordinary).toHaveBeenCalledTimes(1);
        removeEffect(state.effect);
        scene.customRenderTargets.length = 0;
        texture.dispose();
        mesh.dispose();
    });

    it.each(["complete", "time out", "are dropped with the scene"])("lets the engine go of the recorded effects when the waits %s", (ending) => {
        const registry = (engine as unknown as { _effectCollections: Set<Set<Effect>> })._effectCollections;
        for (let wait = 0; wait < 3; wait++) {
            const target = liveRenderTarget();
            scene.executeWhenReady(vi.fn(), true);
            vi.advanceTimersByTime(20);
            expect(registry.size).toBe(1);

            if (ending === "complete") {
                target.state.ready = true;
                vi.advanceTimersByTime(200);
            } else if (ending === "time out") {
                vi.advanceTimersByTime(scene.onReadyTimeoutDuration + 1000);
            } else {
                scene.dispose();
            }

            expect(registry.size).toBe(0);
            target.release();
            if (ending === "are dropped with the scene") {
                scene = new Scene(engine);
            }
        }
    });

    it("registers nothing with an engine whose readiness does not leave effects out", () => {
        const registry = (engine as unknown as { _effectCollections: Set<Set<Effect>> })._effectCollections;
        const created = new Set<Effect>();
        const state: { effect?: Effect } = {};
        // NullEngine replaces areAllEffectsReady and does not say how to leave effects out: the check keeps all of them
        const texture = new RenderTargetTexture("optOut", 8, scene);
        texture._objectRenderer._checkReadiness = () => {
            state.effect ??= requestEffect("probe", () => false);
            return false;
        };

        engine._collectCreatedEffects(() => texture.isReadyForRendering(), created);

        expect(state.effect).toBeDefined();
        expect(created.size).toBe(0);
        expect(registry.size).toBe(0);
        removeEffect(state.effect);
        texture.dispose();
    });
});
