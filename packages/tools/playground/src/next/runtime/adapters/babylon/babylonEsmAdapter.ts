import { type EffectiveBackend, type IRunError, type IRuntimeAdapter, type IRuntimeRunHandle } from "../../../contracts";
import { type BabylonEsmSceneFactory, type IBabylonEsmEntryModule } from "./entryContract";

const CoreSpecifier = "@babylonjs/core";
const InspectorSpecifier = "@babylonjs/inspector";

interface IBabylonEngine {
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

function IsScene(value: unknown): value is IBabylonScene {
    const scene = value as Partial<IBabylonScene> | null;
    return !!scene && typeof scene.render === "function" && typeof scene.dispose === "function";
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
            if (await isSupportedAsync) {
                signal.throwIfAborted();
                engine = new webGpuEngineConstructor(canvas, { antialias: true });
                await engine.initAsync();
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

            const { engine, backend } = await CreateEngineAsync(engineConstructor, webGpuEngineConstructor, canvas, requestedBackend, signal);
            let scene: IBabylonScene | undefined;
            let inspectorToken: IInspectorToken | undefined;
            let inspectorModule: Promise<ShowInspector> | undefined;
            let inspectorOpening: Promise<void> | undefined;
            let disposed = false;

            const disposeInspectorAsync = async () => {
                await inspectorOpening;
                const token = inspectorToken;
                inspectorToken = undefined;
                if (token && !token.isDisposed) {
                    await token.dispose();
                }
            };
            const disposeAsync = async () => {
                if (disposed) {
                    return;
                }
                disposed = true;
                signal.removeEventListener("abort", onAbort);
                await disposeInspectorAsync();
                engine.stopRenderLoop(render);
                scene?.dispose();
                engine.dispose();
            };
            const onAbort = () => {
                void disposeAsync();
            };
            const render = () => {
                scene?.render();
            };
            signal.addEventListener("abort", onAbort, { once: true });

            try {
                const createdScene = await GetSceneFactory(entryModule as IBabylonEsmEntryModule)(engine, canvas);
                if (!IsScene(createdScene)) {
                    throw RunError("scene", "The Babylon.js scene factory did not return a renderable Scene.");
                }
                if (signal.aborted || disposed) {
                    createdScene.dispose();
                    signal.throwIfAborted();
                }
                scene = createdScene;
                await scene.whenReadyAsync?.();
                signal.throwIfAborted();
                engine.resize();
                scene.render();
                engine.runRenderLoop(render);
            } catch (error) {
                await disposeAsync();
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
                    if (!visible) {
                        await disposeInspectorAsync();
                        return;
                    }
                    if (disposed || inspectorToken) {
                        return;
                    }
                    inspectorOpening ??= (async () => {
                        inspectorModule ??= (async () => {
                            const module = await loadModuleAsync(InspectorSpecifier);
                            if (typeof module.ShowInspector !== "function") {
                                throw new Error("The pinned Inspector bundle does not export ShowInspector.");
                            }
                            return module.ShowInspector as ShowInspector;
                        })();
                        const showInspector = await inspectorModule;
                        if (!disposed && !inspectorToken) {
                            inspectorToken = showInspector(scene!, { layoutMode: "overlay" });
                        }
                    })().finally(() => {
                        inspectorOpening = undefined;
                    });
                    await inspectorOpening;
                },
                dispose: disposeAsync,
            };
        },
    };
}
