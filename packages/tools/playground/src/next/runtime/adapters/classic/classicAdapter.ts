import { type EffectiveBackend } from "../../../contracts/document";
import { type IRunError } from "../../../contracts/runner";
import { type IRuntimeAdapter, type IRuntimeRunHandle } from "../../../contracts/runtime";
import { type IClassicRuntimeSnapshot } from "./classicSnapshot";

interface IClassicBindings {
    createEngine?: () => unknown;
    createScene?: (...args: unknown[]) => unknown;
    delayCreateScene?: (...args: unknown[]) => unknown;
    playgroundCreateScene?: (...args: unknown[]) => unknown;
}

interface IClassicEngine {
    dispose(): void;
    getFps(): number;
    resize(): void;
    runRenderLoop(callback: () => void): void;
    stopRenderLoop(callback?: () => void): void;
    webGLVersion?: number;
    getClassName?(): string;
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
    playgroundCreateScene: typeof Playground !== "undefined" && typeof Playground.CreateScene === "function" ? Playground.CreateScene : undefined
};`
    ) as (babylon: ClassicNamespace, canvas: HTMLCanvasElement) => IClassicBindings;
    return factory(babylon, canvas);
}

async function CreateDefaultEngineAsync(babylon: ClassicNamespace, canvas: HTMLCanvasElement, backend: "auto" | EffectiveBackend): Promise<IClassicEngine> {
    if (backend === "webgpu" && babylon.WebGPUEngine && (await babylon.WebGPUEngine.IsSupportedAsync)) {
        try {
            const engine = new babylon.WebGPUEngine(canvas, { enableAllFeatures: true, setMaximumLimits: true, enableGPUDebugMarkers: true });
            await engine.initAsync();
            return engine;
        } catch (error) {
            Warn(`WebGPU initialization failed; falling back to WebGL2: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    return new babylon.Engine(canvas, true, {
        disableWebGL2Support: backend === "webgl1",
        preserveDrawingBuffer: true,
        stencil: true,
    });
}

function EffectiveBackendOf(engine: IClassicEngine): EffectiveBackend {
    if (engine.getClassName?.() === "WebGPUEngine") {
        return "webgpu";
    }
    return engine.webGLVersion === 1 ? "webgl1" : "webgl2";
}

function Warn(message: string): void {
    globalThis.console["warn"](message);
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
        let disposed = false;
        const globals = globalThis as typeof globalThis & Record<string, unknown>;
        const render = () => {
            if (scene?.activeCamera || scene?.frameGraph || scene?.activeCameras?.length) {
                scene.render();
            }
        };
        const disposeAsync = async () => {
            if (disposed) {
                return;
            }
            disposed = true;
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
        };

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
            globals.canvas = canvas;
            globals.createDefaultEngine = async () => await CreateDefaultEngineAsync(babylon, canvas, backend);
            const bindings = Evaluate(runtime.source, babylon, canvas);

            try {
                engine = (await bindings.createEngine?.()) as IClassicEngine | undefined;
            } catch (error) {
                Warn(`Failed to call user createEngine(): ${error instanceof Error ? error.message : String(error)}`);
            }
            engine ??= await CreateDefaultEngineAsync(babylon, canvas, backend);
            globals.engine = engine;

            const createScene = bindings.createScene ?? bindings.delayCreateScene ?? bindings.playgroundCreateScene;
            if (!createScene) {
                throw RunError("scene", new Error("No createScene or delayCreateScene function was found."));
            }
            scene = (await createScene(engine, canvas)) as IClassicScene | undefined;
            scene ??= (await createScene()) as IClassicScene | undefined;
            if (!scene) {
                throw RunError("scene", new Error("createScene returned no scene."));
            }
            globals.scene = scene;
            await new Promise<void>((resolve) => scene!.executeWhenReady(resolve));
            signal.throwIfAborted();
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
