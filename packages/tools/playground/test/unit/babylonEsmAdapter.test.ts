/** @vitest-environment happy-dom */

import { describe, expect, it, vi } from "vitest";

import { CreateBabylonEsmAdapter } from "../../src/next/runtime/adapters/babylon";

function Setup(options: { webgpuSupported?: boolean; webgpuFails?: boolean } = {}) {
    const events: string[] = [];
    const webglEngine = {
        webGLVersion: 2,
        dispose: vi.fn(() => events.push("engine.dispose")),
        getFps: vi.fn(() => 60),
        resize: vi.fn(() => events.push("engine.resize")),
        runRenderLoop: vi.fn(() => events.push("engine.runRenderLoop")),
        stopRenderLoop: vi.fn(() => events.push("engine.stopRenderLoop")),
    };
    const webgpuEngine = {
        ...webglEngine,
        webGLVersion: undefined,
        dispose: vi.fn(() => events.push("webgpu.dispose")),
        initAsync: vi.fn(async () => {
            if (options.webgpuFails) {
                throw new Error("WebGPU initialization failed");
            }
        }),
    };
    const Engine = vi.fn(function () {
        return webglEngine;
    });
    const WebGPUEngine = vi.fn(function () {
        return webgpuEngine;
    });
    Object.defineProperty(WebGPUEngine, "IsSupportedAsync", { get: () => Promise.resolve(options.webgpuSupported ?? false) });
    const inspectorToken = { isDisposed: false, dispose: vi.fn(async () => events.push("inspector.dispose")) };
    const ShowInspector = vi.fn(() => inspectorToken);
    const loadModule = vi.fn(async (specifier: string) => {
        if (specifier === "@babylonjs/core") {
            return { Engine, WebGPUEngine };
        }
        if (specifier === "@babylonjs/inspector") {
            return { ShowInspector };
        }
        throw new Error(`Unexpected module ${specifier}`);
    });
    const adapter = CreateBabylonEsmAdapter(loadModule, async () => ["webgl2"]);
    return { adapter, events, loadModule, webglEngine, webgpuEngine, Engine, WebGPUEngine, ShowInspector, inspectorToken };
}

function Scene(events: string[]) {
    return {
        whenReadyAsync: vi.fn(async () => events.push("scene.ready")),
        render: vi.fn(() => events.push("scene.render")),
        dispose: vi.fn(() => events.push("scene.dispose")),
    };
}

describe("Babylon.js ESM runtime adapter", () => {
    it("runs the named scene factory, resizes, and disposes idempotently on abort", async () => {
        const setup = Setup();
        const scene = Scene(setup.events);
        const createScene = vi.fn(async () => scene);
        const abort = new AbortController();
        const canvas = document.createElement("canvas");
        const handle = await setup.adapter.runAsync({ canvas, entryModule: { createScene, default: vi.fn() }, backend: "webgl2", signal: abort.signal });

        expect(createScene).toHaveBeenCalledWith(setup.webglEngine, canvas);
        expect(handle.backend).toBe("webgl2");
        expect(handle.getFps()).toBe(60);
        expect(setup.events).toEqual(["scene.ready", "engine.resize", "scene.render", "engine.runRenderLoop"]);
        handle.resize();
        abort.abort();
        await handle.dispose();
        await handle.dispose();

        expect(setup.events).toEqual([
            "scene.ready",
            "engine.resize",
            "scene.render",
            "engine.runRenderLoop",
            "engine.resize",
            "engine.stopRenderLoop",
            "scene.dispose",
            "engine.dispose",
        ]);
    });

    it("uses WebGPU when available and falls back to WebGL 2 when initialization fails", async () => {
        const success = Setup({ webgpuSupported: true });
        const successHandle = await success.adapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: { default: () => Scene(success.events) },
            backend: "webgpu",
            signal: new AbortController().signal,
        });
        expect(successHandle.backend).toBe("webgpu");
        expect(success.WebGPUEngine).toHaveBeenCalledOnce();
        await successHandle.dispose();

        const fallback = Setup({ webgpuSupported: true, webgpuFails: true });
        const fallbackHandle = await fallback.adapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: { default: () => Scene(fallback.events) },
            backend: "webgpu",
            signal: new AbortController().signal,
        });
        expect(fallbackHandle.backend).toBe("webgl2");
        expect(fallback.webgpuEngine.dispose).toHaveBeenCalledOnce();
        expect(fallback.Engine).toHaveBeenCalledOnce();
        await fallbackHandle.dispose();
    });

    it("loads Inspector once on first open and reuses it until hidden", async () => {
        const setup = Setup();
        const handle = await setup.adapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: { createScene: () => Scene(setup.events) },
            backend: "auto",
            signal: new AbortController().signal,
        });

        expect(setup.loadModule).toHaveBeenCalledTimes(1);
        await Promise.all([handle.setInspectorVisible!(true), handle.setInspectorVisible!(true)]);
        expect(setup.loadModule).toHaveBeenCalledTimes(2);
        expect(setup.ShowInspector).toHaveBeenCalledOnce();
        await handle.setInspectorVisible!(false);
        expect(setup.inspectorToken.dispose).toHaveBeenCalledOnce();
        await handle.setInspectorVisible!(true);
        expect(setup.loadModule).toHaveBeenCalledTimes(2);
        expect(setup.ShowInspector).toHaveBeenCalledTimes(2);
        await handle.dispose();
    });

    it("reports capabilities and rejects entries without a scene factory", async () => {
        const setup = Setup();
        await expect(setup.adapter.getCapabilitiesAsync()).resolves.toEqual({ backends: ["webgl2"], inspector: true });
        await expect(
            setup.adapter.runAsync({
                canvas: document.createElement("canvas"),
                entryModule: {},
                backend: "auto",
                signal: new AbortController().signal,
            })
        ).rejects.toMatchObject({ phase: "scene", message: expect.stringContaining("createScene") });
        expect(setup.webglEngine.dispose).toHaveBeenCalledOnce();
    });
});
