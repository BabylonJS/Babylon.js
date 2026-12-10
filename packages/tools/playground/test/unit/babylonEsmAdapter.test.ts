/** @vitest-environment happy-dom */

import { describe, expect, it, vi } from "vitest";

import { CreateBabylonEsmAdapter } from "../../src/next/runtime/adapters/babylon";

function Deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, reject, resolve };
}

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
        dispose: vi.fn(() => {
            events.push("webgpu.dispose");
        }),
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

    it("uses a custom createEngine export and disposes that engine", async () => {
        const setup = Setup();
        const customEngine = {
            ...setup.webglEngine,
            webGLVersion: 1,
            dispose: vi.fn(() => setup.events.push("customEngine.dispose")),
            stopRenderLoop: vi.fn(() => setup.events.push("customEngine.stopRenderLoop")),
        };
        const canvas = document.createElement("canvas");
        const createEngine = vi.fn(async () => customEngine);
        const createScene = vi.fn(() => Scene(setup.events));
        const handle = await setup.adapter.runAsync({
            canvas,
            entryModule: { createEngine, createScene },
            backend: "webgl2",
            signal: new AbortController().signal,
        });

        expect(createEngine).toHaveBeenCalledWith(canvas);
        expect(createScene).toHaveBeenCalledWith(customEngine, canvas);
        expect(setup.Engine).not.toHaveBeenCalled();
        expect(handle.backend).toBe("webgl1");

        await handle.dispose();
        expect(customEngine.stopRenderLoop).toHaveBeenCalledOnce();
        expect(customEngine.dispose).toHaveBeenCalledOnce();
    });

    it("waits for an Inspector hide that is already closing", async () => {
        const setup = Setup();
        const close = Deferred<void>();
        setup.inspectorToken.dispose.mockImplementation(async () => {
            setup.events.push("inspector.dispose");
            await close.promise;
        });
        const handle = await setup.adapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: { createScene: () => Scene(setup.events) },
            backend: "auto",
            signal: new AbortController().signal,
        });
        await handle.setInspectorVisible!(true);

        const hiding = handle.setInspectorVisible!(false);
        await vi.waitFor(() => expect(setup.inspectorToken.dispose).toHaveBeenCalledOnce());
        const disposal = handle.dispose();
        expect(setup.webglEngine.dispose).toHaveBeenCalledOnce();

        let completed = false;
        void disposal.then(() => {
            completed = true;
        });
        await Promise.resolve();
        expect(completed).toBe(false);
        close.resolve();
        await Promise.all([hiding, disposal]);
        expect(completed).toBe(true);
    });

    it("interrupts pending WebGPU initialization when aborted", async () => {
        const setup = Setup({ webgpuSupported: true });
        const initialization = Deferred<void>();
        let deviceInstalled = false;
        setup.webgpuEngine.initAsync.mockImplementation(async () => {
            await initialization.promise;
            deviceInstalled = true;
        });
        setup.webgpuEngine.dispose.mockImplementation(() => {
            deviceInstalled = false;
            setup.events.push("webgpu.dispose");
        });
        const abort = new AbortController();
        const running = setup.adapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: { createScene: () => Scene(setup.events) },
            backend: "webgpu",
            signal: abort.signal,
        });

        await vi.waitFor(() => expect(setup.webgpuEngine.initAsync).toHaveBeenCalledOnce());
        abort.abort();

        await expect(running).rejects.toMatchObject({ name: "AbortError" });
        expect(setup.webgpuEngine.dispose).toHaveBeenCalledOnce();
        expect(setup.Engine).not.toHaveBeenCalled();

        initialization.resolve();
        await vi.waitFor(() => expect(setup.webgpuEngine.dispose).toHaveBeenCalledTimes(2));
        expect(deviceInstalled).toBe(false);
    });

    it("cleans up when aborted while Inspector loading succeeds or fails", async () => {
        for (const inspectorLoadSucceeds of [true, false]) {
            const setup = Setup();
            const inspectorLoad = Deferred<Record<string, unknown>>();
            setup.loadModule.mockImplementation(async (specifier: string) => {
                if (specifier === "@babylonjs/core") {
                    return { Engine: setup.Engine, WebGPUEngine: setup.WebGPUEngine };
                }
                return await inspectorLoad.promise;
            });
            const abort = new AbortController();
            const handle = await setup.adapter.runAsync({
                canvas: document.createElement("canvas"),
                entryModule: { createScene: () => Scene(setup.events) },
                backend: "auto",
                signal: abort.signal,
            });
            const opening = handle.setInspectorVisible!(true);
            abort.abort();
            const disposal = handle.dispose();

            expect(setup.webglEngine.stopRenderLoop).toHaveBeenCalledOnce();
            expect(setup.webglEngine.dispose).toHaveBeenCalledOnce();
            await expect(disposal).resolves.toBeUndefined();

            if (inspectorLoadSucceeds) {
                inspectorLoad.resolve({ ShowInspector: setup.ShowInspector });
                await opening;
            } else {
                inspectorLoad.reject(new Error("Inspector failed to load"));
                await expect(opening).rejects.toThrow("Inspector failed to load");
            }
            expect(setup.ShowInspector).not.toHaveBeenCalled();
        }
    });

    it("interrupts scene readiness when aborted", async () => {
        const setup = Setup();
        const ready = Deferred<void>();
        const scene = Scene(setup.events);
        scene.whenReadyAsync.mockImplementation(() => ready.promise);
        const abort = new AbortController();
        const running = setup.adapter.runAsync({
            canvas: document.createElement("canvas"),
            entryModule: { createScene: () => scene },
            backend: "auto",
            signal: abort.signal,
        });

        await vi.waitFor(() => expect(scene.whenReadyAsync).toHaveBeenCalledOnce());
        abort.abort();

        await expect(running).rejects.toMatchObject({ phase: "scene" });
        expect(scene.dispose).toHaveBeenCalledOnce();
        expect(setup.webglEngine.stopRenderLoop).toHaveBeenCalledOnce();
        expect(setup.webglEngine.dispose).toHaveBeenCalledOnce();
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
