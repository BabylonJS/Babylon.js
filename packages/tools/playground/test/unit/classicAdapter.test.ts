/** @vitest-environment happy-dom */

import { afterEach, describe, expect, it, vi } from "vitest";

import { ClassicRuntimeAdapter } from "../../src/next/runtime/adapters/classic/classicAdapter";
import { type IClassicRuntimeSnapshot } from "../../src/next/runtime/adapters/classic/classicSnapshot";

class FakeEngine {
    public webGLVersion = 2;
    public disposed = false;
    public resized = false;
    public rendering = false;
    public renderLoopStarts = 0;
    public renderLoopStops = 0;

    public dispose() {
        this.disposed = true;
    }

    public getFps() {
        return 60;
    }

    public resize() {
        this.resized = true;
    }

    public runRenderLoop() {
        this.rendering = true;
        this.renderLoopStarts++;
    }

    public stopRenderLoop() {
        this.rendering = false;
        this.renderLoopStops++;
    }
}

class FakeWebGPUEngine extends FakeEngine {
    public isWebGPU = true;

    public async initAsync() {}
}

class FakeScene {
    public activeCamera = {};
    public disposed = false;
    public frames = 0;

    public dispose() {
        this.disposed = true;
    }

    public executeWhenReady(callback: () => void) {
        callback();
    }

    public render() {
        this.frames++;
    }
}

describe("classic Playground adapter", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        for (const key of ["BABYLON", "canvas", "engine", "scene", "createDefaultEngine", "startRenderLoop", "createLateClassicScene"]) {
            delete (globalThis as Record<string, unknown>)[key];
        }
        document.head.replaceChildren();
    });

    it("loads scripts, runs a legacy createScene, resizes, and disposes idempotently", async () => {
        const engines: FakeEngine[] = [];
        const scenes: FakeScene[] = [];
        const babylon = {
            Engine: class extends FakeEngine {
                public constructor() {
                    super();
                    engines.push(this);
                }
            },
            Scene: class extends FakeScene {
                public constructor() {
                    super();
                    scenes.push(this);
                }
            },
            Tools: {},
        };
        vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
            const element = node as HTMLElement;
            if (element instanceof HTMLScriptElement) {
                (globalThis as Record<string, unknown>).BABYLON = babylon;
                queueMicrotask(() => element.onload?.(new Event("load")));
            } else {
                Node.prototype.appendChild.call(document.head, node);
            }
            return element;
        });
        const runtime: IClassicRuntimeSnapshot = {
            source: "var createScene = function () { return new BABYLON.Scene(engine); };",
            scripts: ["https://cdn.babylonjs.com/v9.38.0/babylon.js"],
            scriptBaseUrl: "https://cdn.babylonjs.com/v9.38.0",
            assetBaseUrl: "https://playground.babylonjs.com/",
        };

        const handle = await ClassicRuntimeAdapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: { classicRuntime: runtime },
            backend: "auto",
            signal: new AbortController().signal,
        });

        expect(handle.backend).toBe("webgl2");
        expect(handle.getFps()).toBe(60);
        expect(scenes[0].frames).toBe(1);
        expect(engines[0].rendering).toBe(true);
        expect(engines[0].renderLoopStarts).toBe(1);
        handle.resize();
        expect(engines[0].resized).toBe(true);

        await handle.dispose();
        await handle.dispose();
        expect(scenes[0].disposed).toBe(true);
        expect(engines[0].disposed).toBe(true);
        expect(engines[0].rendering).toBe(false);
        expect(engines[0].renderLoopStops).toBe(1);
        expect(document.querySelectorAll("script, base")).toHaveLength(0);
    });

    it("supports delayCreateScene and reports scene startup failures", async () => {
        const babylon = { Engine: FakeEngine, Scene: FakeScene, Tools: {} };
        vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
            const element = node as HTMLElement;
            if (element instanceof HTMLScriptElement) {
                (globalThis as Record<string, unknown>).BABYLON = babylon;
                queueMicrotask(() => element.onload?.(new Event("load")));
            } else {
                Node.prototype.appendChild.call(document.head, node);
            }
            return element;
        });
        const baseRuntime = {
            scripts: ["core.js"],
            scriptBaseUrl: "https://cdn.babylonjs.com/v9.38.0",
            assetBaseUrl: "https://playground.babylonjs.com/",
        };

        const handle = await ClassicRuntimeAdapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: { classicRuntime: { ...baseRuntime, source: "var delayCreateScene = async function () { return new BABYLON.Scene(engine); };" } },
            backend: "webgl2",
            signal: new AbortController().signal,
        });
        expect(handle.backend).toBe("webgl2");
        await handle.dispose();

        await expect(
            ClassicRuntimeAdapter.runAsync({
                canvas: document.createElement("canvas"),
                entryModule: { classicRuntime: { ...baseRuntime, source: "var unrelated = true;" } },
                backend: "webgl2",
                signal: new AbortController().signal,
            })
        ).rejects.toMatchObject({ phase: "scene", message: expect.stringContaining("No createScene") });
    });

    it("keeps the WebGL default engine helper synchronous", async () => {
        const babylon = { Engine: FakeEngine, Scene: FakeScene, Tools: {} };
        vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
            const element = node as HTMLElement;
            if (element instanceof HTMLScriptElement) {
                (globalThis as Record<string, unknown>).BABYLON = babylon;
                queueMicrotask(() => element.onload?.(new Event("load")));
            } else {
                Node.prototype.appendChild.call(document.head, node);
            }
            return element;
        });

        const handle = await ClassicRuntimeAdapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: {
                classicRuntime: {
                    source: `var createEngine = function () {
    var result = createDefaultEngine();
    if (result instanceof Promise) { throw new Error("WebGL helper must be synchronous"); }
    return result;
};
var createScene = function () { return new BABYLON.Scene(engine); };`,
                    scripts: ["core.js"],
                    scriptBaseUrl: "https://cdn.babylonjs.com/v9.38.0",
                    assetBaseUrl: "https://playground.babylonjs.com/",
                },
            },
            backend: "webgl2",
            signal: new AbortController().signal,
        });

        expect(handle.backend).toBe("webgl2");
        await handle.dispose();
    });

    it("disposes failed WebGPU engines, replaces their canvas, and reports WebGPU via isWebGPU", async () => {
        const webGPUEngines: FakeWebGPUEngine[] = [];
        const webGLEngines: FakeEngine[] = [];
        const webGLContext = {};
        const babylon = {
            Engine: class extends FakeEngine {
                public constructor(canvas: HTMLCanvasElement) {
                    super();
                    expect(canvas.dataset.replacement).toBe("true");
                    expect(canvas.getContext("webgl2")).toBe(webGLContext);
                    webGLEngines.push(this);
                }
            },
            WebGPUEngine: class extends FakeWebGPUEngine {
                public static IsSupportedAsync = Promise.resolve(true);
                public constructor() {
                    super();
                    webGPUEngines.push(this);
                }
                public override async initAsync() {
                    throw new Error("WebGPU init failed");
                }
            },
            Scene: FakeScene,
            Tools: {},
        };
        vi.spyOn(HTMLCanvasElement.prototype, "cloneNode").mockImplementation(() => {
            const replacement = document.createElement("canvas");
            replacement.dataset.replacement = "true";
            vi.spyOn(replacement, "getContext").mockReturnValue(webGLContext as WebGL2RenderingContext);
            return replacement;
        });
        vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
            const element = node as HTMLElement;
            if (element instanceof HTMLScriptElement) {
                (globalThis as Record<string, unknown>).BABYLON = babylon;
                queueMicrotask(() => element.onload?.(new Event("load")));
            } else {
                Node.prototype.appendChild.call(document.head, node);
            }
            return element;
        });
        const host = document.createElement("div");
        const canvas = document.createElement("canvas");
        host.appendChild(canvas);

        const fallback = await ClassicRuntimeAdapter.runAsync({
            canvas,
            entryModule: {
                classicRuntime: {
                    source: `var createEngine = function () {
    var result = createDefaultEngine();
    if (!(result instanceof Promise)) { throw new Error("WebGPU helper must be asynchronous"); }
    return result;
};
                    var canvas = canvas;
                    var createScene = function () {
                        if (canvas.dataset.replacement !== "true") { throw new Error("createScene received the retired WebGPU canvas"); }
                        return new BABYLON.Scene(engine);
                    };`,
                    scripts: ["core.js"],
                    scriptBaseUrl: "https://cdn.babylonjs.com/v9.38.0",
                    assetBaseUrl: "https://playground.babylonjs.com/",
                },
            },
            backend: "webgpu",
            signal: new AbortController().signal,
        });

        expect(webGPUEngines).toHaveLength(1);
        expect(webGPUEngines[0].disposed).toBe(true);
        expect(webGLEngines).toHaveLength(1);
        expect((globalThis as Record<string, HTMLCanvasElement>).canvas.dataset.replacement).toBe("true");
        expect(fallback.backend).toBe("webgl2");
        await fallback.dispose();

        babylon.WebGPUEngine.prototype.initAsync = async () => {};
        const webGPU = await ClassicRuntimeAdapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: {
                classicRuntime: {
                    source: `var createEngine = function () {
    var result = createDefaultEngine();
    if (!(result instanceof Promise)) { throw new Error("WebGPU helper must be asynchronous"); }
    return result;
};
var createScene = function () { return new BABYLON.Scene(engine); };`,
                    scripts: ["core.js"],
                    scriptBaseUrl: "https://cdn.babylonjs.com/v9.38.0",
                    assetBaseUrl: "https://playground.babylonjs.com/",
                },
            },
            backend: "webgpu",
            signal: new AbortController().signal,
        });
        expect(webGPU.backend).toBe("webgpu");
        await webGPU.dispose();
    });

    it("disposes an acquired engine while an aborted scene factory settles later", async () => {
        const engines: FakeEngine[] = [];
        const lateScene = new FakeScene();
        let resolveScene: ((scene: FakeScene) => void) | undefined;
        const babylon = {
            Engine: class extends FakeEngine {
                public constructor() {
                    super();
                    engines.push(this);
                }
            },
            Scene: FakeScene,
            Tools: {},
        };
        vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
            const element = node as HTMLElement;
            if (element instanceof HTMLScriptElement) {
                (globalThis as Record<string, unknown>).BABYLON = babylon;
                queueMicrotask(() => element.onload?.(new Event("load")));
            } else {
                Node.prototype.appendChild.call(document.head, node);
            }
            return element;
        });
        (globalThis as Record<string, unknown>).createLateClassicScene = () =>
            new Promise<FakeScene>((resolve) => {
                resolveScene = resolve;
            });
        const abort = new AbortController();
        const running = ClassicRuntimeAdapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: {
                classicRuntime: {
                    source: "var createScene = function () { return globalThis.createLateClassicScene(); };",
                    scripts: ["core.js"],
                    scriptBaseUrl: "https://cdn.babylonjs.com/v9.38.0",
                    assetBaseUrl: "https://playground.babylonjs.com/",
                },
            },
            backend: "webgl2",
            signal: abort.signal,
        });

        await vi.waitFor(() => expect(engines).toHaveLength(1));
        abort.abort();
        await expect(running).rejects.toMatchObject({ name: "AbortError" });
        expect(engines[0].disposed).toBe(true);
        resolveScene!(lateScene);
        await vi.waitFor(() => expect(lateScene.disposed).toBe(true));
        delete (globalThis as Record<string, unknown>).createLateClassicScene;
    });

    it("cancels while waiting for scene readiness and disposes resources", async () => {
        const engines: FakeEngine[] = [];
        const scenes: FakeScene[] = [];
        const babylon = {
            Engine: class extends FakeEngine {
                public constructor() {
                    super();
                    engines.push(this);
                }
            },
            Scene: class extends FakeScene {
                public constructor() {
                    super();
                    scenes.push(this);
                }
                public override executeWhenReady() {}
            },
            Tools: {},
        };
        vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
            const element = node as HTMLElement;
            if (element instanceof HTMLScriptElement) {
                (globalThis as Record<string, unknown>).BABYLON = babylon;
                queueMicrotask(() => element.onload?.(new Event("load")));
            } else {
                Node.prototype.appendChild.call(document.head, node);
            }
            return element;
        });
        const abort = new AbortController();
        const running = ClassicRuntimeAdapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: {
                classicRuntime: {
                    source: "var createScene = function () { return new BABYLON.Scene(engine); };",
                    scripts: ["core.js"],
                    scriptBaseUrl: "https://cdn.babylonjs.com/v9.38.0",
                    assetBaseUrl: "https://playground.babylonjs.com/",
                },
            },
            backend: "webgl2",
            signal: abort.signal,
        });

        await vi.waitFor(() => expect(scenes).toHaveLength(1));
        abort.abort();
        await expect(running).rejects.toMatchObject({ name: "AbortError" });
        expect(scenes[0].disposed).toBe(true);
        expect(engines[0].disposed).toBe(true);
    });
});
