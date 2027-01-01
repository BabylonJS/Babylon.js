/** This file must only contain pure code and pure imports */

/* eslint-disable babylonjs/available */
import { Logger } from "../Misc/logger";
import { ThinWebGPUEngine } from "./thinWebGPUEngine";
import { type Nullable, type DataArray, type IndicesArray, type Immutable, type FloatArray } from "../types";
import { Color4 } from "../Maths/math";
import { InternalTexture, InternalTextureSource } from "../Materials/Textures/internalTexture";
import { type IEffectCreationOptions, type IShaderPath, Effect } from "../Materials/effect.pure";
import { type EffectFallbacks } from "../Materials/effectFallbacks";
import { Constants } from "./constants";
// eslint-disable-next-line @typescript-eslint/naming-convention
import * as WebGPUConstants from "./WebGPU/webgpuConstants";
import { type IWebGPUVertexStateCacheHolder, VertexBuffer } from "../Buffers/buffer.pure";
import { GetBlobBufferSource } from "../Buffers/bufferUtils";
import { type IOfflineProvider } from "../Offline/IOfflineProvider";
import { type IWebGPURenderPipelineStageDescriptor, WebGPUPipelineContext } from "./WebGPU/webgpuPipelineContext";
import { type IPipelineContext } from "./IPipelineContext";
import { RecordDataBufferDynamicUpdate, type DataBuffer } from "../Buffers/dataBuffer";
import { type BaseTexture } from "../Materials/Textures/baseTexture.pure";
import { type IShaderProcessor } from "./Processors/iShaderProcessor";
import { WebGPUShaderProcessorGLSL } from "./WebGPU/webgpuShaderProcessorsGLSL";
import { ShouldUseVertexEyePosition, WebGPUShaderProcessorWGSL } from "./WebGPU/webgpuShaderProcessorsWGSL.pure";
import { type _IShaderProcessingContext } from "./Processors/shaderProcessingOptions";
import { WebGPUShaderProcessingContext } from "./WebGPU/webgpuShaderProcessingContext";
import { Tools } from "../Misc/tools.pure";
import { type IDecodedPixels, WebGPUTextureHelper } from "./WebGPU/webgpuTextureHelper";
import { WebGPUTextureManager } from "./WebGPU/webgpuTextureManager";
import { AbstractEngine, type ISceneLike, type AbstractEngineOptions } from "./abstractEngine.pure";
import { EngineStore } from "./engineStore";
import { WebGPUBufferManager } from "./WebGPU/webgpuBufferManager";
import { type IHardwareTextureWrapper } from "../Materials/Textures/hardwareTextureWrapper";
import { WebGPUHardwareTexture } from "./WebGPU/webgpuHardwareTexture";
import { type IColor4Like } from "../Maths/math.like";
import { type UniformBuffer } from "../Materials/uniformBuffer";
import { WebGPUCacheSampler } from "./WebGPU/webgpuCacheSampler";
import { WebGPUCacheRenderPipelineTree } from "./WebGPU/webgpuCacheRenderPipelineTree";
import { WebGPUStencilStateComposer } from "./WebGPU/webgpuStencilStateComposer";
import { WebGPUDepthCullingState } from "./WebGPU/webgpuDepthCullingState";
import { type DrawWrapper } from "../Materials/drawWrapper";
import { WebGPUMaterialContext } from "./WebGPU/webgpuMaterialContext";
import { type IWebGPURecordedDraw, WebGPUDrawContext } from "./WebGPU/webgpuDrawContext";
import { WebGPUCacheBindGroups } from "./WebGPU/webgpuCacheBindGroups";
import { WebGPUCacheTextureView } from "./WebGPU/webgpuCacheTextureView";
import { WebGPUClearQuad } from "./WebGPU/webgpuClearQuad.pure";
import { type IStencilState } from "../States/IStencilState";
import { WebGPURenderItemBlendColor, WebGPURenderItemScissor, WebGPURenderItemStencilRef, WebGPURenderItemViewport, WebGPUBundleList } from "./WebGPU/webgpuBundleList";
import { WebGPUTimestampQuery } from "./WebGPU/webgpuTimestampQuery";
import { type ComputeEffect } from "../Compute/computeEffect";
import { WebGPUOcclusionQuery } from "./WebGPU/webgpuOcclusionQuery";
import { ShaderCodeInliner } from "./Processors/shaderCodeInliner";
import { type TwgslOptions, WebGPUTintWASM } from "./WebGPU/webgpuTintWASM";
import { type ExternalTexture } from "../Materials/Textures/externalTexture";
import { WebGPUShaderProcessor } from "./WebGPU/webgpuShaderProcessor";
import { ShaderLanguage } from "../Materials/shaderLanguage";
import { type InternalTextureCreationOptions, type TextureSize } from "../Materials/Textures/textureCreationOptions";
import { WebGPUSnapshotRendering } from "./WebGPU/webgpuSnapshotRendering";
import { type WebGPUDataBuffer } from "../Meshes/WebGPU/webgpuDataBuffer";
import { type WebGPURenderTargetWrapper } from "./WebGPU/webgpuRenderTargetWrapper";
import { AlphaState } from "../States/alphaCullingState";
import { IsIntegerTextureFormat, IsUnsignedIntegerTextureType } from "../Materials/Textures/textureHelper.functions";

import { type VideoTexture } from "../Materials/Textures/videoTexture.pure";
import { type RenderTargetTexture } from "../Materials/Textures/renderTargetTexture.pure";
import { type RenderTargetWrapper } from "./renderTargetWrapper";
import { type Scene } from "../scene.pure";
import { type AbstractMesh } from "../Meshes/abstractMesh.pure";
import { type SubMesh } from "../Meshes/subMesh.pure";

import { SphericalPolynomial } from "../Maths/sphericalPolynomial.pure";
import { PerformanceMonitor } from "../Misc/performanceMonitor";
import {
    CreateImageBitmapFromSource,
    ExitFullscreen,
    ExitPointerlock,
    GetFontOffset,
    RequestFullscreen,
    RequestPointerlock,
    ResizeImageBitmap,
    _CommonDispose,
    _CommonInit,
} from "./engine.common";
import { IsWrapper } from "../Materials/drawWrapper.functions";
import { PerfCounter } from "../Misc/perfCounter";
import { resetCachedPipeline } from "../Materials/effect.functions";
import { RegisterAbstractEngineDom } from "./AbstractEngine/abstractEngine.dom.pure";
import { RegisterAbstractEngineRenderPass } from "./AbstractEngine/abstractEngine.renderPass.pure";
import { RenderCommandBatcher } from "./renderCommandBatcher.pure";

import { WebGPUExternalTexture } from "./WebGPU/webgpuExternalTexture";
import {
    ApplyWebGPURenderPassDrawCommand,
    CreateWebGPURenderPassIndexedDrawCommand,
    CreateWebGPURenderPassNonIndexedDrawCommand,
    type IWebGPURenderPassCommandRecorderProvider,
    type IWebGPURenderPassDrawCommand,
    WebGPURenderPassCommandStream,
    WebGPURenderPassDrawKind,
} from "./WebGPU/webgpuRenderPassCommandStream";
import { type TextureSampler } from "../Materials/Textures/textureSampler";
import { type StorageBuffer } from "../Buffers/storageBuffer";

const ViewDescriptorSwapChainAntialiasing: GPUTextureViewDescriptor = {
    label: `TextureView_SwapChain_ResolveTarget`,
    dimension: WebGPUConstants.TextureDimension.E2d,
    format: undefined as any, // will be updated with the right value
    mipLevelCount: 1,
    arrayLayerCount: 1,
};

const ViewDescriptorSwapChain: GPUTextureViewDescriptor = {
    label: `TextureView_SwapChain`,
    dimension: WebGPUConstants.TextureDimension.E2d,
    format: undefined as any, // will be updated with the right value
    mipLevelCount: 1,
    arrayLayerCount: 1,
};
const TempColor4 = /*#__PURE__*/ new Color4();
const TempColor4SignedInteger = /*#__PURE__*/ new Color4();
const TempTextureViewDescriptor: GPUTextureViewDescriptor = {};

/** @internal */
interface IWebGPURenderPassWrapper {
    renderPassDescriptor: Nullable<GPURenderPassDescriptor>;

    colorAttachmentViewDescriptor: Nullable<GPUTextureViewDescriptor>;
    colorAttachmentDepthSlice: number | undefined;
    depthAttachmentViewDescriptor: Nullable<GPUTextureViewDescriptor>;
    boundFaceIndex?: number;
    boundLayer?: number;
    colorAttachmentGPUTextures: (WebGPUHardwareTexture | null)[];
    depthTextureFormat: GPUTextureFormat | undefined;
}

/**
 * Options to load the associated Glslang library
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export interface GlslangOptions {
    /**
     * Defines an existing instance of Glslang (useful in modules who do not access the global instance).
     */
    glslang?: any;
    /**
     * Defines the URL of the glslang JS File.
     */
    jsPath?: string;
    /**
     * Defines the URL of the glslang WASM File.
     */
    wasmPath?: string;
}

/**
 * Options to create the WebGPU engine
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export interface WebGPUEngineOptions extends AbstractEngineOptions, GPURequestAdapterOptions {
    /**
     * The featureLevel property of the GPURequestAdapterOptions interface
     */
    featureLevel?: string;

    /**
     * Defines the category of adapter to use.
     * Is it the discrete or integrated device.
     */
    powerPreference?: GPUPowerPreference;

    /**
     * When set to true, indicates that only a fallback adapter may be returned when requesting an adapter.
     * If the user agent does not support a fallback adapter, will cause requestAdapter() to resolve to null.
     * Default: false
     */
    forceFallbackAdapter?: boolean;

    /**
     * When set to true, requests a GPU adapter that is compatible with the user agent's XR device,
     * as required to create a WebGPU-compatible WebXR session (see the WebXR/WebGPU binding spec).
     * This mirrors the WebGL `xrCompatible` context attribute and must be set when the engine is
     * created (adapter-request time): WebGPU has no post-hoc "make XR compatible" step, so it cannot
     * be toggled on later. Leave unset/false for the default non-XR path.
     * Default: false
     * @experimental WebGPU-XR support is experimental and may change.
     */
    xrCompatible?: boolean;

    /**
     * Defines the device descriptor used to create a device once we have retrieved an appropriate adapter
     */
    deviceDescriptor?: GPUDeviceDescriptor;

    /**
     * When requesting the device, enable all the features supported by the adapter. Default: false
     * Note that this setting is ignored if you explicitely set deviceDescriptor.requiredFeatures
     */
    enableAllFeatures?: boolean;

    /**
     * When requesting the device, set the required limits to the maximum possible values (the ones from adapter.limits). Default: false
     * Note that this setting is ignored if you explicitely set deviceDescriptor.requiredLimits
     */
    setMaximumLimits?: boolean;

    /**
     * Size in bytes of the largest raw data texture upload (such as a level of a compressed mip chain) written with queue.writeTexture
     * when its rows could also be copied from a staging buffer. Larger uploads with rows aligned to 256 bytes use a mapped staging buffer
     * and a submission. Default: 65536, which suits browsers, where the main-thread cost of writeTexture grows with the size of the data.
     * Native hosts whose writeTexture copies the data in-process can pass Infinity, which always uses writeTexture.
     * 0 uses the staging buffer for every upload with aligned rows. Finite limits must be non-negative safe integers.
     */
    maxWriteTextureUploadSize?: number;

    /**
     * Defines the requested Swap Chain Format.
     */
    swapChainFormat?: GPUTextureFormat;

    /**
     * Defines the canvas presentation tone mapping. Default: `{ mode: "standard" }`.
     * Extended mode allows HDR presentation with swapChainFormat: "rgba16float" on supported browsers and displays.
     * This does not replace material or post-process tone mapping; the rendering pipeline must preserve values above 1 for HDR output.
     */
    canvasToneMapping?: GPUCanvasToneMapping;

    /**
     * Defines the canvas output color space. Default: "srgb".
     * Selecting "display-p3" changes how output colors are interpreted; it does not convert the rendering pipeline's colors to Display P3.
     */
    canvasColorSpace?: PredefinedColorSpace;

    /**
     * Defines whether we should generate debug markers in the gpu command lists (can be seen with PIX for eg). Default: false
     */
    enableGPUDebugMarkers?: boolean;

    /**
     * When true, forwards `vEyePosition` from the vertex stage to the fragment stage via a `flat` varying
     * in WGSL shaders instead of reading it from the uniform buffer in the fragment stage.
     * Defaults to automatic detection (enabled on Qualcomm Adreno 5xx adapters where fragment-stage
     * reads of `vEyePosition` from a uniform buffer can return corrupted/stale values).
     */
    useVertexEyePosition?: boolean;

    /**
     * Scope of GPU timing when capture is enabled. Use "frame" for a frame-time display that doesn't consume
     * individual render or compute pass timings (per-pass `gpuTimeInFrame` / `gpuTimeInFrameForMainPass` counters stay `undefined`).
     * Defaults to "frame-and-passes". Does not itself enable capture.
     */
    gpuTimingScope?: "frame" | "frame-and-passes";

    /**
     * Options to load the associated Glslang library
     */
    glslangOptions?: GlslangOptions;

    /**
     * Options to load the associated Twgsl library
     */
    twgslOptions?: TwgslOptions;
}

/**
 * Options for pre-warming a render pipeline asynchronously.
 * All render state properties are optional and default to the most common opaque rendering state.
 */
export interface IWebGPURenderPipelineAsyncCreationOptions {
    /**
     * The compiled effect (shader stages) for the pipeline.
     */
    effect: Effect;
    /**
     * The mesh whose vertex buffer layout to use.
     */
    mesh: AbstractMesh;
    /**
     * The sub mesh of the mesh whose draws use the pipeline, for the default front face (default: its sub mesh drawn with the effect, or
     * else its first one). Sub meshes drawn with one effect can have materials of different side orientations.
     */
    subMesh?: SubMesh;
    /**
     * The fill mode / primitive topology. Defaults to Constants.MATERIAL_TriangleFillMode.
     */
    fillMode?: number;
    /**
     * The MSAA sample count. Defaults to the engine's current sample count.
     */
    sampleCount?: number;
    /**
     * The color render target format. Defaults to the engine's current canvas color format.
     */
    colorFormat?: GPUTextureFormat;
    /**
     * The depth-stencil render target format. Defaults to the engine's current depth format.
     */
    depthStencilFormat?: GPUTextureFormat;
    /**
     * The alpha blending mode (e.g. Constants.ALPHA_DISABLE, Constants.ALPHA_COMBINE).
     * Defaults to Constants.ALPHA_DISABLE.
     */
    alphaMode?: number;
    /**
     * Whether depth writing is enabled. Defaults to true.
     */
    depthWrite?: boolean;
    /**
     * Whether depth testing is enabled. Defaults to true.
     */
    depthTest?: boolean;
    /**
     * The depth comparison function (e.g. Constants.LEQUAL). Defaults to Constants.LEQUAL.
     */
    depthCompare?: number;
    /**
     * Whether back-face culling is enabled. Defaults to true.
     */
    cullEnabled?: boolean;
    /**
     * Which face to cull (1 = back, 2 = front). Defaults to 1 (back).
     */
    cullFace?: number;
    /**
     * Front face winding order (1 = CCW, 2 = CW). Defaults to the one the draws of the mesh with the effect use in the current pass (the canvas
     * outside of a render pass), with the material their sub mesh draws with (the scene's default one when the mesh has none, a render pass's,
     * a multi-material's): from the side orientation of the material, or else of the mesh (of its source for an instance), reversed when the
     * world matrix of the mesh mirrors, and in a render target, which is drawn Y-flipped, reversed again.
     */
    frontFace?: number;
    /**
     * Color channel write mask (bitmask of RGBA channels). Defaults to 0xF (all channels).
     */
    writeMask?: number;
    /**
     * Whether stencil testing is enabled. Defaults to false.
     */
    stencilEnabled?: boolean;
    /**
     * The textures the draws bind, by the name the effect binds them with, e.g. `{ shadowTexture0: shadowGenerator.getShadowMap()!.depthStencilTexture }`
     * for the shadows of the first light with PCF or PCSS filtering. A draw that binds a depth texture, or a float texture the device can't filter
     * linearly, uses a pipeline of its own: the pipeline created is the one of a draw that binds these textures, and other textures can be left out.
     * Defaults to none: the pipeline of a draw that binds no such texture.
     */
    textures?: { [name: string]: Nullable<InternalTexture> };
}

function CopyInto<T>(source: T[], target: T[]): void {
    target.length = source.length;
    for (let i = 0; i < source.length; i++) {
        target[i] = source[i];
    }
}

// The value WebGPU takes for a GPUIntegerCoordinate, an [EnforceRange] unsigned long: the integer part of the number, or -1 for a number
// it rejects
function ToGPUIntegerCoordinate(value: number): number {
    const integer = Math.trunc(value);
    return integer >= 0 && integer <= 0xffffffff ? integer : -1;
}

// Adds the errors of a shader module compilation to errors. getModuleCode returns the code given to the module, or null when unknown
function CollectShaderModuleCompilationErrors(info: GPUCompilationInfo, stageName: string, getModuleCode: () => Nullable<string>, errors: string[]): void {
    let lines: Nullable<string[]> = null;

    for (const message of info.messages) {
        if (message.type !== "error") {
            continue;
        }

        if (message.lineNum > 0) {
            errors.push(`${stageName.toUpperCase()} SHADER ERROR: ${message.lineNum}:${message.linePos}: ${message.message}`);

            lines ??= getModuleCode()?.split("\n") ?? null;
            if (lines && message.lineNum <= lines.length) {
                errors.push(`Offending line [${message.lineNum}] in ${stageName} code: ${lines[message.lineNum - 1]}`);
            }
        } else {
            errors.push(`${stageName.toUpperCase()} SHADER ERROR: ${message.message}`);
        }
    }
}

/**
 * The web GPU engine class provides support for WebGPU version of babylon.js.
 * @since 5.0.0
 */
export class WebGPUEngine extends ThinWebGPUEngine {
    // Default glslang options.
    private static readonly _GlslangDefaultOptions: GlslangOptions = {
        jsPath: `${Tools._DefaultCdnUrl}/glslang/glslang.js`,
        wasmPath: `${Tools._DefaultCdnUrl}/glslang/glslang.wasm`,
    };

    private static _InstanceId = 0;

    /** A unique id to identify this instance */
    public readonly uniqueId = -1;

    // Page Life cycle and constants
    private readonly _uploadEncoderDescriptor = { label: "upload" };
    private readonly _renderEncoderDescriptor = { label: "render" };
    /** @internal */
    public readonly _clearDepthValue = 1;
    /** @internal */
    public readonly _clearReverseDepthValue = 0;
    /** @internal */
    public _clearStencilValue = 0;
    private readonly _defaultSampleCount = 4; // Only supported value for now.

    // Engine Life Cycle
    /** @internal */
    public _options: WebGPUEngineOptions;
    private readonly _gpuTimingScope: "frame" | "frame-and-passes";
    private _glslang: any = null;
    private _tintWASM: Nullable<WebGPUTintWASM> = null;
    private _glslangAndTintAreFullyLoaded = false;
    private _adapter: GPUAdapter;
    private _adapterSupportedExtensions: GPUFeatureName[];
    private _adapterInfo: GPUAdapterInfo = {
        vendor: "",
        architecture: "",
        device: "",
        description: "",
        subgroupMinSize: 0,
        subgroupMaxSize: 0,
        isFallbackAdapter: false,
    };
    private _adapterSupportedLimits: GPUSupportedLimits;
    /** @internal */
    public _device: GPUDevice;
    private _deviceEnabledExtensions: GPUFeatureName[];
    private _deviceLimits: GPUSupportedLimits;
    private _context: GPUCanvasContext;
    private _mainPassSampleCount: number;
    private _glslangOptions?: GlslangOptions;
    private _twgslOptions?: TwgslOptions;
    /** @internal */
    public _bufferManager: WebGPUBufferManager;
    private _clearQuad: WebGPUClearQuad;
    /** @internal */
    public _cacheSampler: WebGPUCacheSampler;
    private _cacheBindGroups: WebGPUCacheBindGroups;
    private _cacheTextureViews: WebGPUCacheTextureView;
    private _emptyVertexBuffer: VertexBuffer;
    /** @internal */
    public _mrtAttachments: number[];
    /** @internal */
    public _compiledComputeEffects: { [key: string]: ComputeEffect } = {};
    /** @internal */
    public _counters: {
        numEnableEffects: number;
        numEnableDrawWrapper: number;
        numBundleCreationNonCompatMode: number;
        numBundleReuseNonCompatMode: number;
    } = {
        numEnableEffects: 0,
        numEnableDrawWrapper: 0,
        numBundleCreationNonCompatMode: 0,
        numBundleReuseNonCompatMode: 0,
    };
    /**
     * Counters from last frame
     */
    public readonly countersLastFrame: {
        numEnableEffects: number;
        numEnableDrawWrapper: number;
        numBundleCreationNonCompatMode: number;
        numBundleReuseNonCompatMode: number;
    } = {
        numEnableEffects: 0,
        numEnableDrawWrapper: 0,
        numBundleCreationNonCompatMode: 0,
        numBundleReuseNonCompatMode: 0,
    };
    /**
     * Max number of uncaptured error messages to log
     */
    public numMaxUncapturedErrors = 20;

    /**
     * Gets the list of created scenes
     */
    public override scenes: Scene[] = [];

    /** @internal */
    public override _virtualScenes = new Array<Scene>();

    // Some of the internal state might change during the render pass.
    // This happens mainly during clear for the state
    // And when the frame starts to swap the target texture from the swap chain
    private _mainTexture: GPUTexture;
    private _depthTexture: GPUTexture;
    private _mainTextureExtends: { width: number; height: number; depthOrArrayLayers: number };
    private _depthTextureFormat: GPUTextureFormat | undefined;
    private _colorFormat: GPUTextureFormat | null;
    /** @internal */
    public _ubInvertY: WebGPUDataBuffer;
    /** @internal */
    public _ubDontInvertY: WebGPUDataBuffer;

    private _commandBuffers: GPUCommandBuffer[] = [null as any, null as any];
    private _submitted: Nullable<Promise<void>> = null;
    /** @internal The number of submissions of the engine's encoders so far: commands recorded since the last one are not submitted yet */
    public _submissionCount = 0;
    private _resolveSubmitted: Nullable<() => void> = null;

    // Frame Buffer Life Cycle (recreated for each render target pass)

    private _mainRenderPassWrapper: IWebGPURenderPassWrapper = {
        renderPassDescriptor: null,
        colorAttachmentViewDescriptor: null,
        colorAttachmentDepthSlice: undefined,
        depthAttachmentViewDescriptor: null,
        boundFaceIndex: 0,
        boundLayer: 0,
        colorAttachmentGPUTextures: [],
        depthTextureFormat: undefined,
    };
    private _rttRenderPassWrapper: IWebGPURenderPassWrapper = {
        renderPassDescriptor: null,
        colorAttachmentViewDescriptor: null,
        colorAttachmentDepthSlice: undefined,
        depthAttachmentViewDescriptor: null,
        boundFaceIndex: 0,
        boundLayer: 0,
        colorAttachmentGPUTextures: [],
        depthTextureFormat: undefined,
    };
    private _colorResolveSubresourceScratch: Array<{ faceIndex: number; lodLevel: number; layer: number }> = [];
    private _colorResolveSubresourceScratchCount = 0;
    private _activeMRTMSAAAttachments: Array<{ gpuWrapper: Nullable<WebGPUHardwareTexture>; gpuTexture: Nullable<GPUTexture>; msaaIndex: number }> = [];
    private _activeMRTMSAAAttachmentCount = 0;
    private _activeMRTMSAAEnabledMask = 0;
    private _activeMRTMSAAWrittenMask = 0;

    // DrawCall Life Cycle
    // Effect is on the parent class
    // protected _currentEffect: Nullable<Effect> = null;
    private _defaultDrawContext: WebGPUDrawContext;
    private _defaultMaterialContext: WebGPUMaterialContext;
    /** @internal */
    public override _currentDrawContext: WebGPUDrawContext;
    /** @internal */
    public override _currentMaterialContext: WebGPUMaterialContext;
    private _currentVertexBuffers: { [key: string]: Nullable<VertexBuffer> } = {};
    private _currentOverrideVertexBuffers: Nullable<{ [key: string]: Nullable<VertexBuffer> }> = null;
    private _currentIndexBuffer: Nullable<DataBuffer> = null;
    private _renderPassCommandRecorderProvider: Nullable<IWebGPURenderPassCommandRecorderProvider> = null;
    private _renderPassCommandBatching: Nullable<{
        batcher: RenderCommandBatcher<IWebGPURenderPassDrawCommand>;
        indexedDrawCommand: ReturnType<typeof CreateWebGPURenderPassIndexedDrawCommand>;
        nonIndexedDrawCommand: ReturnType<typeof CreateWebGPURenderPassNonIndexedDrawCommand>;
    }> = null;
    private _dummyIndexBuffer: WebGPUDataBuffer;
    private _colorWriteLocal = true;
    private _forceEnableEffect = false;
    private _internalFrameCounter = 0;

    /**
     * Gets or sets the provider that lets the host lower render-pass draw submission into a batched
     * command stream (see IWebGPURenderPassCommandRecorderProvider). Hosts such as BabylonNative,
     * where every render-pass encoder call crosses the JS/native boundary, install a provider to
     * amortize that cost across many draws — the same pattern the bgfx-based NativeEngine uses with
     * its CommandBufferEncoder. When no provider is set (the default, and always the case in
     * browsers), draws are submitted directly through the standard WebGPU encoder calls without
     * constructing batched draw commands. Command-stream storage is allocated only when a provider
     * is first installed.
     */
    public get renderPassCommandRecorderProvider(): Nullable<IWebGPURenderPassCommandRecorderProvider> {
        return this._renderPassCommandRecorderProvider;
    }

    public set renderPassCommandRecorderProvider(provider: Nullable<IWebGPURenderPassCommandRecorderProvider>) {
        // Record anything batched under the previous provider before swapping contracts.
        this._flushRenderPassCommands();
        this._renderPassCommandRecorderProvider = provider;
        if (provider && !this._renderPassCommandBatching) {
            const lowering = new WebGPURenderPassCommandStream({
                getProvider: () => this._renderPassCommandRecorderProvider,
            });
            this._renderPassCommandBatching = {
                batcher: new RenderCommandBatcher<IWebGPURenderPassDrawCommand>(lowering, ApplyWebGPURenderPassDrawCommand),
                indexedDrawCommand: CreateWebGPURenderPassIndexedDrawCommand(),
                nonIndexedDrawCommand: CreateWebGPURenderPassNonIndexedDrawCommand(),
            };
        }
    }

    /**
     * Gets or sets the snapshot rendering mode
     */
    public override get snapshotRenderingMode(): number {
        return this._snapshotRendering ? this._snapshotRendering.mode : this._snapshotRenderingMode;
    }

    public override set snapshotRenderingMode(mode: number) {
        if (this._lazyClearPending) {
            this._flushLazyClear();
        }
        this._snapshotRenderingMode = mode;
        if (this._snapshotRendering) {
            this._snapshotRendering.mode = mode;
        }
    }

    /**
     * Creates a new snapshot at the next frame using the current snapshotRenderingMode
     * @param forceFullRecording with snapshotRenderingReuseDraws on, reuses none of the commands recorded so far: every draw of the new
     * snapshot is recorded in full, and keeps new commands that the snapshots after it reuse (default: false)
     */
    public snapshotRenderingReset(forceFullRecording = false): void {
        if (forceFullRecording) {
            this._recordedDrawsGeneration++;
        }
        this._snapshotRendering.reset();
    }

    /**
     * Gets or sets whether a new snapshot (see snapshotRenderingReset) reuses, for a draw whose mesh and material did not change since
     * it was last recorded, the commands it was recorded with, instead of binding its mesh and material again (default: false, every
     * new snapshot records every draw in full). The scene is walked again at each recording, as without it: culling, LOD, the order
     * and the set of draws
     */
    public snapshotRenderingReuseDraws = false;

    // the recorded commands of an older generation are not reused (snapshotRenderingReset(true))
    private _recordedDrawsGeneration = 0;

    /** @internal */
    public override get _recordsDraws(): boolean {
        return this._snapshotRendering.record && this.snapshotRenderingReuseDraws;
    }

    // the draw context whose commands the next draw records (see _keepInheritedState)
    private _recordedDrawContext: Nullable<WebGPUDrawContext> = null;

    /** @internal */
    public override _keepInheritedState(drawWrapper: DrawWrapper): void {
        super._keepInheritedState(drawWrapper);
        // the next draw records its commands: until it does, they are not encoded again
        const drawContext = drawWrapper.drawContext as Nullable<WebGPUDrawContext>;
        if (drawContext?._recordedDraw) {
            drawContext._recordedDraw.kept = false;
        }
        this._recordedDrawContext = drawContext;
    }

    /** @internal */
    protected override _getInheritedState(target: number[]): number {
        let length = super._getInheritedState(target);
        // the pipeline reads two more outside of the engine's state objects: alpha to coverage (from the pipeline cache, as the
        // alphaToCoverage extension sets it there) and the attachments the draw writes
        let attachments = 0;
        const mrtAttachments = this._mrtAttachments;
        if (mrtAttachments) {
            for (let i = 0; i < mrtAttachments.length; i++) {
                if (mrtAttachments[i] !== 0) {
                    attachments += 1 << i;
                }
            }
        }
        target[length++] = (this._cacheRenderPipeline as unknown as { _alphaToCoverageEnabled?: boolean })._alphaToCoverageEnabled ? 1 : 0;
        target[length++] = attachments;
        return length;
    }

    /**
     * Enables or disables the snapshot rendering mode
     * Note that the WebGL engine does not support snapshot rendering so setting the value won't have any effect for this engine
     */
    public override get snapshotRendering(): boolean {
        return this._snapshotRendering ? this._snapshotRendering.enabled : false;
    }

    public override set snapshotRendering(activate) {
        if (this._lazyClearPending) {
            // snapshot rendering records the render passes as they are started
            this._flushLazyClear();
        }
        if (this._snapshotRendering) {
            this._snapshotRendering.enabled = activate;
        }
    }

    /**
     * Sets this to true to disable the cache for the samplers. You should do it only for testing purpose!
     */
    public get disableCacheSamplers(): boolean {
        return this._cacheSampler ? this._cacheSampler.disabled : false;
    }

    public set disableCacheSamplers(disable: boolean) {
        if (this._cacheSampler) {
            this._cacheSampler.disabled = disable;
        }
    }

    /**
     * Sets this to true to disable the cache for the render pipelines. You should do it only for testing purpose!
     */
    public get disableCacheRenderPipelines(): boolean {
        return this._cacheRenderPipeline ? this._cacheRenderPipeline.disabled : false;
    }

    public set disableCacheRenderPipelines(disable: boolean) {
        if (this._cacheRenderPipeline) {
            this._cacheRenderPipeline.disabled = disable;
        }
    }

    /**
     * Asynchronous pipeline creation (off by default). When enabled, a draw of a mesh whose render pipeline is not created yet is
     * omitted while the pipeline is created asynchronously (one creation per pipeline configuration, shared with preWarmPipeline),
     * instead of creating it synchronously in the frame. The mesh is omitted in all of its passes (shadow maps, depth, main pass...)
     * from the frame one of its draws had to wait until a frame in which none did. Meanwhile, a render target refreshed every N frames
     * renders in every frame, up to the frame in which the mesh is drawn again (two frames after the last wait: that recovery frame
     * included), so that it shows the mesh in the same frames as the other passes. That is the case of every such render target of the
     * engine, including those that do not draw the meshes that wait: while pipelines are created, these extra renders are the cost of
     * the option. A pass that nothing renders again (a render target or a frame graph task with REFRESHRATE_RENDER_ONCE, such as a GPU
     * picking; an object renderer rendered by a direct call to render() that its shouldRender() did not ask for, such as the
     * voxelization of IBL shadows or a decal of MeshUVSpaceRenderer; a screenshot through a render target) draws every mesh, creating
     * the pipelines it lacks synchronously. Limitation:
     * in the frame of that first wait, the passes rendered before it have already drawn the mesh, so that frame can show the mesh in
     * some of its passes only (the shadow of a mesh whose main pass draw waits, for instance). Other draws (the bounding boxes of
     * occlusion queries, post-processes, sprites, particles...) still create their pipelines synchronously. A snapshot recorded while
     * draws were omitted is replayed until their pipelines are created, then recorded again.
     */
    public asynchronousPipelineCreation = false;

    // pipelines a snapshot recording had to wait for: the snapshot is recorded again once they are all created
    private _snapshotPendingPipelines = new Set<Promise<GPURenderPipeline>>();
    private _snapshotRecordAgain = false;
    // a recording held back draws whose pipelines are ready (for the other passes of their mesh)
    private _snapshotHeldBack = false;
    // bumped when the pending creations no longer apply (device lost, engine disposed)
    private _pendingPipelinesGeneration = 0;
    // bumped when the device is lost (see _preparePipelineContextAsync)
    private _deviceLossCount = 0;

    /**
     * When true (default), the "leftover" uniform buffer of an effect (the buffer that holds the uniforms not declared in a named
     * uniform block) keeps one GPU buffer per draw context, so a given draw call always binds the same buffer for a given effect.
     * When false, the GPU buffers are assigned in draw order: the buffer bound by a draw call then changes with the order in which
     * meshes are drawn, and every new (draw context, buffer) pair is a new entry in the bind group cache.
     * Change it before rendering the first frame. You should set it to false only for testing purpose!
     * @internal
     */
    public _useOwnerKeyedUniformBufferSlots = true;

    /**
     * Sets this to true to disable the cache for the bind groups. You should do it only for testing purpose!
     */
    public get disableCacheBindGroups(): boolean {
        return this._cacheBindGroups ? this._cacheBindGroups.disabled : false;
    }

    public set disableCacheBindGroups(disable: boolean) {
        if (this._cacheBindGroups) {
            this._cacheBindGroups.disabled = disable;
        }
    }

    /**
     * Gets a boolean indicating if all created effects are ready
     * @returns true if all effects are ready
     */
    public areAllEffectsReady(): boolean {
        // with asynchronous pipeline creation, a pipeline this engine waits for is a draw not done yet (the creations of another engine
        // are not this engine's)
        return !this.asynchronousPipelineCreation || !this._cacheRenderPipeline || this._cacheRenderPipeline.numAwaitedPipelines === 0;
    }

    /**
     * Get Font size information
     * @param font font name
     * @returns an object containing ascent, height and descent
     */
    public override getFontOffset(font: string): { ascent: number; height: number; descent: number } {
        return GetFontOffset(font);
    }

    /**
     * Gets a Promise<boolean> indicating if the engine can be instantiated (ie. if a WebGPU context can be found)
     */
    // eslint-disable-next-line no-restricted-syntax
    public static get IsSupportedAsync(): Promise<boolean> {
        return !navigator.gpu
            ? Promise.resolve(false)
            : navigator.gpu
                  .requestAdapter()
                  // eslint-disable-next-line github/no-then
                  .then(
                      (adapter: GPUAdapter | null | undefined) => !!adapter,
                      () => false
                  )
                  // eslint-disable-next-line github/no-then
                  .catch(() => false);
    }

    /**
     * Not supported by WebGPU, you should call IsSupportedAsync instead!
     */
    public static get IsSupported(): boolean {
        Logger.Warn("You must call IsSupportedAsync for WebGPU!");
        return false;
    }

    /**
     * Gets a boolean indicating that the engine supports uniform buffers
     */
    public get supportsUniformBuffers(): boolean {
        return true;
    }

    /** Gets the supported extensions by the WebGPU adapter */
    public get supportedExtensions(): Immutable<GPUFeatureName[]> {
        return this._adapterSupportedExtensions;
    }

    /** Gets the currently enabled extensions on the WebGPU device */
    public get enabledExtensions(): Immutable<GPUFeatureName[]> {
        return this._deviceEnabledExtensions;
    }

    /** Gets the supported limits by the WebGPU adapter */
    public get supportedLimits(): GPUSupportedLimits {
        return this._adapterSupportedLimits;
    }

    /** Gets the current limits of the WebGPU device */
    public get currentLimits() {
        return this._deviceLimits;
    }

    /**
     * Returns a string describing the current engine
     */
    public override get description(): string {
        const description = this.name + this.version;

        return description;
    }

    /**
     * Returns the version of the engine
     */
    public get version(): number {
        return 1;
    }

    /**
     * Gets an object containing information about the current engine context
     * @returns an object containing the vendor, the renderer and the version of the current engine context
     */
    public getInfo() {
        return {
            vendor: this._adapterInfo.vendor || "unknown vendor",
            renderer: this._adapterInfo.architecture || "unknown renderer",
            version: this._adapterInfo.description || "unknown version",
        };
    }

    /**
     * (WebGPU only) True (default) to be in compatibility mode, meaning rendering all existing scenes without artifacts (same rendering than WebGL).
     * Setting the property to false will improve performances but may not work in some scenes if some precautions are not taken.
     * See https://doc.babylonjs.com/setup/support/webGPU/webGPUOptimization/webGPUNonCompatibilityMode for more details
     */
    public override get compatibilityMode() {
        return this._compatibilityMode;
    }

    public override set compatibilityMode(mode: boolean) {
        this._compatibilityMode = mode;
    }

    private readonly _useVertexEyePositionOption: boolean | undefined;

    /**
     * Gets whether WGSL shaders forward `vEyePosition` from the vertex stage via a `flat` varying
     * instead of reading it from uniform buffers in the fragment stage.
     * Configured at creation time via `WebGPUEngineOptions.useVertexEyePosition` (or auto-detected from `adapter.info`).
     */
    public get useVertexEyePosition(): boolean {
        return (this._shaderProcessorWGSL as WebGPUShaderProcessorWGSL | undefined)?.useVertexEyePosition ?? this._useVertexEyePositionOption ?? false;
    }

    /**
     * Gets the number of samples used by the current render target
     * @returns the current sample count, or 1 when multisampling is disabled
     */
    public get currentSampleCount(): number {
        return this._currentRenderTarget ? this._currentRenderTarget.samples : this._mainPassSampleCount;
    }

    /**
     * Create a new instance of the gpu engine asynchronously
     * @param canvas Defines the canvas to use to display the result
     * @param options Defines the options passed to the engine to create the GPU context dependencies
     * @returns a promise that resolves with the created engine
     */
    public static async CreateAsync(canvas: HTMLCanvasElement, options: WebGPUEngineOptions = {}): Promise<WebGPUEngine> {
        return await WebGPUEngine._CreateAsync(canvas, options);
    }

    /**
     * Create a new instance of the gpu engine asynchronously, reusing an adapter that was already
     * selected (e.g. by EngineFactory's featureLevel probe) instead of requesting a new one.
     * @param canvas Defines the canvas to use to display the result
     * @param options Defines the options passed to the engine to create the GPU context dependencies
     * @param adapter Defines the adapter to request the device from
     * @returns a promise that resolves with the created engine
     * @internal
     */
    public static async _CreateAsync(canvas: HTMLCanvasElement, options: WebGPUEngineOptions = {}, adapter?: GPUAdapter): Promise<WebGPUEngine> {
        const engine = new WebGPUEngine(canvas, options);

        try {
            await engine._initAsync(options.glslangOptions, options.twgslOptions, adapter);
            return engine;
        } catch (error) {
            engine.dispose();
            throw error;
        }
    }

    /**
     * Indicates if the z range in NDC space is 0..1 (value: true) or -1..1 (value: false)
     */
    public override readonly isNDCHalfZRange: boolean = true;

    /**
     * Indicates that the origin of the texture/framebuffer space is the bottom left corner. If false, the origin is top left
     */
    public override readonly hasOriginBottomLeft: boolean = false;

    /**
     * Create a new instance of the gpu engine.
     * @param canvas Defines the canvas to use to display the result
     * @param options Defines the options passed to the engine to create the GPU context dependencies
     */
    public constructor(canvas: HTMLCanvasElement | OffscreenCanvas, options: WebGPUEngineOptions = {}) {
        RegisterAbstractEngineDom();
        RegisterAbstractEngineRenderPass();
        super(options.antialias ?? true, options);
        this._name = "WebGPU";

        this._drawCalls = new PerfCounter();

        options.deviceDescriptor = options.deviceDescriptor || {};
        options.enableGPUDebugMarkers = options.enableGPUDebugMarkers ?? false;

        this._enableGPUDebugMarkers = options.enableGPUDebugMarkers;
        this._useVertexEyePositionOption = options.useVertexEyePosition;
        this._gpuTimingScope = options.gpuTimingScope === "frame" ? "frame" : "frame-and-passes";

        Logger.Log(`Babylon.js v${AbstractEngine.Version} - ${this.description} engine`);
        if (!navigator.gpu) {
            Logger.Error("WebGPU is not supported by your browser.");
            return;
        }

        options.swapChainFormat = options.swapChainFormat || navigator.gpu.getPreferredCanvasFormat();

        this._isWebGPU = true;
        this._shaderPlatformName = "WEBGPU";

        this._renderingCanvas = canvas as HTMLCanvasElement;
        this._options = options;

        this._mainPassSampleCount = options.antialias ? this._defaultSampleCount : 1;

        if (navigator && navigator.userAgent) {
            this._setupMobileChecks();
        }

        this._sharedInit(this._renderingCanvas);

        this._shaderProcessor = new WebGPUShaderProcessorGLSL();
        const shaderProcessorWGSL = new WebGPUShaderProcessorWGSL();
        if (this._useVertexEyePositionOption !== undefined) {
            shaderProcessorWGSL.useVertexEyePosition = this._useVertexEyePositionOption;
        }
        this._shaderProcessorWGSL = shaderProcessorWGSL;
    }

    //------------------------------------------------------------------------------
    //                              Initialization
    //------------------------------------------------------------------------------
    private _workingGlslangAndTintPromise: Nullable<Promise<void>> = null;
    private _loadedGlslangOptions: GlslangOptions | undefined = undefined;
    private _loadedTwgslOptions: TwgslOptions | undefined = undefined;
    private _initGeneration = 0;
    private _publicInitWaiterGeneration = 0;
    private _contextLostRecovery: Nullable<{
        promise: Promise<void>;
        resolve: () => void;
        reject: (reason?: unknown) => void;
        settled: boolean;
        activeAttempt: Nullable<{
            lost: boolean;
            lostPromise: Promise<typeof WebGPUEngine._RecoveryAttemptLost>;
            notifyLost: () => void;
            initGen: number;
            baseInitPromise: Nullable<Promise<void>>;
            syncEntryActive: boolean;
            recoveryGlslangArg: GlslangOptions;
            recoveryTwgslArg: TwgslOptions;
            initialGlslangSnapshot: GlslangOptions | undefined;
            initialTwgslSnapshot: TwgslOptions | undefined;
        }>;
        attemptGlslangOptions: GlslangOptions | undefined;
        attemptTwgslOptions: TwgslOptions | undefined;
        callerGlslangOptionsOverride: { applied: boolean; value: GlslangOptions | undefined };
        callerTwgslOptionsOverride: { applied: boolean; value: TwgslOptions | undefined };
        waiterGeneration: number;
    }> = null;
    private _hasUnpremultipliedImageBitmapBug = false;
    private _webglUnpacker: Nullable<{
        canvas: HTMLCanvasElement;
        gl: WebGL2RenderingContext | WebGLRenderingContext;
        tex: WebGLTexture;
        fb: WebGLFramebuffer;
        maxTextureSize: number;
    }> = null;

    private static readonly _RecoveryAttemptLost = /*#__PURE__*/ Symbol("WebGPURecoveryAttemptLost");
    private static readonly _InitSuperseded = /*#__PURE__*/ Symbol("WebGPUInitSuperseded");
    private static readonly _RecoveryAttemptSymbol = /*#__PURE__*/ Symbol("WebGPURecoveryAttempt");
    private static readonly _RecoveryOptionTokens = /*#__PURE__*/ new WeakMap<object, object>();

    private _activeInitAttempts = new Set<{ lost: boolean; notifyLost: () => void }>();

    private _recoveryAttempt: Nullable<{
        lost: boolean;
        lostPromise: Promise<typeof WebGPUEngine._RecoveryAttemptLost>;
        notifyLost: () => void;
        initGen: number;
    }> = null;
    private _lostDevices = new WeakSet<GPUDevice>();

    private _createContextLostRecovery() {
        let resolve!: () => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<void>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        // Prevent unhandled rejections if a later context-loss restoration fails after initAsync() has already settled.
        // eslint-disable-next-line github/no-then
        promise.catch(() => {});
        return {
            promise,
            resolve,
            reject,
            settled: false,
            activeAttempt: null as Nullable<{
                lost: boolean;
                lostPromise: Promise<typeof WebGPUEngine._RecoveryAttemptLost>;
                notifyLost: () => void;
                initGen: number;
                baseInitPromise: Nullable<Promise<void>>;
                syncEntryActive: boolean;
                recoveryGlslangArg: GlslangOptions;
                recoveryTwgslArg: TwgslOptions;
                initialGlslangSnapshot: GlslangOptions | undefined;
                initialTwgslSnapshot: TwgslOptions | undefined;
            }>,
            attemptGlslangOptions: undefined as GlslangOptions | undefined,
            attemptTwgslOptions: undefined as TwgslOptions | undefined,
            callerGlslangOptionsOverride: { applied: false, value: undefined as GlslangOptions | undefined },
            callerTwgslOptionsOverride: { applied: false, value: undefined as TwgslOptions | undefined },
            waiterGeneration: 0,
        };
    }

    private _settleContextLostRecovery(recovery: WebGPUEngine["_contextLostRecovery"], error?: unknown): void {
        if (!recovery) {
            return;
        }
        if (this._contextLostRecovery === recovery) {
            this._contextLostRecovery = null;
        }
        if (recovery.settled) {
            return;
        }
        recovery.settled = true;
        if (error !== undefined) {
            recovery.reject(error);
        } else {
            recovery.resolve();
        }
    }

    private _areGlslangOptionsCompatible(requested: GlslangOptions, active: GlslangOptions | undefined): boolean {
        const resolvedRequested = { ...WebGPUEngine._GlslangDefaultOptions, ...requested };
        const resolvedActive = { ...WebGPUEngine._GlslangDefaultOptions, ...(active ?? {}) };
        if (resolvedRequested.glslang || resolvedActive.glslang) {
            return resolvedRequested.glslang === resolvedActive.glslang;
        }
        return resolvedRequested.jsPath === resolvedActive.jsPath && resolvedRequested.wasmPath === resolvedActive.wasmPath;
    }

    private _areTwgslOptionsCompatible(requested: TwgslOptions, active: TwgslOptions | undefined): boolean {
        const resolvedRequested = { ...WebGPUTintWASM._TwgslDefaultOptions, ...requested };
        const resolvedActive = { ...WebGPUTintWASM._TwgslDefaultOptions, ...(active ?? {}) };
        if (resolvedRequested.twgsl || resolvedActive.twgsl) {
            return resolvedRequested.twgsl === resolvedActive.twgsl;
        }
        return resolvedRequested.jsPath === resolvedActive.jsPath && resolvedRequested.wasmPath === resolvedActive.wasmPath;
    }

    private _stripRecoveryOptionTag<T extends object>(options: T): T {
        const copy: T = { ...options };
        delete (copy as Record<symbol, unknown>)[WebGPUEngine._RecoveryAttemptSymbol];
        return copy;
    }

    private _areOptionsShallowEqual<T extends object>(current: T, snapshot: T | undefined): boolean {
        const keys = Object.keys(current);
        if (snapshot === undefined) {
            return keys.length === 0;
        }
        const snapshotKeys = Object.keys(snapshot);
        if (keys.length !== snapshotKeys.length) {
            return false;
        }
        const currentRecord = current as Record<string, unknown>;
        const snapshotRecord = snapshot as Record<string, unknown>;
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (!Object.prototype.hasOwnProperty.call(snapshotRecord, key) || currentRecord[key] !== snapshotRecord[key]) {
                return false;
            }
        }
        return true;
    }

    private _resolveRecoveryOverrideOption<T extends object>(
        passed: T | undefined,
        activeAttempt: object,
        recoveryArg: T,
        initialSnapshot: T | undefined,
        attemptDefault: T | undefined,
        callerOverride: { applied: boolean; value: T | undefined }
    ): T | undefined {
        if (passed === undefined || passed === null) {
            return callerOverride.applied ? callerOverride.value : undefined;
        }
        const cleaned = this._stripRecoveryOptionTag(passed);
        const isTaggedOrForwarded = passed === recoveryArg || (passed as Record<symbol, unknown>)[WebGPUEngine._RecoveryAttemptSymbol] === activeAttempt;
        if (isTaggedOrForwarded && this._areOptionsShallowEqual(cleaned, initialSnapshot)) {
            return callerOverride.applied ? callerOverride.value : attemptDefault;
        }
        return cleaned;
    }

    protected override _flagContextRestored(): void {
        const recovery = this._contextLostRecovery;
        let restoreError: unknown;
        let failed = false;
        try {
            super._flagContextRestored();
        } catch (err) {
            restoreError = err;
            failed = true;
            throw err;
        } finally {
            this._settleContextLostRecovery(recovery, failed ? restoreError : undefined);
        }
    }

    protected override _onContextRestoreFailed(error: unknown): void {
        this._settleContextLostRecovery(this._contextLostRecovery, error);
    }

    /**
     * Load the glslang and tintWASM libraries and prepare them for use.
     * @returns a promise that resolves when the engine is ready to use the glslang and tintWASM, and rejects when one of them cannot be loaded (the next call tries again)
     */
    // eslint-disable-next-line @typescript-eslint/promise-function-async, no-restricted-syntax
    public prepareGlslangAndTintAsync(): Promise<void> {
        if (!this._workingGlslangAndTintPromise) {
            const glslangOptions = this._glslangOptions ?? this._options?.glslangOptions;
            const twgslOptions = this._twgslOptions ?? this._options?.twgslOptions;
            this._loadedGlslangOptions = glslangOptions ? { ...glslangOptions } : undefined;
            this._loadedTwgslOptions = twgslOptions ? { ...twgslOptions } : undefined;
            this._workingGlslangAndTintPromise = this._loadGlslangAndTintAsync(glslangOptions, twgslOptions);
        }

        return this._workingGlslangAndTintPromise;
    }

    private async _loadGlslangAndTintAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
        try {
            this._glslang = await this._initGlslangAsync(glslangOptions);
            this._tintWASM = new WebGPUTintWASM();
            await this._tintWASM.initTwgsl(twgslOptions);
            this._glslangAndTintAreFullyLoaded = true;
        } catch (error) {
            // The next call has to load the libraries again
            this._workingGlslangAndTintPromise = null;
            this._loadedGlslangOptions = undefined;
            this._loadedTwgslOptions = undefined;
            throw error;
        }
    }

    private _validateOrApplyRecoveryCompilerOptions(
        recovery: NonNullable<WebGPUEngine["_contextLostRecovery"]>,
        glslangOptions?: GlslangOptions,
        twgslOptions?: TwgslOptions,
        preserveCallerOverrideForAttemptDefaults = false
    ): void {
        // Validate BOTH options against this engine's loaded compiler AND the process-wide shared
        // WebGPUTintWASM._Twgsl module BEFORE mutating either option, so a rejected join never leaves a
        // partial compiler-option override installed.
        if (glslangOptions !== undefined && this._workingGlslangAndTintPromise && !this._areGlslangOptionsCompatible(glslangOptions, this._loadedGlslangOptions)) {
            throw new Error("Cannot change WebGPU shader compiler options while context-lost recovery is in progress after the shader compiler has already been initialized.");
        }
        if (twgslOptions !== undefined) {
            if (this._workingGlslangAndTintPromise) {
                if (!this._areTwgslOptionsCompatible(twgslOptions, this._loadedTwgslOptions)) {
                    throw new Error(
                        "Cannot change WebGPU shader compiler options while context-lost recovery is in progress after the shader compiler has already been initialized."
                    );
                }
            } else if (WebGPUTintWASM._IsTwgslLoaded() && !WebGPUTintWASM._AreTwgslOptionsCompatibleWithLoaded(twgslOptions)) {
                throw new Error("Cannot change WebGPU shader compiler options while context-lost recovery is in progress after the shader compiler has already been initialized.");
            }
        }

        if (
            glslangOptions !== undefined &&
            !this._workingGlslangAndTintPromise &&
            (!preserveCallerOverrideForAttemptDefaults || !recovery.callerGlslangOptionsOverride.applied || glslangOptions !== recovery.attemptGlslangOptions)
        ) {
            this._glslangOptions = glslangOptions;
            recovery.callerGlslangOptionsOverride = { applied: true, value: glslangOptions };
        }
        if (
            twgslOptions !== undefined &&
            !this._workingGlslangAndTintPromise &&
            (!preserveCallerOverrideForAttemptDefaults || !recovery.callerTwgslOptionsOverride.applied || twgslOptions !== recovery.attemptTwgslOptions)
        ) {
            this._twgslOptions = twgslOptions;
            recovery.callerTwgslOptionsOverride = { applied: true, value: twgslOptions };
        }
    }

    /**
     * Initializes the WebGPU context and dependencies, including the effect used for scissored clears.
     *
     * Note for subclasses overriding `initAsync`: if an override awaits asynchronous work before calling
     * `super.initAsync(...)` and drops both incoming option parameters, context-lost recovery will hang on
     * device loss because the untagged `super.initAsync()` call cannot be distinguished from a concurrent
     * public call and waits on the active recovery promise that is waiting on the override. Forward the
     * incoming option parameters (or shallow-spread a defined incoming options object while preserving the
     * other parameter) so both compiler options and recovery ownership are preserved across the `await`:
     * ```ts
     * public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
     *     await this._loadCustomSetupAsync();
     *     await super.initAsync(glslangOptions, twgslOptions);
     * }
     * ```
     * @param glslangOptions Defines the GLSLang compiler options if necessary
     * @param twgslOptions Defines the Twgsl compiler options if necessary
     * @returns a promise notifying the readiness of the engine.
     */
    // eslint-disable-next-line @typescript-eslint/promise-function-async, no-restricted-syntax
    public initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
        return this._initAsync(glslangOptions, twgslOptions);
    }

    private async _initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions, preselectedAdapter?: GPUAdapter): Promise<void> {
        const activeRecovery = this._contextLostRecovery;
        if (activeRecovery) {
            const activeAttempt = activeRecovery.activeAttempt;
            const hasRecoveryOptionToken =
                !!activeAttempt &&
                ((glslangOptions !== undefined &&
                    glslangOptions !== null &&
                    typeof glslangOptions === "object" &&
                    (WebGPUEngine._RecoveryOptionTokens.get(glslangOptions) === activeAttempt ||
                        (glslangOptions as Record<symbol, unknown>)[WebGPUEngine._RecoveryAttemptSymbol] === activeAttempt)) ||
                    (twgslOptions !== undefined &&
                        twgslOptions !== null &&
                        typeof twgslOptions === "object" &&
                        (WebGPUEngine._RecoveryOptionTokens.get(twgslOptions) === activeAttempt ||
                            (twgslOptions as Record<symbol, unknown>)[WebGPUEngine._RecoveryAttemptSymbol] === activeAttempt)));
            const isExplicitRecoveryEntry = !!activeAttempt && (activeAttempt.syncEntryActive || hasRecoveryOptionToken);
            if (isExplicitRecoveryEntry) {
                if (!activeAttempt.baseInitPromise) {
                    const effectiveGlslangOptions = this._resolveRecoveryOverrideOption(
                        glslangOptions,
                        activeAttempt,
                        activeAttempt.recoveryGlslangArg,
                        activeAttempt.initialGlslangSnapshot,
                        activeRecovery.attemptGlslangOptions,
                        activeRecovery.callerGlslangOptionsOverride
                    );
                    const effectiveTwgslOptions = this._resolveRecoveryOverrideOption(
                        twgslOptions,
                        activeAttempt,
                        activeAttempt.recoveryTwgslArg,
                        activeAttempt.initialTwgslSnapshot,
                        activeRecovery.attemptTwgslOptions,
                        activeRecovery.callerTwgslOptionsOverride
                    );
                    const baseInitPromise = this._initOnceAsync(effectiveGlslangOptions, effectiveTwgslOptions, activeAttempt, false);
                    // eslint-disable-next-line github/no-then
                    baseInitPromise.catch(() => {});
                    activeAttempt.baseInitPromise = baseInitPromise;
                }
                await activeAttempt.baseInitPromise;
                return;
            }
            await this._joinContextLostRecoveryAsync(glslangOptions, twgslOptions);
            return;
        }
        const publicWaiterGen = ++this._publicInitWaiterGeneration;
        await this._initWithStartupRetryAsync(glslangOptions, twgslOptions, publicWaiterGen, preselectedAdapter);
    }

    private async _joinContextLostRecoveryAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
        const initialRecovery = this._contextLostRecovery;
        if (!initialRecovery) {
            const publicWaiterGen = ++this._publicInitWaiterGeneration;
            await this._initWithStartupRetryAsync(glslangOptions, twgslOptions, publicWaiterGen);
            return;
        }
        this._validateOrApplyRecoveryCompilerOptions(initialRecovery, glslangOptions, twgslOptions, false);

        if (initialRecovery.waiterGeneration === 0) {
            initialRecovery.waiterGeneration = ++this._publicInitWaiterGeneration;
        }
        const publicWaiterGen = initialRecovery.waiterGeneration;
        // Join an active context-lost recovery instead of superseding or replacing the recovered device:
        // recovery runs full virtual initAsync() (including subclass post-super work), rebuilds all scene
        // resources onto that device, and notifies restoration. Replacing that device afterward via the
        // startup path would leave rebuilt scene resources bound to the discarded device.
        let recoveryError: unknown;
        let recoverySucceeded = false;
        while (this._contextLostRecovery) {
            const activeRecovery = this._contextLostRecovery;
            recoveryError = undefined;
            recoverySucceeded = false;
            try {
                // eslint-disable-next-line no-await-in-loop
                await activeRecovery.promise;
                recoverySucceeded = true;
            } catch (err) {
                recoveryError = err;
            }
            if (this._isDisposed) {
                return;
            }
            if (this._publicInitWaiterGeneration !== publicWaiterGen) {
                throw new Error("WebGPU initialization was superseded by a newer initAsync() call.");
            }
        }
        if (recoverySucceeded && !this._contextWasLost && this._device && !this._lostDevices.has(this._device)) {
            const effectiveGlslang = this._workingGlslangAndTintPromise ? this._loadedGlslangOptions : (this._glslangOptions ?? this._options?.glslangOptions);
            const effectiveTwgsl = this._workingGlslangAndTintPromise ? this._loadedTwgslOptions : (this._twgslOptions ?? this._options?.twgslOptions);
            const twgslIncompatible =
                twgslOptions !== undefined &&
                (!this._areTwgslOptionsCompatible(twgslOptions, effectiveTwgsl) ||
                    (WebGPUTintWASM._IsTwgslLoaded() && !WebGPUTintWASM._AreTwgslOptionsCompatibleWithLoaded(twgslOptions)));
            if ((glslangOptions !== undefined && !this._areGlslangOptionsCompatible(glslangOptions, effectiveGlslang)) || twgslIncompatible) {
                throw new Error("Cannot apply requested WebGPU shader compiler options during context-lost recovery.");
            }
            return;
        }
        if (recoveryError !== undefined) {
            throw recoveryError;
        }
        throw new Error("WebGPU device was lost during initialization.");
    }

    private async _initWithStartupRetryAsync(
        glslangOptions: GlslangOptions | undefined,
        twgslOptions: TwgslOptions | undefined,
        publicWaiterGen: number,
        preselectedAdapter?: GPUAdapter
    ): Promise<void> {
        const maxAttempts = 5;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            let notifyLost!: () => void;
            const lostPromise = new Promise<typeof WebGPUEngine._RecoveryAttemptLost>((resolve) => {
                notifyLost = () => resolve(WebGPUEngine._RecoveryAttemptLost);
            });
            const startupAttempt = { lost: false, lostPromise, notifyLost, initGen: 0 };
            this._activeInitAttempts.add(startupAttempt);

            let lost = false;
            let superseded = false;
            try {
                // eslint-disable-next-line no-await-in-loop
                await this._initOnceAsync(glslangOptions, twgslOptions, startupAttempt, true, attempt === 0 ? preselectedAdapter : undefined);
                if (this._isDisposed) {
                    return;
                }
                lost = startupAttempt.lost;
            } catch (err) {
                if (this._isDisposed) {
                    return;
                }
                if (err === WebGPUEngine._InitSuperseded) {
                    superseded = true;
                } else if (err === WebGPUEngine._RecoveryAttemptLost || startupAttempt.lost) {
                    lost = true;
                } else {
                    throw err;
                }
            } finally {
                this._activeInitAttempts.delete(startupAttempt);
            }
            if (superseded || this._publicInitWaiterGeneration !== publicWaiterGen || (startupAttempt.initGen !== 0 && this._initGeneration !== startupAttempt.initGen)) {
                throw new Error("WebGPU initialization was superseded by a newer initAsync() call.");
            }
            if (lost) {
                if (this._doNotHandleContextLost) {
                    throw new Error("WebGPU device was lost during initialization.");
                }
                continue;
            }
            return;
        }
        throw new Error("WebGPU device was lost repeatedly during initialization.");
    }

    private async _initWithRecoveryRetryAsync(recovery: NonNullable<WebGPUEngine["_contextLostRecovery"]>): Promise<void> {
        const maxAttempts = 5;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            let notifyLost!: () => void;
            const lostPromise = new Promise<typeof WebGPUEngine._RecoveryAttemptLost>((resolve) => {
                notifyLost = () => resolve(WebGPUEngine._RecoveryAttemptLost);
            });
            const attemptGlslangOptions = this._glslangOptions ?? this._options?.glslangOptions;
            const attemptTwgslOptions = this._twgslOptions ?? this._options?.twgslOptions;
            const initialGlslangSnapshot = attemptGlslangOptions ? { ...attemptGlslangOptions } : undefined;
            const initialTwgslSnapshot = attemptTwgslOptions ? { ...attemptTwgslOptions } : undefined;
            const recoveryGlslangArg: GlslangOptions = attemptGlslangOptions ? { ...attemptGlslangOptions } : {};
            const recoveryTwgslArg: TwgslOptions = attemptTwgslOptions ? { ...attemptTwgslOptions } : {};
            const currentInitAsync = this.initAsync;
            const recoveryAttempt = {
                lost: false,
                lostPromise,
                notifyLost,
                initGen: 0,
                baseInitPromise: null as Nullable<Promise<void>>,
                syncEntryActive: false,
                recoveryGlslangArg,
                recoveryTwgslArg,
                initialGlslangSnapshot,
                initialTwgslSnapshot,
            };
            WebGPUEngine._RecoveryOptionTokens.set(recoveryGlslangArg, recoveryAttempt);
            WebGPUEngine._RecoveryOptionTokens.set(recoveryTwgslArg, recoveryAttempt);
            (recoveryGlslangArg as Record<symbol, unknown>)[WebGPUEngine._RecoveryAttemptSymbol] = recoveryAttempt;
            (recoveryTwgslArg as Record<symbol, unknown>)[WebGPUEngine._RecoveryAttemptSymbol] = recoveryAttempt;
            this._recoveryAttempt = recoveryAttempt;
            this._activeInitAttempts.add(recoveryAttempt);

            recovery.attemptGlslangOptions = attemptGlslangOptions;
            recovery.attemptTwgslOptions = attemptTwgslOptions;

            try {
                // Invoke the subclass/instance `initAsync` override directly on the real `this` receiver (no Proxy
                // and no patching of `this.initAsync`), preserving ECMAScript private fields, WeakMap identity,
                // arrow-field overrides, non-extensible instances, and virtual dispatch for concurrent public calls.
                // Carrying recovery ownership on tagged option copies (WeakMap + enumerable Symbol, stripped before
                // storing and diffed against the initial snapshot) keeps recovery exclusive across pre-super awaits
                // while preserving in-place edits, spread clones, and omitted-option fallbacks.
                if (currentInitAsync === WebGPUEngine.prototype.initAsync) {
                    // eslint-disable-next-line no-await-in-loop
                    await this._initOnceAsync(attemptGlslangOptions, attemptTwgslOptions, recoveryAttempt, false);
                } else {
                    recovery.activeAttempt = recoveryAttempt;
                    try {
                        recoveryAttempt.syncEntryActive = true;
                        let overridePromise: Promise<void>;
                        try {
                            overridePromise = currentInitAsync.call(this, recoveryGlslangArg, recoveryTwgslArg);
                        } finally {
                            recoveryAttempt.syncEntryActive = false;
                        }
                        // eslint-disable-next-line no-await-in-loop
                        await overridePromise;
                    } finally {
                        if (recovery.activeAttempt === recoveryAttempt) {
                            recovery.activeAttempt = null;
                        }
                    }
                }
                if (this._isDisposed) {
                    return;
                }
                if (
                    recoveryAttempt.lost ||
                    (recoveryAttempt.initGen !== 0 && this._initGeneration !== recoveryAttempt.initGen) ||
                    (this._device && this._lostDevices.has(this._device))
                ) {
                    continue;
                }
                return;
            } catch (err) {
                if (this._isDisposed) {
                    return;
                }
                if (err === WebGPUEngine._RecoveryAttemptLost || err === WebGPUEngine._InitSuperseded || recoveryAttempt.lost) {
                    continue;
                }
                throw err;
            } finally {
                this._activeInitAttempts.delete(recoveryAttempt);
                if (this._recoveryAttempt === recoveryAttempt) {
                    this._recoveryAttempt = null;
                }
            }
        }
        throw new Error("WebGPU device was lost repeatedly during initialization.");
    }

    private async _initOnceAsync(
        glslangOptions: GlslangOptions | undefined,
        twgslOptions: TwgslOptions | undefined,
        attemptForThisInit: { lost: boolean; lostPromise: Promise<typeof WebGPUEngine._RecoveryAttemptLost>; notifyLost: () => void; initGen: number },
        isStartupRetry: boolean,
        preselectedAdapter?: GPUAdapter
    ): Promise<void> {
        (this.uniqueId as number) = WebGPUEngine._InstanceId++;
        this._glslangOptions = glslangOptions;
        this._twgslOptions = twgslOptions;
        const initGen = ++this._initGeneration;
        attemptForThisInit.initGen = initGen;
        let inBaseInit = true;
        let acquiredDevice: Nullable<GPUDevice> = null;
        let isAcquiredDeviceLost = false;
        const isCurrentInitActive = () =>
            !this._isDisposed && !isAcquiredDeviceLost && !attemptForThisInit.lost && this._initGeneration === initGen && this._device === acquiredDevice;
        const awaitCancellableAsync = async <T>(promise: Promise<T>): Promise<T> => {
            // Absorb late rejections from an abandoned base-owned wait if device loss or disposal wins the race.
            // eslint-disable-next-line github/no-then
            promise.catch(() => {});
            const winner = await Promise.race([promise, attemptForThisInit.lostPromise]);
            if (this._isDisposed) {
                throw WebGPUEngine._RecoveryAttemptLost;
            }
            if (this._initGeneration !== initGen) {
                throw WebGPUEngine._InitSuperseded;
            }
            if (winner === WebGPUEngine._RecoveryAttemptLost) {
                throw WebGPUEngine._RecoveryAttemptLost;
            }
            return winner;
        };
        const finishInactiveAsync = async (): Promise<void> => {
            if (this._isDisposed) {
                return;
            }
            if (this._initGeneration !== initGen) {
                // Superseded by a newer initAsync(): settle the obsolete call without retrying or running subclass post-super work.
                throw WebGPUEngine._InitSuperseded;
            }
            if (isAcquiredDeviceLost || attemptForThisInit.lost) {
                // Reject with the internal sentinel so subclass `initAsync` overrides do not run
                // device-bound post-init logic on a lost device and the owning retry loop retries.
                throw WebGPUEngine._RecoveryAttemptLost;
            }
        };
        try {
            // The pure import path does not register the clear shaders until they are explicitly loaded.
            // A preselected adapter (EngineFactory's featureLevel probe) is reused as-is for this
            // initial setup; without one (including device-loss recovery, which calls initAsync)
            // a fresh adapter is requested.
            const [adapter] = await awaitCancellableAsync(
                Promise.all([preselectedAdapter ? Promise.resolve(preselectedAdapter) : navigator.gpu!.requestAdapter(this._options), WebGPUClearQuad.LoadShadersAsync()])
            );
            if (this._isDisposed) {
                return;
            }
            if (this._initGeneration !== initGen) {
                throw WebGPUEngine._InitSuperseded;
            }
            if (!adapter) {
                // eslint-disable-next-line no-throw-literal
                throw "Could not retrieve a WebGPU adapter (adapter is null or undefined).";
            }

            this._adapter = adapter;
            this._adapterSupportedExtensions = [];
            this._adapter.features?.forEach((feature) => {
                this._adapterSupportedExtensions.push(feature as GPUFeatureName);
            });
            this._adapterSupportedLimits = this._adapter.limits;
            this._adapterInfo = this._adapter.info;
            (this._shaderProcessorWGSL as WebGPUShaderProcessorWGSL).useVertexEyePosition = this._useVertexEyePositionOption ?? ShouldUseVertexEyePosition(this._adapterInfo);

            const deviceDescriptor = this._options.deviceDescriptor ?? {};
            const requiredFeatures = deviceDescriptor?.requiredFeatures ?? (this._options.enableAllFeatures ? this._adapterSupportedExtensions : undefined);

            if (requiredFeatures) {
                const requestedExtensions = requiredFeatures;
                const validExtensions: GPUFeatureName[] = [];

                for (const extension of requestedExtensions) {
                    if (this._adapterSupportedExtensions.indexOf(extension) !== -1) {
                        validExtensions.push(extension);
                    }
                }

                deviceDescriptor.requiredFeatures = validExtensions;
            }

            if (this._options.setMaximumLimits && !deviceDescriptor.requiredLimits) {
                deviceDescriptor.requiredLimits = {};
                for (const name in this._adapterSupportedLimits) {
                    if (name === "minSubgroupSize" || name === "maxSubgroupSize") {
                        // Chrome exposes these limits in "webgpu developer" mode, but these can't be set on the device.
                        continue;
                    }
                    deviceDescriptor.requiredLimits[name] = this._adapterSupportedLimits[name];
                }
            }

            deviceDescriptor.label = `BabylonWebGPUDevice${this.uniqueId}`;

            const devicePromise = this._adapter.requestDevice(deviceDescriptor);
            let device: GPUDevice;
            try {
                device = await awaitCancellableAsync(devicePromise);
            } catch (err) {
                // Destroy any replacement device that arrives after disposal or superseding loss canceled the wait.
                // eslint-disable-next-line github/no-then
                devicePromise.then(
                    (lateDevice) => {
                        if (lateDevice && this._device !== lateDevice) {
                            lateDevice.destroy?.();
                        }
                    },
                    () => {}
                );
                throw err;
            }
            if (this._isDisposed) {
                device.destroy?.();
                return;
            }
            if (this._initGeneration !== initGen) {
                device.destroy?.();
                throw WebGPUEngine._InitSuperseded;
            }

            acquiredDevice = device;
            this._device = device;
            this._deviceEnabledExtensions = [];
            device.features?.forEach((feature) => {
                this._deviceEnabledExtensions.push(feature as GPUFeatureName);
            });
            // a feature the WebGPU types do not declare yet (view instancing proposal)
            (this._shaderProcessorWGSL as WebGPUShaderProcessorWGSL).viewInstancing = (this._deviceEnabledExtensions as string[]).includes(
                WebGPUConstants.FeatureName.ViewInstancing
            );
            this._deviceLimits = device.limits;
            if (this._deviceLimits?.maxInterStageShaderVariables !== undefined) {
                (this._shaderProcessorWGSL as WebGPUShaderProcessorWGSL).maxInterStageShaderVariables = this._deviceLimits.maxInterStageShaderVariables;
            }

            let numUncapturedErrors = -1;
            device.addEventListener("uncapturederror", (event) => {
                if (++numUncapturedErrors < this.numMaxUncapturedErrors) {
                    Logger.Warn(
                        `[Frame ${this._frameId}] WebGPU uncaptured error (${numUncapturedErrors + 1}): ${(<GPUUncapturedErrorEvent>event).error} - ${(<any>event).error.message}`
                    );
                } else if (numUncapturedErrors++ === this.numMaxUncapturedErrors) {
                    Logger.Warn(
                        `[Frame ${this._frameId}] WebGPU uncaptured error: too many warnings (${this.numMaxUncapturedErrors}), no more warnings will be reported to the console for this engine.`
                    );
                }
            });

            // eslint-disable-next-line @typescript-eslint/no-floating-promises, github/no-then
            device.lost?.then((info) => {
                isAcquiredDeviceLost = true;
                this._lostDevices.add(acquiredDevice!);
                if (this._isDisposed) {
                    this._settleContextLostRecovery(this._contextLostRecovery);
                    return;
                }
                // Ignore late loss events from devices already superseded by a newer initialization generation,
                // even if the newer initAsync() is still awaiting requestAdapter()/requestDevice() before assigning `_device`.
                if (this._initGeneration !== initGen) {
                    if (inBaseInit) {
                        attemptForThisInit.notifyLost();
                    }
                    return;
                }
                if (this._device !== acquiredDevice) {
                    return;
                }
                if (this._doNotHandleContextLost) {
                    if (isStartupRetry && inBaseInit && !attemptForThisInit.lost) {
                        attemptForThisInit.lost = true;
                        attemptForThisInit.notifyLost();
                    }
                    return;
                }
                // Device lost during startup base setup: retry directly inside `initAsync()` without rebuilding
                // resources or announcing restoration before subclass `initAsync()` has finished.
                if (isStartupRetry && inBaseInit) {
                    Logger.Warn("WebGPU context lost during initialization. " + info);
                    if (!attemptForThisInit.lost) {
                        attemptForThisInit.lost = true;
                        attemptForThisInit.notifyLost();
                    }
                    return;
                }
                this._contextWasLost = true;
                // the validations of the modules created on the lost device do not apply
                this._deviceLossCount++;
                // the commands of the lost device will not be submitted: their readbacks go on, and fail as lost
                this._notifySubmitted();
                Logger.Warn("WebGPU context lost. " + info);
                // If a recovery operation is already active (e.g. a replacement device was lost during init),
                // wake the active attempt so the single recovery owner can immediately request the next device.
                if (this._contextLostRecovery) {
                    if (!attemptForThisInit.lost) {
                        attemptForThisInit.lost = true;
                        attemptForThisInit.notifyLost();
                    }
                    return;
                }
                const recovery = this._createContextLostRecovery();
                this._contextLostRecovery = recovery;
                try {
                    this.onContextLostObservable.notifyObservers(this);
                    if (this._isDisposed) {
                        this._settleContextLostRecovery(recovery);
                        return;
                    }
                    // eslint-disable-next-line @typescript-eslint/no-misused-promises
                    this._restoreEngineAfterContextLost(async () => {
                        if (this._isDisposed) {
                            this._settleContextLostRecovery(recovery);
                            return;
                        }
                        try {
                            const snapshotRenderingMode = this.snapshotRenderingMode;
                            const snapshotRendering = this.snapshotRendering;
                            const disableCacheSamplers = this.disableCacheSamplers;
                            const disableCacheRenderPipelines = this.disableCacheRenderPipelines;
                            const disableCacheBindGroups = this.disableCacheBindGroups;
                            const enableGPUTimingMeasurements = this._timestampQuery ? this.enableGPUTimingMeasurements : false;

                            await this._initWithRecoveryRetryAsync(recovery);

                            if (this._isDisposed) {
                                this._settleContextLostRecovery(recovery);
                                return;
                            }
                            this.snapshotRenderingMode = snapshotRenderingMode;
                            this.snapshotRendering = snapshotRendering;
                            this.disableCacheSamplers = disableCacheSamplers;
                            this.disableCacheRenderPipelines = disableCacheRenderPipelines;
                            this.disableCacheBindGroups = disableCacheBindGroups;
                            if (this._timestampQuery) {
                                this.enableGPUTimingMeasurements = enableGPUTimingMeasurements;
                            }
                            this._currentRenderPass = null;
                        } catch (err) {
                            this._settleContextLostRecovery(recovery, err);
                            throw err;
                        }
                    });
                } catch (err) {
                    this._settleContextLostRecovery(recovery, err);
                }
            });

            // Yield one microtask so an already-resolved `device.lost` promise runs before subsystem allocation,
            // then check `isCurrentInitActive()` synchronously right before mutating engine state.
            await Promise.resolve();
            if (!isCurrentInitActive()) {
                await finishInactiveAsync();
                return;
            }

            this._initializeLimits();

            this._bufferManager = new WebGPUBufferManager(this, acquiredDevice);
            this._textureHelper = new WebGPUTextureManager(this, acquiredDevice, this._bufferManager, this._deviceEnabledExtensions);
            this._cacheSampler = new WebGPUCacheSampler(acquiredDevice);
            this._cacheBindGroups = new WebGPUCacheBindGroups(acquiredDevice, this._cacheSampler, this);
            this._cacheTextureViews = new WebGPUCacheTextureView();
            this._timestampQuery = new WebGPUTimestampQuery(this, acquiredDevice, this._bufferManager, this._gpuTimingScope !== "frame");
            this._occlusionQuery = this._caps.supportOcclusionQuery ? new WebGPUOcclusionQuery(this, acquiredDevice, this._bufferManager) : (undefined as any);
            this._bundleList = new WebGPUBundleList(acquiredDevice);
            this._snapshotRendering = new WebGPUSnapshotRendering(this, this._snapshotRenderingMode, this._bundleList);

            this._ubInvertY = this._bufferManager.createBuffer(new Float32Array([-1, 0]), WebGPUConstants.BufferUsage.Uniform | WebGPUConstants.BufferUsage.CopyDst, "UBInvertY");
            this._ubDontInvertY = this._bufferManager.createBuffer(
                new Float32Array([1, 0]),
                WebGPUConstants.BufferUsage.Uniform | WebGPUConstants.BufferUsage.CopyDst,
                "UBDontInvertY"
            );

            const frameCounter = this._internalFrameCounter++;

            this._uploadEncoderDescriptor.label = `[${this.frameId}|${frameCounter}] - UploadEncoder`;
            this._renderEncoderDescriptor.label = `[${this.frameId}|${frameCounter}] - RenderEncoder`;

            this._uploadEncoder = acquiredDevice.createCommandEncoder(this._uploadEncoderDescriptor);
            this._renderEncoder = acquiredDevice.createCommandEncoder(this._renderEncoderDescriptor);

            this._emptyVertexBuffer = new VertexBuffer(this, [0], "", {
                stride: 1,
                offset: 0,
                size: 1,
                label: "EmptyVertexBuffer",
            });

            this._dummyIndexBuffer = this._bufferManager.createBuffer(
                new Uint16Array([0, 0, 0, 0]),
                WebGPUConstants.BufferUsage.Storage | WebGPUConstants.BufferUsage.CopyDst,
                "DummyIndices"
            );

            this._cacheRenderPipeline = new WebGPUCacheRenderPipelineTree(acquiredDevice, this._emptyVertexBuffer);

            this._depthCullingState = new WebGPUDepthCullingState(this._cacheRenderPipeline);
            this._stencilStateComposer = new WebGPUStencilStateComposer(this._cacheRenderPipeline);
            this._stencilStateComposer.stencilGlobal = this._stencilState;

            this._depthCullingState.depthTest = true;
            this._depthCullingState.depthFunc = Constants.LEQUAL;
            this._depthCullingState.depthMask = true;

            this._textureHelper.setCommandEncoder(this._uploadEncoder);

            // Invalidate any clear-quad effect cached for an abandoned/previous device so the replacement device compiles its own.
            this._clearQuad?.dispose();
            this._clearQuad = new WebGPUClearQuad(acquiredDevice, this, this._emptyVertexBuffer);
            await awaitCancellableAsync(this._clearQuad.whenReadyAsync());
            if (!isCurrentInitActive()) {
                await finishInactiveAsync();
                return;
            }
            this._defaultDrawContext = this.createDrawContext()!;
            this._currentDrawContext = this._defaultDrawContext;
            this._defaultMaterialContext = this.createMaterialContext()!;
            this._currentMaterialContext = this._defaultMaterialContext;

            this._initializeContextAndSwapChain();
            this._initializeMainAttachments();
            this.resize();

            const hasUnpremultipliedBug = await awaitCancellableAsync(this._detectUnpremultipliedImageBitmapBugAsync(acquiredDevice, isCurrentInitActive));
            if (!isCurrentInitActive()) {
                await finishInactiveAsync();
                return;
            }
            this._hasUnpremultipliedImageBitmapBug = hasUnpremultipliedBug;
        } catch (e: any) {
            if (this._isDisposed) {
                return;
            }
            if (e === WebGPUEngine._InitSuperseded || this._initGeneration !== initGen) {
                throw WebGPUEngine._InitSuperseded;
            }
            if (e === WebGPUEngine._RecoveryAttemptLost) {
                throw e;
            }
            // Yield one microtask when a device was already acquired so an already-resolved `device.lost`
            // handler can run before deciding whether the rejection was caused by device loss vs a genuine error.
            if (acquiredDevice && !isAcquiredDeviceLost && !attemptForThisInit.lost) {
                await Promise.resolve();
            }
            if (this._isDisposed) {
                return;
            }
            if (this._initGeneration !== initGen) {
                throw WebGPUEngine._InitSuperseded;
            }
            if (isAcquiredDeviceLost || attemptForThisInit.lost) {
                await finishInactiveAsync();
                return;
            }
            Logger.Error("A fatal error occurred during WebGPU creation/initialization.");
            throw e;
        } finally {
            inBaseInit = false;
        }
    }

    private async _initGlslangAsync(glslangOptions?: GlslangOptions): Promise<any> {
        glslangOptions = glslangOptions || {};
        glslangOptions = {
            ...WebGPUEngine._GlslangDefaultOptions,
            ...glslangOptions,
        };

        if (glslangOptions.glslang) {
            return glslangOptions.glslang;
        }

        if ((self as any).glslang) {
            return (self as any).glslang(glslangOptions.wasmPath);
        }

        if (glslangOptions.jsPath && glslangOptions.wasmPath) {
            await Tools.LoadBabylonScriptAsync(glslangOptions.jsPath);
            return (self as any).glslang(Tools.GetBabylonScriptURL(glslangOptions.wasmPath));
        }

        throw new Error("glslang is not available");
    }

    // 1x1 8-bit RGBA PNG containing pixel [200, 100, 50, 0] (non-zero RGB with alpha = 0).
    private static readonly _UnpremultipliedAlphaProbePng = /*#__PURE__*/ new Uint8Array([
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 56, 145,
        98, 196, 0, 0, 4, 181, 1, 95, 160, 141, 128, 208, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ]);

    /**
     * Probes whether the browser's `createImageBitmap` + `copyExternalImageToTexture` path
     * destroys RGB values when alpha is 0 (observed on WebKit/Safari WebGPU, breaking packed ORM textures).
     * Bound strictly to the acquired device and initialization generation so device loss or disposal
     * during the async wait never mutates a newer or disposed engine.
     * @param device The GPUDevice acquired for this initialization pass
     * @param isActive Returns true while this initialization pass is still active and undisposed
     * @returns True when unpremultiplied alpha-zero RGB is lost and WebGL unpack fallback is needed
     */
    private async _detectUnpremultipliedImageBitmapBugAsync(device: GPUDevice, isActive: () => boolean): Promise<boolean> {
        if (typeof HTMLImageElement === "undefined" || typeof createImageBitmap === "undefined" || typeof Blob === "undefined") {
            return false;
        }
        let bitmap: ImageBitmap | null = null;
        let tex: GPUTexture | null = null;
        let buf: GPUBuffer | null = null;
        try {
            const blob = new Blob([WebGPUEngine._UnpremultipliedAlphaProbePng], { type: "image/png" });
            bitmap = await this.createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
            if (!isActive()) {
                return false;
            }
            tex = device.createTexture({
                label: "BabylonWebGPU_UnpremultipliedAlphaProbe",
                size: [1, 1, 1],
                format: WebGPUConstants.TextureFormat.RGBA8Unorm,
                usage: WebGPUConstants.TextureUsage.CopyDst | WebGPUConstants.TextureUsage.CopySrc | WebGPUConstants.TextureUsage.RenderAttachment,
            });
            device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: tex, premultipliedAlpha: false }, [1, 1]);
            buf = device.createBuffer({
                label: "BabylonWebGPU_UnpremultipliedAlphaProbeReadback",
                size: 256,
                usage: WebGPUConstants.BufferUsage.CopyDst | WebGPUConstants.BufferUsage.MapRead,
            });
            const encoder = device.createCommandEncoder({ label: "BabylonWebGPU_UnpremultipliedAlphaProbe" });
            encoder.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: 256 }, [1, 1]);
            device.queue.submit([encoder.finish()]);
            await buf.mapAsync(WebGPUConstants.MapMode.Read);
            if (!isActive()) {
                return false;
            }
            const data = new Uint8Array(buf.getMappedRange());
            const r = data[0];
            buf.unmap();
            // Expected R = 200; affected browsers premultiply by A = 0 and return 0.
            return r < 100;
        } catch {
            return false;
        } finally {
            tex?.destroy();
            buf?.destroy();
            bitmap?.close?.();
        }
    }

    private static _IsOpaqueImageMimeType(mimeType: string): boolean {
        const lower = mimeType.toLowerCase();
        return lower === "image/jpeg" || lower === "image/jpg" || lower === "image/bmp";
    }

    /**
     * Checks whether an encoded image Blob may contain pixels with alpha === 0.
     * Skips JPEG, BMP, and PNG images without an alpha channel or `tRNS` chunk so opaque
     * textures stay on the direct `createImageBitmap` path (avoiding `blob:` image URLs and WebGL unpack).
     * @param blob Encoded image blob
     * @returns True if the image may contain transparent pixels
     */
    private static async _BlobMayHaveZeroAlphaAsync(blob: Blob): Promise<boolean> {
        if (blob.type && WebGPUEngine._IsOpaqueImageMimeType(blob.type)) {
            return false;
        }
        try {
            const totalSize = blob.size;
            if (totalSize < 2) {
                return false;
            }
            // Read only a small fixed header slice rather than copying the entire encoded Blob.
            const headerLen = Math.min(totalSize, 32);
            const headerBuf = await blob.slice(0, headerLen).arrayBuffer();
            const header = new Uint8Array(headerBuf);
            if (header.length < 2) {
                return false;
            }
            // JPEG (FF D8) and BMP (42 4D) are opaque formats.
            if ((header[0] === 0xff && header[1] === 0xd8) || (header[0] === 0x42 && header[1] === 0x4d)) {
                return false;
            }
            // PNG signature: 89 50 4E 47 0D 0A 1A 0A, IHDR at byte 12..15, colorType at byte 25.
            if (
                header.length >= 26 &&
                header[0] === 0x89 &&
                header[1] === 0x50 &&
                header[2] === 0x4e &&
                header[3] === 0x47 &&
                header[4] === 0x0d &&
                header[5] === 0x0a &&
                header[6] === 0x1a &&
                header[7] === 0x0a &&
                header[12] === 0x49 &&
                header[13] === 0x48 &&
                header[14] === 0x44 &&
                header[15] === 0x52
            ) {
                const colorType = header[25];
                // Color types 4 (grayscale+alpha) and 6 (RGBA) carry an alpha channel.
                if (colorType === 4 || colorType === 6) {
                    return true;
                }
                // Color types 0, 2, 3 can only have transparency if a `tRNS` chunk precedes `IDAT`.
                if (colorType === 0 || colorType === 2 || colorType === 3) {
                    const ihdrLen = new DataView(headerBuf).getUint32(8, false);
                    let offset = 8 + 12 + ihdrLen;
                    if (offset <= 8 || offset > totalSize) {
                        return true;
                    }
                    const maxChunks = 64;
                    for (let chunks = 0; chunks < maxChunks && offset + 12 <= totalSize; chunks++) {
                        // eslint-disable-next-line no-await-in-loop
                        const chunkHeaderBuf = await blob.slice(offset, offset + 8).arrayBuffer();
                        if (chunkHeaderBuf.byteLength < 8) {
                            return true;
                        }
                        const chunkHeader = new Uint8Array(chunkHeaderBuf);
                        const chunkLen = new DataView(chunkHeaderBuf).getUint32(0, false);
                        const c0 = chunkHeader[4];
                        const c1 = chunkHeader[5];
                        const c2 = chunkHeader[6];
                        const c3 = chunkHeader[7];
                        // "tRNS"
                        if (c0 === 0x74 && c1 === 0x52 && c2 === 0x4e && c3 === 0x53) {
                            return true;
                        }
                        // "IDAT" or "IEND"
                        if ((c0 === 0x49 && c1 === 0x44 && c2 === 0x41 && c3 === 0x54) || (c0 === 0x49 && c1 === 0x45 && c2 === 0x4e && c3 === 0x44)) {
                            return false;
                        }
                        const nextOffset = offset + 12 + chunkLen;
                        if (nextOffset <= offset || nextOffset > totalSize) {
                            // Truncated or malformed chunk length: conservatively treat as possibly transparent.
                            return true;
                        }
                        offset = nextOffset;
                    }
                    // Inconclusive scan (chunk limit reached or unexpected EOF before IDAT/IEND).
                    return true;
                }
            }
            return true;
        } catch {
            return true;
        }
    }

    private static async _LoadBlobIntoHTMLImageElementAsync(blob: Blob): Promise<Nullable<{ img: HTMLImageElement; objectUrl: string }>> {
        if (typeof HTMLImageElement === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
            return null;
        }
        let objectUrl = "";
        try {
            objectUrl = URL.createObjectURL(blob);
            const img = await new Promise<Nullable<HTMLImageElement>>((resolve) => {
                const element = new Image();
                const cleanup = () => {
                    element.onload = null;
                    element.onerror = null;
                };
                element.onload = () => {
                    cleanup();
                    resolve(element);
                };
                element.onerror = () => {
                    cleanup();
                    resolve(null);
                };
                element.src = objectUrl;
            });
            if (!img) {
                URL.revokeObjectURL(objectUrl);
                return null;
            }
            return { img, objectUrl };
        } catch {
            if (objectUrl) {
                URL.revokeObjectURL(objectUrl);
            }
            return null;
        }
    }

    /**
     * Unpacks unpremultiplied RGBA8 pixels from an `HTMLImageElement` via a single engine-owned
     * hidden WebGL context (`UNPACK_PREMULTIPLY_ALPHA_WEBGL = false`), which preserves RGB channels
     * when `alpha === 0` on WebKit/Safari. Verifies GL error state after both `texImage2D` and
     * `readPixels`, shrinks the scratch texture back to 1x1 immediately, and returns null on any
     * failure so the caller can fall back to the original `createImageBitmap` path.
     * @param image Loaded HTMLImageElement
     * @returns Decoded RGBA8 pixels, or null if WebGL unpacking is unavailable or fails
     */
    private _unpackHTMLImageElementUnpremultiplied(image: HTMLImageElement): Nullable<IDecodedPixels> {
        if (this._isDisposed || typeof document === "undefined") {
            return null;
        }
        const width = image.naturalWidth || image.width;
        const height = image.naturalHeight || image.height;
        if (!width || !height) {
            return null;
        }

        try {
            if (this._webglUnpacker?.gl.isContextLost?.()) {
                this._disposeWebGLUnpacker();
            }
        } catch {
            this._disposeWebGLUnpacker();
        }

        let unpacker = this._webglUnpacker;
        if (!unpacker) {
            let canvas: Nullable<HTMLCanvasElement> = null;
            let gl: Nullable<WebGL2RenderingContext | WebGLRenderingContext> = null;
            let tex: Nullable<WebGLTexture> = null;
            let fb: Nullable<WebGLFramebuffer> = null;
            try {
                canvas = document.createElement("canvas");
                canvas.width = 1;
                canvas.height = 1;
                const ctxOpts: WebGLContextAttributes = {
                    alpha: true,
                    premultipliedAlpha: false,
                    antialias: false,
                    depth: false,
                    stencil: false,
                    preserveDrawingBuffer: false,
                };
                try {
                    gl = canvas.getContext("webgl2", ctxOpts) as Nullable<WebGL2RenderingContext>;
                } catch {
                    gl = null;
                }
                if (!gl) {
                    gl = canvas.getContext("webgl", ctxOpts) as Nullable<WebGLRenderingContext>;
                }
                if (!gl) {
                    return null;
                }
                tex = gl.createTexture();
                fb = gl.createFramebuffer();
                if (!tex || !fb) {
                    if (tex) {
                        gl.deleteTexture(tex);
                    }
                    if (fb) {
                        gl.deleteFramebuffer(fb);
                    }
                    gl.getExtension("WEBGL_lose_context")?.loseContext();
                    return null;
                }
                const maxTextureSize = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 4096;
                gl.bindTexture(gl.TEXTURE_2D, tex);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.bindTexture(gl.TEXTURE_2D, null);
                unpacker = { canvas, gl, tex, fb, maxTextureSize };
                this._webglUnpacker = unpacker;
            } catch {
                try {
                    if (gl) {
                        if (fb) {
                            gl.deleteFramebuffer(fb);
                        }
                        if (tex) {
                            gl.deleteTexture(tex);
                        }
                        gl.getExtension("WEBGL_lose_context")?.loseContext();
                    }
                    if (canvas) {
                        canvas.width = 0;
                        canvas.height = 0;
                    }
                } catch {
                    // Ignore cleanup errors after failed WebGL setup.
                }
                return null;
            }
        }

        if (width > unpacker.maxTextureSize || height > unpacker.maxTextureSize) {
            return null;
        }

        const { gl, tex, fb } = unpacker;
        try {
            // Drain any stale GL error state (bounded to guard against persistent CONTEXT_LOST_WEBGL).
            if (typeof gl.getError === "function") {
                let err = gl.getError();
                for (let i = 0; i < 8 && err !== gl.NO_ERROR; i++) {
                    err = gl.getError();
                }
                if (err !== gl.NO_ERROR) {
                    return null;
                }
            }
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
            if (gl.UNPACK_COLORSPACE_CONVERSION_WEBGL !== undefined && gl.NONE !== undefined) {
                gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
            }
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            if (typeof gl.getError === "function" && gl.getError() !== gl.NO_ERROR) {
                return null;
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
                return null;
            }
            const pixels = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            if (typeof gl.getError === "function" && gl.getError() !== gl.NO_ERROR) {
                return null;
            }
            return { width, height, data: pixels };
        } catch {
            return null;
        } finally {
            try {
                // Shrink the scratch texture back to 1x1 so no decoded texture VRAM is retained.
                gl.bindTexture(gl.TEXTURE_2D, tex);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.bindTexture(gl.TEXTURE_2D, null);
            } catch {
                // Ignore cleanup errors if the WebGL context was lost.
            }
        }
    }

    private _disposeWebGLUnpacker(): void {
        const unpacker = this._webglUnpacker;
        if (!unpacker) {
            return;
        }
        this._webglUnpacker = null;
        try {
            const { gl, tex, fb, canvas } = unpacker;
            gl.deleteFramebuffer(fb);
            gl.deleteTexture(tex);
            gl.getExtension("WEBGL_lose_context")?.loseContext();
            canvas.width = 0;
            canvas.height = 0;
        } catch {
            // Ignore cleanup errors during engine disposal.
        }
    }

    /** @internal */
    protected override _loadTextureImage(
        input: string | ArrayBuffer | ArrayBufferView | Blob,
        onLoad: (img: HTMLImageElement | ImageBitmap) => void,
        onError: (message?: string, exception?: any) => void,
        offlineProvider: Nullable<IOfflineProvider>,
        mimeType: string = "",
        imageBitmapOptions?: ImageBitmapOptions,
        format?: Nullable<number>,
        type?: Nullable<number>
    ): void {
        const isSupportedFormat = format === undefined || format === null || format === -1 || format === Constants.TEXTUREFORMAT_RGBA;
        const isSupportedType =
            type === undefined ||
            type === null ||
            type === -1 ||
            type === Constants.TEXTURETYPE_UNSIGNED_BYTE ||
            type === Constants.TEXTURETYPE_HALF_FLOAT ||
            type === Constants.TEXTURETYPE_FLOAT;
        if (
            !this._hasUnpremultipliedImageBitmapBug ||
            // A WebGPU-only host can provide an Image shim without supporting the WebGL unpack path.
            (typeof WebGLRenderingContext === "undefined" && typeof WebGL2RenderingContext === "undefined") ||
            typeof HTMLImageElement === "undefined" ||
            typeof Blob === "undefined" ||
            !isSupportedFormat ||
            !isSupportedType ||
            (mimeType && WebGPUEngine._IsOpaqueImageMimeType(mimeType)) ||
            (imageBitmapOptions &&
                (imageBitmapOptions.premultiplyAlpha === "premultiply" ||
                    imageBitmapOptions.imageOrientation === "flipY" ||
                    imageBitmapOptions.resizeWidth !== undefined ||
                    imageBitmapOptions.resizeHeight !== undefined))
        ) {
            super._loadTextureImage(input, onLoad, onError, offlineProvider, mimeType, imageBitmapOptions, format, type);
            return;
        }

        const bitmapOpts: ImageBitmapOptions = { premultiplyAlpha: "none", colorSpaceConversion: "none", ...imageBitmapOptions };
        const fallbackToBitmap = (blob: Blob) => {
            this.createImageBitmap(blob, bitmapOpts)
                // eslint-disable-next-line github/no-then
                .then(onLoad)
                // eslint-disable-next-line github/no-then
                .catch((reason) => {
                    onError("Error while trying to load image: " + String(input), reason);
                });
        };

        const decodeBlobAsync = async (blob: Blob) => {
            let pixels: Nullable<IDecodedPixels> = null;
            try {
                if (await WebGPUEngine._BlobMayHaveZeroAlphaAsync(blob)) {
                    const loaded = await WebGPUEngine._LoadBlobIntoHTMLImageElementAsync(blob);
                    if (loaded) {
                        try {
                            if (!this._isDisposed) {
                                pixels = this._unpackHTMLImageElementUnpremultiplied(loaded.img);
                            }
                        } finally {
                            URL.revokeObjectURL(loaded.objectUrl);
                        }
                    }
                }
            } catch {
                pixels = null;
            }
            if (pixels) {
                onLoad(pixels as unknown as ImageBitmap);
                return;
            }
            // Fall back to the original createImageBitmap path when the image is opaque, CSP disallows
            // blob: URLs, WebGL context setup/unpack fails, the image exceeds MAX_TEXTURE_SIZE, or a GL error occurs.
            fallbackToBitmap(blob);
        };

        if (input instanceof Blob) {
            void decodeBlobAsync(input);
            return;
        }

        if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
            const source = input instanceof ArrayBuffer ? input : GetBlobBufferSource(input);
            void decodeBlobAsync(new Blob([source], { type: mimeType }));
            return;
        }

        const resolvedUrl = AbstractEngine._FileToolsPrepareImageUrl(input);
        AbstractEngine._FileToolsLoadFile(
            resolvedUrl,
            (data) => {
                void decodeBlobAsync(new Blob([data], { type: mimeType }));
            },
            undefined,
            offlineProvider || undefined,
            true,
            (_request, exception) => {
                onError(
                    `Error while trying to load image: ${resolvedUrl.indexOf("http") === 0 || resolvedUrl.length <= 128 ? resolvedUrl : resolvedUrl.slice(0, 128) + "..."}`,
                    exception
                );
            }
        );
    }

    private _initializeLimits(): void {
        // Init caps
        const textureFormatsTier1 = this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.TextureFormatsTier1) >= 0;
        const canCreateQuerySet = typeof this._device.createQuerySet === "function";

        this._caps = {
            maxTexturesImageUnits: this._deviceLimits.maxSampledTexturesPerShaderStage,
            maxVertexTextureImageUnits: this._deviceLimits.maxSampledTexturesPerShaderStage,
            maxCombinedTexturesImageUnits: this._deviceLimits.maxSampledTexturesPerShaderStage * 2,
            maxTextureSize: this._deviceLimits.maxTextureDimension2D,
            maxCubemapTextureSize: this._deviceLimits.maxTextureDimension2D,
            maxRenderTextureSize: this._deviceLimits.maxTextureDimension2D,
            maxVertexAttribs: this._deviceLimits.maxVertexAttributes,
            maxDrawBuffers: 8,
            maxVaryingVectors: this._deviceLimits.maxInterStageShaderVariables,
            maxFragmentUniformVectors: Math.floor(this._deviceLimits.maxUniformBufferBindingSize / 4),
            maxVertexUniformVectors: Math.floor(this._deviceLimits.maxUniformBufferBindingSize / 4),
            maxUniformBuffersPerShaderStage: this._deviceLimits.maxUniformBuffersPerShaderStage,
            shaderFloatPrecision: 23, // WGSL always uses IEEE-754 binary32 floats (which have 23 bits of significand)
            standardDerivatives: true,
            astc: (this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.TextureCompressionASTC) >= 0 ? true : undefined) as any,
            s3tc: (this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.TextureCompressionBC) >= 0 ? true : undefined) as any,
            pvrtc: null,
            etc1: null,
            etc2: (this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.TextureCompressionETC2) >= 0 ? true : undefined) as any,
            bptc: this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.TextureCompressionBC) >= 0 ? true : undefined,
            rgtc: this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.TextureCompressionBC) >= 0 ? true : undefined,
            maxAnisotropy: 16, // Most implementations support maxAnisotropy values in range between 1 and 16, inclusive. The used value of maxAnisotropy will be clamped to the maximum value that the platform supports.
            uintIndices: true,
            fragmentDepthSupported: true,
            highPrecisionShaderSupported: true,
            colorBufferFloat: true,
            blendFloat: this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.Float32Blendable) >= 0,
            supportFloatTexturesResolve: false, // See https://github.com/gpuweb/gpuweb/issues/3844
            rg11b10ufColorRenderable: this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.RG11B10UFloatRenderable) >= 0,
            textureFloat: true,
            textureFloatLinearFiltering: this._deviceEnabledExtensions.indexOf(WebGPUConstants.FeatureName.Float32Filterable) >= 0,
            textureFloatRender: true,
            textureHalfFloat: true,
            textureHalfFloatLinearFiltering: true,
            textureHalfFloatRender: true,
            textureLOD: true,
            texelFetch: true,
            drawBuffersExtension: true,
            depthTextureExtension: true,
            vertexArrayObject: false,
            instancedArrays: true,
            timerQuery: canCreateQuerySet && this._deviceEnabledExtensions.includes(WebGPUConstants.FeatureName.TimestampQuery) ? (true as any) : undefined,
            supportOcclusionQuery: canCreateQuerySet,
            canUseTimestampForTimerQuery: true,
            multiview: false,
            oculusMultiview: false,
            parallelShaderCompile: undefined,
            blendMinMax: true,
            maxMSAASamples: 4, // the spec only supports values of 1 and 4
            canUseGLInstanceID: true,
            canUseGLVertexID: true,
            supportComputeShaders: true,
            supportSRGBBuffers: true,
            supportTransformFeedbacks: false,
            textureMaxLevel: true,
            texture2DArrayMaxLayerCount: this._deviceLimits.maxTextureArrayLayers,
            disableMorphTargetTexture: false,
            textureNorm16: textureFormatsTier1,
            blendParametersPerTarget: true,
            dualSourceBlending: this._deviceEnabledExtensions.includes(WebGPUConstants.FeatureName.DualSourceBlending),
            supportReadWriteStorageTextures: typeof navigator !== "undefined" && navigator.gpu?.wgslLanguageFeatures?.has("readonly_and_readwrite_storage_textures") === true,
        };

        this._features = {
            forceBitmapOverHTMLImageElement: true,
            supportRenderAndCopyToLodForFloatTextures: true,
            supportDepthStencilTexture: true,
            supportShadowSamplers: true,
            uniformBufferHardCheckMatrix: false,
            allowTexturePrefiltering: true,
            trackUbosInFrame: true,
            checkUbosContentBeforeUpload: true,
            supportCSM: true,
            basisNeedsPOT: false,
            support3DTextures: true,
            needTypeSuffixInShaderConstants: true,
            supportMSAA: true,
            supportSSAO2: true,
            supportIBLShadows: true,
            supportMeshBlending: true,
            supportExtendedTextureFormats: true,
            supportSwitchCaseInShader: true,
            supportSyncTextureRead: false,
            needsInvertingBitmap: false,
            useUBOBindingCache: false,
            needShaderCodeInlining: true,
            needToAlwaysBindUniformBuffers: true,
            supportRenderPasses: true,
            supportSpriteInstancing: true,
            forceVertexBufferStrideAndOffsetMultiple4Bytes: true,
            _checkNonFloatVertexBuffersDontRecreatePipelineContext: true,
        };

        this._alphaState = new AlphaState(this._caps.blendParametersPerTarget);
    }

    private _initializeContextAndSwapChain(): void {
        if (!this._renderingCanvas) {
            // eslint-disable-next-line no-throw-literal
            throw "The rendering canvas has not been set!";
        }
        this._context = this._renderingCanvas.getContext("webgpu") as unknown as GPUCanvasContext;
        this._configureContext();
        this._colorFormat = this._options.swapChainFormat!;
        this._mainRenderPassWrapper.colorAttachmentGPUTextures = [new WebGPUHardwareTexture(this)];
        this._mainRenderPassWrapper.colorAttachmentGPUTextures[0]!.format = this._colorFormat;
        this._setColorFormat(this._mainRenderPassWrapper);
    }

    // Set default values as WebGL with depth and stencil attachment for the broadest Compat.
    private _initializeMainAttachments(): void {
        if (!this._bufferManager) {
            return;
        }

        this.flushFramebuffer();

        this._mainTextureExtends = {
            width: this.getRenderWidth(true),
            height: this.getRenderHeight(true),
            depthOrArrayLayers: 1,
        };

        const bufferDataUpdate = new Float32Array([this.getRenderHeight(true)]);

        this._bufferManager.setSubData(this._ubInvertY, 4, bufferDataUpdate);
        this._bufferManager.setSubData(this._ubDontInvertY, 4, bufferDataUpdate);

        let mainColorAttachments: GPURenderPassColorAttachment[];

        if (this._options.antialias) {
            const mainTextureDescriptor: GPUTextureDescriptor = {
                label: `Texture_MainColor_${this._mainTextureExtends.width}x${this._mainTextureExtends.height}_antialiasing`,
                size: this._mainTextureExtends,
                mipLevelCount: 1,
                sampleCount: this._mainPassSampleCount,
                dimension: WebGPUConstants.TextureDimension.E2d,
                format: this._options.swapChainFormat!,
                usage: WebGPUConstants.TextureUsage.RenderAttachment,
            };

            if (this._mainTexture) {
                this._textureHelper.releaseTexture(this._mainTexture);
            }
            this._mainTexture = this._device.createTexture(mainTextureDescriptor);
            mainColorAttachments = [
                {
                    view: this._mainTexture.createView({
                        label: "TextureView_MainColor_antialiasing",
                        dimension: WebGPUConstants.TextureDimension.E2d,
                        format: this._options.swapChainFormat!,
                        mipLevelCount: 1,
                        arrayLayerCount: 1,
                    }),
                    clearValue: new Color4(0, 0, 0, 1),
                    loadOp: WebGPUConstants.LoadOp.Clear,
                    storeOp: WebGPUConstants.StoreOp.Store, // don't use StoreOp.Discard, else using several cameras with different viewports or using scissors will fail because we call beginRenderPass / endPass several times for the same color attachment!
                },
            ];
        } else {
            mainColorAttachments = [
                {
                    view: undefined as any,
                    clearValue: new Color4(0, 0, 0, 1),
                    loadOp: WebGPUConstants.LoadOp.Clear,
                    storeOp: WebGPUConstants.StoreOp.Store,
                },
            ];
        }

        this._mainRenderPassWrapper.depthTextureFormat = this.isStencilEnable ? WebGPUConstants.TextureFormat.Depth24PlusStencil8 : WebGPUConstants.TextureFormat.Depth32Float;

        this._setDepthTextureFormat(this._mainRenderPassWrapper);
        this._setColorFormat(this._mainRenderPassWrapper);

        const depthTextureDescriptor: GPUTextureDescriptor = {
            label: `Texture_MainDepthStencil_${this._mainTextureExtends.width}x${this._mainTextureExtends.height}`,
            size: this._mainTextureExtends,
            mipLevelCount: 1,
            sampleCount: this._mainPassSampleCount,
            dimension: WebGPUConstants.TextureDimension.E2d,
            format: this._mainRenderPassWrapper.depthTextureFormat,
            usage: WebGPUConstants.TextureUsage.RenderAttachment,
        };

        if (this._depthTexture) {
            this._textureHelper.releaseTexture(this._depthTexture);
        }
        this._depthTexture = this._device.createTexture(depthTextureDescriptor);
        const mainDepthAttachment: GPURenderPassDepthStencilAttachment = {
            view: this._depthTexture.createView({
                label: `TextureView_MainDepthStencil_${this._mainTextureExtends.width}x${this._mainTextureExtends.height}`,
                dimension: WebGPUConstants.TextureDimension.E2d,
                format: this._depthTexture.format,
                mipLevelCount: 1,
                arrayLayerCount: 1,
            }),

            depthClearValue: this._clearDepthValue,
            depthLoadOp: WebGPUConstants.LoadOp.Clear,
            depthStoreOp: WebGPUConstants.StoreOp.Store,
            stencilClearValue: this._clearStencilValue,
            stencilLoadOp: !this.isStencilEnable ? undefined : WebGPUConstants.LoadOp.Clear,
            stencilStoreOp: !this.isStencilEnable ? undefined : WebGPUConstants.StoreOp.Store,
        };

        const frameCounter = this._internalFrameCounter++;

        this._mainRenderPassWrapper.renderPassDescriptor = {
            label: `[${this.frameId}|${frameCounter}] - MainRenderPass`,
            colorAttachments: mainColorAttachments,
            depthStencilAttachment: mainDepthAttachment,
        };

        // This is not a frame of the application, and it can come in the middle of one (registered views of different sizes): it is not counted,
        // timed or announced, and it must not end the timestamp sample of the frame
        this._timestampQuery.framesSuspended = true;
        try {
            this.beginFrame();
            this._startMainRenderPass(true, null, true, false);
            this._endCurrentRenderPass();
            this.endFrame();
        } finally {
            this._timestampQuery.framesSuspended = false;
        }
    }

    /**
     * Shared initialization across engines types.
     * @param canvas The canvas associated with this instance of the engine.
     */
    protected override _sharedInit(canvas: HTMLCanvasElement) {
        super._sharedInit(canvas);

        _CommonInit(this, canvas, this._creationOptions);
    }

    private _configureContext(): void {
        this._context.configure({
            device: this._device,
            format: this._options.swapChainFormat!,
            usage: WebGPUConstants.TextureUsage.RenderAttachment | WebGPUConstants.TextureUsage.CopySrc,
            alphaMode: this.premultipliedAlpha ? WebGPUConstants.CanvasAlphaMode.Premultiplied : WebGPUConstants.CanvasAlphaMode.Opaque,
            toneMapping: this._options.canvasToneMapping,
            colorSpace: this._options.canvasColorSpace,
        });
    }

    /**
     * Resize an image and returns the image data as an uint8array
     * @param image image to resize
     * @param bufferWidth destination buffer width
     * @param bufferHeight destination buffer height
     * @returns an uint8array containing RGBA values of bufferWidth * bufferHeight size
     */
    public override resizeImageBitmap(image: HTMLImageElement | ImageBitmap, bufferWidth: number, bufferHeight: number): Uint8Array {
        return ResizeImageBitmap(this, image, bufferWidth, bufferHeight);
    }

    /**
     * Engine abstraction for loading and creating an image bitmap from a given source string.
     * @param imageSource source to load the image from.
     * @param options An object that sets options for the image's extraction.
     * @returns ImageBitmap
     */
    // eslint-disable-next-line @typescript-eslint/naming-convention
    public override async _createImageBitmapFromSource(imageSource: string, options?: ImageBitmapOptions): Promise<ImageBitmap> {
        return await CreateImageBitmapFromSource(this, imageSource, options);
    }

    /**
     * Toggle full screen mode
     * @param requestPointerLock defines if a pointer lock should be requested from the user
     */
    public override switchFullscreen(requestPointerLock: boolean): void {
        if (this.isFullscreen) {
            this.exitFullscreen();
        } else {
            this.enterFullscreen(requestPointerLock);
        }
    }

    /**
     * Enters full screen mode
     * @param requestPointerLock defines if a pointer lock should be requested from the user
     */
    public override enterFullscreen(requestPointerLock: boolean): void {
        if (!this.isFullscreen) {
            this._pointerLockRequested = requestPointerLock;
            if (this._renderingCanvas) {
                RequestFullscreen(this._renderingCanvas);
            }
        }
    }

    /**
     * Exits full screen mode
     */
    public override exitFullscreen(): void {
        if (this.isFullscreen) {
            ExitFullscreen();
        }
    }

    /**
     * Enters Pointerlock mode
     */
    public enterPointerlock(): void {
        if (this._renderingCanvas) {
            RequestPointerlock(this._renderingCanvas);
        }
    }

    /**
     * Exits Pointerlock mode
     */
    public exitPointerlock(): void {
        ExitPointerlock();
    }

    protected override _rebuildBuffers(): void {
        // Index / Vertex (WebGPUEngine does not extend Engine, so it must do what Engine._rebuildBuffers does)
        for (const scene of this.scenes) {
            scene.resetCachedMaterial();
            scene._rebuildGeometries();
        }

        for (const scene of this._virtualScenes) {
            scene.resetCachedMaterial();
            scene._rebuildGeometries();
        }

        super._rebuildBuffers();

        for (const storageBuffer of this._storageBuffers) {
            // The buffer can already be rebuilt by the call to _rebuildGeometries(), which recreates the storage buffers for the ComputeShaderParticleSystem
            if ((storageBuffer.getBuffer() as WebGPUDataBuffer).engineId !== this.uniqueId) {
                storageBuffer._rebuild();
            }
        }
    }

    protected override _restoreEngineAfterContextLost(initEngine: () => void | Promise<void>) {
        WebGPUCacheRenderPipelineTree.ResetCache();
        WebGPUCacheBindGroups.ResetCache();
        this._forgetPendingPipelines();

        // Clear the draw wrappers and material contexts
        const cleanScenes = (scenes: Scene[]) => {
            for (const scene of scenes) {
                for (const mesh of scene.meshes) {
                    const subMeshes = mesh.subMeshes;
                    if (!subMeshes) {
                        continue;
                    }
                    for (const subMesh of subMeshes) {
                        subMesh._drawWrappers = [];
                    }
                }

                for (const material of scene.materials) {
                    material._materialContext?.reset();
                }
            }
        };

        cleanScenes(this.scenes);
        cleanScenes(this._virtualScenes);

        // The leftOver uniform buffers are removed from the list because they will be recreated when we rebuild the effects
        const uboList: UniformBuffer[] = [];
        for (const uniformBuffer of this._uniformBuffers) {
            if (uniformBuffer.name.indexOf("leftOver") < 0) {
                uboList.push(uniformBuffer);
            }
        }
        this._uniformBuffers = uboList;

        if (this._depthCullingState.depthFunc === null) {
            this._depthCullingState.depthFunc = Constants.LEQUAL;
        }

        super._restoreEngineAfterContextLost(initEngine);
    }

    /**
     * Force a specific size of the canvas
     * @param width defines the new canvas' width
     * @param height defines the new canvas' height
     * @param forceSetSize true to force setting the sizes of the underlying canvas
     * @returns true if the size was changed
     */
    public override setSize(width: number, height: number, forceSetSize = false): boolean {
        if (!super.setSize(width, height, forceSetSize)) {
            return false;
        }

        this._initializeMainAttachments();

        if (this.snapshotRendering) {
            // reset snapshot rendering so that the next frame will record a new list of bundles
            this.snapshotRenderingReset();
        }

        return true;
    }

    private _shaderProcessorWGSL: Nullable<IShaderProcessor>;

    /**
     * @internal
     */
    public override _getShaderProcessor(shaderLanguage: ShaderLanguage): Nullable<IShaderProcessor> {
        if (shaderLanguage === ShaderLanguage.WGSL) {
            return this._shaderProcessorWGSL;
        }
        return this._shaderProcessor;
    }

    /**
     * @internal
     */
    public _getShaderProcessingContext(shaderLanguage: ShaderLanguage, pureMode: boolean): Nullable<_IShaderProcessingContext> {
        return new WebGPUShaderProcessingContext(shaderLanguage, pureMode);
    }

    /** @internal */
    public override _getCurrentRenderPass(): GPURenderPassEncoder {
        if (this._lazyClearArmed) {
            // the render pass of the bound target is needed: it starts with the recorded clear
            this._flushLazyClear();
        }

        let depthFunction: Nullable<number> | undefined;

        if (
            this.compatibilityMode &&
            this._currentRenderPass &&
            !this._occlusionQueryActive &&
            !this._snapshotRendering.play &&
            this._occlusionQuery?.hasQueries &&
            this._getCurrentRenderPassWrapper().renderPassDescriptor?.occlusionQuerySet !== this._occlusionQuery.querySet
        ) {
            depthFunction = this._depthCullingState.depthFunc;
            this._snapshotRendering.handleRenderPassRestart();
            this._endCurrentRenderPass();
        }

        if (!this._currentRenderPass && this._lazyClearPending) {
            // A render pass is about to start for the current render target, which may not be the bound one (the unbind callback
            // of a render target runs with none): it starts with the clear recorded for it
            this._flushLazyClearOfCurrentRenderTarget();
        }

        if (this._currentRenderTarget && !this._currentRenderPass) {
            // delayed creation of the render target pass, but we now need to create it as we are requested the render pass
            this._startRenderTargetRenderPass(this._currentRenderTarget, false, null, false, false);
        } else if (!this._currentRenderPass) {
            this._startMainRenderPass(false);
        }

        if (depthFunction !== undefined) {
            this._depthCullingState.depthFunc = depthFunction;
        }

        return this._currentRenderPass!;
    }

    /** @internal */
    public _getCurrentRenderPassWrapper() {
        return this._currentRenderTarget ? this._rttRenderPassWrapper : this._mainRenderPassWrapper;
    }

    /** @internal */
    public override _flushRenderPassCommands(): void {
        this._renderPassCommandBatching?.batcher.flush();
    }

    //------------------------------------------------------------------------------
    //                          Static Pipeline WebGPU States
    //------------------------------------------------------------------------------

    /** @internal */
    public applyStates() {
        this._stencilStateComposer.apply();
        this._cacheRenderPipeline.setAlphaBlendEnabled(this._alphaState._alphaBlend, this._alphaState._numTargetEnabled);
    }

    /**
     * Force the entire cache to be cleared
     * You should not have to use this function unless your engine needs to share the WebGPU context with another engine
     * @param bruteForce defines a boolean to force clearing ALL caches (including stencil, detoh and alpha states)
     */
    public wipeCaches(bruteForce?: boolean): void {
        if (this.preventCacheWipeBetweenFrames && !bruteForce) {
            return;
        }

        //this._currentEffect = null; // can't reset _currentEffect, else some crashes can occur (for eg in ProceduralTexture which calls bindFrameBuffer (which calls wipeCaches) after having called enableEffect and before drawing into the texture)
        // _forceEnableEffect = true assumes the role of _currentEffect = null
        this._forceEnableEffect = true;
        this._currentVertexBuffers = {};
        this._currentIndexBuffer = null;
        this._currentOverrideVertexBuffers = null;
        this._cacheRenderPipeline.setBuffers(null, null, null);

        if (bruteForce) {
            this._stencilStateComposer.reset();

            this._depthCullingState.reset();
            this._depthCullingState.depthFunc = Constants.LEQUAL;

            this._alphaState.reset();
            this._resetAlphaMode();
            this._cacheRenderPipeline.setAlphaBlendFactors(this._alphaState._blendFunctionParameters, this._alphaState._blendEquationParameters);
            this._cacheRenderPipeline.setAlphaBlendEnabled(this._alphaState._alphaBlend, this._alphaState._numTargetEnabled);

            this.setColorWrite(true);
        }

        this._cachedVertexBuffers = null;
        this._cachedIndexBuffer = null;
        this._cachedEffectForVertexBuffers = null;
    }

    /**
     * Enable or disable color writing
     * @param enable defines the state to set
     */
    public override setColorWrite(enable: boolean): void {
        this._colorWriteLocal = enable;
        this._cacheRenderPipeline.setWriteMask(enable ? 0xf : 0);
    }

    /**
     * Gets a boolean indicating if color writing is enabled
     * @returns the current color writing state
     */
    public override getColorWrite(): boolean {
        return this._colorWriteLocal;
    }

    //------------------------------------------------------------------------------
    //                              Dynamic WebGPU States
    //------------------------------------------------------------------------------

    // index 0 is for main render pass, 1 for RTT render pass
    private _viewportsCurrent: { x: number; y: number; w: number; h: number } = { x: 0, y: 0, w: 0, h: 0 };

    private _mustUpdateViewport(): boolean {
        const x = this._viewportCached.x,
            y = this._viewportCached.y,
            w = this._viewportCached.z,
            h = this._viewportCached.w;

        const update = this._viewportsCurrent.x !== x || this._viewportsCurrent.y !== y || this._viewportsCurrent.w !== w || this._viewportsCurrent.h !== h;

        if (update) {
            this._viewportsCurrent.x = this._viewportCached.x;
            this._viewportsCurrent.y = this._viewportCached.y;
            this._viewportsCurrent.w = this._viewportCached.z;
            this._viewportsCurrent.h = this._viewportCached.w;
        }

        return update;
    }

    private _applyViewport(bundleList: Nullable<WebGPUBundleList>): void {
        const x = Math.floor(this._viewportCached.x);
        const w = Math.floor(this._viewportCached.z);
        const h = Math.floor(this._viewportCached.w);

        let y = Math.floor(this._viewportCached.y);

        if (!this._currentRenderTarget) {
            y = this.getRenderHeight(true) - y - h;
        }

        if (bundleList) {
            bundleList.addItem(new WebGPURenderItemViewport(x, y, w, h));
        } else {
            this._flushRenderPassCommands();
            this._getCurrentRenderPass().setViewport(x, y, w, h, 0, 1);
        }
    }

    /**
     * @internal
     * The position builtin starts at the top of the framebuffer: the viewport is flipped vertically on the canvas (see _applyViewport)
     */
    protected override _getViewportFragmentY(y: number, height: number): number {
        return this._currentRenderTarget ? y : this.getRenderHeight(true) - y - height;
    }

    /**
     * @internal
     */
    public _viewport(x: number, y: number, width: number, height: number): void {
        this._viewportCached.x = x;
        this._viewportCached.y = y;
        this._viewportCached.z = width;
        this._viewportCached.w = height;
    }

    private _scissorsCurrent: { x: number; y: number; w: number; h: number } = { x: 0, y: 0, w: 0, h: 0 };
    // Whether the last scissor command the draws of the open render pass follow set the rectangle of _scissorsCurrent: a render pass
    // starts on its whole attachment. The draws follow the commands of the bundle list they are added to, or else those of the pass.
    private _scissorsCurrentEnabled = false;
    // Where that command was encoded: in the render pass (1) or in the bundle list (2), which the pass runs when it ends; 0 while the
    // open render pass has none. When the draws go from one to the other in a render pass (a snapshot starts or stops being recorded,
    // the compatibility mode changes), they do not know what the scissor is where they are now encoded: their first one sets it.
    private _scissorsCurrentStream = 0;
    // Whether the last scissor command encoded in the open render pass set a rectangle, and whether draws were added to the bundle
    // list before it had any scissor command: they rely on the whole attachment the pass starts on, which the pass may not be on any
    // more when it runs the list (see _endCurrentRenderPass)
    private _renderPassScissorClipped = false;
    private _bundleListOnWholeAttachment = false;
    protected _scissorCached = { x: 0, y: 0, z: 0, w: 0 };
    // Only enableScissor() and disableScissor() set it: no rectangle stands for a disabled scissor, be it empty or invalid.
    private _scissorEnabled = false;
    // The extent of the attachments of the open render pass, which a disabled scissor covers, and whether it is the render pass of the
    // canvas. The current render target does not tell: unBindFramebuffer() sets it to null for its callback while the render pass of
    // the target is open, and the canvas can change size while its render pass is open.
    private _renderPassWidth = 0;
    private _renderPassHeight = 0;
    private _renderPassIsMain = false;

    private _mustUpdateScissor(inBundleList: boolean): boolean {
        const stream = this._scissorsCurrentStream;
        if (stream && stream !== (inBundleList ? 2 : 1)) {
            return true;
        }

        if (!this._scissorEnabled) {
            return this._scissorsCurrentEnabled;
        }

        const cached = this._scissorCached;
        const current = this._scissorsCurrent;

        return !this._scissorsCurrentEnabled || current.x !== cached.x || current.y !== cached.y || current.w !== cached.z || current.h !== cached.w;
    }

    // The top of a scissor rectangle in the open render pass. The rectangle is given from the bottom of the canvas, and from the top of
    // a render target, which is drawn Y-flipped (see _draw).
    private _getScissorTop(y: number, height: number): number {
        return this._renderPassIsMain ? this._renderPassHeight - height - y : y;
    }

    // Sets the scissor for the draws that follow, where they are encoded: in the bundle list given, or else in the open render pass
    private _applyScissor(bundleList: Nullable<WebGPUBundleList>): void {
        let renderPass: Nullable<GPURenderPassEncoder> = null;
        if (!bundleList) {
            this._flushRenderPassCommands();
            // before the extent of the render pass is read: this starts the pass if none is open
            renderPass = this._getCurrentRenderPass();
        }

        const enabled = this._scissorEnabled;
        const cached = this._scissorCached;
        // WebGPU has no command that disables the scissor: the whole attachment is set again, not the viewport
        let x = 0,
            y = 0,
            width = this._renderPassWidth,
            height = this._renderPassHeight;
        if (enabled) {
            x = cached.x;
            width = cached.z;
            height = cached.w;
            y = this._getScissorTop(cached.y, height);
        }

        if (renderPass) {
            renderPass.setScissorRect(x, y, width, height);
            this._renderPassScissorClipped = enabled;
        } else {
            bundleList!.addItem(new WebGPURenderItemScissor(x, y, width, height));
        }

        this._scissorsCurrentEnabled = enabled;
        this._scissorsCurrentStream = renderPass ? 1 : 2;
        if (enabled) {
            const current = this._scissorsCurrent;
            current.x = cached.x;
            current.y = cached.y;
            current.w = cached.z;
            current.h = cached.w;
        }
    }

    // Whether a clear has no pixel to clear: the scissor is enabled on a rectangle without any pixel, which the attachments of the
    // render pass contain. WebGPU rejects a rectangle they do not contain, or with a negative size, empty or not: the clear is issued
    // with it, for WebGPU to report it. The rectangle is the one WebGPU gets: the integer part of each coordinate of the command.
    private _clearIsEmpty(): boolean {
        if (!this._scissorEnabled) {
            return false;
        }

        const cached = this._scissorCached;
        const x = ToGPUIntegerCoordinate(cached.x);
        const width = ToGPUIntegerCoordinate(cached.z);
        const height = ToGPUIntegerCoordinate(cached.w);
        if ((width !== 0 && height !== 0) || x < 0 || width < 0 || height < 0) {
            return false;
        }

        if (!this._currentRenderPass) {
            // the extent of the render pass the clear would start
            if (this._currentRenderTarget) {
                this._setRenderTargetPassExtent(this._currentRenderTarget as WebGPURenderTargetWrapper);
            } else {
                this._setMainPassExtent();
            }
        }

        // the top of the command: from the bottom of the canvas, or from the top of a render target
        const y = ToGPUIntegerCoordinate(this._getScissorTop(cached.y, cached.w));
        return y >= 0 && x + width <= this._renderPassWidth && y + height <= this._renderPassHeight;
    }

    // Keeps the extent of the attachments of the render pass of the canvas: the size the main attachments were created with (the canvas
    // can have another one before the engine is resized)
    private _setMainPassExtent(): void {
        this._renderPassWidth = this._mainTextureExtends.width;
        this._renderPassHeight = this._mainTextureExtends.height;
        this._renderPassIsMain = true;
    }

    // Keeps the extent of the attachments of the render pass of a render target: the one of the mip level bound (see bindFramebuffer)
    // of the texture the pass renders to. It is not always the size of the wrapper, which can be created on an existing texture
    // (the colorAttachment option). Without a color texture, the extent is the one of the depth texture.
    private _setRenderTargetPassExtent(rtWrapper: WebGPURenderTargetWrapper): void {
        let gpuTexture: Nullable<GPUTexture> | undefined;
        let mipLevel = this._rttRenderPassWrapper.colorAttachmentViewDescriptor?.baseMipLevel ?? 0;

        if (rtWrapper._attachments && rtWrapper.isMulti) {
            // the attachments of a render pass all have the same extent
            const textures = rtWrapper.textures!;
            for (let i = 0; i < textures.length && !gpuTexture; ++i) {
                gpuTexture = (textures[i]?._hardwareTexture as Nullable<WebGPUHardwareTexture>)?.underlyingResource;
            }
        } else {
            gpuTexture = (rtWrapper.texture?._hardwareTexture as Nullable<WebGPUHardwareTexture>)?.underlyingResource;
        }

        if (!gpuTexture) {
            gpuTexture = (rtWrapper._depthStencilTexture?._hardwareTexture as Nullable<WebGPUHardwareTexture>)?.underlyingResource;
            mipLevel = this._rttRenderPassWrapper.depthAttachmentViewDescriptor?.baseMipLevel ?? 0;
        }

        this._renderPassWidth = Math.max(1, (gpuTexture ? gpuTexture.width : rtWrapper.width) >> mipLevel);
        this._renderPassHeight = Math.max(1, (gpuTexture ? gpuTexture.height : rtWrapper.height) >> mipLevel);
        this._renderPassIsMain = false;
    }

    /**
     * Enable scissor test on a specific rectangle
     * @param x defines left coordinate of the rectangle
     * @param y defines top coordinate of the rectangle
     * @param width defines width of the rectangle
     * @param height defines height of the rectangle
     */
    public override enableScissor(x: number, y: number, width: number, height: number): void {
        this._scissorCached.x = x;
        this._scissorCached.y = y;
        this._scissorCached.z = width;
        this._scissorCached.w = height;
        this._scissorEnabled = true;
    }

    /**
     * Disable previously set scissor test rectangle
     */
    public override disableScissor() {
        this._scissorCached.x = this._scissorCached.y = this._scissorCached.z = this._scissorCached.w = 0;
        this._scissorEnabled = false;
    }

    private _stencilRefsCurrent = -1;

    private _mustUpdateStencilRef(): boolean {
        const update = this._stencilStateComposer.funcRef !== this._stencilRefsCurrent;
        if (update) {
            this._stencilRefsCurrent = this._stencilStateComposer.funcRef;
        }
        return update;
    }

    private _applyStencilRef(bundleList: Nullable<WebGPUBundleList>): void {
        if (bundleList) {
            bundleList.addItem(new WebGPURenderItemStencilRef(this._stencilStateComposer.funcRef ?? 0));
        } else {
            this._flushRenderPassCommands();
            this._getCurrentRenderPass().setStencilReference(this._stencilStateComposer.funcRef ?? 0);
        }
    }

    private _blendColorsCurrent: Array<Nullable<number>> = [null, null, null, null];

    private _mustUpdateBlendColor(): boolean {
        const colorBlend = this._alphaState._blendConstants;

        const update =
            colorBlend[0] !== this._blendColorsCurrent[0] ||
            colorBlend[1] !== this._blendColorsCurrent[1] ||
            colorBlend[2] !== this._blendColorsCurrent[2] ||
            colorBlend[3] !== this._blendColorsCurrent[3];

        if (update) {
            this._blendColorsCurrent[0] = colorBlend[0];
            this._blendColorsCurrent[1] = colorBlend[1];
            this._blendColorsCurrent[2] = colorBlend[2];
            this._blendColorsCurrent[3] = colorBlend[3];
        }

        return update;
    }

    private _applyBlendColor(bundleList: Nullable<WebGPUBundleList>): void {
        if (bundleList) {
            bundleList.addItem(new WebGPURenderItemBlendColor(this._alphaState._blendConstants.slice()));
        } else {
            this._flushRenderPassCommands();
            this._getCurrentRenderPass().setBlendConstant(this._alphaState._blendConstants as GPUColor);
        }
    }

    private _resetRenderPassStates() {
        this._viewportsCurrent.x = this._viewportsCurrent.y = this._viewportsCurrent.w = this._viewportsCurrent.h = 0;
        this._scissorsCurrentEnabled = false;
        this._scissorsCurrentStream = 0;
        this._renderPassScissorClipped = false;
        this._bundleListOnWholeAttachment = false;
        this._stencilRefsCurrent = -1;
        this._blendColorsCurrent[0] = this._blendColorsCurrent[1] = this._blendColorsCurrent[2] = this._blendColorsCurrent[3] = null;
    }

    /**
     * Clear the current render buffer or the current render target (if any is set up)
     * @param color defines the color to use
     * @param backBuffer defines if the back buffer must be cleared
     * @param depth defines if the depth buffer must be cleared
     * @param stencil defines if the stencil buffer must be cleared
     * @param stencilClearValue defines the value to use to clear the stencil buffer (default is 0)
     */
    public clear(color: Nullable<IColor4Like>, backBuffer: boolean, depth: boolean, stencil: boolean = false, stencilClearValue = 0): void {
        // Some PGs are using color3...
        if (color && color.a === undefined) {
            color.a = 1;
        }

        if (this._clearIsEmpty()) {
            // no pixel to clear: no render pass is started, and no clear is drawn (no pipeline draws one in an integer attachment)
            return;
        }
        if (this._deferClears && this._deferClear(color, backBuffer, depth, stencil, stencilClearValue)) {
            return;
        }
        if (this._lazyClearPending) {
            // the clear below is of the current render target, whatever the render pass in progress
            this._flushLazyClearOfCurrentRenderTarget();
        }

        if (stencil) {
            this._clearStencilValue = stencilClearValue;
        }

        const hasScissor = this._scissorEnabled;

        if (backBuffer && color && hasScissor && this._currentRenderTarget) {
            const textures = this._currentRenderTarget.textures;
            const attachments = this._mrtAttachments;
            if (textures) {
                for (let index = 0; index < textures.length; index++) {
                    if ((!attachments || attachments[index] !== 0) && IsIntegerTextureFormat(textures[index].format)) {
                        throw new Error("WebGPUEngine.clear: scissored clears of integer color attachments are not supported");
                    }
                }
            }
        }

        // We need to recreate the render pass so that the new parameters for clear color / depth / stencil are taken into account
        if (this._currentRenderTarget) {
            if (hasScissor) {
                if (!this._currentRenderPass) {
                    this._startRenderTargetRenderPass(this._currentRenderTarget, false, backBuffer ? color : null, depth, stencil);
                }
                this._clearInScissor(backBuffer ? color : null, depth, stencil);
            } else {
                if (this._currentRenderPass) {
                    this._endCurrentRenderPass();
                }
                this._startRenderTargetRenderPass(this._currentRenderTarget, true, backBuffer ? color : null, depth, stencil);
            }
        } else {
            if (!this._currentRenderPass || !hasScissor) {
                this._startMainRenderPass(!hasScissor, backBuffer ? color : null, depth, stencil);
            }
            if (hasScissor) {
                this._clearInScissor(backBuffer ? color : null, depth, stencil);
            }
        }
    }

    // The material context and the pipeline context of the last draw found not to sample the target of the recorded clear, and the
    // update id of the material context then (see _getRenderPassForDraw)
    private _lazyClearCheckedMaterialContext: Nullable<WebGPUMaterialContext> = null;
    private _lazyClearCheckedPipelineContext: Nullable<WebGPUPipelineContext> = null;
    private _lazyClearCheckedUpdateId = -1;

    /**
     * Gets the render pass a draw is encoded in. While a clear is recorded for another target than the bound one, the clear is issued
     * first if the draw samples one of its attachments: a material context keeps its textures from one draw to the next, without
     * the engine setting them again.
     * @returns the render pass
     */
    private _getRenderPassForDraw(): GPURenderPassEncoder {
        if (this._lazyClearTarget && !this._lazyClearArmed && this._currentEffect) {
            const materialContext = this._currentMaterialContext;
            const pipelineContext = this._currentEffect._pipelineContext as WebGPUPipelineContext;
            if (
                materialContext !== this._lazyClearCheckedMaterialContext ||
                pipelineContext !== this._lazyClearCheckedPipelineContext ||
                materialContext.updateId !== this._lazyClearCheckedUpdateId
            ) {
                const textureNames = pipelineContext.shaderProcessingContext.textureNames;
                const textures = materialContext.textures;
                for (let i = 0; i < textureNames.length && this._lazyClearPending; i++) {
                    const texture = textures[textureNames[i]]?.texture;
                    if (texture) {
                        this._flushLazyClearOfTexture(texture as InternalTexture);
                    }
                }
                this._lazyClearCheckedMaterialContext = materialContext;
                this._lazyClearCheckedPipelineContext = pipelineContext;
                this._lazyClearCheckedUpdateId = materialContext.updateId;
            }
        }
        return this._getCurrentRenderPass();
    }

    // The views the target of the recorded clear (see lazyClear) is bound with
    private _lazyClearColorViewDescriptor: Nullable<GPUTextureViewDescriptor> = null;
    private _lazyClearDepthViewDescriptor: Nullable<GPUTextureViewDescriptor> = null;
    private _lazyClearColorDepthSlice: number | undefined = undefined;
    private _lazyClearBoundFaceIndex = 0;
    private _lazyClearBoundLayer = 0;
    // The flags of the target of the recorded clear that its render pass is started with (its load and store operations, its resolve):
    // a hook may change them before the clear is issued
    private _lazyClearDepthReadOnly = false;
    private _lazyClearStencilReadOnly = false;
    private _lazyClearResolveMSAAColors = true;
    private _lazyClearDisableAutomaticMSAAResolve = false;
    // Whether the render pass a clear issued at once would have started has ended since the clear was recorded
    private _lazyClearRenderPassEnded = false;

    public override _canDeferClear(): boolean {
        // A clear with a scissor is drawn in the render pass. Snapshot rendering records the render passes as they are started.
        // A render pass with an open occlusion query cannot end, as issuing the clear for a draw that samples its target would do.
        const snapshotRendering = this._snapshotRendering;
        if (snapshotRendering.enabled || snapshotRendering.record || snapshotRendering.play || this._scissorEnabled || this._lazyClearQueryOpen) {
            return false;
        }
        const renderTarget = this._currentRenderTarget;
        if (!renderTarget) {
            return true;
        }
        // What unbinding the target reads: its mipmaps are generated, its multisampled depth is resolved
        return (
            !renderTarget.isMulti && !renderTarget.texture?.generateMipMaps && !(renderTarget.samples > 1 && renderTarget.resolveMSAADepth && !!renderTarget._depthStencilTexture)
        );
    }

    public override _lazyClearCaptureState(): void {
        this._lazyClearCheckedMaterialContext = null;
        const wrapper = this._rttRenderPassWrapper;
        this._lazyClearColorViewDescriptor = wrapper.colorAttachmentViewDescriptor;
        this._lazyClearDepthViewDescriptor = wrapper.depthAttachmentViewDescriptor;
        this._lazyClearColorDepthSlice = wrapper.colorAttachmentDepthSlice;
        this._lazyClearBoundFaceIndex = wrapper.boundFaceIndex ?? 0;
        this._lazyClearBoundLayer = wrapper.boundLayer ?? 0;
        const renderTarget = this._currentRenderTarget;
        if (renderTarget) {
            this._lazyClearDepthReadOnly = renderTarget.depthReadOnly;
            this._lazyClearStencilReadOnly = renderTarget.stencilReadOnly;
            this._lazyClearResolveMSAAColors = renderTarget.resolveMSAAColors;
            this._lazyClearDisableAutomaticMSAAResolve = renderTarget.disableAutomaticMSAAResolve;
        }
    }

    /**
     * Starts the render pass of the target of the recorded clear with the clear, and with the flags the target had when the clear was
     * recorded: the render pass of a clear issued at once was started with them (a render pass reads them when it starts)
     * @param target the target of the recorded clear
     * @param color the clear color (null: the color is not cleared)
     * @param depth whether the depth is cleared
     * @param stencil whether the stencil is cleared
     */
    private _startLazyClearRenderTargetRenderPass(target: RenderTargetWrapper, color: Nullable<IColor4Like>, depth: boolean, stencil: boolean): void {
        const depthReadOnly = target.depthReadOnly;
        const stencilReadOnly = target.stencilReadOnly;
        const resolveMSAAColors = target.resolveMSAAColors;
        const disableAutomaticMSAAResolve = target.disableAutomaticMSAAResolve;
        target.depthReadOnly = this._lazyClearDepthReadOnly;
        target.stencilReadOnly = this._lazyClearStencilReadOnly;
        target.resolveMSAAColors = this._lazyClearResolveMSAAColors;
        target.disableAutomaticMSAAResolve = this._lazyClearDisableAutomaticMSAAResolve;

        this._startRenderTargetRenderPass(target, true, color, depth, stencil);

        target.depthReadOnly = depthReadOnly;
        target.stencilReadOnly = stencilReadOnly;
        target.resolveMSAAColors = resolveMSAAColors;
        target.disableAutomaticMSAAResolve = disableAutomaticMSAAResolve;
    }

    public override _canMergeLazyClear(): boolean {
        // a clear issued at once starts a render pass with the flags of its target: two clears merged into one start one
        return this._lazyClearFlagsUnchanged(this._currentRenderTarget);
    }

    /**
     * Whether the flags a render pass of the target of the recorded clear is started with are the ones it had when the clear was recorded
     * @param target the target of the recorded clear (null: the canvas, whose render pass has none)
     * @returns true if they are
     */
    private _lazyClearFlagsUnchanged(target: Nullable<RenderTargetWrapper>): boolean {
        return (
            !target ||
            (target.depthReadOnly === this._lazyClearDepthReadOnly &&
                target.stencilReadOnly === this._lazyClearStencilReadOnly &&
                target.resolveMSAAColors === this._lazyClearResolveMSAAColors &&
                target.disableAutomaticMSAAResolve === this._lazyClearDisableAutomaticMSAAResolve)
        );
    }

    public override _lazyClearRecorded(_depth: boolean, stencil: boolean): void {
        // What starting the render pass of the clear does to the state of the engine
        this._lazyClearRenderPassEnded = false;
        if (stencil) {
            this._clearStencilValue = this._lazyClearStencilValue;
        }
        if (this.useReverseDepthBuffer) {
            this.setDepthFunctionToGreaterOrEqual();
        }
        const renderTarget = this._currentRenderTarget;
        if (renderTarget) {
            const gpuDepthStencilWrapper = renderTarget._depthStencilTexture?._hardwareTexture as Nullable<WebGPUHardwareTexture>;
            if (!gpuDepthStencilWrapper || !WebGPUTextureHelper.HasStencilAspect(gpuDepthStencilWrapper.format)) {
                this._stencilStateComposer.enabled = false;
            }
        } else if (!this._isStencilEnable) {
            this._stencilStateComposer.enabled = false;
        }
    }

    /**
     * Updates whether the target of the recorded clear is the current render target
     */
    private _updateLazyClearArmed(): void {
        if (this._lazyClearPending) {
            const target = this._lazyClearTarget;
            this._lazyClearArmed = target === this._currentRenderTarget && (!target || this._lazyClearSubTarget === this._currentSubTarget);
        }
    }

    /**
     * Issues the recorded clear if its target is the current render target: for what clears, reads or starts a render pass for the
     * current render target, which is not the bound one while the unbind callback of a render target runs (it runs with none)
     */
    private _flushLazyClearOfCurrentRenderTarget(): void {
        this._updateLazyClearArmed();
        if (this._lazyClearArmed) {
            this._flushLazyClear();
        }
    }

    public override _issueLazyClear(
        target: Nullable<RenderTargetWrapper>,
        bound: boolean,
        color: Nullable<IColor4Like>,
        depth: boolean,
        stencil: boolean,
        stencilClearValue: number
    ): void {
        // The render pass of the target starts with the clear, as it would have when the clear was recorded: the state that
        // starting a render pass sets was set then, and is left as it is now
        const depthFunc = this._depthCullingState.depthFunc;
        const stencilEnabled = this._stencilStateComposer.enabled;
        const clearStencilValue = this._clearStencilValue;
        if (stencil) {
            this._clearStencilValue = stencilClearValue;
        }

        // The render pass a clear issued at once starts is the one the draws that follow go into, until a render pass ends: they
        // are drawn with the flags it started with. Once it would have ended, the draws go into a render pass started with the
        // flags of now: if they changed since, the clear gets a render pass of its own, with the flags it was recorded with.
        if (bound && (!this._lazyClearRenderPassEnded || this._lazyClearFlagsUnchanged(target))) {
            if (target) {
                this._startLazyClearRenderTargetRenderPass(target, color, depth, stencil);
            } else {
                this._startMainRenderPass(true, color, depth, stencil);
            }
        } else {
            // Another target is the current one, or the flags of the target changed (see above). Its render pass, if any, ends here:
            // the next draw into it starts a pass that loads what this one stored. The clear gets a render pass of its own, as it had
            // before anything read or wrote its target.
            this._endCurrentRenderPass();

            const currentRenderTarget = this._currentRenderTarget;
            const wrapper = this._rttRenderPassWrapper;
            const renderPassDescriptor = wrapper.renderPassDescriptor;
            this._currentRenderTarget = target;
            if (target) {
                const colorViewDescriptor = wrapper.colorAttachmentViewDescriptor;
                const depthViewDescriptor = wrapper.depthAttachmentViewDescriptor;
                const colorDepthSlice = wrapper.colorAttachmentDepthSlice;
                const boundFaceIndex = wrapper.boundFaceIndex;
                const boundLayer = wrapper.boundLayer;
                wrapper.colorAttachmentViewDescriptor = this._lazyClearColorViewDescriptor;
                wrapper.depthAttachmentViewDescriptor = this._lazyClearDepthViewDescriptor;
                wrapper.colorAttachmentDepthSlice = this._lazyClearColorDepthSlice;
                wrapper.boundFaceIndex = this._lazyClearBoundFaceIndex;
                wrapper.boundLayer = this._lazyClearBoundLayer;

                this._startLazyClearRenderTargetRenderPass(target, color, depth, stencil);
                this._endCurrentRenderPass();

                wrapper.colorAttachmentViewDescriptor = colorViewDescriptor;
                wrapper.depthAttachmentViewDescriptor = depthViewDescriptor;
                wrapper.colorAttachmentDepthSlice = colorDepthSlice;
                wrapper.boundFaceIndex = boundFaceIndex;
                wrapper.boundLayer = boundLayer;
            } else {
                this._startMainRenderPass(true, color, depth, stencil);
                this._endCurrentRenderPass();

                if (currentRenderTarget) {
                    // the main render pass set its formats
                    this._setDepthTextureFormat(wrapper);
                    this._setColorFormat(wrapper);
                }
            }
            wrapper.renderPassDescriptor = renderPassDescriptor;
            this._currentRenderTarget = currentRenderTarget;
        }

        this._lazyClearColorViewDescriptor = null;
        this._lazyClearDepthViewDescriptor = null;
        this._depthCullingState.depthFunc = depthFunc;
        this._stencilStateComposer.enabled = stencilEnabled;
        this._clearStencilValue = clearStencilValue;
    }

    // Draws a clear in the open render pass, in the rectangle of the scissor
    private _clearInScissor(clearColor: Nullable<IColor4Like>, clearDepth: boolean, clearStencil: boolean): void {
        if (this.compatibilityMode && (this._snapshotRendering.record || this._snapshotRendering.play)) {
            const cached = this._scissorCached;
            this._clearInScissorNow(cached.x, cached.y, cached.z, cached.w, clearColor, clearDepth, clearStencil);
        } else {
            // the clear is encoded where the draws are, in the bundle list or in the render pass: they follow the same scissor commands
            this._applyScissor(!this.compatibilityMode ? this._bundleList : null);
            this._clearFullQuad(clearColor, clearDepth, clearStencil);
        }
    }

    // Draws a clear of the compatibility mode in the open render pass at once, while the draws of the pass are those of the bundle
    // list of a snapshot, which the pass runs when it ends. The rectangle is set for this clear only, and is not the one the draws
    // follow (see _scissorsCurrentEnabled): the pass is left on its whole attachment, which the commands of a bundle list start from.
    private _clearInScissorNow(x: number, y: number, width: number, height: number, clearColor: Nullable<IColor4Like>, clearDepth: boolean, clearStencil: boolean): void {
        this._flushRenderPassCommands();
        const renderPass = this._getCurrentRenderPass();
        renderPass.setScissorRect(x, this._getScissorTop(y, height), width, height);
        this._clearFullQuad(clearColor, clearDepth, clearStencil);
        renderPass.setScissorRect(0, 0, this._renderPassWidth, this._renderPassHeight);
        this._renderPassScissorClipped = false;
        if (this._scissorsCurrentStream === 1) {
            // draws were encoded in the render pass before the snapshot: the pass is not on their rectangle any more
            this._scissorsCurrentEnabled = false;
        }
    }

    /** @internal */
    public override _endCurrentRenderPass(): number {
        if (this._lazyClearPending) {
            // the render pass a clear issued at once would have started ends here (see _issueLazyClear)
            this._lazyClearRenderPassEnded = true;
        }
        if (this._bundleListOnWholeAttachment && this._renderPassScissorClipped && this._currentRenderPass) {
            // the bundle list runs when the pass ends, and its first draws rely on the whole attachment the pass started on: draws
            // encoded in the pass since (a snapshot stopped being recorded, the compatibility mode changed) set a rectangle
            this._flushRenderPassCommands();
            this._currentRenderPass.setScissorRect(0, 0, this._renderPassWidth, this._renderPassHeight);
            this._renderPassScissorClipped = false;
        }
        try {
            return super._endCurrentRenderPass();
        } finally {
            this._clearActiveMRTMSAAAttachments();
        }
    }

    /** @internal */
    public override _beginRenderingGroups(): void {
        this._snapshotRendering.beginClearSequence();
    }

    /** @internal */
    public override _endRenderingGroups(): void {
        this._snapshotRendering.endClearSequence(!!this._currentRenderPass);
    }

    /** @internal */
    public override _clearBetweenRenderingGroups(depth: boolean, stencil: boolean): void {
        if (this._clearIsEmpty()) {
            // the clear below does nothing: there is nothing to do again
            return;
        }
        // what the clear below does to the render passes, which fast snapshot rendering does again without rendering the groups
        this._snapshotRendering.recordedClears?.push({
            depth,
            stencil,
            passWasOpen: !!this._currentRenderPass,
            scissor: this._scissorEnabled ? [this._scissorCached.x, this._scissorCached.y, this._scissorCached.z, this._scissorCached.w] : null,
        });
        this.clear(null, false, depth, stencil);
    }

    /** @internal */
    public override _issueRenderingGroupClearsAgain(): void {
        const sequence = this._snapshotRendering.nextClearSequence();
        if (!sequence) {
            return;
        }

        const clears = sequence.clears;
        for (let index = 0; index < clears.length; index++) {
            const clear = clears[index];

            if ((clear.passWasOpen || clear.scissor) && !this._currentRenderPass) {
                // the render pass the clear was issued in: draws that are not issued again had opened it, or the clear itself
                this._getCurrentRenderPass();
            }

            if (clear.stencil) {
                this._clearStencilValue = 0;
            }

            const scissor = clear.scissor;
            if (!scissor) {
                // the clear ended the render pass and started the next one, which the next bundle list was recorded in
                if (this._currentRenderTarget) {
                    this._startRenderTargetRenderPass(this._currentRenderTarget, true, null, clear.depth, clear.stencil);
                } else {
                    this._startMainRenderPass(true, null, clear.depth, clear.stencil);
                }
            } else if (this.compatibilityMode) {
                // the clear was drawn in the render pass with the scissor of the recorded frame. Outside of the compatibility mode,
                // the draw is in the bundle list.
                this._clearInScissorNow(scissor[0], scissor[1], scissor[2], scissor[3], null, clear.depth, clear.stencil);
            }
        }

        if (sequence.passWasOpenAtEnd && !this._currentRenderPass) {
            // draws that are not issued again had opened the render pass, which what is issued next ends
            this._getCurrentRenderPass();
        }
    }

    private _clearFullQuad(clearColor?: Nullable<IColor4Like>, clearDepth?: boolean, clearStencil?: boolean): void {
        this._flushRenderPassCommands();

        const renderPass = !this.compatibilityMode ? null : this._getCurrentRenderPass();

        this._clearQuad.setColorFormat(this._colorFormat);
        this._clearQuad.setDepthStencilFormat(this._depthTextureFormat);
        this._clearQuad.setMRTAttachments(
            this._cacheRenderPipeline.mrtAttachments ?? [],
            this._cacheRenderPipeline.mrtTextureArray ?? [],
            this._cacheRenderPipeline.mrtTextureCount
        );

        if (!this.compatibilityMode) {
            this._bundleList.addItem(new WebGPURenderItemStencilRef(this._clearStencilValue));
        } else {
            renderPass!.setStencilReference(this._clearStencilValue);
        }

        const bundle = this._clearQuad.clear(renderPass, clearColor, clearDepth, clearStencil, this.currentSampleCount);

        if (!this.compatibilityMode) {
            this._bundleList.addBundle(bundle!);
            if (clearColor && this._activeMRTMSAAAttachmentCount > 0 && !this._snapshotRendering?.play) {
                this._markActiveMRTMSAASlotsWritten(true);
            }
            this._applyStencilRef(this._bundleList);
            this._reportDrawCall();
        } else {
            if (clearColor && this._activeMRTMSAAAttachmentCount > 0) {
                this._markActiveMRTMSAASlotsWritten(false);
            }
            this._applyStencilRef(null);
        }
    }

    //------------------------------------------------------------------------------
    //                              Vertex/Index/Storage Buffers
    //------------------------------------------------------------------------------

    /**
     * Creates a vertex buffer
     * @param data the data or the size for the vertex buffer
     * @param _updatable whether the buffer should be created as updatable
     * @param label defines the label of the buffer (for debug purpose)
     * @returns the new buffer
     */
    public createVertexBuffer(data: DataArray | number, _updatable?: boolean, label?: string): DataBuffer {
        let view: ArrayBufferView | number;

        if (data instanceof Array) {
            view = new Float32Array(data);
        } else if (ArrayBuffer.isView(data)) {
            view = data;
        } else {
            view = new Uint8Array(data);
        }

        const dataBuffer = this._bufferManager.createBuffer(
            view,
            WebGPUConstants.BufferUsage.Vertex | WebGPUConstants.BufferUsage.CopyDst | WebGPUConstants.BufferUsage.Storage,
            label
        );
        return dataBuffer;
    }

    /**
     * Creates a vertex buffer
     * @param data the data for the dynamic vertex buffer
     * @param label defines the label of the buffer (for debug purpose)
     * @returns the new buffer
     */
    public createDynamicVertexBuffer(data: DataArray, label?: string): DataBuffer {
        return this.createVertexBuffer(data, undefined, label);
    }

    /**
     * Creates a new index buffer
     * @param indices defines the content of the index buffer
     * @param _updatable defines if the index buffer must be updatable
     * @param label defines the label of the buffer (for debug purpose)
     * @returns a new buffer
     */
    public createIndexBuffer(indices: IndicesArray, _updatable?: boolean, label?: string): DataBuffer {
        let is32Bits = true;
        let view: ArrayBufferView | undefined;

        if (indices instanceof Uint32Array || indices instanceof Int32Array) {
            view = indices;
        } else if (indices instanceof Uint16Array) {
            view = indices;
            is32Bits = false;
        } else {
            for (let index = 0; index < indices.length; index++) {
                if (indices[index] > 65535) {
                    view = new Uint32Array(indices);
                    break;
                }
            }

            if (!view) {
                view = new Uint16Array(indices);
                is32Bits = false;
            }
        }

        const dataBuffer = this._bufferManager.createBuffer(
            view,
            WebGPUConstants.BufferUsage.Index | WebGPUConstants.BufferUsage.CopyDst | WebGPUConstants.BufferUsage.Storage,
            label
        );
        dataBuffer.is32Bits = is32Bits;
        return dataBuffer;
    }

    /**
     * Update a dynamic index buffer
     * @param indexBuffer defines the target index buffer
     * @param indices defines the data to update
     * @param offset defines the offset in the target index buffer where update should start
     */
    public override updateDynamicIndexBuffer(indexBuffer: DataBuffer, indices: IndicesArray, offset: number = 0): void {
        const gpuBuffer = indexBuffer as WebGPUDataBuffer;

        let view: ArrayBufferView;
        if (indexBuffer.is32Bits) {
            view = indices instanceof Uint32Array ? indices : new Uint32Array(indices);
        } else {
            view = indices instanceof Uint16Array ? indices : new Uint16Array(indices);
        }

        this._bufferManager.setSubData(gpuBuffer, offset, view);
    }

    /**
     * Updates a dynamic vertex buffer.
     * @param vertexBuffer the vertex buffer to update
     * @param data the data used to update the vertex buffer
     * @param byteOffset the byte offset of the data
     * @param byteLength the byte length of the data
     */
    public override updateDynamicVertexBuffer(vertexBuffer: DataBuffer, data: DataArray, byteOffset?: number, byteLength?: number): void {
        RecordDataBufferDynamicUpdate(vertexBuffer, data, byteOffset, byteLength);
        const dataBuffer = vertexBuffer as WebGPUDataBuffer;
        if (byteOffset === undefined) {
            byteOffset = 0;
        }

        let view: ArrayBufferView;
        if (byteLength === undefined) {
            if (data instanceof Array) {
                view = new Float32Array(data);
            } else if (ArrayBuffer.isView(data)) {
                view = data;
            } else {
                view = new Uint8Array(data);
            }
            byteLength = view.byteLength;
        } else {
            if (data instanceof Array) {
                view = new Float32Array(data);
            } else if (ArrayBuffer.isView(data)) {
                view = data;
            } else {
                view = new Uint8Array(data);
            }
        }

        this._bufferManager.setSubData(dataBuffer, byteOffset, view, 0, byteLength);
    }

    /**
     * @internal
     */
    public _createBuffer(data: DataArray | number, creationFlags: number, label?: string): DataBuffer {
        let view: ArrayBufferView | number;

        if (data instanceof Array) {
            view = new Float32Array(data);
        } else if (ArrayBuffer.isView(data)) {
            view = data;
        } else {
            view = new Uint8Array(data);
        }

        let flags = 0;
        if (creationFlags & Constants.BUFFER_CREATIONFLAG_READ) {
            flags |= WebGPUConstants.BufferUsage.CopySrc;
        }
        if (creationFlags & Constants.BUFFER_CREATIONFLAG_WRITE) {
            flags |= WebGPUConstants.BufferUsage.CopyDst;
        }
        if (creationFlags & Constants.BUFFER_CREATIONFLAG_UNIFORM) {
            flags |= WebGPUConstants.BufferUsage.Uniform;
        }
        if (creationFlags & Constants.BUFFER_CREATIONFLAG_VERTEX) {
            flags |= WebGPUConstants.BufferUsage.Vertex;
        }
        if (creationFlags & Constants.BUFFER_CREATIONFLAG_INDEX) {
            flags |= WebGPUConstants.BufferUsage.Index;
        }
        if (creationFlags & Constants.BUFFER_CREATIONFLAG_STORAGE) {
            flags |= WebGPUConstants.BufferUsage.Storage;
        }
        if (creationFlags & Constants.BUFFER_CREATIONFLAG_INDIRECT) {
            flags |= WebGPUConstants.BufferUsage.Indirect;
        }

        return this._bufferManager.createBuffer(view, flags, label);
    }

    /**
     * @internal
     */
    public bindBuffersDirectly(): void {
        // eslint-disable-next-line no-throw-literal
        throw "Not implemented on WebGPU";
    }

    /**
     * @internal
     */
    public updateAndBindInstancesBuffer(): void {
        // eslint-disable-next-line no-throw-literal
        throw "Not implemented on WebGPU";
    }

    /**
     * Unbind all instance attributes
     */
    public unbindInstanceAttributes(): void {
        // Does nothing
    }

    /**
     * Bind a list of vertex buffers with the engine
     * @param vertexBuffers defines the list of vertex buffers to bind
     * @param indexBuffer defines the index buffer to bind
     * @param _effect defines the effect associated with the vertex buffers
     * @param overrideVertexBuffers defines optional list of avertex buffers that overrides the entries in vertexBuffers
     */
    public bindBuffers(
        vertexBuffers: { [key: string]: Nullable<VertexBuffer> },
        indexBuffer: Nullable<DataBuffer>,
        _effect: Effect,
        overrideVertexBuffers?: { [kind: string]: Nullable<VertexBuffer> }
    ): void {
        const vertexStateCache = !overrideVertexBuffers && this._currentBoundVertexBuffers === vertexBuffers ? this._currentBoundVertexStateCache : null;
        this._currentBoundVertexBuffers = null;
        this._currentBoundVertexStateCache = null;
        this._currentVertexBuffers = vertexBuffers;
        this._currentIndexBuffer = indexBuffer;
        this._currentOverrideVertexBuffers = overrideVertexBuffers ?? null;
        this._cacheRenderPipeline.setBuffers(this._currentVertexBuffers, this._currentIndexBuffer, this._currentOverrideVertexBuffers, vertexStateCache);
    }

    /**
     * @internal
     */
    public override _releaseVertexStateCache(vertexStateCache: IWebGPUVertexStateCacheHolder, vertexBuffers?: { [key: string]: Nullable<VertexBuffer> }): void {
        if (vertexBuffers && this._currentVertexBuffers === vertexBuffers) {
            this._currentVertexBuffers = {};
            this._currentIndexBuffer = null;
            this._currentOverrideVertexBuffers = null;
        }
        this._cacheRenderPipeline?.releaseVertexStateCache(vertexStateCache, vertexBuffers);
    }

    /**
     * @internal
     */
    public _releaseBuffer(buffer: DataBuffer): boolean {
        if (!this._bufferManager.releaseBuffer(buffer)) {
            return false;
        }
        WebGPUCacheBindGroups.ReleaseBuffer(buffer);
        return true;
    }

    //------------------------------------------------------------------------------
    //                              Uniform Buffers
    //------------------------------------------------------------------------------

    /**
     * Create an uniform buffer
     * @see https://doc.babylonjs.com/setup/support/webGL2#uniform-buffer-objets
     * @param elements defines the content of the uniform buffer
     * @param label defines a name for the buffer (for debugging purpose)
     * @returns the webGL uniform buffer
     */
    public createUniformBuffer(elements: FloatArray, label?: string): DataBuffer {
        let view: Float32Array;
        if (elements instanceof Array) {
            view = new Float32Array(elements);
        } else {
            view = elements;
        }

        const dataBuffer = this._bufferManager.createBuffer(view, WebGPUConstants.BufferUsage.Uniform | WebGPUConstants.BufferUsage.CopyDst, label);
        return dataBuffer;
    }

    /**
     * Create a dynamic uniform buffer (no different from a non dynamic uniform buffer in WebGPU)
     * @see https://doc.babylonjs.com/setup/support/webGL2#uniform-buffer-objets
     * @param elements defines the content of the uniform buffer
     * @param label defines a name for the buffer (for debugging purpose)
     * @returns the webGL uniform buffer
     */
    public createDynamicUniformBuffer(elements: FloatArray, label?: string): DataBuffer {
        return this.createUniformBuffer(elements, label);
    }

    /**
     * Update an existing uniform buffer
     * @see https://doc.babylonjs.com/setup/support/webGL2#uniform-buffer-objets
     * @param uniformBuffer defines the target uniform buffer
     * @param elements defines the content to update
     * @param offset defines the offset in the uniform buffer where update should start
     * @param count defines the size of the data to update
     */
    public updateUniformBuffer(uniformBuffer: DataBuffer, elements: FloatArray, offset?: number, count?: number): void {
        if (offset === undefined) {
            offset = 0;
        }

        const dataBuffer = uniformBuffer as WebGPUDataBuffer;
        let view: Float32Array;
        if (count === undefined) {
            if (elements instanceof Float32Array) {
                view = elements;
            } else {
                view = new Float32Array(elements);
            }
            count = view.byteLength;
        } else {
            if (elements instanceof Float32Array) {
                view = elements;
            } else {
                view = new Float32Array(elements);
            }
        }

        this._bufferManager.setSubData(dataBuffer, offset, view, 0, count);
    }

    /**
     * Bind a buffer to the current draw context
     * @param buffer defines the buffer to bind
     * @param _location not used in WebGPU
     * @param name Name of the uniform variable to bind
     */
    public bindUniformBufferBase(buffer: DataBuffer, _location: number, name: string): void {
        this._currentDrawContext.setBuffer(name, buffer as WebGPUDataBuffer);
    }

    /**
     * Unused in WebGPU
     */
    public bindUniformBlock(): void {}

    //------------------------------------------------------------------------------
    //                              Effects
    //------------------------------------------------------------------------------

    /**
     * Create a new effect (used to store vertex/fragment shaders)
     * @param baseName defines the base name of the effect (The name of file without .fragment.fx or .vertex.fx)
     * @param attributesNamesOrOptions defines either a list of attribute names or an IEffectCreationOptions object
     * @param uniformsNamesOrEngine defines either a list of uniform names or the engine to use
     * @param samplers defines an array of string used to represent textures
     * @param defines defines the string containing the defines to use to compile the shaders
     * @param fallbacks defines the list of potential fallbacks to use if shader compilation fails
     * @param onCompiled defines a function to call when the effect creation is successful
     * @param onError defines a function to call when the effect creation has failed
     * @param indexParameters defines an object containing the index values to use to compile shaders (like the maximum number of simultaneous lights)
     * @param shaderLanguage the language the shader is written in (default: GLSL)
     * @param extraInitializationsAsync additional async code to run before preparing the effect
     * @returns the new Effect
     */
    public createEffect(
        baseName: string | (IShaderPath & { vertexToken?: string; fragmentToken?: string }),
        attributesNamesOrOptions: string[] | IEffectCreationOptions,
        uniformsNamesOrEngine: string[] | AbstractEngine,
        samplers?: string[],
        defines?: string,
        fallbacks?: EffectFallbacks,
        onCompiled?: Nullable<(effect: Effect) => void>,
        onError?: Nullable<(effect: Effect, errors: string) => void>,
        indexParameters?: any,
        shaderLanguage = ShaderLanguage.GLSL,
        extraInitializationsAsync?: () => Promise<void>
    ): Effect {
        const vertex = typeof baseName === "string" ? baseName : baseName.vertexToken || baseName.vertexSource || baseName.vertexElement || baseName.vertex;
        const fragment = typeof baseName === "string" ? baseName : baseName.fragmentToken || baseName.fragmentSource || baseName.fragmentElement || baseName.fragment;
        const globalDefines = this._getGlobalDefines()!;

        const isOptions = (attributesNamesOrOptions as IEffectCreationOptions).attributes !== undefined;

        let fullDefines = defines ?? (<IEffectCreationOptions>attributesNamesOrOptions).defines ?? "";

        if (globalDefines) {
            fullDefines += "\n" + globalDefines;
        }

        const name = vertex + "+" + fragment + "@" + fullDefines;
        if (this._compiledEffects[name]) {
            // The effect takes the reference of the caller and calls its callbacks with the result of the compilation
            return this._compiledEffects[name]._getFromCache(isOptions ? <IEffectCreationOptions>attributesNamesOrOptions : null, onCompiled, onError);
        }
        const effect = new Effect(
            baseName,
            attributesNamesOrOptions,
            isOptions ? this : uniformsNamesOrEngine,
            samplers,
            this,
            defines,
            fallbacks,
            onCompiled,
            onError,
            indexParameters,
            name,
            (<IEffectCreationOptions>attributesNamesOrOptions).shaderLanguage ?? shaderLanguage,
            (<IEffectCreationOptions>attributesNamesOrOptions).extraInitializationsAsync ?? extraInitializationsAsync
        );
        // A shader processing hook can create an effect with the same key while this one is created: the effect it created was
        // published first and stays the cached one, so that the next request for the key gets it
        if (!this._compiledEffects[name]) {
            this._compiledEffects[name] = effect;
        }

        return effect;
    }

    private _compileRawShaderToSpirV(source: string, type: string): Uint32Array {
        return this._glslang.compileGLSL(source, type);
    }

    private _compileShaderToSpirV(source: string, type: string, defines: Nullable<string>, shaderVersion: string): Uint32Array {
        return this._compileRawShaderToSpirV(shaderVersion + (defines ? defines + "\n" : "") + source, type);
    }

    private _getWGSLShader(source: string, type: string, defines: Nullable<string>): string {
        if (defines) {
            defines = "//" + defines.split("\n").join("\n//") + "\n";
        } else {
            defines = "";
        }
        return defines + source;
    }

    private _createPipelineStageDescriptor(
        vertexShader: Uint32Array | string,
        fragmentShader: Uint32Array | string,
        shaderLanguage: ShaderLanguage,
        disableUniformityAnalysisInVertex: boolean,
        disableUniformityAnalysisInFragment: boolean
    ): IWebGPURenderPipelineStageDescriptor {
        if (this._tintWASM && shaderLanguage === ShaderLanguage.GLSL) {
            vertexShader = this._tintWASM.convertSpirV2WGSL(vertexShader as Uint32Array, disableUniformityAnalysisInVertex);
            fragmentShader = this._tintWASM.convertSpirV2WGSL(fragmentShader as Uint32Array, disableUniformityAnalysisInFragment);
        }

        return {
            vertexStage: {
                module: this._device.createShaderModule({
                    label: "vertex",
                    code: vertexShader as string,
                }),
                entryPoint: "main",
            },
            fragmentStage: {
                module: this._device.createShaderModule({
                    label: "fragment",
                    code: fragmentShader as string,
                }),
                entryPoint: "main",
            },
        };
    }

    private _compileRawPipelineStageDescriptor(vertexCode: string, fragmentCode: string, shaderLanguage: ShaderLanguage): IWebGPURenderPipelineStageDescriptor {
        const disableUniformityAnalysisInVertex = vertexCode.indexOf(Constants.DISABLEUA) >= 0;
        const disableUniformityAnalysisInFragment = fragmentCode.indexOf(Constants.DISABLEUA) >= 0;

        const vertexShader = shaderLanguage === ShaderLanguage.GLSL ? this._compileRawShaderToSpirV(vertexCode, "vertex") : vertexCode;
        const fragmentShader = shaderLanguage === ShaderLanguage.GLSL ? this._compileRawShaderToSpirV(fragmentCode, "fragment") : fragmentCode;

        return this._createPipelineStageDescriptor(vertexShader, fragmentShader, shaderLanguage, disableUniformityAnalysisInVertex, disableUniformityAnalysisInFragment);
    }

    private _compilePipelineStageDescriptor(
        vertexCode: string,
        fragmentCode: string,
        defines: Nullable<string>,
        shaderLanguage: ShaderLanguage
    ): IWebGPURenderPipelineStageDescriptor {
        this.onBeforeShaderCompilationObservable.notifyObservers(this);

        const disableUniformityAnalysisInVertex = vertexCode.indexOf(Constants.DISABLEUA) >= 0;
        const disableUniformityAnalysisInFragment = fragmentCode.indexOf(Constants.DISABLEUA) >= 0;

        const shaderVersion = "#version 450\n";
        const vertexShader =
            shaderLanguage === ShaderLanguage.GLSL ? this._compileShaderToSpirV(vertexCode, "vertex", defines, shaderVersion) : this._getWGSLShader(vertexCode, "vertex", defines);
        const fragmentShader =
            shaderLanguage === ShaderLanguage.GLSL
                ? this._compileShaderToSpirV(fragmentCode, "fragment", defines, shaderVersion)
                : this._getWGSLShader(fragmentCode, "fragment", defines);

        const program = this._createPipelineStageDescriptor(vertexShader, fragmentShader, shaderLanguage, disableUniformityAnalysisInVertex, disableUniformityAnalysisInFragment);

        this.onAfterShaderCompilationObservable.notifyObservers(this);

        return program;
    }

    /**
     * @internal
     */
    public createRawShaderProgram(): WebGLProgram {
        // eslint-disable-next-line no-throw-literal
        throw "Not available on WebGPU";
    }

    /**
     * @internal
     */
    public createShaderProgram(): WebGLProgram {
        // eslint-disable-next-line no-throw-literal
        throw "Not available on WebGPU";
    }

    /**
     * Inline functions in shader code that are marked to be inlined
     * @param code code to inline
     * @returns inlined code
     */
    public inlineShaderCode(code: string): string {
        const sci = new ShaderCodeInliner(code);
        sci.debug = false;
        sci.processCode();
        return sci.code;
    }

    /**
     * Creates a new pipeline context
     * @param shaderProcessingContext defines the shader processing context used during the processing if available
     * @returns the new pipeline
     */
    public createPipelineContext(shaderProcessingContext: Nullable<_IShaderProcessingContext>): IPipelineContext {
        return new WebGPUPipelineContext(shaderProcessingContext! as WebGPUShaderProcessingContext, this);
    }

    /**
     * Creates a new material context
     * @returns the new context
     */
    public createMaterialContext(): WebGPUMaterialContext | undefined {
        return new WebGPUMaterialContext();
    }

    /**
     * Creates a new draw context
     * @returns the new context
     */
    public createDrawContext(): WebGPUDrawContext | undefined {
        return new WebGPUDrawContext(this._bufferManager, this._dummyIndexBuffer);
    }

    /**
     * @internal
     */
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    public async _preparePipelineContextAsync(
        pipelineContext: IPipelineContext,
        vertexSourceCode: string,
        fragmentSourceCode: string,
        createAsRaw: boolean,
        rawVertexSourceCode: string,
        rawFragmentSourceCode: string,
        _rebuildRebind: any,
        defines: Nullable<string>,
        _transformFeedbackVaryings: Nullable<string[]>,
        _key: string,
        onReady: () => void
    ) {
        const webGpuContext = pipelineContext as WebGPUPipelineContext;
        const shaderLanguage = webGpuContext.shaderProcessingContext.shaderLanguage;
        // a validation of modules created on a device lost since does not apply (a lost device reports no compilation message)
        const deviceLossCount = this._deviceLossCount;

        if (shaderLanguage === ShaderLanguage.GLSL && !this._glslangAndTintAreFullyLoaded) {
            await this.prepareGlslangAndTintAsync();

            if (webGpuContext.isDisposed) {
                // the effect was released while the shader translators were loading: building its resources now would leak them
                return;
            }
        }

        if (this.dbgShowShaderCode) {
            Logger.Log(["defines", defines]);
            Logger.Log(vertexSourceCode);
            Logger.Log(fragmentSourceCode);
            Logger.Log("***********************************************");
        }

        webGpuContext.sources = {
            fragment: fragmentSourceCode,
            vertex: vertexSourceCode,
            rawVertex: rawVertexSourceCode,
            rawFragment: rawFragmentSourceCode,
        };

        let stages: IWebGPURenderPipelineStageDescriptor;
        if (createAsRaw) {
            stages = this._compileRawPipelineStageDescriptor(vertexSourceCode, fragmentSourceCode, shaderLanguage);
        } else {
            stages = this._compilePipelineStageDescriptor(vertexSourceCode, fragmentSourceCode, defines, shaderLanguage);
        }
        webGpuContext.stages = stages;
        webGpuContext.compilationFailed = false;

        // The context is ready now, as the draws do not wait for the modules to compile. An error of their compilation is only known once
        // they compiled: the context is then no longer ready, and the error is reported by the rejection of this preparation
        onReady();

        const [vertexInfo, fragmentInfo] = await Promise.all([stages.vertexStage.module.getCompilationInfo(), stages.fragmentStage?.module.getCompilationInfo()]);

        if (webGpuContext.isDisposed || webGpuContext.stages !== stages || this._isDisposed || this._deviceLossCount !== deviceLossCount) {
            // released, prepared again (the preparation of the new stages validates them), or the device is gone
            return;
        }

        // The code given to the modules is only known for WGSL (GLSL is converted by Tint)
        const getModuleCode = (sourceCode: string, type: string) =>
            shaderLanguage !== ShaderLanguage.WGSL ? null : createAsRaw ? sourceCode : this._getWGSLShader(sourceCode, type, defines);

        const errors: string[] = [];
        CollectShaderModuleCompilationErrors(vertexInfo, "vertex", () => getModuleCode(vertexSourceCode, "vertex"), errors);
        if (fragmentInfo) {
            CollectShaderModuleCompilationErrors(fragmentInfo, "fragment", () => getModuleCode(fragmentSourceCode, "fragment"), errors);
        }

        if (errors.length) {
            webGpuContext.compilationFailed = true;
            throw new Error(errors.join("\n"));
        }
    }

    /**
     * Gets the list of active attributes for a given WebGPU program
     * @param pipelineContext defines the pipeline context to use
     * @param attributesNames defines the list of attribute names to get
     * @returns an array of indices indicating the offset of each attribute
     */
    public getAttributes(pipelineContext: IPipelineContext, attributesNames: string[]): number[] {
        const results = new Array(attributesNames.length);
        const gpuPipelineContext = pipelineContext as WebGPUPipelineContext;

        for (let i = 0; i < attributesNames.length; i++) {
            const attributeName = attributesNames[i];
            const attributeLocation = gpuPipelineContext.shaderProcessingContext.availableAttributes[attributeName];
            if (attributeLocation === undefined) {
                continue;
            }

            results[i] = attributeLocation;
        }

        return results;
    }

    /**
     * Activates an effect, making it the current one (ie. the one used for rendering)
     * @param effect defines the effect to activate
     */
    public enableEffect(effect: Nullable<Effect | DrawWrapper>): void {
        if (!effect) {
            return;
        }

        if (!IsWrapper(effect)) {
            this._currentEffect = effect;
            this._currentMaterialContext = this._defaultMaterialContext;
            this._currentDrawContext = this._defaultDrawContext;
            this._counters.numEnableEffects++;
            if (this.dbgLogIfNotDrawWrapper) {
                Logger.Warn(
                    `enableEffect has been called with an Effect and not a Wrapper! effect.uniqueId=${effect.uniqueId}, effect.name=${effect.name}, effect.name.vertex=${typeof effect.name === "string" ? "" : effect.name.vertex}, effect.name.fragment=${typeof effect.name === "string" ? "" : effect.name.fragment}`,
                    10
                );
            }
        } else if (
            !effect.effect ||
            (effect.effect === this._currentEffect &&
                effect.materialContext === this._currentMaterialContext &&
                effect.drawContext === this._currentDrawContext &&
                !this._forceEnableEffect)
        ) {
            if (!effect.effect && this.dbgShowEmptyEnableEffectCalls) {
                Logger.Log(["drawWrapper=", effect]);
                // eslint-disable-next-line no-throw-literal
                throw "Invalid call to enableEffect: the effect property is empty!";
            }
            return;
        } else {
            this._currentEffect = effect.effect;
            this._currentMaterialContext = effect.materialContext as WebGPUMaterialContext;
            this._currentDrawContext = effect.drawContext as WebGPUDrawContext;
            this._counters.numEnableDrawWrapper++;
            if (!this._currentMaterialContext) {
                Logger.Log(["drawWrapper=", effect]);
                // eslint-disable-next-line no-throw-literal
                throw `Invalid call to enableEffect: the materialContext property is empty!`;
            }
        }

        this._stencilStateComposer.stencilMaterial = undefined;

        this._forceEnableEffect = false;

        // the bind callbacks of the effect are code of the user, which a recorded draw does not run (see _canEncodeRecordedDraw): they
        // can change any material in place, so no reference kept before them in the frame stands for the draws after them
        if (this._currentEffect.onBind || this._currentEffect._onBindObservable?.hasObservers()) {
            this._recordedDrawReferencesEpoch++;
        }
        if (this._currentEffect.onBind) {
            this._currentEffect.onBind(this._currentEffect);
        }
        if (this._currentEffect._onBindObservable) {
            this._currentEffect._onBindObservable.notifyObservers(this._currentEffect);
        }
    }

    /**
     * Creates an Effect bound to this engine without consulting or inserting into `_compiledEffects`.
     * Used by internal engine helpers (such as `WebGPUClearQuad`) whose Effect lifecycle is owned independently
     * of the shared effect cache.
     * @param baseName Name of the effect
     * @param options Effect creation options
     * @returns the new uncached Effect
     * @internal
     */
    public _createUncachedEffect(baseName: any, options: IEffectCreationOptions): Effect {
        return new Effect(baseName, options, this);
    }

    /**
     * @internal
     */
    public _releaseEffect(effect: Effect): void {
        // Another effect can be cached under the same key (see createEffect): only remove this one
        if (this._compiledEffects[effect._key] === effect) {
            delete this._compiledEffects[effect._key];
        }
        if (this._releasingEffects) {
            // releaseEffects() only flushes the cache: the effects it releases can still be in use (materials keep rendering with them,
            // the clear quad and recorded snapshot bundles reference their uniform buffers), so their resources must stay alive
            return;
        }
        const pipelineContext = effect.getPipelineContext();
        if (pipelineContext) {
            this._deletePipelineContext(pipelineContext);
        }
        WebGPUCacheRenderPipelineTree.ReleaseEffect(effect.uniqueId);
    }

    // true while releaseEffects() notifies the effects it releases (see _releaseEffect)
    private _releasingEffects = false;

    /**
     * Force the engine to release all cached effects. This means that next effect compilation will have to be done completely even if a similar effect was already compiled
     */
    public releaseEffects() {
        for (const name in this._compiledEffects) {
            const webGPUPipelineContext = this._compiledEffects[name].getPipelineContext() as WebGPUPipelineContext;
            if (webGPUPipelineContext) {
                resetCachedPipeline(webGPUPipelineContext);
            }
        }

        this._compiledEffects = {};

        this._releasingEffects = true;
        try {
            this.onReleaseEffectsObservable.notifyObservers(this);
        } finally {
            this._releasingEffects = false;
        }
    }

    public _deletePipelineContext(pipelineContext: IPipelineContext): void {
        const webgpuPipelineContext = pipelineContext as WebGPUPipelineContext;
        if (webgpuPipelineContext) {
            resetCachedPipeline(webgpuPipelineContext);
            webgpuPipelineContext.dispose();
        }
    }

    //------------------------------------------------------------------------------
    //                              Textures
    //------------------------------------------------------------------------------

    /**
     * Gets a boolean indicating that only power of 2 textures are supported
     * Please note that you can still use non power of 2 textures but in this case the engine will forcefully convert them
     */
    public get needPOTTextures(): boolean {
        return false;
    }

    /** @internal */
    public _createHardwareTexture(): IHardwareTextureWrapper {
        return new WebGPUHardwareTexture(this);
    }

    /**
     * @internal
     */
    public _releaseTexture(texture: InternalTexture): void {
        if (this._lazyClearTarget) {
            this._flushLazyClearOfTexture(texture);
        }

        const index = this._internalTexturesCache.indexOf(texture);
        if (index !== -1) {
            this._internalTexturesCache.splice(index, 1);
        }

        this._textureHelper.releaseTexture(texture);
        WebGPUCacheBindGroups.ReleaseTexture(texture.uniqueId);
    }

    /**
     * @internal
     */
    public _getRGBABufferInternalSizedFormat(): number {
        return Constants.TEXTUREFORMAT_RGBA;
    }

    /**
     * Update the comparison function of a texture
     * @param texture defines the texture to update
     * @param comparisonFunction defines the comparison function to set
     */
    public updateTextureComparisonFunction(texture: InternalTexture, comparisonFunction: number): void {
        texture._comparisonFunction = comparisonFunction;
    }

    /**
     * Creates an internal texture without binding it to a framebuffer
     * @internal
     * @param size defines the size of the texture
     * @param options defines the options used to create the texture
     * @param delayGPUTextureCreation true to delay the texture creation the first time it is really needed. false to create it right away
     * @param source source type of the texture
     * @returns a new internal texture
     */
    public _createInternalTexture(
        size: TextureSize,
        options: boolean | InternalTextureCreationOptions,
        delayGPUTextureCreation = true,
        source = InternalTextureSource.Unknown
    ): InternalTexture {
        const fullOptions: InternalTextureCreationOptions = {};

        if (options !== undefined && typeof options === "object") {
            fullOptions.generateMipMaps = options.generateMipMaps;
            fullOptions.createMipMaps = options.createMipMaps;
            fullOptions.type = options.type === undefined ? Constants.TEXTURETYPE_UNSIGNED_BYTE : options.type;
            fullOptions.samplingMode = options.samplingMode === undefined ? Constants.TEXTURE_TRILINEAR_SAMPLINGMODE : options.samplingMode;
            fullOptions.format = options.format === undefined ? Constants.TEXTUREFORMAT_RGBA : options.format;
            fullOptions.samples = options.samples ?? 1;
            fullOptions.creationFlags = options.creationFlags ?? 0;
            fullOptions.useSRGBBuffer = options.useSRGBBuffer ?? false;
            fullOptions.label = options.label;
            fullOptions.isCube = !!options.isCube;
        } else {
            fullOptions.generateMipMaps = options;
            fullOptions.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
            fullOptions.samplingMode = Constants.TEXTURE_TRILINEAR_SAMPLINGMODE;
            fullOptions.format = Constants.TEXTUREFORMAT_RGBA;
            fullOptions.samples = 1;
            fullOptions.creationFlags = 0;
            fullOptions.useSRGBBuffer = false;
            fullOptions.isCube = false;
        }

        if (fullOptions.type === Constants.TEXTURETYPE_FLOAT && !this._caps.textureFloatLinearFiltering) {
            fullOptions.samplingMode = Constants.TEXTURE_NEAREST_SAMPLINGMODE;
        } else if (fullOptions.type === Constants.TEXTURETYPE_HALF_FLOAT && !this._caps.textureHalfFloatLinearFiltering) {
            fullOptions.samplingMode = Constants.TEXTURE_NEAREST_SAMPLINGMODE;
        }
        if (fullOptions.type === Constants.TEXTURETYPE_FLOAT && !this._caps.textureFloat) {
            fullOptions.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
            Logger.Warn("Float textures are not supported. Type forced to TEXTURETYPE_UNSIGNED_BYTE");
        }

        const texture = new InternalTexture(this, source);

        const width = (<{ width: number; height: number; layers?: number }>size).width ?? <number>size;
        const height = (<{ width: number; height: number; layers?: number }>size).height ?? <number>size;
        const depth = (<{ width: number; height: number; depth?: number; layers?: number }>size).depth ?? 0;
        const layers = (<{ width: number; height: number; depth?: number; layers?: number }>size).layers ?? 0;

        texture.baseWidth = width;
        texture.baseHeight = height;
        texture.width = width;
        texture.height = height;
        texture.depth = depth || layers;
        texture.isReady = true;
        texture.samples = fullOptions.samples;
        texture.generateMipMaps = !!fullOptions.generateMipMaps;
        texture.samplingMode = fullOptions.samplingMode;
        texture.type = fullOptions.type;
        texture.format = fullOptions.format;
        texture.is2DArray = layers > 0;
        texture.is3D = depth > 0;
        texture.isCube = fullOptions.isCube;
        texture._cachedWrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
        texture._cachedWrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
        texture._useSRGBBuffer = fullOptions.useSRGBBuffer;
        texture.label = fullOptions.label;

        this._internalTexturesCache.push(texture);

        if (!delayGPUTextureCreation) {
            const createMipMapsOnly = !fullOptions.generateMipMaps && fullOptions.createMipMaps;

            if (createMipMapsOnly) {
                // So that the call to createGPUTextureForInternalTexture creates the mipmaps
                texture.generateMipMaps = true;
            }

            this._textureHelper.createGPUTextureForInternalTexture(texture, width, height, texture.depth || 1, fullOptions.creationFlags);

            if (createMipMapsOnly) {
                // So that we don't automatically generate mipmaps when the render target is unbound
                texture.generateMipMaps = false;
            }
        }

        return texture;
    }

    /**
     * Checks whether a texture buffer holds decoded pixels, which createTexture uploads as it does an ImageBitmap.
     * @param buffer the buffer given to create a texture
     * @returns true if the buffer is a platform ImageData or a decoder record shaped like one, which the upload validates
     * @internal
     */
    protected override _isUploadableDecodedPixels(buffer: unknown): boolean {
        return WebGPUTextureHelper.IsDecodedPixels(buffer);
    }

    /**
     * Usually called from Texture.ts.
     * Passed information to create a hardware texture
     * @param url defines a value which contains one of the following:
     * * A conventional http URL, e.g. 'http://...' or 'file://...'
     * * A base64 string of in-line texture data, e.g. 'data:image/jpg;base64,/...'
     * * An indicator that data being passed using the buffer parameter, e.g. 'data:mytexture.jpg'
     * @param noMipmap defines a boolean indicating that no mipmaps shall be generated.  Ignored for compressed textures.  They must be in the file
     * @param invertY when true, image is flipped when loaded.  You probably want true. Certain compressed textures may invert this if their default is inverted (eg. ktx)
     * @param scene needed for loading to the correct scene
     * @param samplingMode mode with should be used sample / access the texture (Default: Texture.TRILINEAR_SAMPLINGMODE)
     * @param onLoad optional callback to be called upon successful completion
     * @param onError optional callback to be called upon failure
     * @param buffer a source of a file previously fetched as either a base64 string, an ArrayBuffer (compressed or image format), HTMLImageElement (image format), or a Blob
     * @param fallback an internal argument in case the function must be called again, due to etc1 not having alpha capabilities
     * @param format internal format.  Default: RGB when extension is '.jpg' else RGBA.  Ignored for compressed textures
     * @param forcedExtension defines the extension to use to pick the right loader
     * @param mimeType defines an optional mime type
     * @param loaderOptions options to be passed to the loader
     * @param creationFlags specific flags to use when creating the texture (Constants.TEXTURE_CREATIONFLAG_STORAGE for storage textures, for eg)
     * @param useSRGBBuffer defines if the texture must be loaded in a sRGB GPU buffer (if supported by the GPU).
     * @returns a InternalTexture for assignment back into BABYLON.Texture
     */
    public createTexture(
        url: Nullable<string>,
        noMipmap: boolean,
        invertY: boolean,
        scene: Nullable<ISceneLike>,
        samplingMode: number = Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
        onLoad: Nullable<(texture: InternalTexture) => void> = null,
        onError: Nullable<(message: string, exception: any) => void> = null,
        buffer: Nullable<string | ArrayBuffer | ArrayBufferView | HTMLImageElement | Blob | ImageBitmap> = null,
        fallback: Nullable<InternalTexture> = null,
        format: Nullable<number> = null,
        forcedExtension: Nullable<string> = null,
        mimeType?: string,
        loaderOptions?: any,
        creationFlags?: number,
        useSRGBBuffer?: boolean
    ): InternalTexture {
        return this._createTextureBase(
            url,
            noMipmap,
            invertY,
            scene,
            samplingMode,
            onLoad,
            onError,
            (
                texture: InternalTexture,
                extension: string,
                scene: Nullable<ISceneLike>,
                img: HTMLImageElement | ImageBitmap | { width: number; height: number },
                invertY: boolean,
                noMipmap: boolean,
                isCompressed: boolean,
                processFunction: (
                    width: number,
                    height: number,
                    img: HTMLImageElement | ImageBitmap | { width: number; height: number },
                    extension: string,
                    texture: InternalTexture,
                    continuationCallback: () => void
                ) => boolean
            ) => {
                const imageBitmap = img as ImageBitmap | IDecodedPixels | { width: number; height: number }; // we will never get an HTMLImageElement in WebGPU

                const isDecodedPixels = WebGPUTextureHelper.IsDecodedPixels(imageBitmap);
                if (isDecodedPixels) {
                    // before the GPU texture is allocated with the size of the pixels
                    WebGPUTextureHelper.ValidateDecodedPixels(imageBitmap);
                }

                texture.baseWidth = imageBitmap.width;
                texture.baseHeight = imageBitmap.height;
                texture.width = imageBitmap.width;
                texture.height = imageBitmap.height;
                texture.format = texture.format !== -1 ? texture.format : (format ?? Constants.TEXTUREFORMAT_RGBA);
                texture.type = texture.type !== -1 ? texture.type : Constants.TEXTURETYPE_UNSIGNED_BYTE;
                texture._creationFlags = creationFlags ?? 0;

                if (
                    isDecodedPixels &&
                    !noMipmap &&
                    (texture.format === Constants.TEXTUREFORMAT_RED_INTEGER ||
                        texture.format === Constants.TEXTUREFORMAT_RG_INTEGER ||
                        texture.format === Constants.TEXTUREFORMAT_RGB_INTEGER ||
                        texture.format === Constants.TEXTUREFORMAT_RGBA_INTEGER)
                ) {
                    // before the GPU texture is allocated: the mipmaps are generated by rendering, which can't sample an integer texture
                    throw new Error("WebGPU engine: can't generate mipmaps for an integer texture. Load decoded pixels into it with noMipmap set to true.");
                }

                processFunction(texture.width, texture.height, imageBitmap, extension, texture, () => {});

                if (!texture._hardwareTexture?.underlyingResource) {
                    // the texture could have been created before reaching this point so don't recreate it if already existing
                    const gpuTextureWrapper = this._textureHelper.createGPUTextureForInternalTexture(texture, imageBitmap.width, imageBitmap.height, undefined, creationFlags);

                    if (isDecodedPixels || WebGPUTextureHelper.IsImageBitmap(imageBitmap)) {
                        try {
                            this._textureHelper.updateTexture(
                                imageBitmap,
                                texture,
                                imageBitmap.width,
                                imageBitmap.height,
                                texture.depth,
                                gpuTextureWrapper.format,
                                0,
                                0,
                                invertY,
                                false,
                                0,
                                0
                            );
                        } catch (e) {
                            // A fallback load reuses this internal texture and only uploads into a GPU texture it creates itself.
                            texture._hardwareTexture = null;
                            this._textureHelper.releaseHardwareTexture(gpuTextureWrapper);
                            throw e;
                        }
                        if (!noMipmap && !isCompressed) {
                            this._generateMipmaps(texture, this._uploadEncoder);
                        }
                    }
                } else if (!noMipmap && !isCompressed) {
                    this._generateMipmaps(texture, this._uploadEncoder);
                }

                if (scene) {
                    scene.removePendingData(texture);
                }

                texture.isReady = true;

                texture.onLoadedObservable.notifyObservers(texture);
                texture.onLoadedObservable.clear();
            },
            () => false,
            buffer,
            fallback,
            format,
            forcedExtension,
            mimeType,
            loaderOptions,
            useSRGBBuffer
        );
    }

    /**
     * Wraps an external web gpu texture in a Babylon texture.
     * @param texture defines the external texture
     * @param ownsTexture defines whether disposing the Babylon texture destroys the external texture (default: true). Pass false for a
     * texture that someone else owns and destroys, such as a texture provided by an XR compositor. It also applies to the textures
     * later passed to {@link updateWrappedWebGPUTexture}.
     * @returns the babylon internal texture
     */
    public wrapWebGPUTexture(texture: GPUTexture, ownsTexture = true): InternalTexture {
        const hardwareTexture = new WebGPUHardwareTexture(this, texture, ownsTexture);
        // Report the real format of the wrapped texture. The hardware texture otherwise keeps its
        // default (RGBA8Unorm); the render-pass color attachment view + pipeline color target are
        // built from hardwareTexture.format (see _setColorFormat / bindFramebuffer), so an external
        // texture created with any other format (e.g. bgra8unorm or an *-srgb variant, as returned by
        // XRGPUBinding.getPreferredColorFormat()) would otherwise get a mismatched view and fail to render.
        hardwareTexture.format = texture.format;
        hardwareTexture.originalFormat = texture.format;
        const internalTexture = new InternalTexture(this, InternalTextureSource.External, true);
        internalTexture._hardwareTexture = hardwareTexture;
        internalTexture.baseWidth = texture.width;
        internalTexture.baseHeight = texture.height;
        internalTexture.width = texture.width;
        internalTexture.height = texture.height;
        internalTexture.isReady = true;
        return internalTexture;
    }

    /**
     * Replaces the underlying GPUTexture of a texture previously created via {@link wrapWebGPUTexture}, preserving the
     * InternalTexture identity.
     *
     * Intended for the device-loss / device-restored flow: when the host recreates its external resource on the new
     * GPU device, it calls this method to repoint Babylon's wrapper at the new handle without losing references held
     * by materials, render-target wrappers, particle systems, etc.
     *
     * The new GPUTexture must have the same dimensions as the original. To change dimensions, dispose the wrapped
     * texture and call {@link wrapWebGPUTexture} again.
     *
     * Ownership is fixed when the texture is wrapped (the `ownsTexture` parameter of {@link wrapWebGPUTexture}) and applies to
     * every GPUTexture passed here: if the wrapper owns its texture, disposing it destroys the texture passed last. To change
     * ownership, dispose the wrapped texture and wrap the new GPUTexture again.
     *
     * Throws if the target was not produced by {@link wrapWebGPUTexture}, or if the new GPUTexture's dimensions don't
     * match.
     * @param internalTexture defines the wrapped InternalTexture to repoint
     * @param texture defines the new GPUTexture to wrap
     */
    public updateWrappedWebGPUTexture(internalTexture: InternalTexture, texture: GPUTexture): void {
        if (internalTexture.source !== InternalTextureSource.External) {
            throw new Error("updateWrappedWebGPUTexture: target InternalTexture was not produced by wrapWebGPUTexture.");
        }
        if (this._lazyClearTarget) {
            // the texture is about to be written, or to wrap an attachment of the target of the recorded clear
            this._flushLazyClearOfTexture(internalTexture);
            this._flushLazyClearOfResource(texture);
        }
        if (texture.width !== internalTexture.baseWidth || texture.height !== internalTexture.baseHeight) {
            throw new Error(
                `updateWrappedWebGPUTexture: new GPUTexture dimensions (${texture.width}x${texture.height}) must match the wrapped texture's dimensions (${internalTexture.baseWidth}x${internalTexture.baseHeight}).`
            );
        }

        // Reuse the existing WebGPUHardwareTexture rather than replacing it. The wrapper carries `textureUsages`,
        // `format`, and the `view` / `viewForWriting` set up the first time the texture was bound; the views point
        // at the old (now-destroyed) GPUTexture, so we swap the underlying resource and re-issue views via setUsage,
        // which uses the InternalTexture's flags + dimensions to pick the right view dimension and recreate the views.
        const hardwareTexture = internalTexture._hardwareTexture as WebGPUHardwareTexture;
        hardwareTexture.set(texture);
        hardwareTexture.setUsage(
            InternalTextureSource.External,
            internalTexture.generateMipMaps,
            internalTexture.is2DArray,
            internalTexture.isCube,
            internalTexture.is3D,
            texture.width,
            texture.height,
            internalTexture.depth
        );
        internalTexture.isReady = true;

        // WebGPUMaterialContext and WebGPUCacheBindGroups key on InternalTexture.uniqueId; bump it so caches detect
        // the new resource and re-resolve bind groups against the new GPUTexture / GPUTextureView.
        WebGPUCacheBindGroups.ReleaseTexture(internalTexture.uniqueId);
        internalTexture._setUniqueId(InternalTexture._Counter++);
    }

    // eslint-disable-next-line jsdoc/require-returns-check
    /**
     * Wraps an external web gl texture in a Babylon texture.
     * @returns the babylon internal texture
     */
    public wrapWebGLTexture(): InternalTexture {
        throw new Error("wrapWebGLTexture is not supported, use wrapWebGPUTexture instead.");
    }

    /**
     * Throws because the engine is WebGPU. Use {@link updateWrappedWebGPUTexture} instead.
     */
    public updateWrappedWebGLTexture(): void {
        throw new Error("updateWrappedWebGLTexture is not supported, use updateWrappedWebGPUTexture instead.");
    }

    /**
     * @internal
     */
    public _getUseSRGBBuffer(useSRGBBuffer: boolean, _noMipmap: boolean): boolean {
        return useSRGBBuffer && this._caps.supportSRGBBuffers;
    }

    /**
     * @internal
     */
    public _unpackFlipY(_value: boolean) {}

    /**
     * Update the sampling mode of a given texture
     * @param samplingMode defines the required sampling mode
     * @param texture defines the texture to update
     * @param generateMipMaps defines whether to generate mipmaps for the texture
     */
    public updateTextureSamplingMode(samplingMode: number, texture: InternalTexture, generateMipMaps: boolean = false): void {
        if (generateMipMaps) {
            texture.generateMipMaps = true;
            this._generateMipmaps(texture);
        }

        texture.samplingMode = samplingMode;
    }

    /**
     * Update the sampling mode of a given texture
     * @param texture defines the texture to update
     * @param wrapU defines the texture wrap mode of the u coordinates
     * @param wrapV defines the texture wrap mode of the v coordinates
     * @param wrapR defines the texture wrap mode of the r coordinates
     */
    public updateTextureWrappingMode(texture: InternalTexture, wrapU: Nullable<number>, wrapV: Nullable<number> = null, wrapR: Nullable<number> = null): void {
        if (wrapU !== null) {
            texture._cachedWrapU = wrapU;
        }
        if (wrapV !== null) {
            texture._cachedWrapV = wrapV;
        }
        if ((texture.is2DArray || texture.is3D) && wrapR !== null) {
            texture._cachedWrapR = wrapR;
        }
    }

    /**
     * Update the dimensions of a texture
     * @param texture texture to update
     * @param width new width of the texture
     * @param height new height of the texture
     * @param depth new depth of the texture
     */
    public updateTextureDimensions(texture: InternalTexture, width: number, height: number, depth: number = 1): void {
        if (!texture._hardwareTexture) {
            // the gpu texture is not created yet, so when it is it will be created with the right dimensions
            return;
        }

        if (texture.width === width && texture.height === height && texture.depth === depth) {
            return;
        }

        if (this._lazyClearTarget) {
            this._flushLazyClearOfTexture(texture);
        }

        const previousHardwareTexture = texture._hardwareTexture as WebGPUHardwareTexture;
        const additionalUsages = previousHardwareTexture.textureAdditionalUsages;
        // Non-resource metadata that the replacement wrapper can't recompute from the internal texture (see createRawCubeTexture / updateRawCubeTexture)
        const originalFormatIsRGB = previousHardwareTexture._originalFormatIsRGB;

        // The previous gpu texture may still be used by commands recorded in the current frame, so its release is deferred to the end of the frame.
        // The internal texture gets a new wrapper for the replacement gpu texture, so that releasing the previous one doesn't release the new one.
        texture._hardwareTexture = null;
        this._textureHelper.releaseHardwareTexture(previousHardwareTexture);

        const hardwareTexture = this._textureHelper.createGPUTextureForInternalTexture(texture, width, height, depth, additionalUsages);
        hardwareTexture._originalFormatIsRGB = originalFormatIsRGB;

        // The texture is now backed by a different gpu resource: refresh the unique id so that the caches keyed by it (like the bind group cache) don't return bind groups referencing the previous one.
        texture._setUniqueId(InternalTexture._Counter++);
    }

    /**
     * @internal
     */
    public _setInternalTexture(name: string, texture: Nullable<InternalTexture | ExternalTexture>, baseName?: string): void {
        if (this._lazyClearTarget) {
            // the texture is about to be sampled
            this._flushLazyClearOfTexture(texture as Nullable<InternalTexture>);
        }

        baseName = baseName ?? name;
        if (this._currentEffect) {
            const webgpuPipelineContext = this._currentEffect._pipelineContext as WebGPUPipelineContext;
            const availableTexture = webgpuPipelineContext.shaderProcessingContext.availableTextures[baseName];

            this._currentMaterialContext.setTexture(name, texture);

            if (availableTexture && availableTexture.autoBindSampler) {
                const samplerName = baseName + Constants.AUTOSAMPLERSUFFIX;
                this._currentMaterialContext.setSampler(samplerName, texture as InternalTexture); // we can safely cast to InternalTexture because ExternalTexture always has autoBindSampler = false
            }
        }
    }

    /**
     * Create a cube texture from prefiltered data (ie. the mipmaps contain ready to use data for PBR reflection)
     * @param rootUrl defines the url where the file to load is located
     * @param scene defines the current scene
     * @param lodScale defines scale to apply to the mip map selection
     * @param lodOffset defines offset to apply to the mip map selection
     * @param onLoad defines an optional callback raised when the texture is loaded
     * @param onError defines an optional callback raised if there is an issue to load the texture
     * @param format defines the format of the data
     * @param forcedExtension defines the extension to use to pick the right loader
     * @param createPolynomials defines wheter or not to create polynomails harmonics for the texture
     * @param buffer defines the data buffer to load instead of loading the rootUrl
     * @returns the cube texture as an InternalTexture
     */
    public override createPrefilteredCubeTexture(
        rootUrl: string,
        scene: Nullable<Scene>,
        lodScale: number,
        lodOffset: number,
        onLoad: Nullable<(internalTexture: Nullable<InternalTexture>) => void> = null,
        onError: Nullable<(message?: string, exception?: any) => void> = null,
        format?: number,
        forcedExtension: any = null,
        createPolynomials: boolean = true,
        buffer: Nullable<ArrayBufferView> = null
    ): InternalTexture {
        const callback = (loadData: any) => {
            if (!loadData) {
                if (onLoad) {
                    onLoad(null);
                }
                return;
            }

            const texture = loadData.texture as InternalTexture;
            if (!createPolynomials) {
                texture._sphericalPolynomial = texture._sphericalPolynomial ?? new SphericalPolynomial();
            } else if (loadData.info.sphericalPolynomial) {
                texture._sphericalPolynomial = loadData.info.sphericalPolynomial;
            }
            texture._source = InternalTextureSource.CubePrefiltered;

            if (onLoad) {
                onLoad(texture);
            }
        };

        const texture = this.createCubeTexture(
            rootUrl,
            scene,
            null,
            false,
            callback,
            onError,
            format,
            forcedExtension,
            createPolynomials,
            lodScale,
            lodOffset,
            null,
            undefined,
            false,
            buffer
        );

        texture._isPrefiltered = true;

        return texture;
    }

    /**
     * Sets a texture to the according uniform.
     * @param channel The texture channel
     * @param unused unused parameter
     * @param texture The texture to apply
     * @param name The name of the uniform in the effect
     */
    public setTexture(channel: number, unused: Nullable<WebGLUniformLocation>, texture: Nullable<BaseTexture>, name: string): void {
        this._setTexture(channel, texture, false, false, name, name);
    }

    /**
     * Sets an array of texture to the WebGPU context
     * @param channel defines the channel where the texture array must be set
     * @param unused unused parameter
     * @param textures defines the array of textures to bind
     * @param name name of the channel
     */
    public setTextureArray(channel: number, unused: Nullable<WebGLUniformLocation>, textures: BaseTexture[], name: string): void {
        for (let index = 0; index < textures.length; index++) {
            this._setTexture(-1, textures[index], true, false, name + index.toString(), name);
        }
    }

    /**
     * @internal
     */
    public override _setTexture(
        channel: number,
        texture: Nullable<BaseTexture>,
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        isPartOfTextureArray = false,
        depthStencilTexture = false,
        name = "",
        baseName?: string
    ): boolean {
        // name == baseName for a texture that is not part of a texture array
        // Else, name is something like 'myTexture0' / 'myTexture1' / ... and baseName is 'myTexture'
        // baseName is used to look up the texture in the shaderProcessingContext.availableTextures map
        // name is used to look up the texture in the _currentMaterialContext.textures map
        baseName = baseName ?? name;
        if (this._currentEffect) {
            if (!texture) {
                this._currentMaterialContext.setTexture(name, null);
                return false;
            }

            // Video
            if ((<VideoTexture>texture).video) {
                (<VideoTexture>texture).update();
            } else if (texture.delayLoadState === Constants.DELAYLOADSTATE_NOTLOADED) {
                // Delay loading
                texture.delayLoad();
                return false;
            }

            let internalTexture: Nullable<InternalTexture>;
            if (depthStencilTexture) {
                internalTexture = (<RenderTargetTexture>texture).depthStencilTexture!;
            } else if (texture.isReady()) {
                internalTexture = <InternalTexture>texture.getInternalTexture();
            } else if (texture.isCube) {
                internalTexture = this.emptyCubeTexture;
            } else if (texture.is3D) {
                internalTexture = this.emptyTexture3D;
            } else if (texture.is2DArray) {
                internalTexture = this.emptyTexture2DArray;
            } else {
                internalTexture = this.emptyTexture;
            }

            if (internalTexture && !internalTexture.isMultiview) {
                // CUBIC_MODE and SKYBOX_MODE both require CLAMP_TO_EDGE.  All other modes use REPEAT.
                if (internalTexture.isCube && internalTexture._cachedCoordinatesMode !== texture.coordinatesMode) {
                    internalTexture._cachedCoordinatesMode = texture.coordinatesMode;

                    const textureWrapMode =
                        texture.coordinatesMode !== Constants.TEXTURE_CUBIC_MODE && texture.coordinatesMode !== Constants.TEXTURE_SKYBOX_MODE
                            ? Constants.TEXTURE_WRAP_ADDRESSMODE
                            : Constants.TEXTURE_CLAMP_ADDRESSMODE;
                    texture.wrapU = textureWrapMode;
                    texture.wrapV = textureWrapMode;
                }

                internalTexture._cachedWrapU = texture.wrapU;
                internalTexture._cachedWrapV = texture.wrapV;
                if (internalTexture.is3D) {
                    internalTexture._cachedWrapR = texture.wrapR;
                }

                this._setAnisotropicLevel(0, internalTexture, texture.anisotropicFilteringLevel);
            }

            this._setInternalTexture(name, internalTexture, baseName);
        }

        return true;
    }

    /**
     * @internal
     */
    public _setAnisotropicLevel(target: number, internalTexture: InternalTexture, anisotropicFilteringLevel: number) {
        if (internalTexture._cachedAnisotropicFilteringLevel !== anisotropicFilteringLevel) {
            internalTexture._cachedAnisotropicFilteringLevel = Math.min(anisotropicFilteringLevel, this._caps.maxAnisotropy);
        }
    }

    /**
     * @internal
     */
    public _bindTexture(channel: number, texture: Nullable<InternalTexture>, name: string): void {
        if (channel === undefined) {
            return;
        }

        this._setInternalTexture(name, texture);
    }

    /**
     * Generates the mipmaps for a texture
     * @param texture texture to generate the mipmaps for
     */
    public generateMipmaps(texture: InternalTexture): void {
        this._generateMipmaps(texture);
    }

    /**
     * Update a portion of an internal texture
     * @param texture defines the texture to update
     * @param imageData defines the data to store into the texture
     * @param xOffset defines the x coordinates of the update rectangle
     * @param yOffset defines the y coordinates of the update rectangle
     * @param width defines the width of the update rectangle
     * @param height defines the height of the update rectangle
     * @param faceIndex defines the face index if texture is a cube (0 by default)
     * @param lod defines the lod level to update (0 by default)
     * @param generateMipMaps defines whether to generate mipmaps or not
     */
    public updateTextureData(
        texture: InternalTexture,
        imageData: ArrayBufferView,
        xOffset: number,
        yOffset: number,
        width: number,
        height: number,
        faceIndex: number = 0,
        lod: number = 0,
        generateMipMaps = false
    ): void {
        let gpuTextureWrapper = texture._hardwareTexture as WebGPUHardwareTexture;

        if (!texture._hardwareTexture?.underlyingResource) {
            gpuTextureWrapper = this._textureHelper.createGPUTextureForInternalTexture(texture);
        }

        const data = new Uint8Array(imageData.buffer, imageData.byteOffset, imageData.byteLength);

        this._textureHelper.updateTexture(data, texture, width, height, texture.depth, gpuTextureWrapper.format, faceIndex, lod, texture.invertY, false, xOffset, yOffset);

        if (generateMipMaps) {
            this._generateMipmaps(texture);
        }
    }

    /**
     * @internal
     */
    public _uploadCompressedDataToTextureDirectly(
        texture: InternalTexture,
        internalFormat: number,
        width: number,
        height: number,
        imageData: ArrayBufferView,
        faceIndex: number = 0,
        lod: number = 0
    ) {
        let gpuTextureWrapper = texture._hardwareTexture as WebGPUHardwareTexture;

        if (!texture._hardwareTexture?.underlyingResource) {
            texture.format = internalFormat;
            gpuTextureWrapper = this._textureHelper.createGPUTextureForInternalTexture(texture, width, height);
        }

        const data = new Uint8Array(imageData.buffer, imageData.byteOffset, imageData.byteLength);

        texture._uploadedCompressedFormat = internalFormat;
        this._textureHelper.updateTexture(data, texture, width, height, texture.depth, gpuTextureWrapper.format, faceIndex, lod, false, false, 0, 0);
    }

    /**
     * @internal
     */
    public _uploadDataToTextureDirectly(
        texture: InternalTexture,
        imageData: ArrayBufferView,
        faceIndex: number = 0,
        lod: number = 0,
        babylonInternalFormat?: number,
        useTextureWidthAndHeight = false
    ): void {
        const lodMaxWidth = Math.round(Math.log(texture.width) * Math.LOG2E);
        const lodMaxHeight = Math.round(Math.log(texture.height) * Math.LOG2E);

        const width = useTextureWidthAndHeight ? texture.width : Math.pow(2, Math.max(lodMaxWidth - lod, 0));
        const height = useTextureWidthAndHeight ? texture.height : Math.pow(2, Math.max(lodMaxHeight - lod, 0));

        let gpuTextureWrapper = texture._hardwareTexture as WebGPUHardwareTexture;

        if (!texture._hardwareTexture?.underlyingResource) {
            gpuTextureWrapper = this._textureHelper.createGPUTextureForInternalTexture(texture, width, height);
            // A WebGPU texture keeps the format it is created with
            texture._uploadedCompressedFormat = null;
        }

        const data = new Uint8Array(imageData.buffer, imageData.byteOffset, imageData.byteLength);

        this._textureHelper.updateTexture(data, texture, width, height, texture.depth, gpuTextureWrapper.format, faceIndex, lod, texture.invertY, false, 0, 0);
    }

    /**
     * @internal
     */
    public _uploadArrayBufferViewToTexture(texture: InternalTexture, imageData: ArrayBufferView, faceIndex: number = 0, lod: number = 0): void {
        this._uploadDataToTextureDirectly(texture, imageData, faceIndex, lod);
    }

    /**
     * @internal
     */
    public _uploadImageToTexture(texture: InternalTexture, image: HTMLImageElement | ImageBitmap, faceIndex: number = 0, lod: number = 0) {
        let gpuTextureWrapper = texture._hardwareTexture as WebGPUHardwareTexture;

        if (!texture._hardwareTexture?.underlyingResource) {
            gpuTextureWrapper = this._textureHelper.createGPUTextureForInternalTexture(texture);
            // A WebGPU texture keeps the format it is created with
            texture._uploadedCompressedFormat = null;
        }

        if (typeof HTMLImageElement !== "undefined" && image instanceof HTMLImageElement) {
            // eslint-disable-next-line no-throw-literal
            throw "WebGPU engine: HTMLImageElement not supported in _uploadImageToTexture!";
        }

        const bitmap = image; // in WebGPU we will always get an ImageBitmap, not an HTMLImageElement

        const width = Math.ceil(texture.width / (1 << lod));
        const height = Math.ceil(texture.height / (1 << lod));

        this._textureHelper.updateTexture(bitmap, texture, width, height, texture.depth, gpuTextureWrapper.format, faceIndex, lod, texture.invertY, false, 0, 0);
    }

    /**
     * Reads pixels from the current frame buffer. Please note that this function can be slow
     * @param x defines the x coordinate of the rectangle where pixels must be read
     * @param y defines the y coordinate of the rectangle where pixels must be read
     * @param width defines the width of the rectangle where pixels must be read
     * @param height defines the height of the rectangle where pixels must be read
     * @param _hasAlpha defines whether the output should have alpha or not (defaults to true)
     * @param flushRenderer true to flush the renderer from the pending commands before reading the pixels
     * @param data defines the data to fill with the read pixels (if not provided, a new one will be created)
     * @returns a ArrayBufferView promise (Uint8Array) containing RGBA colors
     */
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    public readPixels(x: number, y: number, width: number, height: number, _hasAlpha = true, flushRenderer = true, data: Nullable<Uint8Array> = null): Promise<ArrayBufferView> {
        if (this._lazyClearPending) {
            // the current render target is read, whatever the render pass in progress
            this._flushLazyClearOfCurrentRenderTarget();
        }

        const renderPassWrapper = this._getCurrentRenderPassWrapper();
        const hardwareTexture = renderPassWrapper.colorAttachmentGPUTextures[0];
        if (!hardwareTexture) {
            // we are calling readPixels for a render pass with no color texture bound
            return Promise.resolve(new Uint8Array(0));
        }
        const gpuTexture = hardwareTexture.underlyingResource;
        const gpuTextureFormat = hardwareTexture.format;
        if (!gpuTexture) {
            // we are calling readPixels before startMainRenderPass has been called and no RTT is bound, so swapChainTexture is not setup yet!
            return Promise.resolve(new Uint8Array(0));
        }
        if (flushRenderer) {
            this.flushFramebuffer();
        }
        return this._textureHelper.readPixels(gpuTexture, x, y, width, height, gpuTextureFormat, undefined, undefined, data);
    }

    //------------------------------------------------------------------------------
    //                              Frame management
    //------------------------------------------------------------------------------

    private _measureFps(): void {
        this._performanceMonitor.sampleFrame();
        this._fps = this._performanceMonitor.averageFPS;
        this._deltaTime = this._performanceMonitor.instantaneousFrameTime || 0;
    }

    private _performanceMonitor = new PerformanceMonitor();
    /**
     * Gets the performance monitor attached to this engine
     * @see https://doc.babylonjs.com/features/featuresDeepDive/scene/optimize_your_scene#engineinstrumentation
     */
    public get performanceMonitor(): PerformanceMonitor {
        return this._performanceMonitor;
    }

    /**
     * The most frames the GPU may have in flight when a frame starts, that frame included (0, the default: no limit).
     * A frame over the limit is not started, and the render loop asks again at the next animation frame. With 2, a frame starts
     * once the GPU has finished every frame but the previous one. Without a limit, a page whose GPU work takes longer than its
     * frame can queue that work far ahead of the GPU, and the screen then shows frames that far behind
     */
    public maxFramesInFlight = 0;

    private _framesInFlight = 0;
    private _framesInFlightDevice: Nullable<GPUDevice> = null;
    private _framesInFlightDone: Nullable<() => void> = null;

    protected override _processFrame(timestamp?: number, suppressRendering = false) {
        if (this.maxFramesInFlight > 0 && this._framesInFlightDevice === this._device && this._framesInFlight >= this.maxFramesInFlight) {
            // nothing of the frame has started and maxFPS has not counted it
            this._frameHandler = 0;
            return;
        }
        super._processFrame(timestamp, suppressRendering);
    }

    /**
     * Begin a new frame
     */
    public override beginFrame(): void {
        // The depth clear of a resize is not a frame of the application: the time since the last frame belongs to the next one
        const isFrame = !this._timestampQuery.framesSuspended;

        this._timestampQuery.startFrame(this._uploadEncoder);
        if (isFrame) {
            this._measureFps();
        }
        if (this._snapshotRecordAgain) {
            this._snapshotRecordAgain = false;
            if (this._snapshotRendering.enabled) {
                this._snapshotRendering.reset();
            }
        }
        if (isFrame) {
            super.beginFrame();
        }
    }

    /**
     * End the current frame
     */
    public override endFrame() {
        if (this._lazyClearPending) {
            // the frame is presented with its target cleared
            this._flushLazyClear();
        }

        this._endCurrentRenderPass();

        if (this._snapshotHeldBack) {
            // draws were held back for their mesh, and no pipeline the snapshot waits for will record it again: record the next frame
            this._snapshotHeldBack = false;
            if (this._snapshotPendingPipelines.size === 0) {
                this._snapshotRendering.invalidateRecording();
            }
        }

        this._snapshotRendering.endFrame();

        this._timestampQuery.endFrame(this._renderEncoder);
        this._timestampIndex = 0;
        this._internalFrameCounter = 0;

        this.flushFramebuffer(true);

        const isFrame = !this._timestampQuery.framesSuspended;
        if (isFrame && this.maxFramesInFlight > 0) {
            this._countFrameInFlight();
        }

        this._textureHelper.destroyDeferredTextures();
        this._bufferManager.destroyDeferredBuffers();

        this.countersLastFrame.numEnableEffects = this._counters.numEnableEffects;
        this.countersLastFrame.numEnableDrawWrapper = this._counters.numEnableDrawWrapper;
        this.countersLastFrame.numBundleCreationNonCompatMode = this._counters.numBundleCreationNonCompatMode;
        this.countersLastFrame.numBundleReuseNonCompatMode = this._counters.numBundleReuseNonCompatMode;
        this._counters.numEnableEffects = 0;
        this._counters.numEnableDrawWrapper = 0;
        this._counters.numBundleCreationNonCompatMode = 0;
        this._counters.numBundleReuseNonCompatMode = 0;

        this._cacheRenderPipeline.endFrame();
        this._cacheBindGroups.endFrame();

        if (isFrame) {
            super.endFrame();
        }
    }

    // The frame is on the GPU until the GPU has done all the work submitted so far: its intermediate flushes too
    private _countFrameInFlight(): void {
        const device = this._device;
        if (this._framesInFlightDevice !== device) {
            // a new device: the frames of the lost one are not on it
            this._framesInFlightDevice = device;
            this._framesInFlight = 0;
            // one handler for all the frames of the device
            this._framesInFlightDone = () => {
                if (this._framesInFlightDevice === device) {
                    this._framesInFlight--;
                }
            };
        }
        this._framesInFlight++;
        const done = this._framesInFlightDone!;
        // eslint-disable-next-line github/no-then
        device.queue.onSubmittedWorkDone().then(done, done);
    }

    /**Gets driver info if available */
    public extractDriverInfo() {
        return "";
    }

    /**
     * @internal Resolves once the commands recorded until now are submitted, by the next flushFramebuffer (from endFrame or not),
     * or once the device is lost or the engine disposed. The waits of one submission share one promise.
     * @returns a promise resolved after the next submission
     */
    // eslint-disable-next-line no-restricted-syntax, @typescript-eslint/promise-function-async -- every wait of a submission shares this one promise, where an async method would make one per wait
    public _whenSubmittedAsync(): Promise<void> {
        if (!this._submitted) {
            this._submitted = new Promise<void>((resolve) => {
                this._resolveSubmitted = resolve;
            });
        }
        return this._submitted;
    }

    private _notifySubmitted(): void {
        const resolve = this._resolveSubmitted;
        if (resolve) {
            this._submitted = null;
            this._resolveSubmitted = null;
            resolve();
        }
    }

    /**
     * Force a WebGPU flush (ie. a flush of all waiting commands)
     * @internal @param _fromEndFrame defines whether the flush is triggered from endFrame or not (default: false)
     */
    public flushFramebuffer(_fromEndFrame = false): void {
        if (this._lazyClearPending) {
            // what is submitted holds the clears recorded until now (see lazyClear): a read submitted on its own comes after them
            this._flushLazyClear();
        }

        // we need to end the current render pass (main or rtt) if any as we are not allowed to submit the command buffers when being in a pass
        this._endCurrentRenderPass();

        this._debugPopBeforeEndOfEncoder();

        this._commandBuffers[0] = this._uploadEncoder.finish();
        this._commandBuffers[1] = this._renderEncoder.finish();

        this._device.queue.submit(this._commandBuffers);
        this._submissionCount++;
        this._notifySubmitted();

        const frameCounter = this._internalFrameCounter++;

        // If flushFramebuffer is called from endFrame, it means the encoders are created for the next frame, but because frameId is not yet incremented at the time of the call, we use frameId + 1
        this._uploadEncoderDescriptor.label = `[${_fromEndFrame ? this.frameId + 1 : this.frameId}|${frameCounter}] - UploadEncoder`;
        this._renderEncoderDescriptor.label = `[${_fromEndFrame ? this.frameId + 1 : this.frameId}|${frameCounter}] - RenderEncoder`;

        this._uploadEncoder = this._device.createCommandEncoder(this._uploadEncoderDescriptor);
        this._renderEncoder = this._device.createCommandEncoder(this._renderEncoderDescriptor);

        if (_fromEndFrame) {
            this._debugMarkersEncoderGroups.length = 0;
            this._debugMarkersPassGroups.length = 0;
        } else {
            this._debugPushAfterStartOfEncoder();
        }

        this._textureHelper.setCommandEncoder(this._uploadEncoder);

        this._bundleList.reset();
    }

    /** @internal */
    public _currentFrameBufferIsDefaultFrameBuffer() {
        return this._currentPassIsMainPass();
    }

    //------------------------------------------------------------------------------
    //                              Render Pass
    //------------------------------------------------------------------------------

    private _getViewWithBaseArrayLayer(gpuTexture: GPUTexture, baseDescriptor: GPUTextureViewDescriptor, baseArrayLayer: number): GPUTextureView {
        if ((baseDescriptor.baseArrayLayer ?? 0) === baseArrayLayer) {
            return this._cacheTextureViews.getView(gpuTexture, baseDescriptor);
        }

        TempTextureViewDescriptor.label = baseDescriptor.label;
        TempTextureViewDescriptor.format = baseDescriptor.format;
        TempTextureViewDescriptor.dimension = baseDescriptor.dimension;
        TempTextureViewDescriptor.aspect = baseDescriptor.aspect;
        TempTextureViewDescriptor.baseMipLevel = baseDescriptor.baseMipLevel;
        TempTextureViewDescriptor.mipLevelCount = baseDescriptor.mipLevelCount;
        TempTextureViewDescriptor.baseArrayLayer = baseArrayLayer;
        TempTextureViewDescriptor.arrayLayerCount = baseDescriptor.arrayLayerCount;
        TempTextureViewDescriptor.usage = baseDescriptor.usage;
        TempTextureViewDescriptor.swizzle = baseDescriptor.swizzle;
        return this._cacheTextureViews.getView(gpuTexture, TempTextureViewDescriptor);
    }

    private _getColorMSAAIndex(texture: RenderTargetWrapper, faceIndex: number, layer: number): number {
        return texture.is3D ? layer : texture.isCube ? layer * 6 + faceIndex : layer;
    }

    private _isColorSubresourceValid(texture: RenderTargetWrapper, gpuTexture: GPUTexture, msaaIndex: number, lodLevel: number): boolean {
        if (msaaIndex < 0 || lodLevel < 0) {
            return false;
        }
        if (typeof gpuTexture.mipLevelCount === "number" && lodLevel >= gpuTexture.mipLevelCount) {
            return false;
        }
        if (typeof gpuTexture.depthOrArrayLayers === "number") {
            const layerLimit = texture.is3D ? Math.max(1, gpuTexture.depthOrArrayLayers >> lodLevel) : gpuTexture.depthOrArrayLayers;
            if (msaaIndex >= layerLimit) {
                return false;
            }
        }
        return true;
    }

    private _doesExistingMSAATextureMatch(msaaTexture: GPUTexture, expectedSampleCount: number, destinationGpuTexture: GPUTexture, checkFormat: boolean, lodLevel = 0): boolean {
        const normalizedExpectedSampleCount = WebGPUTextureHelper.GetSample(expectedSampleCount);
        if (normalizedExpectedSampleCount <= 1 || (typeof msaaTexture.sampleCount === "number" && msaaTexture.sampleCount !== normalizedExpectedSampleCount)) {
            return false;
        }
        if (checkFormat && msaaTexture.format && destinationGpuTexture.format && msaaTexture.format !== destinationGpuTexture.format) {
            return false;
        }
        if (typeof msaaTexture.width === "number" && typeof destinationGpuTexture.width === "number") {
            const expectedWidth = Math.max(1, destinationGpuTexture.width >> lodLevel);
            if (msaaTexture.width !== expectedWidth) {
                return false;
            }
        }
        if (typeof msaaTexture.height === "number" && typeof destinationGpuTexture.height === "number") {
            const expectedHeight = Math.max(1, destinationGpuTexture.height >> lodLevel);
            if (msaaTexture.height !== expectedHeight) {
                return false;
            }
        }
        return true;
    }

    private _doesMSAASlotMatchRenderedDestination(gpuWrapper: Nullable<WebGPUHardwareTexture>, index: number, destinationGpuTexture: GPUTexture): boolean {
        if (typeof gpuWrapper?._getMSAARenderedDestination !== "function") {
            return true;
        }
        return gpuWrapper._getMSAARenderedDestination(index) === destinationGpuTexture;
    }

    private _clearActiveMRTMSAAAttachments(): void {
        const list = this._activeMRTMSAAAttachments;
        const count = this._activeMRTMSAAAttachmentCount ?? 0;
        if (list) {
            for (let i = 0; i < count; i++) {
                const entry = list[i];
                entry.gpuWrapper = null;
                entry.gpuTexture = null;
                entry.msaaIndex = 0;
            }
        }
        this._activeMRTMSAAAttachmentCount = 0;
        this._activeMRTMSAAEnabledMask = 0;
        this._activeMRTMSAAWrittenMask = 0;
    }

    /** @internal */
    public _setActiveMRTMSAAEnabledMask(attachments: number[]): void {
        if (!this._currentRenderPass || !(this._activeMRTMSAAAttachmentCount > 0)) {
            return;
        }
        const count = Math.min(attachments.length, this._activeMRTMSAAAttachmentCount);
        let mask = 0;
        for (let i = 0; i < count; i++) {
            if (attachments[i] !== 0) {
                mask |= 1 << i;
            }
        }
        this._activeMRTMSAAEnabledMask = mask;
    }

    /** @internal */
    public _stampActiveMRTMSAAWrittenMask(mask: number): void {
        if (!mask || !this._currentRenderPass || !this._activeMRTMSAAAttachments) {
            return;
        }
        const count = this._activeMRTMSAAAttachmentCount ?? 0;
        const writtenMask = this._activeMRTMSAAWrittenMask ?? 0;
        const newlyWritten = mask & ~writtenMask;
        if (newlyWritten === 0) {
            return;
        }
        this._activeMRTMSAAWrittenMask = writtenMask | newlyWritten;
        for (let i = 0; i < count; i++) {
            if ((newlyWritten & (1 << i)) === 0) {
                continue;
            }
            const entry = this._activeMRTMSAAAttachments[i];
            if (entry.gpuWrapper && entry.gpuTexture) {
                entry.gpuWrapper._setMSAARenderedDestination?.(entry.gpuTexture, entry.msaaIndex);
            }
        }
    }

    private _markActiveMRTMSAASlotsWritten(recordIntoBundleList: boolean): void {
        const enabledMask = this._activeMRTMSAAEnabledMask;
        if (!enabledMask) {
            return;
        }
        if (recordIntoBundleList && this._snapshotRendering?.record && this._bundleList) {
            this._bundleList.mrtWrittenAttachmentMask |= enabledMask;
        }
        const newlyWritten = enabledMask & ~this._activeMRTMSAAWrittenMask;
        if (newlyWritten !== 0) {
            this._stampActiveMRTMSAAWrittenMask(newlyWritten);
        }
    }

    private _clearStaleColorRenderHistory(rtWrapper: WebGPURenderTargetWrapper): void {
        this._clearUnresolvedColorSubresources(rtWrapper);
        rtWrapper._lastRenderedColorFaceIndex = 0;
        rtWrapper._lastRenderedColorLodLevel = 0;
        rtWrapper._lastRenderedColorLayer = 0;
        rtWrapper._lastRenderedColorTexture = null;
        rtWrapper._lastRenderedColorGpuTexture = null;
        rtWrapper._lastRenderedColorMsaaTexture = null;
    }

    private _clearStaleDepthRenderHistory(rtWrapper: WebGPURenderTargetWrapper): void {
        this._clearUnresolvedDepthLayers(rtWrapper);
        rtWrapper._lastRenderedDepthLayer = 0;
        rtWrapper._lastRenderedDepthTexture = null;
        rtWrapper._lastRenderedDepthGpuTexture = null;
        rtWrapper._lastRenderedDepthMsaaTexture = null;
    }

    private _hasValidColorRenderHistory(
        rtWrapper: WebGPURenderTargetWrapper,
        colorTexture: Nullable<InternalTexture>,
        colorWrapper: WebGPUHardwareTexture,
        colorGpuTexture: GPUTexture
    ): boolean {
        const hasMSAATexture = typeof colorWrapper._hasMSAATexture === "function";
        const pendingColors = rtWrapper._unresolvedColorSubresources;
        const pendingColorCount = rtWrapper._unresolvedColorSubresourceCount ?? 0;
        if (pendingColors && pendingColorCount > 0) {
            for (let i = 0; i < pendingColorCount; i++) {
                const entry = pendingColors[i];
                if (entry.texture !== colorTexture || entry.gpuTexture !== colorGpuTexture) {
                    continue;
                }
                const msaaIndex = this._getColorMSAAIndex(rtWrapper, entry.faceIndex, entry.layer);
                if (hasMSAATexture && entry.msaaTexture && !colorWrapper._hasMSAATexture(entry.msaaTexture, msaaIndex)) {
                    continue;
                }
                if (this._doesMSAASlotMatchRenderedDestination(colorWrapper, msaaIndex, colorGpuTexture)) {
                    return true;
                }
            }
            return false;
        }
        if (!rtWrapper._lastRenderedColorTexture) {
            return true;
        }
        if (rtWrapper._lastRenderedColorTexture !== colorTexture || rtWrapper._lastRenderedColorGpuTexture !== colorGpuTexture) {
            return false;
        }
        const lastMsaaIndex = this._getColorMSAAIndex(rtWrapper, rtWrapper._lastRenderedColorFaceIndex, rtWrapper._lastRenderedColorLayer);
        if (hasMSAATexture && (!rtWrapper._lastRenderedColorMsaaTexture || !colorWrapper._hasMSAATexture(rtWrapper._lastRenderedColorMsaaTexture, lastMsaaIndex))) {
            return false;
        }
        return this._doesMSAASlotMatchRenderedDestination(colorWrapper, lastMsaaIndex, colorGpuTexture);
    }

    private _hasValidDepthRenderHistory(
        rtWrapper: WebGPURenderTargetWrapper,
        depthTexture: Nullable<InternalTexture>,
        depthWrapper: WebGPUHardwareTexture,
        depthGpuTexture: GPUTexture
    ): boolean {
        const hasMSAATexture = typeof depthWrapper._hasMSAATexture === "function";
        const pendingDepthLayers = rtWrapper._unresolvedDepthLayers;
        const pendingDepthCount = rtWrapper._unresolvedDepthLayerCount ?? 0;
        if (pendingDepthLayers && pendingDepthCount > 0) {
            for (let i = 0; i < pendingDepthCount; i++) {
                const entry = pendingDepthLayers[i];
                if (entry.texture !== depthTexture || entry.gpuTexture !== depthGpuTexture) {
                    continue;
                }
                const depthLayer = depthTexture?.isCube
                    ? this._getDepthAttachmentBaseArrayLayer(depthTexture, entry.layer % 6, Math.floor(entry.layer / 6))
                    : this._getDepthAttachmentBaseArrayLayer(depthTexture, 0, entry.layer);
                if (hasMSAATexture && entry.msaaTexture && !depthWrapper._hasMSAATexture(entry.msaaTexture, depthLayer)) {
                    continue;
                }
                if (this._doesMSAASlotMatchRenderedDestination(depthWrapper, depthLayer, depthGpuTexture)) {
                    return true;
                }
            }
            return false;
        }
        if (!rtWrapper._lastRenderedDepthTexture) {
            return true;
        }
        if (rtWrapper._lastRenderedDepthTexture !== depthTexture || rtWrapper._lastRenderedDepthGpuTexture !== depthGpuTexture) {
            return false;
        }
        const lastDepthLayer = depthTexture?.isCube
            ? this._getDepthAttachmentBaseArrayLayer(depthTexture, rtWrapper._lastRenderedDepthLayer % 6, Math.floor(rtWrapper._lastRenderedDepthLayer / 6))
            : this._getDepthAttachmentBaseArrayLayer(depthTexture, 0, rtWrapper._lastRenderedDepthLayer);
        if (hasMSAATexture && (!rtWrapper._lastRenderedDepthMsaaTexture || !depthWrapper._hasMSAATexture(rtWrapper._lastRenderedDepthMsaaTexture, lastDepthLayer))) {
            return false;
        }
        return this._doesMSAASlotMatchRenderedDestination(depthWrapper, lastDepthLayer, depthGpuTexture);
    }

    private _getDepthAttachmentBaseArrayLayer(depthStencilTexture: Nullable<InternalTexture>, faceIndex: number, layer: number): number {
        if (!depthStencilTexture || depthStencilTexture.is3D) {
            return 0;
        }
        if (depthStencilTexture.isCube) {
            return depthStencilTexture.is2DArray ? layer * 6 + faceIndex : faceIndex;
        }
        const gpuDepthTexture = (depthStencilTexture._hardwareTexture as Nullable<WebGPUHardwareTexture>)?.underlyingResource;
        if (gpuDepthTexture && typeof gpuDepthTexture.depthOrArrayLayers === "number") {
            return gpuDepthTexture.depthOrArrayLayers > 1 ? layer : 0;
        }
        if (depthStencilTexture.is2DArray) {
            return depthStencilTexture.depth === 1 ? 0 : layer;
        }
        return 0;
    }

    private _clearUnresolvedColorSubresources(rtWrapper: WebGPURenderTargetWrapper): void {
        const list = rtWrapper._unresolvedColorSubresources;
        const count = rtWrapper._unresolvedColorSubresourceCount ?? 0;
        if (list) {
            for (let i = 0; i < count; i++) {
                const entry = list[i];
                entry.texture = null;
                entry.gpuTexture = null;
                entry.msaaTexture = null;
            }
        }
        rtWrapper._unresolvedColorSubresourceCount = 0;
    }

    private _clearUnresolvedDepthLayers(rtWrapper: WebGPURenderTargetWrapper): void {
        const list = rtWrapper._unresolvedDepthLayers;
        const count = rtWrapper._unresolvedDepthLayerCount ?? 0;
        if (list) {
            for (let i = 0; i < count; i++) {
                const entry = list[i];
                entry.texture = null;
                entry.gpuTexture = null;
                entry.msaaTexture = null;
            }
        }
        rtWrapper._unresolvedDepthLayerCount = 0;
    }

    private _recordUnresolvedColorSubresource(
        rtWrapper: WebGPURenderTargetWrapper,
        faceIndex: number,
        lodLevel: number,
        layer: number,
        texture: InternalTexture,
        gpuTexture: GPUTexture,
        msaaTexture: GPUTexture
    ): void {
        let list = rtWrapper._unresolvedColorSubresources;
        let count = rtWrapper._unresolvedColorSubresourceCount ?? 0;
        if (!list) {
            list = [];
            rtWrapper._unresolvedColorSubresources = list;
            count = 0;
        } else if (count > 0 && (list[0].texture !== texture || list[0].gpuTexture !== gpuTexture)) {
            this._clearUnresolvedColorSubresources(rtWrapper);
            count = 0;
        }

        for (let i = 0; i < count; i++) {
            const entry = list[i];
            if (entry.faceIndex === faceIndex && entry.lodLevel === lodLevel && entry.layer === layer) {
                entry.msaaTexture = msaaTexture;
                return;
            }
        }

        const slot = list[count];
        if (slot) {
            slot.faceIndex = faceIndex;
            slot.lodLevel = lodLevel;
            slot.layer = layer;
            slot.texture = texture;
            slot.gpuTexture = gpuTexture;
            slot.msaaTexture = msaaTexture;
        } else {
            list.push({ faceIndex, lodLevel, layer, texture, gpuTexture, msaaTexture });
        }
        rtWrapper._unresolvedColorSubresourceCount = count + 1;
    }

    private _removeUnresolvedColorSubresource(
        rtWrapper: WebGPURenderTargetWrapper,
        faceIndex: number,
        lodLevel: number,
        layer: number,
        texture: InternalTexture,
        gpuTexture: GPUTexture
    ): void {
        const list = rtWrapper._unresolvedColorSubresources;
        const count = rtWrapper._unresolvedColorSubresourceCount ?? 0;
        if (!list || count === 0) {
            return;
        }
        if (list[0].texture !== texture || list[0].gpuTexture !== gpuTexture) {
            this._clearUnresolvedColorSubresources(rtWrapper);
            return;
        }

        for (let i = 0; i < count; i++) {
            const entry = list[i];
            if (entry.faceIndex === faceIndex && entry.lodLevel === lodLevel && entry.layer === layer) {
                const last = count - 1;
                for (let j = i; j < last; j++) {
                    const curr = list[j];
                    const next = list[j + 1];
                    curr.faceIndex = next.faceIndex;
                    curr.lodLevel = next.lodLevel;
                    curr.layer = next.layer;
                    curr.texture = next.texture;
                    curr.gpuTexture = next.gpuTexture;
                    curr.msaaTexture = next.msaaTexture;
                }
                const tail = list[last];
                tail.texture = null;
                tail.gpuTexture = null;
                tail.msaaTexture = null;
                rtWrapper._unresolvedColorSubresourceCount = last;
                return;
            }
        }
    }

    private _recordUnresolvedDepthLayer(rtWrapper: WebGPURenderTargetWrapper, layer: number, texture: InternalTexture, gpuTexture: GPUTexture, msaaTexture: GPUTexture): void {
        let list = rtWrapper._unresolvedDepthLayers;
        let count = rtWrapper._unresolvedDepthLayerCount ?? 0;
        if (!list) {
            list = [];
            rtWrapper._unresolvedDepthLayers = list;
            count = 0;
        } else if (count > 0 && (list[0].texture !== texture || list[0].gpuTexture !== gpuTexture)) {
            this._clearUnresolvedDepthLayers(rtWrapper);
            count = 0;
        }

        for (let i = 0; i < count; i++) {
            const entry = list[i];
            if (entry.layer === layer) {
                entry.msaaTexture = msaaTexture;
                return;
            }
        }

        const slot = list[count];
        if (slot) {
            slot.layer = layer;
            slot.texture = texture;
            slot.gpuTexture = gpuTexture;
            slot.msaaTexture = msaaTexture;
        } else {
            list.push({ layer, texture, gpuTexture, msaaTexture });
        }
        rtWrapper._unresolvedDepthLayerCount = count + 1;
    }

    private _hasColorAttachment(rtWrapper: WebGPURenderTargetWrapper): boolean {
        if (rtWrapper._attachments && rtWrapper.isMulti) {
            const textures = rtWrapper.textures;
            if (!textures) {
                return false;
            }
            const attachmentCount =
                this._currentRenderTarget === rtWrapper && this._mrtAttachments && this._mrtAttachments.length > 0
                    ? this._mrtAttachments.length
                    : (rtWrapper._defaultAttachments?.length ?? rtWrapper._attachments.length);
            for (let i = 0; i < attachmentCount; i++) {
                if ((textures[i]?._hardwareTexture as Nullable<WebGPUHardwareTexture>)?.underlyingResource) {
                    return true;
                }
            }
            return false;
        }
        return !!(rtWrapper.texture?._hardwareTexture as Nullable<WebGPUHardwareTexture>)?.underlyingResource;
    }

    /** @internal */
    public _startRenderTargetRenderPass(
        renderTargetWrapper: RenderTargetWrapper,
        setClearStates: boolean,
        clearColor: Nullable<IColor4Like>,
        clearDepth: boolean,
        clearStencil: boolean,
        isColorResolvePass = false
    ) {
        this._endCurrentRenderPass();
        this._clearActiveMRTMSAAAttachments();

        const rtWrapper = renderTargetWrapper as WebGPURenderTargetWrapper;
        const sampleCount = renderTargetWrapper.samples;
        const useMSAA = sampleCount > 1;

        const depthStencilTexture = rtWrapper._depthStencilTexture;
        const gpuDepthStencilWrapper = depthStencilTexture?._hardwareTexture as Nullable<WebGPUHardwareTexture>;
        const gpuDepthStencilTexture = gpuDepthStencilWrapper?.underlyingResource;

        // We use the MSAA texture format first (if available) to determine if it has a stencil aspect or not because, for MSAA depth textures,
        // the format of the "resolve" texture (gpuDepthStencilWrapper.format) is a single red channel format, not a depth-stencil format.

        let depthStencilView: GPUTextureView | undefined;
        let format: GPUTextureFormat | undefined;
        if (!isColorResolvePass && depthStencilTexture && gpuDepthStencilWrapper) {
            const baseDepthDesc = this._rttRenderPassWrapper.depthAttachmentViewDescriptor!;
            const boundFaceIndex = this._rttRenderPassWrapper.boundFaceIndex;
            const boundLayer = this._rttRenderPassWrapper.boundLayer;
            let depthLayerIndex: number;
            if (boundFaceIndex !== undefined || boundLayer !== undefined) {
                depthLayerIndex = this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, boundFaceIndex ?? 0, boundLayer ?? 0);
            } else {
                const rawDepthLayer = baseDepthDesc?.baseArrayLayer ?? 0;
                depthLayerIndex = depthStencilTexture.isCube
                    ? this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, rawDepthLayer % 6, Math.floor(rawDepthLayer / 6))
                    : this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, 0, rawDepthLayer);
            }

            if (useMSAA) {
                const gpuMSAATexture = gpuDepthStencilWrapper.getMSAATexture(sampleCount, depthLayerIndex);

                depthStencilView = gpuMSAATexture ? this._getViewWithBaseArrayLayer(gpuMSAATexture, baseDepthDesc, 0) : undefined;
                format = gpuMSAATexture?.format;
                if (gpuMSAATexture && gpuDepthStencilTexture && !rtWrapper.depthReadOnly) {
                    gpuDepthStencilWrapper._setMSAARenderedDestination?.(gpuDepthStencilTexture, depthLayerIndex);
                    this._recordUnresolvedDepthLayer(rtWrapper, depthLayerIndex, depthStencilTexture, gpuDepthStencilTexture, gpuMSAATexture);
                    rtWrapper._lastRenderedDepthLayer = depthLayerIndex;
                    rtWrapper._lastRenderedDepthTexture = depthStencilTexture;
                    rtWrapper._lastRenderedDepthGpuTexture = gpuDepthStencilTexture;
                    rtWrapper._lastRenderedDepthMsaaTexture = gpuMSAATexture;
                    rtWrapper._depthResolveInvalidated = false;
                }
            }

            if (!depthStencilView && gpuDepthStencilTexture) {
                depthStencilView = this._getViewWithBaseArrayLayer(gpuDepthStencilTexture, baseDepthDesc, depthLayerIndex);
            }

            if (!format) {
                format = gpuDepthStencilWrapper.format;
            }
        }

        const depthTextureHasStencil = format ? WebGPUTextureHelper.HasStencilAspect(format) : false;
        const depthTextureHasDepth = format ? WebGPUTextureHelper.HasDepthAspect(format) : false;

        const colorAttachments: (GPURenderPassColorAttachment | null)[] = [];

        if (this.useReverseDepthBuffer) {
            this.setDepthFunctionToGreaterOrEqual();
        }

        const clearColorForIntegerRt = TempColor4;
        const clearColorForSignedIntegerRt = TempColor4SignedInteger;
        if (clearColor) {
            clearColorForIntegerRt.r = clearColor.r * 255;
            clearColorForIntegerRt.g = clearColor.g * 255;
            clearColorForIntegerRt.b = clearColor.b * 255;
            clearColorForIntegerRt.a = clearColor.a * 255;
            clearColorForSignedIntegerRt.r = Math.round(clearColor.r);
            clearColorForSignedIntegerRt.g = Math.round(clearColor.g);
            clearColorForSignedIntegerRt.b = Math.round(clearColor.b);
            clearColorForSignedIntegerRt.a = Math.round(clearColor.a);
        }

        const mustClearColor = setClearStates && clearColor;
        const mustClearDepth = setClearStates && clearDepth;
        const mustClearStencil = setClearStates && clearStencil;

        if (rtWrapper._attachments && rtWrapper.isMulti) {
            // multi render targets
            if (!this._mrtAttachments || this._mrtAttachments.length === 0) {
                this._mrtAttachments = rtWrapper._defaultAttachments;
            }
            const activeMRTMSAAAttachments = useMSAA && !isColorResolvePass ? (this._activeMRTMSAAAttachments ||= []) : null;
            let activeMRTMSAAEnabledMask = 0;
            let activeMRTMSAAWrittenMask = 0;
            for (let i = 0; i < this._mrtAttachments.length; ++i) {
                const index = this._mrtAttachments[i]; // if index == 0 it means the texture should not be written to => at render pass creation time, it means we should not clear it
                const mrtTexture = rtWrapper.textures![i];
                const gpuMRTWrapper = mrtTexture?._hardwareTexture as Nullable<WebGPUHardwareTexture>;
                const gpuMRTTexture = gpuMRTWrapper?.underlyingResource;
                if (activeMRTMSAAAttachments) {
                    let slot = activeMRTMSAAAttachments[i];
                    if (!slot) {
                        slot = { gpuWrapper: null, gpuTexture: null, msaaIndex: 0 };
                        activeMRTMSAAAttachments.push(slot);
                    } else {
                        slot.gpuWrapper = null;
                        slot.gpuTexture = null;
                        slot.msaaIndex = 0;
                    }
                    if (index !== 0) {
                        activeMRTMSAAEnabledMask |= 1 << i;
                    }
                }
                if (gpuMRTWrapper && gpuMRTTexture) {
                    const depthSlice = mrtTexture.is3D ? (rtWrapper.layerIndices?.[i] ?? 0) : undefined;
                    const baseArrayLayer = rtWrapper.getBaseArrayLayer(i);
                    const msaaIndex = mrtTexture.is3D ? (depthSlice ?? 0) : baseArrayLayer;
                    const gpuMSAATexture = useMSAA ? gpuMRTWrapper.getMSAATexture(sampleCount, msaaIndex) : undefined;
                    if (gpuMSAATexture && !isColorResolvePass) {
                        if (activeMRTMSAAAttachments) {
                            const slot = activeMRTMSAAAttachments[i];
                            slot.gpuWrapper = gpuMRTWrapper;
                            slot.gpuTexture = gpuMRTTexture;
                            slot.msaaIndex = msaaIndex;
                        }
                        if (index !== 0 && mustClearColor) {
                            activeMRTMSAAWrittenMask |= 1 << i;
                            gpuMRTWrapper._setMSAARenderedDestination?.(gpuMRTTexture, msaaIndex);
                        }
                    }

                    const viewDescriptor = {
                        ...this._rttRenderPassWrapper.colorAttachmentViewDescriptor!,
                        dimension: mrtTexture.is3D ? WebGPUConstants.TextureViewDimension.E3d : WebGPUConstants.TextureViewDimension.E2d,
                        format: gpuMRTWrapper.format,
                        baseArrayLayer,
                    };
                    const msaaViewDescriptor = {
                        ...this._rttRenderPassWrapper.colorAttachmentViewDescriptor!,
                        dimension: mrtTexture.is3D ? WebGPUConstants.TextureViewDimension.E3d : WebGPUConstants.TextureViewDimension.E2d,
                        format: gpuMRTWrapper.format,
                        baseArrayLayer: 0,
                    };
                    const isRtInteger = IsIntegerTextureFormat(mrtTexture.format);
                    const isRtUnsignedInteger = IsUnsignedIntegerTextureType(mrtTexture.type);

                    const colorTextureView = this._cacheTextureViews.getView(gpuMRTTexture, viewDescriptor);
                    const colorMSAATextureView = gpuMSAATexture ? this._cacheTextureViews.getView(gpuMSAATexture, msaaViewDescriptor) : undefined;

                    colorAttachments.push({
                        view: colorMSAATextureView ? colorMSAATextureView : colorTextureView,
                        resolveTarget: gpuMSAATexture && !rtWrapper.disableAutomaticMSAAResolve && rtWrapper.resolveMSAAColors ? colorTextureView : undefined,
                        depthSlice,
                        clearValue:
                            index !== 0 && mustClearColor ? (isRtInteger ? (isRtUnsignedInteger ? clearColorForIntegerRt : clearColorForSignedIntegerRt) : clearColor) : undefined,
                        loadOp: index !== 0 && mustClearColor ? WebGPUConstants.LoadOp.Clear : WebGPUConstants.LoadOp.Load,
                        storeOp: WebGPUConstants.StoreOp.Store,
                    });
                }
            }
            if (activeMRTMSAAAttachments) {
                this._activeMRTMSAAAttachmentCount = this._mrtAttachments.length;
                this._activeMRTMSAAEnabledMask = activeMRTMSAAEnabledMask;
                this._activeMRTMSAAWrittenMask = activeMRTMSAAWrittenMask;
            }
            this._cacheRenderPipeline.setMRT(rtWrapper.textures!, this._mrtAttachments.length);
            this._cacheRenderPipeline.setMRTAttachments(this._mrtAttachments);
        } else {
            // single render target
            const internalTexture = rtWrapper.texture;
            if (internalTexture) {
                const gpuWrapper = internalTexture._hardwareTexture as WebGPUHardwareTexture;
                const gpuTexture = gpuWrapper.underlyingResource!;
                const baseColorDesc = this._rttRenderPassWrapper.colorAttachmentViewDescriptor!;
                const depthSlice = rtWrapper.is3D ? this._rttRenderPassWrapper.colorAttachmentDepthSlice : undefined;
                const layerIndex = depthSlice ?? baseColorDesc.baseArrayLayer ?? 0;

                const gpuMSAATexture = useMSAA ? gpuWrapper.getMSAATexture(sampleCount, layerIndex) : undefined;
                const colorTextureView = this._cacheTextureViews.getView(gpuTexture, baseColorDesc);
                const colorMSAATextureView = gpuMSAATexture ? this._getViewWithBaseArrayLayer(gpuMSAATexture, baseColorDesc, 0) : undefined;
                const isRtInteger = IsIntegerTextureFormat(internalTexture.format);
                const isRtUnsignedInteger = IsUnsignedIntegerTextureType(internalTexture.type);
                const autoResolveColor = !!(gpuMSAATexture && !rtWrapper.disableAutomaticMSAAResolve && rtWrapper.resolveMSAAColors);

                if (gpuMSAATexture && !isColorResolvePass) {
                    gpuWrapper._setMSAARenderedDestination?.(gpuTexture, layerIndex);
                    const passLodLevel = baseColorDesc.baseMipLevel ?? 0;
                    let passFaceIndex = 0;
                    let passLayer: number;
                    if (rtWrapper.is3D) {
                        passLayer = depthSlice ?? 0;
                    } else if (rtWrapper.isCube) {
                        const baseLayer = baseColorDesc.baseArrayLayer ?? 0;
                        passFaceIndex = baseLayer % 6;
                        passLayer = Math.floor(baseLayer / 6);
                    } else {
                        passLayer = baseColorDesc.baseArrayLayer ?? 0;
                    }
                    rtWrapper._lastRenderedColorFaceIndex = passFaceIndex;
                    rtWrapper._lastRenderedColorLodLevel = passLodLevel;
                    rtWrapper._lastRenderedColorLayer = passLayer;
                    rtWrapper._lastRenderedColorTexture = internalTexture;
                    rtWrapper._lastRenderedColorGpuTexture = gpuTexture;
                    rtWrapper._lastRenderedColorMsaaTexture = gpuMSAATexture;
                    rtWrapper._colorResolveInvalidated = false;
                    if (!autoResolveColor) {
                        this._recordUnresolvedColorSubresource(rtWrapper, passFaceIndex, passLodLevel, passLayer, internalTexture, gpuTexture, gpuMSAATexture);
                    } else if (rtWrapper._unresolvedColorSubresourceCount) {
                        this._removeUnresolvedColorSubresource(rtWrapper, passFaceIndex, passLodLevel, passLayer, internalTexture, gpuTexture);
                    }
                }

                colorAttachments.push({
                    view: colorMSAATextureView ? colorMSAATextureView : colorTextureView,
                    resolveTarget: autoResolveColor ? colorTextureView : undefined,
                    depthSlice,
                    clearValue: mustClearColor ? (isRtInteger ? (isRtUnsignedInteger ? clearColorForIntegerRt : clearColorForSignedIntegerRt) : clearColor) : undefined,
                    loadOp: mustClearColor ? WebGPUConstants.LoadOp.Clear : WebGPUConstants.LoadOp.Load,
                    storeOp: WebGPUConstants.StoreOp.Store,
                });
            } else {
                colorAttachments.push(null);
            }
        }

        const frameCounter = this._internalFrameCounter++;

        this._rttRenderPassWrapper.renderPassDescriptor = {
            label: `[${this.frameId}|${frameCounter}] - ` + (renderTargetWrapper.label ?? "RTT") + " - RenderPass",
            colorAttachments,
            depthStencilAttachment:
                !isColorResolvePass && depthStencilTexture && gpuDepthStencilTexture
                    ? {
                          view: depthStencilView!,
                          depthClearValue: mustClearDepth ? (this.useReverseDepthBuffer ? this._clearReverseDepthValue : this._clearDepthValue) : undefined,
                          depthLoadOp: rtWrapper.depthReadOnly || !depthTextureHasDepth ? undefined : mustClearDepth ? WebGPUConstants.LoadOp.Clear : WebGPUConstants.LoadOp.Load,
                          depthStoreOp: rtWrapper.depthReadOnly || !depthTextureHasDepth ? undefined : WebGPUConstants.StoreOp.Store,
                          depthReadOnly: rtWrapper.depthReadOnly,
                          stencilClearValue: rtWrapper._depthStencilTextureWithStencil && mustClearStencil ? this._clearStencilValue : undefined,
                          stencilLoadOp:
                              rtWrapper.stencilReadOnly || !depthTextureHasStencil
                                  ? undefined
                                  : rtWrapper._depthStencilTextureWithStencil && mustClearStencil
                                    ? WebGPUConstants.LoadOp.Clear
                                    : WebGPUConstants.LoadOp.Load,
                          stencilStoreOp: rtWrapper.stencilReadOnly || !depthTextureHasStencil ? undefined : WebGPUConstants.StoreOp.Store,
                          stencilReadOnly: rtWrapper.stencilReadOnly,
                      }
                    : undefined,
            occlusionQuerySet: this._occlusionQuery?.hasQueries ? this._occlusionQuery.querySet : undefined,
        };
        this._timestampQuery.startPass(this._rttRenderPassWrapper.renderPassDescriptor, this._timestampIndex);
        this._currentRenderPass = this._renderEncoder.beginRenderPass(this._rttRenderPassWrapper.renderPassDescriptor);
        this._setRenderTargetPassExtent(rtWrapper);

        this._debugPushAfterStartOfEncoder();

        this._resetRenderPassStates();

        if (!gpuDepthStencilWrapper || !WebGPUTextureHelper.HasStencilAspect(gpuDepthStencilWrapper.format)) {
            this._stencilStateComposer.enabled = false;
        }
    }

    private _startMainRenderPass(setClearStates: boolean, clearColor?: Nullable<IColor4Like>, clearDepth?: boolean, clearStencil?: boolean): void {
        this._endCurrentRenderPass();
        this._clearActiveMRTMSAAAttachments();

        if (this.useReverseDepthBuffer) {
            this.setDepthFunctionToGreaterOrEqual();
        }

        const mustClearColor = setClearStates && clearColor;
        const mustClearDepth = setClearStates && clearDepth;
        const mustClearStencil = setClearStates && clearStencil;

        const frameCounter = this._internalFrameCounter++;

        this._mainRenderPassWrapper.renderPassDescriptor!.label = `[${this.frameId}|${frameCounter}] - MainRenderPass`;
        this._mainRenderPassWrapper.renderPassDescriptor!.colorAttachments[0]!.clearValue = mustClearColor ? clearColor : undefined;
        this._mainRenderPassWrapper.renderPassDescriptor!.colorAttachments[0]!.loadOp = mustClearColor ? WebGPUConstants.LoadOp.Clear : WebGPUConstants.LoadOp.Load;
        this._mainRenderPassWrapper.renderPassDescriptor!.depthStencilAttachment!.depthClearValue = mustClearDepth
            ? this.useReverseDepthBuffer
                ? this._clearReverseDepthValue
                : this._clearDepthValue
            : undefined;
        this._mainRenderPassWrapper.renderPassDescriptor!.depthStencilAttachment!.depthLoadOp = mustClearDepth ? WebGPUConstants.LoadOp.Clear : WebGPUConstants.LoadOp.Load;
        this._mainRenderPassWrapper.renderPassDescriptor!.depthStencilAttachment!.stencilClearValue = mustClearStencil ? this._clearStencilValue : undefined;
        this._mainRenderPassWrapper.renderPassDescriptor!.depthStencilAttachment!.stencilLoadOp = !this.isStencilEnable
            ? undefined
            : mustClearStencil
              ? WebGPUConstants.LoadOp.Clear
              : WebGPUConstants.LoadOp.Load;
        this._mainRenderPassWrapper.renderPassDescriptor!.occlusionQuerySet = this._occlusionQuery?.hasQueries ? this._occlusionQuery.querySet : undefined;

        const swapChainTexture = this._context.getCurrentTexture();
        this._mainRenderPassWrapper.colorAttachmentGPUTextures[0]!.set(swapChainTexture);

        // Resolve in case of MSAA
        if (this._options.antialias) {
            ViewDescriptorSwapChainAntialiasing.format = swapChainTexture.format;
            this._mainRenderPassWrapper.renderPassDescriptor!.colorAttachments[0]!.resolveTarget = swapChainTexture.createView(ViewDescriptorSwapChainAntialiasing);
        } else {
            ViewDescriptorSwapChain.format = swapChainTexture.format;
            this._mainRenderPassWrapper.renderPassDescriptor!.colorAttachments[0]!.view = swapChainTexture.createView(ViewDescriptorSwapChain);
        }

        this._timestampQuery.startPass(this._mainRenderPassWrapper.renderPassDescriptor!, this._timestampIndex);
        this._currentRenderPass = this._renderEncoder.beginRenderPass(this._mainRenderPassWrapper.renderPassDescriptor!);
        this._setMainPassExtent();

        this._debugPushAfterStartOfEncoder();

        this._setDepthTextureFormat(this._mainRenderPassWrapper);
        this._setColorFormat(this._mainRenderPassWrapper);

        this._resetRenderPassStates();

        if (!this._isStencilEnable) {
            this._stencilStateComposer.enabled = false;
        }
    }

    /**
     * Binds the frame buffer to the specified texture.
     * @param texture The render target wrapper to render to
     * @param faceIndex The face of the texture to render to in case of cube texture
     * @param requiredWidth The width of the target to render to
     * @param requiredHeight The height of the target to render to
     * @param forceFullscreenViewport Forces the viewport to be the entire texture/screen if true
     * @param lodLevel defines the lod level to bind to the frame buffer
     * @param layer defines the 2d array index to bind to frame buffer to
     */
    public bindFramebuffer(
        texture: RenderTargetWrapper,
        faceIndex: number = 0,
        requiredWidth?: number,
        requiredHeight?: number,
        forceFullscreenViewport?: boolean,
        lodLevel = 0,
        layer = 0
    ): void {
        this._bindFramebuffer(texture, faceIndex, requiredWidth, requiredHeight, forceFullscreenViewport, lodLevel, layer, true, true);
    }

    private _bindFramebuffer(
        texture: RenderTargetWrapper,
        faceIndex: number = 0,
        requiredWidth?: number,
        requiredHeight?: number,
        forceFullscreenViewport?: boolean,
        lodLevel = 0,
        layer = 0,
        startSnapshotPass = true,
        recordBoundSubresource = true
    ): void {
        const hardwareTexture = texture.texture?._hardwareTexture as Nullable<WebGPUHardwareTexture>;
        const subTarget = AbstractEngine._GetSubTarget(faceIndex, lodLevel, layer);

        if (this._lazyClearPending) {
            this._lazyClearBeforeBind(texture, subTarget);
        }
        if (this._currentRenderTarget) {
            this.unBindFramebuffer(this._currentRenderTarget);
        } else {
            this._endCurrentRenderPass();
        }
        this._currentRenderTarget = texture;
        this._currentSubTarget = subTarget;
        const depthStencilTexture = this._currentRenderTarget._depthStencilTexture;
        const depthBaseArrayLayer = this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, faceIndex, layer);
        if (recordBoundSubresource) {
            const rtWrapper = texture as WebGPURenderTargetWrapper;
            const colorGpuTexture = hardwareTexture?.underlyingResource ?? null;
            const depthWrapper = depthStencilTexture?._hardwareTexture as Nullable<WebGPUHardwareTexture>;
            const depthGpuTexture = depthWrapper?.underlyingResource ?? null;
            rtWrapper._hasBoundSubresource = true;
            rtWrapper._lastBoundFaceIndex = faceIndex;
            rtWrapper._lastBoundLodLevel = lodLevel;
            rtWrapper._lastBoundLayer = layer;
            rtWrapper._lastBoundColorTexture = colorGpuTexture ? texture.texture : null;
            rtWrapper._lastBoundColorGpuTexture = colorGpuTexture;
            rtWrapper._lastBoundDepthTexture = depthGpuTexture ? depthStencilTexture : null;
            rtWrapper._lastBoundDepthGpuTexture = depthGpuTexture;
            if (colorGpuTexture && typeof hardwareTexture?._getMSAARenderedDestination === "function") {
                if (!this._hasValidColorRenderHistory(rtWrapper, texture.texture, hardwareTexture, colorGpuTexture)) {
                    this._clearStaleColorRenderHistory(rtWrapper);
                }
                rtWrapper._colorResolveInvalidated = false;
            }
            if (depthGpuTexture && typeof depthWrapper?._getMSAARenderedDestination === "function") {
                if (!this._hasValidDepthRenderHistory(rtWrapper, depthStencilTexture, depthWrapper, depthGpuTexture)) {
                    this._clearStaleDepthRenderHistory(rtWrapper);
                }
                rtWrapper._depthResolveInvalidated = false;
            }
        }
        if (this._lazyClearPending) {
            this._updateLazyClearArmed();
        }

        this._rttRenderPassWrapper.colorAttachmentGPUTextures[0] = hardwareTexture;
        this._rttRenderPassWrapper.depthTextureFormat = depthStencilTexture ? WebGPUTextureHelper.GetWebGPUTextureFormat(-1, depthStencilTexture.format) : undefined;
        this._rttRenderPassWrapper.boundFaceIndex = faceIndex;
        this._rttRenderPassWrapper.boundLayer = layer;

        this._setDepthTextureFormat(this._rttRenderPassWrapper);
        this._setColorFormat(this._rttRenderPassWrapper);

        this._rttRenderPassWrapper.colorAttachmentViewDescriptor = {
            label: texture.label ? texture.label + " - Color Attachment View" : "RTT - Color Attachment View",
            format: this._colorFormat as GPUTextureFormat,
            dimension: texture.is3D ? WebGPUConstants.TextureViewDimension.E3d : WebGPUConstants.TextureViewDimension.E2d,
            mipLevelCount: 1,
            baseArrayLayer: texture.is3D ? 0 : texture.isCube ? layer * 6 + faceIndex : layer,
            baseMipLevel: lodLevel,
            arrayLayerCount: 1,
            aspect: WebGPUConstants.TextureAspect.All,
        };
        this._rttRenderPassWrapper.colorAttachmentDepthSlice = texture.is3D ? layer : undefined;

        this._rttRenderPassWrapper.depthAttachmentViewDescriptor = {
            label: texture.label ? texture.label + " - Depth Attachment View" : "RTT - Depth Attachment View",
            format: this._depthTextureFormat!,
            dimension: depthStencilTexture && depthStencilTexture.is3D ? WebGPUConstants.TextureViewDimension.E3d : WebGPUConstants.TextureViewDimension.E2d,
            mipLevelCount: 1,
            baseArrayLayer: depthBaseArrayLayer,
            baseMipLevel: 0,
            arrayLayerCount: 1,
            aspect: WebGPUConstants.TextureAspect.All,
        };

        // We don't create the render pass just now, we do a lazy creation of the render pass, hoping the render pass will be created by a call to clear()...
        // However, if snapshot rendering is enabled, we need to create the render pass immediately, to be sure currentRenderPass is not null when _endCurrentRenderPass() is called.
        // (as in snapshot rendering mode, we may not have a call to clear() before _endCurrentRenderPass(), so lazy creation would not work)
        if (startSnapshotPass && (this._snapshotRendering.play || this._snapshotRendering.record)) {
            this._startRenderTargetRenderPass(this._currentRenderTarget, false, null, false, false);
        }

        if (this._cachedViewport && !forceFullscreenViewport) {
            this.setViewport(this._cachedViewport, requiredWidth, requiredHeight);
        } else {
            if (!requiredWidth) {
                requiredWidth = texture.width;
                if (lodLevel) {
                    requiredWidth = requiredWidth / Math.pow(2, lodLevel);
                }
            }
            if (!requiredHeight) {
                requiredHeight = texture.height;
                if (lodLevel) {
                    requiredHeight = requiredHeight / Math.pow(2, lodLevel);
                }
            }

            this._viewport(0, 0, requiredWidth, requiredHeight);
        }

        this.wipeCaches();
    }

    /**
     * Unbind the current render target texture from the WebGPU context
     * @param texture defines the render target wrapper to unbind
     * @param disableGenerateMipMaps defines a boolean indicating that mipmaps must not be generated
     * @param onBeforeUnbind defines a function which will be called before the effective unbind
     */
    public unBindFramebuffer(texture: RenderTargetWrapper, disableGenerateMipMaps = false, onBeforeUnbind?: () => void): void {
        const saveCrt = this._currentRenderTarget;

        this._currentRenderTarget = null; // to be iso with abstractEngine, this._currentRenderTarget must be null when onBeforeUnbind is called

        if (onBeforeUnbind) {
            onBeforeUnbind();
        }

        this._currentRenderTarget = saveCrt;

        this._endCurrentRenderPass();

        this._resolveAndGenerateMipMapsFramebuffer(texture, disableGenerateMipMaps);

        this._currentRenderTarget = null;
        if (this._lazyClearPending) {
            this._updateLazyClearArmed();
        }

        this._mrtAttachments = [];
        this._cacheRenderPipeline.setMRT([]);
        this._cacheRenderPipeline.setMRTAttachments(this._mrtAttachments);
    }

    private _resolveAndGenerateMipMapsFramebuffer(texture: RenderTargetWrapper, disableGenerateMipMaps = false): void {
        const webglRtWrapper = texture;

        if (!webglRtWrapper.disableAutomaticMSAAResolve) {
            // we pass false as the second parameter because the color resolve has already been done automatically when the render pass ended
            this.resolveFramebuffer(texture, false);
        }

        if (!disableGenerateMipMaps) {
            if (texture.isMulti) {
                this.generateMipMapsMultiFramebuffer(texture);
            } else {
                this.generateMipMapsFramebuffer(texture);
            }
        }
    }

    /**
     * Generates mipmaps for the texture of the (single) render target
     * @param texture The render target containing the texture to generate the mipmaps for
     */
    public generateMipMapsFramebuffer(texture: RenderTargetWrapper): void {
        if (!texture.isMulti && texture.texture?.generateMipMaps && !texture.isCube) {
            this._generateMipmaps(texture.texture);
        }
    }

    /**
     * Resolves the MSAA texture of the render target into its non-MSAA version.
     * Note that if "texture" is not a MSAA render target, no resolve is performed.
     * @param texture The render target texture containing the MSAA texture to resolve
     * @param resolveColors If true, resolve the color textures (default: true) - still subject to texture.resolveMSAAColors
     */
    public resolveFramebuffer(texture: RenderTargetWrapper, resolveColors = true): void {
        if (texture.samples <= 1) {
            return;
        }

        const rtWrapper = texture as WebGPURenderTargetWrapper;
        const resolvesColors = resolveColors && texture.resolveMSAAColors && this._hasColorAttachment(rtWrapper);
        const resolvesDepth = texture.resolveMSAADepth && !!(texture._depthStencilTexture?._hardwareTexture as Nullable<WebGPUHardwareTexture>)?.underlyingResource;

        if (!resolvesColors && !resolvesDepth) {
            return;
        }

        const target = this._lazyClearTarget;
        if (target) {
            // The recorded clear is issued first if it writes what the resolve reads or writes (the colors the render passes resolve
            // themselves are resolved with the recorded clear, in the next render pass of the target). The colors are resolved by a
            // render pass over every attachment of the render target, which loads and stores each; the depth by a render pass that
            // samples the multisampled depth texture and writes its single-sampled resolve target, and nothing else. That target can
            // be the color attachment of another render target: it is checked against the color of the clear, the source against its depth.
            if (resolvesColors) {
                this._flushLazyClearOfAttachments(texture);
            } else {
                const depthTexture = texture._depthStencilTexture!;
                const resource = depthTexture._hardwareTexture?.underlyingResource;
                if (
                    (this._lazyClearDepth && (target._depthStencilTexture === depthTexture || (!!resource && resource === this._lazyClearDepthResource))) ||
                    (this._lazyClearHasColor && (target.texture === depthTexture || (!!resource && resource === this._lazyClearColorResource)))
                ) {
                    this._flushLazyClear();
                }
            }
        }

        const boundFaceIndex = rtWrapper._hasBoundSubresource
            ? rtWrapper._lastBoundFaceIndex
            : this._currentRenderTarget === texture
              ? (this._rttRenderPassWrapper.boundFaceIndex ?? 0)
              : undefined;
        const boundLodLevel = rtWrapper._hasBoundSubresource
            ? rtWrapper._lastBoundLodLevel
            : this._currentRenderTarget === texture
              ? (this._rttRenderPassWrapper.colorAttachmentViewDescriptor?.baseMipLevel ?? 0)
              : undefined;
        const boundLayer = rtWrapper._hasBoundSubresource
            ? rtWrapper._lastBoundLayer
            : this._currentRenderTarget === texture
              ? (this._rttRenderPassWrapper.boundLayer ?? 0)
              : undefined;

        if (resolvesColors) {
            const scratch = (this._colorResolveSubresourceScratch ||= []);
            const scratchBase = this._colorResolveSubresourceScratchCount ?? 0;
            let resolvedSubresourceCount = 0;
            let canResolveFallback = false;
            let fallbackFaceIndex = boundFaceIndex ?? 0;
            let fallbackLodLevel = boundLodLevel ?? 0;
            let fallbackLayer = boundLayer ?? 0;

            if (texture.isMulti) {
                canResolveFallback = true;
            } else {
                const currentColorTexture = texture.texture;
                const currentColorWrapper = currentColorTexture?._hardwareTexture as Nullable<WebGPUHardwareTexture>;
                const currentColorGpuTexture = currentColorWrapper?.underlyingResource ?? null;
                const hasMSAATexture = typeof currentColorWrapper?._hasMSAATexture === "function";
                const pendingColors = rtWrapper._unresolvedColorSubresources;
                const pendingColorCount = rtWrapper._unresolvedColorSubresourceCount ?? 0;

                if (pendingColors && pendingColorCount > 0) {
                    if (currentColorTexture && currentColorGpuTexture) {
                        for (let i = 0; i < pendingColorCount; i++) {
                            const entry = pendingColors[i];
                            if (entry.texture !== currentColorTexture || entry.gpuTexture !== currentColorGpuTexture) {
                                continue;
                            }
                            const msaaIndex = this._getColorMSAAIndex(texture, entry.faceIndex, entry.layer);
                            if (hasMSAATexture && entry.msaaTexture && !currentColorWrapper!._hasMSAATexture(entry.msaaTexture, msaaIndex)) {
                                continue;
                            }
                            if (!this._doesMSAASlotMatchRenderedDestination(currentColorWrapper, msaaIndex, currentColorGpuTexture)) {
                                continue;
                            }
                            const scratchIndex = scratchBase + resolvedSubresourceCount;
                            let slot = scratch[scratchIndex];
                            if (!slot) {
                                slot = { faceIndex: 0, lodLevel: 0, layer: 0 };
                                scratch.push(slot);
                            }
                            slot.faceIndex = entry.faceIndex;
                            slot.lodLevel = entry.lodLevel;
                            slot.layer = entry.layer;
                            resolvedSubresourceCount++;
                        }
                    }
                    this._clearUnresolvedColorSubresources(rtWrapper);
                    if (resolvedSubresourceCount === 0) {
                        if (rtWrapper._clearPendingColorResolves) {
                            rtWrapper._clearPendingColorResolves(true);
                        } else {
                            rtWrapper._colorResolveInvalidated = true;
                        }
                    }
                } else if (!rtWrapper._colorResolveInvalidated && currentColorTexture && currentColorGpuTexture) {
                    const selectedFaceIndex = boundFaceIndex ?? (rtWrapper._lastRenderedColorTexture ? rtWrapper._lastRenderedColorFaceIndex : 0);
                    const selectedLodLevel = boundLodLevel ?? (rtWrapper._lastRenderedColorTexture ? rtWrapper._lastRenderedColorLodLevel : 0);
                    const selectedLayer = boundLayer ?? (rtWrapper._lastRenderedColorTexture ? rtWrapper._lastRenderedColorLayer : 0);
                    const selectedMsaaIndex = this._getColorMSAAIndex(texture, selectedFaceIndex, selectedLayer);
                    const destinationSubresourceValid = this._isColorSubresourceValid(texture, currentColorGpuTexture, selectedMsaaIndex, selectedLodLevel);

                    if (rtWrapper._lastRenderedColorTexture) {
                        const destinationMatchesRendered =
                            rtWrapper._lastRenderedColorTexture === currentColorTexture && rtWrapper._lastRenderedColorGpuTexture === currentColorGpuTexture;
                        if (!destinationMatchesRendered) {
                            if (rtWrapper._clearPendingColorResolves) {
                                rtWrapper._clearPendingColorResolves(true);
                            } else {
                                rtWrapper._colorResolveInvalidated = true;
                            }
                        } else if (
                            selectedFaceIndex === rtWrapper._lastRenderedColorFaceIndex &&
                            selectedLodLevel === rtWrapper._lastRenderedColorLodLevel &&
                            selectedLayer === rtWrapper._lastRenderedColorLayer
                        ) {
                            const renderedMatches =
                                destinationSubresourceValid &&
                                (!hasMSAATexture ||
                                    (!!rtWrapper._lastRenderedColorMsaaTexture &&
                                        currentColorWrapper!._hasMSAATexture(rtWrapper._lastRenderedColorMsaaTexture, selectedMsaaIndex))) &&
                                this._doesMSAASlotMatchRenderedDestination(currentColorWrapper, selectedMsaaIndex, currentColorGpuTexture);
                            if (renderedMatches) {
                                canResolveFallback = true;
                                fallbackFaceIndex = selectedFaceIndex;
                                fallbackLodLevel = selectedLodLevel;
                                fallbackLayer = selectedLayer;
                            } else if (rtWrapper._clearPendingColorResolves) {
                                rtWrapper._clearPendingColorResolves(true);
                            } else {
                                rtWrapper._colorResolveInvalidated = true;
                            }
                        } else if (
                            destinationSubresourceValid &&
                            (!rtWrapper._lastBoundColorTexture ||
                                (rtWrapper._lastBoundColorTexture === currentColorTexture && rtWrapper._lastBoundColorGpuTexture === currentColorGpuTexture))
                        ) {
                            const existingMsaa =
                                typeof currentColorWrapper?._getExistingMSAATexture === "function" ? currentColorWrapper._getExistingMSAATexture(selectedMsaaIndex) : undefined;
                            if (
                                this._doesMSAASlotMatchRenderedDestination(currentColorWrapper, selectedMsaaIndex, currentColorGpuTexture) &&
                                (existingMsaa === undefined ||
                                    (!!existingMsaa && this._doesExistingMSAATextureMatch(existingMsaa, texture.samples, currentColorGpuTexture, true, selectedLodLevel)))
                            ) {
                                canResolveFallback = true;
                                fallbackFaceIndex = selectedFaceIndex;
                                fallbackLodLevel = selectedLodLevel;
                                fallbackLayer = selectedLayer;
                            }
                        }
                    } else if (
                        rtWrapper._lastBoundColorTexture &&
                        (rtWrapper._lastBoundColorTexture !== currentColorTexture || rtWrapper._lastBoundColorGpuTexture !== currentColorGpuTexture)
                    ) {
                        if (rtWrapper._clearPendingColorResolves) {
                            rtWrapper._clearPendingColorResolves(true);
                        } else {
                            rtWrapper._colorResolveInvalidated = true;
                        }
                    } else if (destinationSubresourceValid) {
                        const existingMsaa =
                            typeof currentColorWrapper?._getExistingMSAATexture === "function" ? currentColorWrapper._getExistingMSAATexture(selectedMsaaIndex) : undefined;
                        if (
                            this._doesMSAASlotMatchRenderedDestination(currentColorWrapper, selectedMsaaIndex, currentColorGpuTexture) &&
                            (existingMsaa === undefined ||
                                (!!existingMsaa && this._doesExistingMSAATextureMatch(existingMsaa, texture.samples, currentColorGpuTexture, true, selectedLodLevel)))
                        ) {
                            canResolveFallback = true;
                            fallbackFaceIndex = selectedFaceIndex;
                            fallbackLodLevel = selectedLodLevel;
                            fallbackLayer = selectedLayer;
                        }
                    }
                }
            }

            if (resolvedSubresourceCount > 0 || canResolveFallback) {
                if (this._currentRenderTarget === texture) {
                    this._endCurrentRenderPass();
                    this._currentRenderTarget = null;
                }

                const disableAutomaticMSAAResolve = texture.disableAutomaticMSAAResolve;
                const resolveMSAADepth = texture.resolveMSAADepth;
                this._colorResolveSubresourceScratchCount = scratchBase + resolvedSubresourceCount;

                try {
                    texture.resolveMSAADepth = false;
                    if (resolvedSubresourceCount > 0) {
                        for (let i = 0; i < resolvedSubresourceCount; i++) {
                            const subresource = scratch[scratchBase + i];
                            texture.disableAutomaticMSAAResolve = false;
                            // Simply bind and unbind the framebuffer to trigger the resolve
                            this._bindFramebuffer(texture, subresource.faceIndex, undefined, undefined, true, subresource.lodLevel, subresource.layer, false, false);
                            this._startRenderTargetRenderPass(this._currentRenderTarget!, false, null, false, false, true);
                            this.unBindFramebuffer(texture, i < resolvedSubresourceCount - 1);
                        }
                    } else {
                        texture.disableAutomaticMSAAResolve = false;
                        // Simply bind and unbind the framebuffer to trigger the resolve
                        this._bindFramebuffer(texture, fallbackFaceIndex, undefined, undefined, true, fallbackLodLevel, fallbackLayer, false, false);
                        this._startRenderTargetRenderPass(this._currentRenderTarget!, false, null, false, false, true);
                        this.unBindFramebuffer(texture);
                    }
                } finally {
                    this._colorResolveSubresourceScratchCount = scratchBase;
                    texture.disableAutomaticMSAAResolve = disableAutomaticMSAAResolve;
                    texture.resolveMSAADepth = resolveMSAADepth;
                }
            }
        }

        if (resolvesDepth) {
            const depthStencilTexture = texture._depthStencilTexture!;
            const gpuTextureWrapper = depthStencilTexture._hardwareTexture as WebGPUHardwareTexture;
            const currentDepthGpuTexture = gpuTextureWrapper.underlyingResource!;
            const hasMSAATexture = typeof gpuTextureWrapper._hasMSAATexture === "function";
            const pendingDepthLayers = rtWrapper._unresolvedDepthLayers;
            const pendingDepthCount = rtWrapper._unresolvedDepthLayerCount ?? 0;

            if (pendingDepthLayers && pendingDepthCount > 0) {
                let resolvedPendingDepth = false;
                try {
                    for (let i = 0; i < pendingDepthCount; i++) {
                        const entry = pendingDepthLayers[i];
                        if (entry.texture !== depthStencilTexture || entry.gpuTexture !== currentDepthGpuTexture) {
                            continue;
                        }
                        const depthLayer = depthStencilTexture.isCube
                            ? this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, entry.layer % 6, Math.floor(entry.layer / 6))
                            : this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, 0, entry.layer);
                        if (hasMSAATexture && entry.msaaTexture && !gpuTextureWrapper._hasMSAATexture(entry.msaaTexture, depthLayer)) {
                            continue;
                        }
                        if (!this._doesMSAASlotMatchRenderedDestination(gpuTextureWrapper, depthLayer, currentDepthGpuTexture)) {
                            continue;
                        }
                        if (!resolvedPendingDepth) {
                            // the depth resolve begins a render pass of its own on the command encoder: the one in progress (the one the recorded
                            // clear started above, or the one of the bound target) ends first
                            this._endCurrentRenderPass();
                        }
                        this._textureHelper.resolveMSAADepthTexture(
                            gpuTextureWrapper.getMSAATexture(texture.samples, depthLayer)!,
                            currentDepthGpuTexture,
                            this._renderEncoder,
                            depthLayer
                        );
                        resolvedPendingDepth = true;
                    }
                } finally {
                    this._clearUnresolvedDepthLayers(rtWrapper);
                }
                if (!resolvedPendingDepth) {
                    if (rtWrapper._clearPendingDepthResolves) {
                        rtWrapper._clearPendingDepthResolves(true);
                    } else {
                        rtWrapper._depthResolveInvalidated = true;
                    }
                }
            } else if (!rtWrapper._depthResolveInvalidated) {
                let fallbackDepthLayer: number;
                if (boundFaceIndex !== undefined || boundLayer !== undefined) {
                    fallbackDepthLayer = this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, boundFaceIndex ?? 0, boundLayer ?? 0);
                } else if (rtWrapper._lastRenderedDepthTexture) {
                    fallbackDepthLayer = depthStencilTexture.isCube
                        ? this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, rtWrapper._lastRenderedDepthLayer % 6, Math.floor(rtWrapper._lastRenderedDepthLayer / 6))
                        : this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, 0, rtWrapper._lastRenderedDepthLayer);
                } else {
                    fallbackDepthLayer = this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, 0, 0);
                }

                const depthDestinationValid =
                    fallbackDepthLayer >= 0 && (typeof currentDepthGpuTexture.depthOrArrayLayers !== "number" || fallbackDepthLayer < currentDepthGpuTexture.depthOrArrayLayers);
                let msaaDepthTexture: Nullable<GPUTexture> = null;

                if (rtWrapper._lastRenderedDepthTexture) {
                    const destinationMatchesRendered =
                        rtWrapper._lastRenderedDepthTexture === depthStencilTexture && rtWrapper._lastRenderedDepthGpuTexture === currentDepthGpuTexture;
                    if (!destinationMatchesRendered) {
                        if (rtWrapper._clearPendingDepthResolves) {
                            rtWrapper._clearPendingDepthResolves(true);
                        } else {
                            rtWrapper._depthResolveInvalidated = true;
                        }
                    } else {
                        const lastRenderedDepthLayer = depthStencilTexture.isCube
                            ? this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, rtWrapper._lastRenderedDepthLayer % 6, Math.floor(rtWrapper._lastRenderedDepthLayer / 6))
                            : this._getDepthAttachmentBaseArrayLayer(depthStencilTexture, 0, rtWrapper._lastRenderedDepthLayer);
                        if (fallbackDepthLayer === lastRenderedDepthLayer) {
                            const renderedMatches =
                                depthDestinationValid &&
                                (!hasMSAATexture ||
                                    (!!rtWrapper._lastRenderedDepthMsaaTexture &&
                                        gpuTextureWrapper._hasMSAATexture(rtWrapper._lastRenderedDepthMsaaTexture, fallbackDepthLayer))) &&
                                this._doesMSAASlotMatchRenderedDestination(gpuTextureWrapper, fallbackDepthLayer, currentDepthGpuTexture);
                            if (renderedMatches) {
                                msaaDepthTexture = gpuTextureWrapper.getMSAATexture(texture.samples, fallbackDepthLayer);
                            } else if (rtWrapper._clearPendingDepthResolves) {
                                rtWrapper._clearPendingDepthResolves(true);
                            } else {
                                rtWrapper._depthResolveInvalidated = true;
                            }
                        } else if (
                            depthDestinationValid &&
                            (!rtWrapper._lastBoundDepthTexture ||
                                (rtWrapper._lastBoundDepthTexture === depthStencilTexture && rtWrapper._lastBoundDepthGpuTexture === currentDepthGpuTexture))
                        ) {
                            const existingDepthMsaa =
                                typeof gpuTextureWrapper._getExistingMSAATexture === "function"
                                    ? gpuTextureWrapper._getExistingMSAATexture(fallbackDepthLayer)
                                    : gpuTextureWrapper.getMSAATexture(texture.samples, fallbackDepthLayer);
                            if (
                                existingDepthMsaa &&
                                this._doesMSAASlotMatchRenderedDestination(gpuTextureWrapper, fallbackDepthLayer, currentDepthGpuTexture) &&
                                this._doesExistingMSAATextureMatch(existingDepthMsaa, texture.samples, currentDepthGpuTexture, false)
                            ) {
                                msaaDepthTexture = existingDepthMsaa;
                            }
                        }
                    }
                } else if (
                    rtWrapper._lastBoundDepthTexture &&
                    (rtWrapper._lastBoundDepthTexture !== depthStencilTexture || rtWrapper._lastBoundDepthGpuTexture !== currentDepthGpuTexture)
                ) {
                    if (rtWrapper._clearPendingDepthResolves) {
                        rtWrapper._clearPendingDepthResolves(true);
                    } else {
                        rtWrapper._depthResolveInvalidated = true;
                    }
                } else if (depthDestinationValid) {
                    const existingDepthMsaa =
                        typeof gpuTextureWrapper._getExistingMSAATexture === "function"
                            ? gpuTextureWrapper._getExistingMSAATexture(fallbackDepthLayer)
                            : gpuTextureWrapper.getMSAATexture(texture.samples, fallbackDepthLayer);
                    if (
                        existingDepthMsaa &&
                        this._doesMSAASlotMatchRenderedDestination(gpuTextureWrapper, fallbackDepthLayer, currentDepthGpuTexture) &&
                        this._doesExistingMSAATextureMatch(existingDepthMsaa, texture.samples, currentDepthGpuTexture, false)
                    ) {
                        msaaDepthTexture = existingDepthMsaa;
                    }
                }

                if (msaaDepthTexture) {
                    // the depth resolve begins a render pass of its own on the command encoder: the one in progress (the one the recorded
                    // clear started above, or the one of the bound target) ends first
                    this._endCurrentRenderPass();
                    this._textureHelper.resolveMSAADepthTexture(msaaDepthTexture, currentDepthGpuTexture, this._renderEncoder, fallbackDepthLayer);
                }
            }
        }
    }

    /** @internal */
    protected override _isRenderTargetFramebufferBound(rtWrapper: RenderTargetWrapper, _isMultiview: boolean): boolean {
        if (!rtWrapper.isMulti) {
            const hardwareTexture = rtWrapper.texture?._hardwareTexture ?? null;
            if (this._rttRenderPassWrapper.colorAttachmentGPUTextures[0] !== hardwareTexture) {
                return false;
            }
        }
        return true;
    }

    public restoreDefaultFramebuffer(unbindOnly?: boolean): void {
        if (this._currentRenderTarget) {
            this.unBindFramebuffer(this._currentRenderTarget);
        } else {
            if (!this._currentRenderPass && !unbindOnly) {
                // the main render pass starts, with the recorded clear if there is one
                this._getCurrentRenderPass();
            } else {
                this._endCurrentRenderPass();
            }
        }

        if (this._cachedViewport) {
            this.setViewport(this._cachedViewport);
        }

        this.wipeCaches();
    }

    //------------------------------------------------------------------------------
    //                              Render
    //------------------------------------------------------------------------------

    /**
     * @internal
     */
    public _setColorFormat(wrapper: IWebGPURenderPassWrapper): void {
        const format = wrapper.colorAttachmentGPUTextures[0]?.format ?? null;
        this._cacheRenderPipeline.setColorFormat(format);
        if (this._colorFormat === format) {
            return;
        }
        this._colorFormat = format;
    }

    /**
     * @internal
     */
    public _setDepthTextureFormat(wrapper: IWebGPURenderPassWrapper): void {
        this._cacheRenderPipeline.setDepthStencilFormat(wrapper.depthTextureFormat);
        if (this._depthTextureFormat === wrapper.depthTextureFormat) {
            return;
        }
        this._depthTextureFormat = wrapper.depthTextureFormat;
    }

    /**
     * Set the dithering state (not applicable in WebGPU)
     */
    public setDitheringState(): void {
        // Does not exist in WebGPU
    }

    /**
     * Set the rasterizer state (not applicable in WebGPU)
     */
    public setRasterizerState(): void {
        // Does not exist in WebGPU
    }

    /**
     * @internal
     */
    public _executeWhenRenderingStateIsCompiled(pipelineContext: IPipelineContext, action: () => void) {
        // No parallel shader compilation.
        // No Async, so direct launch
        action();
    }

    /**
     * @internal
     */
    public bindSamplers(): void {}

    /** @internal */
    public _getUnpackAlignement(): number {
        return 1;
    }

    /**
     * @internal
     */
    public _bindTextureDirectly(): boolean {
        return false;
    }

    public setStateCullFaceType(cullBackFaces?: boolean, force = false) {
        const cullFace = (this.cullBackFaces ?? cullBackFaces ?? true) ? 1 : 2;
        if (this._depthCullingState.cullFace !== cullFace || force) {
            this._depthCullingState.cullFace = cullFace;
        }
    }

    // The front face of a draw in the current pass (1 = CCW, 2 = CW), for draws whose side is reversed or not (see setState).
    // Render targets are drawn Y-flipped (see the InternalsUBO yFactor in _draw), so their triangle
    // winding is reversed here to compensate and keep the same faces visible. XR projection-layer targets
    // opt out of that flip (_disableEngineYFlip) because the compositor presents them directly, so they
    // keep the main-framebuffer winding.
    private _getFrontFace(reverseSide: boolean): number {
        const invertYRenderTarget = !!this._currentRenderTarget && !(this._currentRenderTarget as WebGPURenderTargetWrapper)._disableEngineYFlip;
        return reverseSide ? (invertYRenderTarget ? 1 : 2) : invertYRenderTarget ? 2 : 1;
    }

    // The front face of the draws of a mesh with an effect in the current pass, wound as setState does. They go through the sub mesh given,
    // or else the one drawn with that effect, or else the first one, with the material the draw uses (SubMesh.getMaterial: the scene's default one, a render pass's,
    // a multi-material's), and the side orientation Mesh.render gives Material._preBind: from the source mesh of an instance, and from the
    // world matrix of the mesh itself, which the next frame computes (the last one computed can predate a change of its transform). An
    // instance mirrored against its source is drawn on its own, the others in their source's draw: either way its own determinant's sign
    // gives the winding
    private _getMeshFrontFace(mesh: AbstractMesh, effect: Effect, subMesh?: SubMesh): number {
        const subMeshes = mesh.subMeshes;
        if (!subMesh && subMeshes) {
            subMesh = subMeshes[0];
            for (const candidate of subMeshes) {
                if (candidate.effect === effect) {
                    subMesh = candidate;
                    break;
                }
            }
        }
        const material = subMesh?.getMaterial();
        if (!subMesh || !material) {
            return this._getFrontFace(false);
        }
        mesh.computeWorldMatrix(true);
        return this._getFrontFace(material._isReverseSide(subMesh.getRenderingMesh()._getDrawSideOrientation(material, mesh)));
    }

    /**
     * Set various states to the webGL context
     * @param culling defines culling state: true to enable culling, false to disable it
     * @param zOffset defines the value to apply to zOffset (0 by default)
     * @param force defines if states must be applied even if cache is up to date
     * @param reverseSide defines if culling must be reversed (CCW if false, CW if true)
     * @param cullBackFaces true to cull back faces, false to cull front faces (if culling is enabled)
     * @param stencil stencil states to set
     * @param zOffsetUnits defines the value to apply to zOffsetUnits (0 by default)
     */
    public setState(culling: boolean, zOffset: number = 0, force?: boolean, reverseSide = false, cullBackFaces?: boolean, stencil?: IStencilState, zOffsetUnits: number = 0): void {
        // Culling
        if (this._depthCullingState.cull !== culling || force) {
            this._depthCullingState.cull = culling;
        }

        // Cull face
        this.setStateCullFaceType(cullBackFaces, force);

        // Z offset
        this.setZOffset(zOffset);
        this.setZOffsetUnits(zOffsetUnits);

        // Front face
        const frontFace = this._getFrontFace(reverseSide);
        if (this._depthCullingState.frontFace !== frontFace || force) {
            this._depthCullingState.frontFace = frontFace;
        }

        this._stencilStateComposer.stencilMaterial = stencil;
    }

    private _applyRenderPassChanges(bundleList: Nullable<WebGPUBundleList>): void {
        const mustUpdateViewport = this._mustUpdateViewport();
        const mustUpdateScissor = this._mustUpdateScissor(bundleList !== null);
        const mustUpdateStencilRef = !this._stencilStateComposer.enabled ? false : this._mustUpdateStencilRef();
        const mustUpdateBlendColor = !this._alphaState.alphaBlend ? false : this._mustUpdateBlendColor();

        if (mustUpdateViewport || mustUpdateScissor || mustUpdateStencilRef || mustUpdateBlendColor) {
            this._flushRenderPassCommands();
        }

        if (mustUpdateViewport) {
            this._applyViewport(bundleList);
        }
        if (mustUpdateScissor) {
            this._applyScissor(bundleList);
        } else if (bundleList && !this._scissorsCurrentStream) {
            this._bundleListOnWholeAttachment = true;
        }
        if (mustUpdateStencilRef) {
            this._applyStencilRef(bundleList);
        }
        if (mustUpdateBlendColor) {
            this._applyBlendColor(bundleList);
        }
    }

    // A draw of a mesh that waits for its render pipeline (asynchronous pipeline creation): omitted while the pipeline is created,
    // and in all the passes of its mesh until a frame in which none of its draws waited, so that the passes show the mesh together
    // (only the passes drawn before the first wait, in that frame, show it alone)
    private _omitDraw(owner: { _pipelinePendingFrameId: number; _pipelineDrawnFrameId: number }, pipeline: Nullable<GPURenderPipeline>, bundleList: WebGPUBundleList): void {
        if (!pipeline) {
            owner._pipelinePendingFrameId = this._lastPipelineWaitFrameId = this.frameId;
        }
        if (!this._snapshotRendering.record) {
            return;
        }

        bundleList.numDrawCalls--;

        const pending = pipeline ? null : this._cacheRenderPipeline.lastPendingPipeline;
        if (!pending) {
            // ready, held back for the other passes of its mesh (see endFrame)
            this._snapshotHeldBack = true;
        } else if (owner._pipelineDrawnFrameId === this.frameId) {
            // an earlier pass drew the mesh in this frame: a snapshot must not replay it in some passes only, record the next frame
            this._snapshotRendering.invalidateRecording();
        } else if (!this._snapshotPendingPipelines.has(pending)) {
            // the snapshot is replayed without the draw while its pipeline is created, and recorded again once all are created
            this._snapshotPendingPipelines.add(pending);
            const generation = this._pendingPipelinesGeneration;
            const created = () => {
                if (generation === this._pendingPipelinesGeneration && this._snapshotPendingPipelines.delete(pending) && this._snapshotPendingPipelines.size === 0) {
                    this._snapshotRecordAgain = true;
                }
            };
            // eslint-disable-next-line github/no-then
            pending.then(created, created);
        }
    }

    private _forgetPendingPipelines(): void {
        this._pendingPipelinesGeneration++;
        this._cacheRenderPipeline?._forgetAwaitedPipelines();
        this._snapshotPendingPipelines.clear();
        this._snapshotRecordAgain = false;
        this._snapshotHeldBack = false;
    }

    // A bit for each texture of the shader that is a depth texture, or a float texture the device can't filter linearly: a draw that binds
    // one uses a pipeline of its own (see WebGPUMaterialContext.textureState). The draws and createRenderPipelineAsync both derive it here.
    private _getTextureState(webgpuPipelineContext: WebGPUPipelineContext, materialContext: WebGPUMaterialContext): number {
        let textureState = 0;
        if (materialContext.hasFloatOrDepthTextures) {
            let bitVal = 1;
            for (let i = 0; i < webgpuPipelineContext.shaderProcessingContext.textureNames.length; ++i) {
                const textureName = webgpuPipelineContext.shaderProcessingContext.textureNames[i];
                const texture = materialContext.textures[textureName]?.texture;
                const textureIsDepth = texture && texture.format >= Constants.TEXTUREFORMAT_DEPTH24_STENCIL8 && texture.format <= Constants.TEXTUREFORMAT_DEPTH32FLOAT_STENCIL8;
                if ((texture?.type === Constants.TEXTURETYPE_FLOAT && !this._caps.textureFloatLinearFiltering) || textureIsDepth) {
                    textureState |= bitVal;
                }
                bitVal = bitVal << 1;
            }
        }
        return textureState;
    }

    private _draw(drawKind: WebGPURenderPassDrawKind, fillMode: number, start: number, count: number, instancesCount: number): void {
        const renderPass = this._getRenderPassForDraw();
        const bundleList = this._bundleList;

        this.applyStates();

        const webgpuPipelineContext = this._currentEffect!._pipelineContext as WebGPUPipelineContext;

        // Render targets are rendered Y-flipped (yFactor = -1) so a later-sampled RTT matches the WebGL
        // texture-space convention. XR projection-layer targets (_disableEngineYFlip) are presented directly by
        // the compositor and must be rendered upright, so they use the non-inverting UBO like the canvas.
        const invertYRenderTarget = !!this._currentRenderTarget && !(this._currentRenderTarget as WebGPURenderTargetWrapper)._disableEngineYFlip;
        this.bindUniformBufferBase(invertYRenderTarget ? this._ubInvertY : this._ubDontInvertY, 0, WebGPUShaderProcessor.InternalsUBOName);

        this._currentDrawContext.setVertexPulling(
            this._currentMaterialContext.useVertexPulling,
            webgpuPipelineContext,
            this._currentVertexBuffers,
            this._cacheRenderPipeline.indexBuffer, // don't use this._currentIndexBuffer, it will have been set to null by _drawArraysType!
            this._currentOverrideVertexBuffers
        );

        if (webgpuPipelineContext.uniformBuffer) {
            if (this._useOwnerKeyedUniformBufferSlots) {
                webgpuPipelineContext.uniformBuffer._updateOwnerKeyed(this._currentDrawContext);
            } else {
                webgpuPipelineContext.uniformBuffer.update();
            }
            this.bindUniformBufferBase(webgpuPipelineContext.uniformBuffer.getBuffer()!, 0, WebGPUShaderProcessor.LeftOvertUBOName);
        }

        if (this._snapshotRendering.play) {
            this._reportDrawCall();
            return;
        }

        const forceBindGroupCreation = !this.compatibilityMode && this._currentMaterialContext.forceBindGroupCreation;
        if (
            !this.compatibilityMode &&
            (forceBindGroupCreation || this._currentDrawContext.isDirty(this._currentMaterialContext.updateId) || this._currentMaterialContext.isDirty)
        ) {
            this._currentDrawContext._invalidateFastBundles();
        }

        let renderPass2: GPURenderPassEncoder | GPURenderBundleEncoder = renderPass;

        if (this._snapshotRendering.record) {
            this._applyRenderPassChanges(bundleList);
            renderPass2 = bundleList.getBundleEncoder(this._cacheRenderPipeline.colorFormats, this._depthTextureFormat, this.currentSampleCount); // for snapshot recording mode
            bundleList.numDrawCalls++;
        }

        const textureState = this._getTextureState(webgpuPipelineContext, this._currentMaterialContext);

        this._currentMaterialContext.textureState = textureState;

        let pipeline: Nullable<GPURenderPipeline>;
        // only the draw of a mesh waits (Mesh._processRendering gives it its owner), and only in a pass rendered again in the next frames:
        // a pass rendered once draws every mesh, and no other draw (the bounding box of an occlusion query, a post-process...) ever waits
        const waitOwner = this.asynchronousPipelineCreation && this._drawsMayWait ? this._pipelineWaitOwner : null;
        if (waitOwner) {
            pipeline = this._cacheRenderPipeline.tryGetRenderPipeline(fillMode, this._currentEffect!, this.currentSampleCount, textureState);
            // the state of the mesh is only read while draws waited (in this frame or the previous one)
            if (!pipeline || (this._lastPipelineWaitFrameId >= this.frameId - 1 && waitOwner._pipelinePendingFrameId >= this.frameId - 1)) {
                this._omitDraw(waitOwner, pipeline, bundleList);
                return;
            }
            if (this._snapshotRendering.record) {
                // tells a coherent recording from one in which an earlier pass drew the mesh (see _omitDraw)
                waitOwner._pipelineDrawnFrameId = this.frameId;
            }
        } else {
            pipeline = this._cacheRenderPipeline.getRenderPipeline(fillMode, this._currentEffect!, this.currentSampleCount, textureState);
        }

        const nonCompatMode = !this.compatibilityMode && !this._snapshotRendering.record;
        const cacheFastBundle = nonCompatMode && !forceBindGroupCreation;
        const drawContext = this._currentDrawContext;
        const vertexBuffers = this._cacheRenderPipeline.vertexBuffers;
        const indexed = drawKind === WebGPURenderPassDrawKind.INDEXED;
        const instances = instancesCount || 1;
        const indexBuffer = this._currentIndexBuffer;
        const indexFormat = indexBuffer?.is32Bits ? WebGPUConstants.IndexFormat.Uint32 : WebGPUConstants.IndexFormat.Uint16;
        // The application's arguments take priority and are written only by the GPU.
        const externalIndirectDrawBuffer = drawContext._externalIndirectDrawBuffer;
        const indirectDrawBuffer = externalIndirectDrawBuffer
            ? (externalIndirectDrawBuffer.underlyingResource as GPUBuffer)
            : nonCompatMode || drawContext._enableIndirectDrawInCompatMode
              ? (drawContext.indirectDrawBuffer ?? null)
              : null;
        const indirectDrawByteOffset = externalIndirectDrawBuffer ? drawContext._externalIndirectDrawByteOffset : 0;

        if (cacheFastBundle) {
            this._validateFastBundleDraw(indexBuffer?.underlyingResource ?? null, indexFormat, indirectDrawBuffer, indirectDrawByteOffset, indexed, count, instances, start);
            // Pipeline state can change without dirtying the draw or material bindings.
            let fastBundle: GPURenderBundle | undefined;
            if (this._colorWriteLocal) {
                if (drawContext._fastBundlePipeline === pipeline) {
                    fastBundle = drawContext.fastBundle;
                } else if (drawContext.fastBundle && drawContext._previousFastBundlePipeline === pipeline) {
                    fastBundle = drawContext._previousFastBundle;
                }
            } else if (drawContext._fastBundleWithoutColorWritePipeline === pipeline) {
                fastBundle = drawContext._fastBundleWithoutColorWrite;
            } else if (drawContext._fastBundleWithoutColorWrite && drawContext._previousFastBundleWithoutColorWritePipeline === pipeline) {
                fastBundle = drawContext._previousFastBundleWithoutColorWrite;
            }
            if (fastBundle) {
                this._applyRenderPassChanges(bundleList);
                this._counters.numBundleReuseNonCompatMode++;
                // the arguments of a bound application buffer are written on the GPU: the CPU does not touch them
                if (indirectDrawBuffer && !externalIndirectDrawBuffer) {
                    drawContext.setIndirectData(count, instances, start);
                }
                bundleList.addBundle(fastBundle);
                if (this._colorWriteLocal && this._activeMRTMSAAAttachmentCount > 0) {
                    this._markActiveMRTMSAASlotsWritten(false);
                }
                this._reportDrawCall();
                return;
            }
        }

        const bindGroups = this._cacheBindGroups.getBindGroups(webgpuPipelineContext, drawContext, this._currentMaterialContext);
        if (!bindGroups) {
            // An external texture can't be imported: its video has no frame, for example
            if (this._snapshotRendering.record) {
                bundleList.numDrawCalls--;
            }
            return;
        }

        // only a draw announced by _keepInheritedState is recorded
        if (this._recordedDrawContext) {
            if (this._recordedDrawContext === this._currentDrawContext) {
                this._keepRecordedDraw(pipeline, bindGroups, drawKind, count, instancesCount, start);
            }
            this._recordedDrawContext = null;
        }

        if (!this._snapshotRendering.record) {
            this._applyRenderPassChanges(!this.compatibilityMode ? bundleList : null);
            if (!this.compatibilityMode) {
                this._counters.numBundleCreationNonCompatMode++;
                renderPass2 = this._device.createRenderBundleEncoder({
                    colorFormats: this._cacheRenderPipeline.colorFormats,
                    depthStencilFormat: this._depthTextureFormat,
                    sampleCount: WebGPUTextureHelper.GetSample(this.currentSampleCount),
                });
            }
        }

        if (indirectDrawBuffer && !externalIndirectDrawBuffer) {
            drawContext.setIndirectData(count, instances, start);
        }

        const commandBatching = this._renderPassCommandRecorderProvider && this._renderPassCommandBatching;
        if (commandBatching && this.compatibilityMode && !this._snapshotRendering.record) {
            let drawCommand: IWebGPURenderPassDrawCommand;
            if (drawKind === WebGPURenderPassDrawKind.INDEXED) {
                const indexedDrawCommand = commandBatching.indexedDrawCommand;
                indexedDrawCommand.indexBuffer = this._currentIndexBuffer!;
                indexedDrawCommand.indexFormat = this._currentIndexBuffer!.is32Bits ? WebGPUConstants.IndexFormat.Uint32 : WebGPUConstants.IndexFormat.Uint16;
                drawCommand = indexedDrawCommand;
            } else {
                drawCommand = commandBatching.nonIndexedDrawCommand;
            }
            drawCommand.renderPass = renderPass2;
            drawCommand.pipeline = pipeline;
            drawCommand.bindGroups = bindGroups;
            drawCommand.vertexBuffers = vertexBuffers;
            drawCommand.count = count;
            drawCommand.instancesCount = instancesCount;
            drawCommand.start = start;
            drawCommand.indirectDrawBuffer = indirectDrawBuffer;
            drawCommand.indirectDrawByteOffset = indirectDrawByteOffset;

            commandBatching.batcher.submit(drawCommand);
            if (this._colorWriteLocal && this._activeMRTMSAAAttachmentCount > 0) {
                this._markActiveMRTMSAASlotsWritten(false);
            }
            this._reportDrawCall();
            return;
        }

        // A provider can have pending compatibility-mode draws when switching to bundle recording.
        if (commandBatching) {
            commandBatching.batcher.flush();
        }

        renderPass2.setPipeline(pipeline);

        if (indexBuffer) {
            renderPass2.setIndexBuffer(indexBuffer.underlyingResource, indexFormat, 0);
        }

        for (let index = 0; index < vertexBuffers.length; index++) {
            const vertexBuffer = vertexBuffers[index];
            const buffer = vertexBuffer.effectiveBuffer;
            if (buffer) {
                renderPass2.setVertexBuffer(index, buffer.underlyingResource, vertexBuffer._validOffsetRange ? 0 : vertexBuffer.byteOffset);
            }
        }

        for (let i = 0; i < bindGroups.length; i++) {
            renderPass2.setBindGroup(i, bindGroups[i]);
        }

        if (indirectDrawBuffer) {
            if (indexed) {
                renderPass2.drawIndexedIndirect(indirectDrawBuffer, indirectDrawByteOffset);
            } else {
                renderPass2.drawIndirect(indirectDrawBuffer, indirectDrawByteOffset);
            }
        } else if (indexed) {
            renderPass2.drawIndexed(count, instances, start, 0, 0);
        } else {
            renderPass2.draw(count, instances, start, 0);
        }

        if (nonCompatMode) {
            const bundle = (renderPass2 as GPURenderBundleEncoder).finish();
            if (cacheFastBundle) {
                if (this._colorWriteLocal) {
                    drawContext._previousFastBundle = drawContext.fastBundle;
                    drawContext._previousFastBundlePipeline = drawContext._fastBundlePipeline;
                    drawContext.fastBundle = bundle;
                    drawContext._fastBundlePipeline = pipeline;
                } else {
                    drawContext._previousFastBundleWithoutColorWrite = drawContext._fastBundleWithoutColorWrite;
                    drawContext._previousFastBundleWithoutColorWritePipeline = drawContext._fastBundleWithoutColorWritePipeline;
                    drawContext._fastBundleWithoutColorWrite = bundle;
                    drawContext._fastBundleWithoutColorWritePipeline = pipeline;
                }
            }
            bundleList.addBundle(bundle);
        }

        if (this._colorWriteLocal && this._activeMRTMSAAAttachmentCount > 0) {
            this._markActiveMRTMSAASlotsWritten(this._snapshotRendering.record);
        }

        this._reportDrawCall();
    }

    private _validateFastBundleDraw(
        indexBuffer: Nullable<GPUBuffer>,
        indexFormat: GPUIndexFormat,
        indirectBuffer: Nullable<GPUBuffer>,
        indirectByteOffset: number,
        indexed: boolean,
        count: number,
        instances: number,
        start: number
    ): void {
        const context = this._currentDrawContext;
        const draw = context._fastBundleDraw;
        const vertexBuffers = this._cacheRenderPipeline.vertexBuffers;
        if (
            draw &&
            draw.indexBuffer === indexBuffer &&
            draw.indexFormat === indexFormat &&
            draw.indirectBuffer === indirectBuffer &&
            draw.indirectByteOffset === indirectByteOffset &&
            draw.indexed === indexed &&
            (indirectBuffer || (draw.count === count && draw.instances === instances && draw.start === start)) &&
            draw.vertexBuffers.length === vertexBuffers.length
        ) {
            let i = 0;
            for (; i < vertexBuffers.length; i++) {
                const vertexBuffer = vertexBuffers[i];
                if (
                    draw.vertexBuffers[i] !== (vertexBuffer.effectiveBuffer?.underlyingResource ?? null) ||
                    draw.vertexOffsets[i] !== (vertexBuffer._validOffsetRange ? 0 : vertexBuffer.byteOffset)
                ) {
                    break;
                }
            }
            if (i === vertexBuffers.length) {
                return;
            }
        }

        // Different meshes can share a draw context. Preserve pipeline variants only for the same draw.
        context._invalidateFastBundles();
        const next = (context._fastBundleDraw = draw ?? {
            indexBuffer,
            indexFormat,
            indirectBuffer,
            indirectByteOffset,
            indexed,
            count,
            instances,
            start,
            vertexBuffers: [],
            vertexOffsets: [],
        });
        next.indexBuffer = indexBuffer;
        next.indexFormat = indexFormat;
        next.indirectBuffer = indirectBuffer;
        next.indirectByteOffset = indirectByteOffset;
        next.indexed = indexed;
        next.count = count;
        next.instances = instances;
        next.start = start;
        next.vertexBuffers.length = next.vertexOffsets.length = vertexBuffers.length;
        for (let i = 0; i < vertexBuffers.length; i++) {
            const vertexBuffer = vertexBuffers[i];
            next.vertexBuffers[i] = vertexBuffer.effectiveBuffer?.underlyingResource ?? null;
            next.vertexOffsets[i] = vertexBuffer._validOffsetRange ? 0 : vertexBuffer.byteOffset;
        }
    }

    private _keepRecordedDraw(
        pipeline: GPURenderPipeline,
        bindGroups: GPUBindGroup[],
        drawKind: WebGPURenderPassDrawKind,
        count: number,
        instancesCount: number,
        start: number
    ): void {
        const drawContext = this._currentDrawContext;
        // the per-draw values of the effect are checked through the slot the draw context owns in the leftover uniform buffer
        const leftOver = (this._currentEffect!._pipelineContext as WebGPUPipelineContext).uniformBuffer;
        if (leftOver && (!this._useOwnerKeyedUniformBufferSlots || !leftOver._isOwnerSlotBound(drawContext))) {
            return;
        }
        const vertexBuffers = this._cacheRenderPipeline.vertexBuffers;
        const indexBuffer = this._currentIndexBuffer;
        // the record of the context and its arrays are filled again
        const draw = (drawContext._recordedDraw ??= { bindGroups: [], vertexBuffers: [], vertexOffsets: [], colorFormats: [] } as unknown as IWebGPURecordedDraw);
        draw.renderTarget = this._currentRenderTarget;
        draw.sampleCount = this.currentSampleCount;
        CopyInto(this._cacheRenderPipeline.colorFormats, draw.colorFormats);
        draw.depthFormat = this._depthTextureFormat;
        draw.pipeline = pipeline;
        CopyInto(bindGroups, draw.bindGroups);
        draw.indexBuffer = indexBuffer ? indexBuffer.underlyingResource : null;
        draw.indexFormat = indexBuffer?.is32Bits ? WebGPUConstants.IndexFormat.Uint32 : WebGPUConstants.IndexFormat.Uint16;
        const length = vertexBuffers.length;
        draw.vertexBuffers.length = draw.vertexOffsets.length = length;
        for (let i = 0; i < length; i++) {
            const vertexBuffer = vertexBuffers[i];
            draw.vertexBuffers[i] = vertexBuffer.effectiveBuffer?.underlyingResource ?? null;
            draw.vertexOffsets[i] = vertexBuffer._validOffsetRange ? 0 : vertexBuffer.byteOffset;
        }
        const externalIndirectDrawBuffer = drawContext._externalIndirectDrawBuffer;
        draw.indirectBuffer = externalIndirectDrawBuffer
            ? (externalIndirectDrawBuffer.underlyingResource as GPUBuffer)
            : drawContext._enableIndirectDrawInCompatMode
              ? (drawContext.indirectDrawBuffer ?? null)
              : null;
        draw.indirectByteOffset = externalIndirectDrawBuffer ? drawContext._externalIndirectDrawByteOffset : 0;
        draw.indexed = drawKind === WebGPURenderPassDrawKind.INDEXED;
        draw.count = count;
        draw.instances = instancesCount || 1;
        draw.start = start;
        draw.colorWrite = this._colorWriteLocal;
        draw.generation = this._recordedDrawsGeneration;
        draw.kept = true;
    }

    private static _HasSameFormats(recorded: (GPUTextureFormat | null)[], current: (GPUTextureFormat | null)[]): boolean {
        if (recorded.length !== current.length) {
            return false;
        }
        for (let i = 0; i < recorded.length; i++) {
            if (recorded[i] !== current[i]) {
                return false;
            }
        }
        return true;
    }

    /** @internal */
    public override _canEncodeRecordedDraw(drawWrapper: DrawWrapper, waitOwner: Nullable<{ _pipelinePendingFrameId: number; _pipelineDrawnFrameId: number }> = null): boolean {
        const drawContext = drawWrapper.drawContext as Nullable<WebGPUDrawContext>;
        const materialContext = drawWrapper.materialContext as Nullable<WebGPUMaterialContext>;
        const draw = drawContext?._recordedDraw;
        const effect = drawWrapper.effect;
        if (
            !this._snapshotRendering.record ||
            !draw?.kept ||
            draw.generation !== this._recordedDrawsGeneration ||
            !materialContext ||
            // a full draw enables the effect, which calls them
            effect?.onBind ||
            effect?._onBindObservable?.hasObservers() ||
            draw.renderTarget !== this._currentRenderTarget ||
            draw.sampleCount !== this.currentSampleCount ||
            // the bundle encoder takes the current formats, which its pipeline must match
            draw.depthFormat !== this._depthTextureFormat ||
            !WebGPUEngine._HasSameFormats(draw.colorFormats, this._cacheRenderPipeline.colorFormats) ||
            drawContext!.isDirty(materialContext.updateId) ||
            materialContext.isDirty ||
            materialContext.forceBindGroupCreation
        ) {
            return false;
        }
        // a mesh that waits for a render pipeline in one of its passes is left out of all of them (see _draw): its full draw does it
        if (
            waitOwner &&
            this.asynchronousPipelineCreation &&
            this._drawsMayWait &&
            this._lastPipelineWaitFrameId >= this.frameId - 1 &&
            waitOwner._pipelinePendingFrameId >= this.frameId - 1
        ) {
            return false;
        }
        return true;
    }

    /** @internal */
    public override _replayRecordedDraw(drawWrapper: DrawWrapper, waitOwner: Nullable<{ _pipelinePendingFrameId: number; _pipelineDrawnFrameId: number }> = null): boolean {
        if (!this._canEncodeRecordedDraw(drawWrapper, waitOwner)) {
            return false;
        }
        const drawContext = drawWrapper.drawContext as WebGPUDrawContext;
        const draw = drawContext._recordedDraw!;
        // drawn while recording, as a full draw marks it: a later pass whose pipeline the mesh waits for records the next frame (see _omitDraw)
        if (waitOwner && this.asynchronousPipelineCreation && this._drawsMayWait) {
            waitOwner._pipelineDrawnFrameId = this.frameId;
        }
        // the bind groups reference the slot of the draw context: used this frame, it is neither overwritten nor taken by another one
        (drawWrapper.effect?._pipelineContext as Nullable<WebGPUPipelineContext>)?.uniformBuffer?._markOwnerSlotUsed(drawContext);

        const bundleList = this._bundleList;
        this._getCurrentRenderPass();
        // as _draw: the stencil composer computes the effective state (enabled, reference) from the material's stencil the mesh set
        this.applyStates();
        this._applyRenderPassChanges(bundleList);
        // as before a full draw: the draws the batcher holds go first
        this._flushRenderPassCommands();
        const encoder = bundleList.getBundleEncoder(this._cacheRenderPipeline.colorFormats, this._depthTextureFormat, this.currentSampleCount);
        bundleList.numDrawCalls++;

        encoder.setPipeline(draw.pipeline);
        if (draw.indexBuffer) {
            encoder.setIndexBuffer(draw.indexBuffer, draw.indexFormat, 0);
        }
        for (let i = 0; i < draw.vertexBuffers.length; i++) {
            const buffer = draw.vertexBuffers[i];
            if (buffer) {
                encoder.setVertexBuffer(i, buffer, draw.vertexOffsets[i]);
            }
        }
        for (let i = 0; i < draw.bindGroups.length; i++) {
            encoder.setBindGroup(i, draw.bindGroups[i]);
        }
        if (draw.indirectBuffer) {
            if (draw.indexed) {
                encoder.drawIndexedIndirect(draw.indirectBuffer, draw.indirectByteOffset);
            } else {
                encoder.drawIndirect(draw.indirectBuffer, draw.indirectByteOffset);
            }
        } else if (draw.indexed) {
            encoder.drawIndexed(draw.count, draw.instances, draw.start, 0, 0);
        } else {
            encoder.draw(draw.count, draw.instances, draw.start, 0);
        }

        if (draw.colorWrite !== false && this._activeMRTMSAAAttachmentCount > 0) {
            this._markActiveMRTMSAASlotsWritten(true);
        }

        this._reportDrawCall();
        return true;
    }

    /** @internal */
    public override _canKeepRecordedDraw(drawWrapper: DrawWrapper): boolean {
        const drawContext = drawWrapper.drawContext as Nullable<WebGPUDrawContext>;
        const leftOver = (drawWrapper.effect?._pipelineContext as Nullable<WebGPUPipelineContext>)?.uniformBuffer;
        return !!drawContext && (!leftOver || (this._useOwnerKeyedUniformBufferSlots && leftOver._isOwnerSlotBound(drawContext)));
    }

    /** @internal */
    public override _hasSameDrawValues(drawWrapper: DrawWrapper, reference: DrawWrapper): boolean {
        const leftOver = (drawWrapper.effect?._pipelineContext as Nullable<WebGPUPipelineContext>)?.uniformBuffer;
        if (!leftOver) {
            return true;
        }
        const drawContext = drawWrapper.drawContext as Nullable<WebGPUDrawContext>;
        const referenceContext = reference.drawContext as Nullable<WebGPUDrawContext>;
        return !!drawContext && !!referenceContext && leftOver._isOwnerSlotEqual(drawContext, referenceContext);
    }

    /**
     * Draw a list of indexed primitives
     * @param fillMode defines the primitive to use
     * @param indexStart defines the starting index
     * @param indexCount defines the number of index to draw
     * @param instancesCount defines the number of instances to draw (if instantiation is enabled)
     */
    public drawElementsType(fillMode: number, indexStart: number, indexCount: number, instancesCount: number = 1): void {
        this._draw(WebGPURenderPassDrawKind.INDEXED, fillMode, indexStart, indexCount, instancesCount);
    }

    /**
     * Draw a list of unindexed primitives
     * @param fillMode defines the primitive to use
     * @param verticesStart defines the index of first vertex to draw
     * @param verticesCount defines the count of vertices to draw
     * @param instancesCount defines the number of instances to draw (if instantiation is enabled)
     */
    public drawArraysType(fillMode: number, verticesStart: number, verticesCount: number, instancesCount: number = 1): void {
        this._currentIndexBuffer = null;
        this._draw(WebGPURenderPassDrawKind.NON_INDEXED, fillMode, verticesStart, verticesCount, instancesCount);
    }

    //------------------------------------------------------------------------------
    //                        Async Pipeline Pre-Warming
    //------------------------------------------------------------------------------

    /**
     * Asynchronously pre-creates one or more render pipelines so they are cached and ready
     * to use without any compilation hitch when first rendered.
     *
     * Call this for effects and meshes that are not yet rendering but will be soon
     * (e.g. streaming content, predicted material changes, pre-loading the next level).
     *
     * When passing an array, cache state is configured per entry and restored at the end (and
     * before any later entry that infers winding, so user callbacks always observe live state).
     * All structured entries are validated synchronously before starting any compilation
     * (throwing a {@link RangeError} if `writeMask` is not an integer in `0..15`).
     *
     * @param options - a single options object, an array of options objects,
     *                  or a raw GPURenderPipelineDescriptor for complete control
     * @returns an array of Promises for the pipelines that had cache misses (empty if all were cached).
     *          When a raw GPURenderPipelineDescriptor is provided, always returns a single-element array.
     * @throws RangeError synchronously when any structured entry has a `writeMask` outside integer `0..15`
     */
    // eslint-disable-next-line no-restricted-syntax
    public createRenderPipelineAsync(
        options: IWebGPURenderPipelineAsyncCreationOptions | IWebGPURenderPipelineAsyncCreationOptions[] | GPURenderPipelineDescriptor
    ): Promise<GPURenderPipeline>[] {
        // Raw GPURenderPipelineDescriptor: bypass the cache and create directly
        if ("vertex" in options) {
            return [this._device.createRenderPipelineAsync(options as GPURenderPipelineDescriptor)];
        }

        const entries = Array.isArray(options) ? options.slice() : [options];
        const validatedWriteMasks = new Array<number>(entries.length);
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (!entry.mesh.geometry) {
                throw new Error("WebGPUEngine.createRenderPipelineAsync: mesh has no geometry to derive vertex/index buffers from.");
            }
            const writeMask = entry.writeMask ?? 0xf;
            if (!Number.isInteger(writeMask) || writeMask < 0 || writeMask > 0xf) {
                throw new RangeError(`WebGPUEngine.createRenderPipelineAsync: writeMask must be an integer between 0 and 15 (0x0..0xF), received ${writeMask}.`);
            }
            validatedWriteMasks[i] = writeMask;
        }
        const promises: Promise<GPURenderPipeline>[] = [];
        const cache = this._cacheRenderPipeline;
        let prewarmAlphaState: Nullable<AlphaState> = null;
        let cacheModified = false;

        const restoreLiveCacheState = () => {
            cache.setColorFormat(this._colorFormat);
            cache.setDepthStencilFormat(this._depthTextureFormat);
            cache.setBuffers(this._currentVertexBuffers ?? null, this._currentIndexBuffer, this._currentOverrideVertexBuffers ?? null);
            cache.setDepthCullingState(
                this._depthCullingState.cull ?? false,
                this._depthCullingState.frontFace ?? 2,
                this._depthCullingState.cullFace ?? 1,
                this._depthCullingState.zOffset,
                this._depthCullingState.zOffsetUnits,
                this._depthCullingState.depthTest ?? true,
                this._depthCullingState.depthMask ?? true,
                this._depthCullingState.depthFunc
            );
            cache.setAlphaBlendEnabled(this._alphaState._alphaBlend, this._alphaState._numTargetEnabled);
            cache.setAlphaBlendFactors(this._alphaState._blendFunctionParameters, this._alphaState._blendEquationParameters);
            cache.setStencilEnabled(this._stencilStateComposer.enabled ?? false);
            cache.setWriteMask(this.getColorWrite() ? 0xf : 0);
        };

        try {
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];

                // Reject an already-detached mesh before invoking its winding callback.
                if (!entry.mesh.geometry) {
                    throw new Error("WebGPUEngine.createRenderPipelineAsync: mesh has no geometry to derive vertex/index buffers from.");
                }

                // Resolve winding with the live pipeline cache intact so any world-matrix observer
                // (e.g. drawing, changing live blend state, or detaching geometry) never sees an
                // earlier entry's temporary prewarm state.
                let frontFace = entry.frontFace;
                if (frontFace === undefined || frontFace === null) {
                    if (cacheModified) {
                        restoreLiveCacheState();
                        cacheModified = false;
                    }
                    frontFace = this._getMeshFrontFace(entry.mesh, entry.effect, entry.subMesh);
                }

                // Re-read live geometry after winding resolution in case this mesh's own observer detached or replaced it.
                const geometry = entry.mesh.geometry;
                if (!geometry) {
                    throw new Error("WebGPUEngine.createRenderPipelineAsync: mesh has no geometry to derive vertex/index buffers from.");
                }

                cacheModified = true;

                // Render target formats
                cache.setColorFormat(entry.colorFormat ?? this._colorFormat);
                cache.setDepthStencilFormat(entry.depthStencilFormat ?? this._depthTextureFormat);

                // Vertex / index buffers from mesh
                cache.setBuffers(geometry.getVertexBuffers(), geometry.getIndexBuffer(), null);

                // Alpha / blend state
                const alphaMode = entry.alphaMode ?? Constants.ALPHA_DISABLE;
                const liveAlpha = this._alphaState;
                const hasSecondaryTargetBlend = liveAlpha._numTargetEnabled > Number(liveAlpha._alphaBlend[0]);
                if (alphaMode === Constants.ALPHA_DISABLE && !hasSecondaryTargetBlend) {
                    cache.setAlphaBlendEnabled([false], 0);
                } else {
                    const wantTarget0Blend = alphaMode !== Constants.ALPHA_DISABLE;
                    let alpha = liveAlpha;
                    if (wantTarget0Blend !== liveAlpha._alphaBlend[0] || (wantTarget0Blend && alphaMode !== this._alphaMode[0])) {
                        // The cache retains these arrays by reference. Don't change the live blend factors or depth mask to build a pipeline key.
                        if (!prewarmAlphaState) {
                            prewarmAlphaState = new AlphaState(this._caps.blendParametersPerTarget);
                        }
                        // Refresh every target slot from liveAlpha per entry so secondary-target changes
                        // (e.g. from an earlier entry's world-matrix observer) never leave stale scratch settings.
                        for (let t = 0; t < liveAlpha._alphaBlend.length; t++) {
                            prewarmAlphaState._alphaBlend[t] = liveAlpha._alphaBlend[t];
                        }
                        prewarmAlphaState._numTargetEnabled = liveAlpha._numTargetEnabled;
                        for (let p = 0; p < liveAlpha._blendFunctionParameters.length; p++) {
                            prewarmAlphaState._blendFunctionParameters[p] = liveAlpha._blendFunctionParameters[p];
                        }
                        for (let e = 0; e < liveAlpha._blendEquationParameters.length; e++) {
                            prewarmAlphaState._blendEquationParameters[e] = liveAlpha._blendEquationParameters[e];
                        }
                        alpha = prewarmAlphaState;
                        alpha.setAlphaBlend(wantTarget0Blend, 0);
                        if (wantTarget0Blend) {
                            alpha.setAlphaMode(alphaMode, 0);
                        }
                    }
                    cache.setAlphaBlendEnabled(alpha._alphaBlend, alpha._numTargetEnabled);
                    cache.setAlphaBlendFactors(alpha._blendFunctionParameters, alpha._blendEquationParameters);
                }

                // Depth / stencil state
                cache.setDepthWriteEnabled(entry.depthWrite ?? true);
                cache.setDepthTestEnabled(entry.depthTest ?? true);
                cache.setDepthCompare(entry.depthCompare ?? Constants.LEQUAL);

                // Rasterization state
                cache.setCullEnabled(entry.cullEnabled ?? true);
                cache.setCullFace(entry.cullFace ?? 1);
                cache.setFrontFace(frontFace);

                // Write mask (use the value validated during preflight)
                cache.setWriteMask(validatedWriteMasks[i]);

                // Stencil
                cache.setStencilEnabled(entry.stencilEnabled ?? false);

                const fillMode = entry.fillMode ?? Constants.MATERIAL_TriangleFillMode;
                const sampleCount = entry.sampleCount ?? this.currentSampleCount;

                // the texture state a draw gets from the same textures
                let textureState = 0;
                if (entry.textures) {
                    const materialContext = new WebGPUMaterialContext();
                    for (const name in entry.textures) {
                        materialContext.setTexture(name, entry.textures[name]);
                    }
                    textureState = this._getTextureState(entry.effect._pipelineContext as WebGPUPipelineContext, materialContext);
                }

                const promise = cache.preWarmPipeline(fillMode, entry.effect, sampleCount, textureState);
                if (promise) {
                    promises.push(promise);
                }
            }
        } finally {
            if (cacheModified) {
                restoreLiveCacheState();
            }
        }

        return promises;
    }

    //------------------------------------------------------------------------------
    //                              Dispose
    //------------------------------------------------------------------------------

    /**
     * Dispose and release all associated resources
     */
    public override dispose(): void {
        this._isDisposed = true;
        this._initGeneration++;
        if (this._activeInitAttempts) {
            for (const attempt of this._activeInitAttempts) {
                attempt.notifyLost();
            }
            this._activeInitAttempts.clear();
        }
        this._recoveryAttempt = null;
        this._publicInitWaiterGeneration++;
        this._settleContextLostRecovery?.(this._contextLostRecovery);
        this._clearQuad?.dispose();
        this._disposeWebGLUnpacker?.();
        // the commands not submitted yet never will be: their readbacks go on, and return nothing
        this._resolveSubmitted?.();
        // pipelines still being created complete into nothing
        this._pendingPipelinesGeneration++;
        this._cacheRenderPipeline?._forgetAwaitedPipelines();
        this.hideLoadingUI?.();
        this._timestampQuery?.dispose();
        this._mainTexture?.destroy();
        this._depthTexture?.destroy();
        this._textureHelper?.destroyDeferredTextures();
        this._bufferManager?.destroyDeferredBuffers();
        this._device?.destroy();

        _CommonDispose(this, this._renderingCanvas);

        super.dispose();

        // If this was the last WebGPU engine, reset the static caches shared by all WebGPU engines
        if (!EngineStore.Instances.some((engine) => engine.isWebGPU)) {
            WebGPUCacheRenderPipelineTree.ResetCache();
            WebGPUCacheBindGroups.ResetCache();
        }
    }

    //------------------------------------------------------------------------------
    //                              Misc
    //------------------------------------------------------------------------------

    /**
     * Gets the current render width
     * @param useScreen defines if screen size must be used (or the current render target if any)
     * @returns a number defining the current render width
     */
    public getRenderWidth(useScreen = false): number {
        if (!useScreen && this._currentRenderTarget) {
            return this._currentRenderTarget.width;
        }

        return this._renderingCanvas?.width ?? 0;
    }

    /**
     * Gets the current render height
     * @param useScreen defines if screen size must be used (or the current render target if any)
     * @returns a number defining the current render height
     */
    public getRenderHeight(useScreen = false): number {
        if (!useScreen && this._currentRenderTarget) {
            return this._currentRenderTarget.height;
        }

        return this._renderingCanvas?.height ?? 0;
    }

    //------------------------------------------------------------------------------
    //                              Errors
    //------------------------------------------------------------------------------

    /**
     * Get the current error code of the WebGPU context
     * @returns the error code
     */
    public getError(): number {
        // TODO WEBGPU. from the webgpu errors.
        return 0;
    }

    //------------------------------------------------------------------------------
    //                              External Textures
    //------------------------------------------------------------------------------

    /**
     * Creates an external texture
     * @param video video element
     * @returns the external texture, or null if external textures are not supported by the engine
     */
    public createExternalTexture(video: HTMLVideoElement): Nullable<ExternalTexture> {
        const texture = new WebGPUExternalTexture(video);
        return texture;
    }

    /**
     * Sets an internal texture to the according uniform.
     * @param name The name of the uniform in the effect
     * @param texture The texture to apply
     */
    public setExternalTexture(name: string, texture: Nullable<ExternalTexture>): void {
        if (!texture) {
            this._currentMaterialContext.setTexture(name, null);
            return;
        }
        this._setInternalTexture(name, texture);
    }

    //------------------------------------------------------------------------------
    //                              Samplers
    //------------------------------------------------------------------------------

    /**
     * Sets a texture sampler to the according uniform.
     * @param name The name of the uniform in the effect
     * @param sampler The sampler to apply
     */
    public setTextureSampler(name: string, sampler: Nullable<TextureSampler>): void {
        this._currentMaterialContext?.setSampler(name, sampler);
    }

    //------------------------------------------------------------------------------
    //                              Storage Buffers
    //------------------------------------------------------------------------------

    /**
     * Creates a storage buffer
     * @param data the data for the storage buffer or the size of the buffer
     * @param creationFlags flags to use when creating the buffer (see Constants.BUFFER_CREATIONFLAG_XXX). The BUFFER_CREATIONFLAG_STORAGE flag will be automatically added
     * @param label defines the label of the buffer (for debug purpose)
     * @returns the new buffer
     */
    public createStorageBuffer(data: DataArray | number, creationFlags: number, label?: string): DataBuffer {
        return this._createBuffer(data, creationFlags | Constants.BUFFER_CREATIONFLAG_STORAGE, label);
    }

    /**
     * Clears a storage buffer to zeroes
     * @param storageBuffer the storage buffer to clear
     * @param byteOffset the byte offset to start clearing (optional)
     * @param byteLength the byte length to clear (optional)
     */
    public clearStorageBuffer(storageBuffer: DataBuffer, byteOffset?: number, byteLength?: number): void {
        // clearBuffer is a command encoder operation and cannot be recorded while a render pass is open on the same encoder.
        this._endCurrentRenderPass();
        this._renderEncoder.clearBuffer(storageBuffer.underlyingResource, byteOffset, byteLength);
    }

    /**
     * Updates a storage buffer
     * @param buffer the storage buffer to update
     * @param data the data used to update the storage buffer
     * @param byteOffset the byte offset of the data
     * @param byteLength the byte length of the data
     */
    public updateStorageBuffer(buffer: DataBuffer, data: DataArray, byteOffset?: number, byteLength?: number): void {
        const dataBuffer = buffer as WebGPUDataBuffer;
        if (byteOffset === undefined) {
            byteOffset = 0;
        }

        let view: ArrayBufferView;
        if (byteLength === undefined) {
            if (data instanceof Array) {
                view = new Float32Array(data);
            } else if (ArrayBuffer.isView(data)) {
                view = data;
            } else {
                view = new Uint8Array(data);
            }
            byteLength = view.byteLength;
        } else {
            if (data instanceof Array) {
                view = new Float32Array(data);
            } else if (ArrayBuffer.isView(data)) {
                view = data;
            } else {
                view = new Uint8Array(data);
            }
        }

        this._bufferManager.setSubData(dataBuffer, byteOffset, view, 0, byteLength);
    }

    private async _readFromGPUBuffer(gpuBuffer: GPUBuffer, size: number, buffer?: ArrayBufferView, noDelay?: boolean): Promise<ArrayBufferView> {
        return await new Promise((resolve, reject) => {
            const readFromBuffer = () => {
                // eslint-disable-next-line github/no-then
                gpuBuffer.mapAsync(WebGPUConstants.MapMode.Read, 0, size).then(
                    () => {
                        const copyArrayBuffer = gpuBuffer.getMappedRange(0, size);
                        let data: ArrayBufferView | undefined = buffer;
                        if (data === undefined) {
                            data = new Uint8Array(size);
                            (data as Uint8Array).set(new Uint8Array(copyArrayBuffer));
                        } else {
                            const ctor = data.constructor as any; // we want to create result data with the same type as buffer (Uint8Array, Float32Array, ...)
                            data = new ctor(data.buffer);
                            (data as any).set(new ctor(copyArrayBuffer));
                        }
                        gpuBuffer.unmap();
                        this._bufferManager.releaseBuffer(gpuBuffer);
                        resolve(data!);
                    },
                    (reason) => {
                        if (this.isDisposed) {
                            resolve(new Uint8Array());
                        } else {
                            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
                            reject(reason);
                        }
                    }
                );
            };

            if (noDelay) {
                this.flushFramebuffer();
                readFromBuffer();
            } else {
                // we are using onEndFrameObservable because we need to map the gpuBuffer AFTER the command buffers
                // have been submitted, else we get the error: "Buffer used in a submit while mapped"
                this.onEndFrameObservable.addOnce(() => {
                    readFromBuffer();
                });
            }
        });
    }

    /**
     * Read data from a storage buffer
     * @param storageBuffer The storage buffer to read from
     * @param offset The offset in the storage buffer to start reading from (default: 0)
     * @param size  The number of bytes to read from the storage buffer (default: capacity of the buffer)
     * @param buffer The buffer to write the data we have read from the storage buffer to (optional)
     * @param noDelay If true, a call to flushFramebuffer will be issued so that the data can be read back immediately and not in engine.onEndFrameObservable. This can speed up data retrieval, at the cost of a small perf penalty (default: false).
     * @returns If not undefined, returns the (promise) buffer (as provided by the 4th parameter) filled with the data, else it returns a (promise) Uint8Array with the data read from the storage buffer
     */
    // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/promise-function-async
    public readFromStorageBuffer(storageBuffer: DataBuffer, offset?: number, size?: number, buffer?: ArrayBufferView, noDelay?: boolean): Promise<ArrayBufferView> {
        size = size || storageBuffer.capacity;

        const gpuBuffer = this._bufferManager.createRawBuffer(
            size,
            WebGPUConstants.BufferUsage.MapRead | WebGPUConstants.BufferUsage.CopyDst,
            undefined,
            "TempReadFromStorageBuffer"
        );

        this._renderEncoder.copyBufferToBuffer(storageBuffer.underlyingResource, offset ?? 0, gpuBuffer, 0, size);

        return this._readFromGPUBuffer(gpuBuffer, size, buffer, noDelay);
    }

    /**
     * Read data from multiple storage buffers
     * @param storageBuffers The list of storage buffers to read from
     * @param offset The offset in the storage buffer to start reading from (default: 0). This is the same offset for all storage buffers!
     * @param size  The number of bytes to read from each storage buffer (default: capacity of the first buffer)
     * @param buffer The buffer to write the data we have read from the storage buffers to (optional). If provided, the buffer should be large enough to hold the data from all storage buffers!
     * @param noDelay If true, a call to flushFramebuffer will be issued so that the data can be read back immediately and not in engine.onEndFrameObservable. This can speed up data retrieval, at the cost of a small perf penalty (default: false).
     * @returns If not undefined, returns the (promise) buffer (as provided by the 4th parameter) filled with the data, else it returns a (promise) Uint8Array with the data read from the storage buffer
     */
    // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/promise-function-async
    public readFromMultipleStorageBuffers(storageBuffers: DataBuffer[], offset?: number, size?: number, buffer?: ArrayBufferView, noDelay?: boolean): Promise<ArrayBufferView> {
        size = size || storageBuffers[0].capacity;

        const gpuBuffer = this._bufferManager.createRawBuffer(
            size * storageBuffers.length,
            WebGPUConstants.BufferUsage.MapRead | WebGPUConstants.BufferUsage.CopyDst,
            undefined,
            "TempReadFromMultipleStorageBuffers"
        );

        for (let i = 0; i < storageBuffers.length; i++) {
            this._renderEncoder.copyBufferToBuffer(storageBuffers[i].underlyingResource, offset ?? 0, gpuBuffer, i * size, size);
        }

        return this._readFromGPUBuffer(gpuBuffer, size * storageBuffers.length, buffer, noDelay);
    }

    /**
     * Sets a storage buffer in the shader
     * @param name Defines the name of the storage buffer as defined in the shader
     * @param buffer Defines the value to give to the uniform
     */
    public setStorageBuffer(name: string, buffer: Nullable<StorageBuffer>): void {
        this._currentDrawContext?.setBuffer(name, (buffer?.getBuffer() as WebGPUDataBuffer) ?? null);
    }
}
