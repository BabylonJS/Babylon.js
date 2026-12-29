/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines/nullEngine";
import { TextureUsage } from "core/Engines/WebGPU/webgpuConstants";
import { DynamicTexture } from "core/Materials/Textures/dynamicTexture";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { type StandardMaterial } from "core/Materials/standardMaterial.pure";
import { Logger } from "core/Misc/logger";
import { Observable } from "core/Misc/observable";
import { type Nullable } from "core/types";
import { Scene } from "core/scene";
import {
    WebXRCompositionLayerRenderTargetTextureProvider,
    WebXRCompositionLayerWrapper,
    WebXRCubeLayerWrapper,
    WebXRMediaLayerWrapper,
    WebXRSpatialLayerWrapper,
} from "core/XR/features/Layers/WebXRCompositionLayer";
import { WebXRProjectionLayerWrapper } from "core/XR/features/Layers/WebXRProjectionLayer";
import { WebXRFallbackLayerWrapper } from "core/XR/features/WebXRLayersFallback";
import { WebXRWebGPUCompositionLayerWrapper } from "core/XR/features/Layers/WebXRWebGPUCompositionLayer";
import { WebXRLayers } from "core/XR/features/WebXRLayers";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface LayerBindingConstructor {
    prototype: {
        createProjectionLayer?: () => void;
        createQuadLayer?: () => void;
        createCylinderLayer?: () => void;
        createEquirectLayer?: () => void;
        createCubeLayer?: () => void;
        getSubImage?: () => void;
        getViewSubImage?: () => void;
        getPreferredColorFormat?: () => void;
    };
}

interface GPUSubImageConstructor {
    prototype: {
        getViewDescriptor?: () => void;
    };
}

interface MediaBindingConstructor {
    prototype: {
        createQuadLayer?: () => void;
        createCylinderLayer?: () => void;
        createEquirectLayer?: () => void;
    };
}

type TestGlobals = typeof globalThis & {
    XRGPUBinding?: LayerBindingConstructor;
    XRGPUSubImage?: GPUSubImageConstructor;
    XRWebGLBinding?: LayerBindingConstructor;
    XRMediaBinding?: MediaBindingConstructor;
    XRRigidTransform?: typeof XRRigidTransform;
};

const WebGPUQuadLayerCreateWarning =
    "WebGPU XR quad layers are unavailable because XRGPUBinding.createQuadLayer is not supported; the requested quad layer was skipped and projection rendering remains active.";
const WebGPUQuadLayerSubImageWarning =
    "WebGPU XR quad layers are unavailable because XRGPUBinding.getSubImage is not supported; the requested quad layer was skipped and projection rendering remains active.";

describe("WebXRLayers", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    const testGlobals = globalThis as TestGlobals;
    let originalGPUBinding: LayerBindingConstructor | undefined;
    let originalGPUSubImage: GPUSubImageConstructor | undefined;
    let originalWebGLBinding: LayerBindingConstructor | undefined;
    let originalMediaBinding: MediaBindingConstructor | undefined;
    let originalRigidTransform: typeof XRRigidTransform | undefined;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
        (sessionManager as any)._xrNavigator = { xr: { native: false } };
        originalGPUBinding = testGlobals.XRGPUBinding;
        originalGPUSubImage = testGlobals.XRGPUSubImage;
        originalWebGLBinding = testGlobals.XRWebGLBinding;
        originalMediaBinding = testGlobals.XRMediaBinding;
        originalRigidTransform = testGlobals.XRRigidTransform;
        testGlobals.XRRigidTransform = vi.fn(function (
            this: { position: DOMPointReadOnly; orientation: DOMPointReadOnly },
            position: { x?: number; y?: number; z?: number; w?: number } = {},
            orientation: { x?: number; y?: number; z?: number; w?: number } = {}
        ) {
            this.position = position as DOMPointReadOnly;
            this.orientation = orientation as DOMPointReadOnly;
        }) as unknown as typeof XRRigidTransform;
        const subImage = vi.fn() as unknown as GPUSubImageConstructor;
        subImage.prototype.getViewDescriptor = vi.fn();
        testGlobals.XRGPUSubImage = subImage;
    });

    afterEach(() => {
        if (originalGPUBinding) {
            testGlobals.XRGPUBinding = originalGPUBinding;
        } else {
            delete testGlobals.XRGPUBinding;
        }
        if (originalWebGLBinding) {
            testGlobals.XRWebGLBinding = originalWebGLBinding;
        } else {
            delete testGlobals.XRWebGLBinding;
        }
        if (originalGPUSubImage) {
            testGlobals.XRGPUSubImage = originalGPUSubImage;
        } else {
            delete testGlobals.XRGPUSubImage;
        }
        if (originalMediaBinding) {
            testGlobals.XRMediaBinding = originalMediaBinding;
        } else {
            delete testGlobals.XRMediaBinding;
        }
        if (originalRigidTransform) {
            testGlobals.XRRigidTransform = originalRigidTransform;
        } else {
            delete testGlobals.XRRigidTransform;
        }
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    function setEnvironment(isNative: boolean, isWebGPU: boolean): void {
        vi.spyOn(sessionManager, "isNative", "get").mockReturnValue(isNative);
        vi.spyOn(engine, "isWebGPU", "get").mockReturnValue(isWebGPU);
    }

    function installGPUBinding(): void {
        const binding = vi.fn() as unknown as LayerBindingConstructor;
        binding.prototype.createProjectionLayer = vi.fn();
        binding.prototype.getViewSubImage = vi.fn();
        binding.prototype.getPreferredColorFormat = vi.fn();
        testGlobals.XRGPUBinding = binding;
    }

    function installWebGLBinding(): void {
        const binding = vi.fn() as unknown as LayerBindingConstructor;
        binding.prototype.createProjectionLayer = vi.fn();
        testGlobals.XRWebGLBinding = binding;
    }

    function initializeSession(): ReturnType<typeof vi.fn> {
        const updateRenderState = vi.fn();
        sessionManager.session = Object.assign(new EventTarget(), {
            enabledFeatures: ["layers"],
            renderState: {},
            updateRenderState,
            end: vi.fn(),
        }) as unknown as XRSession;
        sessionManager.inXRSession = true;
        sessionManager.referenceSpace = { name: "reference" } as unknown as XRReferenceSpace;
        sessionManager.viewerReferenceSpace = { name: "viewer" } as unknown as XRReferenceSpace;
        return updateRenderState;
    }

    function addBabylonLayer(texture: object): void {
        scene.layers.push({
            texture,
            renderTargetTextures: [],
            renderOnlyInRenderTargetTextures: false,
        } as any);
    }

    describe("isCompatible", () => {
        it("accepts native WebGPU when XRGPUBinding exposes the required projection path", () => {
            setEnvironment(true, true);
            installGPUBinding();

            expect(new WebXRLayers(sessionManager).isCompatible()).toBe(true);
        });

        it("rejects native WebGPU when XRGPUBinding is absent", () => {
            setEnvironment(true, true);
            delete testGlobals.XRGPUBinding;

            expect(new WebXRLayers(sessionManager).isCompatible()).toBe(false);
        });

        it.each(["createProjectionLayer", "getViewSubImage", "getPreferredColorFormat"] as const)("rejects WebGPU when XRGPUBinding.%s is absent", (methodName) => {
            setEnvironment(false, true);
            installGPUBinding();
            delete testGlobals.XRGPUBinding!.prototype[methodName];

            expect(new WebXRLayers(sessionManager).isCompatible()).toBe(false);
        });

        it("rejects WebGPU when XRGPUSubImage.getViewDescriptor is absent", () => {
            setEnvironment(false, true);
            installGPUBinding();
            delete testGlobals.XRGPUSubImage!.prototype.getViewDescriptor;

            expect(new WebXRLayers(sessionManager).isCompatible()).toBe(false);
        });

        it("keeps native WebGL on the legacy render-target path", () => {
            setEnvironment(true, false);
            installWebGLBinding();

            expect(new WebXRLayers(sessionManager).isCompatible()).toBe(false);
        });

        it("accepts browser WebGPU when XRGPUBinding exposes the required projection path", () => {
            setEnvironment(false, true);
            installGPUBinding();

            expect(new WebXRLayers(sessionManager).isCompatible()).toBe(true);
        });

        it("accepts browser WebGL when XRWebGLBinding exposes projection layers", () => {
            setEnvironment(false, false);
            installWebGLBinding();

            expect(new WebXRLayers(sessionManager).isCompatible()).toBe(true);
        });
    });

    describe("maxRenderLayers", () => {
        function createProjectionLayer(): WebXRProjectionLayerWrapper {
            const layer = { textureHeight: 512, textureWidth: 1024 } as ConstructorParameters<typeof WebXRProjectionLayerWrapper>[0];
            return new WebXRProjectionLayerWrapper(layer, false, {} as XRWebGLBinding);
        }

        function createWrappedLayer(): WebXRCompositionLayerWrapper {
            const layer = {} as ConstructorParameters<typeof WebXRCompositionLayerWrapper>[2];
            return new WebXRCompositionLayerWrapper(
                () => 1,
                () => 1,
                layer,
                "XRQuadLayer",
                false,
                () => {
                    throw new Error("Only the projection layer creates a render target provider in these tests.");
                }
            );
        }

        it("exposes the active session limit and rejects arrays that exceed it", () => {
            const updateRenderState = initializeSession();
            Object.defineProperty(sessionManager.session, "maxRenderLayers", { configurable: true, value: 2 });
            const feature = new WebXRLayers(sessionManager);
            const layers = [createProjectionLayer(), createWrappedLayer(), createWrappedLayer()];

            expect(feature.isMaxRenderLayersSupported).toBe(true);
            expect(feature.maxRenderLayers).toBe(2);
            feature.setXRSessionLayers(layers.slice(0, 2));
            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual(layers.slice(0, 2).map((wrapper) => wrapper.layer));

            expect(() => feature.setXRSessionLayers(layers)).toThrow("The XR session supports at most 2 render layers, but 3 were provided.");
            expect(updateRenderState).toHaveBeenCalledTimes(1);
        });

        it("remains unsupported-aware and delegates layer limits when the native member is absent", () => {
            const updateRenderState = initializeSession();
            const feature = new WebXRLayers(sessionManager);
            const layers = [createProjectionLayer(), createWrappedLayer(), createWrappedLayer()];

            expect(feature.isMaxRenderLayersSupported).toBe(false);
            expect(feature.maxRenderLayers).toBeNull();
            expect(() => feature.setXRSessionLayers(layers)).not.toThrow();
            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual(layers.map((wrapper) => wrapper.layer));
        });

        it("checks the active limit before creating another native layer", () => {
            const projectionLayer = { textureHeight: 512, textureWidth: 1024 };
            const createQuadLayer = vi.fn();
            const nativeBinding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer,
                getSubImage: vi.fn(),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return nativeBinding;
            }) as unknown as LayerBindingConstructor;
            Object.defineProperty(engine, "_gl", { configurable: true, value: {} });
            const updateRenderState = initializeSession();
            Object.defineProperty(sessionManager.session, "maxRenderLayers", { configurable: true, value: 1 });
            const feature = new WebXRLayers(sessionManager);

            expect(feature.attach()).toBe(true);
            expect(() => feature.createQuadLayer()).toThrow("The XR session supports at most 1 render layer, but 2 were provided.");
            expect(createQuadLayer).not.toHaveBeenCalled();
            expect(updateRenderState).toHaveBeenCalledTimes(1);
            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual([projectionLayer]);
        });
    });

    describe("WebGPU projection layer initialization", () => {
        // Babylon renders color and depth into the layer, so RENDER_ATTACHMENT (0x10) stays in every mask: the binding
        // spec requires callers that override textureUsage to include it. Expected masks are spelled out as literals.
        it.each([
            [undefined, undefined, 0x10],
            [0.75, TextureUsage.RenderAttachment | TextureUsage.CopySrc, 0x11],
            [1.5, TextureUsage.RenderAttachment | TextureUsage.TextureBinding, 0x14],
            [undefined, 0, 0x10],
            [undefined, TextureUsage.TextureBinding, 0x14],
            [undefined, TextureUsage.CopySrc + 0.5, 0x11],
            [undefined, 2 ** 31, 0x80000010],
        ])("uses the requested scale (%s) and usage (%s) without passing WebGL formats to XRGPUBinding", (scaleFactor, textureUsage, expectedUsage) => {
            const createProjectionLayer = vi.fn(() => ({ textureWidth: 1024, textureHeight: 512 }));
            testGlobals.XRGPUBinding = vi.fn().mockImplementation(function () {
                return { createProjectionLayer, getPreferredColorFormat: () => "rgba8unorm" };
            }) as unknown as LayerBindingConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager, { projectionLayerInit: { scaleFactor, textureUsage, colorFormat: 0x1908 } });

            expect(feature.attach()).toBe(true);
            expect(createProjectionLayer).toHaveBeenCalledExactlyOnceWith({
                colorFormat: "rgba8unorm",
                depthStencilFormat: "depth24plus-stencil8",
                textureUsage: expectedUsage,
                scaleFactor: scaleFactor ?? 1,
            });
        });

        it.each([NaN, Infinity, -1, 2 ** 32])("rejects textureUsage %s before calling the projection binding or attaching the feature", (textureUsage) => {
            const createProjectionLayer = vi.fn();
            testGlobals.XRGPUBinding = vi.fn().mockImplementation(function () {
                return { createProjectionLayer, getPreferredColorFormat: () => "rgba8unorm" };
            }) as unknown as LayerBindingConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager, { projectionLayerInit: { textureUsage } });
            const onAttach = vi.fn();
            feature.onFeatureAttachObservable.add(onAttach);
            const frameObserversBefore = sessionManager.onXRFrameObservable.observers.length;

            expect(() => feature.attach()).toThrow(TypeError);
            expect(feature.attached).toBe(false);
            expect(onAttach).not.toHaveBeenCalled();
            expect(sessionManager.onXRFrameObservable.observers.length).toBe(frameObserversBefore);
            expect(createProjectionLayer).not.toHaveBeenCalled();
        });

        it("returns false without throwing for an invalid textureUsage when layers are not enabled, feature is disposed, or already attached", () => {
            const createProjectionLayer = vi.fn(() => ({ textureWidth: 1024, textureHeight: 512 }));
            testGlobals.XRGPUBinding = vi.fn().mockImplementation(function () {
                return { createProjectionLayer, getPreferredColorFormat: () => "rgba8unorm" };
            }) as unknown as LayerBindingConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            initializeSession();
            (sessionManager.session as any).enabledFeatures = [];

            // Ineligible session (layers not enabled): returns false without validating or throwing
            const ineligible = new WebXRLayers(sessionManager, { projectionLayerInit: { textureUsage: -1 } });
            expect(ineligible.attach()).toBe(false);
            expect(ineligible.attached).toBe(false);
            expect(createProjectionLayer).not.toHaveBeenCalled();

            // Eligible session: disposed feature returns false without throwing
            (sessionManager.session as any).enabledFeatures = ["layers"];
            const disposed = new WebXRLayers(sessionManager, { projectionLayerInit: { textureUsage: -1 } });
            disposed.dispose();
            expect(disposed.attach()).toBe(false);
            expect(createProjectionLayer).not.toHaveBeenCalled();

            // Already-attached feature returns false without re-validating or throwing
            const options: { projectionLayerInit: { textureUsage?: number } } = { projectionLayerInit: { textureUsage: TextureUsage.RenderAttachment } };
            const attached = new WebXRLayers(sessionManager, options);
            expect(attached.attach()).toBe(true);
            options.projectionLayerInit.textureUsage = -1;
            expect(attached.attach()).toBe(false);
            expect(createProjectionLayer).toHaveBeenCalledTimes(1);
        });
    });

    describe("projection fixed foveation", () => {
        it("exposes XRProjectionLayer fixed foveation through the session manager convenience API", () => {
            const projectionLayer = { fixedFoveation: 0, textureHeight: 512, textureWidth: 1024 };
            const nativeBinding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return nativeBinding;
            }) as unknown as LayerBindingConstructor;
            Object.defineProperty(engine, "_gl", { configurable: true, value: {} });
            initializeSession();
            const feature = new WebXRLayers(sessionManager);

            expect(feature.attach()).toBe(true);
            expect(sessionManager.isFixedFoveationSupported).toBe(true);
            expect(sessionManager.fixedFoveation).toBe(0);

            sessionManager.fixedFoveation = 0.5;
            expect(projectionLayer.fixedFoveation).toBe(0.5);
        });
    });

    describe("quad layers", () => {
        it("reuses the cached WebGL binding and preserves the native projection and quad init dictionaries", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { width: 0, height: 0 };
            const createProjectionLayer = vi.fn(() => projectionLayer);
            const createQuadLayer = vi.fn(() => quadLayer);
            const nativeBinding = { createProjectionLayer, createQuadLayer, getSubImage: vi.fn() };
            const xrWebGLBinding = vi.fn().mockImplementation(function () {
                return nativeBinding;
            });
            testGlobals.XRWebGLBinding = xrWebGLBinding as unknown as LayerBindingConstructor;
            const glContext = {} as WebGLRenderingContext;
            (engine as any)._gl = glContext;
            initializeSession();
            sessionManager.worldScalingFactor = 2;
            const feature = new WebXRLayers(sessionManager, {
                projectionLayerInit: { scaleFactor: 0.75, textureUsage: TextureUsage.RenderAttachment | TextureUsage.TextureBinding },
            });

            expect(feature.attach()).toBe(true);

            const texture = {};
            addBabylonLayer(texture);
            const wrapper = feature.addFullscreenAdvancedDynamicTexture(texture as any);

            expect(wrapper).toBeInstanceOf(WebXRCompositionLayerWrapper);
            expect(wrapper).not.toBeInstanceOf(WebXRWebGPUCompositionLayerWrapper);
            expect(xrWebGLBinding).toHaveBeenCalledExactlyOnceWith(sessionManager.session, glContext);
            expect(sessionManager._getGraphicsBinding().binding).toBe(nativeBinding);
            expect(xrWebGLBinding).toHaveBeenCalledTimes(1);
            expect(createProjectionLayer).toHaveBeenCalledExactlyOnceWith({
                textureType: "texture",
                colorFormat: 0x1908,
                depthFormat: 0x88f0,
                scaleFactor: 0.75,
                clearOnAccess: false,
            });
            expect(createQuadLayer).toHaveBeenCalledExactlyOnceWith({
                space: sessionManager.viewerReferenceSpace,
                viewPixelWidth: 1024,
                viewPixelHeight: 512,
                clearOnAccess: true,
                textureType: "texture",
                layout: "mono",
            });
            expect(quadLayer.width).toBe(2);
            expect(quadLayer.height).toBe(1);
            expect(wrapper!.transformNode.position.z).toBe(3);
        });

        it("uses native WebGPU quad creation with explicit render-attachment usage", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { width: 0, height: 0 };
            const createProjectionLayer = vi.fn(() => projectionLayer);
            const createQuadLayer = vi.fn(() => quadLayer);
            const nativeBinding = {
                createProjectionLayer,
                createQuadLayer,
                getSubImage: vi.fn(),
                getPreferredColorFormat: vi.fn(() => "rgba8unorm"),
            };
            testGlobals.XRGPUBinding = vi.fn().mockImplementation(function () {
                return nativeBinding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager);

            expect(feature.attach()).toBe(true);

            const texture = {};
            addBabylonLayer(texture);
            const wrapper = feature.addFullscreenAdvancedDynamicTexture(texture as any);

            expect(wrapper).toBeInstanceOf(WebXRSpatialLayerWrapper);
            expect(wrapper).toBeInstanceOf(WebXRCompositionLayerWrapper);
            expect(createQuadLayer).toHaveBeenCalledExactlyOnceWith({
                colorFormat: "rgba8unorm",
                textureUsage: 0x10,
                space: sessionManager.viewerReferenceSpace,
                viewPixelWidth: 1024,
                viewPixelHeight: 512,
                layout: "mono",
            });
            expect(quadLayer.width).toBe(2);
            expect(quadLayer.height).toBe(1);
        });

        it("skips only the WebGPU quad path when createQuadLayer is unavailable", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const nativeBinding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                getSubImage: vi.fn(),
                getPreferredColorFormat: vi.fn(() => "rgba8unorm"),
            };
            testGlobals.XRGPUBinding = vi.fn().mockImplementation(function () {
                return nativeBinding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            const updateRenderState = initializeSession();
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const feature = new WebXRLayers(sessionManager);

            expect(feature.attach()).toBe(true);
            expect(feature.addFullscreenAdvancedDynamicTexture({} as any)).toBeNull();
            expect(feature.attached).toBe(true);
            expect(warnSpy).toHaveBeenCalledExactlyOnceWith(WebGPUQuadLayerCreateWarning);
            expect(updateRenderState).toHaveBeenCalledTimes(1);
            expect(updateRenderState.mock.calls[0][0].layers).toEqual([projectionLayer]);
        });

        it("skips only the WebGPU quad path when getSubImage is unavailable", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const createQuadLayer = vi.fn();
            const nativeBinding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer,
                getPreferredColorFormat: vi.fn(() => "rgba8unorm"),
            };
            testGlobals.XRGPUBinding = vi.fn().mockImplementation(function () {
                return nativeBinding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            const updateRenderState = initializeSession();
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const feature = new WebXRLayers(sessionManager);

            expect(feature.attach()).toBe(true);
            expect(feature.addFullscreenAdvancedDynamicTexture({} as any)).toBeNull();
            expect(feature.attached).toBe(true);
            expect(createQuadLayer).not.toHaveBeenCalled();
            expect(warnSpy).toHaveBeenCalledExactlyOnceWith(WebGPUQuadLayerSubImageWarning);
            expect(updateRenderState).toHaveBeenCalledTimes(1);
            expect(updateRenderState.mock.calls[0][0].layers).toEqual([projectionLayer]);
        });
    });

    describe("spatial layer factories", () => {
        it("creates every graphics-backed spatial layer through the shared WebGL path", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { layout: "mono", width: 1, height: 1, needsRedraw: true, destroy: vi.fn() };
            const cylinderLayer = { layout: "mono", radius: 2, centralAngle: Math.PI / 2, aspectRatio: 2, needsRedraw: true, destroy: vi.fn() };
            const equirectLayer = { layout: "mono", radius: 0, needsRedraw: true, destroy: vi.fn() };
            const cubeLayer = { layout: "mono", orientation: {}, needsRedraw: true, destroy: vi.fn() };
            const cubeSubImage = { colorTexture: {} };
            const binding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer: vi.fn(() => quadLayer),
                createCylinderLayer: vi.fn(() => cylinderLayer),
                createEquirectLayer: vi.fn(() => equirectLayer),
                createCubeLayer: vi.fn(() => cubeLayer),
                getSubImage: vi.fn(() => cubeSubImage),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return binding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._gl = {};
            const updateRenderState = initializeSession();
            const feature = new WebXRLayers(sessionManager);

            expect(feature.attach()).toBe(true);
            const quad = feature.createQuadLayer({ layerInit: { width: 1.5, height: 0.75 } });
            const cylinder = feature.createCylinderLayer({ layerInit: { radius: 3, centralAngle: 1, aspectRatio: 1.5 } });
            const equirect = feature.createEquirectLayer({ layerInit: { centralHorizontalAngle: Math.PI } });
            const cube = feature.createCubeLayer({ layerInit: { textureType: "texture-array" } });

            expect(quad).toBeInstanceOf(WebXRSpatialLayerWrapper);
            expect(cylinder).toBeInstanceOf(WebXRSpatialLayerWrapper);
            expect(equirect).toBeInstanceOf(WebXRSpatialLayerWrapper);
            expect(cube).toBeInstanceOf(WebXRCubeLayerWrapper);
            expect((cube as WebXRCubeLayerWrapper).renderTargetTextureProvider).toBeNull();
            const frame = {} as XRFrame;
            expect((cube as WebXRCubeLayerWrapper).getSubImage(frame)).toBe(cubeSubImage);
            expect(binding.getSubImage).toHaveBeenCalledWith(cubeLayer, frame, undefined);
            expect(binding.createQuadLayer).toHaveBeenCalledWith(expect.objectContaining({ width: 1.5, height: 0.75, viewPixelWidth: 1024, viewPixelHeight: 512 }));
            expect(binding.createCylinderLayer).toHaveBeenCalledWith(expect.objectContaining({ radius: 3, centralAngle: 1, aspectRatio: 1.5 }));
            expect(binding.createEquirectLayer).toHaveBeenCalledWith(expect.objectContaining({ centralHorizontalAngle: Math.PI }));
            expect(binding.createCubeLayer).toHaveBeenCalledWith(
                expect.objectContaining({
                    space: sessionManager.referenceSpace,
                    textureType: "texture-array",
                    viewPixelWidth: 512,
                    viewPixelHeight: 512,
                })
            );
            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual([projectionLayer, quadLayer, cylinderLayer, equirectLayer, cubeLayer]);
            expect(() => feature.createCubeLayer({ layerInit: { viewPixelWidth: 256, viewPixelHeight: 128 } })).toThrow(
                "WebXR cube layer faces must have equal pixel width and height."
            );
        });

        it("translates shared initialization values for WebGPU cylinder, equirect, and cube layers", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const gpuSpace = { name: "gpu-space" } as unknown as XRReferenceSpace;
            const cylinderLayer = { layout: "mono", radius: 2, centralAngle: 1, aspectRatio: 2, space: gpuSpace, needsRedraw: true, destroy: vi.fn() };
            const equirectLayer = { layout: "mono", radius: 0, needsRedraw: true, destroy: vi.fn() };
            const cubeLayer = { layout: "mono", orientation: {}, needsRedraw: true, destroy: vi.fn() };
            const binding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createCylinderLayer: vi.fn(() => cylinderLayer),
                createEquirectLayer: vi.fn(() => equirectLayer),
                createCubeLayer: vi.fn(() => cubeLayer),
                getSubImage: vi.fn(),
                getPreferredColorFormat: vi.fn(() => "rgba8unorm"),
            };
            testGlobals.XRGPUBinding = vi.fn().mockImplementation(function () {
                return binding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();

            const cylinder = feature.createCylinderLayer({
                layerInit: { radius: 3, centralAngle: 1.25, aspectRatio: 1.5, isStatic: true },
                gpuLayerInit: { depthStencilFormat: "depth24plus", space: gpuSpace, viewPixelWidth: 256 },
            });
            feature.createEquirectLayer({ layerInit: { radius: 4, centralHorizontalAngle: Math.PI }, gpuLayerInit: { textureUsage: TextureUsage.TextureBinding } });
            feature.createCubeLayer({ gpuLayerInit: { textureUsage: TextureUsage.CopyDst } });

            expect(binding.createCylinderLayer).toHaveBeenCalledWith(
                expect.objectContaining({
                    colorFormat: "rgba8unorm",
                    depthStencilFormat: "depth24plus",
                    textureUsage: 0x10,
                    space: gpuSpace,
                    viewPixelWidth: 256,
                    radius: 3,
                    centralAngle: 1.25,
                    aspectRatio: 1.5,
                    isStatic: true,
                })
            );
            expect(cylinder!.getWidth()).toBe(256);
            sessionManager.onXRReferenceSpaceChanged.notifyObservers({ name: "recentered" } as unknown as XRReferenceSpace);
            expect(cylinderLayer.space).toBe(gpuSpace);
            // An overriding mask keeps RENDER_ATTACHMENT (0x10): Babylon renders into the layer.
            expect(binding.createEquirectLayer).toHaveBeenCalledWith(expect.objectContaining({ radius: 4, centralHorizontalAngle: Math.PI, textureUsage: 0x14 }));
            expect(binding.createCubeLayer).toHaveBeenCalledWith(expect.objectContaining({ colorFormat: "rgba8unorm", space: sessionManager.referenceSpace, textureUsage: 0x02 }));
            expect(() => feature.createEquirectLayer({ gpuLayerInit: { textureUsage: 2 ** 32 } })).toThrow(TypeError);
            expect(binding.createEquirectLayer).toHaveBeenCalledTimes(1);
            expect(() => feature.createCubeLayer({ gpuLayerInit: { viewPixelWidth: 256, viewPixelHeight: 128 } })).toThrow(
                "WebXR cube layer faces must have equal pixel width and height."
            );
            expect(binding.createCubeLayer).toHaveBeenCalledTimes(1);
        });

        it("updates only layers that use the session manager's default reference space", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const defaultSpaceLayer = { layout: "mono", width: 1, height: 1, space: sessionManager.referenceSpace, needsRedraw: true, destroy: vi.fn() };
            const explicitSpace = { name: "explicit" } as unknown as XRReferenceSpace;
            const explicitSpaceLayer = { layout: "mono", width: 1, height: 1, space: explicitSpace, needsRedraw: true, destroy: vi.fn() };
            const binding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer: vi.fn().mockReturnValueOnce(defaultSpaceLayer).mockReturnValueOnce(explicitSpaceLayer),
                getSubImage: vi.fn(),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return binding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._gl = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();
            feature.createQuadLayer();
            feature.createQuadLayer({ layerInit: { space: explicitSpace } });

            const newReferenceSpace = { name: "recentered" } as unknown as XRReferenceSpace;
            sessionManager.onXRReferenceSpaceChanged.notifyObservers(newReferenceSpace);

            expect(defaultSpaceLayer.space).toBe(newReferenceSpace);
            expect(explicitSpaceLayer.space).toBe(explicitSpace);
        });

        // A session the session manager initialized itself, so it ends the session (and cleans up) as it does in an app.
        async function initializeManagedSession(): Promise<ReturnType<typeof vi.fn>> {
            const updateRenderState = vi.fn();
            const session = Object.assign(new EventTarget(), {
                enabledFeatures: ["layers"],
                renderState: {},
                updateRenderState,
                end: vi.fn(async () => {}),
            }) as unknown as XRSession;
            (sessionManager as any)._xrNavigator = { xr: { native: false, requestSession: vi.fn(async () => session) } };
            await sessionManager.initializeSessionAsync("immersive-vr");
            sessionManager.referenceSpace = { name: "reference" } as unknown as XRReferenceSpace;
            sessionManager.viewerReferenceSpace = { name: "viewer" } as unknown as XRReferenceSpace;
            return updateRenderState;
        }

        async function attachWithQuadLayerInManagedSession() {
            return attachWithQuadLayer(await initializeManagedSession());
        }

        function attachWithQuadLayer(initializedUpdateRenderState?: ReturnType<typeof vi.fn>) {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { layout: "mono", width: 1, height: 1, needsRedraw: true, destroy: vi.fn() };
            const binding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer: vi.fn(() => quadLayer),
                getSubImage: vi.fn(),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return binding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._gl = {};
            const updateRenderState = initializedUpdateRenderState ?? initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();
            const wrapper = feature.createQuadLayer() as WebXRSpatialLayerWrapper;
            return { feature, wrapper, projectionLayer, quadLayer, updateRenderState };
        }

        // Makes the mock session apply a render state update when the next frame starts, as the runtime does.
        function applyRenderStateAtFrameStart(updateRenderState: ReturnType<typeof vi.fn>): () => XRFrame {
            let pending: Nullable<XRRenderStateInit> = null;
            updateRenderState.mockImplementation((state: XRRenderStateInit) => {
                pending = state;
            });
            return () => {
                if (pending) {
                    (sessionManager.session as any).renderState = { layers: pending.layers };
                    pending = null;
                }
                return startFrame();
            };
        }

        function startFrame(frame = { getViewerPose: vi.fn() } as unknown as XRFrame): XRFrame {
            sessionManager.currentFrame = frame;
            sessionManager.currentTimestamp += 1000 / 72;
            sessionManager.onXRFrameObservable.notifyObservers(frame);
            return frame;
        }

        it("removes native spatial layers from the render state and destroys them once the next frame starts", () => {
            const { feature, wrapper, projectionLayer, quadLayer, updateRenderState } = attachWithQuadLayer();
            const ownedTransformNode = wrapper.transformNode;
            const currentFrame = startFrame();

            expect(feature.removeLayer(wrapper)).toBe(true);

            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual([projectionLayer]);
            expect(feature.removeLayer(wrapper)).toBe(false);
            // The render state without the layer takes effect in the next frame: until then the runtime may still use it.
            expect(quadLayer.destroy).not.toHaveBeenCalled();
            sessionManager.onXRFrameObservable.notifyObservers(currentFrame);
            expect(quadLayer.destroy).not.toHaveBeenCalled();
            expect(ownedTransformNode.isDisposed()).toBe(false);

            startFrame();
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(ownedTransformNode.isDisposed()).toBe(true);
            startFrame();
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
        });

        // Observable.remove unregisters on a timeout; count the observers that remain registered.
        const liveObservers = (observable: { observers: Array<{ _willBeUnregistered: boolean }> }) =>
            observable.observers.filter((observer) => !observer._willBeUnregistered).length;

        it("destroys a removed layer on the next frame when the host passes the same XRFrame object to every frame", () => {
            const { feature, wrapper, quadLayer } = attachWithQuadLayer();
            const reusedFrame = startFrame();

            feature.removeLayer(wrapper);
            sessionManager.onXRFrameObservable.notifyObservers(reusedFrame);
            expect(quadLayer.destroy).not.toHaveBeenCalled();

            startFrame(reusedFrame);
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
        });

        it("destroys a removed layer when the session ends before the next frame", () => {
            const { feature, wrapper, quadLayer } = attachWithQuadLayer();
            startFrame();
            const frameObservers = liveObservers(sessionManager.onXRFrameObservable);
            const sessionEndedObservers = liveObservers(sessionManager.onXRSessionEnded);

            feature.removeLayer(wrapper);
            sessionManager.inXRSession = false;
            sessionManager.onXRSessionEnded.notifyObservers(null);

            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(liveObservers(sessionManager.onXRFrameObservable)).toBe(frameObservers);
            expect(liveObservers(sessionManager.onXRSessionEnded)).toBe(sessionEndedObservers);
        });

        it("still waits for the next frame to destroy a removed layer when the feature is disposed during the session", () => {
            const { feature, wrapper, quadLayer } = attachWithQuadLayer();
            startFrame();

            feature.removeLayer(wrapper);
            feature.dispose();

            expect(quadLayer.destroy).not.toHaveBeenCalled();
            startFrame();
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
        });

        // WebXRFeaturesManager.disableFeature detaches and disposes the feature in the same call.
        it.each(["next frame", "session end"])("waits for the %s to destroy layers when the feature is disabled during the session", (boundary) => {
            const { feature, quadLayer } = attachWithQuadLayer();
            startFrame();

            feature.detach();
            feature.dispose();

            expect(quadLayer.destroy).not.toHaveBeenCalled();
            if (boundary === "next frame") {
                startFrame();
            } else {
                sessionManager.inXRSession = false;
                sessionManager.onXRSessionEnded.notifyObservers(null);
            }
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
        });

        it("destroys a removed layer when the session ends after the session manager was disposed", async () => {
            const { feature, wrapper, quadLayer } = await attachWithQuadLayerInManagedSession();
            const ownedTransformNode = wrapper.transformNode;
            const session = sessionManager.session;
            let endResolved = () => {};
            session.end = vi.fn(async () => new Promise<void>((resolve) => (endResolved = resolve)));
            startFrame();

            feature.removeLayer(wrapper);
            // Disposing the session manager starts ending the session and clears its observables before the session has ended.
            sessionManager.dispose();
            await Promise.resolve();
            expect(quadLayer.destroy).not.toHaveBeenCalled();

            session.dispatchEvent(new Event("end"));

            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(ownedTransformNode.isDisposed()).toBe(true);
            endResolved();
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
        });

        it("destroys a removed layer when the disposed session manager ends the session and no end event arrives", async () => {
            const { feature, wrapper, quadLayer } = await attachWithQuadLayerInManagedSession();
            const ownedTransformNode = wrapper.transformNode;
            startFrame();

            feature.removeLayer(wrapper);
            // The session manager clears its observables, then cleans up once session.end() resolves; the runtime never
            // dispatches "end".
            sessionManager.dispose();
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(ownedTransformNode.isDisposed()).toBe(true);
        });

        it("releases the Babylon resources of a removed layer but keeps its native layer when ending the session failed", async () => {
            const { feature, wrapper, quadLayer } = await attachWithQuadLayerInManagedSession();
            const ownedTransformNode = wrapper.transformNode;
            vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            sessionManager.session.end = vi.fn(async () => {
                throw new Error("end rejected");
            });
            startFrame();

            feature.removeLayer(wrapper);
            sessionManager.dispose();
            await new Promise((resolve) => setTimeout(resolve, 0));

            // The session may still be running and composing the layer.
            expect(quadLayer.destroy).not.toHaveBeenCalled();
            expect(ownedTransformNode.isDisposed()).toBe(true);
        });

        it("takes composition layers out of the render state before destroying them when detached during a session", () => {
            const { feature, projectionLayer, quadLayer, updateRenderState } = attachWithQuadLayer();
            startFrame();

            expect(feature.detach()).toBe(true);

            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual([projectionLayer]);
            expect(quadLayer.destroy).not.toHaveBeenCalled();
            startFrame();
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
        });

        it("keeps layers it did not create in the latest requested render state when detached during a session", () => {
            const { feature, projectionLayer, quadLayer, updateRenderState } = attachWithQuadLayer();
            startFrame();
            const appLayer = { destroy: vi.fn() };
            // Requested in this frame, so not in session.renderState until the next frame starts.
            sessionManager.updateRenderState({ layers: [projectionLayer, quadLayer, appLayer] as unknown as XRLayer[] });

            feature.detach();

            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual([projectionLayer, appLayer]);
            startFrame();
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(appLayer.destroy).not.toHaveBeenCalled();
        });

        it("keeps a layer it did not create that an async render-state update added when detached during a session", async () => {
            const { feature, projectionLayer, quadLayer, updateRenderState } = attachWithQuadLayer();
            startFrame();
            const appLayer = { destroy: vi.fn() };
            await sessionManager.updateRenderStateAsync({ layers: [projectionLayer, quadLayer, appLayer] } as unknown as XRRenderState);

            feature.detach();

            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual([projectionLayer, appLayer]);
            startFrame();
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(appLayer.destroy).not.toHaveBeenCalled();
        });

        it("still takes a layer out of the render state when an update that left it out was rejected, and destroys it once that applies", () => {
            const { feature, projectionLayer, quadLayer, updateRenderState } = attachWithQuadLayer();
            const nextFrame = applyRenderStateAtFrameStart(updateRenderState);
            sessionManager.updateRenderState({ layers: [projectionLayer, quadLayer] as unknown as XRLayer[] });
            nextFrame();
            updateRenderState.mockImplementationOnce(() => {
                throw new DOMException("rejected", "NotSupportedError");
            });
            expect(() => sessionManager.updateRenderState({ layers: [projectionLayer] as unknown as XRLayer[] })).toThrow("rejected");
            const updates = updateRenderState.mock.calls.length;

            feature.detach();

            // The rejected update never applied, so detaching still has to request the render state without the quad.
            expect(updateRenderState).toHaveBeenCalledTimes(updates + 1);
            expect(updateRenderState.mock.lastCall?.[0].layers).toEqual([projectionLayer]);
            expect(quadLayer.destroy).not.toHaveBeenCalled();
            nextFrame();
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
        });

        it("keeps a layer while the update that takes it out of the render state is rejected, without reallocating the queue", () => {
            const { feature, projectionLayer, quadLayer, updateRenderState } = attachWithQuadLayer();
            const nextFrame = applyRenderStateAtFrameStart(updateRenderState);
            sessionManager.updateRenderState({ layers: [projectionLayer, quadLayer] as unknown as XRLayer[] });
            nextFrame();
            vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            updateRenderState.mockImplementationOnce(() => {
                throw new DOMException("rejected", "NotSupportedError");
            });

            expect(feature.detach()).toBe(true);

            const queue = (sessionManager as any)._retiredLayers;
            nextFrame();
            nextFrame();
            // The quad is still in the render state in effect, so it must not be destroyed.
            expect(quadLayer.destroy).not.toHaveBeenCalled();
            expect((sessionManager as any)._retiredLayers).toBe(queue);
            sessionManager.inXRSession = false;
            sessionManager.onXRSessionEnded.notifyObservers(null);
            expect(quadLayer.destroy).toHaveBeenCalledOnce();
        });

        it.each([false, true])("keeps the projection layer the session renders through until it is replaced when detached during a session (native: %s)", (isNative) => {
            const projectionLayers = [
                { textureWidth: 512, textureHeight: 512 },
                { textureWidth: 512, textureHeight: 512 },
            ];
            const subImage = {
                colorTexture: { width: 512, height: 512 },
                depthStencilTexture: { width: 512, height: 512 },
                viewport: { x: 0, y: 0, width: 512, height: 512 },
                getViewDescriptor: () => ({ baseArrayLayer: 0 }),
            };
            const nativeBinding = {
                createProjectionLayer: vi.fn(() => projectionLayers[nativeBinding.createProjectionLayer.mock.calls.length - 1]),
                getViewSubImage: vi.fn(() => subImage),
                getSubImage: vi.fn(() => subImage),
                getPreferredColorFormat: vi.fn(() => "rgba8unorm"),
            };
            testGlobals.XRGPUBinding = vi.fn().mockImplementation(function () {
                return nativeBinding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._isWebGPU = true;
            (engine as any)._device = {};
            (engine as any).wrapWebGPUTexture = (texture: { width: number; height: number }) => {
                const internalTexture = new InternalTexture(engine, InternalTextureSource.External, true);
                internalTexture.width = internalTexture.baseWidth = texture.width;
                internalTexture.height = internalTexture.baseHeight = texture.height;
                return internalTexture;
            };
            (engine as any).updateWrappedWebGPUTexture = vi.fn();
            vi.spyOn(sessionManager, "isNative", "get").mockReturnValue(isNative);
            const updateRenderState = initializeSession();
            const nextFrame = applyRenderStateAtFrameStart(updateRenderState);
            const feature = new WebXRLayers(sessionManager);
            feature.attach();
            const startFrame = nextFrame;
            startFrame();
            const leftEye = { eye: "left" } as XRView;
            const eyeTarget = sessionManager.getRenderTargetTextureForView(leftEye)!;
            expect(eyeTarget).not.toBeNull();
            const disposeEyeTarget = vi.spyOn(eyeTarget, "dispose");

            feature.detach();
            startFrame();
            startFrame();

            expect(disposeEyeTarget).not.toHaveBeenCalled();
            expect(sessionManager.getRenderTargetTextureForView(leftEye)).toBe(eyeTarget);

            // Attaching again replaces the projection layer: the previous one is released once the next frame starts.
            feature.attach();
            expect(disposeEyeTarget).not.toHaveBeenCalled();
            startFrame();
            expect(disposeEyeTarget).toHaveBeenCalledOnce();
            expect(sessionManager.getRenderTargetTextureForView(leftEye)).not.toBe(eyeTarget);
        });

        it("destroys layers immediately when detached after the session ended", () => {
            const { feature, quadLayer, updateRenderState } = attachWithQuadLayer();
            const renderStateUpdates = updateRenderState.mock.calls.length;
            sessionManager.inXRSession = false;

            expect(feature.detach()).toBe(true);

            expect(quadLayer.destroy).toHaveBeenCalledOnce();
            expect(updateRenderState).toHaveBeenCalledTimes(renderStateUpdates);
        });

        it("synchronizes transform-node world transforms into native layer coordinates", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { layout: "mono", width: 1, height: 1, needsRedraw: true, destroy: vi.fn() };
            const binding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer: vi.fn(() => quadLayer),
                getSubImage: vi.fn(),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return binding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._gl = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();
            const wrapper = feature.createQuadLayer();
            expect(wrapper).toBeInstanceOf(WebXRSpatialLayerWrapper);
            const nativeWrapper = wrapper as WebXRSpatialLayerWrapper;

            nativeWrapper.transformNode.position.set(1, 2, 3);
            // The first frame after the session accepted the layer: the render state with it is in effect.
            const frame = { getViewerPose: vi.fn() } as unknown as XRFrame;
            sessionManager.currentFrame = frame;
            sessionManager.currentTimestamp += 1;
            sessionManager.onXRFrameObservable.notifyObservers(frame);

            expect(quadLayer).toHaveProperty("transform");
            const transform = (quadLayer as typeof quadLayer & { transform: XRRigidTransform }).transform;
            expect(transform.position).toMatchObject({ x: 1, y: 2, z: -3 });
            expect(transform.orientation.x).toBeCloseTo(0);
            expect(transform.orientation.y).toBeCloseTo(0);
            expect(transform.orientation.z).toBeCloseTo(0);
            expect(transform.orientation.w).toBeCloseTo(-1);
        });

        it("creates media layers without allocating a render target provider", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { layout: "mono", width: 1, height: 1, needsRedraw: true, destroy: vi.fn() };
            const cylinderLayer = { layout: "mono", radius: 2, centralAngle: 1, aspectRatio: 2, needsRedraw: true, destroy: vi.fn() };
            const equirectLayer = { layout: "mono", radius: 0, needsRedraw: true, destroy: vi.fn() };
            const graphicsBinding = { createProjectionLayer: vi.fn(() => projectionLayer) };
            const createQuadLayer = vi.fn(() => quadLayer);
            const createCylinderLayer = vi.fn(() => cylinderLayer);
            const createEquirectLayer = vi.fn(() => equirectLayer);
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return graphicsBinding;
            }) as unknown as LayerBindingConstructor;
            testGlobals.XRMediaBinding = vi.fn().mockImplementation(function () {
                return { createQuadLayer, createCylinderLayer, createEquirectLayer };
            }) as unknown as MediaBindingConstructor;
            (engine as any)._gl = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();
            const video = document.createElement("video");

            const quad = feature.createMediaQuadLayer(video, { layerInit: { width: 2, height: 1 } });
            const cylinder = feature.createMediaCylinderLayer(video, { layerInit: { radius: 3, centralAngle: 1.5 } });
            const equirect = feature.createMediaEquirectLayer(video, { layerInit: { centralHorizontalAngle: Math.PI } });

            expect(quad).toBeInstanceOf(WebXRMediaLayerWrapper);
            expect(cylinder).toBeInstanceOf(WebXRMediaLayerWrapper);
            expect(equirect).toBeInstanceOf(WebXRMediaLayerWrapper);
            expect((quad as WebXRMediaLayerWrapper).renderTargetTextureProvider).toBeNull();
            expect(createQuadLayer).toHaveBeenCalledWith(video, expect.objectContaining({ width: 2, height: 1, space: sessionManager.referenceSpace }));
            expect(createCylinderLayer).toHaveBeenCalledWith(video, expect.objectContaining({ radius: 3, centralAngle: 1.5 }));
            expect(createEquirectLayer).toHaveBeenCalledWith(video, expect.objectContaining({ centralHorizontalAngle: Math.PI }));
        });

        it("uses an opt-in mesh fallback without changing the XR render-state layers", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const graphicsBinding = { createProjectionLayer: vi.fn(() => projectionLayer) };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return graphicsBinding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._gl = {};
            const updateRenderState = initializeSession();
            sessionManager.worldScalingFactor = 2;
            const feature = new WebXRLayers(sessionManager);
            feature.attach();

            const fallbackTexture = new DynamicTexture("fallback", { width: 1, height: 1 }, scene);
            const disposeTexture = vi.spyOn(fallbackTexture, "dispose");
            const wrapper = feature.createCylinderLayer({
                fallbackMode: "mesh",
                fallbackTexture,
                layerInit: { radius: 2, centralAngle: Math.PI, aspectRatio: 2 },
            });

            expect(wrapper).toBeInstanceOf(WebXRFallbackLayerWrapper);
            expect((wrapper as WebXRFallbackLayerWrapper).layer).toBeNull();
            expect((wrapper as WebXRFallbackLayerWrapper).mesh.scaling.asArray()).toEqual([2, 2, 2]);
            expect(((wrapper as WebXRFallbackLayerWrapper).mesh.material as StandardMaterial).emissiveColor.asArray()).toEqual([0, 0, 0]);
            expect(updateRenderState).toHaveBeenCalledTimes(1);
            expect(feature.removeLayer(wrapper!)).toBe(true);
            expect((wrapper as WebXRFallbackLayerWrapper).mesh.isDisposed()).toBe(true);
            expect(disposeTexture).not.toHaveBeenCalled();

            fallbackTexture.getInternalTexture()!.isCube = true;
            vi.spyOn(fallbackTexture, "clone").mockReturnValue(null);
            const cubeWrapper = feature.createCubeLayer({
                fallbackMode: "mesh",
                fallbackTexture,
            }) as WebXRFallbackLayerWrapper;
            cubeWrapper.transformNode.position.set(1, 2, 3);
            sessionManager.onXRFrameObservable.notifyObservers({ getViewerPose: vi.fn() } as unknown as XRFrame);

            expect(cubeWrapper.mesh.position.asArray()).toEqual([0, 0, 0]);
            expect(feature.removeLayer(cubeWrapper)).toBe(true);
            fallbackTexture.dispose();
        });

        it("removes fullscreen ADT render callbacks and render-target references with the layer", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { layout: "mono", width: 0, height: 0, needsRedraw: true, destroy: vi.fn() };
            const binding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer: vi.fn(() => quadLayer),
                getSubImage: vi.fn(),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return binding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._gl = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();
            const texture = {};
            addBabylonLayer(texture);
            const wrapper = feature.addFullscreenAdvancedDynamicTexture(texture as any)!;
            const provider = wrapper.renderTargetTextureProvider as WebXRCompositionLayerRenderTargetTextureProvider;
            const renderTargetTexture = new RenderTargetTexture("fullscreen ADT test", 1, scene);
            const render = vi.spyOn(renderTargetTexture, "render").mockImplementation(() => {});

            provider.onRenderTargetTextureCreatedObservable.notifyObservers({ texture: renderTargetTexture, eye: "none" });
            scene.onBeforeRenderObservable.notifyObservers(scene);

            const babylonLayer = scene.layers[0];
            expect(babylonLayer.renderTargetTextures).toEqual([renderTargetTexture]);
            expect(babylonLayer.renderOnlyInRenderTargetTextures).toBe(true);
            expect(render).toHaveBeenCalledOnce();

            expect(feature.removeXRSessionLayer(wrapper)).toBe(true);
            scene.onBeforeRenderObservable.notifyObservers(scene);

            expect(babylonLayer.renderTargetTextures).toEqual([]);
            expect(babylonLayer.renderOnlyInRenderTargetTextures).toBe(false);
            expect(render).toHaveBeenCalledOnce();
            renderTargetTexture.dispose();
        });

        it("renders a fullscreen ADT only into the render target that replaced the previous one", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { layout: "mono", width: 0, height: 0, needsRedraw: true, destroy: vi.fn() };
            const binding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer: vi.fn(() => quadLayer),
                getSubImage: vi.fn(),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return binding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._gl = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();
            const texture = {};
            addBabylonLayer(texture);
            const wrapper = feature.addFullscreenAdvancedDynamicTexture(texture as any)!;
            const provider = wrapper.renderTargetTextureProvider as WebXRCompositionLayerRenderTargetTextureProvider;
            const [first, replacement] = ["first", "replacement"].map((name) => new RenderTargetTexture(`fullscreen ADT ${name}`, 1, scene));
            const renderFirst = vi.spyOn(first, "render").mockImplementation(() => {});
            const renderReplacement = vi.spyOn(replacement, "render").mockImplementation(() => {});
            const babylonLayer = scene.layers[0];

            provider.onRenderTargetTextureCreatedObservable.notifyObservers({ texture: first, eye: "none" });
            scene.onBeforeRenderObservable.notifyObservers(scene);
            // The sub-image was resized: the provider retires the first target and creates its replacement.
            first.dispose();
            provider.onRenderTargetTextureCreatedObservable.notifyObservers({ texture: replacement, eye: "none" });
            scene.onBeforeRenderObservable.notifyObservers(scene);

            expect(renderFirst).toHaveBeenCalledOnce();
            expect(renderReplacement).toHaveBeenCalledOnce();
            expect(babylonLayer.renderTargetTextures).toEqual([replacement]);

            expect(feature.removeXRSessionLayer(wrapper)).toBe(true);
            scene.onBeforeRenderObservable.notifyObservers(scene);
            expect(renderReplacement).toHaveBeenCalledOnce();
            expect(babylonLayer.renderTargetTextures).toEqual([]);
            expect(babylonLayer.renderOnlyInRenderTargetTextures).toBe(false);
            replacement.dispose();
        });

        it("rolls back paired lens-flare session-init and RTT observers when onXRSessionEnded subscription fails", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const quadLayer = { layout: "mono", width: 0, height: 0, needsRedraw: true, destroy: vi.fn() };
            const binding = {
                createProjectionLayer: vi.fn(() => projectionLayer),
                createQuadLayer: vi.fn(() => quadLayer),
                getSubImage: vi.fn(),
            };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return binding;
            }) as unknown as LayerBindingConstructor;
            (engine as any)._gl = {};
            const hookError = new Error("session-end observer hook failed");
            let shouldThrowOnEndObserverAdded = false;
            sessionManager.onXRSessionEnded = new Observable<any>(() => {
                if (shouldThrowOnEndObserverAdded) {
                    throw hookError;
                }
            });
            initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();

            const flareSystem: any = { render: vi.fn() };
            scene.lensFlareSystems.push(flareSystem);
            const initObserversBefore = sessionManager.onXRSessionInit.observers.filter((o) => !o._willBeUnregistered).length;

            shouldThrowOnEndObserverAdded = true;
            expect(() => (feature as any)._addLensFlareSystem(flareSystem)).toThrow(hookError);

            expect(sessionManager.onXRSessionInit.observers.filter((o) => !o._willBeUnregistered)).toHaveLength(initObserversBefore);
            // Triggering onXRSessionInit must not remove the flare system without a matching restore observer.
            sessionManager.onXRSessionInit.notifyObservers(sessionManager.session);
            expect(scene.lensFlareSystems).toContain(flareSystem);

            const provider = (feature as any)._layerToRTTProviderMapping.get(quadLayer);
            expect(provider.onRenderTargetTextureCreatedObservable.observers.filter((o: any) => !o._willBeUnregistered)).toHaveLength(0);
        });

        it("uses a Babylon VideoTexture for media fallbacks without taking control of playback", () => {
            const projectionLayer = { textureWidth: 1024, textureHeight: 512 };
            const graphicsBinding = { createProjectionLayer: vi.fn(() => projectionLayer) };
            testGlobals.XRWebGLBinding = vi.fn().mockImplementation(function () {
                return graphicsBinding;
            }) as unknown as LayerBindingConstructor;
            delete testGlobals.XRMediaBinding;
            (engine as any)._gl = {};
            initializeSession();
            const feature = new WebXRLayers(sessionManager);
            feature.attach();
            const video = document.createElement("video");
            Object.defineProperties(video, {
                readyState: { value: video.HAVE_CURRENT_DATA },
                videoWidth: { value: 2 },
                videoHeight: { value: 2 },
            });
            const playSpy = vi.spyOn(video, "play");

            const wrapper = feature.createMediaQuadLayer(video, { fallbackMode: "mesh" });

            expect(wrapper).toBeInstanceOf(WebXRFallbackLayerWrapper);
            expect((wrapper as WebXRFallbackLayerWrapper).texture.getClassName()).toBe("VideoTexture");
            expect(playSpy).not.toHaveBeenCalled();
        });

        it("attaches on WebGPU when XRGPUBinding is supported even if session.enabledFeatures omits 'layers', while still requiring 'layers' on WebGL", async () => {
            setEnvironment(false, true);
            const projectionLayer = { textureWidth: 1920, textureHeight: 1824 };
            const createProjectionLayer = vi.fn(() => projectionLayer);
            const bindingCtor = vi.fn().mockImplementation(function () {
                return {
                    createProjectionLayer,
                    getViewSubImage: vi.fn(),
                    getPreferredColorFormat: vi.fn(() => "bgra8unorm"),
                };
            }) as unknown as LayerBindingConstructor;
            bindingCtor.prototype.createProjectionLayer = createProjectionLayer;
            bindingCtor.prototype.getViewSubImage = vi.fn();
            bindingCtor.prototype.getPreferredColorFormat = vi.fn(() => "bgra8unorm");
            testGlobals.XRGPUBinding = bindingCtor;
            (engine as any)._device = {};
            (engine as any)._options = { xrCompatible: true };

            const updateRenderState = initializeSession();
            (sessionManager.session as any).enabledFeatures = ["viewer", "local"];

            const gpuFeature = new WebXRLayers(sessionManager);
            expect(gpuFeature.attach()).toBe(true);
            expect(gpuFeature.attached).toBe(true);
            expect(gpuFeature.xrNativeFeatureName).toBe("layers");
            expect(createProjectionLayer).toHaveBeenCalledOnce();
            expect(updateRenderState).toHaveBeenCalledWith(expect.objectContaining({ layers: [projectionLayer] }));
            gpuFeature.dispose();

            // WebGL still strictly requires "layers" in session.enabledFeatures
            setEnvironment(false, false);
            installWebGLBinding();
            (engine as any)._gl = {};
            const glFeature = new WebXRLayers(sessionManager);
            expect(glFeature.attach()).toBe(false);
            expect(glFeature.attached).toBe(false);
        });
    });
});
