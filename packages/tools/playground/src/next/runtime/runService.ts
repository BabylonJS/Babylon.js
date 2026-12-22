import { type IDisposable } from "core/index";
import { Deferred } from "core/Misc/deferred";
import { Observable } from "core/Misc/observable";

import { type EffectiveBackend } from "../contracts/document";
import { type HostToRunnerMessage, type IExecutionSnapshot, type IRunError, RunnerProtocolVersion, type RunnerToHostMessage, type RunState } from "../contracts/runner";
import { type IConsoleEntry, type IRunService } from "../contracts/services";
import { CreateHostRunnerBridge, type IRunnerBridge } from "./bridge";

const StartupTimeoutMs = 30_000;
const DisposeTimeoutMs = 1_000;
const ConsoleHistoryLimit = 200;
const ErrorHistoryLimit = 200;

interface IRunFrame {
    element: HTMLIFrameElement;
    bridge: IRunnerBridge<HostToRunnerMessage>;
}

interface IRun {
    startup: Deferred<void>;
    snapshot?: IExecutionSnapshot;
    frame?: IRunFrame;
    startupTimer?: ReturnType<typeof setTimeout>;
    disposal?: Deferred<IRunError | undefined>;
    started?: boolean;
}

/** Host-side owner of the preview frame and its run lifecycle. */
export class RunService implements IRunService, IDisposable {
    private readonly _onChanged = new Observable<void>();
    private readonly _onConsoleChanged = new Observable<void>();
    private readonly _onErrorsChanged = new Observable<void>();
    private _attachment?: { container: HTMLElement };
    private _run?: IRun;
    // A replacement may prepare immediately, but never mounts until the previous frame is removed.
    private _retirement = Promise.resolve();
    private _nextRunId = 0;
    private _nextConsoleId = 0;
    private _state: RunState = "idle";
    private _errors: readonly IRunError[] = [];
    private _console: readonly IConsoleEntry[] = [];
    private _fps?: number;
    private _backend?: EffectiveBackend;
    private _consoleNotificationQueued = false;

    /**
     * Creates a run service without mounting a frame.
     * @param _runnerUrl Runner entry URL, resolved relative to the preview page.
     */
    constructor(private readonly _runnerUrl: string = import.meta.env.VITE_PLAYGROUND_RUNNER_URL ?? "runner.html") {}

    /** {@inheritDoc IRunService.state} */
    public get state() {
        return this._state;
    }

    /** {@inheritDoc IRunService.errors} */
    public get errors() {
        return this._errors;
    }

    /** {@inheritDoc IRunService.console} */
    public get console() {
        return this._console;
    }

    /** {@inheritDoc IRunService.fps} */
    public get fps() {
        return this._fps;
    }

    /** {@inheritDoc IRunService.backend} */
    public get backend() {
        return this._backend;
    }

    /** {@inheritDoc IRunService.onChanged} */
    public get onChanged(): IRunService["onChanged"] {
        return this._onChanged;
    }

    /** {@inheritDoc IRunService.onConsoleChanged} */
    public get onConsoleChanged(): IRunService["onConsoleChanged"] {
        return this._onConsoleChanged;
    }

    /** {@inheritDoc IRunService.onErrorsChanged} */
    public get onErrorsChanged(): IRunService["onErrorsChanged"] {
        return this._onErrorsChanged;
    }

    /**
     * Attaches the preview pane and retires any previous attachment's run.
     * @param container Element that will own the frame.
     * @returns Detaches this attachment if it is still current.
     */
    public attach(container: HTMLElement): () => void {
        const attachment = { container };
        this._attachment = attachment;
        this._stopCurrentRun();
        return () => {
            if (this._attachment === attachment) {
                this._attachment = undefined;
                this._stopCurrentRun();
            }
        };
    }

    /**
     * Replaces the active run. Resolves at first running state, failure, or cancellation.
     * @param snapshot Execution input to send once the runner is ready.
     */
    public async runAsync(snapshot: IExecutionSnapshot): Promise<void> {
        const previous = this._run;
        const run: IRun = { startup: new Deferred<void>(), snapshot };
        this._run = run;
        this._retire(previous);
        this._errors = [];
        this._console = [];
        this._onErrorsChanged.notifyObservers();
        this._queueConsoleChanged();
        const attachment = this._attachment;
        this._setState("preparing");
        void this._mountAsync(run, attachment?.container);
        await run.startup.promise;
    }

    /** {@inheritDoc IRunService.stopAsync} */
    public async stopAsync(): Promise<void> {
        this._stopCurrentRun();
        await this._retirement;
    }

    /** {@inheritDoc IRunService.clearConsole} */
    public clearConsole(): void {
        this._console = [];
        this._queueConsoleChanged();
    }

    /**
     * Updates Inspector visibility for the active running frame.
     * @param visible Whether to show the Inspector.
     */
    public async setInspectorVisibleAsync(visible: boolean): Promise<void> {
        if (this._state === "running") {
            this._run?.frame?.bridge.post({ type: "setInspectorVisible", visible });
        }
    }

    /** Stops the run and releases the service's observers. */
    public dispose(): void {
        this._attachment = undefined;
        this._onChanged.clear();
        this._onConsoleChanged.clear();
        this._onErrorsChanged.clear();
        this._stopCurrentRun();
    }

    private async _mountAsync(run: IRun, container: HTMLElement | undefined): Promise<void> {
        await this._retirement;
        if (run.disposal) {
            return;
        }

        const host = container?.ownerDocument.defaultView;
        if (!container || !host) {
            this._fail(run, { phase: "load", message: "Attach a preview pane before starting a Playground run." });
            return;
        }

        const element = container.ownerDocument.createElement("iframe");
        try {
            const url = new URL(this._runnerUrl, host.location.href);
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
                throw new Error("The Playground runner requires an HTTP(S) URL without credentials.");
            }

            const runId = String(++this._nextRunId);
            const nonce = Array.from(host.crypto.getRandomValues(new Uint32Array(4)), (word) => word.toString(16).padStart(8, "0")).join("");
            url.hash = new URLSearchParams({ hostOrigin: host.location.origin, runId, nonce }).toString();
            element.setAttribute("sandbox", "allow-scripts allow-pointer-lock");
            element.setAttribute("allow", "autoplay; fullscreen; gamepad; xr-spatial-tracking");
            element.referrerPolicy = "no-referrer";
            element.title = "Playground preview";
            Object.assign(element.style, { display: "block", width: "100%", height: "100%", border: "0" });
            element.src = url.href;
            container.appendChild(element);
            const runnerWindow = element.contentWindow;
            if (!runnerWindow) {
                throw new Error("Could not open the Playground runner frame.");
            }
            const bridge = CreateHostRunnerBridge({
                runId,
                nonce,
                eventWindow: host,
                runnerWindow,
                runnerOrigin: "null",
                onMessage: (message) => this._onMessage(run, message),
                onProtocolMismatch: (version) => this._onProtocolMismatch(run, version),
            });
            run.frame = { element, bridge };
        } catch (error) {
            element.remove();
            this._fail(run, { phase: "load", message: String(error) });
            return;
        }

        run.startupTimer = setTimeout(() => this._fail(run, { phase: "load", message: "The Playground runner timed out before starting." }), StartupTimeoutMs);
    }

    private _onProtocolMismatch(run: IRun, version: number): void {
        const frame = run.frame;
        if (!run.snapshot || !frame) {
            return;
        }

        frame.bridge.dispose();
        frame.element.remove();
        run.frame = undefined;
        this._fail(run, {
            phase: "load",
            message: `Incompatible Playground runner protocol: expected ${RunnerProtocolVersion}, received ${version}. Reload the Playground and try again.`,
        });
    }

    private _onMessage(run: IRun, message: RunnerToHostMessage): void {
        if (run.disposal) {
            if (message.type === "disposed") {
                run.disposal.resolve(undefined);
            } else if (message.type === "error" && message.error.phase === "dispose") {
                run.disposal.resolve(message.error);
            }
            return;
        }

        if (run.snapshot) {
            const frame = run.frame;
            if (message.type === "ready" && frame) {
                const snapshot = run.snapshot;
                try {
                    frame.bridge.post({ type: "run", snapshot });
                    run.snapshot = undefined;
                    run.started = true;
                } catch (error) {
                    this._fail(run, { phase: "load", message: String(error) });
                }
            } else if (message.type === "error" && message.error.phase === "load") {
                this._fail(run, message.error);
            }
            return;
        }

        switch (message.type) {
            case "state":
                if (message.state === "running" && this._state === "preparing") {
                    clearTimeout(run.startupTimer);
                    run.startup.resolve();
                    this._backend = message.backend;
                    this._setState("running");
                } else if (message.state === "failed" || message.state === "stopped") {
                    this._retire(run);
                    this._setState(message.state);
                }
                break;
            case "error":
                this._appendError(message.error);
                this._onChanged.notifyObservers();
                break;
            case "console":
                this._console = [...this._console.slice(1 - ConsoleHistoryLimit), { id: ++this._nextConsoleId, level: message.level, text: message.text, timestamp: Date.now() }];
                this._queueConsoleChanged();
                break;
            case "stats":
                if (this._state === "running" && this._fps !== message.fps) {
                    this._fps = message.fps;
                    this._onChanged.notifyObservers();
                }
                break;
        }
    }

    private _stopCurrentRun(): void {
        if (this._run && !this._run.disposal) {
            this._retire(this._run);
            this._setState("stopped");
        }
    }

    private _retire(run: IRun | undefined): void {
        if (!run || run.disposal) {
            return;
        }
        run.disposal = new Deferred<IRunError | undefined>();
        run.snapshot = undefined;
        clearTimeout(run.startupTimer);
        run.startup.resolve();
        const frame = run.frame;
        run.frame = undefined;
        if (frame) {
            if (run.started) {
                this._retirement = this._disposeFrameAsync(run, frame, run.disposal);
            } else {
                frame.bridge.dispose();
                frame.element.remove();
                run.disposal.resolve(undefined);
                this._retirement = Promise.resolve();
            }
        }
    }

    private async _disposeFrameAsync(run: IRun, { element, bridge }: IRunFrame, disposal: Deferred<IRunError | undefined>): Promise<void> {
        const timeout = setTimeout(() => disposal.resolve({ phase: "dispose", message: "The Playground runner did not acknowledge disposal." }), DisposeTimeoutMs);
        let error: IRunError | undefined;
        try {
            try {
                bridge.post({ type: "stop" });
            } catch (reason) {
                disposal.resolve({ phase: "dispose", message: String(reason) });
            }
            error = await disposal.promise;
        } finally {
            clearTimeout(timeout);
            bridge.dispose();
            element.remove();
        }
        if (error && this._run === run) {
            this._appendError(error);
            this._onChanged.notifyObservers();
        }
    }

    private _fail(run: IRun, error: IRunError): void {
        this._appendError(error);
        this._retire(run);
        this._setState("failed");
    }

    private _appendError(error: IRunError): void {
        this._errors = [...this._errors.slice(1 - ErrorHistoryLimit), error];
        this._onErrorsChanged.notifyObservers();
    }

    private _queueConsoleChanged(): void {
        if (this._consoleNotificationQueued) {
            return;
        }
        this._consoleNotificationQueued = true;
        queueMicrotask(() => {
            this._consoleNotificationQueued = false;
            this._onConsoleChanged.notifyObservers();
        });
    }

    private _setState(state: RunState): void {
        this._state = state;
        if (state !== "running") {
            this._fps = undefined;
            this._backend = undefined;
        }
        this._onChanged.notifyObservers();
    }
}
