/** @vitest-environment happy-dom */

import { afterEach, describe, expect, it, vi } from "vitest";

import { RunnerChannel, RunnerProtocolVersion, type IExecutionSnapshot, type IRunnerEnvelope, type RunnerToHostMessage } from "../../src/next/contracts/runner";
import { ParseRunnerBootstrap } from "../../src/next/runtime/bridge";
import { RunService } from "../../src/next/runtime/runService";

const Snapshot: IExecutionSnapshot = {
    runtime: "esm-module",
    backend: "auto",
    framework: { channel: "stable" },
    entry: "index.js",
    modules: { "index.js": "" },
    importMap: {},
    resolution: { policyVersion: 1, dependencies: {} },
};

type MessagePayload<T> = T extends IRunnerEnvelope ? Omit<T, keyof IRunnerEnvelope> : never;

function CreateContainer() {
    const container = document.createElement("div");
    document.body.appendChild(container);
    return container;
}

function GetFrame(container: HTMLElement, origin = "null") {
    const element = container.querySelector("iframe");
    const source = element?.contentWindow;
    const credentials = element && ParseRunnerBootstrap(new URL(element.src).hash);
    if (!element || !source || !credentials) {
        throw new Error("Expected an attached runner with bootstrap credentials");
    }

    const { runId, nonce } = credentials;
    const envelope: IRunnerEnvelope = { runId, nonce, channel: RunnerChannel, protocol: RunnerProtocolVersion };
    const post = vi.fn();
    const commandPort = { postMessage: post, close: vi.fn(), start: vi.fn() } as unknown as MessagePort;
    const send = (payload: MessagePayload<RunnerToHostMessage>, overrides?: Partial<MessageEventInit>) => {
        const ports = payload.type === "ready" ? [commandPort] : [];
        window.dispatchEvent(new MessageEvent("message", { data: { ...envelope, ...payload }, source, origin, ports, ...overrides }));
    };
    return { element, envelope, post, send };
}

function Setup() {
    const service = new RunService("/next/runner.html");
    const container = CreateContainer();
    const detach = service.attach(container);
    return { service, container, detach };
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe("Playground next run service", () => {
    it("cancels superseded starts and mounts only the newest frame after disposal", async () => {
        const { service, container } = Setup();
        const first = service.runAsync(Snapshot);
        await Promise.resolve();
        const old = GetFrame(container);

        const skipped = service.runAsync({ ...Snapshot, entry: "skipped.js", modules: { "skipped.js": "" } });
        const snapshot = { ...Snapshot, entry: "latest.js", modules: { "latest.js": "" } };
        const latest = service.runAsync(snapshot);
        await Promise.all([first, skipped]);

        expect(service.state).toBe("preparing");
        await vi.waitFor(() => expect(container.querySelector("iframe")).not.toBe(old.element));

        const current = GetFrame(container);
        expect(container.querySelectorAll("iframe")).toHaveLength(1);
        expect(old.element.isConnected).toBe(false);
        expect(old.post).not.toHaveBeenCalled();
        expect(current.envelope.runId).not.toBe(old.envelope.runId);
        expect(current.envelope.nonce).not.toBe(old.envelope.nonce);
        current.send({ type: "ready" });
        current.send({ type: "ready" });
        expect(current.post.mock.calls).toEqual([[{ ...current.envelope, type: "run", snapshot }]]);
        current.send({ type: "state", state: "running" });
        await latest;
        expect(service.backend).toBeUndefined();
        const stop = service.stopAsync();
        current.send({ type: "disposed" });
        await stop;
    });

    it("stops a running frame once and ignores telemetry while waiting for disposal", async () => {
        const { service, container } = Setup();
        const start = service.runAsync({ ...Snapshot, runtime: "babylon-esm", backend: "webgpu" });
        await Promise.resolve();
        const frame = GetFrame(container);
        expect(service.backend).toBeUndefined();
        expect(frame.element.getAttribute("sandbox")).toBe("allow-scripts allow-pointer-lock");
        frame.send({ type: "ready" }, { origin: location.origin });
        expect(frame.post).not.toHaveBeenCalled();
        frame.send({ type: "ready" });
        frame.send({ type: "state", state: "running", backend: "webgl2" });
        await start;
        expect(service.backend).toBe("webgl2");
        await service.setInspectorVisibleAsync(true);
        expect(frame.post).toHaveBeenLastCalledWith({ ...frame.envelope, type: "setInspectorVisible", visible: true });

        frame.send({ type: "stats", fps: 60 });
        expect(service.fps).toBe(60);
        const stop = service.stopAsync();
        const stopAgain = service.stopAsync();
        frame.send({ type: "state", state: "running", backend: "webgpu" });
        frame.send({ type: "stats", fps: 30 });
        expect(service.state).toBe("stopped");
        expect(service.fps).toBeUndefined();
        expect(service.backend).toBeUndefined();
        expect(frame.post.mock.calls.filter(([message]) => message.type === "stop")).toHaveLength(1);
        frame.send({ type: "disposed" });
        await Promise.all([stop, stopAgain]);
        expect(frame.element.isConnected).toBe(false);
    });

    it("cancels a pending start on detach without letting an old detach unmount a later attachment", async () => {
        const { service, container, detach } = Setup();
        const initialStart = service.runAsync(Snapshot);
        detach();
        await initialStart;
        expect(container.querySelector("iframe")).toBeNull();
        expect(service.state).toBe("stopped");

        const nextContainer = CreateContainer();
        const detachNext = service.attach(nextContainer);
        const start = service.runAsync(Snapshot);
        await Promise.resolve();
        const frame = GetFrame(nextContainer);
        detach();
        expect(service.state).toBe("preparing");
        detachNext();
        await start;
        expect(service.state).toBe("stopped");
        expect(frame.post).not.toHaveBeenCalled();
        await service.stopAsync();
        expect(nextContainer.querySelector("iframe")).toBeNull();
    });

    it.each(["runner error", "post failure", "timeout"])("removes the frame after a disposal %s", async (failure) => {
        if (failure === "timeout") {
            const setTimeout = globalThis.setTimeout;
            vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: TimerHandler, timeout?: number, ...args: unknown[]) => {
                if (timeout === 1_000) {
                    queueMicrotask(() => (callback as (...callbackArgs: unknown[]) => void)(...args));
                    return 1;
                }
                return setTimeout(callback, timeout, ...args);
            }) as typeof globalThis.setTimeout);
        }
        const { service, container } = Setup();
        const start = service.runAsync(Snapshot);
        await Promise.resolve();
        const frame = GetFrame(container);
        frame.send({ type: "ready" });
        frame.send({ type: "state", state: "running" });
        await start;

        if (failure === "post failure") {
            frame.post.mockImplementationOnce(() => {
                throw new Error("Failed to post stop");
            });
        }
        const stop = service.stopAsync();
        if (failure === "runner error") {
            frame.send({ type: "error", error: { phase: "dispose", message: "Failed to clean up" } });
        }
        await stop;

        expect(frame.element.isConnected).toBe(false);
        expect(service.state).toBe("stopped");
        expect(service.errors).toEqual([{ phase: "dispose", message: expect.stringMatching(/Failed|acknowledge/) }]);
    });

    it("does not deliver stale or unauthenticated messages to the current run", async () => {
        const { service, container } = Setup();
        const initial = service.runAsync(Snapshot);
        await Promise.resolve();
        const old = GetFrame(container);
        const start = service.runAsync(Snapshot);
        old.send({ type: "disposed" });
        await initial;
        await vi.waitFor(() => expect(container.querySelector("iframe")).not.toBe(old.element));
        const frame = GetFrame(container);

        frame.send({ type: "ready" }, { data: { ...old.envelope, type: "ready" } });
        frame.send({ type: "ready" }, { origin: "https://wrong.invalid" });
        frame.send({ type: "ready" }, { source: window });
        expect(frame.post).not.toHaveBeenCalled();

        frame.send({ type: "ready" });
        frame.send({ type: "state", state: "running" });
        await start;
        old.send({ type: "state", state: "failed" });
        old.send({ type: "console", level: "log", text: "stale" });
        frame.send({ type: "stats", fps: 60 }, { data: { ...old.envelope, type: "stats", fps: 60 } });
        expect(service.state).toBe("running");
        expect(service.console).toEqual([]);
        expect(service.fps).toBeUndefined();

        const error = { phase: "runtime", message: "Current error", file: "index.js", line: 2 } as const;
        frame.send({ type: "error", error });
        frame.send({ type: "stats", fps: 45 });
        frame.send({ type: "console", level: "warn", text: "Current log" });
        expect(service.errors).toEqual([error]);
        expect(service.fps).toBe(45);
        expect(service.console).toEqual([{ id: expect.any(Number), timestamp: expect.any(Number), level: "warn", text: "Current log" }]);
        service.clearConsole();
        expect(service.console).toEqual([]);

        const stop = service.stopAsync();
        frame.send({ type: "disposed" });
        await stop;
    });

    it.each(["error", "timeout"])("removes the frame after a startup %s", async (failure) => {
        vi.useFakeTimers();
        const { service, container } = Setup();
        const start = service.runAsync(Snapshot);
        await Promise.resolve();
        const frame = GetFrame(container);
        if (failure === "error") {
            frame.send({ type: "error", error: { phase: "load", message: "Could not clear storage" } });
            frame.send({ type: "disposed" });
        }
        await vi.runAllTimersAsync();
        await start;

        expect(service.state).toBe("failed");
        expect(service.errors[0]).toEqual({ phase: "load", message: expect.stringMatching(/timed out|clear storage/) });
        expect(frame.post).not.toHaveBeenCalled();
        expect(frame.element.isConnected).toBe(false);
    });

    it("reports an authenticated protocol mismatch without sending the snapshot", async () => {
        const { service, container } = Setup();
        const start = service.runAsync(Snapshot);
        await Promise.resolve();
        const frame = GetFrame(container);
        const protocol = RunnerProtocolVersion + 1;
        const ready = { ...frame.envelope, type: "ready", protocol };
        frame.send({ type: "ready" }, { data: { ...ready, nonce: "wrong" } });
        frame.send({ type: "ready" }, { data: ready, origin: "https://wrong.invalid" });
        frame.send({ type: "ready" }, { data: ready, source: window });
        expect(service.state).toBe("preparing");

        frame.send({ type: "ready" }, { data: ready });
        await start;
        expect(service.state).toBe("failed");
        expect(service.errors).toEqual([{ phase: "load", message: expect.stringContaining(`expected ${RunnerProtocolVersion}, received ${protocol}`) }]);
        expect(frame.post).not.toHaveBeenCalled();
        expect(frame.element.isConnected).toBe(false);
    });

    it("rejects a portless readiness message from the previous protocol without waiting for startup timeout", async () => {
        const { service, container } = Setup();
        const start = service.runAsync(Snapshot);
        await Promise.resolve();
        const frame = GetFrame(container);
        frame.send({ type: "ready" }, { data: { ...frame.envelope, protocol: RunnerProtocolVersion - 1, type: "ready" }, ports: [] });
        await start;

        expect(service.state).toBe("failed");
        expect(service.errors).toEqual([{ phase: "load", message: expect.stringContaining(`expected ${RunnerProtocolVersion}, received ${RunnerProtocolVersion - 1}`) }]);
        expect(frame.post).not.toHaveBeenCalled();
        expect(frame.element.isConnected).toBe(false);
    });

    it("keeps the newest console entries and retires a run that reports failure", async () => {
        const { service, container } = Setup();
        const consoleChanged = vi.fn();
        service.onConsoleChanged.add(consoleChanged);
        const start = service.runAsync(Snapshot);
        await Promise.resolve();
        consoleChanged.mockClear();
        const frame = GetFrame(container);
        frame.send({ type: "ready" });
        for (let i = 0; i < 201; i++) {
            frame.send({ type: "console", level: "log", text: String(i) });
            frame.send({ type: "error", error: { phase: "runtime", message: String(i) } });
        }
        expect(service.console).toHaveLength(200);
        expect(service.console[0].text).toBe("1");
        expect(service.console.at(-1)?.text).toBe("200");
        expect(service.errors).toHaveLength(200);
        expect(service.errors[0].message).toBe("1");
        expect(service.errors.at(-1)?.message).toBe("200");
        expect(consoleChanged).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(consoleChanged).toHaveBeenCalledOnce();

        const error = { phase: "scene", message: "Scene creation failed" } as const;
        frame.send({ type: "error", error });
        frame.send({ type: "state", state: "failed" });
        await start;
        expect(frame.post).toHaveBeenLastCalledWith({ ...frame.envelope, type: "stop" });
        frame.send({ type: "disposed" });
        await service.stopAsync();
        expect(frame.element.isConnected).toBe(false);
        expect(service.state).toBe("failed");
        expect(service.errors).toHaveLength(200);
        expect(service.errors.at(-1)).toEqual(error);
    });

    it("resolves a scheme-relative cross-origin runner URL while keeping the frame opaque", async () => {
        const container = CreateContainer();
        const runnerOrigin = `${location.protocol}//runner.invalid`;
        const service = new RunService("//runner.invalid/runner.html?preview=1");
        service.attach(container);
        const start = service.runAsync(Snapshot);
        await Promise.resolve();
        const frame = GetFrame(container);

        expect(runnerOrigin).not.toBe(location.origin);
        expect(new URL(frame.element.src).origin).toBe(runnerOrigin);
        expect(frame.element.getAttribute("sandbox")).toBe("allow-scripts allow-pointer-lock");
        frame.send({ type: "ready" }, { origin: runnerOrigin });
        expect(frame.post).not.toHaveBeenCalled();
        frame.send({ type: "ready" });
        frame.send({ type: "state", state: "running" });
        await start;
        const stop = service.stopAsync();
        frame.send({ type: "disposed" });
        await stop;
    });
});
