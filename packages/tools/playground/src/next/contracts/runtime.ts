import { type BackendPreference, type EffectiveBackend, type RuntimeProfile } from "./document";

/**
 * Runtime adapter contract, implemented inside the runner frame. Owned by stream B; adapters are
 * implemented by streams G (Babylon.js ESM), I (classic), and J (generic ESM module).
 *
 * The contract covers the lifecycle only. It deliberately has no shared scene API, because
 * Babylon.js, generic ESM modules, and (later) Babylon Lite expose different object models.
 */

/** What a runtime can do in the current browser. */
export interface IRuntimeCapabilities {
    /** Backends that are available right now (feature-detected, not just declared). Empty when the runtime does not own rendering. */
    backends: EffectiveBackend[];
    /** Whether an Inspector can be shown for this runtime. */
    inspector: boolean;
}

/** Inputs for one run. */
export interface IRuntimeRunContext {
    /** Canvas owned by the runner frame. */
    canvas: HTMLCanvasElement;
    /** Namespace object of the already-imported entry module. */
    entryModule: Record<string, unknown>;
    /** Requested backend; adapters fall back only within the same runtime and report it. */
    backend: BackendPreference;
    /** Aborted when the run is superseded or stopped. Adapters must stop work and clean up. */
    signal: AbortSignal;
}

/**
 * A live run, returned when the adapter starts successfully. For runtimes that own rendering, that is
 * when the first frame is ready; for `esm-module`, when the entry finishes initializing, whether or not
 * it renders. The runner reports the `running` state at this point.
 */
export interface IRuntimeRunHandle {
    /**
     * Backend actually in use, after any fallback (for example WebGPU requested, WebGL2 used).
     * `undefined` when the runtime does not own rendering, as for `esm-module` entries.
     */
    readonly backend: EffectiveBackend | undefined;
    /** Current frames per second, when known. */
    getFps(): number | undefined;
    /** Re-read the canvas size. */
    resize(): void;
    /** Show or hide the Inspector inside the runner frame. Optional per runtime. */
    setInspectorVisible?(visible: boolean): Promise<void>;
    /** Stop rendering and release all resources. Must be idempotent. */
    dispose(): Promise<void>;
}

/** One runtime adapter. */
export interface IRuntimeAdapter {
    /** Profile this adapter executes. */
    readonly profile: RuntimeProfile;
    /** Feature-detects what is available in this browser. */
    getCapabilitiesAsync(): Promise<IRuntimeCapabilities>;
    /** Starts a run. Rejects with an error describing the failed phase. */
    runAsync(context: IRuntimeRunContext): Promise<IRuntimeRunHandle>;
}

/**
 * Entry contract for the `esm-module` profile: the entry module's default export.
 * It receives the canvas and returns a cleanup function (or nothing).
 */
export type EsmModuleEntry = (context: { canvas: HTMLCanvasElement; signal: AbortSignal }) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
