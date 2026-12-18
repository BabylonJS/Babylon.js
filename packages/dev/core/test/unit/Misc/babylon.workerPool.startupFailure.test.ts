import { describe, expect, it, vi } from "vitest";
import { AutoReleaseWorkerPool } from "core/Misc/workerPool";

type Action = (worker: Worker, onComplete: () => void) => void;

/**
 * A submission pushed with an error callback gets the error of a worker that fails to initialize, and the next pending one gets a
 * worker of its own
 */
describe("AutoReleaseWorkerPool startup failure", () => {
    const flush = async () => await new Promise((resolve) => setTimeout(resolve));

    it("gives each queued submission its own error callback, also when the same action is queued several times", async () => {
        let created = 0;
        const pool = new AutoReleaseWorkerPool(1, async () => await Promise.reject(new Error(`worker ${++created}`)));
        const action: Action = vi.fn();
        const errors: string[] = [];
        for (const name of ["a", "b", "c"]) {
            pool.push(action, (error) => errors.push(`${name}: ${(error as Error).message}`));
        }
        await flush();

        expect(errors).toEqual(["a: worker 1", "b: worker 2", "c: worker 3"]);
        expect(action).not.toHaveBeenCalled();
    });

    it("gives the error to a pending submission whose replacement worker cannot be created, and submits the next one", async () => {
        const worker = { terminate: vi.fn() } as unknown as Worker;
        const factories = [
            async () => await Promise.reject(new Error("startup")),
            () => {
                throw new Error("constructor");
            },
            async () => worker,
        ];
        const pool = new AutoReleaseWorkerPool(1, () => factories.shift()!() as Promise<Worker>);
        const errors: string[] = [];
        const ran: string[] = [];
        for (const name of ["a", "b", "c"]) {
            pool.push(
                (runWorker, onComplete) => {
                    ran.push(name);
                    expect(runWorker).toBe(worker);
                    onComplete();
                },
                (error) => errors.push(`${name}: ${(error as Error).message}`)
            );
        }
        await flush();

        expect(errors).toEqual(["a: startup", "b: constructor"]);
        expect(ran).toEqual(["c"]);
        pool.dispose();
    });

    it("throws asynchronously the error of a pending submission without a callback whose worker cannot be created, and submits the next one", async () => {
        vi.useFakeTimers();
        try {
            const worker = { terminate: vi.fn() } as unknown as Worker;
            const factories = [
                async () => await Promise.reject(new Error("startup")),
                () => {
                    throw new Error("constructor");
                },
                async () => worker,
            ];
            const pool = new AutoReleaseWorkerPool(1, () => factories.shift()!() as Promise<Worker>);
            const onError = vi.fn();
            const withoutCallback = vi.fn();
            const ran = vi.fn((_worker: Worker, onComplete: () => void) => onComplete());
            pool.push(vi.fn(), onError);
            pool.push(withoutCallback);
            pool.push(ran, vi.fn());

            await expect(vi.advanceTimersByTimeAsync(0)).rejects.toThrow("constructor");
            expect(onError).toHaveBeenCalledWith(new Error("startup"));
            expect(withoutCallback).not.toHaveBeenCalled();
            expect(ran).toHaveBeenCalledTimes(1);
            pool.dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it("throws to the caller when the worker of a submission cannot be created", () => {
        const pool = new AutoReleaseWorkerPool(1, () => {
            throw new Error("constructor");
        });
        const onError = vi.fn();
        expect(() => pool.push(vi.fn(), onError)).toThrow("constructor");
        expect(onError).not.toHaveBeenCalled();
    });
});
