import { type EffectiveBackend } from "../../../contracts/document";
import { type IRunError } from "../../../contracts/runner";
import { type IRuntimeAdapter, type IRuntimeRunHandle } from "../../../contracts/runtime";
import { type IClassicRuntimeSnapshot } from "./classicSnapshot";

interface IClassicBindings {
    createEngine?: () => unknown;
    createScene?: (...args: unknown[]) => unknown;
    delayCreateScene?: (...args: unknown[]) => unknown;
    playgroundCreateScene?: (...args: unknown[]) => unknown;
    setCanvas(canvas: HTMLCanvasElement): void;
}

interface IClassicEngine {
    dispose(): void;
    getFps(): number;
    isWebGPU?: boolean;
    resize(): void;
    runRenderLoop(callback: () => void): void;
    stopRenderLoop(callback?: () => void): void;
    webGLVersion?: number;
}

interface IClassicScene {
    activeCamera?: unknown;
    activeCameras?: unknown[];
    frameGraph?: unknown;
    dispose(): void;
    executeWhenReady(callback: () => void): void;
    render(): void;
}

/* eslint-disable @typescript-eslint/naming-convention */
type ClassicNamespace = {
    Engine: new (canvas: HTMLCanvasElement, antialias: boolean, options: Record<string, unknown>) => IClassicEngine;
    WebGPUEngine?: {
        new (canvas: HTMLCanvasElement, options: Record<string, unknown>): IClassicEngine & { initAsync(): Promise<void> };
        IsSupportedAsync?: Promise<boolean>;
    };
    Tools?: { ScriptBaseUrl?: string };
};
/* eslint-enable @typescript-eslint/naming-convention */

function RunError(phase: IRunError["phase"], error: unknown): IRunError {
    return { phase, message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined };
}

function IsClassicRuntimeSnapshot(value: unknown): value is IClassicRuntimeSnapshot {
    const runtime = value as Partial<IClassicRuntimeSnapshot> | undefined;
    return (
        !!runtime &&
        typeof runtime.source === "string" &&
        typeof runtime.scriptBaseUrl === "string" &&
        typeof runtime.assetBaseUrl === "string" &&
        Array.isArray(runtime.scripts) &&
        runtime.scripts.every((url) => typeof url === "string")
    );
}

async function LoadScriptAsync(url: string, signal: AbortSignal): Promise<HTMLScriptElement> {
    signal.throwIfAborted();
    const script = document.createElement("script");
    script.src = url;
    return await new Promise<HTMLScriptElement>((resolve, reject) => {
        const abort = () => {
            script.remove();
            reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", abort, { once: true });
        script.onload = () => {
            signal.removeEventListener("abort", abort);
            resolve(script);
        };
        script.onerror = () => {
            signal.removeEventListener("abort", abort);
            script.remove();
            reject(new Error(`Failed to load classic Playground script '${url}'.`));
        };
        document.head.appendChild(script);
    });
}

function Evaluate(source: string, babylon: ClassicNamespace, canvas: HTMLCanvasElement): IClassicBindings {
    const factory = new Function(
        "BABYLON",
        "canvas",
        `${source}
return {
    createEngine: typeof createEngine === "function" ? createEngine : undefined,
    createScene: typeof createScene === "function" ? createScene : undefined,
    delayCreateScene: typeof delayCreateScene === "function" ? delayCreateScene : undefined,
    playgroundCreateScene: typeof Playground !== "undefined" && typeof Playground.CreateScene === "function" ? Playground.CreateScene : undefined,
    setCanvas: (value) => canvas = value
};`
    ) as (babylon: ClassicNamespace, canvas: HTMLCanvasElement) => IClassicBindings;
    return factory(babylon, canvas);
}

function CreateWebGLEngine(babylon: ClassicNamespace, canvas: HTMLCanvasElement, backend: "auto" | EffectiveBackend): IClassicEngine {
    return new babylon.Engine(canvas, true, {
        disableWebGL2Support: backend === "webgl1",
        preserveDrawingBuffer: true,
        stencil: true,
    });
}

function EffectiveBackendOf(engine: IClassicEngine): EffectiveBackend {
    if (engine.isWebGPU) {
        return "webgpu";
    }
    return engine.webGLVersion === 1 ? "webgl1" : "webgl2";
}

function Warn(message: string): void {
    globalThis.console["warn"](message);
}

async function WaitForSceneReadyAsync(scene: IClassicScene, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    return await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
        scene.executeWhenReady(() => {
            signal.removeEventListener("abort", abort);
            if (!signal.aborted) {
                resolve();
            }
        });
    });
}

async function WaitForAbortableAsync<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    let onAbort: (() => void) | undefined;
    const abort = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
        return await Promise.race([operation, abort]);
    } finally {
        if (onAbort) {
            signal.removeEventListener("abort", onAbort);
        }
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

/** Legacy BABYLON-global runtime for existing Playground snippets. */
export const ClassicRuntimeAdapter: IRuntimeAdapter = {
    profile: "classic",
    getCapabilitiesAsync: async () => {
        const canvas = document.createElement("canvas");
        const backends: EffectiveBackend[] = [];
        if (canvas.getContext("webgl")) {
            backends.push("webgl1");
        }
        if (canvas.getContext("webgl2")) {
            backends.push("webgl2");
        }
        if (navigator.gpu) {
            backends.push("webgpu");
        }
        return { backends, inspector: false };
    },
    runAsync: async ({ canvas, entryModule, backend, signal }): Promise<IRuntimeRunHandle> => {
        const runtime = entryModule.classicRuntime;
        if (!IsClassicRuntimeSnapshot(runtime)) {
            throw RunError("load", new Error("The classic Playground entry is missing its runtime snapshot."));
        }

        const scripts: HTMLScriptElement[] = [];
        const base = document.createElement("base");
        base.href = runtime.assetBaseUrl;
        document.head.appendChild(base);
        let engine: IClassicEngine | undefined;
        let scene: IClassicScene | undefined;
        let activeCanvas = canvas;
        let bindings: IClassicBindings | undefined;
        let disposed = false;
        let disposePromise: Promise<void> | undefined;
        const globals = globalThis as typeof globalThis & Record<string, unknown>;
        const render = () => {
            if (scene?.activeCamera || scene?.frameGraph || scene?.activeCameras?.length) {
                scene.render();
            }
        };
        const disposeAsync = async (): Promise<void> => {
            disposePromise ??= (async () => {
                disposed = true;
                signal.removeEventListener("abort", onAbort);
                engine?.stopRenderLoop(render);
                scene?.dispose();
                engine?.dispose();
                for (const script of scripts) {
                    script.remove();
                }
                base.remove();
                for (const key of ["BABYLON", "canvas", "engine", "scene", "createDefaultEngine", "startRenderLoop"]) {
                    delete globals[key];
                }
            })();
            await disposePromise;
        };
        const onAbort = () => void disposeAsync();
        signal.addEventListener("abort", onAbort, { once: true });

        try {
            for (const url of runtime.scripts) {
                // The legacy Playground loads globals in dependency order.
                // eslint-disable-next-line no-await-in-loop
                scripts.push(await LoadScriptAsync(url, signal));
            }
            signal.throwIfAborted();
            const babylon = globals.BABYLON as ClassicNamespace | undefined;
            if (!babylon?.Engine) {
                throw RunError("load", new Error("The Babylon.js UMD bundle did not create the BABYLON global."));
            }
            if (babylon.Tools) {
                babylon.Tools.ScriptBaseUrl = runtime.scriptBaseUrl;
            }
            const createWebGLEngine = () => CreateWebGLEngine(babylon, activeCanvas, backend);
            const createWebGPUEngineAsync = async () => {
                let webGPUEngine: (IClassicEngine & { initAsync(): Promise<void> }) | undefined;
                try {
                    if (!babylon.WebGPUEngine || !(await babylon.WebGPUEngine.IsSupportedAsync)) {
                        return null;
                    }
                    webGPUEngine = new babylon.WebGPUEngine(activeCanvas, { enableAllFeatures: true, setMaximumLimits: true, enableGPUDebugMarkers: true });
                    await webGPUEngine.initAsync();
                    signal.throwIfAborted();
                    return webGPUEngine;
                } catch (error) {
                    webGPUEngine?.dispose();
                    signal.throwIfAborted();
                    const replacement = activeCanvas.cloneNode(false) as HTMLCanvasElement;
                    activeCanvas.replaceWith(replacement);
                    activeCanvas = replacement;
                    globals.canvas = replacement;
                    bindings?.setCanvas(replacement);
                    Warn(`WebGPU initialization failed; falling back to WebGL2: ${error instanceof Error ? error.message : String(error)}`);
                    return null;
                }
            };
            const createDefaultEngine = backend === "webgpu" ? async () => (await createWebGPUEngineAsync()) ?? createWebGLEngine() : createWebGLEngine;
            globals.canvas = activeCanvas;
            globals.createDefaultEngine = createDefaultEngine;
            bindings = Evaluate(runtime.source, babylon, activeCanvas);

            try {
                const engineOperation = Promise.resolve(bindings.createEngine?.()) as Promise<IClassicEngine | undefined>;
                void DisposeLateResultAsync(
                    engineOperation,
                    () => disposed,
                    (lateEngine) => {
                        if (lateEngine) {
                            lateEngine.dispose();
                        }
                    }
                );
                engine = await WaitForAbortableAsync(engineOperation, signal);
            } catch (error) {
                signal.throwIfAborted();
                Warn(`Failed to call user createEngine(): ${error instanceof Error ? error.message : String(error)}`);
            }
            engine ??= await createDefaultEngine();
            globals.engine = engine;

            const createScene = bindings.createScene ?? bindings.delayCreateScene ?? bindings.playgroundCreateScene;
            if (!createScene) {
                throw RunError("scene", new Error("No createScene or delayCreateScene function was found."));
            }
            const createSceneAsync = async (...args: unknown[]) => {
                const sceneOperation = Promise.resolve(createScene(...args)) as Promise<IClassicScene | undefined>;
                void DisposeLateResultAsync(
                    sceneOperation,
                    () => disposed,
                    (lateScene) => {
                        lateScene?.dispose();
                    }
                );
                return await WaitForAbortableAsync(sceneOperation, signal);
            };
            scene = await createSceneAsync(engine, activeCanvas);
            scene ??= await createSceneAsync();
            if (!scene) {
                throw RunError("scene", new Error("createScene returned no scene."));
            }
            globals.scene = scene;
            await WaitForSceneReadyAsync(scene, signal);
            render();
            engine.runRenderLoop(render);

            return {
                backend: EffectiveBackendOf(engine),
                getFps: () => engine?.getFps(),
                resize: () => engine?.resize(),
                dispose: disposeAsync,
            };
        } catch (error) {
            await disposeAsync();
            throw error;
        }
    },
};
