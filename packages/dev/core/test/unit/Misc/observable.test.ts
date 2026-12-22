import { Observable } from "core/Misc/observable";
import "core/Misc/observable.extensions";
import { describe, expect, it, vi } from "vitest";

describe("Observable", () => {
    it("notifies late observers after being triggered without event data", () => {
        const observable = new Observable<void>(undefined, true);
        const callback = vi.fn();

        observable.notifyObservers();
        observable.add(callback);

        expect(callback).toHaveBeenCalledOnce();
        expect(callback.mock.calls[0][0]).toBeUndefined();
    });

    it("unregisters a late addOnce observer after notifying it without event data", () => {
        const observable = new Observable<void>(undefined, true);
        const callback = vi.fn();

        observable.notifyObservers();
        observable.addOnce(callback);

        expect(callback).toHaveBeenCalledOnce();
        expect(observable.hasObservers()).toBe(false);

        observable.notifyObservers();

        expect(callback).toHaveBeenCalledOnce();
    });

    it("reuses per-depth synchronous EventStates when _usePerDepthEventState is enabled without sharing _eventState with Promise notifications", async () => {
        const observable = new Observable<number>(undefined, true);
        observable._usePerDepthEventState = true;

        const seen: Array<{ value: number; state: unknown; target: unknown; userInfo: unknown }> = [];
        let triggerNested = true;
        let promise: Promise<number> | undefined;

        observable.add((value, state) => {
            seen.push({ value, state, target: state.target, userInfo: state.userInfo });
            if (triggerNested && value === 1) {
                triggerNested = false;
                observable.notifyObservers(2, -1, "innerTarget", undefined, "innerInfo");
                promise = observable.notifyObserversWithPromise(3, -1, "asyncTarget", undefined, "asyncInfo");
            }
        });
        let outerAfterNested: { target: unknown; userInfo: unknown } | undefined;
        observable.add((value, state) => {
            if (value === 1) {
                outerAfterNested = { target: state.target, userInfo: state.userInfo };
            }
        });

        observable.notifyObservers(1, -1, "outerTarget", undefined, "outerInfo");
        expect(outerAfterNested).toEqual({ target: "outerTarget", userInfo: "outerInfo" });
        // Second sequential top-level dispatch reuses depth-0 state with cleared metadata
        observable.notifyObservers(4);
        await promise;

        // Replay to late subscriber also uses depth-0 state cleanly
        const replayed: Array<{ value: number; state: unknown; target: unknown; userInfo: unknown }> = [];
        observable.add((value, state) => {
            replayed.push({ value, state, target: state.target, userInfo: state.userInfo });
        });

        expect(seen).toHaveLength(4);
        const [outer1, nested2, outer4, async3] = seen;
        expect(nested2.state).not.toBe(outer1.state);
        expect(outer4.state).toBe(outer1.state);
        expect(outer4.target).toBeUndefined();
        expect(outer4.userInfo).toBeUndefined();
        expect(async3.state).not.toBe(outer1.state);
        expect(async3.state).not.toBe(nested2.state);
        expect(async3.target).toBe("asyncTarget");
        expect(async3.userInfo).toBe("asyncInfo");

        expect(replayed).toHaveLength(1);
        expect(replayed[0].value).toBe(4);
        expect(replayed[0].state).toBe(outer1.state);
        expect(replayed[0].target).toBeUndefined();
        expect(replayed[0].userInfo).toBeUndefined();

        // clone preserves opt-in flag
        const cloned = observable.clone();
        expect(cloned._usePerDepthEventState).toBe(true);
    });

    it("calls a late observer with its scope", () => {
        const observable = new Observable<number>(undefined, true);
        const scope = { calls: [] as number[] };

        observable.notifyObservers(1);
        observable.add(
            function (this: typeof scope, value: number) {
                this.calls.push(value);
            },
            undefined,
            undefined,
            scope
        );

        expect(scope.calls).toEqual([1]);

        observable.notifyObservers(2);

        expect(scope.calls).toEqual([1, 2]);
    });

    it("calls the observer passed to notifyObserver with its scope", () => {
        const observable = new Observable<number>();
        const scope = { calls: [] as number[] };
        const observer = observable.add(
            function (this: typeof scope, value: number) {
                this.calls.push(value);
            },
            undefined,
            undefined,
            scope
        );

        observable.notifyObserver(observer, 3);

        expect(scope.calls).toEqual([3]);
    });

    it("calls notifyObserver with its scope when _usePerDepthEventState is enabled", () => {
        const observable = new Observable<number>(undefined, true);
        observable._usePerDepthEventState = true;
        const scope = { calls: [] as number[] };

        observable.notifyObservers(1);
        const observer = observable.add(
            function (this: typeof scope, value: number) {
                this.calls.push(value);
            },
            undefined,
            undefined,
            scope
        );

        expect(scope.calls).toEqual([1]);

        observable.notifyObserver(observer, 2);

        expect(scope.calls).toEqual([1, 2]);
    });

    describe("hasObservers", () => {
        it("is false after the only observer is removed with Observer.remove()", () => {
            const observable = new Observable<number>();
            const observer = observable.add(() => {});

            observer.remove();

            expect(observable.observers.length).toBe(0);
            expect(observable.hasObservers()).toBe(false);
        });

        it("is false after the only observer is removed with Observable.remove()", () => {
            const observable = new Observable<number>();
            const observer = observable.add(() => {});

            observable.remove(observer);

            expect(observable.hasObservers()).toBe(false);
        });

        it("ignores observers removed immediately next to observers removed with defer", () => {
            const observable = new Observable<number>();
            const kept = observable.add(() => {});
            const removedNow = observable.add(() => {});
            const removedLater = observable.add(() => {});

            removedLater.remove(true);
            removedNow.remove();

            expect(observable.hasObservers()).toBe(true);

            kept.remove();

            // Only the deferred observer is left, and it is already marked as removed
            expect(observable.hasObservers()).toBe(false);
        });

        it("counts a deferred observer once when it is also removed immediately", () => {
            vi.useFakeTimers();
            try {
                const observable = new Observable<number>();
                const callback = () => {};
                const observer = observable.add(callback);
                const remaining = observable.add(() => {});

                observable.removeCallback(callback);
                observer.remove();

                expect(observable.observers.length).toBe(1);
                expect(observable.hasObservers()).toBe(true);

                vi.runAllTimers();
                expect(observable.hasObservers()).toBe(true);

                remaining.remove();
                expect(observable.hasObservers()).toBe(false);
            } finally {
                vi.useRealTimers();
            }
        });

        it("tracks observers added after an immediate removal", () => {
            const observable = new Observable<number>();

            observable.add(() => {}).remove();
            const observer = observable.add(() => {});
            expect(observable.hasObservers()).toBe(true);

            observer.remove();
            expect(observable.hasObservers()).toBe(false);
        });
    });
});
