import { type ConsoleLevel, type IExecutionSnapshot, type IRunError, type RunErrorPhase } from "../../contracts/runner";
import { type IRuntimeAdapter, type IRuntimeRunHandle } from "../../contracts/runtime";
import { BoundRunnerConsoleText, CreateRunnerHostBridge, IsRunError, ParseRunnerBootstrap } from "../bridge";
import { RunnerModules } from "./modules";

const ConsoleLevels: readonly ConsoleLevel[] = ["log", "info", "warn", "error", "debug"];

function ToText(value: unknown): string {
    try {
        return String(value);
    } catch {
        return "[unprintable value]";
    }
}

function ToRunError(phase: RunErrorPhase, error: unknown): IRunError {
    if (IsRunError(error)) {
        return { phase: phase === "dispose" ? phase : error.phase, message: error.message, file: error.file, line: error.line, column: error.column, stack: error.stack };
    }
    if (error instanceof Error) {
        return { phase, message: error.message, stack: error.stack };
    }
    return { phase, message: ToText(error) };
}

async function SettleAsync(operation: Promise<void>): Promise<void> {
    try {
        await operation;
    } catch {
        // The run path reports startup failures; stop only waits for cleanup to settle.
    }
}

/**
 * Starts the runner endpoint. An iframe accepts at most one authenticated run.
 * @param adapters Adapters registered by this runner entry.
 */
export function StartRunner(adapters: readonly IRuntimeAdapter[]): void {
    const bootstrap = ParseRunnerBootstrap(window.location.hash);
    const canvas = document.querySelector("canvas");
    if (!bootstrap || !canvas || window.parent === window) {
        document.body.dataset.runnerState = "invalid-bootstrap";
        return;
    }

    const abort = new AbortController();
    const { signal } = abort;
    const modules = new RunnerModules();
    let startup: Promise<void> | undefined;
    let adapterStartup: Promise<void> | undefined;
    let handle: IRuntimeRunHandle | undefined;
    let handleDisposal: Promise<void> | undefined;
    let restoreConsole: (() => void) | undefined;
    let assetBase: HTMLBaseElement | undefined;
    let statsTimer: ReturnType<typeof setInterval> | undefined;
    let stopping = false;

    const postError = (phase: RunErrorPhase, error: unknown) => {
        if (!signal.aborted) {
            bridge.post({ type: "error", error: ToRunError(phase, error) });
        }
    };
    const onError = (event: ErrorEvent) => postError("runtime", event.error ?? event.message);
    const onRejection = (event: PromiseRejectionEvent) => postError("runtime", event.reason);
    const resize = () => {
        try {
            handle?.resize();
        } catch (error) {
            postError("runtime", error);
        }
    };
    const setInspectorVisibleAsync = async (visible: boolean) => {
        try {
            await handle?.setInspectorVisible?.(visible);
        } catch (error) {
            postError("runtime", error);
        }
    };
    const disposeHandleAsync = async () => {
        if (handle) {
            await (handleDisposal ??= handle.dispose());
        }
    };
    const onPageHide = (event: PageTransitionEvent) => {
        if (!event.persisted) {
            bridge.dispose();
            modules.dispose();
            void stopAsync(false);
        }
    };

    const runAsync = async (snapshot: IExecutionSnapshot) => {
        const adapter = adapters.find(({ profile }) => profile === snapshot.runtime);
        let phase: RunErrorPhase = "load";
        try {
            if (!adapter) {
                throw new Error(`No Playground runner adapter is registered for "${snapshot.runtime}".`);
            }
            // Capture and restore the frame's own console, preserving native output for devtools.
            const runnerConsole = window.console;
            const original = ConsoleLevels.map((level) => [level, runnerConsole[level]] as const);
            restoreConsole = () => {
                for (const [level, method] of original) {
                    runnerConsole[level] = method;
                }
            };
            for (const [level, method] of original) {
                runnerConsole[level] = (...args: unknown[]) => {
                    method.apply(runnerConsole, args);
                    if (!signal.aborted) {
                        const text = args.map((value) => BoundRunnerConsoleText(ToText(value))).join(" ");
                        bridge.post({ type: "console", level, text });
                    }
                };
            }
            window.addEventListener("error", onError);
            window.addEventListener("unhandledrejection", onRejection);
            window.addEventListener("resize", resize);
            assetBase = document.createElement("base");
            assetBase.href = snapshot.assetBase ?? "https://playground.babylonjs.com/";
            document.head.appendChild(assetBase);
            const entryModule = await modules.loadAsync(snapshot, signal);
            signal.throwIfAborted();
            phase = snapshot.runtime === "esm-module" ? "runtime" : "engine";
            const adapterOperation = (async () => {
                const startedHandle = await adapter.runAsync({ canvas, entryModule, backend: snapshot.backend, signal });
                handle = startedHandle;
                if (signal.aborted) {
                    await disposeHandleAsync();
                    return;
                }
                bridge.post({ type: "state", state: "running", ...(handle.backend === undefined ? {} : { backend: handle.backend }) });
                statsTimer = setInterval(() => {
                    try {
                        const fps = handle?.getFps();
                        if (fps !== undefined && Number.isFinite(fps) && fps >= 0) {
                            bridge.post({ type: "stats", fps });
                        }
                    } catch (error) {
                        clearInterval(statsTimer);
                        postError("runtime", error);
                    }
                }, 250);
            })();
            adapterStartup = SettleAsync(adapterOperation);
            await adapterOperation;
        } catch (error) {
            if (!signal.aborted) {
                postError(phase, error);
                bridge.post({ type: "state", state: "failed" });
            }
        }
    };

    const stopAsync = async (acknowledge: boolean) => {
        if (stopping) {
            return;
        }
        stopping = true;
        abort.abort();
        clearInterval(statsTimer);
        window.removeEventListener("error", onError);
        window.removeEventListener("unhandledrejection", onRejection);
        window.removeEventListener("resize", resize);
        window.removeEventListener("pagehide", onPageHide);
        restoreConsole?.();
        let error: IRunError | undefined;
        try {
            await adapterStartup;
            await disposeHandleAsync();
        } catch (reason) {
            error = ToRunError("dispose", reason);
        } finally {
            assetBase?.remove();
            modules.dispose();
        }

        try {
            if (acknowledge) {
                bridge.post(error ? { type: "error", error } : { type: "disposed" });
            }
        } finally {
            bridge.dispose();
        }
    };

    const bridge = CreateRunnerHostBridge({
        ...bootstrap,
        eventWindow: window,
        hostWindow: window.parent,
        onMessage: (message) => {
            if (message.type === "stop") {
                void stopAsync(true);
            } else if (!stopping) {
                switch (message.type) {
                    case "run":
                        startup ??= runAsync(message.snapshot);
                        break;
                    case "resize":
                        resize();
                        break;
                    case "setInspectorVisible":
                        void setInspectorVisibleAsync(message.visible);
                        break;
                }
            }
        },
    });

    window.addEventListener("pagehide", onPageHide);
    bridge.post({ type: "ready" });
    document.body.dataset.runnerState = "ready";
}
