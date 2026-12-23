import { WebGPUOcclusionQuery } from "core/Engines/WebGPU/webgpuOcclusionQuery";
import { afterEach, describe, expect, it, vi } from "vitest";

interface WebGPUOcclusionQueryInternals {
    _querySet: {
        dispose(): void;
    };
    _delayQuerySetDispose(): void;
}

describe("WebGPUOcclusionQuery", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("disposes a replaced query set after the delay", () => {
        vi.useFakeTimers();

        const query = Object.create(WebGPUOcclusionQuery.prototype) as WebGPUOcclusionQueryInternals;
        const dispose = vi.fn();
        query._querySet = { dispose };

        query._delayQuerySetDispose();
        expect(dispose).not.toHaveBeenCalled();

        vi.advanceTimersByTime(1000);
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("destroys the readback buffer of a replaced query set when its readback finishes after the delay, with no other frame", async () => {
        vi.useFakeTimers();

        // Buffers record what happens to them; the buffer manager keeps the ones released to it until the end of a frame.
        const buffers: { label: string; destroy: ReturnType<typeof vi.fn>; unmap: ReturnType<typeof vi.fn>; mapped: () => void }[] = [];
        const deferred: unknown[] = [];
        const bufferManager = {
            createRawBuffer: (_size: number, _usage: number, _mapped: boolean, label: string) => {
                const buffer = {
                    label,
                    destroy: vi.fn(),
                    unmap: vi.fn(),
                    mapped: () => {},
                    mapAsync: async () => await new Promise<void>((resolve) => (buffer.mapped = resolve)),
                    getMappedRange: () => new BigUint64Array([1n]).buffer,
                };
                buffers.push(buffer);
                return buffer;
            },
            releaseBuffer: (buffer: unknown) => deferred.push(buffer),
        };
        const querySets: { destroy: ReturnType<typeof vi.fn> }[] = [];
        const device = {
            createQuerySet: () => {
                const querySet = { destroy: vi.fn() };
                querySets.push(querySet);
                return querySet;
            },
            createCommandEncoder: () => ({ resolveQuerySet: () => {}, copyBufferToBuffer: () => {}, finish: () => ({}) }),
            queue: { submit: () => {} },
        };
        const engine = { uniqueId: 1, isDisposed: false, frameId: 1 };
        const query = new WebGPUOcclusionQuery(engine as any, device as any, bufferManager as any, 1, 1);
        const [oldQueryBuffer, oldReadback] = buffers;

        // A readback of the first query set is pending when a second query makes the set grow.
        query.createQuery();
        expect(query.isQueryResultAvailable(0)).toBe(false);
        query.createQuery();
        expect(querySets).toHaveLength(2);

        // The delay ends first: the buffer the old set still holds goes to the buffer manager, as before.
        await vi.advanceTimersByTimeAsync(1000);
        expect(querySets[0].destroy).toHaveBeenCalledOnce();
        expect(deferred).toEqual([oldQueryBuffer]);
        expect(oldReadback.destroy).not.toHaveBeenCalled();

        // Then the readback: its result is kept, and its buffer is destroyed without waiting for a frame.
        oldReadback.mapped();
        await vi.advanceTimersByTimeAsync(0);
        expect(oldReadback.unmap).toHaveBeenCalledOnce();
        expect(oldReadback.destroy).toHaveBeenCalledOnce();
        expect(deferred).toEqual([oldQueryBuffer]);
        expect(query.getQueryResult(0)).toBe(1);
        expect(query.isQueryResultAvailable(1)).toBe(false);
        expect(query.getQueryResult(1)).toBe(-1);

        // The buffers of the new set are untouched.
        expect(buffers).toHaveLength(4);
        expect(buffers.slice(2).every((buffer) => buffer.destroy.mock.calls.length === 0)).toBe(true);
    });
});
