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
        for (const key of ["BABYLON", "canvas", "engine", "scene", "createDefaultEngine", "startRenderLoop"]) {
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
});
