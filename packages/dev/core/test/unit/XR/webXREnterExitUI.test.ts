/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines";
import { Scene } from "core/scene";
import { UniversalCamera } from "core/Cameras/universalCamera";
import { Vector3 } from "core/Maths/math.vector";
import { WebXREnterExitUI, type WebXREnterExitUIButton } from "core/XR/webXREnterExitUI";
import { WebXRExperienceHelper } from "core/XR/webXRExperienceHelper";
import { WebXRState, type WebXRRenderTarget } from "core/XR/webXRTypes";
import { type Nullable } from "core/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("WebXREnterExitUI", () => {
    let engine: NullEngine;
    let scene: Scene;
    let canvas: HTMLCanvasElement;
    let helper: WebXRExperienceHelper;
    let ui: Nullable<WebXREnterExitUI>;
    const originalXr = (navigator as any).xr;

    const createFakeSession = (endHandlers: Array<() => void>, onEndAsync?: (fireEnd: () => void) => Promise<void>) => {
        let onEnd: (() => void) | null = null;
        const space = {} as XRReferenceSpace;
        const viewerSpace = {} as XRReferenceSpace;
        return {
            addEventListener: vi.fn((event: string, cb: () => void) => {
                if (event === "end") {
                    onEnd = cb;
                    endHandlers.push(cb);
                }
            }),
            removeEventListener: vi.fn(),
            updateRenderState: vi.fn(),
            requestReferenceSpace: vi.fn(async (type: XRReferenceSpaceType) => (type === "viewer" ? viewerSpace : space)),
            requestAnimationFrame: vi.fn(() => 1),
            cancelAnimationFrame: vi.fn(),
            end: vi.fn(async () => {
                if (onEndAsync) {
                    await onEndAsync(() => onEnd?.());
                } else {
                    onEnd?.();
                }
            }),
            renderState: {},
        };
    };

    beforeEach(async () => {
        canvas = document.createElement("canvas");
        document.body.appendChild(canvas);
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        vi.spyOn(engine, "getInputElement").mockReturnValue(canvas);
        scene = new Scene(engine);
        scene.activeCamera = new UniversalCamera("nonVR", Vector3.Zero(), scene);
        (navigator as any).xr = {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            isSessionSupported: vi.fn().mockResolvedValue(true),
        };
        helper = await WebXRExperienceHelper.CreateAsync(scene);
        vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
        vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});
        vi.spyOn(helper as any, "_nonXRToXRCamera").mockImplementation(() => {});
        ui = null;
    });

    afterEach(() => {
        ui?.dispose();
        helper.dispose();
        scene.dispose();
        engine.dispose();
        canvas.remove();
        (navigator as any).xr = originalXr;
    });

    it.each([
        ["resolves", (resolve: (layer: XRWebGLLayer) => void) => resolve({ id: "layer-1" } as unknown as XRWebGLLayer)],
        ["rejects", (_resolve: (layer: XRWebGLLayer) => void, reject: (reason: unknown) => void) => reject(new Error("stale first initializer failed"))],
    ])(
        "does not reset the active button, mark it as an error, or call onError when a delayed first initializer %s after a successful UI retry",
        async (_label, settleFirstInit) => {
            const endHandlers: Array<() => void> = [];
            const session1 = createFakeSession(endHandlers);
            const session2 = createFakeSession(endHandlers);
            const requestSession = vi.fn().mockResolvedValueOnce(session1).mockResolvedValueOnce(session2);
            (navigator as any).xr.requestSession = requestSession;

            let markFirstInitStarted!: () => void;
            const firstInitStarted = new Promise<void>((resolve) => {
                markFirstInitStarted = resolve;
            });
            let resolveFirstInit!: (layer: XRWebGLLayer) => void;
            let rejectFirstInit!: (reason: unknown) => void;
            let initCalls = 0;
            const renderTarget: WebXRRenderTarget = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(() => {
                    initCalls++;
                    if (initCalls === 1) {
                        markFirstInitStarted();
                        return new Promise<XRWebGLLayer>((resolve, reject) => {
                            resolveFirstInit = resolve;
                            rejectFirstInit = reject;
                        });
                    }
                    return Promise.resolve({ id: "layer-2" } as unknown as XRWebGLLayer);
                }),
            };

            const onError = vi.fn();
            ui = await WebXREnterExitUI.CreateAsync(scene, helper, { renderTarget, onError });
            const button = ui.overlay.querySelector<HTMLButtonElement>(".babylonVRicon")!;
            expect(button).not.toBeNull();
            const originalTitle = button.title;

            const activeButtonHistory: Array<Nullable<WebXREnterExitUIButton>> = [];
            ui.activeButtonChangedObservable.add((activeButton) => {
                activeButtonHistory.push(activeButton);
            });

            // Capture the first enterXRAsync promise so we can deterministically wait for it to finish settling.
            const originalEnterXRAsync = helper.enterXRAsync;
            const enterPromises: Array<Promise<unknown>> = [];
            vi.spyOn(helper, "enterXRAsync").mockImplementation(function (this: WebXRExperienceHelper, ...args) {
                const promise = originalEnterXRAsync.apply(this, args);
                enterPromises.push(promise);
                return promise;
            });

            // Click 1 starts XR entry and pauses in the delayed first renderTarget initializer.
            button.click();
            await firstInitStarted;
            expect(helper.state).toBe(WebXRState.ENTERING_XR);
            expect(helper.sessionManager.session).toBe(session1);

            // Native session 1 ends before its initializer settles.
            endHandlers[0]();
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Click 2 retries through the UI, succeeds, and reaches IN_XR.
            button.click();
            await vi.waitFor(() => expect(activeButtonHistory[activeButtonHistory.length - 1]?.element).toBe(button));
            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session2, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(button.classList.contains("vrdisplaypresenting")).toBe(true);
            expect(button.classList.contains("xr-error")).toBe(false);
            const activeChangesBeforeLateSettlement = activeButtonHistory.length;

            // Now settle Click 1's delayed initializer and wait for its rejected enterXRAsync continuation to flush.
            settleFirstInit(resolveFirstInit, rejectFirstInit);
            await expect(enterPromises[0]).rejects.toThrow();
            await Promise.resolve();
            await Promise.resolve();

            // Click 2's active button and clean UI state must remain intact, and onError must not be called.
            expect(activeButtonHistory).toHaveLength(activeChangesBeforeLateSettlement);
            expect((ui as any)._activeButton?.element).toBe(button);
            expect(button.classList.contains("vrdisplaypresenting")).toBe(true);
            expect(button.classList.contains("xr-error")).toBe(false);
            expect(button.title).toBe(originalTitle);
            expect(onError).not.toHaveBeenCalled();
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(helper.sessionManager.session).toBe(session2);
        }
    );

    it("still resets the button, marks it as an error, and calls onError for a non-superseded failure", async () => {
        const endHandlers: Array<() => void> = [];
        const session1 = createFakeSession(endHandlers);
        (navigator as any).xr.requestSession = vi.fn().mockResolvedValueOnce(session1);

        const initError = new Error("render target initialization failed");
        const renderTarget: WebXRRenderTarget = {
            canvasContext: {} as WebGLRenderingContext,
            xrLayer: null,
            dispose: vi.fn(),
            initializeXRLayerAsync: vi.fn().mockRejectedValueOnce(initError),
        };

        const onError = vi.fn();
        ui = await WebXREnterExitUI.CreateAsync(scene, helper, { renderTarget, onError });
        const button = ui.overlay.querySelector<HTMLButtonElement>(".babylonVRicon")!;
        const originalTitle = button.title;

        button.click();
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

        expect(onError).toHaveBeenCalledWith(initError);
        expect((ui as any)._activeButton).toBeNull();
        expect(button.classList.contains("xr-error")).toBe(true);
        expect(button.title).toBe("Error entering XR session : " + originalTitle);
        expect(helper.state).toBe(WebXRState.NOT_IN_XR);
    });

    it("does not mark the button as an error or call onError when a delayed UI click is superseded by a programmatic helper entry", async () => {
        const endHandlers: Array<() => void> = [];
        const session1 = createFakeSession(endHandlers);
        const session2 = createFakeSession(endHandlers);
        (navigator as any).xr.requestSession = vi.fn().mockResolvedValueOnce(session1).mockResolvedValueOnce(session2);

        let markFirstInitStarted!: () => void;
        const firstInitStarted = new Promise<void>((resolve) => {
            markFirstInitStarted = resolve;
        });
        let rejectFirstInit!: (reason: unknown) => void;
        let initCalls = 0;
        const renderTarget: WebXRRenderTarget = {
            canvasContext: {} as WebGLRenderingContext,
            xrLayer: null,
            dispose: vi.fn(),
            initializeXRLayerAsync: vi.fn(() => {
                initCalls++;
                if (initCalls === 1) {
                    markFirstInitStarted();
                    return new Promise<XRWebGLLayer>((_resolve, reject) => {
                        rejectFirstInit = reject;
                    });
                }
                return Promise.resolve({ id: "layer-2" } as unknown as XRWebGLLayer);
            }),
        };

        const onError = vi.fn();
        ui = await WebXREnterExitUI.CreateAsync(scene, helper, { renderTarget, onError });
        const button = ui.overlay.querySelector<HTMLButtonElement>(".babylonVRicon")!;
        const originalTitle = button.title;

        const originalEnterXRAsync = helper.enterXRAsync;
        const enterPromises: Array<Promise<unknown>> = [];
        vi.spyOn(helper, "enterXRAsync").mockImplementation(function (this: WebXRExperienceHelper, ...args) {
            const promise = originalEnterXRAsync.apply(this, args);
            enterPromises.push(promise);
            return promise;
        });

        button.click();
        await firstInitStarted;

        endHandlers[0]();
        expect(helper.state).toBe(WebXRState.NOT_IN_XR);

        await expect(helper.enterXRAsync("immersive-vr", "local-floor", renderTarget)).resolves.toBe(helper.sessionManager);
        helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session2, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
        expect(helper.state).toBe(WebXRState.IN_XR);

        rejectFirstInit(new Error("stale UI click failed"));
        await expect(enterPromises[0]).rejects.toThrow("stale UI click failed");
        await Promise.resolve();
        await Promise.resolve();

        expect(button.classList.contains("xr-error")).toBe(false);
        expect(button.title).toBe(originalTitle);
        expect(onError).not.toHaveBeenCalled();
        expect(helper.state).toBe(WebXRState.IN_XR);
    });

    it("does not let a delayed exitXRAsync completion clear the active button after a newer UI entry succeeds", async () => {
        const endHandlers: Array<() => void> = [];
        let resolveSession1End!: () => void;
        const session1 = createFakeSession(endHandlers, async (fireEnd) => {
            fireEnd();
            await new Promise<void>((resolve) => {
                resolveSession1End = resolve;
            });
        });
        const session2 = createFakeSession(endHandlers);
        (navigator as any).xr.requestSession = vi.fn().mockResolvedValueOnce(session1).mockResolvedValueOnce(session2);

        const renderTarget: WebXRRenderTarget = {
            canvasContext: {} as WebGLRenderingContext,
            xrLayer: null,
            dispose: vi.fn(),
            initializeXRLayerAsync: vi.fn(async () => ({ id: "layer" }) as unknown as XRWebGLLayer),
        };

        ui = await WebXREnterExitUI.CreateAsync(scene, helper, { renderTarget });
        const button = ui.overlay.querySelector<HTMLButtonElement>(".babylonVRicon")!;

        // Enter session 1 through UI and reach IN_XR.
        button.click();
        await vi.waitFor(() => expect((ui as any)._activeButton?.element).toBe(button));
        helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session1, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
        expect(helper.state).toBe(WebXRState.IN_XR);

        // Click to exit session 1: native end fires immediately (returning to NOT_IN_XR), while session1.end() stays pending.
        const originalExitXRAsync = helper.exitXRAsync;
        let exitPromise!: Promise<void>;
        vi.spyOn(helper, "exitXRAsync").mockImplementation(function (this: WebXRExperienceHelper) {
            exitPromise = originalExitXRAsync.call(this);
            return exitPromise;
        });
        button.click();
        expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        expect((ui as any)._activeButton).toBeNull();

        // Re-enter session 2 through UI before session1.end() settles.
        button.click();
        await vi.waitFor(() => expect((ui as any)._activeButton?.element).toBe(button));
        helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session2, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
        expect(helper.state).toBe(WebXRState.IN_XR);

        // Finish session 1's pending exit promise: it must not clear session 2's active button.
        resolveSession1End();
        await exitPromise;
        await Promise.resolve();

        expect((ui as any)._activeButton?.element).toBe(button);
        expect(button.classList.contains("vrdisplaypresenting")).toBe(true);
        expect(helper.state).toBe(WebXRState.IN_XR);
    });
});
