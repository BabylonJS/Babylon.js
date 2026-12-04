import { describe, expect, it, vi } from "vitest";

import {
    BoundRunnerConsoleText,
    CreateHostRunnerBridge,
    CreateRunnerHostBridge,
    IsHostToRunnerMessage,
    IsRunnerToHostMessage,
    ParseRunnerBootstrap,
    RunnerConsoleTextLimit,
    RunnerErrorTextLimit,
    type RunnerBridgeContext,
} from "../../src/next/runtime/bridge";
import { type IExecutionSnapshot, RunnerChannel, RunnerProtocolVersion, type RunnerToHostMessage } from "../../src/next/contracts/runner";

const Context: RunnerBridgeContext = { runId: "run-1", nonce: "nonce-1" };
const Envelope = { channel: RunnerChannel, protocol: RunnerProtocolVersion, ...Context } as const;
const Snapshot: IExecutionSnapshot = {
    runtime: "babylon-esm",
    backend: "webgl1",
    framework: { channel: "snapshot", snapshot: "refs/pull/1/merge" },
    entry: "index.js",
    modules: { "index.js": "export {}" },
    importMap: {},
    resolution: { policyVersion: 1, dependencies: {} },
};

function CreateMessageWindow() {
    let listener: ((event: MessageEvent<unknown>) => void) | undefined;
    return {
        window: {
            addEventListener: vi.fn((_type: string, callback: (event: MessageEvent<unknown>) => void) => {
                listener = callback;
            }),
            removeEventListener: vi.fn(),
        } as unknown as Window,
        dispatch: (event: Partial<MessageEvent<unknown>>) => listener?.(event as MessageEvent<unknown>),
    };
}

describe("next runner bridge validation", () => {
    it("accepts only messages authenticated for the active run", () => {
        expect(IsHostToRunnerMessage({ ...Envelope, type: "stop" }, Context)).toBe(true);
        expect(IsHostToRunnerMessage({ ...Envelope, nonce: "other", type: "stop" }, Context)).toBe(false);
        expect(IsHostToRunnerMessage({ ...Envelope, runId: "stale", type: "stop" }, Context)).toBe(false);
        expect(IsHostToRunnerMessage({ ...Envelope, protocol: RunnerProtocolVersion + 1, type: "stop" }, Context)).toBe(false);
        expect(IsHostToRunnerMessage({ ...Envelope, channel: "other", type: "stop" }, Context)).toBe(false);
        expect(IsHostToRunnerMessage({ ...Envelope, type: "setInspectorVisible", visible: "yes" }, Context)).toBe(false);
    });

    it("requires the entry to be an own compiled module", () => {
        expect(IsHostToRunnerMessage({ ...Envelope, type: "run", snapshot: Snapshot }, Context)).toBe(true);
        for (const entry of ["missing.js", "toString"]) {
            expect(IsHostToRunnerMessage({ ...Envelope, type: "run", snapshot: { ...Snapshot, entry } }, Context)).toBe(false);
        }
    });

    it("allows plain dictionaries but rejects structured-cloned collections and dates", () => {
        const importMap: Record<string, string> = Object.create(null);
        importMap["fixture"] = "https://example.invalid/fixture.js";
        const isRun = (snapshot: object) => IsHostToRunnerMessage({ ...Envelope, type: "run", snapshot }, Context);
        expect(isRun({ ...Snapshot, importMap })).toBe(true);
        expect(isRun(structuredClone({ ...Snapshot, importMap: new Map([["fixture", 123]]) }))).toBe(false);
        expect(isRun(structuredClone({ ...Snapshot, sourceMaps: new Date() }))).toBe(false);
        expect(isRun(structuredClone({ ...Snapshot, resolution: { ...Snapshot.resolution, dependencies: new Set() } }))).toBe(false);
    });

    it("accepts only effective backends and only after successful startup", () => {
        expect(IsRunnerToHostMessage({ ...Envelope, type: "state", state: "running" }, Context)).toBe(true);
        expect(IsRunnerToHostMessage({ ...Envelope, type: "state", state: "running", backend: "webgpu" }, Context)).toBe(true);
        expect(IsRunnerToHostMessage({ ...Envelope, type: "state", state: "running", backend: "auto" }, Context)).toBe(false);
        expect(IsRunnerToHostMessage({ ...Envelope, type: "state", state: "running", backend: null }, Context)).toBe(false);
        expect(IsRunnerToHostMessage({ ...Envelope, type: "state", state: "stopped", backend: "webgl2" }, Context)).toBe(false);
    });

    it("validates runner payloads and rejects unbounded console messages", () => {
        expect(IsRunnerToHostMessage({ ...Envelope, type: "stats", fps: Number.NaN }, Context)).toBe(false);
        expect(IsRunnerToHostMessage({ ...Envelope, type: "console", level: "log", text: "x".repeat(RunnerConsoleTextLimit + 1) }, Context)).toBe(false);

        const bounded = BoundRunnerConsoleText("x".repeat(RunnerConsoleTextLimit + 1));
        expect(bounded).toHaveLength(RunnerConsoleTextLimit);
        expect(bounded.endsWith("…")).toBe(true);
    });

    it("accepts error diagnostics at the limit and rejects an oversized field", () => {
        const text = "x".repeat(RunnerErrorTextLimit);
        const error = { phase: "runtime", message: text, stack: text, file: text };
        expect(IsRunnerToHostMessage({ ...Envelope, type: "error", error }, Context)).toBe(true);
        for (const field of ["message", "stack", "file"]) {
            expect(IsRunnerToHostMessage({ ...Envelope, type: "error", error: { ...error, [field]: `${text}x` } }, Context)).toBe(false);
        }
    });

    it("bounds outgoing diagnostics and preserves source coordinates", () => {
        const hostWindow = { postMessage: vi.fn() } as unknown as Window;
        const bridge = CreateRunnerHostBridge({
            ...Context,
            eventWindow: CreateMessageWindow().window,
            hostWindow,
            hostOrigin: "https://playground.babylonjs.com",
            onMessage: vi.fn(),
        });
        const text = "x".repeat(RunnerErrorTextLimit + 1);
        const bounded = `${text.slice(0, RunnerErrorTextLimit - 1)}…`;
        bridge.post({ type: "error", error: { phase: "runtime", message: text, stack: text, file: text, line: 2, column: 3 } });
        expect(hostWindow.postMessage).toHaveBeenCalledWith(
            { ...Envelope, type: "error", error: { phase: "runtime", message: bounded, stack: bounded, file: bounded, line: 2, column: 3 } },
            "https://playground.babylonjs.com"
        );
    });

    it("rejects malformed runner bootstraps", () => {
        expect(ParseRunnerBootstrap("#hostOrigin=https%3A%2F%2Fplayground.babylonjs.com&runId=run-1&nonce=secret")).toEqual({
            hostOrigin: "https://playground.babylonjs.com",
            runId: "run-1",
            nonce: "secret",
        });
        expect(ParseRunnerBootstrap("#hostOrigin=null&runId=run-1&nonce=secret")).toBeUndefined();
        expect(ParseRunnerBootstrap("#hostOrigin=https%3A%2F%2Fplayground.babylonjs.com%2Fpath&runId=run-1&nonce=secret")).toBeUndefined();
        expect(ParseRunnerBootstrap("#hostOrigin=javascript%3Aalert(1)&runId=run-1&nonce=secret")).toBeUndefined();
    });

    it("checks origin and source before delivering a runner message", () => {
        const eventWindow = CreateMessageWindow();
        const runnerWindow = {} as Window;
        const onMessage = vi.fn();
        const bridge = CreateHostRunnerBridge({
            ...Context,
            eventWindow: eventWindow.window,
            runnerWindow,
            runnerOrigin: "null",
            onMessage,
        });
        const message = { ...Envelope, type: "ready" } as const;

        eventWindow.dispatch({ data: message, origin: "https://attacker.invalid", source: runnerWindow });
        eventWindow.dispatch({ data: message, origin: "null", source: {} as MessageEventSource });
        eventWindow.dispatch({ data: { ...message, nonce: "other" }, origin: "null", source: runnerWindow });
        expect(onMessage).not.toHaveBeenCalled();

        const commandPort = { postMessage: vi.fn(), close: vi.fn(), start: vi.fn() } as unknown as MessagePort;
        eventWindow.dispatch({ data: message, origin: "null", source: runnerWindow, ports: [commandPort] });
        expect(onMessage).toHaveBeenCalledOnce();

        bridge.post({ type: "stop" });
        expect(commandPort.postMessage).toHaveBeenCalledWith({ ...Envelope, type: "stop" });

        const replacementPort = { postMessage: vi.fn(), close: vi.fn(), start: vi.fn() } as unknown as MessagePort;
        eventWindow.dispatch({ data: message, origin: "null", source: runnerWindow, ports: [replacementPort] });
        bridge.post({ type: "resize" });
        expect(replacementPort.close).toHaveBeenCalledOnce();
        expect(commandPort.postMessage).toHaveBeenLastCalledWith({ ...Envelope, type: "resize" });
    });

    it("accepts host commands only through the document-owned channel", async () => {
        const hostWindow = { postMessage: vi.fn() } as unknown as Window;
        const onMessage = vi.fn();
        const bridge = CreateRunnerHostBridge({
            ...Context,
            eventWindow: CreateMessageWindow().window,
            hostWindow,
            hostOrigin: "https://playground.babylonjs.com",
            onMessage,
        });
        const message = { ...Envelope, type: "resize" } as const;

        bridge.post({ type: "ready" });
        const port = (hostWindow.postMessage as ReturnType<typeof vi.fn>).mock.calls[0][2][0] as MessagePort;
        port.postMessage(message);
        await vi.waitFor(() => expect(onMessage).toHaveBeenCalledOnce());
        expect(onMessage).toHaveBeenCalledOnce();

        bridge.post({ type: "console", level: "info", text: "ready" });
        expect(hostWindow.postMessage).toHaveBeenCalledWith({ ...Envelope, type: "console", level: "info", text: "ready" }, "https://playground.babylonjs.com");

        bridge.post({ type: "console", level: "warn", text: "x".repeat(RunnerConsoleTextLimit + 1) });
        expect(hostWindow.postMessage).toHaveBeenLastCalledWith(
            { ...Envelope, type: "console", level: "warn", text: `${"x".repeat(RunnerConsoleTextLimit - 1)}…` },
            "https://playground.babylonjs.com"
        );
    });

    it("delivers only validated fields to the host callback", () => {
        const eventWindow = CreateMessageWindow();
        const runnerWindow = { postMessage: vi.fn() } as unknown as Window;
        const onMessage = vi.fn();
        CreateHostRunnerBridge({ ...Context, eventWindow: eventWindow.window, runnerWindow, runnerOrigin: "null", onMessage });

        const messages = [
            { ...Envelope, type: "ready" },
            { ...Envelope, type: "disposed" },
            { ...Envelope, type: "state", state: "running" },
            { ...Envelope, type: "state", state: "running", backend: "webgpu" },
            { ...Envelope, type: "state", state: "stopped" },
            { ...Envelope, type: "console", level: "info", text: "ready" },
            { ...Envelope, type: "stats", fps: 60 },
            { ...Envelope, type: "error", error: { phase: "runtime", message: "Failed" } },
            { ...Envelope, type: "error", error: { phase: "load", message: "Failed", file: "index.js", line: 2, column: 3, stack: "trace" } },
        ] satisfies RunnerToHostMessage[];
        const extra = { unused: new Uint8Array(32) };
        for (const message of messages) {
            const data = message.type === "error" ? { ...message, extra, error: { ...message.error, extra } } : { ...message, extra };
            const ports = message.type === "ready" ? ([{ postMessage: vi.fn(), close: vi.fn(), start: vi.fn() } as unknown as MessagePort] as MessagePort[]) : [];
            eventWindow.dispatch({ data: structuredClone(data), origin: "null", source: runnerWindow, ports });
        }

        expect(onMessage.mock.calls).toStrictEqual(messages.map((message) => [message]));
    });
});
