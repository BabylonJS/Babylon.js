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

        it("promotes Layers from optional to required without mutating the caller's session init", async () => {
            const sessionInit: XRSessionInit = { optionalFeatures: ["layers", "anchors"] };

            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any, sessionInit);

            expect(helper.sessionManager.initializeSessionAsync).toHaveBeenCalledWith("immersive-vr", {
                optionalFeatures: ["anchors", "local-floor"],
                requiredFeatures: ["layers"],
            });
            expect(sessionInit).toEqual({ optionalFeatures: ["layers", "anchors"] });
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
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            expect(helper.state).toBe(WebXRState.ENTERING_XR);

            // Simulate the native "end" (what the session manager's end listener notifies).
            expect(() => helper.sessionManager.onXRSessionEnded.notifyObservers(null)).not.toThrow();

            expect(helper.state).toBe(WebXRState.NOT_IN_XR);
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

        it("keeps an active session running when an earlier entry attempt fails during async feature-init preparation", async () => {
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
            let extendCallCount = 0;
            vi.spyOn(helper.featuresManager, "_extendXRSessionInitObject").mockImplementation((options) => {
                extendCallCount++;
                if (extendCallCount === 1) {
                    return new Promise<XRSessionInit>((_resolve, reject) => {
                        rejectFirstExtend = reject;
                    });
                }
                return Promise.resolve(options);
            });

            // Attempt 1 pauses while extending the session init object.
            const firstAttempt = helper.enterXRAsync("immersive-vr", "local-floor", {} as any);

            // Attempt 2 enters XR and transitions to IN_XR while Attempt 1 is still preparing.
            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            const activeSession = helper.sessionManager.session;
            helper.sessionManager.onXRFrameObservable.notifyObservers({ session: activeSession, getViewerPose: vi.fn(() => null) } as unknown as XRFrame);
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(scene.activeCamera).toBe(helper.camera);

            // Attempt 1's preparation rejects: Attempt 2's working session must stay active and IN_XR.
            const prepError = new Error("feature init preparation failed");
            rejectFirstExtend(prepError);
            await expect(firstAttempt).rejects.toBe(prepError);

            expect(sessionEndSpies[0]).not.toHaveBeenCalled();
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.sessionManager.session).toBe(activeSession);
            expect(helper.state).toBe(WebXRState.IN_XR);
            expect(scene.activeCamera).toBe(helper.camera);

            // A third overlapping call while already in XR also rejects without touching the live session.
            await expect(helper.enterXRAsync("immersive-vr", "local-floor", {} as any)).rejects.toThrow("Already in an XR session");
            expect(sessionEndSpies[0]).not.toHaveBeenCalled();
            expect(helper.sessionManager.inXRSession).toBe(true);
            expect(helper.state).toBe(WebXRState.IN_XR);

            // Ending the active session still restores the scene cleanly.
            endHandlers[0]();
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

            await helper.enterXRAsync("immersive-vr", "local-floor", {} as any);
            const activeFrameObserversBeforeRetire = helper.sessionManager.onXRFrameObservable.observers.filter((o) => !o._willBeUnregistered).length;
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
            expect(helper.sessionManager.onXRFrameObservable.observers.filter((o) => !o._willBeUnregistered)).toHaveLength(activeFrameObserversBeforeRetire);
            expect(helper.sessionManager._onSessionCleanupObservable.observers.filter((o) => !o._willBeUnregistered)).toHaveLength(activeCleanupObserversBeforeRetire);
        });
    });
});
