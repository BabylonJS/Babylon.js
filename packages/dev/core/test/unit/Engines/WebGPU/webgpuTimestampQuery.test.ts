import { type QueryType } from "core/Engines/WebGPU/webgpuConstants";
import { ComputeShader } from "core/Compute/computeShader.pure";
import { WebGPUClearQuad } from "core/Engines/WebGPU/webgpuClearQuad";
import { WebGPUPerfCounter } from "core/Engines/WebGPU/webgpuPerfCounter";
import { ReadQueryValue, WebGPUQuerySet } from "core/Engines/WebGPU/webgpuQuerySet";
import { WebGPURenderTargetWrapper } from "core/Engines/WebGPU/webgpuRenderTargetWrapper";
import { WebGPUDurationMeasure, WebGPUTimestampQuery } from "core/Engines/WebGPU/webgpuTimestampQuery";
import { WebGPUEngine, type WebGPUEngineOptions } from "core/Engines/webgpuEngine";
import { RegisterEnginesWebGPUExtensionsEngineComputeShader } from "core/Engines/WebGPU/Extensions/engine.computeShader.pure";
import { RegisterEnginesWebGPUExtensionsEngineQuery } from "core/Engines/WebGPU/Extensions/engine.query.pure";
import { EngineStore } from "core/Engines/engineStore";
import { Logger } from "core/Misc/logger";
import { Observable } from "core/Misc/observable";
import { PerformanceMonitor } from "core/Misc/performanceMonitor";
import { PrecisionDate } from "core/Misc/precisionDate";
import { afterEach, describe, expect, it, vi } from "vitest";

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
        _submissionCount: 0,
        _whenSubmittedAsync: proto._whenSubmittedAsync as () => Promise<void>,
        _notifySubmitted: proto._notifySubmitted as () => void,
    };
    const submitEncoders = () => {
        engine._submissionCount++;
        engine._notifySubmitted();
    };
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
        _submissionCount: 0,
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
    it("measures the whole frame without stamping or resolving intermediate passes in frame-only mode", async () => {
        const t = setup();
        const query = new WebGPUTimestampQuery(t.engine as any, t.device as any, t.bufferManager as any, false);
        const e = encoder();
        query.enable = true;
        expect(t.device.createQuerySet).toHaveBeenCalledWith(expect.objectContaining({ count: 2 }));
        query.startFrame(e as any);
        for (const pass of [{ colorAttachments: [] }, {}]) {
            const descriptor = { ...pass, timestampWrites: {} as GPUComputePassTimestampWrites };
            query.startPass(descriptor, 40);
            query.endPass(40, {
                _addDuration: () => {
                    throw new Error("unexpected pass sample");
                },
            } as any);
            expect(descriptor.timestampWrites).toBeUndefined();
        }
        expect(e.resolveQuerySet).not.toHaveBeenCalled();
        query.endFrame(e as any);
        t.submitEncoders();
        await tick();
        expect(e.resolveQuerySet).toHaveBeenCalledOnce();
        expect(query.gpuFrameTimeCounter.current).toBe(2500);
    });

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

describe("WebGPU numeric query readback", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("reads full occlusion counts and subtracts large timestamps without BigInt", async () => {
        const t = setup();
        const counts = new BigUint64Array([0n, 0x1_0000_0007n]).buffer;
        const timestamps = new BigUint64Array([0x20_0000_ffff_ffffn, 0x20_0001_0000_0000n]).buffer;
        vi.stubGlobal("BigUint64Array", undefined);
        vi.stubGlobal("BigInt", undefined);
        const querySet = new WebGPUQuerySet(t.engine as any, 2, "timestamp" as QueryType, t.device as any, t.bufferManager as any);

        t.getMappedRange.mockReturnValueOnce(counts);
        await expect(querySet.readValues(0, 2)).resolves.toEqual(new Float64Array([0, 0x1_0000_0007]));
        t.getMappedRange.mockReturnValueOnce(counts);
        const raw = (await querySet.readRawValues(0, 2))!;
        expect(raw.buffer).not.toBe(counts);
        expect(ReadQueryValue(raw, 1)).toBe(0x1_0000_0007);
        t.getMappedRange.mockReturnValueOnce(counts.slice(8));
        await expect(querySet.readValue(1)).resolves.toBe(0x1_0000_0007);
        t.getMappedRange.mockReturnValueOnce(timestamps);
        await expect(querySet.readTwoValuesAndSubtract()).resolves.toBe(1);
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
        const querySet = new WebGPUQuerySet(t.engine as any, 2, "timestamp" as QueryType, t.device as any, t.bufferManager as any);

        await expect(querySet.readValues(0, 2)).resolves.toBeNull();
    });

    it("still rejects on other mapAsync errors while the engine is alive", async () => {
        const t = setup();
        const error = new DOMException("Invalid buffer.", "OperationError");
        t.mapAsync.mockRejectedValueOnce(error);
        const querySet = new WebGPUQuerySet(t.engine as any, 2, "timestamp" as QueryType, t.device as any, t.bufferManager as any);

        await expect(querySet.readValue(0)).rejects.toBe(error);
    });
});

// A frame engine with the real timestamp helper. Its encoders record what they carry, and its queue records what each submission carries:
// a submission that references a destroyed query set is dropped, as WebGPU validation drops it.
function timedEngine(beforeCapture?: (t: ReturnType<typeof setup>) => void) {
    RegisterEnginesWebGPUExtensionsEngineQuery();
    const t = setup();
    beforeCapture?.(t);
    const querySets: { destroyed: boolean; destroy: () => void }[] = [];
    t.device.createQuerySet = vi.fn(() => {
        const querySet = { destroyed: false, destroy: () => (querySet.destroyed = true) };
        querySets.push(querySet);
        return querySet;
    }) as any;
    const instrumented = () => {
        const e = encoder();
        e.finish = vi.fn(() => ({ encoder: e }) as any);
        return e;
    };
    const submits: { stamps: string[]; dropped: boolean }[] = [];
    const submit = (commandBuffers: { encoder: ReturnType<typeof encoder> }[]) => {
        const stamps: string[] = [];
        const referenced: { destroyed: boolean }[] = [];
        for (const { encoder: e } of commandBuffers) {
            for (const pass of e.passes) {
                stamps.push(pass.timestampWrites!.beginningOfPassWriteIndex === 0 ? "start" : "end");
                referenced.push(pass.timestampWrites!.querySet as any);
            }
            for (const call of e.resolveQuerySet.mock.calls as unknown as [{ destroyed: boolean }][]) {
                stamps.push("resolve");
                referenced.push(call[0]);
            }
        }
        submits.push({ stamps, dropped: referenced.some((querySet) => querySet.destroyed) });
    };
    const noop = () => {};
    const engine = Object.assign(frameEngine(), {
        _caps: { timerQuery: {} },
        _uploadEncoder: instrumented(),
        _renderEncoder: instrumented(),
        _device: { queue: { submit }, createCommandEncoder: instrumented, createTexture: () => ({ createView: () => ({}), format: "depth32float" }) },
        onEndFrameObservable: new Observable(),
        _snapshotRecordAgain: false,
        _snapshotHeldBack: false,
        _snapshotRendering: { endFrame: noop },
        maxFramesInFlight: 0,
        _textureHelper: { setCommandEncoder: noop, destroyDeferredTextures: noop, releaseTexture: noop },
        _bufferManager: { setSubData: noop, destroyDeferredBuffers: noop },
        countersLastFrame: {},
        _counters: {},
        _cacheRenderPipeline: { endFrame: noop },
        _cacheBindGroups: { endFrame: noop },
        _options: { antialias: false },
        _mainRenderPassWrapper: {},
        _setDepthTextureFormat: noop,
        _setColorFormat: noop,
        _startMainRenderPass: noop,
        getRenderWidth: () => 4,
        getRenderHeight: () => 4,
    }) as any as WebGPUEngine;
    const query = new WebGPUTimestampQuery(engine, t.device as any, t.bufferManager as any);
    (engine as any)._timestampQuery = query;
    engine.captureGPUFrameTime(true);
    const counter = query.gpuFrameTimeCounter;
    const frame = async () => {
        engine.beginFrame();
        engine.endFrame();
        await tick();
    };
    return { t, engine, query, counter, querySets, submits, frame };
}

describe("WebGPU frame timestamps across the submissions of a frame", () => {
    it("starts the sample in the first submission of a frame flushed by a begin-frame observer, and counts it once after the last", async () => {
        const f = timedEngine();
        f.engine.onBeginFrameObservable.addOnce(() => f.engine.flushFramebuffer());

        f.engine.beginFrame();
        await tick();
        expect(f.submits).toEqual([{ stamps: ["start"], dropped: false }]);
        expect(f.counter.count).toBe(0);

        f.engine.endFrame();
        expect(f.submits).toEqual([
            { stamps: ["start"], dropped: false },
            { stamps: ["end", "resolve"], dropped: false },
        ]);
        expect(f.counter.count).toBe(0);
        await tick();
        expect(f.counter.count).toBe(1);
        expect(f.counter.current).toBe(2500);
    });

    // A resize in the middle of a frame (registered views of different sizes) clears the new depth texture in a frame of its own.
    it.each([
        { flushes: 0, label: "right after the frame begins" },
        { flushes: 1, label: "after a flush of the frame" },
    ])("keeps measuring a frame resized $label until the frame ends", async ({ flushes }) => {
        const f = timedEngine();
        f.engine.beginFrame();
        for (let i = 0; i < flushes; ++i) {
            f.engine.flushFramebuffer();
        }
        (f.engine as any)._initializeMainAttachments();
        await tick();
        expect(f.counter.count).toBe(0);
        f.engine.endFrame();
        await tick();

        const stamps = f.submits.flatMap((s) => s.stamps);
        expect(stamps).toEqual(["start", "end", "resolve"]);
        expect(f.submits[f.submits.length - 1].stamps).toEqual(["end", "resolve"]);
        expect(f.counter.count).toBe(1);
    });

    it("does not measure the depth clear of a resize between frames, and measures the next frame", async () => {
        const f = timedEngine();
        (f.engine as any)._initializeMainAttachments();
        await tick();
        expect(f.submits.flatMap((s) => s.stamps)).toEqual([]);
        expect(f.counter.count).toBe(0);

        await f.frame();
        expect(f.submits.flatMap((s) => s.stamps)).toEqual(["start", "end", "resolve"]);
        expect(f.counter.count).toBe(1);
    });
});

describe("WebGPU frame time around a resize", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    // The engine with its real clock, and a time that only moves when the test says so
    function clockedEngine() {
        const engine = timedEngine().engine as any;
        delete engine._measureFps;
        engine._performanceMonitor = new PerformanceMonitor();
        let now = 1000;
        vi.spyOn(PrecisionDate, "Now", "get").mockImplementation(() => now);
        const pass = (ms: number) => (now += ms);
        const resize = () => engine._initializeMainAttachments();
        const frame = (during?: () => void): number => {
            engine.beginFrame();
            during?.();
            const deltaTime = engine.getDeltaTime();
            engine.endFrame();
            return deltaTime;
        };
        return { engine, pass, resize, frame };
    }

    it.each([1, 2])("gives the next frame the whole time since the last one, after %i resize(s) between them", (resizes) => {
        const { engine, pass, resize, frame } = clockedEngine();
        frame();
        for (let i = 0; i < resizes; ++i) {
            pass(4);
            resize();
        }
        pass(16 - 4 * resizes);
        expect(frame()).toBe(16);
        expect(engine.getFps()).toBe(1000 / 16);
    });

    it("keeps the time of a frame that is resized while it is drawn, and the time of the frame after it", () => {
        const { pass, resize, frame } = clockedEngine();
        frame();
        pass(16);
        const resized = frame(() => {
            pass(3);
            resize();
        });
        expect(resized).toBe(16);
        pass(13);
        expect(frame()).toBe(16);
    });

    it("does not count the time between the start of the engine and its first frame", () => {
        const { pass, resize, frame } = clockedEngine();
        resize(); // initAsync creates the main attachments too
        pass(500);
        expect(frame()).toBe(0);
        pass(16);
        expect(frame()).toBe(16);
    });
});

describe("WebGPU depth clear of a resize", () => {
    const resize = (engine: WebGPUEngine) => (engine as any)._initializeMainAttachments();

    it("is not announced as a frame, and does not change the frame id", () => {
        const { engine } = timedEngine();
        const events: string[] = [];
        engine.onBeginFrameObservable.add(() => events.push("begin"));
        engine.onEndFrameObservable.add(() => events.push("end"));
        const frameId = engine.frameId;

        resize(engine);
        expect(events).toEqual([]);
        expect(engine.frameId).toBe(frameId);

        engine.beginFrame();
        resize(engine);
        expect(events).toEqual(["begin"]);
        engine.endFrame();
        expect(events).toEqual(["begin", "end"]);
        expect(engine.frameId).toBe(frameId + 1);
    });

    it("leaves what waits for the end of a frame to the frame that the application draws", () => {
        const { engine } = timedEngine();
        const ended = vi.fn(); // a screenshot, for example
        engine.onEndFrameObservable.addOnce(ended);
        resize(engine);
        expect(ended).not.toHaveBeenCalled();
        engine.beginFrame();
        engine.endFrame();
        expect(ended).toHaveBeenCalledTimes(1);
    });

    it("does not count for maxFramesInFlight", () => {
        const { engine } = timedEngine();
        engine.maxFramesInFlight = 2;
        const count = vi.spyOn(engine as any, "_countFrameInFlight").mockImplementation(() => {});
        engine.beginFrame();
        resize(engine);
        resize(engine);
        expect(count).not.toHaveBeenCalled();
        engine.endFrame();
        expect(count).toHaveBeenCalledTimes(1);
    });
});

describe("WebGPU frame time capture disabled during a frame", () => {
    const Disablers = [
        { when: "by a begin-frame observer", observe: (e: WebGPUEngine) => e.captureGPUFrameTime(false), enabledAgain: false },
        {
            when: "by a begin-frame observer after a flush",
            observe: (e: WebGPUEngine) => {
                e.flushFramebuffer();
                e.captureGPUFrameTime(false);
            },
            enabledAgain: false,
        },
        {
            when: "and enabled again by a begin-frame observer",
            observe: (e: WebGPUEngine) => {
                e.captureGPUFrameTime(false);
                e.captureGPUFrameTime(true);
            },
            enabledAgain: true,
        },
    ];

    it.each(Disablers)("still submits the frame when disabled $when, then releases the query set", async ({ observe, enabledAgain }) => {
        const f = timedEngine();
        await f.frame();
        expect(f.counter.count).toBe(1);

        f.engine.onBeginFrameObservable.addOnce(() => observe(f.engine));
        await f.frame();

        expect(f.submits.every((s) => !s.dropped)).toBe(true);
        expect(f.querySets[0].destroyed).toBe(true);
        expect(f.counter.count).toBe(1);

        await f.frame();
        expect(f.submits.every((s) => !s.dropped)).toBe(true);
        expect(f.counter.count).toBe(enabledAgain ? 2 : 1);
        expect(f.querySets).toHaveLength(enabledAgain ? 2 : 1);
    });

    it.each([false, true])("adds no sample from a readback that completes after the capture is disabled (enabled again: %s)", async (enabledAgain) => {
        const f = timedEngine();
        let finishReadback!: () => void;
        f.t.mapAsync.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finishReadback = resolve;
                })
        );
        f.engine.beginFrame();
        f.engine.endFrame();
        await tick();

        // As an end-frame observer would, while the readback of the frame is pending.
        f.engine.captureGPUFrameTime(false);
        f.engine.captureGPUFrameTime(enabledAgain);
        f.engine.beginFrame();
        finishReadback();
        await tick();
        expect(f.counter.count).toBe(0);

        // A frame begun by a new capture is measured on its own.
        f.engine.endFrame();
        await tick();
        expect(f.counter.count).toBe(enabledAgain ? 1 : 0);
        const measured = ["start", "end", "resolve"];
        expect(f.submits.flatMap((s) => s.stamps)).toEqual(enabledAgain ? [...measured, ...measured] : measured);
        expect(f.submits.every((s) => !s.dropped)).toBe(true);
    });
});

// A capture disabled while no command that is not submitted yet references it is released at once, buffers included: a paused or
// on-demand engine may not submit anything for a long time. One that such commands reference is released by their submission.
describe("WebGPU frame time capture released when disabled", () => {
    // A timed engine whose query set buffers record whether they were destroyed, or handed to the buffer manager to destroy at the end of a frame.
    function trackedEngine() {
        const buffers: { destroy: ReturnType<typeof vi.fn>; unmap: ReturnType<typeof vi.fn>; deferred: boolean }[] = [];
        const f = timedEngine((t) => {
            t.bufferManager.createRawBuffer = vi.fn(() => {
                const buffer = { mapAsync: t.mapAsync, getMappedRange: t.getMappedRange, unmap: vi.fn(), destroy: vi.fn(), deferred: false };
                buffers.push(buffer);
                return buffer;
            }) as any;
            t.bufferManager.releaseBuffer = vi.fn((buffer: { deferred: boolean }) => (buffer.deferred = true)) as any;
        });
        const destroyed = () => buffers.filter((b) => b.destroy.mock.calls.length > 0).length;
        return { ...f, buffers, destroyed };
    }

    it.each([
        { label: "before any frame", framesFirst: 0 },
        { label: "after a frame", framesFirst: 1 },
    ])("releases the query sets of a capture toggled $label without anything submitted since", async ({ framesFirst }) => {
        const f = trackedEngine();
        for (let i = 0; i < framesFirst; ++i) {
            await f.frame();
        }
        const submits = f.submits.length;

        for (let i = 0; i < 5; ++i) {
            f.engine.captureGPUFrameTime(false);
            f.engine.captureGPUFrameTime(true);
        }
        await tick();

        expect(f.submits).toHaveLength(submits);
        expect(f.querySets.map((q) => q.destroyed)).toEqual([true, true, true, true, true, false]);
        // The buffers of the released query sets are destroyed now, not at the end of a frame that may not come: all but the query
        // buffer of the capture enabled last.
        expect(f.buffers.filter((b) => b.deferred)).toEqual([]);
        expect(f.destroyed()).toBe(f.buffers.length - 1);
        expect(f.buffers.every((b) => b.destroy.mock.calls.length <= 1)).toBe(true);

        // The capture enabled last measures the next frame.
        await f.frame();
        expect(f.submits.every((s) => !s.dropped)).toBe(true);
        expect(f.counter.count).toBe(framesFirst + 1);
    });

    it("releases a capture disabled after the last submission of a frame without another frame, readback buffer included", async () => {
        const f = trackedEngine();
        let finishReadback!: () => void;
        f.t.mapAsync.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finishReadback = resolve;
                })
        );
        f.engine.beginFrame();
        f.engine.endFrame();
        // As an end-frame observer would: the frame is submitted, its readback is pending.
        f.engine.captureGPUFrameTime(false);
        expect(f.querySets[0].destroyed).toBe(true);
        // All but the buffer of the pending readback.
        expect(f.destroyed()).toBe(f.buffers.length - 1);

        await tick();
        finishReadback();
        await tick();
        // The buffer of the readback is destroyed once it is unmapped, rather than returned to the pool of a released query set.
        expect(f.buffers.every((b) => b.destroy.mock.calls.length === 1 && !b.deferred)).toBe(true);
        expect(f.counter.count).toBe(0);
        expect(f.submits.every((s) => !s.dropped)).toBe(true);
    });

    // A readback resolved in the engine's encoder references the query set until that encoder is submitted. The capture is disabled
    // in between: the query set is destroyed by the helper once the submission is made, not before, and the buffer the readback
    // has out is destroyed when the readback is done with it.
    it.each([
        { label: "with the start stamp of the frame", flushFirst: false },
        { label: "after the start stamp of the frame was submitted", flushFirst: true },
    ])("submits the resolve of a pass readback recorded $label before the capture is disabled, then destroys its buffer once unmapped", async ({ flushFirst }) => {
        const f = trackedEngine();
        let finishReadback!: () => void;
        f.t.mapAsync.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finishReadback = resolve;
                })
        );
        const perfCounter = { _addDuration: vi.fn() };
        f.engine.beginFrame();
        if (flushFirst) {
            // Only the commands of the pass reference the query set in the submission to come.
            f.engine.flushFramebuffer();
        }
        const submitted = flushFirst ? [{ stamps: ["start"], dropped: false }] : [];
        const carriesResolve = { stamps: flushFirst ? ["resolve"] : ["start", "resolve"], dropped: false };
        // As the engine does around a timed pass: the end of the pass records the resolve and the copy in the render encoder.
        f.query.startPass({} as GPUComputePassDescriptor, 0);
        f.query.endPass(0, perfCounter as any);
        const resolves = ((f.engine as any)._renderEncoder as ReturnType<typeof encoder>).resolveQuerySet;
        expect(resolves).toHaveBeenCalledOnce();
        expect(resolves.mock.calls[0][0]).toBe(f.querySets[0]);
        const readback = f.buffers[f.buffers.length - 1];
        const queryBuffer = f.buffers[0];
        expect(f.buffers).toHaveLength(2);

        // The resolve is recorded and not submitted: nothing is destroyed yet.
        f.engine.captureGPUFrameTime(false);
        await tick();
        expect(f.querySets[0].destroyed).toBe(false);
        expect(f.destroyed()).toBe(0);
        expect(f.t.mapAsync).not.toHaveBeenCalled();

        // The queue accepts the submission that carries the resolve; the query set and its query buffer go right after it.
        f.engine.flushFramebuffer();
        expect(f.submits).toEqual([...submitted, carriesResolve]);
        await tick();
        expect(f.querySets[0].destroyed).toBe(true);
        expect(queryBuffer.destroy).toHaveBeenCalledOnce();
        expect(f.t.mapAsync).toHaveBeenCalledOnce();
        expect(readback.unmap).not.toHaveBeenCalled();
        expect(readback.destroy).not.toHaveBeenCalled();

        // The readback completes: its value is delivered, and its buffer is destroyed once, after it is unmapped.
        finishReadback();
        await tick();
        expect(perfCounter._addDuration).toHaveBeenCalledOnce();
        expect(perfCounter._addDuration.mock.calls[0][1]).toBe(2500);
        expect(readback.unmap).toHaveBeenCalledOnce();
        expect(readback.destroy).toHaveBeenCalledOnce();
        expect(readback.unmap.mock.invocationCallOrder[0]).toBeLessThan(readback.destroy.mock.invocationCallOrder[0]);
        expect(f.buffers.filter((b) => b.deferred)).toEqual([]);

        // The rest of the frame carries nothing of the capture, and nothing is destroyed twice.
        f.engine.endFrame();
        await tick();
        expect(f.submits).toEqual([...submitted, carriesResolve, { stamps: [], dropped: false }]);
        expect(f.buffers.every((b) => b.destroy.mock.calls.length === 1)).toBe(true);
    });

    it("keeps a capture referenced by commands not submitted yet until they are, then releases it without another frame", async () => {
        const f = trackedEngine();
        await f.frame();
        f.engine.beginFrame();
        // The start stamp of the frame is recorded and not submitted.
        f.engine.captureGPUFrameTime(false);
        expect(f.querySets[0].destroyed).toBe(false);

        f.engine.flushFramebuffer();
        await tick();
        expect(f.querySets[0].destroyed).toBe(true);
        expect(f.buffers.filter((b) => b.deferred)).toEqual([]);
        expect(f.buffers.every((b) => b.destroy.mock.calls.length === 1)).toBe(true);

        f.engine.endFrame();
        await tick();
        expect(f.submits.every((s) => !s.dropped)).toBe(true);
    });
});

// A query set whose buffers are distinct and record what happens to them. The buffer manager destroys the buffers released to it at
// the end of a frame; mapAsync stays pending until the test completes it.
function pooledQuerySet(canUseMultipleBuffers: boolean) {
    const t = setup();
    const buffers: { label: string; destroy: ReturnType<typeof vi.fn>; unmap: ReturnType<typeof vi.fn>; mapped: () => void }[] = [];
    const deferred: unknown[] = [];
    t.bufferManager.createRawBuffer = vi.fn((_size: number, _usage: number, _mapped: boolean, label: string) => {
        const buffer = {
            label,
            destroy: vi.fn(),
            unmap: vi.fn(),
            mapped: () => {},
            mapAsync: async () => await new Promise<void>((resolve) => (buffer.mapped = resolve)),
            getMappedRange: t.getMappedRange,
        };
        buffers.push(buffer);
        return buffer;
    }) as any;
    t.bufferManager.releaseBuffer = vi.fn((buffer: unknown) => deferred.push(buffer)) as any;
    const querySet = new WebGPUQuerySet(t.engine as any, 2, "occlusion" as QueryType, t.device as any, t.bufferManager as any, canUseMultipleBuffers);
    const destroyed = () => buffers.filter((buffer) => buffer.destroy.mock.calls.length > 0);
    return { ...t, querySet, buffers, deferred, destroyed };
}

const Readers = [
    { reader: "readValues", read: async (querySet: WebGPUQuerySet): Promise<unknown> => await querySet.readValues(0, 2), value: new Float64Array([1000, 3500]) },
    { reader: "readValue", read: async (querySet: WebGPUQuerySet): Promise<unknown> => await querySet.readValue(0), value: 1000 },
    { reader: "readTwoValuesAndSubtract", read: async (querySet: WebGPUQuerySet): Promise<unknown> => await querySet.readTwoValuesAndSubtract(0), value: 2500 },
];
const Pools = [
    { pool: "one readback buffer, as occlusion queries", canUseMultipleBuffers: false },
    { pool: "readback buffers on demand", canUseMultipleBuffers: true },
];
const Disposals = [
    { disposal: "the default disposal", destroyBuffersNow: false },
    { disposal: "a disposal that destroys the buffers now", destroyBuffersNow: true },
];

describe("WebGPU query set disposed during a readback", () => {
    it.each(Readers.flatMap((reader) => Pools.flatMap((pool) => Disposals.map((disposal) => ({ ...reader, ...pool, ...disposal })))))(
        "destroys the buffer of a pending $reader once unmapped, after $disposal, with no other frame ($pool)",
        async ({ read, value, canUseMultipleBuffers, destroyBuffersNow }) => {
            const q = pooledQuerySet(canUseMultipleBuffers);
            const pending = read(q.querySet);
            await tick();
            const readback = q.buffers[q.buffers.length - 1];
            const idle = q.buffers.filter((buffer) => buffer !== readback);

            // The buffers the query set holds are released as the disposal asks; the one a readback has out is not touched yet.
            q.querySet.dispose(destroyBuffersNow);
            expect(q.deferred).toEqual(destroyBuffersNow ? [] : idle);
            expect(q.destroyed()).toEqual(destroyBuffersNow ? idle : []);
            expect(readback.unmap).not.toHaveBeenCalled();

            // The readback completes later: its value is delivered, and its buffer is destroyed now rather than left for a frame
            // of the engine, which may be idle.
            readback.mapped();
            await expect(pending).resolves.toEqual(value);
            expect(readback.unmap).toHaveBeenCalledOnce();
            expect(readback.destroy).toHaveBeenCalledOnce();
            expect(readback.unmap.mock.invocationCallOrder[0]).toBeLessThan(readback.destroy.mock.invocationCallOrder[0]);
            expect(q.deferred).not.toContain(readback);
            expect(q.buffers.every((buffer) => buffer.destroy.mock.calls.length + q.deferred.filter((released) => released === buffer).length === 1)).toBe(true);
        }
    );

    it.each(Pools)("hands every buffer to the buffer manager on the default disposal when no readback is pending ($pool)", async ({ canUseMultipleBuffers }) => {
        const q = pooledQuerySet(canUseMultipleBuffers);
        const pending = q.querySet.readValues(0, 2);
        await tick();
        q.buffers[q.buffers.length - 1].mapped();
        await pending;

        q.querySet.dispose();
        expect(q.deferred).toEqual(q.buffers);
        expect(q.buffers).toHaveLength(2);
        expect(q.destroyed()).toEqual([]);
    });

    it.each(Pools)("reuses the buffer of a completed readback while the query set is alive ($pool)", async ({ canUseMultipleBuffers }) => {
        const q = pooledQuerySet(canUseMultipleBuffers);
        for (let readback = 0; readback < 3; readback++) {
            const pending = q.querySet.readValues(0, 2);
            await tick();
            q.buffers[q.buffers.length - 1].mapped();
            await expect(pending).resolves.toEqual(new Float64Array([1000, 3500]));
        }
        // The query buffer and one readback buffer, for the three readbacks.
        expect(q.buffers).toHaveLength(2);
        expect(q.buffers[1].unmap).toHaveBeenCalledTimes(3);
        expect(q.destroyed()).toEqual([]);
        expect(q.deferred).toEqual([]);
    });
});

describe("WebGPU frame-only timing scope isolation and counter gating", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        EngineStore.Instances.length = 0;
    });

    it("omits per-pass counters in frame-only mode and allocates them in frame-and-passes mode", () => {
        const makeEngine = (measurePasses: boolean, createQuerySetImpl?: () => unknown) => {
            const t = setup();
            if (createQuerySetImpl) {
                t.device.createQuerySet = vi.fn(createQuerySetImpl) as any;
            }
            const engine = Object.assign(frameEngine(), {
                getCaps: () => ({ supportComputeShaders: true }),
                createComputeContext: () => ({ clear: () => {}, bindGroupsToPass: () => {} }),
                createComputeEffect: () => ({}),
                createRenderTargetTexture: () => ({}),
                _createInternalTexture: () => ({}),
                _releaseRenderTargetWrapper: () => {},
            }) as WebGPUEngine;
            (engine as any)._timestampQuery = new WebGPUTimestampQuery(engine, t.device as any, t.bufferManager as any, measurePasses);
            return { engine, t };
        };

        const frameOnly = makeEngine(false);
        frameOnly.engine.enableGPUTimingMeasurements = true;
        expect(frameOnly.engine.enableGPUTimingMeasurements).toBe(true);
        expect(frameOnly.engine._enableGPUPassTimingMeasurements).toBe(false);
        expect(frameOnly.engine.gpuTimeInFrameForMainPass).toBeUndefined();
        expect(new WebGPURenderTargetWrapper(false, false, { width: 16, height: 16 }, frameOnly.engine).gpuTimeInFrame).toBeUndefined();
        expect(new ComputeShader("frameOnlyCS", frameOnly.engine, { computeSource: "" }, { bindingsMapping: {} }).gpuTimeInFrame).toBeUndefined();

        frameOnly.engine.enableGPUTimingMeasurements = false;
        expect(frameOnly.engine.enableGPUTimingMeasurements).toBe(false);
        expect(frameOnly.engine._enableGPUPassTimingMeasurements).toBe(false);
        expect(frameOnly.engine.gpuTimeInFrameForMainPass).toBeUndefined();

        const full = makeEngine(true);
        full.engine.enableGPUTimingMeasurements = true;
        expect(full.engine.enableGPUTimingMeasurements).toBe(true);
        expect(full.engine._enableGPUPassTimingMeasurements).toBe(true);
        expect(full.engine.gpuTimeInFrameForMainPass).toBeInstanceOf(WebGPUPerfCounter);
        expect(new WebGPURenderTargetWrapper(false, false, { width: 16, height: 16 }, full.engine).gpuTimeInFrame).toBeInstanceOf(WebGPUPerfCounter);
        expect(new ComputeShader("fullCS", full.engine, { computeSource: "" }, { bindingsMapping: {} }).gpuTimeInFrame).toBeInstanceOf(WebGPUPerfCounter);

        full.engine.enableGPUTimingMeasurements = false;
        expect(full.engine.gpuTimeInFrameForMainPass).toBeUndefined();

        // If timestamp-query creation fails, enableGPUTimingMeasurements rolls back and gpuTimeInFrameForMainPass stays undefined.
        const unsupported = makeEngine(true, () => {
            throw new Error("timestamp-query not enabled");
        });
        unsupported.engine.enableGPUTimingMeasurements = true;
        expect(unsupported.engine.enableGPUTimingMeasurements).toBe(false);
        expect(unsupported.engine._enableGPUPassTimingMeasurements).toBe(false);
        expect(unsupported.engine.gpuTimeInFrameForMainPass).toBeUndefined();
    });

    it("passes undefined to beginComputePass without leaking another engine's QuerySet via shared ComputePassDescriptor", () => {
        RegisterEnginesWebGPUExtensionsEngineComputeShader();

        const makeComputeEngine = (measurePasses: boolean, tag: string) => {
            const t = setup();
            const querySet = { tag, destroy: vi.fn() };
            t.device.createQuerySet = vi.fn(() => querySet) as any;
            const recordedDescriptors: Array<GPUComputePassDescriptor | undefined> = [];
            const renderEncoder = {
                ...encoder(),
                beginComputePass: vi.fn((descriptor?: GPUComputePassDescriptor) => {
                    // Snapshot the descriptor as WebGPU reads it at call time.
                    recordedDescriptors.push(
                        descriptor ? { ...descriptor, timestampWrites: descriptor.timestampWrites ? { ...descriptor.timestampWrites } : undefined } : undefined
                    );
                    return {
                        setPipeline: vi.fn(),
                        dispatchWorkgroups: vi.fn(),
                        dispatchWorkgroupsIndirect: vi.fn(),
                        end: vi.fn(),
                    };
                }),
            };
            const engine = Object.assign(frameEngine(), {
                _renderEncoder: renderEncoder,
                _timestampIndex: 0,
                _lazyClearTarget: null,
            }) as WebGPUEngine;
            (engine as any)._timestampQuery = new WebGPUTimestampQuery(engine, t.device as any, t.bufferManager as any, measurePasses);
            engine.enableGPUTimingMeasurements = true;
            return { engine, querySet, renderEncoder, recordedDescriptors };
        };

        const effect = { _pipelineContext: { computePipeline: {} } } as any;
        const context = { bindGroupsToPass: vi.fn() } as any;

        const fullEngine = makeComputeEngine(true, "full");
        const frameOnlyEngine = makeComputeEngine(false, "frameOnly");
        const fullCounter = new WebGPUPerfCounter();
        const frameOnlyCounter = new WebGPUPerfCounter();
        const addDurationSpy = vi.spyOn(frameOnlyCounter, "_addDuration");

        // 1. Full-timing engine dispatches with a counter -> stamps its own querySet.
        fullEngine.engine.computeDispatch(effect, context, {}, 1, 1, 1, undefined, fullCounter);
        expect(fullEngine.recordedDescriptors).toHaveLength(1);
        expect(fullEngine.recordedDescriptors[0]?.timestampWrites?.querySet).toBe(fullEngine.querySet);
        expect(fullEngine.engine._timestampIndex).toBe(2);

        // 2. Frame-only engine dispatches WITHOUT a counter -> must pass undefined, never fullEngine's querySet.
        frameOnlyEngine.engine.computeDispatch(effect, context, {}, 1, 1, 1);
        expect(frameOnlyEngine.recordedDescriptors[0]).toBeUndefined();
        expect(frameOnlyEngine.engine._timestampIndex).toBe(0);

        // 3. Frame-only engine dispatches WITH a counter -> startPass clears timestampWrites, so must pass undefined and skip endPass.
        frameOnlyEngine.engine.computeDispatch(effect, context, {}, 1, 1, 1, undefined, frameOnlyCounter);
        expect(frameOnlyEngine.recordedDescriptors[1]).toBeUndefined();
        expect(frameOnlyEngine.engine._timestampIndex).toBe(0);
        expect(addDurationSpy).not.toHaveBeenCalled();

        // 4. Even if beginComputePass throws on fullEngine, shared ComputePassDescriptor.timestampWrites is cleared in finally.
        fullEngine.renderEncoder.beginComputePass.mockImplementationOnce(() => {
            throw new Error("simulated pass error");
        });
        expect(() => fullEngine.engine.computeDispatch(effect, context, {}, 1, 1, 1, undefined, fullCounter)).toThrow("simulated pass error");
        frameOnlyEngine.engine.computeDispatch(effect, context, {}, 1, 1, 1);
        expect(frameOnlyEngine.recordedDescriptors[2]).toBeUndefined();
    });

    it("snapshots gpuTimingScope in the WebGPUEngine constructor across caller option mutation and re-initialization", async () => {
        vi.stubGlobal("BigUint64Array", undefined);
        const createdQuerySets: GPUQuerySetDescriptor[] = [];
        const makeMockDevice = () => {
            const createBuffer = () => ({ mapAsync: vi.fn(async () => {}), getMappedRange: vi.fn(() => new ArrayBuffer(16)), unmap: vi.fn(), destroy: vi.fn() });
            const createTexture = () => ({ createView: () => ({}), destroy: vi.fn() });
            return {
                features: new Set<string>(["timestamp-query"]),
                limits: {
                    maxTextureDimension2D: 8192,
                    maxTextureArrayLayers: 256,
                    maxBindGroups: 4,
                    maxDynamicUniformBuffersPerPipelineLayout: 8,
                    maxDynamicStorageBuffersPerPipelineLayout: 4,
                    maxSampledTexturesPerShaderStage: 16,
                    maxSamplersPerShaderStage: 16,
                    maxStorageBuffersPerShaderStage: 8,
                    maxStorageTexturesPerShaderStage: 4,
                    maxUniformBuffersPerShaderStage: 12,
                    maxUniformBufferBindingSize: 65536,
                    maxStorageBufferBindingSize: 134217728,
                    minUniformBufferOffsetAlignment: 256,
                    minStorageBufferOffsetAlignment: 256,
                    maxVertexBuffers: 8,
                    maxVertexAttributes: 16,
                    maxVertexBufferArrayStride: 2048,
                    maxColorAttachments: 8,
                    maxComputeWorkgroupStorageSize: 16384,
                    maxComputeInvocationsPerWorkgroup: 256,
                    maxComputeWorkgroupSizeX: 256,
                    maxComputeWorkgroupSizeY: 256,
                    maxComputeWorkgroupSizeZ: 64,
                    maxComputeWorkgroupsPerDimension: 65535,
                },
                queue: { submit: vi.fn(), writeBuffer: vi.fn() },
                addEventListener: vi.fn(),
                lost: new Promise(() => {}),
                createCommandEncoder: vi.fn(() => encoder()),
                createBuffer: vi.fn(createBuffer),
                createTexture: vi.fn(createTexture),
                createSampler: vi.fn(() => ({})),
                createBindGroupLayout: vi.fn(() => ({})),
                createPipelineLayout: vi.fn(() => ({})),
                createBindGroup: vi.fn(() => ({})),
                createShaderModule: vi.fn(() => ({ getCompilationInfo: vi.fn(async () => ({ messages: [] })) })),
                createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
                createQuerySet: vi.fn((desc: GPUQuerySetDescriptor) => {
                    createdQuerySets.push(desc);
                    return { destroy: vi.fn() };
                }),
            };
        };

        vi.stubGlobal("navigator", {
            userAgent: "",
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(["timestamp-query"]),
                    limits: makeMockDevice().limits,
                    info: { vendor: "", architecture: "", device: "", description: "" },
                    requestDevice: vi.fn(async () => makeMockDevice()),
                })),
            },
        });
        vi.spyOn(WebGPUClearQuad, "LoadShadersAsync").mockResolvedValue();
        vi.spyOn(WebGPUClearQuad.prototype, "whenReadyAsync").mockResolvedValue();

        const canvas = {
            width: 64,
            height: 64,
            clientWidth: 64,
            clientHeight: 64,
            style: {},
            addEventListener: () => {},
            removeEventListener: () => {},
            setAttribute: () => {},
            getContext: () => ({
                configure: vi.fn(),
                getCurrentTexture: vi.fn(() => ({ createView: () => ({}) })),
            }),
        };

        const options: WebGPUEngineOptions = { antialias: false, gpuTimingScope: "frame" };
        const engine = new WebGPUEngine(canvas as unknown as HTMLCanvasElement, options);
        // Stub main attachment / resize setup that requires full shader compilation not relevant to timestamp scope.
        vi.spyOn(engine as any, "_initializeContextAndSwapChain").mockImplementation(() => {});
        vi.spyOn(engine as any, "_initializeMainAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "resize").mockImplementation(() => {});

        // Mutate the caller's options object before initAsync() and before a simulated restoration initAsync().
        options.gpuTimingScope = "frame-and-passes";

        await engine.initAsync();
        expect(engine.getCaps().supportOcclusionQuery).toBe(true);
        expect(engine.getCaps().timerQuery).toBe(true);
        engine.enableGPUTimingMeasurements = true;
        expect(createdQuerySets.at(-1)?.count).toBe(2);
        expect(engine.gpuTimeInFrameForMainPass).toBeUndefined();

        // Simulate device restoration re-running initAsync() after context loss.
        await engine.initAsync();
        engine.enableGPUTimingMeasurements = true;
        expect(createdQuerySets.at(-1)?.count).toBe(2);
        expect(engine.gpuTimeInFrameForMainPass).toBeUndefined();
    });
});

describe("WebGPUDurationMeasure empty compute pass fallback", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    function setupComputeDevice() {
        const t = setup();
        const pipeline = { label: "noop-pipeline" };
        const createShaderModule = vi.fn(() => ({ label: "noop-shader" }));
        const createComputePipelineAsync = vi.fn(async () => pipeline);
        Object.assign(t.device, { createShaderModule, createComputePipelineAsync });
        const recordedPasses: Array<{
            descriptor: GPUComputePassDescriptor;
            setPipeline: ReturnType<typeof vi.fn>;
            dispatchWorkgroups: ReturnType<typeof vi.fn>;
            end: ReturnType<typeof vi.fn>;
        }> = [];
        const makeEncoder = () => ({
            beginComputePass: vi.fn((descriptor: GPUComputePassDescriptor) => {
                const pass = { descriptor, setPipeline: vi.fn(), dispatchWorkgroups: vi.fn(), end: vi.fn() };
                recordedPasses.push(pass);
                return pass;
            }),
            resolveQuerySet: vi.fn(),
            copyBufferToBuffer: vi.fn(),
            finish: vi.fn(() => ({})),
        });
        const passWriteIndices = (passes = recordedPasses) =>
            passes.map((p) => [p.descriptor.timestampWrites!.beginningOfPassWriteIndex, p.descriptor.timestampWrites!.endOfPassWriteIndex]);
        return { ...t, pipeline, createShaderModule, createComputePipelineAsync, recordedPasses, makeEncoder, passWriteIndices };
    }

    it("does not compile or dispatch a no-op compute shader when empty compute passes produce timestamps", async () => {
        const t = setupComputeDevice();
        const m = measure(t);
        const e = t.makeEncoder();

        m.start(e as any);
        const pending = m.stop(e as any);
        t.submitEncoders();
        expect(await pending).toBe(2500);
        expect(t.createShaderModule).not.toHaveBeenCalled();
        expect(t.createComputePipelineAsync).not.toHaveBeenCalled();
        expect(t.recordedPasses).toHaveLength(2);
        expect(t.passWriteIndices()).toEqual([
            [0, undefined],
            [undefined, 1],
        ]);
        expect(t.recordedPasses[0].setPipeline).not.toHaveBeenCalled();
        expect(t.recordedPasses[0].dispatchWorkgroups).not.toHaveBeenCalled();
        expect(t.recordedPasses[1].setPipeline).not.toHaveBeenCalled();
        expect(t.recordedPasses[1].dispatchWorkgroups).not.toHaveBeenCalled();
    });

    it("does not trigger fallback when start and end are equal but non-zero", async () => {
        const t = setupComputeDevice();
        t.getMappedRange.mockReturnValue(new BigUint64Array([1000n, 1000n]).buffer);
        const m = measure(t);
        const e = t.makeEncoder();

        m.start(e as any);
        const pending = m.stop(e as any);
        t.submitEncoders();
        expect(await pending).toBe(0);
        expect(t.createComputePipelineAsync).not.toHaveBeenCalled();
    });

    it("discards an all-zero frame and records the next frame with BigInt and BigUint64Array unavailable", async () => {
        const t = setupComputeDevice();
        t.getMappedRange.mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer).mockReturnValueOnce(new BigUint64Array([5000n, 9200n]).buffer);
        const query = new WebGPUTimestampQuery(t.engine as any, t.device as any, t.bufferManager as any, false);
        query.enable = true;
        vi.stubGlobal("BigUint64Array", undefined);
        vi.stubGlobal("BigInt", undefined);

        for (const expectedCount of [0, 1]) {
            const e = t.makeEncoder();
            query.startFrame(e as any);
            query.endFrame(e as any);
            t.submitEncoders();
            await tick();
            expect(query.gpuFrameTimeCounter.count).toBe(expectedCount);
        }

        expect(t.createComputePipelineAsync).toHaveBeenCalledOnce();
        expect(query.gpuFrameTimeCounter.current).toBe(4200);
    });

    it("arms a cached 1x1x1 no-op compute dispatch asynchronously after observing [0n, 0n], uses fallback descriptors outside the dispatches, and reuses it across measures on the same device", async () => {
        const t = setupComputeDevice();
        let resolvePipeline!: (pipeline: unknown) => void;
        t.createComputePipelineAsync.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolvePipeline = resolve;
                })
        );
        t.getMappedRange
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([5000n, 9200n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([10000n, 13400n]).buffer);

        const query = new WebGPUTimestampQuery(t.engine as any, t.device as any, t.bufferManager as any, false);
        query.enable = true;

        // Frame 1: empty compute passes elided -> [0n, 0n] -> discarded (not recorded as 0) and async pipeline creation started.
        const e1 = t.makeEncoder();
        query.startFrame(e1 as any);
        query.endFrame(e1 as any);
        t.submitEncoders();
        await tick();

        expect(t.createShaderModule).toHaveBeenCalledTimes(1);
        expect(t.createComputePipelineAsync).toHaveBeenCalledTimes(1);
        expect(query.gpuFrameTimeCounter.count).toBe(0);

        // Frame 2 (while creation is still pending): stays in empty-pass mode, never binds a pipeline, does not duplicate creation, and treats [0n, 0n] as missing.
        const e2 = t.makeEncoder();
        query.startFrame(e2 as any);
        query.endFrame(e2 as any);
        t.submitEncoders();
        await tick();

        expect(t.createComputePipelineAsync).toHaveBeenCalledTimes(1);
        expect(query.gpuFrameTimeCounter.count).toBe(0);
        expect(t.passWriteIndices(t.recordedPasses.slice(0, 4))).toEqual([
            [0, undefined],
            [undefined, 1],
            [0, undefined],
            [undefined, 1],
        ]);
        for (const pass of t.recordedPasses.slice(0, 4)) {
            expect(pass.setPipeline).not.toHaveBeenCalled();
            expect(pass.dispatchWorkgroups).not.toHaveBeenCalled();
        }

        // Async pipeline creation confirms: cache is populated now.
        resolvePipeline(t.pipeline);
        await tick();

        // Frame 3: both start and stop passes dispatch the cached no-op pipeline with fallback descriptors that exclude the dispatches.
        const e3 = t.makeEncoder();
        query.startFrame(e3 as any);
        query.endFrame(e3 as any);
        t.submitEncoders();
        await tick();

        expect(t.recordedPasses).toHaveLength(6);
        expect(t.passWriteIndices(t.recordedPasses.slice(4, 6))).toEqual([
            [undefined, 0],
            [1, undefined],
        ]);
        for (const pass of t.recordedPasses.slice(4, 6)) {
            expect(pass.setPipeline).toHaveBeenCalledWith(t.pipeline);
            expect(pass.dispatchWorkgroups).toHaveBeenCalledWith(1);
            expect(pass.end).toHaveBeenCalledTimes(1);
        }
        expect(query.gpuFrameTimeCounter.count).toBe(1);
        expect(query.gpuFrameTimeCounter.current).toBe(4200);

        // Toggle off and back on: new WebGPUDurationMeasure reuses the cached pipeline immediately without recompiling.
        query.enable = false;
        query.enable = true;
        const e4 = t.makeEncoder();
        query.startFrame(e4 as any);
        query.endFrame(e4 as any);
        t.submitEncoders();
        await tick();

        expect(t.createComputePipelineAsync).toHaveBeenCalledTimes(1);
        expect(t.passWriteIndices(t.recordedPasses.slice(6, 8))).toEqual([
            [undefined, 0],
            [1, undefined],
        ]);
        expect(t.recordedPasses[6].setPipeline).toHaveBeenCalledWith(t.pipeline);
        expect(t.recordedPasses[6].dispatchWorkgroups).toHaveBeenCalledWith(1);
        expect(t.recordedPasses[7].setPipeline).toHaveBeenCalledWith(t.pipeline);
        expect(t.recordedPasses[7].dispatchWorkgroups).toHaveBeenCalledWith(1);
        expect(query.gpuFrameTimeCounter.count).toBe(2);
        expect(query.gpuFrameTimeCounter.current).toBe(3400);
    });

    it("keeps start and stop paired when async fallback creation resolves between start and stop", async () => {
        const t = setupComputeDevice();
        let resolvePipeline!: (pipeline: unknown) => void;
        t.createComputePipelineAsync.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolvePipeline = resolve;
                })
        );
        t.getMappedRange
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([5000n, 9200n]).buffer);
        const m1 = measure(t);
        const m2 = measure(t);

        const e1 = t.makeEncoder();
        m1.start(e1 as any);
        const p1 = m1.stop(e1 as any);
        t.submitEncoders();
        expect(await p1).toBeNull();
        expect(t.createComputePipelineAsync).toHaveBeenCalledTimes(1);

        // m2 starts while async pipeline creation is still pending.
        const e2 = t.makeEncoder();
        m2.start(e2 as any);

        // Async creation finishes before m2.stop() runs.
        resolvePipeline(t.pipeline);
        await tick();

        // m2.stop() must stay paired with m2.start() (empty-pass descriptor, no dispatch) so it cannot mix empty and fallback timestamps.
        const p2 = m2.stop(e2 as any);
        t.submitEncoders();
        expect(await p2).toBeNull();
        expect(t.passWriteIndices(t.recordedPasses.slice(2, 4))).toEqual([
            [0, undefined],
            [undefined, 1],
        ]);
        expect(t.recordedPasses[2].setPipeline).not.toHaveBeenCalled();
        expect(t.recordedPasses[2].dispatchWorkgroups).not.toHaveBeenCalled();
        expect(t.recordedPasses[3].setPipeline).not.toHaveBeenCalled();
        expect(t.recordedPasses[3].dispatchWorkgroups).not.toHaveBeenCalled();

        // Next frame picks up the confirmed fallback pipeline and descriptors.
        const e3 = t.makeEncoder();
        m2.start(e3 as any);
        const p3 = m2.stop(e3 as any);
        t.submitEncoders();
        expect(await p3).toBe(4200);
        expect(t.passWriteIndices(t.recordedPasses.slice(4, 6))).toEqual([
            [undefined, 0],
            [1, undefined],
        ]);
        expect(t.recordedPasses[4].setPipeline).toHaveBeenCalledWith(t.pipeline);
        expect(t.recordedPasses[5].setPipeline).toHaveBeenCalledWith(t.pipeline);
    });

    it("reuses a single instance-owned zero timestamp callback across stop() calls and omits it once fallback is active", async () => {
        const t = setupComputeDevice();
        t.getMappedRange
            .mockReturnValueOnce(new BigUint64Array([1000n, 3500n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([4000n, 6500n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([5000n, 9200n]).buffer);
        const spy = vi.spyOn(WebGPUQuerySet.prototype, "readTwoValuesAndSubtract");
        const m = measure(t);

        for (const expected of [2500, 2500, null, 4200]) {
            const e = t.makeEncoder();
            m.start(e as any);
            const pending = m.stop(e as any);
            t.submitEncoders();
            expect(await pending).toBe(expected);
            // Allow the async pipeline creation triggered by [0n, 0n] to settle before the next frame.
            await tick();
        }

        expect(spy).toHaveBeenCalledTimes(4);
        const callbacks = spy.mock.calls.map((call) => call[2]);
        expect(typeof callbacks[0]).toBe("function");
        expect(callbacks[1]).toBe(callbacks[0]);
        expect(callbacks[2]).toBe(callbacks[0]);
        expect(callbacks[3]).toBeUndefined();
    });

    it("caches rejected async pipeline creation per device, warns once, never binds a pipeline, and treats [0n, 0n] as missing", async () => {
        const t = setupComputeDevice();
        const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const pipelineError = Object.assign(new DOMException("Invalid compute pipeline.", "GPUPipelineError"), { reason: "validation" });
        t.createComputePipelineAsync.mockRejectedValue(pipelineError);
        t.getMappedRange
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([1000n, 1000n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer)
            .mockReturnValueOnce(new BigUint64Array([0n, 0n]).buffer);

        const query = new WebGPUTimestampQuery(t.engine as any, t.device as any, t.bufferManager as any, false);
        query.enable = true;

        const runQueryFrame = async () => {
            const e = t.makeEncoder();
            query.startFrame(e as any);
            query.endFrame(e as any);
            t.submitEncoders();
            await tick();
        };

        // Frame 1: [0n, 0n] starts async pipeline creation, which rejects with GPUPipelineError, caches null, and warns once.
        await runQueryFrame();
        expect(t.createComputePipelineAsync).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Invalid compute pipeline."));
        expect(query.gpuFrameTimeCounter.count).toBe(0);

        // Frame 2: later [0n, 0n] stays in empty-pass mode, never retries or warns again, and is NOT recorded as a 0 sample.
        await runQueryFrame();
        expect(t.createComputePipelineAsync).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(query.gpuFrameTimeCounter.count).toBe(0);

        // Frame 3: a genuine 0 ns duration between non-zero timestamps is still recorded.
        await runQueryFrame();
        expect(query.gpuFrameTimeCounter.count).toBe(1);
        expect(query.gpuFrameTimeCounter.current).toBe(0);

        // Frame 4: a subsequent [0n, 0n] is still treated as missing (not recorded as 0).
        await runQueryFrame();
        expect(query.gpuFrameTimeCounter.count).toBe(1);

        // Direct measure call on the same failed device also returns null for [0n, 0n] without retrying or warning.
        const m = measure(t);
        const e5 = t.makeEncoder();
        m.start(e5 as any);
        const p5 = m.stop(e5 as any);
        t.submitEncoders();
        expect(await p5).toBeNull();
        expect(t.createComputePipelineAsync).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);

        // Across all frames, every pass remained in empty-pass mode and never called setPipeline or dispatchWorkgroups.
        expect(t.recordedPasses).toHaveLength(10);
        for (let i = 0; i < t.recordedPasses.length; i += 2) {
            expect(t.passWriteIndices(t.recordedPasses.slice(i, i + 2))).toEqual([
                [0, undefined],
                [undefined, 1],
            ]);
        }
        for (const pass of t.recordedPasses) {
            expect(pass.setPipeline).not.toHaveBeenCalled();
            expect(pass.dispatchWorkgroups).not.toHaveBeenCalled();
        }
    });
});
