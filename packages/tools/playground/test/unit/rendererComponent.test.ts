vi.mock("../../src/tools/downloadManager", () => ({
    DownloadManager: class {
        public downloadAsync = vi.fn();
    },
}));

vi.mock("../../src/tools/localSession", () => ({
    AddFileRevision: vi.fn(),
}));

vi.mock("../../src/tools/utilities", () => ({
    Utilities: {
        ReadBoolFromStore: vi.fn((_key: string, defaultValue: boolean) => defaultValue),
        ReadStringFromStore: vi.fn((_key: string, defaultValue: string) => defaultValue),
    },
}));

vi.mock("@dev/core", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@dev/core")>();
    return {
        ...actual,
        AddSmartAssetManagerCreatedObserver: undefined,
    };
});

import { Observable, WebGPUEngine } from "@dev/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RenderingComponent } from "../../src/components/rendererComponent";
import { CreateTsCompilerClient } from "../../src/tools/monaco/ts/tsCompilerClient";
import { RuntimeMode, type GlobalState, type IRunOptions } from "../../src/globalState";
import { Utilities } from "../../src/tools/utilities";

function createMockGlobalState() {
    return {
        MobileSizeTrigger: 768,
        runtimeMode: RuntimeMode.Editor,
        documentGeneration: 0,
        fpsElement: { textContent: "" },
        getRunnable: vi.fn(),
        onRunRequiredObservable: new Observable<IRunOptions | void>(),
        onEditorContentReadyObservable: new Observable<IRunOptions | void>(),
        onDownloadRequiredObservable: new Observable<void>(),
        onInspectorRequiredObservable: new Observable<void>(),
        onFullcreenRequiredObservable: new Observable<void>(),
        onThemeChangedObservable: new Observable<void>(),
        onErrorObservable: new Observable<unknown>(),
        onUnsupportedPlaygroundDocumentChangedObservable: new Observable<string | null>(),
        onLegacyRuntimeStalledObservable: new Observable<boolean>(),
        onRunExecutedObservable: new Observable<void>(),
        onDisplayWaitRingObservable: new Observable<boolean>(),
    } as unknown as GlobalState;
}

function createInspectorToken() {
    const token = {
        isDisposed: false,
        onDisposed: new Observable<void>(),
        dispose: vi.fn(async () => {
            token.isDisposed = true;
            token.onDisposed.notifyObservers();
        }),
    };

    return token;
}

function createControlledRun() {
    const state = createMockGlobalState();
    const firstRun = Promise.withResolvers<void>();
    const scene = { debugLayer: { isVisible: () => false }, executeWhenReady: (callback: () => void) => callback() };
    const engine = { scenes: [scene], runRenderLoop: vi.fn(), dispose: vi.fn() };
    const run = vi
        .fn(async () => [scene, engine])
        .mockImplementationOnce(async () => {
            await firstRun.promise;
            return [scene, engine];
        });
    const runner = { run, getPackSnapshot: () => ({ manifest: {} }) } as unknown as Awaited<ReturnType<GlobalState["getRunnable"]>>;
    const prepare = vi.fn<GlobalState["getRunnable"]>(async () => runner);
    state.getRunnable = prepare;
    const runQueueDrained = Promise.withResolvers<void>();
    state.onDisplayWaitRingObservable.add((visible) => {
        if (!visible) {
            runQueueDrained.resolve();
        }
    });
    const renderer = new RenderingComponent({ globalState: state });
    return { state, firstRun, run, prepare, runQueueDrained, renderer, engine };
}

describe("RenderingComponent", () => {
    beforeEach(() => {
        vi.mocked(Utilities.ReadBoolFromStore).mockImplementation((_key, defaultValue) => defaultValue);
        const windowMock = {
            addEventListener: vi.fn(),
            setTimeout,
            clearTimeout,
            innerWidth: 1024,
        };

        Object.defineProperty(globalThis, "window", {
            value: windowMock,
            configurable: true,
        });
        Object.defineProperty(globalThis, "location", {
            value: { search: "" },
            configurable: true,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("constructs when the loaded framework does not expose Smart Asset observer registration", () => {
        const globalState = createMockGlobalState();

        expect(() => new RenderingComponent({ globalState })).not.toThrow();
    });

    it.each(["success", "failure"])("suppresses a stale run %s after V3 is rejected", async (outcome) => {
        const { state, firstRun, run, prepare, renderer, engine } = createControlledRun();
        const errors = vi.fn();
        const executed = vi.fn();
        state.onErrorObservable.add(errors);
        state.onRunExecutedObservable.add(executed);
        try {
            state.onRunRequiredObservable.notifyObservers();
            await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
            state.onRunRequiredObservable.notifyObservers();
            state.unsupportedPlaygroundDocument = "V3 unsupported";
            state.onUnsupportedPlaygroundDocumentChangedObservable.notifyObservers(state.unsupportedPlaygroundDocument);
            expect(prepare.mock.calls[0][0]?.isRunActive?.()).toBe(false);
            errors.mockClear();
            if (outcome === "success") {
                firstRun.resolve();
            } else {
                firstRun.reject(new Error("Old scene failed"));
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(errors).not.toHaveBeenCalled();
            expect(executed).not.toHaveBeenCalled();
            expect(run).toHaveBeenCalledOnce();
            expect(engine.runRenderLoop).not.toHaveBeenCalled();
            expect(engine.dispose).toHaveBeenCalledTimes(outcome === "success" ? 1 : 0);
        } finally {
            firstRun.resolve();
            renderer.componentWillUnmount();
        }
    });

    it("runs a queued manual Run with diagnostics even if Auto-run is turned off", async () => {
        const { state, firstRun, run, prepare, runQueueDrained, renderer } = createControlledRun();
        try {
            state.onEditorContentReadyObservable.notifyObservers({ skipDiagnostics: true });
            await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
            state.onEditorContentReadyObservable.notifyObservers({ skipDiagnostics: true });
            state.onRunRequiredObservable.notifyObservers();
            state.onEditorContentReadyObservable.notifyObservers({ skipDiagnostics: true });
            vi.mocked(Utilities.ReadBoolFromStore).mockReturnValue(false);

            firstRun.resolve();
            await runQueueDrained.promise;
            expect(run).toHaveBeenCalledTimes(2);
            expect(prepare.mock.calls.map(([options]) => options?.skipDiagnostics ?? false)).toEqual([true, false]);
        } finally {
            firstRun.resolve();
            renderer.componentWillUnmount();
        }
    });

    it("offers a restart on timeout without releasing a canceled scene callback", async () => {
        vi.useFakeTimers();
        window.setTimeout = setTimeout;
        window.clearTimeout = clearTimeout;
        const { state, firstRun, run, renderer } = createControlledRun();
        const stalled = vi.fn();
        state.onLegacyRuntimeStalledObservable.add(stalled);
        try {
            state.onRunRequiredObservable.notifyObservers();
            await vi.advanceTimersByTimeAsync(0);
            expect(run).toHaveBeenCalledOnce();
            state.unsupportedPlaygroundDocument = "V3 unsupported";
            state.onUnsupportedPlaygroundDocumentChangedObservable.notifyObservers(state.unsupportedPlaygroundDocument);
            state.unsupportedPlaygroundDocument = null;
            state.documentGeneration++;
            state.onRunRequiredObservable.notifyObservers();
            await vi.advanceTimersByTimeAsync(30_000);

            expect(stalled).toHaveBeenLastCalledWith(true, expect.anything());
            expect(run).toHaveBeenCalledOnce();

            firstRun.resolve();
            await vi.advanceTimersByTimeAsync(0);
            expect(stalled).toHaveBeenLastCalledWith(false, expect.anything());
            expect(run).toHaveBeenCalledTimes(2);
        } finally {
            firstRun.resolve();
            renderer.componentWillUnmount();
            vi.useRealTimers();
        }
    });

    it("drops a queued recovery Run if another document opens with Auto-run off", async () => {
        const { state, firstRun, run, runQueueDrained, renderer } = createControlledRun();
        vi.mocked(Utilities.ReadBoolFromStore).mockReturnValue(false);
        try {
            state.onRunRequiredObservable.notifyObservers();
            await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
            state.unsupportedPlaygroundDocument = "V3 unsupported";
            state.onUnsupportedPlaygroundDocumentChangedObservable.notifyObservers(state.unsupportedPlaygroundDocument);
            state.unsupportedPlaygroundDocument = null;
            state.documentGeneration++;
            state.onRunRequiredObservable.notifyObservers();

            state.documentGeneration++;
            state.onEditorContentReadyObservable.notifyObservers();
            firstRun.resolve();
            await runQueueDrained.promise;

            expect(run).toHaveBeenCalledOnce();
        } finally {
            firstRun.resolve();
            renderer.componentWillUnmount();
        }
    });

    it("discards a queued automatic run when Auto-run is turned off", async () => {
        const { state, firstRun, run, prepare, runQueueDrained, renderer } = createControlledRun();
        try {
            state.onEditorContentReadyObservable.notifyObservers({ skipDiagnostics: true });
            await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
            state.onEditorContentReadyObservable.notifyObservers({ skipDiagnostics: true });
            vi.mocked(Utilities.ReadBoolFromStore).mockReturnValue(false);

            firstRun.resolve();
            await runQueueDrained.promise;
            expect(prepare).toHaveBeenCalledOnce();
            expect(run).toHaveBeenCalledOnce();
        } finally {
            firstRun.resolve();
            renderer.componentWillUnmount();
        }
    });

    it("keeps the Inspector open when Auto-run is turned off during the WebGPU probe", async () => {
        const { state, firstRun, prepare, runQueueDrained, renderer } = createControlledRun();
        const inspector = createInspectorToken();
        (renderer as unknown as { _inspectorV2Token: typeof inspector })._inspectorV2Token = inspector;
        const webgpuProbe = Promise.withResolvers<boolean>();
        const probe = vi.spyOn(WebGPUEngine, "IsSupportedAsync", "get").mockReturnValue(webgpuProbe.promise);
        firstRun.resolve();

        try {
            state.onEditorContentReadyObservable.notifyObservers();
            expect(probe).toHaveBeenCalledOnce();
            vi.mocked(Utilities.ReadBoolFromStore).mockReturnValue(false);
            webgpuProbe.resolve(false);

            await runQueueDrained.promise;
            expect(inspector.dispose).not.toHaveBeenCalled();
            expect(prepare).not.toHaveBeenCalled();
        } finally {
            webgpuProbe.resolve(false);
            renderer.componentWillUnmount();
        }
    });

    it("times out the renderer's first Run and completes the second Run on a replacement compiler worker", async () => {
        const workers: StallingOnceWorker[] = [];
        class StallingOnceWorker {
            public onmessage: ((event: MessageEvent) => void) | null = null;
            public terminate = vi.fn();
            private readonly _willStall = workers.length === 0;

            constructor() {
                workers.push(this);
            }

            public postMessage = vi.fn(({ id }: { id: number }) => {
                if (!this._willStall) {
                    void Promise.resolve().then(() => {
                        this.onmessage?.({ data: { type: "result", id, outputs: { "index.ts": { js: "export const ready = true;" } } } } as MessageEvent);
                    });
                }
            });
        }

        vi.useFakeTimers();
        window.setTimeout = setTimeout;
        window.clearTimeout = clearTimeout;
        const originalWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
        Object.defineProperty(globalThis, "Worker", { value: StallingOnceWorker, configurable: true });
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        const state = createMockGlobalState();
        const client = CreateTsCompilerClient();
        const complete = vi.fn();
        const failure = vi.fn();
        state.onRunExecutedObservable.add(complete);
        state.onErrorObservable.add(failure);
        const scene = { executeWhenReady: (callback: () => void) => callback() };
        const engine = { scenes: [scene], runRenderLoop: vi.fn() };
        const run = vi.fn(async () => [scene, engine]);
        state.getRunnable = async (options) => {
            await client.emitFilesAsync({ "index.ts": "export const ready: boolean = true;" }, options?.signal);
            return { run, getPackSnapshot: () => ({ manifest: {} }) } as unknown as Awaited<ReturnType<GlobalState["getRunnable"]>>;
        };
        const renderer = new RenderingComponent({ globalState: state });
        try {
            state.onRunRequiredObservable.notifyObservers();
            await vi.advanceTimersByTimeAsync(0);
            expect(workers[0].postMessage).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(15_000);
            expect(failure.mock.lastCall?.[0]).toMatchObject({ message: "The playground timed out while preparing the runnable." });
            expect(workers[0].terminate).toHaveBeenCalledOnce();
            expect(run).not.toHaveBeenCalled();

            state.onRunRequiredObservable.notifyObservers();
            await vi.advanceTimersByTimeAsync(0);
            expect(workers).toHaveLength(2);
            expect(workers[1].postMessage).toHaveBeenCalledOnce();
            expect(run).toHaveBeenCalledOnce();
            expect(complete).toHaveBeenCalledOnce();
            expect(window.scene).toBe(scene);
        } finally {
            renderer.componentWillUnmount();
            client.dispose();
            if (originalWorker) {
                Object.defineProperty(globalThis, "Worker", originalWorker);
            } else {
                delete (globalThis as Record<string, unknown>).Worker;
            }
            errors.mockRestore();
            vi.useRealTimers();
        }
    });

    it("does not close Inspector when Smart Assets already reopened it during a run", async () => {
        const globalState = createMockGlobalState();
        const component = new RenderingComponent({ globalState });
        const initialInspectorToken = createInspectorToken();
        const reopenedInspectorToken = createInspectorToken();
        const scene = {
            debugLayer: {
                isVisible: () => false,
            },
        };
        const engine = {
            scenes: [
                {
                    executeWhenReady: (callback: () => void) => callback(),
                },
            ],
            runRenderLoop: vi.fn(),
        };
        const canvas = {};
        const runner = {
            getPackSnapshot: () => ({ manifest: {} }),
            run: vi.fn(async () => {
                (component as unknown as { _inspectorV2Token: typeof reopenedInspectorToken })._inspectorV2Token = reopenedInspectorToken;
                return [scene, engine];
            }),
        };

        globalState.getRunnable = vi.fn(async () => runner) as GlobalState["getRunnable"];
        component.state = { preferInspector: true };
        (component as unknown as { _canvasRef: { current: typeof canvas }; _inspectorV2Token: typeof initialInspectorToken })._canvasRef.current = canvas;
        (component as unknown as { _inspectorV2Token: typeof initialInspectorToken })._inspectorV2Token = initialInspectorToken;

        await (component as unknown as { _compileAndRunAsync: () => Promise<void> })._compileAndRunAsync();

        expect(initialInspectorToken.dispose).toHaveBeenCalledOnce();
        expect(reopenedInspectorToken.dispose).not.toHaveBeenCalled();
    });

    it("shows the wait ring after a missing Smart Asset replacement is selected", async () => {
        const globalState = createMockGlobalState();
        const waitRingValues: boolean[] = [];
        globalState.onDisplayWaitRingObservable.add((value) => {
            waitRingValues.push(value);
        });
        const component = new RenderingComponent({ globalState });
        const scene = {
            debugLayer: {
                isVisible: () => false,
            },
        };
        const replacementFile = new File(["mock"], "replacement.glb");
        (globalThis as unknown as { INSPECTOR: unknown }).INSPECTOR = {
            ShowInspector: vi.fn(),
            inspectorAssetNotFoundHandler: vi.fn(async () => replacementFile),
        };
        (component as unknown as { _inspectorV2Token: ReturnType<typeof createInspectorToken> })._inspectorV2Token = createInspectorToken();

        const replacement = await (
            component as unknown as {
                _resolveMissingSmartAssetWithInspectorAsync: (scene: typeof scene, key: string, expectedUrl: string) => Promise<string | File | null>;
            }
        )._resolveMissingSmartAssetWithInspectorAsync(scene, "missing-asset", "missing-asset.glb");

        expect(replacement).toBe(replacementFile);
        expect(waitRingValues).toContain(true);
    });
});
