import { describe, expect, it, vi } from "vitest";

import {
    BoundRunnerConsoleText,
    CreateHostRunnerBridge,
    CreateRunnerHostBridge,
    IsHostToRunnerMessage,
    IsRunnerToHostMessage,
    ParseRunnerBootstrap,
    RunnerConsoleTextLimit,
    type RunnerBridgeContext,
} from "../../src/next/runtime/bridge";
import { RunnerChannel, RunnerProtocolVersion } from "../../src/next/contracts/runner";

const Context: RunnerBridgeContext = { runId: "run-1", nonce: "nonce-1" };
const Envelope = { channel: RunnerChannel, protocol: RunnerProtocolVersion, ...Context } as const;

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
        expect(IsHostToRunnerMessage({ ...Envelope, protocol: 2, type: "stop" }, Context)).toBe(false);
        expect(IsHostToRunnerMessage({ ...Envelope, channel: "other", type: "stop" }, Context)).toBe(false);
        expect(IsHostToRunnerMessage({ ...Envelope, type: "setInspectorVisible", visible: "yes" }, Context)).toBe(false);
        expect(
            IsHostToRunnerMessage(
                {
                    ...Envelope,
                    type: "run",
                    snapshot: {
                        runtime: "babylon-esm",
                        backend: "webgl1",
                        framework: { channel: "snapshot", snapshot: "refs/pull/1/merge" },
                        entry: "index.js",
                        modules: { "index.js": "export {}" },
                        importMap: {},
                        resolution: { policyVersion: 1, dependencies: {} },
                    },
                },
                Context
            )
        ).toBe(true);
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
        const runnerWindow = { postMessage: vi.fn() } as unknown as Window;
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

        eventWindow.dispatch({ data: message, origin: "null", source: runnerWindow });
        expect(onMessage).toHaveBeenCalledOnce();

        bridge.post({ type: "stop" });
        expect(runnerWindow.postMessage).toHaveBeenCalledWith({ ...Envelope, type: "stop" }, "*");
    });

    it("checks the host origin and source inside the runner", () => {
        const eventWindow = CreateMessageWindow();
        const hostWindow = { postMessage: vi.fn() } as unknown as Window;
        const onMessage = vi.fn();
        const bridge = CreateRunnerHostBridge({
            ...Context,
            eventWindow: eventWindow.window,
            hostWindow,
            hostOrigin: "https://playground.babylonjs.com",
            onMessage,
        });
        const message = { ...Envelope, type: "resize" } as const;

        eventWindow.dispatch({ data: message, origin: "https://attacker.invalid", source: hostWindow });
        eventWindow.dispatch({ data: message, origin: "https://playground.babylonjs.com", source: {} as MessageEventSource });
        expect(onMessage).not.toHaveBeenCalled();

        eventWindow.dispatch({ data: message, origin: "https://playground.babylonjs.com", source: hostWindow });
        expect(onMessage).toHaveBeenCalledOnce();

        bridge.post({ type: "console", level: "info", text: "ready" });
        expect(hostWindow.postMessage).toHaveBeenCalledWith({ ...Envelope, type: "console", level: "info", text: "ready" }, "https://playground.babylonjs.com");

        bridge.post({ type: "console", level: "warn", text: "x".repeat(RunnerConsoleTextLimit + 1) });
        expect(hostWindow.postMessage).toHaveBeenLastCalledWith(
            { ...Envelope, type: "console", level: "warn", text: `${"x".repeat(RunnerConsoleTextLimit - 1)}…` },
            "https://playground.babylonjs.com"
        );
    });
});
