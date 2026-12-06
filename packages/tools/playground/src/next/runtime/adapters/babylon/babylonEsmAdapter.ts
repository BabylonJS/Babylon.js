import { type EffectiveBackend, type IRunError, type IRuntimeAdapter, type IRuntimeRunHandle } from "../../../contracts";
import { type BabylonEsmEngineFactory, type BabylonEsmSceneFactory, type IBabylonEsmEntryModule } from "./entryContract";

const CoreSpecifier = "@babylonjs/core";
const InspectorSpecifier = "@babylonjs/inspector";

interface IBabylonEngine {
    readonly isWebGPU?: boolean;
    readonly webGLVersion?: number;
    dispose(): void;
    getFps(): number;
    resize(): void;
    runRenderLoop(callback: () => void): void;
    stopRenderLoop(callback?: () => void): void;
}

interface IBabylonScene {
    dispose(): void;
    render(): void;
    whenReadyAsync?(): Promise<void>;
}

interface IInspectorToken {
    readonly isDisposed: boolean;
    dispose(): Promise<void>;
}

type EngineConstructor = new (canvas: HTMLCanvasElement, antialias?: boolean, options?: Record<string, unknown>) => IBabylonEngine;
type WebGpuEngineConstructor = new (canvas: HTMLCanvasElement, options?: Record<string, unknown>) => IBabylonEngine & { initAsync(): Promise<void> };
type ShowInspector = (scene: unknown, options?: Record<string, unknown>) => IInspectorToken;

type ModuleLoader = (specifier: string) => Promise<Record<string, unknown>>;
type CapabilityDetector = () => Promise<EffectiveBackend[]>;

function RunError(phase: "engine" | "scene", message: string, cause?: unknown): IRunError {
    return {
        phase,
        message,
        stack: cause instanceof Error ? cause.stack : undefined,
    };
}

async function ImportMappedModuleAsync(specifier: string): Promise<Record<string, unknown>> {
    return await import(/* @vite-ignore */ specifier);
}

async function DetectCapabilitiesAsync(): Promise<EffectiveBackend[]> {
    const backends: EffectiveBackend[] = [];
    if (document.createElement("canvas").getContext("webgl")) {
        backends.push("webgl1");
    }
    if (document.createElement("canvas").getContext("webgl2")) {
        backends.push("webgl2");
    }
    if (navigator.gpu && (await navigator.gpu.requestAdapter())) {
        backends.push("webgpu");
    }
    return backends;
}

function GetSceneFactory(entryModule: IBabylonEsmEntryModule): BabylonEsmSceneFactory {
    const factory = typeof entryModule.createScene === "function" ? entryModule.createScene : entryModule.default;
    if (typeof factory !== "function") {
        throw RunError("scene", 'The "babylon-esm" entry must export createScene(engine, canvas) or a default scene factory.');
    }
    return factory;
}

function GetEngineFactory(entryModule: IBabylonEsmEntryModule): BabylonEsmEngineFactory | undefined {
    return typeof entryModule.createEngine === "function" ? entryModule.createEngine : undefined;
}

function IsEngine(value: unknown): value is IBabylonEngine {
    const engine = value as Partial<IBabylonEngine> | null;
    return (
        !!engine &&
        typeof engine.dispose === "function" &&
        typeof engine.getFps === "function" &&
        typeof engine.resize === "function" &&
        typeof engine.runRenderLoop === "function" &&
        typeof engine.stopRenderLoop === "function"
    );
}

function IsScene(value: unknown): value is IBabylonScene {
    const scene = value as Partial<IBabylonScene> | null;
    return !!scene && typeof scene.render === "function" && typeof scene.dispose === "function";
}

function GetEffectiveBackend(engine: IBabylonEngine): EffectiveBackend {
    if (engine.isWebGPU) {
        return "webgpu";
    }
    return engine.webGLVersion === 1 ? "webgl1" : "webgl2";
}

async function WaitForAbortableAsync<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    let onAbort: (() => void) | undefined;
    const abort = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted.", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
        return await Promise.race([promise, abort]);
    } finally {
        signal.removeEventListener("abort", onAbort!);
    }
}

async function DisposeLateResultAsync<T>(operation: Promise<T>, shouldDispose: () => boolean, dispose: (value: T) => void): Promise<void> {
    try {
        const value = await operation;
        if (shouldDispose()) {
            dispose(value);
        }
    } catch {
        // The primary await reports failures; this observer only cleans up late results.
    }
}

async function CreateEngineAsync(
    engineConstructor: EngineConstructor,
    webGpuEngineConstructor: WebGpuEngineConstructor | undefined,
    canvas: HTMLCanvasElement,
    requested: "auto" | EffectiveBackend,
    signal: AbortSignal
): Promise<{ engine: IBabylonEngine; backend: EffectiveBackend }> {
    if (requested === "webgpu" && webGpuEngineConstructor) {
        let engine: (IBabylonEngine & { initAsync(): Promise<void> }) | undefined;
        try {
            const isSupportedAsync = (webGpuEngineConstructor as unknown as Record<string, Promise<boolean>>)["IsSupportedAsync"];
            if (await WaitForAbortableAsync(isSupportedAsync, signal)) {
                signal.throwIfAborted();
                const webGpuEngine = new webGpuEngineConstructor(canvas, { antialias: true });
                engine = webGpuEngine;
                const initialization = (async () => {
                    await webGpuEngine.initAsync();
                    return webGpuEngine;
                })();
                void DisposeLateResultAsync(
                    initialization,
                    () => signal.aborted,
                    (lateEngine) => lateEngine.dispose()
                );
                await WaitForAbortableAsync(initialization, signal);
                signal.throwIfAborted();
                return { engine, backend: "webgpu" };
            }
        } catch (error) {
            engine?.dispose();
            signal.throwIfAborted();
        }
    }

    try {
        const engine = new engineConstructor(canvas, true, {
            preserveDrawingBuffer: true,
            stencil: true,
            disableWebGL2Support: requested === "webgl1",
        });
        const backend = engine.webGLVersion === 1 ? "webgl1" : "webgl2";
        if (requested === "webgl2" && backend !== "webgl2") {
            engine.dispose();
            throw new Error("WebGL 2 is unavailable.");
        }
        return { engine, backend };
    } catch (error) {
        throw RunError("engine", `Unable to create a Babylon.js ${requested === "webgpu" ? "WebGPU or WebGL 2" : "WebGL"} engine.`, error);
    }
}

/**
 * Creates the default `babylon-esm` runtime adapter used by the isolated runner.
 * @param loadModuleAsync Imports a module through the runner import map.
 * @param detectCapabilitiesAsync Detects browser rendering backends.
 * @returns The Babylon.js ESM runtime adapter.
 */
export function CreateBabylonEsmAdapter(
    loadModuleAsync: ModuleLoader = ImportMappedModuleAsync,
    detectCapabilitiesAsync: CapabilityDetector = DetectCapabilitiesAsync
): IRuntimeAdapter {
    return {
        profile: "babylon-esm",
        getCapabilitiesAsync: async () => ({ backends: await detectCapabilitiesAsync(), inspector: true }),
        runAsync: async ({ canvas, entryModule, backend: requestedBackend, signal }): Promise<IRuntimeRunHandle> => {
            let engineConstructor: EngineConstructor;
            let webGpuEngineConstructor: WebGpuEngineConstructor | undefined;
            try {
                const core = await loadModuleAsync(CoreSpecifier);
                if (typeof core.Engine !== "function") {
                    throw new Error("The pinned core bundle does not export Engine.");
                }
                engineConstructor = core.Engine as EngineConstructor;
                webGpuEngineConstructor = typeof core.WebGPUEngine === "function" ? (core.WebGPUEngine as WebGpuEngineConstructor) : undefined;
            } catch (error) {
                throw RunError("engine", "Unable to load the pinned Babylon.js core bundle.", error);
            }

            const entry = entryModule as IBabylonEsmEntryModule;
            const customEngineFactory = GetEngineFactory(entry);
            let engine: IBabylonEngine;
            let backend: EffectiveBackend;
            if (customEngineFactory) {
                try {
                    const customEngineOperation = Promise.resolve(customEngineFactory(canvas));
                    void DisposeLateResultAsync(
                        customEngineOperation,
                        () => signal.aborted,
                        (lateEngine) => {
                            if (IsEngine(lateEngine)) {
                                lateEngine.dispose();
                            }
                        }
                    );
                    const customEngine = await WaitForAbortableAsync(customEngineOperation, signal);
                    if (!IsEngine(customEngine)) {
                        throw new Error("The createEngine factory did not return a Babylon.js Engine.");
                    }
                    if (signal.aborted) {
                        customEngine.dispose();
                        signal.throwIfAborted();
                    }
                    engine = customEngine;
                    backend = GetEffectiveBackend(customEngine);
                } catch (error) {
                    throw RunError("engine", `Unable to create the custom Babylon.js engine: ${error instanceof Error ? error.message : String(error)}`, error);
                }
            } else {
                ({ engine, backend } = await CreateEngineAsync(engineConstructor, webGpuEngineConstructor, canvas, requestedBackend, signal));
            }
            let scene: IBabylonScene | undefined;
            let inspectorToken: IInspectorToken | undefined;
            let inspectorModule: Promise<ShowInspector> | undefined;
            let inspectorUpdate: Promise<void> | undefined;
            let inspectorClose: Promise<void> | undefined;
            let inspectorVisible = false;
            let disposed = false;
            let disposePromise: Promise<void> | undefined;

            // Returning the cached promise preserves synchronization between concurrent visibility requests.
            // eslint-disable-next-line @typescript-eslint/promise-function-async
            const updateInspector = () => {
                inspectorUpdate ??= (async () => {
                    while (!disposed) {
                        if (inspectorVisible) {
                            if (inspectorToken) {
                                return;
                            }
                            inspectorModule ??= (async () => {
                                const module = await loadModuleAsync(InspectorSpecifier);
                                if (typeof module.ShowInspector !== "function") {
                                    throw new Error("The pinned Inspector bundle does not export ShowInspector.");
                                }
                                return module.ShowInspector as ShowInspector;
                            })();
                            // eslint-disable-next-line no-await-in-loop
                            const showInspector = await inspectorModule;
                            if (disposed || !inspectorVisible) {
                                continue;
                            }
                            inspectorToken = showInspector(scene!, { layoutMode: "overlay" });
                        } else {
                            const token = inspectorToken;
                            inspectorToken = undefined;
                            if (!token || token.isDisposed) {
                                return;
                            }
                            const close = token.dispose();
                            inspectorClose = close;
                            try {
                                // eslint-disable-next-line no-await-in-loop
                                await close;
                            } finally {
                                if (inspectorClose === close) {
                                    inspectorClose = undefined;
                                }
                            }
                        }
                    }
                })().finally(() => {
                    inspectorUpdate = undefined;
                });
                return inspectorUpdate;
            };
            // Returning the cached promise ensures every caller waits for the same disposal completion.
            // eslint-disable-next-line @typescript-eslint/promise-function-async
            const disposeRuntime = () => {
                disposePromise ??= (async () => {
                    disposed = true;
                    inspectorVisible = false;
                    signal.removeEventListener("abort", onAbort);

                    const token = inspectorToken;
                    inspectorToken = undefined;
                    const closingToken = inspectorClose;
                    const cleanupErrors: unknown[] = [];

                    try {
                        engine.stopRenderLoop(render);
                    } catch (error) {
                        cleanupErrors.push(error);
                    }
                    try {
                        scene?.dispose();
                    } catch (error) {
                        cleanupErrors.push(error);
                    }
                    try {
                        engine.dispose();
                    } catch (error) {
                        cleanupErrors.push(error);
                    }

                    try {
                        if (closingToken) {
                            await closingToken;
                        } else if (token && !token.isDisposed) {
                            await token.dispose();
                        }
                    } catch (error) {
                        cleanupErrors.push(error);
                    }

                    if (cleanupErrors.length === 1) {
                        throw cleanupErrors[0];
                    }
                    if (cleanupErrors.length > 1) {
                        throw new AggregateError(cleanupErrors, "Multiple errors occurred while disposing the Babylon.js runtime.");
                    }
                })();
                return disposePromise;
            };
            const onAbort = () => {
                void (async () => {
                    try {
                        await disposeRuntime();
                    } catch {
                        // The runner awaits the shared disposal promise and reports disposal failures.
                    }
                })();
            };
            const render = () => {
                scene?.render();
            };
            signal.addEventListener("abort", onAbort, { once: true });

            try {
                const sceneOperation = Promise.resolve(GetSceneFactory(entry)(engine, canvas));
                void DisposeLateResultAsync(
                    sceneOperation,
                    () => disposed,
                    (lateScene) => {
                        if (IsScene(lateScene)) {
                            lateScene.dispose();
                        }
                    }
                );
                const createdScene = await WaitForAbortableAsync(sceneOperation, signal);
                if (!IsScene(createdScene)) {
                    throw RunError("scene", "The Babylon.js scene factory did not return a renderable Scene.");
                }
                if (signal.aborted || disposed) {
                    createdScene.dispose();
                    signal.throwIfAborted();
                }
                scene = createdScene;
                const ready = scene.whenReadyAsync?.();
                if (ready) {
                    await WaitForAbortableAsync(ready, signal);
                }
                signal.throwIfAborted();
                engine.resize();
                scene.render();
                engine.runRenderLoop(render);
            } catch (error) {
                await disposeRuntime();
                if ((error as Partial<IRunError> | null)?.phase === "scene") {
                    throw error;
                }
                throw RunError("scene", `Unable to create the Babylon.js scene: ${error instanceof Error ? error.message : String(error)}`, error);
            }

            return {
                backend,
                getFps: () => engine.getFps(),
                resize: () => engine.resize(),
                // The name is fixed by IRuntimeRunHandle.
                // eslint-disable-next-line @typescript-eslint/naming-convention
                setInspectorVisible: async (visible) => {
                    if (disposed) {
                        return;
                    }
                    inspectorVisible = visible;
                    await updateInspector();
                },
                dispose: disposeRuntime,
            };
        },
    };
}
