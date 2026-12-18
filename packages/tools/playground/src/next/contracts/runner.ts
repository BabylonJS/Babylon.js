import { type BackendPreference, type EffectiveBackend, type IFrameworkPin, type IResolutionSnapshot, type RuntimeProfile } from "./document";

/**
 * Host <-> runner bridge protocol. Owned by stream B.
 *
 * The runner is a disposable frame on a separate, uncredentialed origin. Every message carries the
 * channel, protocol version, run ID, and the per-run nonce issued by the host. Each side must
 * validate the message origin, the source window, and those fields before acting, and must ignore
 * messages for superseded runs.
 */

/** Bridge protocol version. Increment on any breaking message change. */
export const RunnerProtocolVersion = 2;

/** Channel tag on every bridge message. */
export const RunnerChannel = "babylon-playground-runner";

/** Lifecycle state of a run, as reported to the host UI. */
export type RunState = "idle" | "preparing" | "running" | "stopped" | "failed";

/** Phase in which an error occurred. */
export type RunErrorPhase = "compile" | "resolve" | "load" | "engine" | "scene" | "runtime" | "dispose";

/** A run error mapped back to authored source where possible. */
export interface IRunError {
    /** Error message. */
    message: string;
    /** Phase where the error happened. */
    phase: RunErrorPhase;
    /** Authored file path, when source maps allow mapping. */
    file?: string;
    /** 1-based line in the authored file. */
    line?: number;
    /** 1-based column in the authored file. */
    column?: number;
    /** Stack trace, already mapped to authored sources where possible. */
    stack?: string;
}

/** Everything the runner needs for one run. Serializable; contains no host objects. */
export interface IExecutionSnapshot {
    /** Runtime profile to execute. */
    runtime: RuntimeProfile;
    /** Requested backend. */
    backend: BackendPreference;
    /** Framework build. */
    framework: IFrameworkPin;
    /** Entry module path (key into {@link modules}). */
    entry: string;
    /** Compiled JavaScript modules keyed by authored path. */
    modules: Record<string, string>;
    /** Source maps keyed by authored path, when available. */
    sourceMaps?: Record<string, string>;
    /** Import map applied in the runner (specifier to URL). */
    importMap: Record<string, string>;
    /** Exact dependency versions this snapshot resolved to. Saved with the document to pin shares. */
    resolution: IResolutionSnapshot;
    /** Whether module imports can bypass the resolver's dependency list. */
    hasUnverifiedImports?: boolean;
    /** Base URL for relative assets. */
    assetBase?: string;
}

/** Console severity forwarded from the runner. */
export type ConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

/** Fields present on every bridge message. */
export interface IRunnerEnvelope {
    /** Always {@link RunnerChannel}. */
    channel: typeof RunnerChannel;
    /** Always {@link RunnerProtocolVersion}. */
    protocol: typeof RunnerProtocolVersion;
    /** Run this message belongs to. */
    runId: string;
    /** Per-run secret issued by the host. */
    nonce: string;
}

/** Messages from the host to the runner. */
export type HostToRunnerMessage = IRunnerEnvelope &
    ({ type: "run"; snapshot: IExecutionSnapshot } | { type: "stop" } | { type: "resize" } | { type: "setInspectorVisible"; visible: boolean });

/**
 * Messages from the runner to the host. Payloads are bounded by the runner before sending.
 * The `running` state is sent once the adapter starts successfully (see {@link IRuntimeRunHandle}): for
 * runtimes that own rendering, when the first frame is ready; for `esm-module`, when the entry finishes
 * initializing, whether or not it renders. Its `backend` is the effective backend after any fallback,
 * omitted when the runtime does not own rendering.
 */
export type RunnerToHostMessage = IRunnerEnvelope &
    (
        | { type: "ready" }
        | { type: "state"; state: Exclude<RunState, "running"> }
        | { type: "state"; state: "running"; backend?: EffectiveBackend }
        | { type: "console"; level: ConsoleLevel; text: string }
        | { type: "error"; error: IRunError }
        | { type: "stats"; fps: number }
        | { type: "disposed" }
    );
