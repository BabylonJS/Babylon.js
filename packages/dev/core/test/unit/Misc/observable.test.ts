import { Observable } from "core/Misc/observable";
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
});
