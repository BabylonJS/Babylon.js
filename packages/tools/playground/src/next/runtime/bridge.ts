import {
    type ConsoleLevel,
    type HostToRunnerMessage,
    type IExecutionSnapshot,
    type IRunError,
    type IRunnerEnvelope,
    type RunnerToHostMessage,
    RunnerChannel,
    RunnerProtocolVersion,
} from "../contracts/runner";
import { type BackendPreference, type EffectiveBackend, type IFrameworkPin, type IResolutionSnapshot, type IResolvedDependency } from "../contracts/document";

/** Maximum console text accepted by either side of the runner bridge. */
export const RunnerConsoleTextLimit = 16_384;

/** Maximum length of each error diagnostic string on the bridge. */
export const RunnerErrorTextLimit = 16_384;

/** Per-run values that authenticate bridge messages. */
export type RunnerBridgeContext = Pick<IRunnerEnvelope, "runId" | "nonce">;

type RunnerMessagePayload<MessageT> = MessageT extends IRunnerEnvelope ? Omit<MessageT, keyof IRunnerEnvelope> : never;

/** Values encoded in the runner URL fragment before its script starts. */
export interface IRunnerBootstrap extends RunnerBridgeContext {
    /** Origin allowed to send commands to the runner. */
    hostOrigin: string;
}

/** A disposable, typed side of the runner bridge. */
export interface IRunnerBridge<OutgoingT> {
    /** Sends a message with the authenticated envelope added. */
    post(message: RunnerMessagePayload<OutgoingT>): void;
    /** Stops receiving messages. */
    dispose(): void;
}

const RuntimeProfiles = new Set(["babylon-esm", "classic", "esm-module"]);
const EffectiveBackends = new Set<EffectiveBackend>(["webgl1", "webgl2", "webgpu"]);
const BackendPreferences = new Set<BackendPreference>(["auto", ...EffectiveBackends]);
const FrameworkChannels = new Set(["stable", "preview", "snapshot", "local"]);
const ConsoleLevels = new Set<ConsoleLevel>(["log", "info", "warn", "error", "debug"]);
const RunStates = new Set(["idle", "preparing", "running", "stopped", "failed"]);
const RunErrorPhases = new Set(["compile", "resolve", "load", "engine", "scene", "runtime", "dispose"]);

function IsRecord(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function IsStringRecord(value: unknown): value is Record<string, string> {
    return IsRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function IsFrameworkPin(value: unknown): value is IFrameworkPin {
    return (
        IsRecord(value) &&
        FrameworkChannels.has(value.channel as string) &&
        (value.version === undefined || typeof value.version === "string") &&
        (value.snapshot === undefined || typeof value.snapshot === "string")
    );
}

function IsResolvedDependency(value: unknown): value is IResolvedDependency {
    return (
        IsRecord(value) &&
        typeof value.specifier === "string" &&
        (value.version === undefined || typeof value.version === "string") &&
        typeof value.url === "string" &&
        typeof value.immutable === "boolean"
    );
}

function IsResolutionSnapshot(value: unknown): value is IResolutionSnapshot {
    return (
        IsRecord(value) &&
        Number.isInteger(value.policyVersion) &&
        (value.policyVersion as number) >= 0 &&
        IsRecord(value.dependencies) &&
        Object.values(value.dependencies).every(IsResolvedDependency)
    );
}

function MatchesRun(value: unknown, context: RunnerBridgeContext): value is Record<string, unknown> {
    return IsRecord(value) && value.channel === RunnerChannel && value.runId === context.runId && value.nonce === context.nonce;
}

function HasEnvelope(value: unknown, context: RunnerBridgeContext): value is IRunnerEnvelope & Record<string, unknown> {
    return MatchesRun(value, context) && value.protocol === RunnerProtocolVersion;
}

function IsExecutionSnapshot(value: unknown): value is IExecutionSnapshot {
    if (!IsRecord(value) || !RuntimeProfiles.has(value.runtime as string) || !BackendPreferences.has(value.backend as BackendPreference)) {
        return false;
    }

    return (
        IsFrameworkPin(value.framework) &&
        typeof value.entry === "string" &&
        IsStringRecord(value.modules) &&
        Object.prototype.hasOwnProperty.call(value.modules, value.entry) &&
        IsStringRecord(value.importMap) &&
        IsResolutionSnapshot(value.resolution) &&
        (value.sourceMaps === undefined || IsStringRecord(value.sourceMaps)) &&
        (value.assetBase === undefined || typeof value.assetBase === "string")
    );
}

/**
 * Validates the known fields of a structured runner error.
 * @param value Error from an adapter or runner message.
 * @returns Whether the value satisfies the runner error contract.
 */
export function IsRunError(value: unknown): value is IRunError {
    return (
        IsRecord(value) &&
        typeof value.message === "string" &&
        RunErrorPhases.has(value.phase as string) &&
        (value.file === undefined || typeof value.file === "string") &&
        (value.line === undefined || (Number.isInteger(value.line) && (value.line as number) > 0)) &&
        (value.column === undefined || (Number.isInteger(value.column) && (value.column as number) > 0)) &&
        (value.stack === undefined || typeof value.stack === "string")
    );
}

function HasBoundedErrorText(error: IRunError): boolean {
    return (
        error.message.length <= RunnerErrorTextLimit &&
        (error.file === undefined || error.file.length <= RunnerErrorTextLimit) &&
        (error.stack === undefined || error.stack.length <= RunnerErrorTextLimit)
    );
}

/**
 * Tests an untrusted value against the host-to-runner protocol and active run.
 * @param value Untrusted message payload.
 * @param context Active run credentials.
 * @returns Whether the value is an authenticated host message.
 */
export function IsHostToRunnerMessage(value: unknown, context: RunnerBridgeContext): value is HostToRunnerMessage {
    if (!HasEnvelope(value, context) || typeof value.type !== "string") {
        return false;
    }

    switch (value.type) {
        case "run":
            return IsExecutionSnapshot(value.snapshot);
        case "stop":
        case "resize":
            return true;
        case "setInspectorVisible":
            return typeof value.visible === "boolean";
        default:
            return false;
    }
}

/**
 * Tests an untrusted value against the runner-to-host protocol and active run.
 * @param value Untrusted message payload.
 * @param context Active run credentials.
 * @returns Whether the value is an authenticated runner message.
 */
export function IsRunnerToHostMessage(value: unknown, context: RunnerBridgeContext): value is RunnerToHostMessage {
    if (!HasEnvelope(value, context) || typeof value.type !== "string") {
        return false;
    }

    switch (value.type) {
        case "ready":
        case "disposed":
            return true;
        case "state":
            return RunStates.has(value.state as string) && (value.backend === undefined || (value.state === "running" && EffectiveBackends.has(value.backend as EffectiveBackend)));
        case "console":
            return ConsoleLevels.has(value.level as ConsoleLevel) && typeof value.text === "string" && value.text.length <= RunnerConsoleTextLimit;
        case "error":
            return IsRunError(value.error) && HasBoundedErrorText(value.error);
        case "stats":
            return typeof value.fps === "number" && Number.isFinite(value.fps) && value.fps >= 0;
        default:
            return false;
    }
}

/**
 * Truncates console text before it crosses the runner boundary.
 * @param text Console text to bound.
 * @returns Text that fits within the bridge limit.
 */
export function BoundRunnerConsoleText(text: string): string {
    return BoundText(text, RunnerConsoleTextLimit);
}

function BoundText(text: string, limit: number): string {
    if (text.length <= limit) {
        return text;
    }
    return `${text.slice(0, limit - 1)}…`;
}

function BoundRunnerError({ phase, message, stack, file, line, column }: IRunError): IRunError {
    return {
        phase,
        message: BoundText(message, RunnerErrorTextLimit),
        ...(stack !== undefined && { stack: BoundText(stack, RunnerErrorTextLimit) }),
        ...(file !== undefined && { file: BoundText(file, RunnerErrorTextLimit) }),
        ...(line !== undefined && { line }),
        ...(column !== undefined && { column }),
    };
}

function ProjectRunnerMessage(message: RunnerToHostMessage): RunnerToHostMessage {
    const { channel, protocol, runId, nonce, type } = message;
    const envelope = { channel, protocol, runId, nonce };
    switch (type) {
        case "ready":
        case "disposed":
            return { ...envelope, type };
        case "state": {
            const { state } = message;
            if (state === "running" && message.backend !== undefined) {
                return { ...envelope, type, state, backend: message.backend };
            }
            return { ...envelope, type, state };
        }
        case "console":
            return { ...envelope, type, level: message.level, text: message.text };
        case "error":
            return { ...envelope, type, error: BoundRunnerError(message.error) };
        case "stats":
            return { ...envelope, type, fps: message.fps };
    }
}

/**
 * Parses and validates the runner's fragment-only bootstrap values.
 * @param hash Runner URL fragment.
 * @returns Validated bootstrap values, or undefined for a malformed fragment.
 */
export function ParseRunnerBootstrap(hash: string): IRunnerBootstrap | undefined {
    const parameters = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
    const hostOrigin = parameters.get("hostOrigin");
    const runId = parameters.get("runId");
    const nonce = parameters.get("nonce");

    if (!hostOrigin || !runId || !nonce || runId.length > 128 || nonce.length > 256) {
        return undefined;
    }

    try {
        const origin = new URL(hostOrigin).origin;
        if (origin !== hostOrigin || !["http:", "https:"].includes(new URL(hostOrigin).protocol)) {
            return undefined;
        }
    } catch {
        return undefined;
    }

    return { hostOrigin, runId, nonce };
}

function AddEnvelope(message: object, context: RunnerBridgeContext) {
    return {
        ...message,
        channel: RunnerChannel,
        protocol: RunnerProtocolVersion,
        runId: context.runId,
        nonce: context.nonce,
    };
}

/**
 * Creates the editor-side bridge for one runner frame.
 * @param options Active runner window, origin, credentials, and message callback.
 * @returns The authenticated editor-side bridge.
 */
export function CreateHostRunnerBridge(
    options: RunnerBridgeContext & {
        eventWindow: Window;
        runnerWindow: Window;
        runnerOrigin: string;
        onMessage: (message: RunnerToHostMessage) => void;
        onProtocolMismatch?: (version: number) => void;
    }
): IRunnerBridge<HostToRunnerMessage> {
    const context = { runId: options.runId, nonce: options.nonce };
    let commandPort: MessagePort | undefined;
    const listener = (event: MessageEvent<unknown>) => {
        if (event.origin !== options.runnerOrigin || event.source !== options.runnerWindow) {
            return;
        }
        const message = event.data;
        if (IsRunnerToHostMessage(message, context)) {
            if (message.type === "ready") {
                const [port] = event.ports ?? [];
                if (!port) {
                    return;
                }
                if (commandPort) {
                    port.close();
                    return;
                }
                commandPort = port;
                commandPort.start();
            }
            options.onMessage(ProjectRunnerMessage(message));
        } else if (options.onProtocolMismatch && MatchesRun(message, context) && message.type === "ready") {
            const version = message.protocol;
            if (typeof version === "number" && Number.isSafeInteger(version) && version > 0 && version !== RunnerProtocolVersion) {
                options.onProtocolMismatch(version);
            }
        }
    };

    options.eventWindow.addEventListener("message", listener);
    return {
        post: (message) => {
            if (!commandPort) {
                throw new Error("The Playground runner command channel is not ready.");
            }
            commandPort.postMessage(AddEnvelope(message, context));
        },
        dispose: () => {
            options.eventWindow.removeEventListener("message", listener);
            commandPort?.close();
        },
    };
}

/**
 * Creates the isolated-frame side of the bridge for one host window.
 * @param options Host window, origin, credentials, and message callback.
 * @returns The authenticated runner-side bridge.
 */
export function CreateRunnerHostBridge(
    options: RunnerBridgeContext & {
        eventWindow: Window;
        hostWindow: Window;
        hostOrigin: string;
        onMessage: (message: HostToRunnerMessage) => void;
    }
): IRunnerBridge<RunnerToHostMessage> {
    const context = { runId: options.runId, nonce: options.nonce };
    const channel = new MessageChannel();
    channel.port1.addEventListener("message", (event: MessageEvent<unknown>) => {
        if (IsHostToRunnerMessage(event.data, context)) {
            options.onMessage(event.data);
        }
    });
    channel.port1.start();
    let connected = false;

    const post = (message: RunnerMessagePayload<RunnerToHostMessage>) => {
        const envelope = AddEnvelope(message, context);
        if (message.type === "ready") {
            if (connected) {
                return;
            }
            connected = true;
            options.hostWindow.postMessage(envelope, options.hostOrigin, [channel.port2]);
        } else {
            options.hostWindow.postMessage(envelope, options.hostOrigin);
        }
    };

    return {
        post: (message) => {
            if (message.type === "console" && message.text.length > RunnerConsoleTextLimit) {
                post({ ...message, text: BoundRunnerConsoleText(message.text) });
            } else if (message.type === "error") {
                post({ type: "error", error: BoundRunnerError(message.error) });
            } else {
                post(message);
            }
        },
        dispose: () => {
            channel.port1.close();
            channel.port2.close();
        },
    };
}
