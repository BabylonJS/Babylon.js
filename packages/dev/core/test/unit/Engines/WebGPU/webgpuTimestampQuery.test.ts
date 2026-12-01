import { WebGPUQuerySet } from "core/Engines/WebGPU/webgpuQuerySet";
import { WebGPUDurationMeasure, WebGPUTimestampQuery } from "core/Engines/WebGPU/webgpuTimestampQuery";
import { WebGPUEngine } from "core/Engines/webgpuEngine";
import { Observable } from "core/Misc/observable";
import { describe, expect, it, vi } from "vitest";

// A device, buffer manager, engine and command encoder that record what is asked of them; the mapped range holds two timestamps 2500 ns apart.
// The engine waits for submissions with WebGPUEngine's own methods; submitEncoders() is what flushFramebuffer does right after queue.submit
function setup() {
    const submit = vi.fn();
    const mapAsync = vi.fn(async () => {});
    const getMappedRange = vi.fn(() => new BigUint64Array([1000n, 3500n]).buffer);
    const buffer = { mapAsync, getMappedRange, unmap: vi.fn(), destroy: vi.fn() };
    const device = { createQuerySet: vi.fn(() => ({ destroy: vi.fn() })), createCommandEncoder: vi.fn(() => encoder()), queue: { submit } };
    const bufferManager = { createRawBuffer: vi.fn(() => buffer), releaseBuffer: vi.fn() };
    const proto = WebGPUEngine.prototype as any;
    const engine = {
        uniqueId: 1,
        isDisposed: false,
        frameId: 7,
        onEndFrameObservable: new Observable<unknown>(),
        _submitted: null,
        _resolveSubmitted: null,
        _whenSubmittedAsync: proto._whenSubmittedAsync as () => Promise<void>,
        _notifySubmitted: proto._notifySubmitted as () => void,
    };
    const submitEncoders = () => engine._notifySubmitted();
    return { submit, mapAsync, getMappedRange, device, bufferManager, engine, submitEncoders };
}

function encoder() {
    const passes: GPUComputePassDescriptor[] = [];
    return {
        passes,
        beginComputePass: vi.fn((descriptor: GPUComputePassDescriptor) => {
            passes.push(descriptor);
            return { end: vi.fn() };
        }),
        resolveQuerySet: vi.fn(),
        copyBufferToBuffer: vi.fn(),
        finish: vi.fn(() => ({})),
    };
}

const measure = (t: ReturnType<typeof setup>, count = 2) => new WebGPUDurationMeasure(t.engine as any, t.device as any, t.bufferManager as any, count);
const tick = async () => await new Promise((resolve) => setTimeout(resolve, 0));

function frameEngine(order: string[] = []): WebGPUEngine {
    return Object.assign(Object.create(WebGPUEngine.prototype), {
        _measureFps: () => {},
        onBeginFrameObservable: new Observable(),
        _submitted: null,
        _resolveSubmitted: null,
        _commandBuffers: [null, null],
        _uploadEncoder: encoder(),
        _renderEncoder: encoder(),
        _uploadEncoderDescriptor: {},
        _renderEncoderDescriptor: {},
        _internalFrameCounter: 0,
        _frameId: 3,
        _device: { queue: { submit: () => order.push("submit") }, createCommandEncoder: encoder },
        _endCurrentRenderPass: () => {},
        _debugPopBeforeEndOfEncoder: () => {},
        _debugPushAfterStartOfEncoder: () => {},
        _debugMarkersEncoderGroups: [],
        _debugMarkersPassGroups: [],
        _timestampQuery: { startFrame: () => {} },
        _textureHelper: { setCommandEncoder: () => {} },
        _bundleList: { reset: () => {} },
    }) as WebGPUEngine;
}

describe("WebGPU frame timestamps", () => {
    it("timestamps the first upload encoder before begin-frame observers even when they flush", () => {
        const engine = frameEngine();
        const start = vi.fn();
        (engine as any)._timestampQuery = { startFrame: start };
        const first = (engine as any)._uploadEncoder;
        engine.onBeginFrameObservable.addOnce(() => {
            expect(start).toHaveBeenCalledWith(first);
            engine.flushFramebuffer();
        });
        engine.beginFrame();
        engine.flushFramebuffer();
        engine.flushFramebuffer(true);
        expect(start).toHaveBeenCalledTimes(1);
    });

    it("skips a busy frame rather than measuring just the work after an intermediate submit", async () => {
        const t = setup();
        const engine = frameEngine();
        let finishReadback!: () => void;
        t.mapAsync.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finishReadback = resolve;
                })
        );
        const query = new WebGPUTimestampQuery(engine, t.device as any, t.bufferManager as any);
        (engine as any)._timestampQuery = query;
        query.enable = true;
        query.startFrame((engine as any)._uploadEncoder);
        query.endFrame((engine as any)._renderEncoder);
        engine.flushFramebuffer(true);
        await tick();

        engine.beginFrame(); // Previous readback is still pending.
        finishReadback();
        await tick();
        engine.flushFramebuffer();
        expect((engine as any)._uploadEncoder.passes).toHaveLength(0);
        query.endFrame((engine as any)._renderEncoder);
        expect((engine as any)._renderEncoder.passes).toHaveLength(0);
        engine.flushFramebuffer(true);

        engine.beginFrame();
        expect((engine as any)._uploadEncoder.passes[0].timestampWrites.beginningOfPassWriteIndex).toBe(0);
    });

    it("stamps the frame with empty compute passes, not with the encoder's writeTimestamp", () => {
        const t = setup();
        const e = encoder();
        const m = measure(t);

        m.start(e as any);
        void m.stop(e as any);

        expect(e.passes.map((p) => [p.timestampWrites!.beginningOfPassWriteIndex, p.timestampWrites!.endOfPassWriteIndex])).toEqual([
            [0, undefined],
            [undefined, 1],
        ]);
    });

    it("resolves in the frame's encoder and maps only after that encoder is submitted", async () => {
        const t = setup();
        const e = encoder();
        const m = measure(t);

        m.start(e as any);
        const duration = m.stop(e as any);
        expect(e.resolveQuerySet).toHaveBeenCalledOnce();
        expect(e.copyBufferToBuffer).toHaveBeenCalledOnce();
        expect(t.submit).not.toHaveBeenCalled();

        await tick();
        expect(t.mapAsync).not.toHaveBeenCalled();

        t.submitEncoders();
        expect(await duration).toBe(2500);
        expect(t.mapAsync).toHaveBeenCalledOnce();
    });

    it("maps a readback recorded by an end of frame observer only once the next encoders are submitted", async () => {
        const t = setup();
        const m = measure(t, 6);
        const first = m.stopPass(0, encoder() as any);
        let second: Promise<number | null> | undefined;
        // as endFrame runs: the frame's encoders are submitted, then its observers record into the encoders of the next frame
        t.engine.onEndFrameObservable.add(() => {
            second = m.stopPass(1, encoder() as any);
        });

        t.submitEncoders();
        t.engine.onEndFrameObservable.notifyObservers(t.engine);
        expect(await first).toBe(2500);
        await tick();
        expect(second).toBeDefined();
        expect(t.mapAsync).toHaveBeenCalledOnce();

        t.submitEncoders();
        expect(await second).toBe(2500);
        expect(t.mapAsync).toHaveBeenCalledTimes(2);
    });

    it("maps a readback once its encoder is submitted by a flush outside of endFrame", async () => {
        const t = setup();
        const m = measure(t, 4);
        const duration = m.stopPass(0, encoder() as any);
        await tick();
        expect(t.mapAsync).not.toHaveBeenCalled();

        // flushFramebuffer() with no endFrame, as StorageBuffer.read(..., true) does
        t.submitEncoders();
        expect(await duration).toBe(2500);
    });

    it("shares one wait among the readbacks of a submission, with no observer", async () => {
        const t = setup();
        const m = measure(t, 8);
        const wait = vi.spyOn(t.engine, "_whenSubmittedAsync");
        const e = encoder();

        const durations = [m.stopPass(0, e as any), m.stopPass(1, e as any), m.stopPass(2, e as any)];
        expect(wait).toHaveBeenCalledTimes(3);
        expect(new Set(wait.mock.results.map((r) => r.value)).size).toBe(1);
        expect(t.engine.onEndFrameObservable.hasObservers()).toBe(false);

        t.submitEncoders();
        expect(await Promise.all(durations)).toEqual([2500, 2500, 2500]);
    });

    it("gives the frame counter the frame's own duration", async () => {
        const t = setup();
        const e = encoder();
        const query = new WebGPUTimestampQuery(t.engine as any, t.device as any, t.bufferManager as any);
        query.enable = true;

        query.startFrame(e as any);
        query.endFrame(e as any);
        t.submitEncoders();
        await tick();

        expect(query.gpuFrameTimeCounter.current).toBe(2500);
    });

    it("still resolves on its own encoder when none is given, without waiting for a submission", async () => {
        const t = setup();
        const m = measure(t, 4);
        const wait = vi.spyOn(t.engine, "_whenSubmittedAsync");

        expect(await m.stopPass(0)).toBe(2500);
        expect(t.submit).toHaveBeenCalledOnce();
        expect(wait).not.toHaveBeenCalled();
    });

    it("is released by flushFramebuffer right after the queue submit, and a later wait is for the next submit", async () => {
        const order: string[] = [];
        const engine = frameEngine(order);

        const before = engine._whenSubmittedAsync();
        // eslint-disable-next-line github/no-then
        const released = before.then(() => order.push("released"));
        engine.flushFramebuffer();
        const after = engine._whenSubmittedAsync();
        await released;

        expect(order).toEqual(["submit", "released"]);
        expect(after).not.toBe(before);
    });
});

describe("WebGPU query set readback on device loss", () => {
    const aborted = () => new DOMException("Buffer was unmapped before mapping was resolved.", "AbortError");

    it("drops a frame time whose mapAsync is aborted by a device loss before the engine is restored", async () => {
        const t = setup();
        t.mapAsync.mockRejectedValueOnce(aborted());
        const e = encoder();
        const m = measure(t);

        m.start(e as any);
        const duration = m.stop(e as any);
        t.submitEncoders();

        // the engine still has its uniqueId: the restore that assigns a new one comes after the rejection
        await expect(duration).resolves.toBeNull();
    });

    it("keeps the last real frame time when a frame's readback is aborted, and records the next one", async () => {
        const t = setup();
        const query = new WebGPUTimestampQuery(t.engine as any, t.device as any, t.bufferManager as any);
        query.enable = true;
        const frame = async () => {
            const e = encoder();
            query.startFrame(e as any);
            query.endFrame(e as any);
            t.submitEncoders();
            await tick();
        };

        await frame();
        expect(query.gpuFrameTimeCounter.current).toBe(2500);
        expect(query.gpuFrameTimeCounter.count).toBe(1);

        t.mapAsync.mockRejectedValueOnce(aborted());
        await frame();
        expect(query.gpuFrameTimeCounter.current).toBe(2500);
        expect(query.gpuFrameTimeCounter.count).toBe(1);

        t.getMappedRange.mockReturnValueOnce(new BigUint64Array([1000n, 5000n]).buffer);
        await frame();
        expect(query.gpuFrameTimeCounter.current).toBe(4000);
        expect(query.gpuFrameTimeCounter.count).toBe(2);
    });

    it("adds no pass duration when the pass readback is aborted", async () => {
        const t = setup();
        const query = new WebGPUTimestampQuery(t.engine as any, t.device as any, t.bufferManager as any);
        query.enable = true;
        const gpuPerfCounter = { _addDuration: vi.fn() };

        t.mapAsync.mockRejectedValueOnce(aborted());
        query.endPass(0, gpuPerfCounter as any);
        await tick();
        expect(gpuPerfCounter._addDuration).not.toHaveBeenCalled();

        query.endPass(0, gpuPerfCounter as any);
        await tick();
        expect(gpuPerfCounter._addDuration).toHaveBeenCalledExactlyOnceWith(7, 2500);
    });

    it("returns null from readValues when its mapAsync is aborted", async () => {
        const t = setup();
        t.mapAsync.mockRejectedValueOnce(aborted());
        const querySet = new WebGPUQuerySet(t.engine as any, 2, "timestamp" as GPUQueryType, t.device as any, t.bufferManager as any);

        await expect(querySet.readValues(0, 2)).resolves.toBeNull();
    });

    it("still rejects on other mapAsync errors while the engine is alive", async () => {
        const t = setup();
        const error = new DOMException("Invalid buffer.", "OperationError");
        t.mapAsync.mockRejectedValueOnce(error);
        const querySet = new WebGPUQuerySet(t.engine as any, 2, "timestamp" as GPUQueryType, t.device as any, t.bufferManager as any);

        await expect(querySet.readValue(0)).rejects.toBe(error);
    });
});
