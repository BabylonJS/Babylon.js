/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines";
import { Scene } from "core/scene";
import { UniversalCamera } from "core/Cameras/universalCamera";
import { Observable } from "core/Misc/observable";
import { Vector3 } from "core/Maths/math.vector";
import { WebXRExperienceHelper } from "core/XR/webXRExperienceHelper";
import { WebGPUXREngineNotCompatibleErrorMessage, WebGPUXRNotSupportedErrorMessage } from "core/XR/webXRGraphicsBinding";
import { WebXRState } from "core/XR/webXRTypes";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";

describe("WebXRExperienceHelper", () => {
    let engine: NullEngine;
    let scene: Scene;
    let helper: WebXRExperienceHelper;
    const originalXr = (navigator as any).xr;
    const originalGPUBinding = (globalThis as any).XRGPUBinding;
    const originalGPUSubImage = (globalThis as any).XRGPUSubImage;

    beforeEach(async () => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        // A non-VR active camera is restored on exit; give the scene one.
        scene.activeCamera = new UniversalCamera("nonVR", Vector3.Zero(), scene);
        // initializeAsync only needs navigator.xr to exist.
        (navigator as any).xr = {};
        helper = await WebXRExperienceHelper.CreateAsync(scene);
        const binding = vi.fn();
        binding.prototype.createProjectionLayer = vi.fn();
        binding.prototype.getViewSubImage = vi.fn();
        binding.prototype.getPreferredColorFormat = vi.fn();
        (globalThis as any).XRGPUBinding = binding;
        const subImage = vi.fn();
        subImage.prototype.getViewDescriptor = vi.fn();
        (globalThis as any).XRGPUSubImage = subImage;
    });

    afterEach(() => {
        helper.dispose();
        scene.dispose();
        engine.dispose();
        (navigator as any).xr = originalXr;
        (globalThis as any).XRGPUBinding = originalGPUBinding;
        (globalThis as any).XRGPUSubImage = originalGPUSubImage;
    });

    describe("WebGPU preflight", () => {
        beforeEach(() => {
            (engine as any)._isWebGPU = true;
            (engine as any)._options = { xrCompatible: true };
        });

        it("rejects an engine created without XR compatibility before changing state or initializing a session", async () => {
            (engine as any)._options.xrCompatible = false;
            const initializeSession = vi.spyOn(helper.sessionManager, "initializeSessionAsync");

            await expect(helper.enterXRAsync("immersive-vr", "local-floor")).rejects.toThrow(WebGPUXREngineNotCompatibleErrorMessage);

            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(initializeSession).not.toHaveBeenCalled();
        });

        it("rejects missing binding support before changing state or initializing a session", async () => {
            delete (globalThis as any).XRGPUBinding;
            const initializeSession = vi.spyOn(helper.sessionManager, "initializeSessionAsync");

            await expect(helper.enterXRAsync("immersive-vr", "local-floor")).rejects.toThrow(WebGPUXRNotSupportedErrorMessage);

            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(initializeSession).not.toHaveBeenCalled();
        });

        it("rejects a missing Layers feature before changing state or initializing a session", async () => {
            const initializeSession = vi.spyOn(helper.sessionManager, "initializeSessionAsync");

            await expect(helper.enterXRAsync("immersive-vr", "local-floor")).rejects.toThrow(
                "WebGPU XR requires the WebXR Layers feature. Import and enable WebXRLayers before calling enterXRAsync."
            );

            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(initializeSession).not.toHaveBeenCalled();
        });

        it("ends the session and restores state when the required Layers feature fails to attach", async () => {
            vi.spyOn(helper.featuresManager, "getEnabledFeature").mockReturnValue({ attached: false } as any);
            const end = vi.fn().mockResolvedValue(undefined);
            const requestSession = vi.fn().mockResolvedValue({
                addEventListener: vi.fn(),
                end,
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            await expect(helper.enterXRAsync("immersive-vr", "local-floor")).rejects.toThrow("WebGPU XR could not attach the required WebXR Layers feature.");

            expect(end).toHaveBeenCalledTimes(1);
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect((helper.sessionManager as any)._graphicsBinding).toBeNull();
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it("ends the session when the projection-layer render state update throws", async () => {
            const renderStateError = new Error("projection layer rejected");
            vi.spyOn(helper.featuresManager, "getEnabledFeature").mockReturnValue({ attached: true } as any);
            const end = vi.fn().mockResolvedValue(undefined);
            const updateRenderState = vi.fn().mockImplementation(() => {
                throw renderStateError;
            });
            const requestSession = vi.fn().mockResolvedValue({
                addEventListener: vi.fn(),
                end,
                renderState: {},
                updateRenderState,
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };
            helper.sessionManager.onXRSessionInit.add(() => {
                helper.sessionManager.updateRenderState({ layers: [] });
            });

            await expect(helper.enterXRAsync("immersive-vr", "local-floor")).rejects.toBe(renderStateError);

            expect(updateRenderState).toHaveBeenCalledTimes(1);
            expect(end).toHaveBeenCalledTimes(1);
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });
    });

    describe("WebGPU configured entry without a frame", () => {
        beforeEach(() => {
            (engine as any)._isWebGPU = true;
            (engine as any)._options = { xrCompatible: true };
            vi.spyOn(helper.featuresManager, "getEnabledFeature").mockReturnValue({ attached: true } as any);
            // Stub the heavy session-manager collaborators so enterXRAsync's real state machine
            // runs without live WebXR globals. runXRRenderLoop is a no-op, so no frame is produced.
            vi.spyOn(helper.sessionManager, "initializeSessionAsync").mockImplementation(async () => {
                (helper.sessionManager as any).session = {};
                helper.sessionManager.inXRSession = true;
                return (helper.sessionManager as any).session;
            });
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            // Camera transform is irrelevant to the state machine under test.
            vi.spyOn(helper as any, "_nonXRToXRCamera").mockImplementation(() => {});
        });

        it("stays at ENTERING_XR when no frame arrives", async () => {
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);
        });

        it("keeps Layers optional on WebGPU unless explicitly required without mutating the caller's session init", async () => {
            const sessionInit: XRSessionInit = { optionalFeatures: ["layers", "anchors"] };

            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any, sessionInit);

            expect(helper.sessionManager.initializeSessionAsync).toHaveBeenCalledWith("immersive-vr", {
                optionalFeatures: ["layers", "anchors", "local-floor"],
                requiredFeatures: undefined,
            });
            expect(sessionInit).toEqual({ optionalFeatures: ["layers", "anchors"] });
        });

        it("preserves Layers in requiredFeatures and deduplicates optionalFeatures when explicitly required on WebGPU", async () => {
            const sessionInit: XRSessionInit = { requiredFeatures: ["layers"], optionalFeatures: ["layers", "anchors"] };

            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any, sessionInit);

            expect(helper.sessionManager.initializeSessionAsync).toHaveBeenCalledWith("immersive-vr", {
                optionalFeatures: ["anchors", "local-floor"],
                requiredFeatures: ["layers"],
            });
            expect(sessionInit).toEqual({ requiredFeatures: ["layers"], optionalFeatures: ["layers", "anchors"] });
        });

        it("exitXRAsync ends a negotiated session that has not produced a frame", async () => {
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            const smExit = vi.spyOn(helper.sessionManager, "exitXRAsync").mockImplementation(async () => {
                helper.sessionManager.inXRSession = false;
            });

            await expect(helper.exitXRAsync()).resolves.toBeUndefined();

            expect(smExit).toHaveBeenCalledTimes(1);
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.EXITING_XR);
        });

        it("restores the scene when camera initialization throws after the session starts", async () => {
            const originalCamera = scene.activeCamera;
            const cameraError = new Error("camera initialization failed");
            vi.spyOn(helper as any, "_nonXRToXRCamera").mockImplementationOnce(() => {
                throw cameraError;
            });
            vi.spyOn(helper.sessionManager, "exitXRAsync").mockImplementation(async () => {
                helper.sessionManager.inXRSession = false;
                helper.sessionManager.onXRSessionEnded.notifyObservers(null);
            });

            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toBe(cameraError);

            expect(scene.activeCamera).toBe(originalCamera);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it("restores the scene before a previously registered end observer throws", async () => {
            const originalCamera = scene.activeCamera;
            const observerError = new Error("end observer failed");
            helper.sessionManager.onXRSessionEnded.add(() => {
                throw observerError;
            });
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);

            expect(() => helper.sessionManager.onXRSessionEnded.notifyObservers(null)).toThrow(observerError);
            expect(scene.activeCamera).toBe(originalCamera);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it("returns to NOT_IN_XR when the session ends from ENTERING_XR", async () => {
            const activeFrameObserversBeforeEntry = helper.sessionManager.onXRFrameObservable.observers.filter((o) => !o._willBeUnregistered).length;
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);
            expect(helper.sessionManager.onXRFrameObservable.observers.filter((o) => !o._willBeUnregistered)).toHaveLength(activeFrameObserversBeforeEntry + 1);

            // Simulate the native "end" (what the session manager's end listener notifies).
            expect(() => helper.sessionManager.onXRSessionEnded.notifyObservers(null)).not.toThrow();

            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(helper.sessionManager.onXRFrameObservable.observers.filter((o) => !o._willBeUnregistered)).toHaveLength(activeFrameObserversBeforeEntry);
        });

        it("keeps public onXRSessionEnded replay while restoring camera, controls, and deferred layer retirement in a second session", async () => {
            const nonVRCamera = scene.activeCamera as UniversalCamera;
            const attachSpy = vi.spyOn(nonVRCamera, "attachControl").mockImplementation(() => {});
            const detachSpy = vi.spyOn(nonVRCamera, "detachControl").mockImplementation(() => {});
            (nonVRCamera as any).inputs.attachedToElement = true;

            const endHandlers: Array<() => void> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});
            (helper.sessionManager as any)._xrNavigator = {
                xr: {
                    requestSession: vi.fn(async () => {
                        let onEnd: (() => void) | null = null;
                        const session: any = {
                            addEventListener: vi.fn((event: string, cb: () => void) => {
                                if (event === "end") {
                                    onEnd = cb;
                                    endHandlers.push(cb);
                                }
                            }),
                            removeEventListener: vi.fn(),
                            updateRenderState: vi.fn(),
                            requestReferenceSpace: vi.fn(async () => ({})),
                            requestAnimationFrame: vi.fn(() => 1),
                            cancelAnimationFrame: vi.fn(),
                            end: vi.fn(async () => {
                                onEnd?.();
                            }),
                            renderState: {},
                        };
                        return session;
                    }),
                },
            };

            helper.sessionManager.onXRSessionEnded.notifyIfTriggered = true;

            // Session 1: enter and end via the real session end path.
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            expect(scene.activeCamera).toBe(helper.camera);
            expect(detachSpy).toHaveBeenCalledTimes(1);

            endHandlers[0]();
            expect(scene.activeCamera).toBe(nonVRCamera);
            expect(attachSpy).toHaveBeenCalledTimes(1);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Public late-subscriber replay on onXRSessionEnded must still work.
            const publicLate = vi.fn();
            const publicLateObserver = helper.sessionManager.onXRSessionEnded.add(publicLate);
            expect(publicLate).toHaveBeenCalledTimes(1);
            helper.sessionManager.onXRSessionEnded.remove(publicLateObserver);

            // Session 2: entering again must not replay Session 1's end into internal teardown listeners.
            (nonVRCamera as any).inputs.attachedToElement = true;
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            expect(scene.activeCamera).toBe(helper.camera);
            expect(detachSpy).toHaveBeenCalledTimes(2);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // Retiring a layer before the next XR frame must wait for that frame rather than firing from Session 1's end replay.
            const activeLayer: any = { destroy: vi.fn() };
            const retiredLayer: any = { destroy: vi.fn() };
            (helper.sessionManager.session as any).renderState = { layers: [activeLayer, retiredLayer] };
            const frame1 = { session: helper.sessionManager.session, getViewerPose: vi.fn(() => null) } as unknown as XRFrame;
            helper.sessionManager.currentFrame = frame1;
            helper.sessionManager.currentTimestamp = 100;
            const retiredLayerWrapper: any = {
                layer: retiredLayer,
                dispose: vi.fn(),
                renderTargetTextureProvider: null,
            };
            helper.sessionManager._retireLayerWrapper(retiredLayerWrapper);
            expect(retiredLayerWrapper.dispose).not.toHaveBeenCalled();

            // Next XR frame (with the render state no longer composing the retired layer) disposes it once.
            (helper.sessionManager.session as any).renderState = { layers: [activeLayer] };
            const frame2 = { session: helper.sessionManager.session, getViewerPose: vi.fn(() => null) } as unknown as XRFrame;
            helper.sessionManager.currentFrame = frame2;
            helper.sessionManager.currentTimestamp = 116;
            helper.sessionManager.onXRFrameObservable.notifyObservers(frame2);
            expect(retiredLayerWrapper.dispose).toHaveBeenCalledTimes(1);

            // Ending Session 2 must still restore the non-VR camera, controls, and NOT_IN_XR state.
            endHandlers[1]();
            expect(scene.activeCamera).toBe(nonVRCamera);
            expect(attachSpy).toHaveBeenCalledTimes(2);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it("preserves cached onXRSessionEnded replay for a public subscription installed inside onObserverAdded during mandatory registration", async () => {
            const nonVRCamera = scene.activeCamera as UniversalCamera;
            const endHandlers: Array<() => void> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});
            (helper.sessionManager as any)._xrNavigator = {
                xr: {
                    requestSession: vi.fn(async () => {
                        let onEnd: (() => void) | null = null;
                        const session: any = {
                            addEventListener: vi.fn((event: string, cb: () => void) => {
                                if (event === "end") {
                                    onEnd = cb;
                                    endHandlers.push(cb);
                                }
                            }),
                            removeEventListener: vi.fn(),
                            updateRenderState: vi.fn(),
                            requestReferenceSpace: vi.fn(async () => ({})),
                            requestAnimationFrame: vi.fn(() => 1),
                            cancelAnimationFrame: vi.fn(),
                            end: vi.fn(async () => {
                                onEnd?.();
                            }),
                            renderState: {},
                        };
                        return session;
                    }),
                },
            };

            let shouldInstallNestedPublicListener = false;
            const nestedPublicOneShot = vi.fn();
            const customObservable = new Observable<any>(() => {
                if (shouldInstallNestedPublicListener) {
                    shouldInstallNestedPublicListener = false;
                    customObservable.addOnce(nestedPublicOneShot);
                }
            }, true);
            helper.sessionManager.onXRSessionEnded = customObservable;

            // Session 1: enter and end so onXRSessionEnded records the triggered state.
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            endHandlers[0]();
            expect(scene.activeCamera).toBe(nonVRCamera);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Session 2: while the engine registers its mandatory teardown observer, onObserverAdded
            // synchronously installs a public one-shot listener on the same observable.
            shouldInstallNestedPublicListener = true;
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);

            // The nested public listener must immediately receive the cached Session 1 end,
            // while the engine's mandatory teardown listener waits for Session 2 to end.
            expect(nestedPublicOneShot).toHaveBeenCalledTimes(1);
            expect(scene.activeCamera).toBe(helper.camera);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // Session 2 ends: engine teardown runs, and the already-replayed public one-shot does not fire again.
            endHandlers[1]();
            expect(nestedPublicOneShot).toHaveBeenCalledTimes(1);
            expect(scene.activeCamera).toBe(nonVRCamera);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it.each([
            ["Error", () => new Error("nested public replay failed")],
            ["Symbol", () => Symbol("nested public replay failed")],
            [
                "object with throwing message getter and toString",
                () => ({
                    get message(): string {
                        throw new Error("message getter threw");
                    },
                    toString(): string {
                        throw new Error("toString threw");
                    },
                }),
            ],
        ])("rolls back mandatory end-observer registration and restores NOT_IN_XR so entry can retry if a nested public replay throws %s", async (_label, createFailure) => {
            const nonVRCamera = scene.activeCamera as UniversalCamera;
            const endHandlers: Array<() => void> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});
            const requestSession = vi.fn(async () => {
                let onEnd: (() => void) | null = null;
                const session: any = {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end: vi.fn(async () => {
                        onEnd?.();
                    }),
                    renderState: {},
                };
                return session;
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            const replayError = createFailure();
            let shouldInstallThrowingListener = false;
            const nestedPublicOneShot = vi.fn(() => {
                throw replayError;
            });
            const customObservable = new Observable<any>(() => {
                if (shouldInstallThrowingListener) {
                    shouldInstallThrowingListener = false;
                    customObservable.addOnce(nestedPublicOneShot);
                }
            }, true);
            helper.sessionManager.onXRSessionEnded = customObservable;

            // Session 1: enter and end so onXRSessionEnded records the triggered state.
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            endHandlers[0]();
            expect(scene.activeCamera).toBe(nonVRCamera);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            const activeObserversBeforeFailedAttempt = customObservable.observers.filter((observer) => !observer._willBeUnregistered).length;

            // Failed Session 2 attempt: nested public one-shot replays synchronously and throws during mandatory registration.
            shouldInstallThrowingListener = true;
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toBe(replayError);

            expect(nestedPublicOneShot).toHaveBeenCalledTimes(1);
            expect(requestSession).toHaveBeenCalledTimes(1);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(scene.activeCamera).toBe(nonVRCamera);
            expect(customObservable.observers.filter((observer) => !observer._willBeUnregistered)).toHaveLength(activeObserversBeforeFailedAttempt);

            // Retry Session 2: must succeed cleanly with no leftover observer from the failed attempt.
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            expect(requestSession).toHaveBeenCalledTimes(2);
            expect(scene.activeCamera).toBe(helper.camera);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);
            expect(customObservable.observers.filter((observer) => !observer._willBeUnregistered)).toHaveLength(activeObserversBeforeFailedAttempt + 1);

            const statesOnEnd: WebXRState[] = [];
            helper.onStateChangedObservable.add((state) => statesOnEnd.push(state));
            endHandlers[1]();

            expect(statesOnEnd).toEqual([WebXRState.EXITING_XR, WebXRState.NOT_IN_XR]);
            expect(nestedPublicOneShot).toHaveBeenCalledTimes(1);
            expect(scene.activeCamera).toBe(nonVRCamera);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it("rejects overlapping entry during async feature-init preparation and keeps any externally started session running when preparation rejects", async () => {
            const nonVRCamera = scene.activeCamera as UniversalCamera;
            const endHandlers: Array<() => void> = [];
            const sessionEndSpies: Array<ReturnType<typeof vi.fn>> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});
            const requestSession = vi.fn(async () => {
                let onEnd: (() => void) | null = null;
                const end = vi.fn(async () => {
                    onEnd?.();
                });
                sessionEndSpies.push(end);
                const session: any = {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end,
                    renderState: {},
                };
                return session;
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            let rejectFirstExtend!: (reason: unknown) => void;
            let rejectSecondExtend!: (reason: unknown) => void;
            let extendCallCount = 0;
            vi.spyOn(helper.featuresManager, "_extendXRSessionInitObject").mockImplementation((options) => {
                extendCallCount++;
                if (extendCallCount === 1) {
                    return new Promise<XRSessionInit>((_resolve, reject) => {
                        rejectFirstExtend = reject;
                    });
                }
                if (extendCallCount === 2) {
                    return new Promise<XRSessionInit>((_resolve, reject) => {
                        rejectSecondExtend = reject;
                    });
                }
                return Promise.resolve(options);
            });

            // Attempt 1 pauses while extending the session init object.
            const firstAttempt = helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // An overlapping enterXRAsync while Attempt 1 is preparing rejects without touching Attempt 1's state.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toThrow("Already entering an XR session");
            expect(helper.state).toBe(WebXRState.ENTERING_XR);
            expect(extendCallCount).toBe(1);

            // Rejecting Attempt 1 releases the entry lock and returns to NOT_IN_XR.
            const prepError = new Error("feature init preparation failed");
            rejectFirstExtend(prepError);
            await expect(firstAttempt).rejects.toBe(prepError);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Attempt 2 pauses while extending the session init object, and an external session starts directly on sessionManager.
            const secondAttempt = helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            const activeSession = await helper.sessionManager.initializeSessionAsync("immersive-vr", {});
            expect(helper.sessionManager.inXRSession).toBe(true);

            // Attempt 2's preparation rejects: it does not own activeSession and must not end it.
            rejectSecondExtend(prepError);
            await expect(secondAttempt).rejects.toBe(prepError);
            expect(sessionEndSpies[0]).not.toHaveBeenCalled();
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.sessionManager.session).toBe(activeSession);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Overlapping entry while already in XR also rejects without touching the live session.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toThrow("Already in an XR session");
            expect(sessionEndSpies[0]).not.toHaveBeenCalled();
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Ending the external session lets a subsequent normal helper entry succeed cleanly.
            endHandlers[0]();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).resolves.toBe(helper.sessionManager);
            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: helper.sessionManager.session, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(scene.activeCamera).toBe(helper.camera);

            endHandlers[1]();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(scene.activeCamera).toBe(nonVRCamera);
        });

        it("releases a retired layer wrapper and its frame observer on session end with no intervening frame even if the public end-observer hook throws", async () => {
            const endHandlers: Array<() => void> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});
            (helper.sessionManager as any)._xrNavigator = {
                xr: {
                    requestSession: vi.fn(async () => {
                        let onEnd: (() => void) | null = null;
                        const session: any = {
                            addEventListener: vi.fn((event: string, cb: () => void) => {
                                if (event === "end") {
                                    onEnd = cb;
                                    endHandlers.push(cb);
                                }
                            }),
                            removeEventListener: vi.fn(),
                            updateRenderState: vi.fn(),
                            requestReferenceSpace: vi.fn(async () => ({})),
                            requestAnimationFrame: vi.fn(() => 1),
                            cancelAnimationFrame: vi.fn(),
                            end: vi.fn(async () => {
                                onEnd?.();
                            }),
                            renderState: {},
                        };
                        return session;
                    }),
                },
            };

            const hookError = new Error("public onObserverAdded hook failed");
            let shouldThrowOnEndObserverAdded = false;
            helper.sessionManager.onXRSessionEnded = new Observable<any>(() => {
                if (shouldThrowOnEndObserverAdded) {
                    throw hookError;
                }
            });

            const activeFrameObserversBeforeEntry = helper.sessionManager.onXRFrameObservable.observers.filter((o) => !o._willBeUnregistered).length;
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            const activeCleanupObserversBeforeRetire = helper.sessionManager._onSessionCleanupObservable.observers.filter((o) => !o._willBeUnregistered).length;

            const retiredLayer: any = { destroy: vi.fn() };
            const retiredLayerWrapper: any = {
                layer: retiredLayer,
                dispose: vi.fn(),
                renderTargetTextureProvider: null,
            };

            // Retiring the layer triggers _observeFrameStarts; the public onXRSessionEnded hook throws and rolls back its observer.
            shouldThrowOnEndObserverAdded = true;
            expect(() => helper.sessionManager._retireLayerWrapper(retiredLayerWrapper)).toThrow(hookError);
            expect(retiredLayerWrapper.dispose).not.toHaveBeenCalled();

            // Ending the session with no intervening XR frame must still dispose the retired wrapper and release the frame and cleanup observers.
            shouldThrowOnEndObserverAdded = false;
            endHandlers[0]();

            expect(retiredLayerWrapper.dispose).toHaveBeenCalledTimes(1);
            expect(helper.sessionManager.onXRFrameObservable.observers.filter((o) => !o._willBeUnregistered)).toHaveLength(activeFrameObserversBeforeEntry);
            expect(helper.sessionManager._onSessionCleanupObservable.observers.filter((o) => !o._willBeUnregistered)).toHaveLength(activeCleanupObserversBeforeRetire);
        });

        it("rejects an overlapping enterXRAsync while requestSession is pending without breaking the first attempt's IN_XR transition or exit", async () => {
            const nonVRCamera = scene.activeCamera as UniversalCamera;
            const endHandlers: Array<() => void> = [];
            const sessionEndSpies: Array<ReturnType<typeof vi.fn>> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});

            let resolveFirstRequest!: (session: any) => void;
            const createFakeSession = () => {
                let onEnd: (() => void) | null = null;
                const end = vi.fn(async () => {
                    onEnd?.();
                });
                sessionEndSpies.push(end);
                return {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end,
                    renderState: {},
                };
            };

            let requestCallCount = 0;
            const requestSession = vi.fn(() => {
                requestCallCount++;
                if (requestCallCount === 1) {
                    return new Promise((resolve) => {
                        resolveFirstRequest = resolve;
                    });
                }
                if (requestCallCount === 2) {
                    return Promise.reject(new Error("competing requestSession rejected"));
                }
                return Promise.resolve(createFakeSession());
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            // Attempt A enters and pauses inside requestSession.
            const attemptA = helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            await Promise.resolve();
            expect(requestSession).toHaveBeenCalledTimes(1);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // Attempt B overlaps while A's requestSession is still pending: B must reject without touching A's ownership or state.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toThrow("Already entering an XR session");
            expect(requestSession).toHaveBeenCalledTimes(1);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // Resolve A's native request, dispatch the first XR frame, and verify IN_XR and a working exitXRAsync().
            const sessionA = createFakeSession();
            resolveFirstRequest(sessionA);
            await expect(attemptA).resolves.toBe(helper.sessionManager);
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.sessionManager.session).toBe(sessionA);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: sessionA, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);

            await helper.exitXRAsync();
            expect(sessionEndSpies[0]).toHaveBeenCalledTimes(1);
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(scene.activeCamera).toBe(nonVRCamera);

            // After exit, a subsequent legitimate enterXRAsync succeeds cleanly.
            requestSession.mockImplementationOnce(async () => createFakeSession());
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).resolves.toBe(helper.sessionManager);
            expect(helper.sessionManager.inXRSession).toBe(true);
            await helper.exitXRAsync();
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it("preserves ownership and tears down an acquired session when an onXRSessionInit observer throws and initial session.end() rejects", async () => {
            const endHandlers: Array<() => void> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});

            const end = vi.fn().mockRejectedValueOnce(new Error("initial end failed"));
            const requestSession = vi.fn(async () => {
                let onEnd: (() => void) | null = null;
                const session: any = {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end: vi.fn(async () => {
                        await end();
                        onEnd?.();
                    }),
                    renderState: {},
                };
                return session;
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            const initError = new Error("onXRSessionInit observer failed");
            helper.sessionManager.onXRSessionInit.addOnce(() => {
                throw initError;
            });

            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toBe(initError);

            // Both initializeSessionAsync and helper's recovery exitXRAsync attempted session.end().
            expect(end).toHaveBeenCalledTimes(2);
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Entry lock was cleanly released, so a subsequent legitimate enterXRAsync succeeds.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).resolves.toBe(helper.sessionManager);
            expect(helper.sessionManager.inXRSession).toBe(true);
            endHandlers[1]();
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it("keeps the session-ended restoration observer when an acquired session survives failed init teardown and restores NOT_IN_XR when native end fires later", async () => {
            const endHandlers: Array<() => void> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});

            const initialEnd = vi.fn().mockRejectedValueOnce(new Error("initial end failed"));
            const requestSession = vi.fn(async () => {
                let onEnd: (() => void) | null = null;
                const session: any = {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end: vi.fn(async () => {
                        await initialEnd();
                        onEnd?.();
                    }),
                    renderState: {},
                };
                return session;
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            // Simulate recovery teardown failing to end the live session so inXRSession stays true until native "end" fires.
            const exitSpy = vi.spyOn(helper.sessionManager, "exitXRAsync").mockImplementationOnce(async () => {
                throw new Error("exitXRAsync failed");
            });

            const initError = new Error("onXRSessionInit observer failed");
            helper.sessionManager.onXRSessionInit.addOnce(() => {
                throw initError;
            });

            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toBe(initError);

            expect(initialEnd).toHaveBeenCalledTimes(1);
            expect(exitSpy).toHaveBeenCalledTimes(1);
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // When the native session eventually fires "end", the preserved restoration observer restores NOT_IN_XR.
            endHandlers[0]();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // A subsequent entry succeeds cleanly.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).resolves.toBe(helper.sessionManager);
            expect(helper.sessionManager.inXRSession).toBe(true);
            endHandlers[1]();
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
        });

        it("releases the entry lock after a rejected requestSession and ends a late-resolving session if disposed while pending", async () => {
            const endHandlers: Array<() => void> = [];
            const endSpies: Array<ReturnType<typeof vi.fn>> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});

            const createFakeSession = () => {
                let onEnd: (() => void) | null = null;
                const end = vi.fn(async () => {
                    onEnd?.();
                });
                endSpies.push(end);
                return {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end,
                    renderState: {},
                };
            };

            const requestError = new Error("user declined XR session");
            let resolvePendingRequest!: (session: any) => void;
            let callIndex = 0;
            const requestSession = vi.fn(() => {
                callIndex++;
                if (callIndex === 1) {
                    return Promise.reject(requestError);
                }
                if (callIndex === 2) {
                    return Promise.resolve(createFakeSession());
                }
                return new Promise((resolve) => {
                    resolvePendingRequest = resolve;
                });
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            // 1. Failed requestSession releases the entry lock and restores NOT_IN_XR.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toBe(requestError);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // 2. Subsequent legitimate entry succeeds and exits cleanly.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).resolves.toBe(helper.sessionManager);
            endHandlers[0]();
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // 3. Disposing while requestSession is pending ends the late-resolving native session instead of leaking it.
            const pendingAttempt = helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            await Promise.resolve();
            helper.dispose();
            resolvePendingRequest(createFakeSession());
            await expect(pendingAttempt).rejects.toThrow("XR session ended before initialization completed.");
            expect(endSpies[1]).toHaveBeenCalledTimes(1);
            expect(helper.sessionManager.inXRSession).toBe(false);
        });

        it("does not tear down an independent manager session when an initializeSessionAsync wrapper rejects before acquiring a session", async () => {
            const nonVRCamera = scene.activeCamera as UniversalCamera;
            const endHandlers: Array<() => void> = [];
            const sessionEndSpies: Array<ReturnType<typeof vi.fn>> = [];
            vi.mocked(helper.sessionManager.initializeSessionAsync).mockRestore();
            const originalInitializeSessionAsync = helper.sessionManager.initializeSessionAsync;
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});

            const requestSession = vi.fn(async () => {
                let onEnd: (() => void) | null = null;
                const end = vi.fn(async () => {
                    onEnd?.();
                });
                sessionEndSpies.push(end);
                return {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end,
                    renderState: {},
                };
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            let markWrapperStarted!: () => void;
            const wrapperStarted = new Promise<void>((resolve) => {
                markWrapperStarted = resolve;
            });
            let rejectWrapper!: (reason: unknown) => void;
            const wrapperSpy = vi.spyOn(helper.sessionManager, "initializeSessionAsync").mockImplementation(() => {
                markWrapperStarted();
                return new Promise<XRSession>((_resolve, reject) => {
                    rejectWrapper = reject;
                });
            });

            // Helper entry invokes the initializeSessionAsync wrapper, which pauses before acquiring any session.
            const wrappedAttempt = helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            await wrapperStarted;

            // An independent session starts directly on sessionManager while the wrapper is still pending.
            const independentSession = await originalInitializeSessionAsync.call(helper.sessionManager, "immersive-vr", {});
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.sessionManager.session).toBe(independentSession);

            // Rejecting the wrapper must not infer ownership of or tear down the independent session,
            // and must restore the helper's own state to NOT_IN_XR.
            const wrapperError = new Error("wrapper failed before acquiring session");
            rejectWrapper(wrapperError);
            await expect(wrappedAttempt).rejects.toBe(wrapperError);
            expect(sessionEndSpies[0]).not.toHaveBeenCalled();
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.sessionManager.session).toBe(independentSession);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // While the independent session remains active, new helper entries reject without disturbing it.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toThrow("Already in an XR session");
            expect(sessionEndSpies[0]).not.toHaveBeenCalled();
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Ending the independent session and restoring stock initialization allows a clean subsequent entry.
            wrapperSpy.mockRestore();
            endHandlers[0]();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).resolves.toBe(helper.sessionManager);
            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: helper.sessionManager.session, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(scene.activeCamera).toBe(helper.camera);

            endHandlers[1]();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(scene.activeCamera).toBe(nonVRCamera);
        });
    });

    describe("WebGL render target entry", () => {
        beforeEach(() => {
            vi.spyOn(helper.sessionManager, "setReferenceSpaceTypeAsync").mockResolvedValue({} as XRReferenceSpace);
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper as any, "_nonXRToXRCamera").mockImplementation(() => {});
        });

        it("releases the entry reservation on native session end so a retry with a second target succeeds before the first target settles and preserves the retry's reservation", async () => {
            const nonVRCamera = scene.activeCamera as UniversalCamera;
            const endHandlers: Array<() => void> = [];
            const sessionEndSpies: Array<ReturnType<typeof vi.fn>> = [];
            const updateRenderStateSpy = vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});

            const createFakeSession = () => {
                let onEnd: (() => void) | null = null;
                const end = vi.fn(async () => {
                    onEnd?.();
                });
                sessionEndSpies.push(end);
                return {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end,
                    renderState: {},
                };
            };

            const session1 = createFakeSession();
            const session2 = createFakeSession();
            let markRequest2Started!: () => void;
            const request2Started = new Promise<void>((resolve) => {
                markRequest2Started = resolve;
            });
            let resolveRequest2!: (session: any) => void;
            let requestCallCount = 0;
            const requestSession = vi.fn(() => {
                requestCallCount++;
                if (requestCallCount === 1) {
                    return Promise.resolve(session1);
                }
                if (requestCallCount === 2) {
                    markRequest2Started();
                    return new Promise((resolve) => {
                        resolveRequest2 = resolve;
                    });
                }
                return Promise.resolve(createFakeSession());
            });
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            let markTarget1Started!: () => void;
            const target1Started = new Promise<void>((resolve) => {
                markTarget1Started = resolve;
            });
            let resolveTarget1!: (layer: any) => void;
            const baseLayer1 = { id: "layer-1" } as unknown as XRWebGLLayer;
            const baseLayer2 = { id: "layer-2" } as unknown as XRWebGLLayer;
            const target1 = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(() => {
                    markTarget1Started();
                    return new Promise<XRWebGLLayer>((resolve) => {
                        resolveTarget1 = resolve;
                    });
                }),
            };
            const target2 = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(async () => baseLayer2),
            };
            const target3 = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(async () => ({ id: "layer-3" }) as unknown as XRWebGLLayer),
            };

            // Attempt 1 acquires session 1 and pauses while target 1 initializes its XR layer.
            const attempt1 = helper.enterXRAsync("immersive-vr", "local-floor", target1);
            await target1Started;
            expect(target1.initializeXRLayerAsync).toHaveBeenCalledWith(session1);
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.sessionManager.session).toBe(session1);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // Native "end" fires on session 1 before target 1's initializer settles.
            endHandlers[0]();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Immediately retry with target 2 before target 1's initializer settles; attempt 2 pauses in requestSession.
            const attempt2 = helper.enterXRAsync("immersive-vr", "local-floor", target2);
            await Promise.race([request2Started, attempt2]);
            expect(requestSession).toHaveBeenCalledTimes(2);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // Target 1's old initializer now settles while attempt 2's native request is still outstanding.
            // Attempt 1 must fail cleanly without releasing attempt 2's entry reservation or clobbering its state.
            resolveTarget1(baseLayer1);
            await expect(attempt1).rejects.toThrow("XR session ended before initialization completed.");
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // Because attempt 2 still holds the entry reservation, an overlapping attempt 3 must be rejected.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", target3)).rejects.toThrow("Already entering an XR session");
            expect(requestSession).toHaveBeenCalledTimes(2);
            expect(target3.initializeXRLayerAsync).not.toHaveBeenCalled();

            // Resolve attempt 2's native session, complete target 2, and advance to IN_XR.
            resolveRequest2(session2);
            await expect(attempt2).resolves.toBe(helper.sessionManager);
            expect(target2.initializeXRLayerAsync).toHaveBeenCalledWith(session2);
            expect(updateRenderStateSpy).toHaveBeenCalledTimes(1);
            expect(updateRenderStateSpy).toHaveBeenCalledWith(expect.objectContaining({ baseLayer: baseLayer2 }));
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.sessionManager.session).toBe(session2);
            expect(scene.activeCamera).toBe(helper.camera);

            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session2, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);

            // Ending session 2 restores the non-VR camera and NOT_IN_XR cleanly.
            endHandlers[1]();
            expect(sessionEndSpies[1]).not.toHaveBeenCalled();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(scene.activeCamera).toBe(nonVRCamera);
        });

        it("leaves a retried IN_XR session intact when an earlier target's initializer rejects after the retry completes", async () => {
            const nonVRCamera = scene.activeCamera as UniversalCamera;
            const endHandlers: Array<() => void> = [];
            const sessionEndSpies: Array<ReturnType<typeof vi.fn>> = [];
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});

            const createFakeSession = () => {
                let onEnd: (() => void) | null = null;
                const end = vi.fn(async () => {
                    onEnd?.();
                });
                sessionEndSpies.push(end);
                return {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace: vi.fn(async () => ({})),
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end,
                    renderState: {},
                };
            };

            const session1 = createFakeSession();
            const session2 = createFakeSession();
            const requestSession = vi.fn().mockResolvedValueOnce(session1).mockResolvedValueOnce(session2);
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            let markTarget1Started!: () => void;
            const target1Started = new Promise<void>((resolve) => {
                markTarget1Started = resolve;
            });
            let rejectTarget1!: (reason: unknown) => void;
            const target1 = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(() => {
                    markTarget1Started();
                    return new Promise<XRWebGLLayer>((_resolve, reject) => {
                        rejectTarget1 = reject;
                    });
                }),
            };
            const target2 = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(async () => ({ id: "layer-2" }) as unknown as XRWebGLLayer),
            };

            // Attempt 1 acquires session 1 and pauses in target 1's initializer.
            const attempt1 = helper.enterXRAsync("immersive-vr", "local-floor", target1);
            await target1Started;

            // Session 1 ends natively, and attempt 2 retries with target 2 and reaches IN_XR before target 1 rejects.
            endHandlers[0]();
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", target2)).resolves.toBe(helper.sessionManager);
            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session2, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(helper.sessionManager.session).toBe(session2);
            expect(scene.activeCamera).toBe(helper.camera);

            // Target 1's stale initializer rejects afterward; session 2 must remain live and in IN_XR.
            const target1Error = new Error("stale target 1 layer init failed");
            rejectTarget1(target1Error);
            await expect(attempt1).rejects.toBe(target1Error);

            expect(sessionEndSpies[1]).not.toHaveBeenCalled();
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.sessionManager.session).toBe(session2);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(scene.activeCamera).toBe(helper.camera);

            // Ending session 2 still tears down cleanly.
            endHandlers[1]();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
            expect(scene.activeCamera).toBe(nonVRCamera);
        });
    });

    describe("reference space initialization across retries", () => {
        const originalRigidTransform = (globalThis as any).XRRigidTransform;

        beforeEach(() => {
            vi.spyOn(helper.sessionManager, "runXRRenderLoop").mockImplementation(() => {});
            vi.spyOn(helper.sessionManager, "updateRenderState").mockImplementation(() => {});
            vi.spyOn(helper as any, "_nonXRToXRCamera").mockImplementation(() => {});
            (globalThis as any).XRRigidTransform = class {
                constructor(public position: DOMPointInit = {}) {}
            };
        });

        afterEach(() => {
            (globalThis as any).XRRigidTransform = originalRigidTransform;
        });

        it("does not request a secondary viewer space or overwrite a retried session's reference spaces when a prior deferred requestReferenceSpace resolves late", async () => {
            const endHandlers: Array<() => void> = [];
            let markSession1RefSpaceStarted!: () => void;
            const session1RefSpaceStarted = new Promise<void>((resolve) => {
                markSession1RefSpaceStarted = resolve;
            });
            let resolveSession1LocalFloor!: (space: XRReferenceSpace) => void;

            const space1 = { id: "space-1" } as unknown as XRReferenceSpace;
            const viewer1 = { id: "viewer-1", getOffsetReferenceSpace: vi.fn(() => ({ id: "offset-1" })) } as unknown as XRReferenceSpace;
            const space2 = { id: "space-2" } as unknown as XRReferenceSpace;
            const viewer2 = { id: "viewer-2", getOffsetReferenceSpace: vi.fn(() => ({ id: "offset-2" })) } as unknown as XRReferenceSpace;

            const session1RequestReferenceSpace = vi.fn((type: XRReferenceSpaceType) => {
                if (type === "local-floor") {
                    markSession1RefSpaceStarted();
                    return new Promise<XRReferenceSpace>((resolve) => {
                        resolveSession1LocalFloor = resolve;
                    });
                }
                return Promise.resolve(viewer1);
            });
            const session2RequestReferenceSpace = vi.fn(async (type: XRReferenceSpaceType) => {
                return type === "viewer" ? viewer2 : space2;
            });

            const createFakeSession = (requestReferenceSpace: ReturnType<typeof vi.fn>) => {
                let onEnd: (() => void) | null = null;
                return {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace,
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end: vi.fn(async () => {
                        onEnd?.();
                    }),
                    renderState: {},
                };
            };

            const session1 = createFakeSession(session1RequestReferenceSpace);
            const session2 = createFakeSession(session2RequestReferenceSpace);
            const requestSession = vi.fn().mockResolvedValueOnce(session1).mockResolvedValueOnce(session2);
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            const target = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(async () => ({ id: "base-layer" }) as unknown as XRWebGLLayer),
            };

            // Attempt 1 acquires session 1 and suspends inside native requestReferenceSpace("local-floor").
            const attempt1 = helper.enterXRAsync("immersive-vr", "local-floor", target);
            await session1RefSpaceStarted;
            expect(session1RequestReferenceSpace).toHaveBeenCalledTimes(1);
            expect(helper.sessionManager.session).toBe(session1);

            // Native "end" fires on session 1 while its reference-space request is still pending.
            endHandlers[0]();
            expect(helper.sessionManager.inXRSession).toBe(false);
            expect(helper.state).toBe(WebXRState.NOT_IN_XR);

            // Attempt 2 retries, acquires session 2, initializes session 2's spaces, and reaches IN_XR.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", target)).resolves.toBe(helper.sessionManager);
            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session2, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(helper.sessionManager.session).toBe(session2);
            expect(helper.sessionManager.referenceSpace).toBe(space2);
            expect(helper.sessionManager.baseReferenceSpace).toBe(space2);
            expect(helper.sessionManager.viewerReferenceSpace).toBe(viewer2);
            expect(session2RequestReferenceSpace).toHaveBeenCalledTimes(2);

            const refSpaceChangedSpy = vi.fn();
            const refSpaceInitSpy = vi.fn();
            helper.sessionManager.onXRReferenceSpaceChanged.add(refSpaceChangedSpy);
            helper.sessionManager.onXRReferenceSpaceInitialized.add(refSpaceInitSpy);

            // Session 1's deferred requestReferenceSpace("local-floor") now resolves late.
            resolveSession1LocalFloor(space1);
            await expect(attempt1).rejects.toThrow(/XR session ended before/);

            expect(session1RequestReferenceSpace).toHaveBeenCalledTimes(1);
            expect(session2RequestReferenceSpace).toHaveBeenCalledTimes(2);
            expect(helper.sessionManager.referenceSpace).toBe(space2);
            expect(helper.sessionManager.baseReferenceSpace).toBe(space2);
            expect(helper.sessionManager.viewerReferenceSpace).toBe(viewer2);
            expect(refSpaceChangedSpy).not.toHaveBeenCalled();
            expect(refSpaceInitSpy).not.toHaveBeenCalled();
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(helper.sessionManager.session).toBe(session2);
        });

        it("does not request a fallback viewer space or overwrite a retried session's reference spaces when a prior deferred requestReferenceSpace rejects late", async () => {
            const endHandlers: Array<() => void> = [];
            let markSession1RefSpaceStarted!: () => void;
            const session1RefSpaceStarted = new Promise<void>((resolve) => {
                markSession1RefSpaceStarted = resolve;
            });
            let rejectSession1LocalFloor!: (reason: unknown) => void;

            const viewer1 = { id: "viewer-1", getOffsetReferenceSpace: vi.fn(() => ({ id: "offset-1" })) } as unknown as XRReferenceSpace;
            const space2 = { id: "space-2" } as unknown as XRReferenceSpace;
            const viewer2 = { id: "viewer-2", getOffsetReferenceSpace: vi.fn(() => ({ id: "offset-2" })) } as unknown as XRReferenceSpace;

            const session1RequestReferenceSpace = vi.fn((type: XRReferenceSpaceType) => {
                if (type === "local-floor") {
                    markSession1RefSpaceStarted();
                    return new Promise<XRReferenceSpace>((_resolve, reject) => {
                        rejectSession1LocalFloor = reject;
                    });
                }
                return Promise.resolve(viewer1);
            });
            const session2RequestReferenceSpace = vi.fn(async (type: XRReferenceSpaceType) => {
                return type === "viewer" ? viewer2 : space2;
            });

            const createFakeSession = (requestReferenceSpace: ReturnType<typeof vi.fn>) => {
                let onEnd: (() => void) | null = null;
                return {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace,
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end: vi.fn(async () => {
                        onEnd?.();
                    }),
                    renderState: {},
                };
            };

            const session1 = createFakeSession(session1RequestReferenceSpace);
            const session2 = createFakeSession(session2RequestReferenceSpace);
            const requestSession = vi.fn().mockResolvedValueOnce(session1).mockResolvedValueOnce(session2);
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            const target = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(async () => ({ id: "base-layer" }) as unknown as XRWebGLLayer),
            };

            // Attempt 1 acquires session 1 and suspends inside native requestReferenceSpace("local-floor").
            const attempt1 = helper.enterXRAsync("immersive-vr", "local-floor", target);
            await session1RefSpaceStarted;

            // Session 1 ends natively and Attempt 2 succeeds with session 2 and reaches IN_XR.
            endHandlers[0]();
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", target)).resolves.toBe(helper.sessionManager);
            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session2, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(session2RequestReferenceSpace).toHaveBeenCalledTimes(2);

            const refSpaceChangedSpy = vi.fn();
            const refSpaceInitSpy = vi.fn();
            helper.sessionManager.onXRReferenceSpaceChanged.add(refSpaceChangedSpy);
            helper.sessionManager.onXRReferenceSpaceInitialized.add(refSpaceInitSpy);

            // Session 1's deferred requestReferenceSpace("local-floor") rejects late: it must not request fallback "viewer" on session 1 or session 2.
            rejectSession1LocalFloor(new DOMException("local-floor not supported", "NotSupportedError"));
            await expect(attempt1).rejects.toThrow(/XR session ended before/);

            expect(session1RequestReferenceSpace).toHaveBeenCalledTimes(1);
            expect(session2RequestReferenceSpace).toHaveBeenCalledTimes(2);
            expect(helper.sessionManager.referenceSpace).toBe(space2);
            expect(helper.sessionManager.baseReferenceSpace).toBe(space2);
            expect(helper.sessionManager.viewerReferenceSpace).toBe(viewer2);
            expect(refSpaceChangedSpy).not.toHaveBeenCalled();
            expect(refSpaceInitSpy).not.toHaveBeenCalled();
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(helper.sessionManager.session).toBe(session2);
        });

        it("does not publish spaces from a prior session when its deferred viewer reference-space request resolves after a retry succeeds", async () => {
            const endHandlers: Array<() => void> = [];
            let markSession1ViewerStarted!: () => void;
            const session1ViewerStarted = new Promise<void>((resolve) => {
                markSession1ViewerStarted = resolve;
            });
            let resolveSession1Viewer!: (space: XRReferenceSpace) => void;

            const space1 = { id: "space-1" } as unknown as XRReferenceSpace;
            const viewer1 = { id: "viewer-1" } as unknown as XRReferenceSpace;
            const space2 = { id: "space-2" } as unknown as XRReferenceSpace;
            const viewer2 = { id: "viewer-2" } as unknown as XRReferenceSpace;

            const session1RequestReferenceSpace = vi.fn((type: XRReferenceSpaceType) => {
                if (type === "local-floor") {
                    return Promise.resolve(space1);
                }
                markSession1ViewerStarted();
                return new Promise<XRReferenceSpace>((resolve) => {
                    resolveSession1Viewer = resolve;
                });
            });
            const session2RequestReferenceSpace = vi.fn(async (type: XRReferenceSpaceType) => {
                return type === "viewer" ? viewer2 : space2;
            });

            const createFakeSession = (requestReferenceSpace: ReturnType<typeof vi.fn>) => {
                let onEnd: (() => void) | null = null;
                return {
                    addEventListener: vi.fn((event: string, cb: () => void) => {
                        if (event === "end") {
                            onEnd = cb;
                            endHandlers.push(cb);
                        }
                    }),
                    removeEventListener: vi.fn(),
                    updateRenderState: vi.fn(),
                    requestReferenceSpace,
                    requestAnimationFrame: vi.fn(() => 1),
                    cancelAnimationFrame: vi.fn(),
                    end: vi.fn(async () => {
                        onEnd?.();
                    }),
                    renderState: {},
                };
            };

            const session1 = createFakeSession(session1RequestReferenceSpace);
            const session2 = createFakeSession(session2RequestReferenceSpace);
            const requestSession = vi.fn().mockResolvedValueOnce(session1).mockResolvedValueOnce(session2);
            (helper.sessionManager as any)._xrNavigator = { xr: { requestSession } };

            const target = {
                canvasContext: {} as WebGLRenderingContext,
                xrLayer: null,
                dispose: vi.fn(),
                initializeXRLayerAsync: vi.fn(async () => ({ id: "base-layer" }) as unknown as XRWebGLLayer),
            };

            // Attempt 1 resolves "local-floor" and pauses while awaiting the secondary "viewer" reference space.
            const attempt1 = helper.enterXRAsync("immersive-vr", "local-floor", target);
            await session1ViewerStarted;

            // Session 1 ends natively and Attempt 2 succeeds with session 2 and reaches IN_XR.
            endHandlers[0]();
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", target)).resolves.toBe(helper.sessionManager);
            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: session2, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.state).toBe(WebXRState.IN_XR);

            const refSpaceChangedSpy = vi.fn();
            const refSpaceInitSpy = vi.fn();
            helper.sessionManager.onXRReferenceSpaceChanged.add(refSpaceChangedSpy);
            helper.sessionManager.onXRReferenceSpaceInitialized.add(refSpaceInitSpy);

            // Session 1's deferred "viewer" request now resolves late: it must not overwrite session 2's spaces.
            resolveSession1Viewer(viewer1);
            await expect(attempt1).rejects.toThrow(/XR session ended before/);

            expect(helper.sessionManager.referenceSpace).toBe(space2);
            expect(helper.sessionManager.baseReferenceSpace).toBe(space2);
            expect(helper.sessionManager.viewerReferenceSpace).toBe(viewer2);
            expect(refSpaceChangedSpy).not.toHaveBeenCalled();
            expect(refSpaceInitSpy).not.toHaveBeenCalled();
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(helper.sessionManager.session).toBe(session2);
        });
    });
});
