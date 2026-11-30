import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Logger } from "core/Misc/logger";
import { Scene } from "core/scene";
import { RegisterWebXRLayers, type WebXRLayers } from "core/XR/features/WebXRLayers.pure";
import { WebXRFeatureName, WebXRFeaturesManager } from "core/XR/webXRFeaturesManager";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";

type Backend = "WebGL" | "WebGPU" | "native";
// How the session answers render state requests. "rejects": the request under test is rejected, the others resolve.
type Host = "void" | "promise" | "rejects";
// The request made in the same turn as the action, before it.
type Writer = "updateRenderState" | "updateRenderStateAsync" | "removeLayer";
type Action = "detach" | "disable" | "re-enable" | "dispose manager" | "end with event" | "end without event";

interface MockLayer {
    name: string;
    destroy: ReturnType<typeof vi.fn>;
}

interface Request {
    layers: MockLayer[] | undefined;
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
        for (const name of ["XRGPUBinding", "XRGPUSubImage", "XRWebGLBinding", "XRRigidTransform"]) {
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

    function createHarness(backend: Backend, host: Host) {
        const destroyedInUse: string[] = [];
        const requests: Request[] = [];
        let ended = false;
        let rejectNext = false;
        let applied = -1;
        let layerCount = 0;
        const renderState: { layers: MockLayer[] } = { layers: [] };

        const inUse = (layer: MockLayer) =>
            renderState.layers.includes(layer) || requests.some((request, index) => index > applied && request.state !== "rejected" && !!request.layers?.includes(layer));
        const createLayer = (name: string, extra: object = {}): MockLayer => {
            const layer: MockLayer = {
                name: `${name}${++layerCount}`,
                destroy: vi.fn(() => {
                    if (!ended && inUse(layer)) {
                        destroyedInUse.push(layer.name);
                    }
                }),
                ...extra,
            };
            return layer;
        };

        const session = Object.assign(new EventTarget(), {
            enabledFeatures: ["layers"],
            renderState,
            updateRenderState: vi.fn((state: { layers?: MockLayer[]; baseLayer?: unknown }) => {
                const request: Request = { layers: state.layers ? [...state.layers] : undefined, state: "pending" };
                requests.push(request);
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
            getSubImage: vi.fn(() => subImage),
            getViewSubImage: vi.fn(() => subImage),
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
            createLayer,
            renderState,
            rejectNextRequest: () => {
                rejectNext = true;
            },
            markEnded: () => {
                ended = true;
            },
            // Starts an XR frame: the runtime applies the latest accepted render state first.
            frame: () => {
                for (let index = requests.length - 1; index > applied; index--) {
                    if (requests[index].state === "accepted") {
                        if (requests[index].layers) {
                            renderState.layers = requests[index].layers!;
                        }
                        applied = index;
                        break;
                    }
                }
                const frame = { getViewerPose: vi.fn() } as unknown as XRFrame;
                sessionManager.currentFrame = frame;
                sessionManager.currentTimestamp += 1000 / 72;
                sessionManager.onXRFrameObservable.notifyObservers(frame);
            },
        };
    }

    async function startSession(backend: Backend, host: Host) {
        const harness = createHarness(backend, host);
        await sessionManager.initializeSessionAsync("immersive-vr");
        sessionManager.referenceSpace = { name: "reference" } as unknown as XRReferenceSpace;
        sessionManager.viewerReferenceSpace = { name: "viewer" } as unknown as XRReferenceSpace;
        const featuresManager = new WebXRFeaturesManager(sessionManager);
        const feature = featuresManager.enableFeature(WebXRFeatureName.LAYERS, "latest", {}) as WebXRLayers;
        await flush();
        harness.frame();
        return { harness, featuresManager, feature };
    }

    const leftEye = { eye: "left" } as XRView;

    const backends: Backend[] = ["WebGL", "WebGPU", "native"];
    const hosts: Host[] = ["void", "promise", "rejects"];
    const writers: Writer[] = ["updateRenderState", "updateRenderStateAsync", "removeLayer"];
    const actions: Action[] = ["detach", "disable", "re-enable", "dispose manager", "end with event", "end without event"];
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
        } else {
            harness.markEnded();
            await sessionManager.exitXRAsync();
            sessionEnded = true;
        }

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
        expect(quadLayer.destroy).toHaveBeenCalledOnce();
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

    it("keeps a layer the app added when a layer is removed, and keeps a removed layer whose removal was rejected until the session ends", async () => {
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
        // Adding a layer edits the render state: the app's layer stays, and the retired quad finally leaves.
        expect(harness.renderState.layers).toEqual([harness.renderState.layers[0], appLayer, secondQuad.layer]);
        harness.frame();
        expect((quad.layer as unknown as MockLayer).destroy).toHaveBeenCalledOnce();
        expect(harness.destroyedInUse).toEqual([]);
    });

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
});
