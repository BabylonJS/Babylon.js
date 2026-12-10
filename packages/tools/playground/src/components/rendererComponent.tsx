/* eslint-disable @typescript-eslint/naming-convention */
/* eslint-disable github/no-then */
/* eslint-disable @typescript-eslint/no-floating-promises */
import * as React from "react";
import { type GlobalState, RuntimeMode, type InspectorV2Module, type IRunOptions } from "../globalState";
import { Utilities } from "../tools/utilities";
import { DownloadManager } from "../tools/downloadManager";
import { AddFileRevision } from "../tools/localSession";
import { type InspectorToken } from "inspector/inspector";
import { type InspectableToken } from "inspector/inspectable";
import { type ModularBridgeToken } from "inspector/index";

import {
    Engine,
    EngineStore,
    WebGPUEngine,
    LastCreatedAudioEngine,
    Logger,
    AddSmartAssetManagerCreatedObserver,
    type Nullable,
    type Observer,
    type Scene,
    type SmartAssetManager,
    type ThinEngine,
} from "@dev/core";

import { MakePlaygroundCommandServiceDefinition } from "../tools/playgroundCommandService";
import "../scss/rendering.scss";

const RunnableCreationTimeoutMs = 15000;
const SceneRunTimeoutMs = 30000;

interface IRenderingComponentProps {
    globalState: GlobalState;
}

interface IRenderingComponentState {
    preferInspector: boolean;
}

type RunRequest = IRunOptions & { automatic: boolean };

/**
 *
 */
export class RenderingComponent extends React.Component<IRenderingComponentProps, IRenderingComponentState> {
    /** Engine instance for current run */
    private _engine!: Nullable<Engine>;
    /** Active scene */
    private _scene!: Nullable<Scene>;
    private _canvasRef: React.RefObject<HTMLCanvasElement>;
    private _downloadManager: DownloadManager;
    private _inspectorFallback: boolean = false;
    private _inspectorV2Token: Nullable<InspectorToken> = null;
    private _inspectableToken: Nullable<InspectableToken> = null;
    private _bridgeToken: Nullable<ModularBridgeToken> = null;
    private _smartAssetManagerCreatedObserver: Nullable<Observer<SmartAssetManager>> = null;
    private _unsupportedDocumentObserver: Nullable<Observer<string | null>>;

    /**
     * Create the rendering component.
     * @param props Props
     */
    public constructor(props: IRenderingComponentProps) {
        super(props);
        this._canvasRef = React.createRef();
        this.state = {
            preferInspector: false,
        };

        // Create the global handleException
        (window as any).handleException = (e: Error) => {
            // eslint-disable-next-line no-console
            console.error(e);
            this.props.globalState.onErrorObservable.notifyObservers(e);
        };

        this.props.globalState.onRunRequiredObservable.add((options) => {
            this.props.globalState.doNotRun = false;
            this._requestRun({ ...options, automatic: false });
        });

        this.props.globalState.onEditorContentReadyObservable.add((options) => {
            this._requestRun({ ...options, automatic: true });
        });

        this._unsupportedDocumentObserver = this.props.globalState.onUnsupportedPlaygroundDocumentChangedObservable.add((message) => {
            if (message) {
                this._activeRunId++;
                this._activeRunAbortController?.abort(new Error(message));
                this._queuedRun = undefined;
            }
        });

        this._downloadManager = new DownloadManager(this.props.globalState);
        this.props.globalState.onDownloadRequiredObservable.add(() => {
            if (!this._engine) {
                return;
            }
            this._downloadManager.downloadAsync();
        });

        this.props.globalState.onInspectorRequiredObservable.add(async () => {
            if (!this._scene) {
                return;
            }

            // support for older versions
            // openedPanes was not available until 7.44.0, so we need to fallback to the inspector's _OpenedPane property
            if (this._scene.debugLayer.openedPanes === undefined) {
                this._inspectorFallback = true;
            }

            // fallback?
            if (this._inspectorFallback) {
                const debugLayer: any = this._scene.debugLayer;
                debugLayer.openedPanes = debugLayer.BJSINSPECTOR?.Inspector?._OpenedPane || 0;
            }

            this.setState({
                preferInspector: true,
            });

            // Inspector v2 should not be disposed during a React render, so just wait one JS frame.
            await Promise.resolve();

            if (this._inspectorV2Token) {
                void this._inspectorV2Token.dispose();
                this._inspectorV2Token = null;
            } else if (this._scene.debugLayer.openedPanes !== 0) {
                this._scene.debugLayer.hide();
            } else {
                await this._showInspectorAsync();
            }
        });

        this.props.globalState.onFullcreenRequiredObservable.add(() => {
            this._engine?.switchFullscreen(false);
        });

        this.props.globalState.onThemeChangedObservable.add(() => {
            if (this._inspectorV2Token) {
                void this._inspectorV2Token.dispose();
                this._showInspectorAsync();
            }
        });

        window.addEventListener("resize", () => {
            if (!this._engine) {
                return;
            }

            this._engine.resize();
        });

        window.addEventListener("error", this._saveError);

        // Bridge SmartAssetManager onAssetNotFound to the Inspector prompt.
        // Registered for the lifetime of the component (rather than per-run) so
        // SAMs created asynchronously - after runner.run() returns, e.g. from
        // a setTimeout, deferred load, or user interaction - still get bridged.
        // The `if (!manager.onAssetNotFound)` guard makes re-fires across runs safe.
        if (typeof AddSmartAssetManagerCreatedObserver === "function") {
            this._smartAssetManagerCreatedObserver = AddSmartAssetManagerCreatedObserver((manager: SmartAssetManager) => {
                if (!manager.onAssetNotFound) {
                    manager.onAssetNotFound = async (key, expectedUrl) => await this._resolveMissingSmartAssetWithInspectorAsync(manager.scene, key, expectedUrl);
                }
            });
        }
    }

    /**
     * React lifecycle hook that runs when the component unmounts.
     */
    public override componentWillUnmount() {
        this._activeRunId++;
        this._activeRunAbortController?.abort(new Error("RenderingComponent unmounted."));
        this._activeRunAbortController = null;
        this._unsupportedDocumentObserver?.remove(true);
        this._smartAssetManagerCreatedObserver?.remove();
        this._smartAssetManagerCreatedObserver = null;
    }

    private _ensureBridge() {
        if (this._bridgeToken && !this._bridgeToken.isDisposed) {
            return;
        }
        const inspectorV2Module: InspectorV2Module | undefined = (globalThis as any).INSPECTOR;
        if (inspectorV2Module?.MakeModularBridge) {
            this._bridgeToken = inspectorV2Module.MakeModularBridge({
                autoEnable: location.search.includes("inspectable"),
                serviceDefinitions: [MakePlaygroundCommandServiceDefinition(this.props.globalState, inspectorV2Module)],
            });
        }
    }

    private _ensureInspectable(scene: Scene | null = this._scene) {
        if (this._inspectableToken && !this._inspectableToken.isDisposed) {
            return;
        }
        if (!scene) {
            return;
        }
        this._ensureBridge();
        if (!this._bridgeToken) {
            return;
        }
        const inspectorV2Module: InspectorV2Module | undefined = (globalThis as any).INSPECTOR;
        if (inspectorV2Module?.StartInspectable) {
            this._inspectableToken = inspectorV2Module.StartInspectable(scene, {
                bridgeToken: this._bridgeToken,
            });
        }
    }

    private async _showInspectorAsync(scene: Scene | null = this._scene) {
        if (scene) {
            const inspectorV2Module: InspectorV2Module | undefined = (globalThis as any).INSPECTOR;
            if (inspectorV2Module?.ShowInspector) {
                this._ensureInspectable(scene);
                const options = {
                    ...inspectorV2Module.ConvertOptions({
                        embedMode: true,
                    }),
                    showThemeSelector: false,
                    themeMode: Utilities.ReadStringFromStore("theme", "Light") === "Dark" ? "dark" : "light",
                } as const;
                this._inspectorV2Token = inspectorV2Module.ShowInspector(scene, options);
            } else {
                await scene.debugLayer.show({
                    embedMode: true,
                });
            }
        }
    }

    /**
     * Bridges Smart Asset missing-file requests to the Inspector's locate/skip prompt.
     *
     * Opens Inspector v2 if it isn't already open, then forwards the prompt request to
     * `inspectorAssetNotFoundHandler`. When the user picks a replacement, the wait ring
     * is shown to indicate the new asset is loading; the ring is hidden by the rest of
     * the run pipeline once loading completes (downstream `onRunExecutedObservable`
     * handlers and `_finishRun()` clear it via `onDisplayWaitRingObservable`).
     * @param scene - The scene that owns the missing asset's manager.
     * @param key - The smart asset key that was not found.
     * @param expectedUrl - The URL that failed to load.
     * @returns A replacement URL, File, or null to skip the asset.
     */
    private async _resolveMissingSmartAssetWithInspectorAsync(scene: Scene, key: string, expectedUrl: string): Promise<string | File | null> {
        const inspectorV2Module: InspectorV2Module | undefined = (globalThis as any).INSPECTOR;
        if (!inspectorV2Module?.ShowInspector || !inspectorV2Module.inspectorAssetNotFoundHandler) {
            Logger.Warn("Playground: Inspector v2 is required to resolve missing Smart Assets.");
            return null;
        }

        if (!this._inspectorV2Token) {
            this.setState({ preferInspector: true });
            await Promise.resolve();
            await this._showInspectorAsync(scene);
        }

        const replacementAsset = await inspectorV2Module.inspectorAssetNotFoundHandler(key, expectedUrl);
        if (replacementAsset) {
            this.props.globalState.onDisplayWaitRingObservable.notifyObservers(true);
        }
        return replacementAsset;
    }

    private _saveError = (_err: ErrorEvent) => {
        // no-op placeholder retained for backward compatibility
    };

    private _notifyError(message: string) {
        this._activeRunId++;
        this._activeRunAbortController?.abort(new Error(message));
        this._activeRunAbortController = null;
        this.props.globalState.onErrorObservable.notifyObservers({
            message: message,
        });
        this._finishRun();
    }

    private _failRun(error: unknown, fallbackMessage: string) {
        // Invalidate any in-flight background diagnostics and cancel in-flight compilation
        // for this failed run so stale diagnostics cannot overwrite the fatal error banner
        // and an abandoned compile cannot stall the compiler worker.
        this._activeRunId++;
        const normalizedError = error instanceof Error ? error : new Error(fallbackMessage);
        this._activeRunAbortController?.abort(normalizedError);
        this._activeRunAbortController = null;
        (window as any).handleException(normalizedError);
        this._disposeTransientResources();
        this._finishRun();
    }

    // eslint-disable-next-line @typescript-eslint/promise-function-async
    private _withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutError: Error) {
        return new Promise<T>((resolve, reject) => {
            const timeoutHandle = window.setTimeout(() => {
                reject(timeoutError);
            }, timeoutMs);

            promise.then(
                (value) => {
                    window.clearTimeout(timeoutHandle);
                    resolve(value);
                },
                (error) => {
                    window.clearTimeout(timeoutHandle);
                    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
                    reject(error);
                }
            );
        });
    }

    private _preventReentrancy = false;
    private _queuedRun: (RunRequest & { generation: number }) | undefined;
    private _activeRunId = 0;
    private _activeRunAbortController: AbortController | null = null;

    private _lastEngineKind: "webgpu" | "webgl2" | "webgl" | null = null;

    private _hardResetCanvas = () => {
        const old = this._canvasRef.current!;
        const parent = old.parentElement!;
        const fresh = old.cloneNode(false) as HTMLCanvasElement;
        fresh.id = old.id;
        fresh.className = old.className;
        fresh.width = old.width;
        fresh.height = old.height;
        parent.replaceChild(fresh, old);
        (this._canvasRef as any).current = fresh;
        (window as any).canvas = fresh;
    };

    private _canAutoRun() {
        const { doNotRun, runtimeMode } = this.props.globalState;
        return !doNotRun && (runtimeMode !== RuntimeMode.Editor || Utilities.ReadBoolFromStore("auto-run", true));
    }

    private _requestRun(request: RunRequest) {
        const state = this.props.globalState;
        if (state.unsupportedPlaygroundDocument) {
            return;
        }
        if (request.automatic && !this._canAutoRun()) {
            if (!this._preventReentrancy) {
                this.props.globalState.onDisplayWaitRingObservable.notifyObservers(false);
            }
            return;
        }

        if (this._preventReentrancy) {
            if (
                !this._queuedRun ||
                this._queuedRun.generation !== state.documentGeneration ||
                (this._queuedRun.automatic && !request.automatic) ||
                (this._queuedRun.automatic === request.automatic && this._queuedRun.skipDiagnostics && !request.skipDiagnostics)
            ) {
                this._queuedRun = { ...request, generation: state.documentGeneration };
            }
            return;
        }

        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        this._compileAndRunAsync(request);
    }

    private _finishRun(hideWaitRing = true) {
        this._preventReentrancy = false;

        const nextRun = this._queuedRun;
        this._queuedRun = undefined;
        const state = this.props.globalState;
        if (nextRun && nextRun.generation === state.documentGeneration && (!nextRun.automatic || this._canAutoRun())) {
            // Schedule the replay after the current stack unwinds so observers finish
            // handling the completed run before we start the queued one.
            const runId = this._activeRunId;
            queueMicrotask(() => {
                if (runId === this._activeRunId && nextRun.generation === state.documentGeneration) {
                    this._requestRun(nextRun);
                }
            });
            return false;
        }

        if (hideWaitRing) {
            this.props.globalState.onDisplayWaitRingObservable.notifyObservers(false);
        }
        return true;
    }

    private _disposeTransientResources() {
        try {
            this._scene = null;
            this._engine = null;

            const globalObject = window as any;
            delete globalObject.engine;
            delete globalObject.scene;
            delete globalObject.initFunction;

            while (EngineStore.Instances.length) {
                EngineStore.Instances[0].dispose();
            }

            let audioEngine;
            while ((audioEngine = LastCreatedAudioEngine())) {
                audioEngine.dispose();
            }
        } catch {
            // Best effort cleanup after a failed or timed-out run.
        }
    }

    private async _compileAndRunAsync(runOptions?: RunRequest) {
        this._preventReentrancy = true;
        const runId = ++this._activeRunId;
        this._activeRunAbortController?.abort(new Error("Superseded by a newer run."));
        const runAbortController = new AbortController();
        this._activeRunAbortController = runAbortController;
        const { signal } = runAbortController;
        const isRunActive = () => this._activeRunId === runId && !signal.aborted;
        try {
            await this._runAsync(runOptions, signal, isRunActive);
        } finally {
            if (signal.aborted && this._activeRunAbortController === runAbortController) {
                this._activeRunAbortController = null;
                this.props.globalState.onLegacyRuntimeStalledObservable.notifyObservers(false);
                this._finishRun(!this.props.globalState.loadingCodeInProgress);
            }
        }
    }

    private async _runAsync(runOptions: RunRequest | undefined, signal: AbortSignal, isRunActive: () => boolean) {
        this.props.globalState.onErrorObservable.notifyObservers(null);

        const webgpuPromise = WebGPUEngine ? WebGPUEngine.IsSupportedAsync : Promise.resolve(false);
        const webGPUSupported = await webgpuPromise;

        if (!isRunActive()) {
            return;
        }
        // Recheck after the capability probe, before tearing down the current preview.
        if (runOptions?.automatic && !this._canAutoRun()) {
            this._activeRunAbortController = null;
            this._finishRun();
            return;
        }

        const displayInspector = this._inspectorV2Token || this._scene?.debugLayer.isVisible();
        await this._inspectorV2Token?.dispose();
        if (!isRunActive()) {
            return;
        }
        this._inspectorV2Token = null;

        this._inspectableToken?.dispose();
        this._inspectableToken = null;

        let useWebGPU = location.search.indexOf("webgpu") !== -1 && webGPUSupported;
        let forceWebGL1 = false;
        const configuredEngine = Utilities.ReadStringFromStore("engineVersion", "WebGL2", true);

        switch (configuredEngine) {
            case "WebGPU":
                useWebGPU = webGPUSupported;
                break;
            case "WebGL":
                forceWebGL1 = true;
                break;
        }

        try {
            while (EngineStore.Instances.length) {
                EngineStore.Instances[0].dispose();
            }
            let audioEngine;
            while ((audioEngine = LastCreatedAudioEngine())) {
                audioEngine.dispose();
            }
        } catch {
            // just ignore
        }

        this._engine = null;

        try {
            // Set up the global object ("window" and "this" for user code).
            // Delete (or rewrite) previous-run globals to avoid confusion.
            const globalObject = window as any;
            delete globalObject.engine;
            delete globalObject.scene;
            delete globalObject.initFunction;

            const canvas = this._canvasRef.current!;
            globalObject.canvas = canvas;

            // Define startRenderLoop once (PG_V2 + legacy) before any bootstrap uses it
            globalObject.startRenderLoop = (engine: Engine, canvasEl: HTMLCanvasElement) => {
                engine.runRenderLoop(() => {
                    if (!this._scene || !this._engine) {
                        return;
                    }

                    if (this.props.globalState.runtimeMode === RuntimeMode.Editor && window.innerWidth > this.props.globalState.MobileSizeTrigger) {
                        if (canvasEl.width !== canvasEl.clientWidth || canvasEl.height !== canvasEl.clientHeight) {
                            this._engine.resize();
                        }
                    }

                    if (this._scene.activeCamera || this._scene.frameGraph || (this._scene.activeCameras && this._scene.activeCameras.length > 0)) {
                        this._scene.render();
                    }

                    // Update FPS if camera is not a webxr camera
                    if (!(this._scene.activeCamera && this._scene.activeCamera.getClassName && this._scene.activeCamera.getClassName() === "WebXRCamera")) {
                        if (this.props.globalState.runtimeMode !== RuntimeMode.Full) {
                            this.props.globalState.fpsElement.textContent = this._engine.getFps().toFixed() + " fps";
                        }
                    }
                });
            };
            const desiredKind: "webgpu" | "webgl2" | "webgl" = useWebGPU ? "webgpu" : forceWebGL1 ? "webgl" : "webgl2";

            if (this._lastEngineKind && this._lastEngineKind !== desiredKind) {
                this._hardResetCanvas();
            }
            this._lastEngineKind = desiredKind;
            if (useWebGPU) {
                globalObject.createDefaultEngine = async function () {
                    try {
                        const engine = new WebGPUEngine(canvas, {
                            enableAllFeatures: true,
                            setMaximumLimits: true,
                            enableGPUDebugMarkers: true,
                        });
                        await engine.initAsync();
                        return engine;
                    } catch (e) {
                        // eslint-disable-next-line no-console
                        console.error("The Playground could not create a WebGPU engine instance. Make sure WebGPU is supported by your browser.");
                        // eslint-disable-next-line no-console
                        console.error(e);
                        return null;
                    }
                };
            } else {
                globalObject.createDefaultEngine = function () {
                    return new Engine(canvas, true, {
                        disableWebGL2Support: forceWebGL1,
                        preserveDrawingBuffer: true,
                        stencil: true,
                    });
                };
            }
            // Bound startup waits so a hung module import / engine init cannot leave the
            // playground permanently stuck behind the loading overlay.
            let runner;
            try {
                runner = await this._withTimeout(
                    this.props.globalState.getRunnable!({
                        skipDiagnostics: runOptions?.skipDiagnostics,
                        isRunActive,
                        signal,
                    }),
                    RunnableCreationTimeoutMs,
                    new Error("The playground timed out while preparing the runnable.")
                );
                if (!isRunActive()) {
                    return;
                }
                if (runner) {
                    // Local file revision storage for #{snippetId}#local support
                    AddFileRevision(this.props.globalState, runner!.getPackSnapshot().manifest);
                }
            } catch (e) {
                if (isRunActive()) {
                    this._failRun(e, "The playground timed out while preparing the runnable.");
                }
                return;
            }

            (window as any).engine = this._engine;

            const createEngineAsync = async () => {
                const desiredKind: "webgpu" | "webgl2" | "webgl" = useWebGPU ? "webgpu" : forceWebGL1 ? "webgl" : "webgl2";

                if (this._lastEngineKind && this._lastEngineKind !== desiredKind) {
                    this._hardResetCanvas();
                }
                this._lastEngineKind = desiredKind;
                let engine: Engine | null = null;
                if (useWebGPU) {
                    try {
                        const wgpu = new WebGPUEngine(this._canvasRef.current!, { enableAllFeatures: true, setMaximumLimits: true, enableGPUDebugMarkers: true });
                        await wgpu.initAsync();
                        engine = wgpu as any;
                    } catch {
                        Logger.Warn("WebGPU not supported. Falling back to WebGL.");
                    }
                }
                if (!engine) {
                    engine = new Engine(this._canvasRef.current, true, {
                        disableWebGL2Support: forceWebGL1,
                        preserveDrawingBuffer: true,
                        stencil: true,
                    });
                }
                return engine;
            };
            (window as any).canvas = canvas;

            let sceneResult: Scene | null = null;
            let createdEngine: ThinEngine | null = null;

            const sceneRun = runner.run(createEngineAsync, canvas, signal);
            const sceneTimeout = new Error("The playground timed out while running the scene.");
            try {
                [sceneResult, createdEngine] = await this._withTimeout(sceneRun, SceneRunTimeoutMs, sceneTimeout);
            } catch (err) {
                if (isRunActive()) {
                    this._failRun(err, "The playground timed out while running the scene.");
                } else {
                    // Aborting does not stop user code that can still access the shared window globals.
                    if (this._activeRunAbortController?.signal === signal && err === sceneTimeout) {
                        this.props.globalState.onLegacyRuntimeStalledObservable.notifyObservers(true);
                    }
                    await Promise.allSettled([sceneRun]);
                }
                return;
            }
            if (!isRunActive()) {
                if (!createdEngine.isDisposed) {
                    createdEngine.dispose();
                }
                return;
            }
            this._engine = createdEngine as Engine;
            if (!sceneResult) {
                return this._notifyError("createScene export not found or returned null.");
            }

            this._scene = sceneResult as Scene;
            (window as any).scene = this._scene;
            (window as any).startRenderLoop(this._engine, canvas);

            // Start the inspectable bridge for the CLI if Inspector v2 is loaded.
            this._ensureInspectable();

            this._engine!.scenes[0]?.executeWhenReady(() => {
                if (isRunActive()) {
                    this.props.globalState.onRunExecutedObservable.notifyObservers();
                }
            });

            const isFinalRun = this._finishRun();

            // Rehydrate inspector
            if (isFinalRun && this.state.preferInspector && displayInspector && !this._inspectorV2Token && !this._scene.debugLayer.isVisible()) {
                await this._showInspectorAsync();
            }
            return;
        } catch (e) {
            if (isRunActive()) {
                this._failRun(e, "The playground failed to run.");
            }
        }
    }

    /**
     * Render canvas element
     * @returns Canvas element
     */
    public override render() {
        return <canvas id="renderCanvas" ref={this._canvasRef} className={this.props.globalState.runtimeMode === RuntimeMode.Full ? "fullscreen" : ""}></canvas>;
    }
}
