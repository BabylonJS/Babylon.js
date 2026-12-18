import { type IDisposable } from "../scene";

interface IWorkerInfo {
    workerPromise: Promise<Worker>;
    idle: boolean;
    timeoutId?: ReturnType<typeof setTimeout>;
}

/**
 * Helper class to push actions to a pool of workers.
 */
export class WorkerPool implements IDisposable {
    protected _workerInfos: Array<IWorkerInfo>;
    protected _pendingActions = new Array<(worker: Worker, onComplete: () => void) => void>();

    /**
     * Constructor
     * @param workers Array of workers to use for actions
     */
    constructor(workers: Array<Worker>) {
        this._workerInfos = workers.map((worker) => ({
            workerPromise: Promise.resolve(worker),
            idle: true,
        }));
    }

    /**
     * Terminates all workers and clears any pending actions.
     */
    public dispose(): void {
        for (const workerInfo of this._workerInfos) {
            // eslint-disable-next-line @typescript-eslint/no-floating-promises, github/no-then
            workerInfo.workerPromise.then((worker) => {
                worker.terminate();
            });
        }

        this._workerInfos.length = 0;
        this._pendingActions.length = 0;
    }

    /**
     * Pushes an action to the worker pool. If all the workers are active, the action will be
     * pended until a worker has completed its action.
     * @param action The action to perform. Call onComplete when the action is complete.
     * @param _onError Called instead of the action when the worker created for it fails to initialize (AutoReleaseWorkerPool)
     */
    public push(action: (worker: Worker, onComplete: () => void) => void, _onError?: (error: unknown) => void): void {
        if (!this._executeOnIdleWorker(action)) {
            this._pendingActions.push(action);
        }
    }

    protected _executeOnIdleWorker(action: (worker: Worker, onComplete: () => void) => void): boolean {
        for (const workerInfo of this._workerInfos) {
            if (workerInfo.idle) {
                this._execute(workerInfo, action);
                return true;
            }
        }

        return false;
    }

    protected _execute(workerInfo: IWorkerInfo, action: (worker: Worker, onComplete: () => void) => void): void {
        workerInfo.idle = false;
        // eslint-disable-next-line @typescript-eslint/no-floating-promises, github/no-then
        workerInfo.workerPromise.then((worker) => {
            action(worker, () => {
                const nextAction = this._pendingActions.shift();
                if (nextAction) {
                    this._execute(workerInfo, nextAction);
                } else {
                    workerInfo.idle = true;
                }
            });
        });
    }
}

/**
 * Options for AutoReleaseWorkerPool
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export interface AutoReleaseWorkerPoolOptions {
    /**
     * Idle time elapsed before workers are terminated, in milliseconds. A time setTimeout cannot hold (Infinity, or more than
     * 2^31 - 1 ms) keeps the workers until the pool is disposed.
     */
    idleTimeElapsedBeforeRelease: number;
}

// the longest delay setTimeout holds: a longer one runs at once
const MaxTimeoutDelay = 0x7fffffff;

/**
 * Similar to the WorkerPool class except it creates and destroys workers automatically with a maximum of `maxWorkers` workers.
 * Workers are terminated when it is idle for at least `idleTimeElapsedBeforeRelease` milliseconds.
 */
export class AutoReleaseWorkerPool extends WorkerPool {
    /**
     * Default options for the constructor.
     * Override to change the defaults.
     */
    public static DefaultOptions: AutoReleaseWorkerPoolOptions = {
        idleTimeElapsedBeforeRelease: 1000,
    };

    private readonly _maxWorkers: number;
    private readonly _createWorkerAsync: () => Promise<Worker>;
    private readonly _options: AutoReleaseWorkerPoolOptions;
    private readonly _pendingOnErrors = new WeakMap<(worker: Worker, onComplete: () => void) => void, (error: unknown) => void>();

    constructor(maxWorkers: number, createWorkerAsync: () => Promise<Worker>, options = AutoReleaseWorkerPool.DefaultOptions) {
        super([]);

        this._maxWorkers = maxWorkers;
        this._createWorkerAsync = createWorkerAsync;
        this._options = options;
    }

    /**
     * Pushes an action to the worker pool. The action runs on an idle worker if there is one; otherwise a worker is created for it
     * while the pool has fewer than its maximum, and otherwise it is queued until a worker becomes idle.
     * @param action The action to perform. Call onComplete when the action is complete.
     * @param onError Called instead of the action when the worker created for it fails to initialize (its promise rejects), or, once
     * the action was queued, when creating its worker throws. A worker that fails to initialize leaves the pool, and the next queued
     * action is dispatched again: to an idle worker, a new worker, or back to the queue. Creating a worker that throws during this
     * call still throws synchronously to the caller, even with onError.
     */
    public override push(action: (worker: Worker, onComplete: () => void) => void, onError?: (error: unknown) => void): void {
        if (onError) {
            // a function of its own for each submission, which keys its error callback while it waits in the queue
            const submittedAction = action;
            action = (worker, onComplete) => submittedAction(worker, onComplete);
            this._pendingOnErrors.set(action, onError);
        }
        this._submit(action, onError);
    }

    private _submit(action: (worker: Worker, onComplete: () => void) => void, onError?: (error: unknown) => void): void {
        if (!this._executeOnIdleWorker(action)) {
            if (this._workerInfos.length < this._maxWorkers) {
                const workerInfo: IWorkerInfo = {
                    workerPromise: this._createWorkerAsync(),
                    idle: false,
                };
                if (onError) {
                    // eslint-disable-next-line github/no-then
                    workerInfo.workerPromise = workerInfo.workerPromise.catch(async (error: unknown) => {
                        // A worker that failed to initialize runs no action: it leaves the pool, the submission gets the error, and the
                        // next pending action gets a worker of its own
                        const index = this._workerInfos.indexOf(workerInfo);
                        if (index !== -1) {
                            this._workerInfos.splice(index, 1);
                        }
                        onError(error);
                        this._submitNextPendingAction();
                        return await new Promise<Worker>(() => {});
                    });
                }
                this._workerInfos.push(workerInfo);
                this._execute(workerInfo, action);
            } else {
                this._pendingActions.push(action);
            }
        }
    }

    private _submitNextPendingAction(): void {
        let action: ((worker: Worker, onComplete: () => void) => void) | undefined;
        while ((action = this._pendingActions.shift())) {
            const onError = this._pendingOnErrors.get(action);
            try {
                this._submit(action, onError);
                return;
            } catch (error) {
                // its worker could not be created: the pending action gets the error, thrown asynchronously when it has no callback (as
                // a direct submission would throw it), and the next one is submitted
                if (onError) {
                    onError(error);
                } else {
                    setTimeout(() => {
                        throw error;
                    });
                }
            }
        }
    }

    protected override _execute(workerInfo: IWorkerInfo, action: (worker: Worker, onComplete: () => void) => void): void {
        // Reset the idle timeout.
        if (workerInfo.timeoutId) {
            clearTimeout(workerInfo.timeoutId);
            delete workerInfo.timeoutId;
        }

        super._execute(workerInfo, (worker, onComplete) => {
            action(worker, () => {
                onComplete();

                if (workerInfo.idle && this._options.idleTimeElapsedBeforeRelease <= MaxTimeoutDelay) {
                    // Schedule the worker to be terminated after the elapsed time.
                    workerInfo.timeoutId = setTimeout(() => {
                        // eslint-disable-next-line @typescript-eslint/no-floating-promises, github/no-then
                        workerInfo.workerPromise.then((worker) => {
                            worker.terminate();
                        });

                        const indexOf = this._workerInfos.indexOf(workerInfo);
                        if (indexOf !== -1) {
                            this._workerInfos.splice(indexOf, 1);
                        }
                    }, this._options.idleTimeElapsedBeforeRelease);
                }
            });
        });
    }
}
