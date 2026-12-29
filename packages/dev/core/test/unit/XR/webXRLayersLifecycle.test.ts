import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Logger } from "core/Misc/logger";
import { Viewport } from "core/Maths/math.viewport";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { WebXRCamera } from "core/XR/webXRCamera";
import { RegisterWebXRLayers, type WebXRLayers } from "core/XR/features/WebXRLayers.pure";
import { WebXRFeatureName, WebXRFeaturesManager } from "core/XR/webXRFeaturesManager";
import { type WebXRLayerWrapper, type WebXRSupportedLayerType } from "core/XR/webXRLayerWrapper";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";

type Backend = "WebGL" | "WebGPU" | "native";
// How the session answers render state requests. "rejects": the request under test is rejected, the others resolve.
type Host = "void" | "promise" | "rejects";
// The request made in the same turn as the action, before it.
type Writer = "updateRenderState" | "updateRenderStateAsync" | "removeLayer";
// "exit fails": exitXRAsync() cannot end the session, so the runtime may still be composing its layers.
type Action = "detach" | "disable" | "re-enable" | "dispose manager" | "end with event" | "end without event" | "exit fails" | "dispose manager, exit fails";

interface MockLayer {
    name: string;
    destroy: ReturnType<typeof vi.fn>;
}

interface Request {
    layers: MockLayer[] | undefined;
    baseLayer: unknown;
    state: "pending" | "accepted" | "rejected";
}

const Globals = globalThis as unknown as Record<string, unknown>;

// The layer lifecycle across every writer of the render state, host behavior, way of retiring the layers feature and
// backend. Each case checks the same contract: layers the feature did not create stay in the render state and are never
// destroyed, no layer is destroyed while the session may still use it, and everything Babylon owns is released once.
describe("WebXRLayers lifecycle", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    let saved: Record<string, unknown>;

    beforeEach(() => {
        RegisterWebXRLayers();
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
        saved = {};
        for (const name of ["XRGPUBinding", "XRGPUSubImage", "XRWebGLBinding", "XRRigidTransform", "XRMediaBinding"]) {
            saved[name] = Globals[name];
        }
        Globals.XRRigidTransform = vi.fn(function (this: object) {
            return this;
        });
        vi.spyOn(Logger, "Warn").mockImplementation(() => {});
    });

    afterEach(() => {
        for (const name of Object.keys(saved)) {
            if (saved[name]) {
                Globals[name] = saved[name];
            } else {
                delete Globals[name];
            }
        }
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const flush = async () => await new Promise<void>((resolve) => setTimeout(resolve, 0));

    // reportsLayers: whether `session.renderState` names the layers the runtime composes. The harness's own `renderState`
    // always holds them.
    function createHarness(backend: Backend, host: Host, reportsLayers = true) {
        const destroyedInUse: string[] = [];
        // Requests that hold a layer destroyed before they were made: the runtime would compose a destroyed layer.
        const submittedDestroyed: string[] = [];
        const destroyed = new Set<MockLayer>();
        // Sub-images requested for a layer that the render state in effect does not hold: a runtime rejects them.
        const rejectedSubImages: string[] = [];
        const requests: Request[] = [];
        let ended = false;
        let rejectNext = false;
        // The next request on a promise host stays pending until the test settles it.
        let holdNext: Nullable<{ resolve: () => void; reject: () => void }> = null;
        // Every request on a promise host stays pending until the test settles it, oldest first.
        let holdAll = false;
        const heldRequests: Array<{ resolve: () => void; reject: () => void }> = [];
        let delayedFrames = 0;
        let applied = -1;
        let layerCount = 0;
        let viewerPose: unknown;
        const renderState: { layers: MockLayer[]; baseLayer?: unknown } = { layers: [] };
        // The session takes what XRSession.updateRenderState takes; the harness composes the mock layers it created.
        const mockLayers = new Map<object, MockLayer>();
        const toMockLayer = (layer: XRLayer): MockLayer => {
            const mockLayer = mockLayers.get(layer);
            if (!mockLayer) {
                throw new Error("The harness only composes layers it created.");
            }
            return mockLayer;
        };

        const inUse = (layer: MockLayer) =>
            renderState.layers.includes(layer) || requests.some((request, index) => index > applied && request.state !== "rejected" && !!request.layers?.includes(layer));
        const createLayer = (name: string, extra: object = {}): MockLayer => {
            const layer: MockLayer = {
                name: `${name}${++layerCount}`,
                destroy: vi.fn(() => {
                    if (!ended && inUse(layer)) {
                        destroyedInUse.push(layer.name);
                    }
                    destroyed.add(layer);
                }),
                ...extra,
            };
            mockLayers.set(layer, layer);
            return layer;
        };

        const session = Object.assign(new EventTarget(), {
            enabledFeatures: ["layers"],
            renderState: reportsLayers ? renderState : {},
            updateRenderState: vi.fn((state: XRRenderStateInit) => {
                const request: Request = { layers: state.layers?.map(toMockLayer), baseLayer: state.baseLayer, state: "pending" };
                requests.push(request);
                for (const layer of request.layers ?? []) {
                    if (destroyed.has(layer)) {
                        submittedDestroyed.push(layer.name);
                    }
                }
                if (rejectNext) {
                    rejectNext = false;
                    request.state = "rejected";
                    const error = new DOMException("rejected", "InvalidStateError");
                    if (host === "void") {
                        throw error;
                    }
                    return Promise.reject(error);
                }
                if (host === "void") {
                    request.state = "accepted";
                    return undefined;
                }
                if (holdNext || holdAll) {
                    const held = holdNext ?? { resolve: () => {}, reject: () => {} };
                    holdNext = null;
                    if (holdAll) {
                        heldRequests.push(held);
                    }
                    return new Promise<void>((resolve, reject) => {
                        held.resolve = () => {
                            request.state = "accepted";
                            resolve();
                        };
                        held.reject = () => {
                            request.state = "rejected";
                            reject(new DOMException("rejected", "InvalidStateError"));
                        };
                    });
                }
                return (async () => {
                    await Promise.resolve();
                    request.state = "accepted";
                })();
            }),
            end: vi.fn(async () => {}),
        });

        // The backend: graphics binding, native or browser, WebGL or WebGPU.
        const subImage = {
            colorTexture: { width: 512, height: 512 },
            depthStencilTexture: { width: 512, height: 512 },
            viewport: { x: 0, y: 0, width: 512, height: 512 },
            getViewDescriptor: () => ({ baseArrayLayer: 0 }),
        };
        const binding = {
            createProjectionLayer: vi.fn(() => createLayer("projection", { textureWidth: 512, textureHeight: 512 })),
            createQuadLayer: vi.fn(() => createLayer("quad", { layout: "mono", width: 1, height: 1, needsRedraw: true })),
            getSubImage: vi.fn((layer: MockLayer) => {
                if (!ended && !renderState.layers.includes(layer)) {
                    rejectedSubImages.push(layer.name);
                    throw new TypeError("The layer is not in the render state in effect.");
                }
                return subImage;
            }),
            getViewSubImage: vi.fn((layer: MockLayer) => {
                if (!ended && !renderState.layers.includes(layer)) {
                    rejectedSubImages.push(layer.name);
                    throw new DOMException("The projection layer is not in the render state in effect.", "InvalidStateError");
                }
                return subImage;
            }),
            getPreferredColorFormat: vi.fn(() => "rgba8unorm"),
        };
        const bindingConstructor = vi.fn(function () {
            return binding;
        }) as unknown as { prototype: Record<string, unknown> };
        Object.assign(bindingConstructor.prototype, binding);
        vi.spyOn(sessionManager, "isNative", "get").mockReturnValue(backend === "native");
        if (backend === "WebGL") {
            Globals.XRWebGLBinding = bindingConstructor;
            (engine as any)._gl = {};
        } else {
            Globals.XRGPUBinding = bindingConstructor;
            const subImageConstructor = vi.fn() as unknown as { prototype: Record<string, unknown> };
            subImageConstructor.prototype.getViewDescriptor = vi.fn();
            Globals.XRGPUSubImage = subImageConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            (engine as any)._options = { xrCompatible: true };
            (engine as any).wrapWebGPUTexture = (texture: { width: number; height: number }) => {
                const internalTexture = new InternalTexture(engine, InternalTextureSource.External, true);
                internalTexture.width = internalTexture.baseWidth = texture.width;
                internalTexture.height = internalTexture.baseHeight = texture.height;
                return internalTexture;
            };
            (engine as any).updateWrappedWebGPUTexture = vi.fn();
        }
        (sessionManager as any)._xrNavigator = { xr: { native: backend === "native", requestSession: vi.fn(async () => session) } };

        return {
            session,
            requests,
            destroyedInUse,
            submittedDestroyed,
            rejectedSubImages,
            binding,
            createLayer,
            renderState,
            rejectNextRequest: () => {
                rejectNext = true;
            },
            // Holds every request from now on (promise host only) pending until the test settles it: the returned list holds
            // the requests not settled yet, oldest first, as the session settles them.
            holdEveryRequest: () => {
                holdAll = true;
                return heldRequests;
            },
            // Holds the next request (promise host only) pending until the returned callbacks settle it.
            holdNextRequest: () => {
                const held = { resolve: () => {}, reject: () => {} };
                holdNext = held;
                return held;
            },
            markEnded: () => {
                ended = true;
            },
            // The runtime applies accepted render states only from the frame after the next one on.
            delayNextApply: () => {
                delayedFrames = 1;
            },
            // The viewer pose of the next frames: without one, a WebXR camera does not update its rig.
            setViewerPose: (pose: unknown) => {
                viewerPose = pose;
            },
            // Starts an XR frame: the runtime applies the latest accepted render state first. Through the render loop, the
            // session manager's frame callback runs instead of only notifying the frame observers.
            frame: (throughRenderLoop = false) => {
                for (let index = delayedFrames-- > 0 ? applied : requests.length - 1; index > applied; index--) {
                    if (requests[index].state === "accepted") {
                        if (requests[index].layers) {
                            renderState.layers = requests[index].layers!;
                            renderState.baseLayer = undefined;
                        } else if (requests[index].baseLayer) {
                            renderState.baseLayer = requests[index].baseLayer;
                            renderState.layers = [];
                        }
                        applied = index;
                        break;
                    }
                }
                const frame = { getViewerPose: vi.fn(() => viewerPose) } as unknown as XRFrame;
                const timestamp = sessionManager.currentTimestamp + 1000 / 72;
                if (throughRenderLoop) {
                    (engine.customAnimationFrameRequester as unknown as { renderFunction: (timestamp: number, frame: XRFrame) => void }).renderFunction(timestamp, frame);
                    return;
                }
                sessionManager.currentFrame = frame;
                sessionManager.currentTimestamp = timestamp;
                sessionManager.onXRFrameObservable.notifyObservers(frame);
            },
        };
    }

    async function startSession(backend: Backend, host: Host, reportsLayers = true, startFirstFrame = true) {
        const harness = createHarness(backend, host, reportsLayers);
        await sessionManager.initializeSessionAsync("immersive-vr");
        sessionManager.referenceSpace = { name: "reference" } as unknown as XRReferenceSpace;
        sessionManager.viewerReferenceSpace = { name: "viewer" } as unknown as XRReferenceSpace;
        const featuresManager = new WebXRFeaturesManager(sessionManager);
        const feature = featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {}) as WebXRLayers;
        await flush();
        if (startFirstFrame) {
            harness.frame();
        }
        return { harness, featuresManager, feature };
    }

    const leftEye = { eye: "left" } as XRView;

    const backends: Backend[] = ["WebGL", "WebGPU", "native"];
    const hosts: Host[] = ["void", "promise", "rejects"];
    const writers: Writer[] = ["updateRenderState", "updateRenderStateAsync", "removeLayer"];
    const actions: Action[] = ["detach", "disable", "re-enable", "dispose manager", "end with event", "end without event", "exit fails", "dispose manager, exit fails"];
    const cases = backends.flatMap((backend) => hosts.flatMap((host) => writers.flatMap((writer) => actions.map((action) => ({ backend, host, writer, action })))));

    it.each(cases)("$backend, $host host: $writer, then $action in the same turn", async ({ backend, host, writer, action }) => {
        const { harness, featuresManager, feature } = await startSession(backend, host);
        const quad = feature.createQuadLayer()!;
        await flush();
        harness.frame();
        const quadLayer = quad.layer as unknown as MockLayer;
        // A layer the app added itself, accepted and in effect.
        const appLayer = harness.createLayer("app");
        sessionManager.updateRenderState({ layers: [...harness.renderState.layers, appLayer] as unknown as XRLayer[] });
        await flush();
        harness.frame();
        // WebGPU projection layers render through an eye target the test can watch; WebGL ones need a real context.
        const eyeTarget = backend === "WebGL" ? null : sessionManager.getRenderTargetTextureForView(leftEye);
        const disposeEyeTarget = eyeTarget ? vi.spyOn(eyeTarget, "dispose") : null;
        expect(backend === "WebGL" || eyeTarget !== null).toBe(true);
        // Broken expectations of the session-still-running phase, checked together at the end.
        const violations: string[] = [];

        // The writer under test, then the action, in the same turn.
        const secondAppLayer = harness.createLayer("app");
        if (host === "rejects") {
            harness.rejectNextRequest();
        }
        const layersWithSecondAppLayer = [...harness.renderState.layers, secondAppLayer] as unknown as XRLayer[];
        if (writer === "updateRenderState") {
            try {
                sessionManager.updateRenderState({ layers: layersWithSecondAppLayer });
            } catch {
                // A void host rejects synchronously.
            }
        } else if (writer === "updateRenderStateAsync") {
            sessionManager.updateRenderStateAsync({ layers: layersWithSecondAppLayer } as unknown as XRRenderState).catch(() => {});
        } else {
            feature.removeLayer(quad);
        }
        const secondAppLayerAccepted = writer !== "removeLayer" && host !== "rejects";
        const firstRequestAfterWriter = harness.requests.length;

        let sessionEnded = false;
        if (action === "detach") {
            featuresManager.detachFeature(WebXRFeatureName.LAYERS);
        } else if (action === "disable") {
            featuresManager.disableFeature(WebXRFeatureName.LAYERS);
        } else if (action === "re-enable") {
            featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
        } else if (action === "dispose manager") {
            harness.markEnded();
            sessionManager.dispose();
            sessionEnded = true;
        } else if (action === "end with event") {
            harness.markEnded();
            sessionManager.inXRSession && harness.session.dispatchEvent(new Event("end"));
            sessionEnded = true;
        } else if (action === "end without event") {
            harness.markEnded();
            await sessionManager.exitXRAsync();
            sessionEnded = true;
        } else {
            // Babylon cleans up, but the session is not known to have ended: the harness keeps treating its layers as in use.
            harness.session.end.mockImplementation(async () => {
                throw new DOMException("end failed", "InvalidStateError");
            });
            if (action === "exit fails") {
                await sessionManager.exitXRAsync();
            } else {
                sessionManager.dispose();
            }
            sessionEnded = true;
        }
        const exitFailed = action === "exit fails" || action === "dispose manager, exit fails";

        if (!sessionEnded) {
            // The session keeps rendering through the projection layer it has: its eye target must survive the action.
            if (disposeEyeTarget?.mock.calls.length) {
                violations.push("eye target disposed by the action");
            }
            const queue = (sessionManager as any)._retiredLayers;
            for (let frame = 0; frame < 3; frame++) {
                await flush();
                harness.frame();
            }
            if ((sessionManager as any)._retiredLayers !== queue) {
                violations.push("retirement queue reallocated");
            }
            // Every render state Babylon requested after the action keeps the app's layers.
            for (const request of harness.requests.slice(firstRequestAfterWriter)) {
                if (request.layers && !request.layers.includes(appLayer)) {
                    violations.push("app layer dropped");
                }
                if (request.layers && secondAppLayerAccepted && !request.layers.includes(secondAppLayer)) {
                    violations.push("second app layer dropped");
                }
            }
            // The quad left the render state in effect (re-enabling keeps it unless it was removed).
            if ((writer === "removeLayer" || action !== "re-enable") && harness.renderState.layers.includes(quadLayer)) {
                violations.push("quad still in the render state");
            }
            harness.markEnded();
            await sessionManager.exitXRAsync();
        }
        await flush();

        expect(violations).toEqual([]);
        expect(harness.destroyedInUse).toEqual([]);
        expect(appLayer.destroy).not.toHaveBeenCalled();
        expect(secondAppLayer.destroy).not.toHaveBeenCalled();
        // If ending the session failed, only what Babylon owns is released: the runtime may still compose the quad.
        expect(quadLayer.destroy).toHaveBeenCalledTimes(exitFailed ? 0 : 1);
        expect(quad.transformNode.isDisposed()).toBe(true);
        expect(disposeEyeTarget?.mock.calls.length ?? 1).toBe(1);
        expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        expect((sessionManager as any)._removeRetirementObservers).toBeNull();
    });

    it("keeps the previous instance's populated eye target until the projection that replaces it is in effect when Layers is re-enabled through the features manager on Babylon Native", async () => {
        const { harness, featuresManager } = await startSession("native", "promise");
        const eyeTarget = sessionManager.getRenderTargetTextureForView(leftEye)!;
        const disposeEyeTarget = vi.spyOn(eyeTarget, "dispose");

        featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});

        expect(disposeEyeTarget).not.toHaveBeenCalled();
        harness.frame();
        // The request with the new projection is still pending in this frame, so the old one is still in effect.
        expect(disposeEyeTarget).not.toHaveBeenCalled();
        await flush();
        // This frame starts with the new projection in effect: the old one is no longer used.
        harness.frame();
        expect(disposeEyeTarget).toHaveBeenCalledOnce();
        expect(sessionManager.getRenderTargetTextureForView(leftEye)).not.toBe(eyeTarget);
        harness.markEnded();
        await sessionManager.exitXRAsync();
        expect(disposeEyeTarget).toHaveBeenCalledOnce();
    });

    it.each(["updateRenderState", "updateRenderStateAsync"] as const)(
        "keeps a layer added through %s on a promise-returning host when the feature is detached in the same turn",
        async (api) => {
            const { harness, featuresManager, feature } = await startSession("WebGL", "promise");
            const quad = feature.createQuadLayer()!;
            await flush();
            harness.frame();
            const appLayer = harness.createLayer("app");
            const layers = [...harness.renderState.layers, appLayer] as unknown as XRLayer[];

            if (api === "updateRenderState") {
                sessionManager.updateRenderState({ layers });
            } else {
                void sessionManager.updateRenderStateAsync({ layers } as unknown as XRRenderState);
            }
            featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            await flush();
            harness.frame();
            harness.frame();

            expect(harness.requests.at(-1)!.layers).toEqual([harness.renderState.layers[0], appLayer]);
            expect(harness.renderState.layers).toContain(appLayer);
            expect(harness.renderState.layers).not.toContain(quad.layer);
            expect((quad.layer as unknown as MockLayer).destroy).toHaveBeenCalledOnce();
            expect(harness.destroyedInUse).toEqual([]);
            expect(appLayer.destroy).not.toHaveBeenCalled();
        }
    );

    it("keeps a layer the app added when a layer is removed, and keeps a layer whose removal was rejected until the session ends", async () => {
        const { harness, feature } = await startSession("WebGL", "void");
        const quad = feature.createQuadLayer()!;
        harness.frame();
        const appLayer = harness.createLayer("app");
        sessionManager.updateRenderState({ layers: [...harness.renderState.layers, appLayer] as unknown as XRLayer[] });
        harness.frame();

        harness.rejectNextRequest();
        expect(feature.removeLayer(quad)).toBe(true);
        harness.frame();
        harness.frame();

        // The removal was rejected: the quad is still in the render state, so it must not be destroyed.
        expect(harness.renderState.layers).toContain(quad.layer);
        expect((quad.layer as unknown as MockLayer).destroy).not.toHaveBeenCalled();
        expect(Logger.Warn).toHaveBeenCalled();

        const secondQuad = feature.createQuadLayer()!;
        harness.frame();
        // Adding a layer edits the render state: the app's layer and the quad the session kept stay.
        expect(harness.renderState.layers).toEqual([harness.renderState.layers[0], quad.layer, appLayer, secondQuad.layer]);
        harness.frame();
        expect((quad.layer as unknown as MockLayer).destroy).not.toHaveBeenCalled();
        harness.markEnded();
        await sessionManager.exitXRAsync();
        expect((quad.layer as unknown as MockLayer).destroy).toHaveBeenCalledOnce();
        expect(harness.destroyedInUse).toEqual([]);
    });

    // Every way the session can reject a removal: synchronously (void host) or through the returned promise.
    const rejectingHosts: Host[] = ["void", "promise"];
    const removalCases = rejectingHosts.flatMap((host) => [true, false].map((dispose) => ({ host, dispose })));

    it.each(removalCases)("$host host: keeps a layer tracked when its removal is rejected, and removes it on retry (dispose: $dispose)", async ({ host, dispose }) => {
        const { harness, feature } = await startSession("WebGL", host);
        const quad = feature.createQuadLayer()!;
        await flush();
        harness.frame();
        const quadLayer = quad.layer as unknown as MockLayer;
        const rendersQuad = () => (feature as any)._layerToRTTProviderMapping.has(quad.layer);
        expect(rendersQuad()).toBe(true);

        harness.rejectNextRequest();
        expect(feature.removeLayer(quad, dispose)).toBe(true);
        await flush();
        harness.frame();
        harness.frame();

        // Rejected: the session still composes the quad, so the feature still tracks it and renders into it.
        expect(harness.renderState.layers).toContain(quadLayer);
        expect(rendersQuad()).toBe(true);
        expect(quadLayer.destroy).not.toHaveBeenCalled();

        expect(feature.removeLayer(quad, dispose)).toBe(true);
        expect(harness.requests.at(-1)!.layers).not.toContain(quadLayer);
        await flush();
        // Accepted, not yet in effect.
        expect(quadLayer.destroy).not.toHaveBeenCalled();
        harness.frame();
        expect(harness.renderState.layers).not.toContain(quadLayer);
        harness.frame();
        expect(quadLayer.destroy).toHaveBeenCalledTimes(dispose ? 1 : 0);
        expect(rendersQuad()).toBe(false);
        expect(feature.removeLayer(quad, dispose)).toBe(false);

        harness.markEnded();
        await sessionManager.exitXRAsync();
        await flush();
        expect(quadLayer.destroy).toHaveBeenCalledTimes(dispose ? 1 : 0);
        expect(harness.destroyedInUse).toEqual([]);
    });

    it.each(rejectingHosts)("%s host: stops tracking a layer whose addition is rejected, so it can be added again", async (host) => {
        const { harness, feature } = await startSession("WebGL", host);
        Object.defineProperty(harness.session, "maxRenderLayers", { configurable: true, value: 2 });

        harness.rejectNextRequest();
        const quad = feature.createQuadLayer()!;
        await flush();
        harness.frame();
        const quadLayer = quad.layer as unknown as MockLayer;
        expect(harness.renderState.layers).not.toContain(quadLayer);
        // Not in the render state, so it does not count against the limit; the feature still owns it.
        expect((feature as any)._renderStateLayerCount).toBe(1);
        expect(quadLayer.destroy).not.toHaveBeenCalled();

        feature.addXRSessionLayer(quad as WebXRLayerWrapper<WebXRSupportedLayerType>);
        await flush();
        harness.frame();
        expect(harness.renderState.layers).toContain(quadLayer);
        harness.markEnded();
        await sessionManager.exitXRAsync();
        expect(quadLayer.destroy).toHaveBeenCalledOnce();
    });

    it.each([true, false])("disposes a layer removed while its addition is pending once the session rejects the addition (dispose: %s)", async (dispose) => {
        const { harness, feature } = await startSession("WebGL", "promise");
        harness.rejectNextRequest();
        const quad = feature.createQuadLayer()!;
        const quadLayer = quad.layer as unknown as MockLayer;

        expect(feature.removeLayer(quad, dispose)).toBe(true);
        await flush();
        harness.frame();
        harness.frame();

        expect(harness.renderState.layers).not.toContain(quadLayer);
        expect(quadLayer.destroy).toHaveBeenCalledTimes(dispose ? 1 : 0);
        expect(quad.transformNode.isDisposed()).toBe(dispose);
        expect(feature.removeLayer(quad)).toBe(false);
        expect(harness.destroyedInUse).toEqual([]);
    });

    // A request is pending on a promise-returning host until its promise settles; edits made meanwhile wait for it.
    const limitCases = (["void", "promise"] as const).flatMap((host) => [false, true].map((afterPendingRequest) => ({ host, afterPendingRequest })));

    it.each(limitCases)(
        "$host host: counts layers added in the same turn against the layer limit (after a pending request: $afterPendingRequest)",
        async ({ host, afterPendingRequest }) => {
            const { harness, feature } = await startSession("WebGL", host);
            Object.defineProperty(harness.session, "maxRenderLayers", { configurable: true, value: 3 });
            sessionManager.updateRenderState({ layers: [...harness.renderState.layers, harness.createLayer("app")] as unknown as XRLayer[] });
            await flush();
            harness.frame();
            if (afterPendingRequest) {
                sessionManager.updateRenderState({ depthNear: 0.2 });
            }

            feature.createQuadLayer();
            expect(() => feature.createQuadLayer()).toThrow("The XR session supports at most 3 render layers, but 4 were provided.");
            await flush();
            harness.frame();
            expect(harness.renderState.layers).toHaveLength(3);
        }
    );

    // The camera renders through the base layer's provider; it must be the projection layer the compositor uses.
    type Replacement = "re-attach" | "re-enable";
    const baseLayerCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            (["re-attach", "re-enable"] as Replacement[]).flatMap((replacement) => [true, false].map((accepted) => ({ backend, host, replacement, accepted })))
        )
    );

    it.each(baseLayerCases)(
        "$backend, $host host: switches the camera to the projection layer of a $replacement once it takes effect (accepted: $accepted)",
        async ({ backend, host, replacement, accepted }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host);
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const oldProjection = harness.renderState.layers[0];
            expect(baseLayer()).toBe(oldProjection);
            const eyeTarget = backend === "WebGL" ? null : sessionManager.getRenderTargetTextureForView(leftEye);
            const disposeEyeTarget = eyeTarget ? vi.spyOn(eyeTarget, "dispose") : null;
            const firstRequest = harness.requests.length;

            if (!accepted) {
                harness.rejectNextRequest();
            }
            if (replacement === "re-attach") {
                feature.detach();
                feature.attach();
            } else {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            }
            const newProjection = harness.requests[firstRequest].layers![0];
            expect(newProjection).not.toBe(oldProjection);

            // Requested, not in effect: the camera keeps rendering through the projection layer the compositor uses.
            expect(baseLayer()).toBe(oldProjection);
            expect(disposeEyeTarget?.mock.calls.length ?? 0).toBe(0);
            for (let frame = 0; frame < 3; frame++) {
                await flush();
                harness.frame();
                expect(baseLayer()).toBe(harness.renderState.layers[0]);
                const rendersThroughOldEyeTarget = eyeTarget ? sessionManager.getRenderTargetTextureForView(leftEye) === eyeTarget : null;
                expect(rendersThroughOldEyeTarget).toBe(eyeTarget ? harness.renderState.layers[0] === oldProjection : null);
            }
            expect(harness.renderState.layers[0]).toBe(accepted ? newProjection : oldProjection);
            expect(disposeEyeTarget?.mock.calls.length ?? 0).toBe(accepted && eyeTarget ? 1 : 0);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(disposeEyeTarget?.mock.calls.length ?? 1).toBe(1);
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );

    it("lets a native provider supply its own eye targets without a WebGL drawing buffer", async () => {
        const harness = createHarness("native", "void");
        const getRenderTargetForEye = vi.fn(() => null);
        vi.stubGlobal("navigator", { xr: { getNativeRenderTargetProvider: () => ({ getRenderTargetForEye }) } });
        try {
            await sessionManager.initializeSessionAsync("immersive-vr");
            sessionManager.updateRenderState({ baseLayer: { framebufferWidth: 0, framebufferHeight: 0 } as XRWebGLLayer });
            sessionManager.onXRFrameObservable.add(() => sessionManager.getRenderTargetTextureForEye("left"));
            sessionManager.runXRRenderLoop();
            harness.frame(true);
            expect(getRenderTargetForEye).toHaveBeenCalledWith("left");
            harness.markEnded();
            await sessionManager.exitXRAsync();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("keeps requesting XR frames without rendering through an unavailable WebGL drawing buffer", async () => {
        const harness = createHarness("WebGL", "void");
        await sessionManager.initializeSessionAsync("immersive-vr");
        const layer = { framebufferWidth: 512, framebufferHeight: 512 };
        sessionManager.updateRenderState({ baseLayer: layer as XRWebGLLayer });
        const onFrame = vi.fn();
        sessionManager.onXRFrameObservable.add(onFrame);
        sessionManager.runXRRenderLoop();
        const render = vi.fn();
        const request = vi.fn(() => 42);
        engine.customAnimationFrameRequester!.requestAnimationFrame = request;
        engine.runRenderLoop(render);
        harness.frame(true);
        expect(render).toHaveBeenCalledTimes(1);

        // A frame can run before the browser delivers webglcontextlost.
        layer.framebufferWidth = 0;
        request.mockClear();
        harness.frame(true);
        expect(request).toHaveBeenCalledTimes(1);
        expect(render).toHaveBeenCalledTimes(1);
        expect(onFrame).toHaveBeenCalledTimes(1);
        expect(sessionManager.inXRFrameLoop).toBe(false);

        layer.framebufferWidth = 512;
        harness.frame(true);
        expect(render).toHaveBeenCalledTimes(2);
        expect(onFrame).toHaveBeenCalledTimes(2);
        engine.stopRenderLoop(render);
        harness.markEnded();
        await sessionManager.exitXRAsync();
    });

    it("does not suppress a frame when the session replaces an unavailable WebGL layer", async () => {
        const harness = createHarness("WebGL", "void");
        await sessionManager.initializeSessionAsync("immersive-vr");
        const layer = { framebufferWidth: 0, framebufferHeight: 512 } as XRWebGLLayer;
        sessionManager.updateRenderState({ baseLayer: layer });
        const onFrame = vi.fn();
        sessionManager.onXRFrameObservable.add(onFrame);
        sessionManager.runXRRenderLoop();
        const render = vi.fn();
        engine.customAnimationFrameRequester!.requestAnimationFrame = () => 42;
        engine.runRenderLoop(render);
        harness.frame(true);
        expect(onFrame).not.toHaveBeenCalled();
        expect(render).not.toHaveBeenCalled();

        sessionManager.session.updateRenderState({ baseLayer: { framebufferWidth: 512, framebufferHeight: 512 } as XRWebGLLayer });
        harness.frame(true);
        expect(onFrame).toHaveBeenCalledTimes(1);
        expect(render).toHaveBeenCalledTimes(1);

        sessionManager.session.updateRenderState({ baseLayer: layer });
        harness.frame(true);
        expect(onFrame).toHaveBeenCalledTimes(1);
        expect(render).toHaveBeenCalledTimes(1);
        engine.stopRenderLoop(render);
        harness.markEnded();
        await sessionManager.exitXRAsync();
    });

    it("preserves observer changes to skipFrameRender without drawing through a missing buffer", async () => {
        const harness = createHarness("WebGL", "void");
        await sessionManager.initializeSessionAsync("immersive-vr");
        const layer = { framebufferWidth: 512, framebufferHeight: 0 };
        sessionManager.updateRenderState({ baseLayer: layer as XRWebGLLayer });
        sessionManager.runXRRenderLoop();
        const render = vi.fn();
        engine.customAnimationFrameRequester!.requestAnimationFrame = () => 42;
        engine.runRenderLoop(render);

        engine.skipFrameRender = true;
        engine.onBeginFrameObservable.addOnce(() => {
            engine.skipFrameRender = false;
        });
        harness.frame(true);
        expect(render).not.toHaveBeenCalled();
        expect(engine.skipFrameRender).toBe(false);

        engine.onEndFrameObservable.addOnce(() => {
            engine.skipFrameRender = true;
        });
        harness.frame(true);
        expect(engine.skipFrameRender).toBe(true);
        layer.framebufferHeight = 512;
        harness.frame(true);
        expect(render).not.toHaveBeenCalled();

        engine.skipFrameRender = false;
        harness.frame(true);
        expect(render).toHaveBeenCalledTimes(1);
        engine.stopRenderLoop(render);
        harness.markEnded();
        await sessionManager.exitXRAsync();
    });

    const baseLayerApiCases = rejectingHosts.flatMap((host) =>
        (["updateRenderState", "updateRenderStateAsync"] as const).flatMap((api) =>
            [false, true].flatMap((throughRenderLoop) => [true, false].map((accepted) => ({ host, api, throughRenderLoop, accepted })))
        )
    );

    it.each(baseLayerApiCases)(
        "$host host: switches to a base layer requested through $api once it takes effect (render loop: $throughRenderLoop, accepted: $accepted)",
        async ({ host, api, throughRenderLoop, accepted }) => {
            const harness = createHarness("WebGL", host);
            await sessionManager.initializeSessionAsync("immersive-vr");
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const request = (baseLayer: XRWebGLLayer) => {
                if (api === "updateRenderState") {
                    sessionManager.updateRenderState({ baseLayer });
                } else {
                    sessionManager.updateRenderStateAsync({ baseLayer } as unknown as XRRenderState).catch(() => {});
                }
            };
            const first = { framebufferWidth: 512, framebufferHeight: 512 } as unknown as XRWebGLLayer;
            const second = { framebufferWidth: 1024, framebufferHeight: 1024 } as unknown as XRWebGLLayer;
            // Before the first frame, nothing renders through a base layer yet.
            request(first);
            await flush();
            expect(baseLayer()).toBe(first);
            // Each frame renders with the framebuffer of the base layer it renders through.
            const framebufferMismatches: string[] = [];
            sessionManager.onXRFrameObservable.add(() => {
                // The engine only exposes a setter for it.
                const framebufferWidth = (engine as any)._framebufferDimensionsObject?.framebufferWidth;
                if (throughRenderLoop && framebufferWidth !== (baseLayer() as XRWebGLLayer | undefined)?.framebufferWidth) {
                    framebufferMismatches.push(`${framebufferWidth}`);
                }
            });
            if (throughRenderLoop) {
                sessionManager.runXRRenderLoop();
            }
            harness.frame(throughRenderLoop);

            if (!accepted) {
                harness.rejectNextRequest();
            }
            try {
                request(second);
            } catch {
                // A void host rejects synchronously.
            }
            expect(baseLayer()).toBe(first);
            await flush();
            expect(baseLayer()).toBe(first);
            harness.frame(throughRenderLoop);
            expect(baseLayer()).toBe(accepted ? second : first);
            harness.frame(throughRenderLoop);
            expect(baseLayer()).toBe(accepted ? second : first);
            expect(framebufferMismatches).toEqual([]);
            harness.markEnded();
            await sessionManager.exitXRAsync();
        }
    );

    // A later accepted update can supersede the render state with the new base layer before it takes effect: the camera
    // must follow the render state in effect, not the last base layer Babylon asked for.
    type Restorer = "updateRenderState" | "updateRenderStateAsync" | "session.updateRenderState";
    const restorers: Restorer[] = ["updateRenderState", "updateRenderStateAsync", "session.updateRenderState"];
    const restore = (state: XRRenderStateInit, restorer: Restorer, session: { updateRenderState: (state: XRRenderStateInit) => unknown }) => {
        if (restorer === "updateRenderState") {
            sessionManager.updateRenderState(state);
        } else if (restorer === "updateRenderStateAsync") {
            sessionManager.updateRenderStateAsync(state as XRRenderState).catch(() => {});
        } else {
            void session.updateRenderState(state);
        }
    };
    const restoredProjectionCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            (["re-attach", "re-enable"] as Replacement[]).flatMap((replacement) =>
                restorers.flatMap((restorer) => [false, true].map((throughRenderLoop) => ({ backend, host, replacement, restorer, throughRenderLoop })))
            )
        )
    );

    it.each(restoredProjectionCases)(
        "$backend, $host host: keeps the camera on the projection layer the app restores through $restorer after a $replacement is accepted, in the same frame (render loop: $throughRenderLoop)",
        async ({ backend, host, replacement, restorer, throughRenderLoop }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host);
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const oldProjection = harness.renderState.layers[0];
            const eyeTarget = backend === "WebGL" ? null : sessionManager.getRenderTargetTextureForView(leftEye);
            const disposeEyeTarget = eyeTarget ? vi.spyOn(eyeTarget, "dispose") : null;
            if (throughRenderLoop) {
                sessionManager.runXRRenderLoop();
            }
            const firstRequest = harness.requests.length;

            if (replacement === "re-attach") {
                feature.detach();
                feature.attach();
            } else {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            }
            const newProjection = harness.requests[firstRequest].layers![0];
            expect(newProjection).not.toBe(oldProjection);
            await flush();
            expect(harness.requests[firstRequest].state).toBe("accepted");

            // Accepted, not in effect yet: the app puts the old projection back before the next frame.
            restore({ layers: [oldProjection] as unknown as XRLayer[] }, restorer, harness.session);
            await flush();
            for (let frame = 0; frame < 3; frame++) {
                harness.frame(throughRenderLoop);
                expect(harness.renderState.layers).toEqual([oldProjection]);
                expect(baseLayer()).toBe(oldProjection);
                expect(eyeTarget ? sessionManager.getRenderTargetTextureForView(leftEye) : null).toBe(eyeTarget);
                await flush();
            }
            expect(disposeEyeTarget?.mock.calls.length ?? 0).toBe(0);

            // The switch stays pending: once the app puts the replacement back, the camera follows it.
            restore({ layers: [newProjection] as unknown as XRLayer[] }, restorer, harness.session);
            await flush();
            harness.frame(throughRenderLoop);
            expect(baseLayer()).toBe(newProjection);
            expect(eyeTarget === null || sessionManager.getRenderTargetTextureForView(leftEye) !== eyeTarget).toBe(true);
            harness.frame(throughRenderLoop);
            expect(disposeEyeTarget?.mock.calls.length ?? 1).toBe(1);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(disposeEyeTarget?.mock.calls.length ?? 1).toBe(1);
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );

    const delayedCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) => (["re-attach", "re-enable"] as Replacement[]).map((replacement) => ({ backend, host, replacement })))
    );

    it.each(delayedCases)(
        "$backend, $host host: switches the camera to the projection layer of a $replacement only once the runtime applies it, even a frame late",
        async ({ backend, host, replacement }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host);
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const oldProjection = harness.renderState.layers[0];
            const firstRequest = harness.requests.length;
            if (replacement === "re-attach") {
                feature.detach();
                feature.attach();
            } else {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            }
            const newProjection = harness.requests[firstRequest].layers![0];
            await flush();
            harness.delayNextApply();
            harness.frame();
            expect(harness.renderState.layers).toEqual([oldProjection]);
            expect(baseLayer()).toBe(oldProjection);
            harness.frame();
            expect(harness.renderState.layers).toEqual([newProjection]);
            expect(baseLayer()).toBe(newProjection);
            harness.markEnded();
            await sessionManager.exitXRAsync();
            expect(harness.destroyedInUse).toEqual([]);
        }
    );

    const restoredBaseLayerCases = rejectingHosts.flatMap((host) =>
        (["updateRenderState", "updateRenderStateAsync"] as const).flatMap((api) =>
            restorers.flatMap((restorer) => [false, true].map((throughRenderLoop) => ({ host, api, restorer, throughRenderLoop })))
        )
    );

    it.each(restoredBaseLayerCases)(
        "$host host: keeps the camera on the base layer the app restores through $restorer after one requested through $api is accepted, in the same frame (render loop: $throughRenderLoop)",
        async ({ host, api, restorer, throughRenderLoop }) => {
            const harness = createHarness("WebGL", host);
            await sessionManager.initializeSessionAsync("immersive-vr");
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const first = { framebufferWidth: 512, framebufferHeight: 512 } as unknown as XRWebGLLayer;
            const second = { framebufferWidth: 1024, framebufferHeight: 1024 } as unknown as XRWebGLLayer;
            sessionManager.updateRenderState({ baseLayer: first });
            await flush();
            if (throughRenderLoop) {
                sessionManager.runXRRenderLoop();
            }
            harness.frame(throughRenderLoop);
            expect(baseLayer()).toBe(first);

            if (api === "updateRenderState") {
                sessionManager.updateRenderState({ baseLayer: second });
            } else {
                await sessionManager.updateRenderStateAsync({ baseLayer: second } as unknown as XRRenderState);
            }
            await flush();
            restore({ baseLayer: first }, restorer, harness.session);
            await flush();
            // Each frame renders with the framebuffer of the base layer in effect.
            const framebufferWidths: number[] = [];
            sessionManager.onXRFrameObservable.add(() => {
                if (throughRenderLoop) {
                    // The engine only exposes a setter for it.
                    framebufferWidths.push((engine as any)._framebufferDimensionsObject?.framebufferWidth);
                }
            });
            for (let frame = 0; frame < 2; frame++) {
                harness.frame(throughRenderLoop);
                expect(harness.renderState.baseLayer).toBe(first);
                expect(baseLayer()).toBe(first);
            }
            expect(framebufferWidths).toEqual(throughRenderLoop ? [512, 512] : []);
            harness.markEnded();
            await sessionManager.exitXRAsync();
        }
    );

    // Layers the feature's factories create stay the feature's to release when the session rejects their addition.
    type Factory = "createQuadLayer" | "createMediaQuadLayer" | "createProjectionLayer";
    type Release = "disable" | "detach" | "re-enable" | "removeLayer" | "end session";
    const rejectedAdditionCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            (["createQuadLayer", "createMediaQuadLayer", "createProjectionLayer"] as Factory[]).flatMap((factory) =>
                (["disable", "detach", "re-enable", "removeLayer", "end session"] as Release[])
                    // Projection layers cannot be removed, and the WebGPU path (which the harness's native backend takes)
                    // creates its projection layer on attach only.
                    .filter((release) => factory !== "createProjectionLayer" || (release !== "removeLayer" && backend === "WebGL"))
                    .map((release) => ({ backend, host, factory, release }))
            )
        )
    );

    it.each(rejectedAdditionCases)(
        "$backend, $host host: releases a layer from $factory whose addition is rejected on $release while the scene stays alive",
        async ({ backend, host, factory, release }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host);
            Globals.XRMediaBinding = vi.fn(function () {
                return { createQuadLayer: vi.fn(() => harness.createLayer("media", { layout: "mono", width: 1, height: 1 })) };
            });
            const video = { videoWidth: 64, videoHeight: 64 } as HTMLVideoElement;

            harness.rejectNextRequest();
            const wrapper = (
                factory === "createQuadLayer"
                    ? feature.createQuadLayer()
                    : factory === "createMediaQuadLayer"
                      ? feature.createMediaQuadLayer(video)
                      : feature.createProjectionLayer()
            ) as WebXRLayerWrapper<WebXRSupportedLayerType> & { transformNode?: { isDisposed(): boolean } };
            const layer = wrapper.layer as unknown as MockLayer;
            const disposeWrapper = vi.spyOn(wrapper, "dispose");
            // Projection layer wrappers leave their native layer to the session.
            const destroysNativeLayer = factory !== "createProjectionLayer";
            await flush();
            harness.frame();
            expect(harness.renderState.layers).not.toContain(layer);
            // Rejected: out of the render state and the layer count, still owned by the feature.
            expect(disposeWrapper).not.toHaveBeenCalled();
            expect(layer.destroy).not.toHaveBeenCalled();
            expect(wrapper.transformNode?.isDisposed() ?? false).toBe(false);
            expect((feature as any)._renderStateLayerCount).toBe(1);

            let removed: boolean | null = null;
            if (release === "disable") {
                featuresManager.disableFeature(WebXRFeatureName.LAYERS);
            } else if (release === "detach") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            } else if (release === "re-enable") {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            } else if (release === "removeLayer") {
                removed = feature.removeLayer(wrapper as never);
            } else {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            for (let frame = 0; frame < 2 && sessionManager.inXRSession; frame++) {
                await flush();
                harness.frame();
            }

            expect(removed).toBe(release === "removeLayer" ? true : null);
            expect(scene.isDisposed).toBe(false);
            expect(disposeWrapper).toHaveBeenCalledOnce();
            expect(layer.destroy).toHaveBeenCalledTimes(destroysNativeLayer ? 1 : 0);
            expect(wrapper.transformNode?.isDisposed() ?? true).toBe(true);
            expect(harness.destroyedInUse).toEqual([]);
            if (sessionManager.inXRSession) {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            expect(disposeWrapper).toHaveBeenCalledOnce();
        }
    );

    // A queued addition checks the layer count against the render state it actually edits, once the requests before it
    // have settled.
    type Freer = "updateRenderState" | "updateRenderStateAsync" | "removeLayer";
    const queuedAdditionCases = backends.flatMap((backend) =>
        (["updateRenderState", "updateRenderStateAsync", "removeLayer"] as Freer[]).flatMap((freer) => [true, false].map((accepted) => ({ backend, freer, accepted })))
    );

    it.each(queuedAdditionCases)(
        "$backend, promise host: checks the layer limit when an addition queued behind a pending $freer that frees a slot runs (accepted: $accepted)",
        async ({ backend, freer, accepted }) => {
            const { harness, featuresManager, feature } = await startSession(backend, "promise");
            Object.defineProperty(harness.session, "maxRenderLayers", { configurable: true, value: 2 });
            // The render state is full: the projection layer and a layer the next request frees.
            let freed: MockLayer;
            let freedWrapper: ReturnType<WebXRLayers["createQuadLayer"]> = null;
            if (freer === "removeLayer") {
                freedWrapper = feature.createQuadLayer();
                freed = freedWrapper!.layer as unknown as MockLayer;
            } else {
                freed = harness.createLayer("app");
                sessionManager.updateRenderState({ layers: [...harness.renderState.layers, freed] as unknown as XRLayer[] });
            }
            await flush();
            harness.frame();
            expect(harness.renderState.layers).toHaveLength(2);

            if (!accepted) {
                harness.rejectNextRequest();
            }
            const withoutFreed = harness.renderState.layers.filter((layer) => layer !== freed) as unknown as XRLayer[];
            if (freer === "updateRenderState") {
                sessionManager.updateRenderState({ layers: withoutFreed });
            } else if (freer === "updateRenderStateAsync") {
                sessionManager.updateRenderStateAsync({ layers: withoutFreed } as unknown as XRRenderState).catch(() => {});
            } else {
                feature.removeLayer(freedWrapper!);
            }
            expect(harness.requests.at(-1)!.layers).toEqual(withoutFreed);
            // Counted against the render state once the pending request applies.
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            for (let frame = 0; frame < 3; frame++) {
                await flush();
                harness.frame();
            }

            // No request ever exceeded the limit.
            expect(harness.requests.filter((request) => (request.layers?.length ?? 0) > 2)).toEqual([]);
            expect(harness.renderState.layers).toHaveLength(2);
            expect(harness.renderState.layers.includes(quadLayer)).toBe(accepted);
            expect(harness.renderState.layers.includes(freed)).toBe(!accepted);
            expect((feature as any)._renderStateLayerCount).toBe(2);
            // A rejected addition stays the feature's: disabling it releases the quad while the scene stays alive.
            featuresManager.disableFeature(WebXRFeatureName.LAYERS);
            for (let frame = 0; frame < 2; frame++) {
                await flush();
                harness.frame();
            }
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(quad.transformNode.isDisposed()).toBe(true);
            expect(harness.destroyedInUse).toEqual([]);
            harness.markEnded();
            await sessionManager.exitXRAsync();
        }
    );

    it("counts the layers the app added against the session's layer limit before creating a layer", async () => {
        const { harness, feature } = await startSession("WebGL", "void");
        Object.defineProperty(harness.session, "maxRenderLayers", { configurable: true, value: 2 });
        sessionManager.updateRenderState({ layers: [...harness.renderState.layers, harness.createLayer("app")] as unknown as XRLayer[] });
        harness.frame();

        expect(() => feature.createQuadLayer()).toThrow("The XR session supports at most 2 render layers, but 3 were provided.");
    });

    it("does not keep the ended session's render state requests", async () => {
        const { harness, feature } = await startSession("WebGL", "promise");
        feature.createQuadLayer();
        harness.markEnded();
        await sessionManager.exitXRAsync();
        await flush();

        expect((sessionManager as any)._layerRequests).toBeNull();
    });

    // A projection layer of the app's own can supersede the replacement before it takes effect: then neither the old
    // projection nor the replacement is in effect, and the camera must not move to the replacement.
    const supersededProjectionCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            (["re-attach", "re-enable"] as Replacement[]).flatMap((replacement) =>
                restorers.flatMap((superseder) =>
                    [true, false].flatMap((reportsLayers) =>
                        [false, true].flatMap((throughRenderLoop) =>
                            (["the replacement is put back", "the session ends"] as const).map((followUp) => ({
                                backend,
                                host,
                                replacement,
                                superseder,
                                reportsLayers,
                                throughRenderLoop,
                                followUp,
                            }))
                        )
                    )
                )
            )
        )
    );

    it.each(supersededProjectionCases)(
        "$backend, $host host: does not switch the camera to the projection layer of a $replacement that a third projection set through $superseder supersedes, then $followUp (reports layers: $reportsLayers, render loop: $throughRenderLoop)",
        async ({ backend, host, replacement, superseder, reportsLayers, throughRenderLoop, followUp }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host, reportsLayers);
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const oldProjection = harness.renderState.layers[0];
            const eyeTarget = backend === "WebGL" ? null : sessionManager.getRenderTargetTextureForView(leftEye);
            const disposeEyeTarget = eyeTarget ? vi.spyOn(eyeTarget, "dispose") : null;
            if (throughRenderLoop) {
                sessionManager.runXRRenderLoop();
            }
            const firstRequest = harness.requests.length;

            if (replacement === "re-attach") {
                feature.detach();
                feature.attach();
            } else {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            }
            const newProjection = harness.requests[firstRequest].layers![0];
            await flush();
            expect(harness.requests[firstRequest].state).toBe("accepted");

            // Accepted, not in effect yet: the app sets a projection layer of its own before the next frame.
            const thirdProjection = harness.createLayer("projection");
            restore({ layers: [thirdProjection] as unknown as XRLayer[] }, superseder, harness.session);
            await flush();
            // Without reported layers, only a request made through the session manager tells that the replacement was
            // superseded: one made on the XRSession directly cannot be seen.
            const seesThirdProjection = reportsLayers || superseder !== "session.updateRenderState";
            for (let frame = 0; frame < 3; frame++) {
                harness.frame(throughRenderLoop);
                expect(harness.renderState.layers).toEqual([thirdProjection]);
                expect(baseLayer()).toBe(seesThirdProjection ? oldProjection : newProjection);
                // Neither the old projection nor the replacement is in effect: the camera gets no eye target.
                expect(seesThirdProjection ? sessionManager.getRenderTargetTextureForView(leftEye) : null).toBeNull();
                expect(harness.rejectedSubImages).toEqual([]);
                await flush();
            }
            expect(disposeEyeTarget?.mock.calls.length ?? 0).toBe(seesThirdProjection || !eyeTarget ? 0 : 1);

            const putBack = followUp === "the replacement is put back";
            if (putBack) {
                // The switch stays pending: once the replacement is in effect, the camera follows it.
                restore({ layers: [newProjection] as unknown as XRLayer[] }, superseder, harness.session);
                await flush();
                harness.frame(throughRenderLoop);
                harness.frame(throughRenderLoop);
            }
            expect(baseLayer()).toBe(putBack || !seesThirdProjection ? newProjection : oldProjection);
            expect(disposeEyeTarget?.mock.calls.length ?? 0).toBe(eyeTarget && (putBack || !seesThirdProjection) ? 1 : 0);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(disposeEyeTarget?.mock.calls.length ?? 1).toBe(1);
            expect(thirdProjection.destroy).not.toHaveBeenCalled();
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );

    const supersededBaseLayerCases = rejectingHosts.flatMap((host) =>
        (["updateRenderState", "updateRenderStateAsync"] as const).flatMap((api) =>
            restorers.flatMap((superseder) => [false, true].map((throughRenderLoop) => ({ host, api, superseder, throughRenderLoop })))
        )
    );

    it.each(supersededBaseLayerCases)(
        "$host host: does not switch the camera to a base layer requested through $api that a third base layer set through $superseder supersedes (render loop: $throughRenderLoop)",
        async ({ host, api, superseder, throughRenderLoop }) => {
            const harness = createHarness("WebGL", host);
            await sessionManager.initializeSessionAsync("immersive-vr");
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const first = { framebufferWidth: 512, framebufferHeight: 512 } as unknown as XRWebGLLayer;
            const second = { framebufferWidth: 1024, framebufferHeight: 1024 } as unknown as XRWebGLLayer;
            const third = { framebufferWidth: 2048, framebufferHeight: 2048 } as unknown as XRWebGLLayer;
            sessionManager.updateRenderState({ baseLayer: first });
            await flush();
            if (throughRenderLoop) {
                sessionManager.runXRRenderLoop();
            }
            harness.frame(throughRenderLoop);

            if (api === "updateRenderState") {
                sessionManager.updateRenderState({ baseLayer: second });
            } else {
                await sessionManager.updateRenderStateAsync({ baseLayer: second } as unknown as XRRenderState);
            }
            await flush();
            restore({ baseLayer: third }, superseder, harness.session);
            await flush();
            // Through the session manager, the third base layer is the one requested last, and the camera follows it. Set
            // on the XRSession directly, Babylon has no wrapper for it: the camera stays where it was.
            const expected = superseder === "session.updateRenderState" ? first : third;
            for (let frame = 0; frame < 3; frame++) {
                harness.frame(throughRenderLoop);
                expect(harness.renderState.baseLayer).toBe(third);
                expect(baseLayer()).toBe(expected);
            }
            harness.markEnded();
            await sessionManager.exitXRAsync();
        }
    );

    // The render state in effect can hold neither projection layer Babylon knows (the app set one of its own): the runtime
    // rejects a request for a sub-image of a layer it does not compose, so the camera gets no eye target in those frames,
    // and gets one again once a projection layer of Babylon's is in effect. Not listed: a runtime without
    // `renderState.layers` whose layers were set on the XRSession directly, which Babylon cannot see.
    type Stage = "before the first frame" | "after a re-attach" | "after a re-enable" | "without a replacement";
    type FollowUp = "the replacement is put back" | "the previous projection is put back" | "the feature is detached" | "the feature is enabled again" | "the session ends";
    const neitherInEffectCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            (["before the first frame", "after a re-attach", "after a re-enable", "without a replacement"] as Stage[]).flatMap((stage) =>
                restorers.flatMap((superseder) =>
                    [true, false].flatMap((reportsLayers) =>
                        [false, true].flatMap((throughRenderLoop) =>
                            (
                                [
                                    "the replacement is put back",
                                    "the previous projection is put back",
                                    "the feature is detached",
                                    "the feature is enabled again",
                                    "the session ends",
                                ] as FollowUp[]
                            )
                                .filter(
                                    (followUp) =>
                                        (reportsLayers || superseder !== "session.updateRenderState") &&
                                        // With nothing pending and nothing retired, the render loop is what checks the render state.
                                        (throughRenderLoop || stage === "after a re-attach" || stage === "after a re-enable") &&
                                        (followUp !== "the replacement is put back" || stage === "after a re-attach" || stage === "after a re-enable")
                                )
                                .map((followUp) => ({ backend, host, stage, superseder, reportsLayers, throughRenderLoop, followUp }))
                        )
                    )
                )
            )
        )
    );

    it.each(neitherInEffectCases)(
        "$backend, $host host: gives the camera no eye target while a third projection set through $superseder $stage is in effect, then $followUp (reports layers: $reportsLayers, render loop: $throughRenderLoop)",
        async ({ backend, host, stage, superseder, reportsLayers, throughRenderLoop, followUp }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host, reportsLayers, stage !== "before the first frame");
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const viewport = new Viewport(0, 0, 1, 1);
            const previousProjection = harness.requests.at(-1)!.layers![0];
            expect(baseLayer()).toBe(previousProjection);
            if (throughRenderLoop) {
                sessionManager.runXRRenderLoop();
            }
            const firstRequest = harness.requests.length;
            if (stage === "after a re-attach") {
                feature.detach();
                feature.attach();
            } else if (stage === "after a re-enable") {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            }
            const replacement = harness.requests.length > firstRequest ? harness.requests[firstRequest].layers![0] : null;
            await flush();

            const thirdProjection = harness.createLayer("projection");
            restore({ layers: [thirdProjection] as unknown as XRLayer[] }, superseder, harness.session);
            await flush();
            const subImageRequests = harness.binding.getViewSubImage.mock.calls.length;
            // Broken expectations, checked together at the end.
            const violations: string[] = [];
            const checkNoEyeTarget = (when: string) => {
                const offered =
                    sessionManager.getRenderTargetTextureForView(leftEye) !== null ||
                    sessionManager.getRenderTargetTextureForEye("left") !== null ||
                    sessionManager.trySetViewportForView(viewport, leftEye);
                if (offered || harness.binding.getViewSubImage.mock.calls.length !== subImageRequests || harness.renderState.layers[0] !== thirdProjection) {
                    violations.push(`eye target ${when}`);
                }
            };
            for (let frame = 0; frame < 3; frame++) {
                harness.frame(throughRenderLoop);
                expect(harness.renderState.layers).toEqual([thirdProjection]);
                // The handoff stays pending.
                expect(baseLayer()).toBe(previousProjection);
                checkNoEyeTarget("while the third projection is in effect");
                await flush();
            }

            if (followUp === "the replacement is put back" || followUp === "the previous projection is put back") {
                const putBack = followUp === "the replacement is put back" ? replacement! : previousProjection;
                restore({ layers: [putBack] as unknown as XRLayer[] }, superseder, harness.session);
                await flush();
                // Accepted, not in effect yet.
                checkNoEyeTarget("before the layer put back is in effect");
                for (let frame = 0; frame < 2; frame++) {
                    harness.frame(throughRenderLoop);
                    const offered =
                        sessionManager.trySetViewportForView(viewport, leftEye) && (backend === "WebGL" || sessionManager.getRenderTargetTextureForView(leftEye) !== null);
                    if (baseLayer() !== (putBack as unknown as XRLayer) || !offered) {
                        violations.push("no eye target once the layer put back is in effect");
                    }
                    await flush();
                }
            } else if (followUp === "the feature is detached") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
                for (let frame = 0; frame < 3; frame++) {
                    await flush();
                    harness.frame(throughRenderLoop);
                    checkNoEyeTarget("after the detach");
                }
            } else if (followUp === "the feature is enabled again") {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
                // Still the app's projection in this frame.
                checkNoEyeTarget("in the frame that enables the feature again");
                for (let frame = 0; frame < 3; frame++) {
                    await flush();
                    harness.frame(throughRenderLoop);
                }
                // The feature's new projection layer replaced the others: the camera renders through it.
                if (!harness.renderState.layers.includes(baseLayer() as unknown as MockLayer) || baseLayer() === (previousProjection as unknown as XRLayer)) {
                    violations.push("the camera is not on the projection layer in effect");
                }
                if (!sessionManager.trySetViewportForView(viewport, leftEye)) {
                    violations.push("no eye target once the new projection layer is in effect");
                }
            }
            expect(violations).toEqual([]);
            expect(harness.rejectedSubImages).toEqual([]);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect((sessionManager as any)._baseLayerNotInEffect).toBe(false);
            expect(thirdProjection.destroy).not.toHaveBeenCalled();
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );

    // The same through the WebXR camera, which asks for an eye target in every frame that has a viewer pose.
    const cameraCases = (["WebGPU", "native"] as Backend[]).flatMap((backend) =>
        (["before the first frame", "after a re-enable", "without a replacement"] as Stage[]).flatMap((stage) =>
            [true, false].map((reportsLayers) => ({ backend, stage, reportsLayers }))
        )
    );

    it.each(cameraCases)(
        "$backend: the WebXR camera renders no XR eye while a third projection set $stage is in effect (reports layers: $reportsLayers)",
        async ({ backend, stage, reportsLayers }) => {
            const { harness, featuresManager } = await startSession(backend, "void", reportsLayers, stage !== "before the first frame");
            const camera = new WebXRCamera("xr", scene, sessionManager);
            const transform = { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } };
            const projectionMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0]);
            harness.setViewerPose({ transform, emulatedPosition: false, views: [{ eye: "left", transform, projectionMatrix }] });
            sessionManager.runXRRenderLoop();
            const previousProjection = harness.requests.find((request) => request.layers)!.layers![0];
            if (stage !== "before the first frame") {
                harness.frame(true);
            }
            expect(!!camera.rigCameras[0]?.outputRenderTarget).toBe(stage !== "before the first frame");
            if (stage === "after a re-enable") {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            }

            const thirdProjection = harness.createLayer("projection");
            sessionManager.updateRenderState({ layers: [thirdProjection] as unknown as XRLayer[] });
            for (let frame = 0; frame < 3; frame++) {
                harness.frame(true);
                expect(harness.renderState.layers).toEqual([thirdProjection]);
                expect(camera.rigCameras[0].outputRenderTarget).toBeNull();
            }
            expect(harness.rejectedSubImages).toEqual([]);

            sessionManager.updateRenderState({ layers: [previousProjection] as unknown as XRLayer[] });
            harness.frame(true);
            expect(camera.rigCameras[0].outputRenderTarget).not.toBeNull();
            expect(harness.rejectedSubImages).toEqual([]);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            camera.dispose();
        }
    );

    // The base layer APIs: the app sets a base layer of its own on the XRSession, for which Babylon has no wrapper.
    const neitherBaseLayerInEffectCases = rejectingHosts.flatMap((host) =>
        (["updateRenderState", "updateRenderStateAsync"] as const).flatMap((api) =>
            (["before the first frame", "after a second base layer is requested", "without a replacement"] as const).flatMap((stage) =>
                [false, true]
                    // With nothing pending, the render loop is what checks the render state.
                    .filter((throughRenderLoop) => throughRenderLoop || stage === "after a second base layer is requested")
                    .map((throughRenderLoop) => ({ host, api, stage, throughRenderLoop }))
            )
        )
    );

    it.each(neitherBaseLayerInEffectCases)(
        "$host host: gives the camera no eye target while a third base layer set on the XRSession $stage (through $api) is in effect (render loop: $throughRenderLoop)",
        async ({ host, api, stage, throughRenderLoop }) => {
            const harness = createHarness("WebGL", host);
            await sessionManager.initializeSessionAsync("immersive-vr");
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer;
            const request = (baseLayer: XRWebGLLayer) => {
                if (api === "updateRenderState") {
                    sessionManager.updateRenderState({ baseLayer });
                } else {
                    sessionManager.updateRenderStateAsync({ baseLayer } as unknown as XRRenderState).catch(() => {});
                }
            };
            const first = { framebufferWidth: 512, framebufferHeight: 512 } as unknown as XRWebGLLayer;
            const second = { framebufferWidth: 1024, framebufferHeight: 1024 } as unknown as XRWebGLLayer;
            const third = { framebufferWidth: 2048, framebufferHeight: 2048 } as unknown as XRWebGLLayer;
            request(first);
            await flush();
            expect(baseLayer()).toBe(first);
            const eyeTarget = {};
            const getEyeTarget = vi.spyOn((sessionManager as any)._baseLayerRTTProvider, "getRenderTargetTextureForEye").mockReturnValue(eyeTarget);
            // The framebuffer each frame renders with (the engine only exposes a setter for it).
            let framebufferWidth: number | undefined;
            sessionManager.onXRFrameObservable.add(() => {
                framebufferWidth = (engine as any)._framebufferDimensionsObject?.framebufferWidth;
            });
            if (throughRenderLoop) {
                sessionManager.runXRRenderLoop();
            }
            if (stage !== "before the first frame") {
                harness.frame(throughRenderLoop);
            }
            expect(sessionManager.getRenderTargetTextureForEye("left")).toBe(eyeTarget);
            getEyeTarget.mockClear();
            if (stage === "after a second base layer is requested") {
                request(second);
                await flush();
            }

            void harness.session.updateRenderState({ baseLayer: third });
            await flush();
            for (let frame = 0; frame < 3; frame++) {
                harness.frame(throughRenderLoop);
                expect(harness.renderState.baseLayer).toBe(third);
                expect(baseLayer()).toBe(first);
                expect(sessionManager.getRenderTargetTextureForEye("left")).toBeNull();
                expect(sessionManager.getRenderTargetTextureForView(leftEye)).toBeNull();
                expect(getEyeTarget).not.toHaveBeenCalled();
                expect(framebufferWidth).toBeUndefined();
                await flush();
            }

            // The app puts Babylon's base layer back: the camera renders through it again.
            void harness.session.updateRenderState({ baseLayer: first });
            await flush();
            harness.frame(throughRenderLoop);
            expect(baseLayer()).toBe(first);
            expect(sessionManager.getRenderTargetTextureForEye("left")).toBe(eyeTarget);
            expect(framebufferWidth).toBe(throughRenderLoop ? 512 : undefined);

            // And once more, with nothing pending: the render loop checks every frame.
            void harness.session.updateRenderState({ baseLayer: third });
            await flush();
            harness.frame(throughRenderLoop);
            expect(throughRenderLoop ? sessionManager.getRenderTargetTextureForEye("left") : null).toBeNull();
            harness.markEnded();
            await sessionManager.exitXRAsync();
            expect((sessionManager as any)._baseLayerNotInEffect).toBe(false);
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );

    // A rejected addition is one request: the app can still put the layer the factory returned in the render state through
    // the session manager. Removing it, or retiring the feature, must then take it out of the render state first.
    type Installer = "updateRenderState" | "updateRenderStateAsync";
    const installers: Installer[] = ["updateRenderState", "updateRenderStateAsync"];
    const install = (layers: MockLayer[], installer: Installer | "session.updateRenderState", session: { updateRenderState: (state: XRRenderStateInit) => unknown }) =>
        restore({ layers: layers as unknown as XRLayer[] }, installer, session);
    const installedRemovalCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            installers.flatMap((installer) =>
                [true, false].flatMap((dispose) =>
                    [true, false].flatMap((removalAccepted) =>
                        [false, true].flatMap((sameTurn) => [true, false].map((reportsLayers) => ({ backend, host, installer, dispose, removalAccepted, sameTurn, reportsLayers })))
                    )
                )
            )
        )
    );

    it.each(installedRemovalCases)(
        "$backend, $host host: removes a quad whose addition was rejected and that the app then installed through $installer (dispose: $dispose, removal accepted: $removalAccepted, same turn: $sameTurn, reports layers: $reportsLayers)",
        async ({ backend, host, installer, dispose, removalAccepted, sameTurn, reportsLayers }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host, reportsLayers);
            harness.rejectNextRequest();
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            await flush();
            harness.frame();
            expect(harness.renderState.layers).not.toContain(quadLayer);

            install([...harness.renderState.layers, quadLayer], installer, harness.session);
            if (!sameTurn) {
                await flush();
                harness.frame();
            }
            expect(harness.renderState.layers.includes(quadLayer)).toBe(!sameTurn);

            // What the first removal reported and left behind when the session rejected it.
            let rejectedRemoval: unknown = null;
            if (!removalAccepted) {
                harness.rejectNextRequest();
                const requested = feature.removeLayer(quad, dispose);
                for (let frame = 0; frame < 2; frame++) {
                    await flush();
                    harness.frame();
                }
                rejectedRemoval = {
                    requested,
                    composed: harness.renderState.layers.includes(quadLayer),
                    destroyed: quadLayer.destroy.mock.calls.length,
                    released: quad.transformNode.isDisposed(),
                };
            }
            // Rejected: the session still composes the quad, and the feature still tracks it.
            expect(rejectedRemoval).toEqual(removalAccepted ? null : { requested: true, composed: true, destroyed: 0, released: false });
            expect(feature.removeLayer(quad, dispose)).toBe(true);
            // Requested: the wrapper stays until the session accepts the render state without the quad.
            expect(quadLayer.destroy).not.toHaveBeenCalled();
            for (let frame = 0; frame < 3; frame++) {
                await flush();
                harness.frame();
            }

            expect(harness.requests.at(-1)!.layers).not.toContain(quadLayer);
            expect(harness.renderState.layers).not.toContain(quadLayer);
            expect(quadLayer.destroy).toHaveBeenCalledTimes(dispose ? 1 : 0);
            expect(quad.transformNode.isDisposed()).toBe(dispose);
            expect(feature.removeLayer(quad, dispose)).toBe(false);

            // Removed without disposing it: the app's from now on, whatever happens to the feature.
            featuresManager.disableFeature(WebXRFeatureName.LAYERS);
            for (let frame = 0; frame < 2; frame++) {
                await flush();
                harness.frame();
            }
            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(quadLayer.destroy).toHaveBeenCalledTimes(dispose ? 1 : 0);
            expect(quad.transformNode.isDisposed()).toBe(dispose);
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    const installedReleaseCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            installers.flatMap((installer) =>
                (["disable", "detach", "re-enable", "end session"] as Release[]).flatMap((release) =>
                    [false, true].flatMap((sameTurn) => [true, false].map((reportsLayers) => ({ backend, host, installer, release, sameTurn, reportsLayers })))
                )
            )
        )
    );

    it.each(installedReleaseCases)(
        "$backend, $host host: takes a quad whose addition was rejected and that the app then installed through $installer out of the render state on $release (same turn: $sameTurn, reports layers: $reportsLayers)",
        async ({ backend, host, installer, release, sameTurn, reportsLayers }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host, reportsLayers);
            harness.rejectNextRequest();
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            await flush();
            harness.frame();
            const appLayer = harness.createLayer("app");
            install([...harness.renderState.layers, quadLayer, appLayer], installer, harness.session);
            if (!sameTurn) {
                await flush();
                harness.frame();
            }
            expect(harness.renderState.layers.includes(quadLayer)).toBe(!sameTurn);

            if (release === "disable") {
                featuresManager.disableFeature(WebXRFeatureName.LAYERS);
            } else if (release === "detach") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            } else if (release === "re-enable") {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            } else {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            const sessionRuns = sessionManager.inXRSession;
            for (let frame = 0; frame < 3 && sessionRuns; frame++) {
                await flush();
                harness.frame();
            }
            // Out of the render state while the session runs, so it could be destroyed; the app's layer stays.
            expect(harness.renderState.layers.includes(quadLayer)).toBe(!sessionRuns && !sameTurn);
            expect(harness.renderState.layers.includes(appLayer)).toBe(sessionRuns || !sameTurn);
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            if (sessionRuns) {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            await flush();

            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(quad.transformNode.isDisposed()).toBe(true);
            expect(appLayer.destroy).not.toHaveBeenCalled();
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );

    const installedProjectionCases = rejectingHosts.flatMap((host) => installers.flatMap((installer) => [true, false].map((dispose) => ({ host, installer, dispose }))));

    it.each(installedProjectionCases)(
        "$host host: leaves a projection layer whose addition was rejected and that the app then installed through $installer in the render state when it is removed (dispose: $dispose)",
        async ({ host, installer, dispose }) => {
            const { harness, feature } = await startSession("WebGL", host);
            harness.rejectNextRequest();
            const projection = feature.createProjectionLayer();
            const projectionLayer = projection.layer as unknown as MockLayer;
            const disposeWrapper = vi.spyOn(projection, "dispose");
            await flush();
            harness.frame();
            install([projectionLayer, ...harness.renderState.layers], installer, harness.session);
            await flush();
            harness.frame();
            const requests = harness.requests.length;

            // A removal never takes a projection layer out of the render state: the session renders through it.
            expect(feature.removeXRSessionLayer(projection, dispose)).toBe(true);
            for (let frame = 0; frame < 3; frame++) {
                await flush();
                harness.frame();
            }
            expect(harness.requests).toHaveLength(requests);
            expect(harness.renderState.layers).toContain(projectionLayer);
            expect(disposeWrapper).not.toHaveBeenCalled();
            expect(feature.removeXRSessionLayer(projection, dispose)).toBe(false);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(disposeWrapper).toHaveBeenCalledTimes(dispose ? 1 : 0);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // The app holds the wrappers the factories return and can dispose one itself, before or after the feature releases
    // it: the native layer is destroyed once.
    type Disposed = "rejected addition" | "released layer";
    const explicitDisposalCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            (["createQuadLayer", "createMediaQuadLayer"] as Factory[]).flatMap((factory) =>
                (["rejected addition", "released layer"] as Disposed[]).flatMap((disposed) =>
                    (["disable", "detach", "re-enable", "removeLayer", "end session"] as Release[]).map((release) => ({ backend, host, factory, disposed, release }))
                )
            )
        )
    );

    it.each(explicitDisposalCases)(
        "$backend, $host host: destroys the native layer of a $disposed from $factory once when the app disposes the wrapper itself, then $release",
        async ({ backend, host, factory, disposed, release }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host);
            Globals.XRMediaBinding = vi.fn(function () {
                return { createQuadLayer: vi.fn(() => harness.createLayer("media", { layout: "mono", width: 1, height: 1 })) };
            });
            const video = { videoWidth: 64, videoHeight: 64 } as HTMLVideoElement;

            if (disposed === "rejected addition") {
                harness.rejectNextRequest();
            }
            const wrapper = (factory === "createQuadLayer" ? feature.createQuadLayer() : feature.createMediaQuadLayer(video))!;
            const layer = wrapper.layer as unknown as MockLayer;
            const disposeTransformNode = vi.spyOn(wrapper.transformNode, "dispose");
            await flush();
            harness.frame();
            if (disposed === "released layer") {
                // Removed and disposed by the feature first.
                feature.removeLayer(wrapper);
                for (let frame = 0; frame < 2; frame++) {
                    await flush();
                    harness.frame();
                }
            }
            expect(layer.destroy).toHaveBeenCalledTimes(disposed === "released layer" ? 1 : 0);
            expect(harness.renderState.layers).not.toContain(layer);

            wrapper.dispose();
            expect(layer.destroy).toHaveBeenCalledOnce();
            wrapper.dispose();

            if (release === "disable") {
                featuresManager.disableFeature(WebXRFeatureName.LAYERS);
            } else if (release === "detach") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            } else if (release === "re-enable") {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            } else if (release === "removeLayer") {
                feature.removeLayer(wrapper);
            } else {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            for (let frame = 0; frame < 2 && sessionManager.inXRSession; frame++) {
                await flush();
                harness.frame();
            }
            if (sessionManager.inXRSession) {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            await flush();

            expect(layer.destroy).toHaveBeenCalledOnce();
            expect(disposeTransformNode).toHaveBeenCalledOnce();
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // However the feature hands a layer it created to the app (a removal with `dispose: false`), the layer is the app's
    // from then on: adding it again to the same feature does not make it the feature's to release until the session accepts
    // that addition. The last edit of the layer the session accepted decides who releases it, whatever is pending when the
    // feature stops tracking it. "no hand-over" is the control: the session rejected the removal, the quad stays the feature's.
    type HandOver =
        | "removeLayer(dispose: false)"
        | "detach during a pending removeLayer(dispose: false)"
        | "an addition rejected during a pending removeLayer(dispose: false)"
        | "removeLayer(dispose: false) of a rejected addition"
        | "no hand-over (a rejected removeLayer(dispose: false))";
    const handOvers: HandOver[] = [
        "removeLayer(dispose: false)",
        "detach during a pending removeLayer(dispose: false)",
        "an addition rejected during a pending removeLayer(dispose: false)",
        "removeLayer(dispose: false) of a rejected addition",
        "no hand-over (a rejected removeLayer(dispose: false))",
    ];
    // How the session answers the re-add, and whether it does before or after the feature stops tracking the quad.
    type ReAdd = "rejected" | "accepted" | "pending, then rejected" | "pending, then accepted";
    const reAdds: ReAdd[] = ["rejected", "accepted", "pending, then rejected", "pending, then accepted"];
    const handOverCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            handOvers
                // A request is only pending on a promise-returning host.
                .filter((handOver) => host === "promise" || !handOver.includes("pending"))
                .flatMap((handOver) =>
                    // The re-add can follow the removal in the same turn: the session then accepts the removal before it
                    // settles the re-add, and the accepted removal still hands the quad to the app.
                    (handOver.startsWith("removeLayer") ? [false, true] : [false]).flatMap((sameTurn) =>
                        reAdds
                            .filter((reAdd) => host === "promise" || !reAdd.includes("pending"))
                            .flatMap((reAdd) =>
                                (["disable", "detach", "re-enable", "end session"] as Release[]).map((release) => ({ backend, host, handOver, sameTurn, reAdd, release }))
                            )
                    )
                )
        )
    );

    it.each(handOverCases)(
        "$backend, $host host: after $handOver and a re-add ($reAdd, same turn: $sameTurn), $release releases the quad only if the session accepted the re-add or never handed it over",
        async ({ backend, host, handOver, sameTurn, reAdd, release }) => {
            const { harness, featuresManager, feature } = await startSession(backend, host);
            if (handOver.includes("rejected addition") || handOver.includes("addition rejected")) {
                harness.rejectNextRequest();
            }
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            const disposeWrapper = vi.spyOn(quad, "dispose");
            if (handOver !== "an addition rejected during a pending removeLayer(dispose: false)") {
                await flush();
                harness.frame();
            }
            const handedOver = !handOver.startsWith("no hand-over");
            if (!handedOver) {
                harness.rejectNextRequest();
            }
            expect(feature.removeLayer(quad, false)).toBe(true);
            if (handOver === "detach during a pending removeLayer(dispose: false)") {
                feature.detach();
            }
            if (!sameTurn) {
                for (let frame = 0; frame < 2; frame++) {
                    await flush();
                    harness.frame();
                }
                if (!feature.attached) {
                    feature.attach();
                    await flush();
                    harness.frame();
                }
            }

            // The app adds its layer to the feature again.
            const held = reAdd.startsWith("pending") ? harness.holdNextRequest() : null;
            if (reAdd === "rejected") {
                harness.rejectNextRequest();
            }
            feature.addXRSessionLayer(quad as WebXRLayerWrapper<WebXRSupportedLayerType>);
            for (let frame = 0; frame < (sameTurn ? 3 : 1); frame++) {
                await flush();
                harness.frame();
            }
            if (held) {
                // The session accepted the removal (if any); the re-add is the request it has not answered.
                expect(harness.requests.at(-1)).toEqual(expect.objectContaining({ state: "pending" }));
                expect(harness.requests.at(-1)!.layers).toContain(quadLayer);
            } else {
                // A quad the session refused to remove is still composed, whatever became of the re-add.
                expect(harness.renderState.layers.includes(quadLayer)).toBe(reAdd === "accepted" || !handedOver);
            }
            expect(disposeWrapper).not.toHaveBeenCalled();

            if (release === "disable") {
                featuresManager.disableFeature(WebXRFeatureName.LAYERS);
            } else if (release === "detach") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            } else if (release === "re-enable") {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
            } else {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            if (held) {
                // The session answers the re-add only now.
                await flush();
                if (reAdd === "pending, then rejected") {
                    held.reject();
                } else {
                    held.resolve();
                }
            }
            for (let frame = 0; frame < 3 && sessionManager.inXRSession; frame++) {
                await flush();
                harness.frame();
            }
            if (sessionManager.inXRSession) {
                expect(harness.renderState.layers).not.toContain(quadLayer);
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            await flush();

            // The feature releases the quad, once, if the last edit of it the session accepted before the release was an
            // addition; a quad the session rejected the removal of was never the app's.
            const releasedByFeature = !handedOver || reAdd === "accepted";
            expect({
                wrapperDisposed: disposeWrapper.mock.calls.length,
                destroyed: quadLayer.destroy.mock.calls.length,
                transformNodeDisposed: quad.transformNode.isDisposed(),
            }).toEqual({
                wrapperDisposed: releasedByFeature ? 1 : 0,
                destroyed: releasedByFeature ? 1 : 0,
                transformNodeDisposed: releasedByFeature,
            });
            expect(harness.destroyedInUse).toEqual([]);
            expect(harness.rejectedSubImages).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // A re-add the session answers only after the feature was detached belongs to that detach, which already left the quad
    // to the app: it must not make the quad the feature's again for an addition made after re-attaching.
    it.each((["disable", "detach", "end session"] as Release[]).flatMap((release) => [true, false].map((accepted) => ({ release, accepted }))))(
        "leaves a quad handed to the app alone on $release when a re-add from before a detach settles (accepted: $accepted) while a later re-add is queued",
        async ({ release, accepted }) => {
            const { harness, featuresManager, feature } = await startSession("WebGL", "promise");
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            const disposeWrapper = vi.spyOn(quad, "dispose");
            await flush();
            harness.frame();
            expect(feature.removeLayer(quad, false)).toBe(true);
            await flush();
            harness.frame();

            const firstReAdd = harness.holdNextRequest();
            feature.addXRSessionLayer(quad as WebXRLayerWrapper<WebXRSupportedLayerType>);
            feature.detach();
            feature.attach();
            feature.addXRSessionLayer(quad as WebXRLayerWrapper<WebXRSupportedLayerType>);
            // The request after the first re-add stays pending, so the second re-add stays queued behind it.
            const next = harness.holdNextRequest();
            if (accepted) {
                firstReAdd.resolve();
            } else {
                firstReAdd.reject();
            }
            await flush();
            harness.frame();
            expect(harness.requests.at(-1)!.state).toBe("pending");
            expect(harness.rejectedSubImages).toEqual([]);

            if (release === "disable") {
                featuresManager.disableFeature(WebXRFeatureName.LAYERS);
            } else if (release === "detach") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            } else {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            next.resolve();
            for (let frame = 0; frame < 3 && sessionManager.inXRSession; frame++) {
                await flush();
                harness.frame();
            }
            if (sessionManager.inXRSession) {
                expect(harness.renderState.layers).not.toContain(quadLayer);
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            await flush();

            expect(disposeWrapper).not.toHaveBeenCalled();
            expect(quadLayer.destroy).not.toHaveBeenCalled();
            expect(harness.destroyedInUse).toEqual([]);
            expect(harness.rejectedSubImages).toEqual([]);
        }
    );

    // A layer added while an earlier render state request is pending is queued: the session has not taken it, and the
    // runtime rejects sub-image requests for a layer that the render state in effect does not hold. Each case holds the
    // earlier request across one or two XR frames, then settles it one way or acts on the queued layer.
    const queuedOutcomes = ["earlier accepted", "earlier rejected", "addition rejected", "removed while queued", "detach while queued", "session ends while queued"] as const;
    const queuedLayerFrameCases = (["WebGL", "WebGPU", "native"] as const).flatMap((backend) =>
        [true, false].flatMap((reportsLayers) =>
            [1, 2].flatMap((heldFrames) =>
                [false, true].flatMap((throughRenderLoop) => queuedOutcomes.map((outcome) => ({ backend, reportsLayers, heldFrames, throughRenderLoop, outcome })))
            )
        )
    );

    it.each(queuedLayerFrameCases)(
        "$backend: keeps a quad layer queued behind a request pending for $heldFrames frame(s) out of every frame until it is in effect, then $outcome (reports layers: $reportsLayers, render loop: $throughRenderLoop)",
        async ({ backend, reportsLayers, heldFrames, throughRenderLoop, outcome }) => {
            const { harness, featuresManager, feature } = await startSession(backend, "promise", reportsLayers);
            if (throughRenderLoop) {
                sessionManager.runXRRenderLoop();
            }
            // An earlier request through the session manager, held pending.
            const appLayer = harness.createLayer("app");
            const held = harness.holdNextRequest();
            sessionManager.updateRenderStateAsync({ layers: [...harness.renderState.layers, appLayer] } as unknown as XRRenderState).catch(() => {});
            await flush();

            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer & { transform?: unknown };
            quad.transformNode.position.set(1, 2, 3);
            const subImagesFor = (layer: MockLayer) => harness.binding.getSubImage.mock.calls.filter((call) => call[0] === layer).length;
            for (let frame = 0; frame < heldFrames; frame++) {
                harness.frame(throughRenderLoop);
                await flush();
            }
            // Queued: no sub-image, no transform update.
            expect(harness.rejectedSubImages).toEqual([]);
            expect(subImagesFor(quadLayer)).toBe(0);
            expect(quadLayer.transform).toBeUndefined();

            let rendered = true;
            if (outcome === "earlier accepted") {
                held.resolve();
            } else if (outcome === "earlier rejected") {
                held.reject();
            } else if (outcome === "addition rejected") {
                harness.rejectNextRequest();
                held.resolve();
                rendered = false;
            } else if (outcome === "removed while queued") {
                // Requested behind the addition: the quad never takes effect.
                rendered = !feature.removeLayer(quad);
                held.resolve();
            } else if (outcome === "detach while queued") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
                held.resolve();
                rendered = false;
            } else {
                harness.markEnded();
                await sessionManager.exitXRAsync();
                held.resolve();
                rendered = false;
            }
            await flush();
            await flush();
            for (let frame = 0; frame < 3 && sessionManager.inXRSession; frame++) {
                // The harness rejects (and records) a sub-image request for the quad in any frame it is not in effect.
                harness.frame(throughRenderLoop);
                expect(harness.rejectedSubImages).toEqual([]);
                await flush();
            }
            expect(subImagesFor(quadLayer) > 0).toBe(rendered);
            expect(quadLayer.transform !== undefined).toBe(rendered);
            expect(harness.renderState.layers.includes(quadLayer)).toBe(rendered);

            if (sessionManager.inXRSession) {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            await flush();
            expect(harness.rejectedSubImages).toEqual([]);
            expect(harness.destroyedInUse).toEqual([]);
            expect(appLayer.destroy).not.toHaveBeenCalled();
            // Babylon created the quad: it is released once, whatever happened to it.
            expect(quadLayer.destroy).toHaveBeenCalledTimes(1);
            expect((feature as any)._existingLayers).toHaveLength(0);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // A void host accepts a request at once, but the render state takes effect when the next frame starts: a layer added
    // during a frame (before Layers renders that frame) is not in effect in that frame.
    it.each((["WebGL", "WebGPU", "native"] as const).flatMap((backend) => [true, false].map((reportsLayers) => ({ backend, reportsLayers }))))(
        "$backend: does not render into a quad layer added and accepted during a frame until the next frame (reports layers: $reportsLayers)",
        async ({ backend, reportsLayers }) => {
            const { harness, feature } = await startSession(backend, "void", reportsLayers);
            let quad: Nullable<ReturnType<WebXRLayers["createQuadLayer"]>> = null;
            const observer = sessionManager.onXRFrameObservable.add(
                () => {
                    quad ??= feature.createQuadLayer();
                },
                undefined,
                true
            );
            harness.frame();
            sessionManager.onXRFrameObservable.remove(observer);
            const quadLayer = quad!.layer as unknown as MockLayer;
            expect(harness.renderState.layers).not.toContain(quadLayer);
            expect(harness.rejectedSubImages).toEqual([]);
            expect(harness.binding.getSubImage).not.toHaveBeenCalled();
            harness.frame();
            expect(harness.renderState.layers).toContain(quadLayer);
            expect(harness.binding.getSubImage).toHaveBeenCalledTimes(1);
            expect(harness.rejectedSubImages).toEqual([]);
            harness.markEnded();
            await sessionManager.exitXRAsync();
        }
    );

    // Each render state edit of a layer applies in order, and only the latest one decides whether the layer is tracked: a
    // removal without disposal followed in the same turn by an addition of the same layer (and possibly another removal)
    // must leave the feature's tracking and the render state in agreement, whichever request settles first.
    type ReAddFollowUp = "nothing" | "removeLayer (dispose)" | "removeLayer (keep)" | "removeLayer (keep), then add again";
    const reAddFollowUps: ReAddFollowUp[] = ["nothing", "removeLayer (dispose)", "removeLayer (keep)", "removeLayer (keep), then add again"];
    const reAddCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) => reAddFollowUps.flatMap((followUp) => [true, false].map((reportsLayers) => ({ backend, host, followUp, reportsLayers }))))
    );

    it.each(reAddCases)(
        "$backend, $host host: a quad removed without disposal and added again in the same turn stays tracked and rendered, then $followUp in the same turn (reports layers: $reportsLayers)",
        async ({ backend, host, followUp, reportsLayers }) => {
            const { harness, feature } = await startSession(backend, host, reportsLayers);
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            for (let frame = 0; frame < 2; frame++) {
                await flush();
                harness.frame();
            }
            expect(harness.renderState.layers).toContain(quadLayer);
            const subImages = () => harness.binding.getSubImage.mock.calls.filter((call) => call[0] === quadLayer).length;

            expect(feature.removeLayer(quad, false)).toBe(true);
            feature.addXRSessionLayer(quad as WebXRLayerWrapper<WebXRSupportedLayerType>);
            const disposed = followUp === "removeLayer (dispose)";
            const removed = followUp === "removeLayer (dispose)" || followUp === "removeLayer (keep)";
            const secondRemovalRequested = followUp !== "nothing" && feature.removeLayer(quad, disposed);
            expect(secondRemovalRequested).toBe(followUp !== "nothing");
            if (followUp === "removeLayer (keep), then add again") {
                feature.addXRSessionLayer(quad as WebXRLayerWrapper<WebXRSupportedLayerType>);
            }
            for (let frame = 0; frame < 3; frame++) {
                await flush();
                harness.frame();
                expect(harness.rejectedSubImages).toEqual([]);
            }
            const rendered = subImages();
            await flush();
            harness.frame();

            const tracked = (feature as any)._existingLayers as unknown[];
            expect({
                composed: harness.renderState.layers.includes(quadLayer),
                lastRequestHoldsQuad: !!harness.requests.at(-1)!.layers?.includes(quadLayer),
                tracked: tracked.filter((layer) => layer === quad).length,
                renderedInto: subImages() > rendered,
                destroyed: quadLayer.destroy.mock.calls.length,
                transformNodeDisposed: quad.transformNode.isDisposed(),
            }).toEqual({
                composed: !removed,
                lastRequestHoldsQuad: !removed,
                tracked: removed ? 0 : 1,
                renderedInto: !removed,
                destroyed: disposed ? 1 : 0,
                transformNodeDisposed: disposed,
            });

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            // Tracked layers are released when the session ends; a layer removed without disposal is the app's.
            expect(quadLayer.destroy).toHaveBeenCalledTimes(followUp === "removeLayer (keep)" ? 0 : 1);
            expect(harness.destroyedInUse).toEqual([]);
            expect(harness.rejectedSubImages).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // The edits of a quad, settled by the session either in the same turn or one request per XR frame: a frame between two
    // settlements applies the render state of the first (WebXR Device API, updateRenderState(): the pending render state is
    // applied when the next animation frame starts), so the feature must not render into a layer that the render state in
    // effect does not hold (WebXR Layers, getSubImage(): InvalidStateError), nor destroy one that a request it makes later
    // still holds. "behind an earlier request": a request of the app is pending, so the quad's addition is queued.
    type EditSequence =
        | "removed without disposal and added again while its addition is pending"
        | "removed without disposal, added again, then removed with disposal, while its addition is pending"
        | "removed without disposal, added again, removed and added again, while its addition is pending"
        | "removed without disposal while its addition is pending"
        | "removed with disposal while its addition is pending"
        | "removed without disposal and added again once in effect"
        | "added behind an earlier request, then the feature is detached"
        | "added behind an earlier request, then the feature is disabled"
        | "added behind an earlier request, then removed without disposal and added again";
    // The quad's state once every request settled, when the session accepts them all: tracked (and composed, and rendered
    // into), and how many times it is destroyed before the session ends.
    const editSequences: Record<EditSequence, { tracked: boolean; destroyed: number }> = {
        "removed without disposal and added again while its addition is pending": { tracked: true, destroyed: 0 },
        "removed without disposal, added again, then removed with disposal, while its addition is pending": { tracked: false, destroyed: 1 },
        "removed without disposal, added again, removed and added again, while its addition is pending": { tracked: true, destroyed: 0 },
        "removed without disposal while its addition is pending": { tracked: false, destroyed: 0 },
        "removed with disposal while its addition is pending": { tracked: false, destroyed: 1 },
        "removed without disposal and added again once in effect": { tracked: true, destroyed: 0 },
        "added behind an earlier request, then the feature is detached": { tracked: false, destroyed: 1 },
        "added behind an earlier request, then the feature is disabled": { tracked: false, destroyed: 1 },
        "added behind an earlier request, then removed without disposal and added again": { tracked: true, destroyed: 0 },
    };
    type Settling = "in the same turn" | "one request per frame";
    // Which request the session rejects, counted from the first one the sequence makes.
    type Rejection = "none" | "the first" | "the second";
    const settleCases = backends.flatMap((backend) =>
        (Object.keys(editSequences) as EditSequence[]).flatMap((sequence) =>
            (["in the same turn", "one request per frame"] as Settling[]).flatMap((settling) =>
                (["none", "the first", "the second"] as Rejection[]).flatMap((rejection) =>
                    [true, false].map((reportsLayers) => ({ backend, sequence, settling, rejection, reportsLayers }))
                )
            )
        )
    );

    it.each(settleCases)(
        "$backend, promise host: a quad $sequence, the requests settled $settling, $rejection rejected (reports layers: $reportsLayers)",
        async ({ backend, sequence, settling, rejection, reportsLayers }) => {
            const { harness, featuresManager, feature } = await startSession(backend, "promise", reportsLayers);
            const held = harness.holdEveryRequest();
            const firstRequest = harness.requests.length;
            const quadLayers: MockLayer[] = [];
            let quad: Nullable<ReturnType<WebXRLayers["createQuadLayer"]>> = null;
            const createQuad = () => {
                quad = feature.createQuadLayer()!;
                quadLayers.push(quad.layer as unknown as MockLayer);
            };
            const wrapper = () => quad as unknown as WebXRLayerWrapper<WebXRSupportedLayerType>;
            const quadSubImages = () => harness.binding.getSubImage.mock.calls.filter((call) => call[0] === quadLayers[0]).length;
            const settleOne = async (frameAfter: boolean) => {
                const index = harness.requests.length - held.length;
                const next = held.shift()!;
                const rejectedIndex = rejection === "the first" ? 0 : rejection === "the second" ? 1 : -1;
                if (index - firstRequest === rejectedIndex) {
                    next.reject();
                } else {
                    next.resolve();
                }
                await flush();
                if (frameAfter) {
                    const before = quadSubImages();
                    const trackedInFrame = ((feature as any)._existingLayers as unknown[]).includes(quad);
                    harness.frame();
                    // In every frame: no sub-image of a layer that is not in effect, no layer destroyed while in use.
                    expect(harness.rejectedSubImages).toEqual([]);
                    expect(harness.destroyedInUse).toEqual([]);
                    if (reportsLayers) {
                        // A runtime that reports its layers says whether the quad is in effect in this frame, however many of
                        // its edits are still unsettled: a quad the feature tracks is rendered into exactly when it is.
                        const composedInFrame = harness.renderState.layers.includes(quadLayers[0]);
                        expect({ renderedInto: quadSubImages() > before }).toEqual({ renderedInto: trackedInFrame && composedInFrame });
                    }
                    await flush();
                }
            };

            if (sequence.startsWith("added behind an earlier request")) {
                sessionManager.updateRenderStateAsync({ layers: [...harness.renderState.layers, harness.createLayer("app")] } as unknown as XRRenderState).catch(() => {});
                createQuad();
                if (sequence.endsWith("detached")) {
                    featuresManager.detachFeature(WebXRFeatureName.LAYERS);
                } else if (sequence.endsWith("disabled")) {
                    featuresManager.disableFeature(WebXRFeatureName.LAYERS);
                } else {
                    feature.removeLayer(quad!, false);
                    feature.addXRSessionLayer(wrapper());
                }
            } else {
                createQuad();
                if (sequence.endsWith("once in effect")) {
                    await settleOne(true);
                    harness.frame();
                }
                feature.removeLayer(quad!, sequence.startsWith("removed with disposal"));
                if (sequence.includes("added again")) {
                    feature.addXRSessionLayer(wrapper());
                }
                if (sequence.includes("then removed with disposal")) {
                    feature.removeLayer(quad!, true);
                } else if (sequence.includes("removed and added again")) {
                    feature.removeLayer(quad!, false);
                    feature.addXRSessionLayer(wrapper());
                }
            }
            // A frame before the first settlement as well: nothing is in effect yet.
            harness.frame();
            expect(harness.rejectedSubImages).toEqual([]);
            const frameBetween = settling === "one request per frame";
            for (let guard = 0; held.length && guard < 10; guard++) {
                await settleOne(frameBetween);
            }
            expect(held).toHaveLength(0);
            const quadLayer = quadLayers[0];
            const subImages = () => harness.binding.getSubImage.mock.calls.filter((call) => call[0] === quadLayer).length;
            for (let frame = 0; frame < 2; frame++) {
                harness.frame();
                await flush();
            }
            const rendered = subImages();
            harness.frame();

            // Whatever was rejected: the feature tracks the quad if and only if the render state holds it, and renders into
            // it if and only if it tracks it.
            const tracked = ((feature as any)._existingLayers as unknown[]).includes(quad);
            const composed = harness.renderState.layers.includes(quadLayer);
            expect({ composed, renderedInto: subImages() > rendered }).toEqual({ composed: tracked, renderedInto: tracked });
            const expected = editSequences[sequence];
            // Whether a request the session accepted held the quad, from the harness's own record of the requests.
            const everAccepted = harness.requests.some((request) => request.state === "accepted" && !!request.layers?.includes(quadLayer));
            if (sequence.endsWith("detached") || sequence.endsWith("disabled")) {
                // The quad's addition was still queued when the feature was released: no request ever held it.
                expect(everAccepted).toBe(false);
                expect(harness.requests.some((request) => !!request.layers?.includes(quadLayer))).toBe(false);
            }
            if (rejection === "none") {
                // A runtime that does not report its layers may compose a layer that no accepted request held: such a layer
                // is destroyed only when the session ends.
                expect({ tracked, destroyed: quadLayer.destroy.mock.calls.length }).toEqual({
                    tracked: expected.tracked,
                    destroyed: reportsLayers || everAccepted ? expected.destroyed : 0,
                });
            } else if (!reportsLayers && !everAccepted) {
                expect(quadLayer.destroy).not.toHaveBeenCalled();
            }
            expect(harness.rejectedSubImages).toEqual([]);
            expect(harness.destroyedInUse).toEqual([]);
            expect(harness.submittedDestroyed).toEqual([]);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            // Babylon created the quad: it is released once, unless the app took it over (removed without disposal last).
            if (rejection === "none" || sequence.endsWith("detached") || sequence.endsWith("disabled")) {
                // A quad released by the detach is Babylon's to destroy whichever request the session rejected.
                expect(quadLayer.destroy).toHaveBeenCalledTimes(expected.tracked || expected.destroyed ? 1 : 0);
            }
            expect(quadLayer.destroy.mock.calls.length).toBeLessThanOrEqual(1);
            expect(harness.submittedDestroyed).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // While a later edit of a quad is unsettled, an earlier addition of it can take effect: the session renders it, and its
    // sub-image is valid (WebXR Layers, getSubImage(): only a layer outside the render state in effect is rejected). A
    // runtime that reports its layers (`session.renderState.layers`, the active render state: WebXR Device API, 4.1
    // "XRSession") says so in every frame; without that, the quad waits for its latest addition to be in effect.
    const unsettledSequences = {
        "added, removed without disposal and added again": ["add", "remove", "add"],
        "added, removed without disposal, added again, removed and added again": ["add", "remove", "add", "remove", "add"],
        "added behind an earlier request, removed without disposal and added again": ["app", "add", "remove", "add"],
    } as const;
    const unsettledCases = backends.flatMap((backend) =>
        (Object.keys(unsettledSequences) as Array<keyof typeof unsettledSequences>).flatMap((sequence) =>
            [true, false].map((reportsLayers) => ({ backend, sequence, reportsLayers }))
        )
    );

    it.each(unsettledCases)(
        "$backend, promise host: a quad $sequence, one request settled per frame, is rendered into in exactly the frames it is in effect (reports layers: $reportsLayers)",
        async ({ backend, sequence, reportsLayers }) => {
            const { harness, feature } = await startSession(backend, "promise", reportsLayers);
            const held = harness.holdEveryRequest();
            let quad: Nullable<ReturnType<WebXRLayers["createQuadLayer"]>> = null;
            const steps = unsettledSequences[sequence];
            for (const step of steps) {
                if (step === "app") {
                    sessionManager.updateRenderStateAsync({ layers: [...harness.renderState.layers, harness.createLayer("app")] } as unknown as XRRenderState).catch(() => {});
                } else if (step === "remove") {
                    expect(feature.removeLayer(quad!, false)).toBe(true);
                } else if (quad) {
                    feature.addXRSessionLayer(quad as unknown as WebXRLayerWrapper<WebXRSupportedLayerType>);
                } else {
                    quad = feature.createQuadLayer()!;
                }
            }
            const quadLayer = quad!.layer as unknown as MockLayer & { transform?: unknown };
            const subImages = () => harness.binding.getSubImage.mock.calls.filter((call) => call[0] === quadLayer).length;
            const composed: boolean[] = [];
            const renderedInto: boolean[] = [];
            for (let guard = 0; held.length && guard < 10; guard++) {
                held.shift()!.resolve();
                await flush();
                const before = subImages();
                harness.frame();
                expect(harness.rejectedSubImages).toEqual([]);
                composed.push(harness.renderState.layers.includes(quadLayer));
                renderedInto.push(subImages() > before);
            }
            // One frame per request: the quad is in effect after each of its additions, and out of it after each removal.
            expect(composed).toEqual(steps.map((step) => step === "add"));
            // The latest addition is in effect in the last frame: rendered into whether or not the runtime reports its layers.
            // Before that, only a runtime that reports its layers can confirm that an earlier addition is in effect.
            expect(renderedInto).toEqual(composed.map((inEffect, index) => inEffect && (reportsLayers || index === composed.length - 1)));
            expect(quadLayer.transform).toBeDefined();
            expect(((feature as any)._additionsNotInEffect as Map<unknown, unknown>).size).toBe(0);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(quadLayer.destroy).toHaveBeenCalledTimes(1);
            expect(harness.destroyedInUse).toEqual([]);
            expect(harness.rejectedSubImages).toEqual([]);
        }
    );

    // The start of every XR frame checks the retired layers while requests are pending: that check must not replay the queued
    // edits (each builds a new layer list) nor rebuild the projected render state. With nothing pending, retirement observes
    // no frame at all.
    it.each(backends.flatMap((backend) => [true, false].map((reportsLayers) => ({ backend, reportsLayers }))))(
        "$backend, promise host: XR frames replay no queued edit while requests are pending, and observe nothing once none is (reports layers: $reportsLayers)",
        async ({ backend, reportsLayers }) => {
            const { harness, featuresManager, feature } = await startSession(backend, "promise", reportsLayers);
            let editRuns = 0;
            vi.spyOn(sessionManager, "_editRenderStateLayers").mockImplementation((edit, onSettled, adds, stillAdds) =>
                WebXRSessionManager.prototype._editRenderStateLayers.call(
                    sessionManager,
                    (layers) => {
                        editRuns++;
                        return edit(layers);
                    },
                    onSettled,
                    adds,
                    stillAdds
                )
            );
            const projected = vi.spyOn(sessionManager, "_projectedRenderStateLayers", "get");
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            for (let frame = 0; frame < 2; frame++) {
                await flush();
                harness.frame();
            }
            expect(harness.renderState.layers).toContain(quadLayer);

            // Steady frames, nothing pending: no edit, no projection, no retirement observer.
            const frameObservers = sessionManager.onXRFrameObservable.observers.length;
            editRuns = 0;
            projected.mockClear();
            for (let frame = 0; frame < 5; frame++) {
                harness.frame();
                await flush();
            }
            expect({ editRuns, projected: projected.mock.calls.length, retirementObserved: !!(sessionManager as any)._removeRetirementObservers }).toEqual({
                editRuns: 0,
                projected: 0,
                retirementObserved: false,
            });
            expect(sessionManager.onXRFrameObservable.observers.length).toBe(frameObservers);

            // An app request held pending; the feature is detached (retiring the quad, still in effect), attached again (its
            // new projection layer's addition queued) and detached again: the new projection layer is retired, and the
            // queued addition can still install it, so it stays alive while the app's request is pending.
            const earlier = harness.holdNextRequest();
            sessionManager.updateRenderState({ layers: [...harness.renderState.layers, harness.createLayer("app")] as unknown as XRLayer[] });
            featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            featuresManager.attachFeature(WebXRFeatureName.LAYERS);
            const queuedProjection = harness.binding.createProjectionLayer.mock.results.at(-1)!.value as MockLayer;
            featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            const retired = () => ((sessionManager as any)._retiredLayers as Array<{ wrappedLayer: { layer: unknown } }>).map((entry) => entry.wrappedLayer.layer);
            expect(retired()).toEqual(expect.arrayContaining([quadLayer, queuedProjection]));
            editRuns = 0;
            projected.mockClear();
            for (let frame = 0; frame < 5; frame++) {
                harness.frame();
                await flush();
                expect(retired()).toContain(queuedProjection);
            }
            expect({ editRuns, projected: projected.mock.calls.length }).toEqual({ editRuns: 0, projected: 0 });

            earlier.resolve();
            for (let frame = 0; frame < 3; frame++) {
                await flush();
                harness.frame();
            }
            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(harness.destroyedInUse).toEqual([]);
            expect(harness.submittedDestroyed).toEqual([]);
            expect(quadLayer.destroy).toHaveBeenCalledTimes(1);
            // The queued addition installed the retired projection layer, and the camera rendered through it until the end.
            expect(harness.requests.at(-1)!.layers).toContain(queuedProjection);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );

    // An addition the session accepted in an earlier frame and an app request superseded before it took effect: each XR frame
    // checks the reported layers once for the waiting quad (WebXRSessionManager._isLayerInEffect), not a second time.
    it.each(backends)("%s, promise host: a quad whose accepted addition an app request superseded is checked against the reported layers once per XR frame", async (backend) => {
        const { harness, feature } = await startSession(backend, "promise");
        const held = harness.holdEveryRequest();
        const quad = feature.createQuadLayer()!;
        const quadLayer = quad.layer as unknown as MockLayer;
        const appLayer = harness.createLayer("app");
        sessionManager.updateRenderState({ layers: [...harness.renderState.layers, appLayer] as unknown as XRLayer[] });
        expect(held).toHaveLength(2);
        while (held.length) {
            held.shift()!.resolve();
            await flush();
        }
        harness.frame();
        expect(harness.renderState.layers).toContain(appLayer);
        expect(harness.renderState.layers).not.toContain(quadLayer);
        expect(((feature as any)._additionsNotInEffect as Map<unknown, unknown>).has(quad)).toBe(true);

        const reported = [...harness.renderState.layers];
        harness.renderState.layers = reported;
        const includes = vi.spyOn(reported, "includes");
        const frames = 5;
        for (let frame = 0; frame < frames; frame++) {
            harness.frame();
            await flush();
        }
        expect(includes.mock.calls.filter((call) => call[0] === quadLayer)).toHaveLength(frames);
        expect(harness.binding.getSubImage.mock.calls.filter((call) => call[0] === quadLayer)).toHaveLength(0);
        expect(harness.rejectedSubImages).toEqual([]);

        harness.markEnded();
        await sessionManager.exitXRAsync();
        await flush();
    });

    // A runtime that does not report `renderState.layers` gives no way to see a layer the app put in the render state on the
    // XRSession directly: a layer that no request accepted through the session manager held must not be destroyed before
    // the session ends.
    const unseenInstallCases = backends.flatMap((backend) =>
        rejectingHosts.flatMap((host) =>
            (["session.updateRenderState", "nobody"] as const).flatMap((installer) =>
                [true, false].flatMap((dispose) => [true, false].map((reportsLayers) => ({ backend, host, installer, dispose, reportsLayers })))
            )
        )
    );

    it.each(unseenInstallCases)(
        "$backend, $host host: never destroys in use a quad whose addition was rejected and that $installer installed, then removeLayer (dispose: $dispose, reports layers: $reportsLayers)",
        async ({ backend, host, installer, dispose, reportsLayers }) => {
            const { harness, feature } = await startSession(backend, host, reportsLayers);
            harness.rejectNextRequest();
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            await flush();
            harness.frame();
            if (installer === "session.updateRenderState") {
                install([...harness.renderState.layers, quadLayer], installer, harness.session);
                await flush();
                harness.frame();
            }
            expect(harness.renderState.layers.includes(quadLayer)).toBe(installer !== "nobody");

            expect(feature.removeLayer(quad, dispose)).toBe(true);
            for (let frame = 0; frame < 3; frame++) {
                await flush();
                harness.frame();
            }
            expect(harness.destroyedInUse).toEqual([]);
            // Only a runtime that reports its layers can tell that nobody installed it.
            const destroyedDuringSession = dispose && installer === "nobody" && reportsLayers;
            expect(quadLayer.destroy).toHaveBeenCalledTimes(destroyedDuringSession ? 1 : 0);
            expect(feature.removeLayer(quad, dispose)).toBe(false);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(quadLayer.destroy).toHaveBeenCalledTimes(dispose ? 1 : 0);
            expect(quad.transformNode.isDisposed()).toBe(dispose);
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // A wrapper releases its render target provider, its native layer and its transform node independently: a step that
    // throws once neither skips the others nor marks itself done, and the error reaches whoever disposed the wrapper.
    type CleanupRelease = "app dispose" | "removeLayer" | "detach" | "session end" | "session end, exit fails";
    const cleanupReleases: CleanupRelease[] = ["app dispose", "removeLayer", "detach", "session end", "session end, exit fails"];
    const cleanupCases = backends.flatMap((backend) => cleanupReleases.map((release) => ({ backend, release })));

    it.each(cleanupCases)(
        "$backend: a render target provider whose disposal throws once on $release still lets the other releases run, and disposing again retries only it",
        async ({ backend, release }) => {
            const { harness, featuresManager, feature } = await startSession(backend, "void");
            const quad = feature.createQuadLayer()!;
            const other = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            const otherLayer = other.layer as unknown as MockLayer;
            harness.frame();
            harness.frame();
            const provider = (quad as WebXRLayerWrapper<WebXRSupportedLayerType>).renderTargetTextureProvider!;
            const failure = new Error("render target disposal failed");
            const disposeProvider = vi.spyOn(provider, "dispose").mockImplementationOnce(() => {
                throw failure;
            });
            const disposeTransformNode = vi.spyOn(quad.transformNode, "dispose");
            const exitFails = release === "session end, exit fails";

            let thrown: unknown = null;
            if (release === "app dispose") {
                // Out of the render state first, so that the app may dispose it.
                feature.removeLayer(quad, false);
                harness.frame();
                harness.frame();
                try {
                    quad.dispose();
                } catch (error) {
                    thrown = error;
                }
            } else if (release === "removeLayer") {
                feature.removeLayer(quad);
                feature.removeLayer(other);
            } else if (release === "detach") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            } else {
                if (exitFails) {
                    harness.session.end.mockImplementation(async () => {
                        throw new DOMException("end failed", "InvalidStateError");
                    });
                } else {
                    harness.markEnded();
                }
                await sessionManager.exitXRAsync().catch(() => {});
                await flush();
            }
            for (let frame = 0; frame < 3 && sessionManager.inXRSession; frame++) {
                harness.frame();
            }
            // The error reaches the app that disposed the wrapper, or is logged by the session manager that released it.
            const logged = vi
                .mocked(Logger.Warn)
                .mock.calls.some((call) => Array.isArray(call[0]) && call[0][0] === "Could not dispose an XR layer wrapper." && call[0][1] === failure);
            expect({ thrown, logged }).toEqual(release === "app dispose" ? { thrown: failure, logged: false } : { thrown: null, logged: true });

            // Everything but the provider is released, once, and so is the other quad.
            const nativeDestroyed = exitFails ? 0 : 1;
            expect({
                providerDisposals: disposeProvider.mock.calls.length,
                providerKept: (quad as WebXRLayerWrapper<WebXRSupportedLayerType>).renderTargetTextureProvider === provider,
                destroyed: quadLayer.destroy.mock.calls.length,
                transformNodeDisposals: disposeTransformNode.mock.calls.length,
                otherDestroyed: release === "app dispose" ? null : otherLayer.destroy.mock.calls.length,
                otherReleased: release === "app dispose" ? null : other.transformNode.isDisposed(),
            }).toEqual({
                providerDisposals: 1,
                providerKept: true,
                destroyed: nativeDestroyed,
                transformNodeDisposals: 1,
                otherDestroyed: release === "app dispose" ? null : nativeDestroyed,
                otherReleased: release === "app dispose" ? null : true,
            });

            // Disposing again retries the provider only.
            quad.dispose();
            quad.dispose();
            expect(disposeProvider).toHaveBeenCalledTimes(2);
            expect((quad as WebXRLayerWrapper<WebXRSupportedLayerType>).renderTargetTextureProvider).toBeNull();
            expect(quadLayer.destroy).toHaveBeenCalledTimes(nativeDestroyed);
            expect(disposeTransformNode).toHaveBeenCalledTimes(1);

            if (sessionManager.inXRSession) {
                harness.markEnded();
                await sessionManager.exitXRAsync();
                await flush();
            }
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // An observer of something the wrapper releases (a render target of its provider, or its transform node) can dispose
    // the wrapper again synchronously, whoever started the disposal: the nested call does not reenter a step in progress,
    // and the disposal in progress finishes. A step that also throws once is still retried by the next disposal.
    type NestedSource = "render target" | "transform node";
    const nestedCases = backends.flatMap((backend) =>
        (["render target", "transform node"] as NestedSource[]).flatMap((source) =>
            cleanupReleases.flatMap((release) => [false, true].map((failsOnce) => ({ backend, source, release, failsOnce })))
        )
    );

    it.each(nestedCases)(
        "$backend: a synchronous dispose() from an observer of its $source on $release does not reenter the disposal (provider throws once: $failsOnce)",
        async ({ backend, source, release, failsOnce }) => {
            const { harness, featuresManager, feature } = await startSession(backend, "void");
            const quad = feature.createQuadLayer()!;
            const quadLayer = quad.layer as unknown as MockLayer;
            harness.frame();
            harness.frame();
            const provider = (quad as WebXRLayerWrapper<WebXRSupportedLayerType>).renderTargetTextureProvider!;
            const renderTarget = (provider as any)._renderTargetTextures[0];
            expect(renderTarget).toBeDefined();
            let nestedCalls = 0;
            const disposeAgain = () => {
                nestedCalls++;
                quad.dispose();
            };
            if (source === "render target") {
                renderTarget.onDisposeObservable.add(disposeAgain);
            } else {
                quad.transformNode.onDisposeObservable.add(disposeAgain);
            }
            const failure = new Error("render target disposal failed");
            const disposeProviderOriginal = provider.dispose;
            const disposeProvider = vi.spyOn(provider, "dispose");
            if (failsOnce) {
                disposeProvider.mockImplementationOnce(() => {
                    disposeProviderOriginal.call(provider);
                    throw failure;
                });
            }
            const disposeRenderTarget = vi.spyOn(renderTarget, "dispose");
            const disposeTransformNode = vi.spyOn(quad.transformNode, "dispose");
            const exitFails = release === "session end, exit fails";

            let thrown: unknown = null;
            if (release === "app dispose") {
                feature.removeLayer(quad, false);
                harness.frame();
                harness.frame();
                try {
                    quad.dispose();
                } catch (error) {
                    thrown = error;
                }
            } else if (release === "removeLayer") {
                feature.removeLayer(quad);
            } else if (release === "detach") {
                featuresManager.detachFeature(WebXRFeatureName.LAYERS);
            } else {
                if (exitFails) {
                    harness.session.end.mockImplementation(async () => {
                        throw new DOMException("end failed", "InvalidStateError");
                    });
                } else {
                    harness.markEnded();
                }
                await sessionManager.exitXRAsync().catch(() => {});
                await flush();
            }
            for (let frame = 0; frame < 3 && sessionManager.inXRSession; frame++) {
                harness.frame();
            }

            const nativeDestroyed = exitFails ? 0 : 1;
            expect({
                nestedCalls,
                thrown: thrown === failure,
                providerDisposals: disposeProvider.mock.calls.length,
                renderTargetDisposals: disposeRenderTarget.mock.calls.length,
                destroyed: quadLayer.destroy.mock.calls.length,
                transformNodeDisposals: disposeTransformNode.mock.calls.length,
            }).toEqual({
                nestedCalls: 1,
                thrown: failsOnce && release === "app dispose",
                providerDisposals: 1,
                renderTargetDisposals: 1,
                destroyed: nativeDestroyed,
                transformNodeDisposals: 1,
            });
            expect((quad as WebXRLayerWrapper<WebXRSupportedLayerType>).renderTargetTextureProvider).toBe(failsOnce ? provider : null);

            // The guard does not outlive the disposal: disposing again retries what failed, and only that.
            quad.dispose();
            expect({
                providerDisposals: disposeProvider.mock.calls.length,
                renderTargetDisposals: disposeRenderTarget.mock.calls.length,
                destroyed: quadLayer.destroy.mock.calls.length,
                transformNodeDisposals: disposeTransformNode.mock.calls.length,
            }).toEqual({ providerDisposals: failsOnce ? 2 : 1, renderTargetDisposals: 1, destroyed: nativeDestroyed, transformNodeDisposals: 1 });
            expect((quad as WebXRLayerWrapper<WebXRSupportedLayerType>).renderTargetTextureProvider).toBeNull();

            if (sessionManager.inXRSession) {
                harness.markEnded();
                await sessionManager.exitXRAsync();
                await flush();
            }
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
        }
    );

    // Layers is disabled while the request with its first projection layer is pending. Detaching leaves projection layers
    // in the render state, so a session that then accepts the request composes that projection from the next frame on, in
    // place of the base layer it had (WebXR Layers, 11.2 "updateRenderState changes": setting `layers` clears the base
    // layer): the camera must render through it, although the feature no longer tracks it.
    type Before = "no XR frame yet" | "XR frames without a base layer" | "an XRWebGLLayer base layer";
    type Settlement = "accepted" | "rejected" | "accepted, then re-enabled" | "accepted after re-enabling" | "accepted after the session ended";
    const firstProjectionCases = backends.flatMap((backend) =>
        (["no XR frame yet", "XR frames without a base layer", "an XRWebGLLayer base layer"] as Before[])
            .filter((before) => before !== "an XRWebGLLayer base layer" || backend === "WebGL")
            .flatMap((before) =>
                (["disable", "detach"] as const).flatMap((release) =>
                    [true, false].flatMap((reportsLayers) =>
                        (["accepted", "rejected", "accepted, then re-enabled", "accepted after re-enabling", "accepted after the session ended"] as Settlement[]).flatMap(
                            // queued: the projection's request is only made after the release, once an earlier request settles,
                            // in the same turn or after an XR frame.
                            (settlement) =>
                                (["not queued", "queued", "queued, a frame before the earlier request settles"] as const)
                                    .filter((queuing) => queuing !== "queued, a frame before the earlier request settles" || before !== "no XR frame yet")
                                    .map((queuing) => ({ backend, before, release, reportsLayers, settlement, queuing }))
                        )
                    )
                )
            )
    );

    it.each(firstProjectionCases)(
        "$backend, promise host: $release while the first projection request is pending after $before, then $settlement (reports layers: $reportsLayers, $queuing behind an earlier request)",
        async ({ backend, before, release, reportsLayers, settlement, queuing }) => {
            const queued = queuing !== "not queued";
            const harness = createHarness(backend, "promise", reportsLayers);
            await sessionManager.initializeSessionAsync("immersive-vr");
            sessionManager.referenceSpace = { name: "reference" } as unknown as XRReferenceSpace;
            sessionManager.viewerReferenceSpace = { name: "viewer" } as unknown as XRReferenceSpace;
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer as unknown;
            const eyeProvider = () => ((sessionManager as any)._eyeRTTProvider ?? null) as unknown;
            // Whether the session manager still holds the wrapper of a layer the feature released, to dispose it later.
            const isRetained = (layer: MockLayer) =>
                (sessionManager as any)._retiredLayers.some((retired: { wrappedLayer: { layer: unknown } }) => retired.wrappedLayer.layer === layer);
            let previous: unknown;
            if (before === "an XRWebGLLayer base layer") {
                previous = { framebufferWidth: 512, framebufferHeight: 512 };
                sessionManager.updateRenderState({ baseLayer: previous as XRWebGLLayer });
                await flush();
            }
            if (before !== "no XR frame yet") {
                harness.frame();
            }
            expect(baseLayer()).toBe(previous);

            const featuresManager = new WebXRFeaturesManager(sessionManager);
            const releaseFeature = () => {
                if (release === "disable") {
                    featuresManager.disableFeature(WebXRFeatureName.LAYERS);
                } else {
                    featuresManager.detachFeature(WebXRFeatureName.LAYERS);
                }
            };
            let first: ReturnType<typeof harness.holdNextRequest>;
            if (queued) {
                // A request of the app that the session rejects later: until then, the projection's edit waits.
                const earlier = harness.holdNextRequest();
                sessionManager.updateRenderState({ layers: [harness.createLayer("quad") as unknown as XRLayer] });
                const requestCount = harness.requests.length;
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
                expect(harness.requests).toHaveLength(requestCount);
                if (before !== "no XR frame yet") {
                    harness.frame();
                }
                releaseFeature();
                if (queuing === "queued, a frame before the earlier request settles") {
                    // The released projection's wrapper and provider stay alive while the queued edit can still install it.
                    const queuedProjection = harness.binding.createProjectionLayer.mock.results.at(-1)!.value as MockLayer;
                    harness.frame();
                    await flush();
                    expect(isRetained(queuedProjection)).toBe(true);
                }
                first = harness.holdNextRequest();
                earlier.reject();
                await flush();
                expect(harness.requests).toHaveLength(requestCount + 1);
            } else {
                first = harness.holdNextRequest();
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
                if (before !== "no XR frame yet") {
                    harness.frame();
                }
                releaseFeature();
            }
            const firstRequest = harness.requests.at(-1)!;
            const projection = firstRequest.layers![0];
            expect(harness.submittedDestroyed).toEqual([]);
            expect(firstRequest.layers).toEqual([projection]);
            expect(firstRequest.state).toBe("pending");
            expect(baseLayer()).toBe(previous);
            // The steady frames after the projection is the base layer: the camera keeps the same provider, with no request.
            const expectSteadyFrames = async (layer: MockLayer) => {
                const provider = eyeProvider();
                // The harness's WebGL sub-images have no texture to key a render target on, as in the cases above.
                const eyeTarget = backend === "WebGL" ? null : sessionManager.getRenderTargetTextureForView(leftEye);
                const requestCount = harness.requests.length;
                for (let frame = 0; frame < 4; frame++) {
                    await flush();
                    harness.frame();
                    expect(harness.renderState.layers).toEqual([layer]);
                    expect(baseLayer()).toBe(layer);
                    expect(eyeProvider()).toBe(provider);
                    expect(backend === "WebGL" ? null : sessionManager.getRenderTargetTextureForView(leftEye)).toBe(eyeTarget);
                }
                expect(harness.requests).toHaveLength(requestCount);
            };
            // The first frame with the layer in effect: the camera renders through it.
            const expectEyeTargetFrom = (layer: MockLayer) => {
                harness.frame();
                expect(harness.renderState.layers).toEqual([layer]);
                expect(baseLayer()).toBe(layer);
                expect(eyeProvider()).not.toBeNull();
                if (backend !== "WebGL") {
                    // The WebGL provider needs a real context to wrap the sub-image textures.
                    expect(sessionManager.getRenderTargetTextureForView(leftEye)).not.toBeNull();
                }
            };

            if (settlement === "accepted") {
                first.resolve();
                await flush();
                expectEyeTargetFrom(projection);
                await expectSteadyFrames(projection);
            } else if (settlement === "rejected") {
                first.reject();
                for (let frame = 0; frame < 3; frame++) {
                    await flush();
                    harness.frame();
                    expect(harness.renderState.layers).toEqual([]);
                    expect(baseLayer()).toBe(previous);
                    expect(eyeProvider() !== null).toBe(!!previous);
                }
                // Nobody else can release the projection the session never took. A runtime that does not report its layers
                // may compose a layer no accepted request held: it is released when the session ends.
                expect(isRetained(projection)).toBe(!reportsLayers);
            } else if (settlement === "accepted, then re-enabled") {
                first.resolve();
                await flush();
                expectEyeTargetFrom(projection);
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
                featuresManager.attachFeature(WebXRFeatureName.LAYERS);
                const replacement = harness.requests.at(-1)!.layers![0];
                expect(replacement).not.toBe(projection);
                // Requested, not in effect: the retained projection still feeds the camera.
                expect(baseLayer()).toBe(projection);
                await flush();
                expectEyeTargetFrom(replacement);
                await expectSteadyFrames(replacement);
                expect(isRetained(projection)).toBe(false);
            } else if (settlement === "accepted after re-enabling") {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
                featuresManager.attachFeature(WebXRFeatureName.LAYERS);
                // The replacement's edit waits for the first request, and its own request stays pending for a frame.
                const second = harness.holdNextRequest();
                const requestCount = harness.requests.length;
                first.resolve();
                await flush();
                expect(harness.requests).toHaveLength(requestCount + 1);
                const replacement = harness.requests.at(-1)!.layers![0];
                expect(harness.requests.at(-1)!.state).toBe("pending");
                // This frame starts with the first projection in effect, and nothing else.
                expectEyeTargetFrom(projection);
                second.resolve();
                await flush();
                expectEyeTargetFrom(replacement);
                await expectSteadyFrames(replacement);
                expect(isRetained(projection)).toBe(false);
            } else {
                harness.markEnded();
                await sessionManager.exitXRAsync();
                first.resolve();
                await flush();
                expect(eyeProvider()).toBeNull();
            }
            expect(harness.rejectedSubImages).toEqual([]);

            if (sessionManager.inXRSession) {
                harness.markEnded();
                await sessionManager.exitXRAsync();
            }
            await flush();
            expect(sessionManager._getBaseLayerWrapper()).toBeNull();
            expect(harness.destroyedInUse).toEqual([]);
            expect(harness.submittedDestroyed).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
            expect((sessionManager as any)._pendingBaseLayer).toBeNull();
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );
    // A base layer is registered and no XR frame has started. Layers is disabled while the request with its projection
    // layer B is pending, and the session then accepts it. An accepted render state is the session's pending render state
    // until an XR animation frame applies it (WebXR Device API, 4.1 "XRSession": `renderState` is the active render
    // state; 4.3 "Animation Frames"; WebXR Layers, 11.2 "updateRenderState changes"), and a later update can replace it
    // before that: the camera keeps the base layer it has until a frame starts with B in effect.
    type Registered = "the projection layer of an earlier attach" | "an XRWebGLLayer base layer";
    type Outcome =
        | "the app restores the previous layers through the session manager"
        | "the app restores the previous layers on the XRSession"
        | "the app restores the previous projection layer's wrapper with setXRSessionLayers"
        | "the replacement takes effect";
    const replacedBeforeFirstFrameCases = backends.flatMap((backend) =>
        (["the projection layer of an earlier attach", "an XRWebGLLayer base layer"] as Registered[])
            .filter((registered) => registered !== "an XRWebGLLayer base layer" || backend === "WebGL")
            .flatMap((registered) =>
                (["disable", "detach"] as const).flatMap((release) =>
                    [true, false].flatMap((reportsLayers) =>
                        (
                            [
                                "the app restores the previous layers through the session manager",
                                "the app restores the previous layers on the XRSession",
                                "the app restores the previous projection layer's wrapper with setXRSessionLayers",
                                "the replacement takes effect",
                            ] as Outcome[]
                        )
                            // Without the layers the runtime composes, an update made on the XRSession cannot be seen.
                            .filter((outcome) => reportsLayers || outcome !== "the app restores the previous layers on the XRSession")
                            // The wrapper-taking API restores a projection layer of the feature.
                            .filter(
                                (outcome) =>
                                    registered === "the projection layer of an earlier attach" ||
                                    outcome !== "the app restores the previous projection layer's wrapper with setXRSessionLayers"
                            )
                            .flatMap((outcome) =>
                                // Restoring the registered base layer's wrapper keeps its provider once frames run as well.
                                (["no XR frame yet", "XR frames already started"] as const)
                                    .filter(
                                        (frames) => frames === "no XR frame yet" || outcome === "the app restores the previous projection layer's wrapper with setXRSessionLayers"
                                    )
                                    .map((frames) => ({ backend, registered, release, reportsLayers, outcome, frames }))
                            )
                    )
                )
            )
    );

    it.each(replacedBeforeFirstFrameCases)(
        "$backend, promise host: with $registered and $frames, $release while the replacement projection request is pending, accepted, then $outcome (reports layers: $reportsLayers)",
        async ({ backend, registered, release, reportsLayers, outcome, frames }) => {
            const harness = createHarness(backend, "promise", reportsLayers);
            await sessionManager.initializeSessionAsync("immersive-vr");
            sessionManager.referenceSpace = { name: "reference" } as unknown as XRReferenceSpace;
            sessionManager.viewerReferenceSpace = { name: "viewer" } as unknown as XRReferenceSpace;
            const baseLayer = () => sessionManager._getBaseLayerWrapper()?.layer as unknown;
            const eyeProvider = () => ((sessionManager as any)._eyeRTTProvider ?? null) as unknown;
            const featuresManager = new WebXRFeaturesManager(sessionManager);
            const releaseFeature = () => {
                if (release === "disable") {
                    featuresManager.disableFeature(WebXRFeatureName.LAYERS);
                } else {
                    featuresManager.detachFeature(WebXRFeatureName.LAYERS);
                }
            };
            const enableFeature = () => {
                featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {});
                featuresManager.attachFeature(WebXRFeatureName.LAYERS);
            };

            // A, registered before any XR frame.
            let previous: unknown;
            let restored: XRRenderStateInit;
            let previousFeature: WebXRLayers | undefined;
            if (registered === "an XRWebGLLayer base layer") {
                previous = { framebufferWidth: 512, framebufferHeight: 512 };
                restored = { baseLayer: previous as XRWebGLLayer };
                sessionManager.updateRenderState(restored);
                await flush();
            } else {
                enableFeature();
                await flush();
                previousFeature = featuresManager.getEnabledFeature(WebXRFeatureName.LAYERS) as WebXRLayers;
                previous = harness.requests.at(-1)!.layers![0];
                restored = { layers: [previous as XRLayer] };
                releaseFeature();
            }
            expect(baseLayer()).toBe(previous);
            const previousWrapper = sessionManager._getBaseLayerWrapper()!;
            if (frames === "XR frames already started") {
                for (let frame = 0; frame < 2; frame++) {
                    harness.frame();
                    await flush();
                }
                expect(baseLayer()).toBe(previous);
            }
            const previousProvider = eyeProvider();
            expect(previousProvider).not.toBeNull();

            // B, requested, then its feature released, then accepted: all before the first XR frame.
            const pending = harness.holdNextRequest();
            enableFeature();
            releaseFeature();
            const request = harness.requests.at(-1)!;
            const replacement = request.layers![0];
            expect(request.layers).toEqual([replacement]);
            expect(replacement).not.toBe(previous);
            expect(request.state).toBe("pending");
            pending.resolve();
            await flush();
            expect(request.state).toBe("accepted");
            // Accepted, not in effect: no XR frame has applied it.
            expect(baseLayer()).toBe(previous);
            expect(eyeProvider()).toBe(previousProvider);

            if (outcome === "the replacement takes effect") {
                const requestCount = harness.requests.length;
                for (let frame = 0; frame < 4; frame++) {
                    harness.frame();
                    expect(harness.renderState.layers).toEqual([replacement]);
                    expect(baseLayer()).toBe(replacement);
                    expect(eyeProvider()).not.toBeNull();
                    if (backend !== "WebGL") {
                        // The WebGL provider needs a real context to wrap the sub-image textures.
                        expect(sessionManager.getRenderTargetTextureForView(leftEye)).not.toBeNull();
                    }
                    await flush();
                }
                expect(harness.requests).toHaveLength(requestCount);
            } else {
                if (outcome === "the app restores the previous layers on the XRSession") {
                    await harness.session.updateRenderState(restored);
                } else if (outcome === "the app restores the previous projection layer's wrapper with setXRSessionLayers") {
                    // The wrapper of the registered base layer, which is still the camera's: it keeps its render target provider.
                    previousFeature!.setXRSessionLayers([previousWrapper as WebXRLayerWrapper<WebXRSupportedLayerType>]);
                } else {
                    sessionManager.updateRenderState(restored);
                }
                await flush();
                const requestCount = harness.requests.length;
                for (let frame = 0; frame < 4; frame++) {
                    harness.frame();
                    // The session composes A, and never composed B.
                    if (registered === "an XRWebGLLayer base layer") {
                        expect(harness.renderState.baseLayer).toBe(previous);
                    } else {
                        expect(harness.renderState.layers).toEqual([previous]);
                    }
                    expect(baseLayer()).toBe(previous);
                    expect(eyeProvider()).toBe(previousProvider);
                    if (backend !== "WebGL") {
                        expect(sessionManager.getRenderTargetTextureForView(leftEye)).not.toBeNull();
                    }
                    await flush();
                }
                expect(harness.requests).toHaveLength(requestCount);
            }
            expect(harness.rejectedSubImages).toEqual([]);

            harness.markEnded();
            await sessionManager.exitXRAsync();
            await flush();
            expect(sessionManager._getBaseLayerWrapper()).toBeNull();
            expect(harness.destroyedInUse).toEqual([]);
            expect((sessionManager as any)._retiredLayers).toHaveLength(0);
            expect((sessionManager as any)._pendingBaseLayer).toBeNull();
            expect((sessionManager as any)._removeRetirementObservers).toBeNull();
        }
    );
});
