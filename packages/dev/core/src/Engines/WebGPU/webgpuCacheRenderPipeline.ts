/* eslint-disable @typescript-eslint/naming-convention */
/* eslint-disable babylonjs/available */
/* eslint-disable jsdoc/require-jsdoc */
import { Constants } from "../constants";
import * as WebGPUConstants from "./webgpuConstants";
import { type Effect } from "../../Materials/effect";
import { type InternalTexture } from "../../Materials/Textures/internalTexture";
import { type Buffer, type IWebGPUGeometryVertexStateCache, type IWebGPUVertexStateCacheHolder, VertexBuffer } from "../../Buffers/buffer.pure";
import { type DataBuffer } from "../../Buffers/dataBuffer";
import { type Nullable } from "../../types";
import { type WebGPUHardwareTexture } from "./webgpuHardwareTexture";
import { type WebGPUPipelineContext } from "./webgpuPipelineContext";
import { WebGPUTextureHelper } from "./webgpuTextureHelper";
import { renderableTextureFormatToIndex } from "./webgpuTextureManager";
import { checkNonFloatVertexBuffers } from "core/Buffers/buffer.nonFloatVertexBuffers";
import { Logger } from "core/Misc/logger";
import { _CanMergeVertexBuffer, _HasValidVertexBufferOffsetRange } from "./webgpuVertexBufferLayout.functions";

enum StatePosition {
    StencilState = 0,
    DepthBias = 1,
    DepthBiasSlopeScale = 2,
    DepthStencilState = 3,
    MRTAttachments1 = 4,
    MRTAttachments2 = 5,
    RasterizationState = 6,
    ColorState = 7,
    ShaderStage = 8,
    TextureStage = 9,
    VertexState = 10, // vertex state (+ optional secondary MRT blend states) consumes positions 10, 11, ...

    NumStates = 11,
}

const alphaBlendFactorToIndex: { [name: number]: number } = {
    0: 1, // Zero
    1: 2, // One
    0x0300: 3, // SrcColor
    0x0301: 4, // OneMinusSrcColor
    0x0302: 5, // SrcAlpha
    0x0303: 6, // OneMinusSrcAlpha
    0x0304: 7, // DstAlpha
    0x0305: 8, // OneMinusDstAlpha
    0x0306: 9, // DstColor
    0x0307: 10, // OneMinusDstColor
    0x0308: 11, // SrcAlphaSaturated
    0x8001: 12, // BlendColor
    0x8002: 13, // OneMinusBlendColor
    0x8003: 14, // BlendColor (alpha)
    0x8004: 15, // OneMinusBlendColor (alpha)
    0x88f9: 16, // Src1Color
    0x88fa: 17, // OneMinusSrc1Color
    0x8589: 18, // Src1Alpha
    0x88fb: 19, // OneMinusSrc1Alpha
};

const alphaBlendEquationToIndex: { [name: number]: number } = {
    0x8006: 0, // Add
    0x8007: 1, // Min
    0x8008: 2, // Max
    0x800a: 3, // Subtract
    0x800b: 4, // ReverseSubtract
};

const stencilOpToIndex: { [name: number]: number } = {
    0x0000: 0, // ZERO
    0x1e00: 1, // KEEP
    0x1e01: 2, // REPLACE
    0x1e02: 3, // INCR
    0x1e03: 4, // DECR
    0x150a: 5, // INVERT
    0x8507: 6, // INCR_WRAP
    0x8508: 7, // DECR_WRAP
};

const float32Scratch = new Float32Array(1);
const uint32Scratch = new Uint32Array(float32Scratch.buffer);

function Float32ToUint32(value: number): number {
    if (value === 0 && 1 / value > 0) {
        return 0;
    }
    float32Scratch[0] = value;
    return uint32Scratch[0];
}

// VertexBuffer.hashCode uses at most bit 23 for WebGPU's maximum 2048-byte stride.
const vertexBufferLayoutContinuation = 1 << 26;
// The layout of the empty vertex buffer has no stride, which no other vertex buffer with the same hash code has.
const emptyVertexBufferLayout = 1 << 24;
// Secondary MRT blend words sit above bit 27 so they remain 30-bit Smis without colliding with vertex attribute or negative offset words.
const secondaryMrtBlendMarker = 1 << 28;

/** @internal */
export abstract class WebGPUCacheRenderPipeline {
    public static LogErrorIfNoVertexBuffer = false;

    public static NumCacheHitWithoutHash = 0;
    public static NumCacheHitWithHash = 0;
    public static NumCacheMiss = 0;
    public static NumPipelineCreationLastFrame = 0;

    public disabled: boolean;

    /**
     * The pipeline being created for the last tryGetRenderPipeline call that returned null
     */
    public lastPendingPipeline: Nullable<Promise<GPURenderPipeline>> = null;

    private static _NumPipelineCreationCurrentFrame = 0;

    // pipelines being created asynchronously, by cache token (the cache is shared): one creation per pipeline configuration
    private static _PendingPipelines = new Map<any, Promise<GPURenderPipeline>>();
    // cache tokens whose asynchronous creation failed: created synchronously at their next miss, which reports the error as usual
    private static _FailedPipelines = new Set<any>();
    // bumped when the cache is reset (a device change, the last engine disposed): a creation that completes after it is ignored
    private static _AsyncGeneration = 0;

    /**
     * The number of pipelines being created asynchronously, for all the engines (they share the pipeline cache). The readiness of an
     * engine counts only the creations it waits for (numAwaitedPipelines of its cache)
     */
    public static get NumPendingPipelines(): number {
        return WebGPUCacheRenderPipeline._PendingPipelines.size;
    }

    /**
     * Forgets the asynchronous creations, pending and failed (the cache was reset): one that completes later, on the device it was
     * started on, is ignored, neither kept nor reported.
     * @internal
     */
    public static _ResetAsyncCreations(): void {
        WebGPUCacheRenderPipeline._AsyncGeneration++;
        WebGPUCacheRenderPipeline._PendingPipelines.clear();
        WebGPUCacheRenderPipeline._FailedPipelines.clear();
    }

    // the asynchronous creations this cache (its engine) waits for: started by it, or by another engine and drawn by this one too. A
    // creation removes itself from the set it was added to, so one that completes after the set was forgotten does not count
    private _awaitedPipelines = new Set<Promise<GPURenderPipeline>>();

    /**
     * The number of pipelines this cache waits for while they are created asynchronously: the readiness of its engine. A creation
     * for another engine counts once this one draws the same pipeline
     */
    public get numAwaitedPipelines(): number {
        return this._awaitedPipelines.size;
    }

    /**
     * Forgets the creations this cache waits for (its device was lost, its engine disposed): they no longer count, even when they
     * complete later.
     * @internal
     */
    public _forgetAwaitedPipelines(): void {
        this._awaitedPipelines = new Set();
    }

    /** Index of the effect id in the states */
    protected static readonly _ShaderStageIndex = StatePosition.ShaderStage;

    protected _states: number[];
    protected _statesLength: number;
    protected _stateDirtyLowestIndex: number;
    public lastStateDirtyLowestIndex: number; // for stats only

    private _device: GPUDevice;
    private _isDirty: boolean;
    private _emptyVertexBuffer: VertexBuffer;
    private _parameter: { token: any; pipeline: Nullable<GPURenderPipeline> };
    private _kMaxVertexBufferStride;

    private _shaderId: number;
    private _alphaToCoverageEnabled: boolean;
    private _frontFace: number;
    private _cullEnabled: boolean;
    private _cullFace: number;
    private _clampDepth: boolean;
    private _rasterizationState: number;
    private _depthBias: number;
    private _depthBiasHi2 = 0;
    private _depthBiasClamp: number = 0;
    private _depthBiasSlopeScale: number;
    private _slopeScaleHi2 = 0;
    private _colorFormat: number;
    private _colorState: number;
    private _secondaryBlendStates = [0, 0, 0, 0, 0, 0, 0];
    private _secondaryBlendStateCount = 0;
    private _webgpuColorFormat: (GPUTextureFormat | null)[];
    private _mrtAttachments1: number;
    private _mrtAttachments2: number;
    private _mrtFormats: (GPUTextureFormat | null)[];
    private _mrtEnabledMask: number;
    private _alphaBlendEnabled: boolean[];
    private _numAlphaBlendTargetsEnabled: number;
    private _alphaBlendFuncParams: Array<Nullable<number>>;
    private _alphaBlendEqParams: Array<Nullable<number>>;
    private _writeMask: number;
    private _depthStencilFormat: number;
    private _webgpuDepthStencilFormat: GPUTextureFormat | undefined;
    private _depthTestEnabled: boolean;
    private _depthWriteEnabled: boolean;
    private _depthCompare: number;
    private _stencilEnabled: boolean;
    private _stencilFrontCompare: number;
    private _stencilFrontDepthFailOp: number;
    private _stencilFrontPassOp: number;
    private _stencilFrontFailOp: number;
    private _stencilBackCompare: number;
    private _stencilBackDepthFailOp: number;
    private _stencilBackPassOp: number;
    private _stencilBackFailOp: number;
    private _stencilReadMask: number;
    private _stencilWriteMask: number;
    private _stencilState: number;
    private _depthStencilState: number;
    private _vertexBuffers: Nullable<{ [key: string]: Nullable<VertexBuffer> }>;
    private _overrideVertexBuffers: Nullable<{ [key: string]: Nullable<VertexBuffer> }>;
    private _vertexStateCache: Nullable<IWebGPUVertexStateCacheHolder> = null;
    private _textureState: number;
    private _textureStateLow = -1;
    private _textureStateHi2 = 0;
    private _useTextureStage: boolean;

    constructor(device: GPUDevice, emptyVertexBuffer: VertexBuffer) {
        this._device = device;
        this._useTextureStage = true; // we force usage because we must handle depth textures with "float" filtering, which can't be fixed by a caps (like "textureFloatLinearFiltering" can for float textures)
        // Pre-fill with 0 so V8 keeps _states in PACKED_SMI_ELEMENTS across all lookups.
        this._states = new Array(StatePosition.VertexState + 2 * (device.limits.maxVertexAttributes || 16) + 7).fill(0);
        this._statesLength = 0;
        this._stateDirtyLowestIndex = 0;
        this._emptyVertexBuffer = emptyVertexBuffer;
        this._mrtFormats = [];
        this._parameter = { token: undefined, pipeline: null };
        this.disabled = false;
        this.vertexBuffers = [];
        this._kMaxVertexBufferStride = device.limits.maxVertexBufferArrayStride || 2048;
        this.reset();
    }

    public reset(): void {
        this._isDirty = true;
        this._shaderId = -1;
        this._rasterizationState = -1;
        this._colorState = -1;
        this._secondaryBlendStateCount = 0;
        this._stencilState = -1;
        this._depthStencilState = -1;
        this._mrtAttachments1 = -1;
        this._mrtAttachments2 = -1;
        this._textureState = -1;
        this._textureStateLow = -1;
        this._textureStateHi2 = 0;
        this._depthBias = NaN;
        this._depthBiasHi2 = 0;
        this._depthBiasSlopeScale = NaN;
        this._slopeScaleHi2 = 0;
        this.vertexBuffers.length = 0;
        this.setAlphaToCoverage(false);
        this.resetDepthCullingState();
        this.setClampDepth(false);
        this.setDepthBias(0);
        //this.setDepthBiasClamp(0);
        this._webgpuColorFormat = [WebGPUConstants.TextureFormat.BGRA8Unorm];
        this.setColorFormat(WebGPUConstants.TextureFormat.BGRA8Unorm);
        this.setMRT([]);
        this.setAlphaBlendEnabled([false], 1);
        this.setAlphaBlendFactors([null, null, null, null], [null, null]);
        this.setWriteMask(0xf);
        this.setDepthStencilFormat(WebGPUConstants.TextureFormat.Depth24PlusStencil8);
        this.setStencilEnabled(false);
        this.resetStencilState();
        this.setBuffers(null, null, null);
        this._setTextureState(0);
    }

    protected abstract _getRenderPipeline(param: { token: any; pipeline: Nullable<GPURenderPipeline> }): void;
    protected abstract _setRenderPipeline(param: { token: any; pipeline: Nullable<GPURenderPipeline> }): void;

    public readonly vertexBuffers: VertexBuffer[];
    public readonly indexBuffer: Nullable<DataBuffer>;

    public get colorFormats(): (GPUTextureFormat | null)[] {
        return (this._mrtAttachments1 | this._mrtAttachments2) !== 0 ? this._mrtFormats : this._webgpuColorFormat;
    }

    public readonly mrtAttachments: number[];
    public readonly mrtTextureArray: InternalTexture[];
    public readonly mrtTextureCount: number = 0;

    /**
     * Performs the cache state setup and lookup for a render pipeline.
     * @param fillMode defines the fill mode used to configure the rasterization state
     * @param effect defines the effect containing the shader and vertex input layout
     * @param sampleCount defines the number of samples to use for MSAA
     * @param textureState defines the encoded texture state used for the pipeline cache key
     * @returns the cached pipeline on hit, or null on miss (with cache state ready for creation)
     */
    private _lookupRenderPipeline(fillMode: number, effect: Effect, sampleCount: number, textureState: number): Nullable<GPURenderPipeline> {
        this._setShaderStage(effect.uniqueId);
        this._setTextureState(textureState);
        this._setRasterizationState(fillMode, sampleCount);
        this._setColorStates();
        this._setDepthStencilState();
        this._setVertexState(effect);

        this.lastStateDirtyLowestIndex = this._stateDirtyLowestIndex;

        if (!this._isDirty && this._parameter.pipeline) {
            this._stateDirtyLowestIndex = this._statesLength;
            WebGPUCacheRenderPipeline.NumCacheHitWithoutHash++;
            return this._parameter.pipeline;
        }

        this._getRenderPipeline(this._parameter);

        this._isDirty = false;
        this._stateDirtyLowestIndex = this._statesLength;

        if (this._parameter.pipeline) {
            WebGPUCacheRenderPipeline.NumCacheHitWithHash++;
            return this._parameter.pipeline;
        }

        return null;
    }

    public getRenderPipeline(fillMode: number, effect: Effect, sampleCount: number, textureState = 0): GPURenderPipeline {
        sampleCount = WebGPUTextureHelper.GetSample(sampleCount);

        if (this.disabled) {
            const topology = WebGPUCacheRenderPipeline._GetTopology(fillMode);

            this._setVertexState(effect); // to fill this.vertexBuffers with correct data
            this._setTextureState(textureState);

            this._parameter.pipeline = this._createRenderPipeline(effect, topology, sampleCount);

            WebGPUCacheRenderPipeline.NumCacheMiss++;
            WebGPUCacheRenderPipeline._NumPipelineCreationCurrentFrame++;

            return this._parameter.pipeline;
        }

        const cached = this._lookupRenderPipeline(fillMode, effect, sampleCount, textureState);
        if (cached) {
            return cached;
        }

        const topology = WebGPUCacheRenderPipeline._GetTopology(fillMode);

        this._parameter.pipeline = this._createRenderPipeline(effect, topology, sampleCount);
        this._setRenderPipeline(this._parameter);

        WebGPUCacheRenderPipeline.NumCacheMiss++;
        WebGPUCacheRenderPipeline._NumPipelineCreationCurrentFrame++;

        return this._parameter.pipeline;
    }

    /**
     * Like getRenderPipeline, but a pipeline missing from the cache is created asynchronously (preWarmPipeline) and null is returned
     * until it is cached; the pending creation is then in lastPendingPipeline. A pipeline whose asynchronous creation failed is
     * created synchronously at its next miss, so that its error is reported as with getRenderPipeline.
     * @param fillMode defines the fill mode used to configure the rasterization state
     * @param effect defines the effect containing the shader and vertex input layout
     * @param sampleCount defines the number of samples to use for MSAA
     * @param textureState defines the encoded texture state used for the pipeline cache key
     * @returns the pipeline, or null while it is being created
     */
    public tryGetRenderPipeline(fillMode: number, effect: Effect, sampleCount: number, textureState = 0): Nullable<GPURenderPipeline> {
        if (this.disabled) {
            return this.getRenderPipeline(fillMode, effect, sampleCount, textureState);
        }

        const cached = this._lookupRenderPipeline(fillMode, effect, WebGPUTextureHelper.GetSample(sampleCount), textureState);
        if (cached) {
            return cached;
        }

        if (WebGPUCacheRenderPipeline._FailedPipelines.delete(this._parameter.token)) {
            return this.getRenderPipeline(fillMode, effect, sampleCount, textureState);
        }

        this.lastPendingPipeline = this.preWarmPipeline(fillMode, effect, sampleCount, textureState);

        return null;
    }

    public endFrame(): void {
        WebGPUCacheRenderPipeline.NumPipelineCreationLastFrame = WebGPUCacheRenderPipeline._NumPipelineCreationCurrentFrame;
        WebGPUCacheRenderPipeline._NumPipelineCreationCurrentFrame = 0;
    }

    public setAlphaToCoverage(enabled: boolean): void {
        this._alphaToCoverageEnabled = enabled;
    }

    public setFrontFace(frontFace: number): void {
        this._frontFace = frontFace;
    }

    public setCullEnabled(enabled: boolean): void {
        this._cullEnabled = enabled;
    }

    public setCullFace(cullFace: number): void {
        this._cullFace = cullFace;
    }

    public setClampDepth(clampDepth: boolean): void {
        this._clampDepth = clampDepth;
    }

    public resetDepthCullingState(): void {
        this.setDepthCullingState(false, 2, 1, 0, 0, true, true, Constants.ALWAYS);
    }

    public setDepthCullingState(
        cullEnabled: boolean,
        frontFace: number,
        cullFace: number,
        zOffset: number,
        zOffsetUnits: number,
        depthTestEnabled: boolean,
        depthWriteEnabled: boolean,
        depthCompare: Nullable<number>
    ): void {
        this._depthWriteEnabled = depthWriteEnabled;
        this._depthTestEnabled = depthTestEnabled;
        this._depthCompare = (depthCompare ?? Constants.ALWAYS) - 0x0200;
        this._cullFace = cullFace;
        this._cullEnabled = cullEnabled;
        this._frontFace = frontFace;
        this.setDepthBiasSlopeScale(zOffset);
        this.setDepthBias(zOffsetUnits);
    }

    public setDepthBias(depthBias: number): void {
        if (this._depthBias !== depthBias) {
            this._depthBias = depthBias;
            const u = (Math.trunc(depthBias) | 0) >>> 0;
            this._depthBiasHi2 = u >>> 30;
            this._states[StatePosition.DepthBias] = u & 0x3fffffff;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.DepthBias);
        }
    }

    /*public setDepthBiasClamp(depthBiasClamp: number): void {
        if (this._depthBiasClamp !== depthBiasClamp) {
            this._depthBiasClamp = depthBiasClamp;
            this._states[StatePosition.DepthBiasClamp] = depthBiasClamp.toString();
            this._isDirty = true;
        }
    }*/

    public setDepthBiasSlopeScale(depthBiasSlopeScale: number): void {
        if (this._depthBiasSlopeScale !== depthBiasSlopeScale) {
            this._depthBiasSlopeScale = depthBiasSlopeScale;
            const u = Float32ToUint32(depthBiasSlopeScale);
            this._slopeScaleHi2 = u >>> 30;
            this._states[StatePosition.DepthBiasSlopeScale] = u & 0x3fffffff;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.DepthBiasSlopeScale);
        }
    }

    public setColorFormat(format: GPUTextureFormat | null): void {
        this._webgpuColorFormat[0] = format;
        this._colorFormat = renderableTextureFormatToIndex[format ?? ""];
    }

    // Must be called after setMRT!
    public setMRTAttachments(attachments: number[]): void {
        (this.mrtAttachments as any) = attachments;
        let mask = 0;
        for (let i = 0; i < attachments.length; ++i) {
            if (attachments[i] !== 0) {
                mask += 1 << i;
            }
        }
        if (this._mrtEnabledMask !== mask) {
            this._mrtEnabledMask = mask;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.RasterizationState);
        }
    }

    public setMRT(textureArray: InternalTexture[], textureCount?: number): void {
        textureCount = textureCount ?? textureArray.length;
        if (textureCount > 8) {
            // We only support 8 MRTs in WebGPU, so we throw an error if we try to set more than that.
            throw new Error("Can't handle more than 8 attachments for a MRT in cache render pipeline!");
        }
        (this.mrtTextureArray as any) = textureArray;
        (this.mrtTextureCount as any) = textureCount;

        // Encode up to 8 6-bit MRT format indices across two 24-bit Smi words (targets 0..3 and 4..7).
        this._mrtEnabledMask = 0xffff; // all textures are enabled at start (meaning we can write to them). Calls to setMRTAttachments may disable some

        let mrtAttachments1 = 0;
        let mrtAttachments2 = 0;

        for (let i = 0; i < textureCount; ++i) {
            const texture = textureArray[i];
            const gpuWrapper = texture?._hardwareTexture as Nullable<WebGPUHardwareTexture>;

            this._mrtFormats[i] = gpuWrapper?.format ?? this._webgpuColorFormat[0];

            const formatIndex = renderableTextureFormatToIndex[this._mrtFormats[i] ?? ""] & 0x3f;
            if (i < 4) {
                mrtAttachments1 |= formatIndex << (i * 6);
            } else {
                mrtAttachments2 |= formatIndex << ((i - 4) * 6);
            }
        }
        this._mrtFormats.length = textureCount;
        if (this._mrtAttachments1 !== mrtAttachments1) {
            this._mrtAttachments1 = mrtAttachments1;
            this._states[StatePosition.MRTAttachments1] = mrtAttachments1;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.MRTAttachments1);
        }
        if (this._mrtAttachments2 !== mrtAttachments2) {
            this._mrtAttachments2 = mrtAttachments2;
            this._states[StatePosition.MRTAttachments2] = mrtAttachments2;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.MRTAttachments2);
        }
    }

    public setAlphaBlendEnabled(enabled: boolean[], numAlphaBlendTargetsEnabled: number): void {
        this._alphaBlendEnabled = enabled;
        this._numAlphaBlendTargetsEnabled = numAlphaBlendTargetsEnabled;
    }

    public setAlphaBlendFactors(factors: Array<Nullable<number>>, operations: Array<Nullable<number>>): void {
        this._alphaBlendFuncParams = factors;
        this._alphaBlendEqParams = operations;
    }

    public setWriteMask(mask: number): void {
        this._writeMask = mask;
    }

    public setDepthStencilFormat(format: GPUTextureFormat | undefined): void {
        this._webgpuDepthStencilFormat = format;
        this._depthStencilFormat = format === undefined ? 0 : renderableTextureFormatToIndex[format];
    }

    public setDepthTestEnabled(enabled: boolean): void {
        this._depthTestEnabled = enabled;
    }

    public setDepthWriteEnabled(enabled: boolean): void {
        this._depthWriteEnabled = enabled;
    }

    public setDepthCompare(func: Nullable<number>): void {
        this._depthCompare = (func ?? Constants.ALWAYS) - 0x0200;
    }

    public setStencilEnabled(enabled: boolean): void {
        this._stencilEnabled = enabled;
    }

    public setStencilCompare(func: Nullable<number>): void {
        this._stencilFrontCompare = (func ?? Constants.ALWAYS) - 0x0200;
    }

    public setStencilDepthFailOp(op: Nullable<number>): void {
        this._stencilFrontDepthFailOp = op === null ? 1 /* KEEP */ : stencilOpToIndex[op];
    }

    public setStencilPassOp(op: Nullable<number>): void {
        this._stencilFrontPassOp = op === null ? 2 /* REPLACE */ : stencilOpToIndex[op];
    }

    public setStencilFailOp(op: Nullable<number>): void {
        this._stencilFrontFailOp = op === null ? 1 /* KEEP */ : stencilOpToIndex[op];
    }

    public setStencilBackCompare(func: Nullable<number>): void {
        this._stencilBackCompare = (func ?? Constants.ALWAYS) - 0x0200;
    }

    public setStencilBackDepthFailOp(op: Nullable<number>): void {
        this._stencilBackDepthFailOp = op === null ? 1 /* KEEP */ : stencilOpToIndex[op];
    }

    public setStencilBackPassOp(op: Nullable<number>): void {
        this._stencilBackPassOp = op === null ? 2 /* REPLACE */ : stencilOpToIndex[op];
    }

    public setStencilBackFailOp(op: Nullable<number>): void {
        this._stencilBackFailOp = op === null ? 1 /* KEEP */ : stencilOpToIndex[op];
    }

    public setStencilReadMask(mask: number): void {
        this._stencilReadMask = mask;
    }

    public setStencilWriteMask(mask: number): void {
        this._stencilWriteMask = mask;
    }

    public resetStencilState(): void {
        this.setStencilState(false, Constants.ALWAYS, Constants.KEEP, Constants.REPLACE, Constants.KEEP, 0xff, 0xff);
    }

    public setStencilState(
        stencilEnabled: boolean,
        compare: Nullable<number>,
        depthFailOp: Nullable<number>,
        passOp: Nullable<number>,
        failOp: Nullable<number>,
        readMask: number,
        writeMask: number,
        backCompare: Nullable<number> = null,
        backDepthFailOp: Nullable<number> = null,
        backPassOp: Nullable<number> = null,
        backFailOp: Nullable<number> = null
    ): void {
        this._stencilEnabled = stencilEnabled;
        this._stencilFrontCompare = (compare ?? Constants.ALWAYS) - 0x0200;
        this._stencilFrontDepthFailOp = depthFailOp === null ? 1 /* KEEP */ : stencilOpToIndex[depthFailOp];
        this._stencilFrontPassOp = passOp === null ? 2 /* REPLACE */ : stencilOpToIndex[passOp];
        this._stencilFrontFailOp = failOp === null ? 1 /* KEEP */ : stencilOpToIndex[failOp];
        this._stencilBackCompare = (backCompare ?? Constants.ALWAYS) - 0x0200;
        this._stencilBackDepthFailOp = backDepthFailOp === null ? 1 /* KEEP */ : stencilOpToIndex[backDepthFailOp];
        this._stencilBackPassOp = backPassOp === null ? 2 /* REPLACE */ : stencilOpToIndex[backPassOp];
        this._stencilBackFailOp = backFailOp === null ? 1 /* KEEP */ : stencilOpToIndex[backFailOp];
        this.setStencilReadMask(readMask);
        this.setStencilWriteMask(writeMask);
    }

    public setBuffers(
        vertexBuffers: Nullable<{ [key: string]: Nullable<VertexBuffer> }>,
        indexBuffer: Nullable<DataBuffer>,
        overrideVertexBuffers: Nullable<{ [key: string]: Nullable<VertexBuffer> }>,
        vertexStateCache: Nullable<IWebGPUVertexStateCacheHolder> = null
    ): void {
        this._vertexBuffers = vertexBuffers;
        this._overrideVertexBuffers = overrideVertexBuffers;
        this._vertexStateCache = overrideVertexBuffers ? null : vertexStateCache;
        (this.indexBuffer as Nullable<DataBuffer>) = indexBuffer;
    }

    /** @internal */
    public releaseVertexStateCache(vertexStateCache: IWebGPUVertexStateCacheHolder, vertexBuffers?: Nullable<{ [key: string]: Nullable<VertexBuffer> }>): void {
        if (this._vertexStateCache === vertexStateCache || (vertexBuffers && this._vertexBuffers === vertexBuffers)) {
            this._vertexStateCache = null;
            this._vertexBuffers = null;
            this._overrideVertexBuffers = null;
            (this.indexBuffer as Nullable<DataBuffer>) = null;
            this.vertexBuffers.length = 0;
        }
    }

    private static _GetTopology(fillMode: number): GPUPrimitiveTopology {
        switch (fillMode) {
            // Triangle views
            case Constants.MATERIAL_TriangleFillMode:
                return WebGPUConstants.PrimitiveTopology.TriangleList;
            case Constants.MATERIAL_PointFillMode:
                return WebGPUConstants.PrimitiveTopology.PointList;
            case Constants.MATERIAL_WireFrameFillMode:
                return WebGPUConstants.PrimitiveTopology.LineList;
            // Draw modes
            case Constants.MATERIAL_PointListDrawMode:
                return WebGPUConstants.PrimitiveTopology.PointList;
            case Constants.MATERIAL_LineListDrawMode:
                return WebGPUConstants.PrimitiveTopology.LineList;
            case Constants.MATERIAL_LineLoopDrawMode:
                // return this._gl.LINE_LOOP;
                // TODO WEBGPU. Line Loop Mode Fallback at buffer load time.
                // eslint-disable-next-line no-throw-literal
                throw "LineLoop is an unsupported fillmode in WebGPU";
            case Constants.MATERIAL_LineStripDrawMode:
                return WebGPUConstants.PrimitiveTopology.LineStrip;
            case Constants.MATERIAL_TriangleStripDrawMode:
                return WebGPUConstants.PrimitiveTopology.TriangleStrip;
            case Constants.MATERIAL_TriangleFanDrawMode:
                // return this._gl.TRIANGLE_FAN;
                // TODO WEBGPU. Triangle Fan Mode Fallback at buffer load time.
                // eslint-disable-next-line no-throw-literal
                throw "TriangleFan is an unsupported fillmode in WebGPU";
            default:
                return WebGPUConstants.PrimitiveTopology.TriangleList;
        }
    }

    private static _GetAphaBlendOperation(operation: Nullable<number>): GPUBlendOperation {
        switch (operation) {
            case Constants.GL_ALPHA_EQUATION_ADD:
                return WebGPUConstants.BlendOperation.Add;
            case Constants.GL_ALPHA_EQUATION_SUBTRACT:
                return WebGPUConstants.BlendOperation.Subtract;
            case Constants.GL_ALPHA_EQUATION_REVERSE_SUBTRACT:
                return WebGPUConstants.BlendOperation.ReverseSubtract;
            case Constants.GL_ALPHA_EQUATION_MIN:
                return WebGPUConstants.BlendOperation.Min;
            case Constants.GL_ALPHA_EQUATION_MAX:
                return WebGPUConstants.BlendOperation.Max;
            default:
                return WebGPUConstants.BlendOperation.Add;
        }
    }

    private static _GetAphaBlendFactor(factor: Nullable<number>): GPUBlendFactor {
        switch (factor) {
            case 0:
                return WebGPUConstants.BlendFactor.Zero;
            case 1:
                return WebGPUConstants.BlendFactor.One;
            case Constants.GL_ALPHA_FUNCTION_SRC:
                return WebGPUConstants.BlendFactor.Src;
            case Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_COLOR:
                return WebGPUConstants.BlendFactor.OneMinusSrc;
            case Constants.GL_ALPHA_FUNCTION_SRC_ALPHA:
                return WebGPUConstants.BlendFactor.SrcAlpha;
            case Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA:
                return WebGPUConstants.BlendFactor.OneMinusSrcAlpha;
            case Constants.GL_ALPHA_FUNCTION_DST_ALPHA:
                return WebGPUConstants.BlendFactor.DstAlpha;
            case Constants.GL_ALPHA_FUNCTION_ONE_MINUS_DST_ALPHA:
                return WebGPUConstants.BlendFactor.OneMinusDstAlpha;
            case Constants.GL_ALPHA_FUNCTION_DST_COLOR:
                return WebGPUConstants.BlendFactor.Dst;
            case Constants.GL_ALPHA_FUNCTION_ONE_MINUS_DST_COLOR:
                return WebGPUConstants.BlendFactor.OneMinusDst;
            case Constants.GL_ALPHA_FUNCTION_SRC_ALPHA_SATURATED:
                return WebGPUConstants.BlendFactor.SrcAlphaSaturated;
            case Constants.GL_ALPHA_FUNCTION_CONSTANT_COLOR:
            case Constants.GL_ALPHA_FUNCTION_CONSTANT_ALPHA:
                return WebGPUConstants.BlendFactor.Constant;
            case Constants.GL_ALPHA_FUNCTION_ONE_MINUS_CONSTANT_COLOR:
            case Constants.GL_ALPHA_FUNCTION_ONE_MINUS_CONSTANT_ALPHA:
                return WebGPUConstants.BlendFactor.OneMinusConstant;
            case Constants.GL_ALPHA_FUNCTION_SRC1_COLOR:
                return WebGPUConstants.BlendFactor.Src1 as GPUBlendFactor;
            case Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC1_COLOR:
                return WebGPUConstants.BlendFactor.OneMinusSrc1 as GPUBlendFactor;
            case Constants.GL_ALPHA_FUNCTION_SRC1_ALPHA:
                return WebGPUConstants.BlendFactor.Src1Alpha as GPUBlendFactor;
            case Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC1_ALPHA:
                return WebGPUConstants.BlendFactor.OneMinusSrc1Alpha as GPUBlendFactor;
            default:
                return WebGPUConstants.BlendFactor.One;
        }
    }

    private static _GetCompareFunction(compareFunction: number): GPUCompareFunction {
        switch (compareFunction) {
            case 0: // NEVER
                return WebGPUConstants.CompareFunction.Never;
            case 1: // LESS
                return WebGPUConstants.CompareFunction.Less;
            case 2: // EQUAL
                return WebGPUConstants.CompareFunction.Equal;
            case 3: // LEQUAL
                return WebGPUConstants.CompareFunction.LessEqual;
            case 4: // GREATER
                return WebGPUConstants.CompareFunction.Greater;
            case 5: // NOTEQUAL
                return WebGPUConstants.CompareFunction.NotEqual;
            case 6: // GEQUAL
                return WebGPUConstants.CompareFunction.GreaterEqual;
            case 7: // ALWAYS
                return WebGPUConstants.CompareFunction.Always;
        }
        return WebGPUConstants.CompareFunction.Never;
    }

    private static _GetStencilOpFunction(operation: number): GPUStencilOperation {
        switch (operation) {
            case 0:
                return WebGPUConstants.StencilOperation.Zero;
            case 1:
                return WebGPUConstants.StencilOperation.Keep;
            case 2:
                return WebGPUConstants.StencilOperation.Replace;
            case 3:
                return WebGPUConstants.StencilOperation.IncrementClamp;
            case 4:
                return WebGPUConstants.StencilOperation.DecrementClamp;
            case 5:
                return WebGPUConstants.StencilOperation.Invert;
            case 6:
                return WebGPUConstants.StencilOperation.IncrementWrap;
            case 7:
                return WebGPUConstants.StencilOperation.DecrementWrap;
        }
        return WebGPUConstants.StencilOperation.Keep;
    }

    private static _GetVertexInputDescriptorFormat(vertexBuffer: VertexBuffer): GPUVertexFormat {
        const type = vertexBuffer.type;
        const normalized = vertexBuffer.normalized;
        const size = vertexBuffer.getSize();

        switch (type) {
            case VertexBuffer.BYTE:
                switch (size) {
                    case 1:
                    case 2:
                        return normalized ? WebGPUConstants.VertexFormat.Snorm8x2 : WebGPUConstants.VertexFormat.Sint8x2;
                    case 3:
                    case 4:
                        return normalized ? WebGPUConstants.VertexFormat.Snorm8x4 : WebGPUConstants.VertexFormat.Sint8x4;
                }
                break;
            case VertexBuffer.UNSIGNED_BYTE:
                switch (size) {
                    case 1:
                    case 2:
                        return normalized ? WebGPUConstants.VertexFormat.Unorm8x2 : WebGPUConstants.VertexFormat.Uint8x2;
                    case 3:
                    case 4:
                        return normalized ? WebGPUConstants.VertexFormat.Unorm8x4 : WebGPUConstants.VertexFormat.Uint8x4;
                }
                break;
            case VertexBuffer.SHORT:
                switch (size) {
                    case 1:
                    case 2:
                        return normalized ? WebGPUConstants.VertexFormat.Snorm16x2 : WebGPUConstants.VertexFormat.Sint16x2;
                    case 3:
                    case 4:
                        return normalized ? WebGPUConstants.VertexFormat.Snorm16x4 : WebGPUConstants.VertexFormat.Sint16x4;
                }
                break;
            case VertexBuffer.UNSIGNED_SHORT:
                switch (size) {
                    case 1:
                    case 2:
                        return normalized ? WebGPUConstants.VertexFormat.Unorm16x2 : WebGPUConstants.VertexFormat.Uint16x2;
                    case 3:
                    case 4:
                        return normalized ? WebGPUConstants.VertexFormat.Unorm16x4 : WebGPUConstants.VertexFormat.Uint16x4;
                }
                break;
            case VertexBuffer.HALF_FLOAT:
                switch (size) {
                    case 1:
                    case 2:
                        return WebGPUConstants.VertexFormat.Float16x2;
                    case 3:
                    case 4:
                        return WebGPUConstants.VertexFormat.Float16x4;
                }
                break;
            case VertexBuffer.INT:
                switch (size) {
                    case 1:
                        return WebGPUConstants.VertexFormat.Sint32;
                    case 2:
                        return WebGPUConstants.VertexFormat.Sint32x2;
                    case 3:
                        return WebGPUConstants.VertexFormat.Sint32x3;
                    case 4:
                        return WebGPUConstants.VertexFormat.Sint32x4;
                }
                break;
            case VertexBuffer.UNSIGNED_INT:
                switch (size) {
                    case 1:
                        return WebGPUConstants.VertexFormat.Uint32;
                    case 2:
                        return WebGPUConstants.VertexFormat.Uint32x2;
                    case 3:
                        return WebGPUConstants.VertexFormat.Uint32x3;
                    case 4:
                        return WebGPUConstants.VertexFormat.Uint32x4;
                }
                break;
            case VertexBuffer.FLOAT:
                switch (size) {
                    case 1:
                        return WebGPUConstants.VertexFormat.Float32;
                    case 2:
                        return WebGPUConstants.VertexFormat.Float32x2;
                    case 3:
                        return WebGPUConstants.VertexFormat.Float32x3;
                    case 4:
                        return WebGPUConstants.VertexFormat.Float32x4;
                }
                break;
        }

        throw new Error(`Invalid Format '${vertexBuffer.getKind()}' - type=${type}, normalized=${normalized}, size=${size}`);
    }

    private _getAphaBlendState(targetIndex: number): Nullable<GPUBlendComponent> {
        if (!this._alphaBlendEnabled[targetIndex]) {
            return null;
        }

        return {
            srcFactor: WebGPUCacheRenderPipeline._GetAphaBlendFactor(this._alphaBlendFuncParams[targetIndex * 4 + 2]),
            dstFactor: WebGPUCacheRenderPipeline._GetAphaBlendFactor(this._alphaBlendFuncParams[targetIndex * 4 + 3]),
            operation: WebGPUCacheRenderPipeline._GetAphaBlendOperation(this._alphaBlendEqParams[targetIndex * 2 + 1]),
        };
    }

    private _getColorBlendState(targetIndex: number): Nullable<GPUBlendComponent> {
        if (!this._alphaBlendEnabled[targetIndex]) {
            return null;
        }

        return {
            srcFactor: WebGPUCacheRenderPipeline._GetAphaBlendFactor(this._alphaBlendFuncParams[targetIndex * 4 + 0]),
            dstFactor: WebGPUCacheRenderPipeline._GetAphaBlendFactor(this._alphaBlendFuncParams[targetIndex * 4 + 1]),
            operation: WebGPUCacheRenderPipeline._GetAphaBlendOperation(this._alphaBlendEqParams[targetIndex * 2 + 0]),
        };
    }

    private _setShaderStage(id: number): void {
        if (this._shaderId !== id) {
            this._shaderId = id;
            this._states[StatePosition.ShaderStage] = id;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.ShaderStage);
        }
    }

    private _setRasterizationState(topology: number, sampleCount: number): void {
        const frontFace = this._frontFace;
        const cullMode = this._cullEnabled ? this._cullFace : 0;
        const clampDepth = this._clampDepth ? 1 : 0;
        const alphaToCoverage = this._alphaToCoverageEnabled && sampleCount > 1 ? 1 : 0;
        const writeMask = this._writeMask & 0xf;
        const mrtEnabledMask = (this._mrtAttachments1 | this._mrtAttachments2) !== 0 ? this._mrtEnabledMask & ((1 << this._mrtFormats.length) - 1) : 0;
        const rasterizationState =
            frontFace -
            1 +
            (cullMode << 1) +
            (clampDepth << 3) +
            (alphaToCoverage << 4) +
            (topology << 5) +
            (sampleCount << 8) +
            (writeMask << 13) +
            (mrtEnabledMask << 17) +
            (this._textureStateHi2 << 25);

        if (this._rasterizationState !== rasterizationState) {
            this._rasterizationState = rasterizationState;
            this._states[StatePosition.RasterizationState] = this._rasterizationState;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.RasterizationState);
        }
    }

    private _encodeBlendTarget(targetIndex: number): number {
        if (!this._alphaBlendEnabled[targetIndex]) {
            return 0;
        }
        const index0 = targetIndex * 4;
        const indexEq0 = targetIndex * 2;
        const rawEq0 = this._alphaBlendEqParams[indexEq0];
        const rawEq1 = this._alphaBlendEqParams[indexEq0 + 1];
        const f0 = this._alphaBlendFuncParams[index0];
        const f1 = this._alphaBlendFuncParams[index0 + 1];
        const f2 = this._alphaBlendFuncParams[index0 + 2];
        const f3 = this._alphaBlendFuncParams[index0 + 3];
        const eq0 = rawEq0 === null ? 0 : alphaBlendEquationToIndex[rawEq0];
        const eq1 = rawEq1 === null ? 0 : alphaBlendEquationToIndex[rawEq1];
        return (
            ((f0 === null ? 1 : alphaBlendFactorToIndex[f0]) << 0) |
            ((f1 === null ? 1 : alphaBlendFactorToIndex[f1]) << 5) |
            ((f2 === null ? 1 : alphaBlendFactorToIndex[f2]) << 10) |
            ((f3 === null ? 1 : alphaBlendFactorToIndex[f3]) << 15) |
            ((eq0 + eq1 * 5) << 20)
        );
    }

    private _setColorStates(): void {
        const target0Blend = this._encodeBlendTarget(0);
        let secondaryCount = 0;
        let secondaryChanged = false;

        if ((this._mrtAttachments1 | this._mrtAttachments2) !== 0 && this._mrtFormats.length > 1) {
            const mrtCount = this._mrtFormats.length;
            for (let i = 1; i < mrtCount; i++) {
                const blendTargetIndex = i < this._numAlphaBlendTargetsEnabled || this._alphaBlendEnabled[i] ? i : 0;
                const targetBlend = blendTargetIndex === 0 ? target0Blend : this._encodeBlendTarget(i);
                if (targetBlend !== target0Blend) {
                    const word = secondaryMrtBlendMarker | (i << 25) | targetBlend;
                    if (this._secondaryBlendStates[secondaryCount] !== word) {
                        this._secondaryBlendStates[secondaryCount] = word;
                        secondaryChanged = true;
                    }
                    secondaryCount++;
                }
            }
        }

        if (secondaryCount !== this._secondaryBlendStateCount) {
            this._secondaryBlendStateCount = secondaryCount;
            secondaryChanged = true;
        }

        const colorState = secondaryCount > 0 ? target0Blend | (1 << 25) : target0Blend;
        if (this._colorState !== colorState || secondaryChanged) {
            this._colorState = colorState;
            this._states[StatePosition.ColorState] = colorState;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.ColorState);
        }
    }

    private _setDepthStencilState(): void {
        const defaultStencilFace = 7 /* ALWAYS */ | (1 /* KEEP */ << 3) | (1 /* KEEP */ << 6) | (1 /* KEEP */ << 9);
        const frontState = !this._stencilEnabled
            ? defaultStencilFace
            : (this._stencilFrontCompare & 0x7) | ((this._stencilFrontDepthFailOp & 0x7) << 3) | ((this._stencilFrontPassOp & 0x7) << 6) | ((this._stencilFrontFailOp & 0x7) << 9);
        const backState = !this._stencilEnabled
            ? defaultStencilFace
            : (this._stencilBackCompare & 0x7) | ((this._stencilBackDepthFailOp & 0x7) << 3) | ((this._stencilBackPassOp & 0x7) << 6) | ((this._stencilBackFailOp & 0x7) << 9);

        const readMask = this._stencilEnabled ? this._stencilReadMask & 0xff : 0xff;
        const writeMask = this._stencilEnabled ? this._stencilWriteMask & 0xff : 0xff;
        const stencilState = readMask | (writeMask << 8) | (backState << 16) | (this._depthBiasHi2 << 28);
        if (this._stencilState !== stencilState) {
            this._stencilState = stencilState;
            this._states[StatePosition.StencilState] = stencilState;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.StencilState);
        }

        const depthStencilState =
            (this._depthStencilFormat & 0x3f) |
            (((this._depthTestEnabled ? this._depthCompare : 7) & 0x7) << 6) |
            ((this._depthWriteEnabled ? 1 : 0) << 9) |
            (frontState << 10) |
            ((this._colorFormat & 0x3f) << 22) |
            (this._slopeScaleHi2 << 28);

        if (this._depthStencilState !== depthStencilState) {
            this._depthStencilState = depthStencilState;
            this._states[StatePosition.DepthStencilState] = depthStencilState;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.DepthStencilState);
        }
    }

    private static _AddWatchedBuffer(watchedBuffers: Buffer[], watchedVersions: Int32Array, watchedCount: number, buffer: Nullable<Buffer> | undefined): number {
        if (!buffer) {
            return watchedCount;
        }
        for (let w = 0; w < watchedCount; w++) {
            if (watchedBuffers[w] === buffer) {
                return watchedCount;
            }
        }
        watchedBuffers[watchedCount] = buffer;
        watchedVersions[watchedCount] = buffer._stateVersion;
        return watchedCount + 1;
    }

    private static _MatchesGeometryVertexStateSlot(
        slot: Nullable<IWebGPUGeometryVertexStateCache>,
        effectId: number,
        geometryVersion: number,
        maxStride: number,
        emptyVB: VertexBuffer,
        logMissing: boolean
    ): slot is IWebGPUGeometryVertexStateCache {
        if (
            !slot ||
            slot.effectId !== effectId ||
            slot.geometryVersion !== geometryVersion ||
            slot.maxStride !== maxStride ||
            slot.emptyVertexBuffer !== emptyVB ||
            (slot.hasMissingBuffer && logMissing)
        ) {
            return false;
        }
        const watchedBuffers = slot.watchedBuffers;
        const watchedVersions = slot.watchedBufferVersions;
        const watchedCount = slot.watchedBufferCount;
        for (let i = 0; i < watchedCount; i++) {
            if (watchedBuffers[i]._stateVersion !== watchedVersions[i]) {
                return false;
            }
        }
        return true;
    }

    private _setVertexState(effect: Effect): void {
        const currStateLen = this._statesLength;
        let newNumStates = StatePosition.VertexState;

        const vertexStateCache = this._vertexStateCache;
        const overrideVertexBuffers = this._overrideVertexBuffers;
        if (vertexStateCache && !overrideVertexBuffers) {
            const effectId = effect.uniqueId;
            const geometryVersion = vertexStateCache.version;
            const maxStride = this._kMaxVertexBufferStride;
            const emptyVB = this._emptyVertexBuffer;
            const logMissing = WebGPUCacheRenderPipeline.LogErrorIfNoVertexBuffer;
            let hit: Nullable<IWebGPUGeometryVertexStateCache> = null;
            if (WebGPUCacheRenderPipeline._MatchesGeometryVertexStateSlot(vertexStateCache.slot0, effectId, geometryVersion, maxStride, emptyVB, logMissing)) {
                hit = vertexStateCache.slot0;
            } else if (WebGPUCacheRenderPipeline._MatchesGeometryVertexStateSlot(vertexStateCache.slot1, effectId, geometryVersion, maxStride, emptyVB, logMissing)) {
                hit = vertexStateCache.slot1;
            }

            if (hit) {
                const merged = hit.mergedBuffers;
                const mergedLen = merged.length;
                for (let i = 0; i < mergedLen; i++) {
                    this.vertexBuffers[i] = merged[i];
                }
                this.vertexBuffers.length = mergedLen;

                const words = hit.stateWords;
                const wordCount = hit.stateWordCount;
                let isDirty = this._isDirty;
                for (let i = 0; i < wordCount; i++) {
                    const word = words[i];
                    isDirty = isDirty || this._states[newNumStates] !== word;
                    this._states[newNumStates++] = word;
                }
                for (let i = 0; i < this._secondaryBlendStateCount; i++) {
                    const word = this._secondaryBlendStates[i];
                    isDirty = isDirty || this._states[newNumStates] !== word;
                    this._states[newNumStates++] = word;
                }

                this._statesLength = newNumStates;
                this._isDirty = isDirty || newNumStates !== currStateLen;
                if (this._isDirty) {
                    this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.VertexState);
                }
                return;
            }
        }

        const webgpuPipelineContext = effect._pipelineContext as WebGPUPipelineContext;
        const attributes = webgpuPipelineContext.shaderProcessingContext.attributeNamesFromEffect;
        const locations = webgpuPipelineContext.shaderProcessingContext.attributeLocationsFromEffect;
        const vertexBuffers = this._vertexBuffers!;

        let currentGPUBuffer;
        let numVertexBuffers = 0;
        let hasMissingBuffer = false;
        let canCacheGeometry = vertexStateCache !== null && !overrideVertexBuffers;
        for (let index = 0; index < attributes.length; index++) {
            const location = locations[index];
            const attributeName = attributes[index];
            let vertexBuffer = (overrideVertexBuffers && overrideVertexBuffers[attributeName]) ?? vertexBuffers[attributeName];
            if (!vertexBuffer) {
                // In WebGL it's valid to not bind a vertex buffer to an attribute, but it's not valid in WebGPU
                // So we must bind a dummy buffer when we are not given one for a specific attribute
                vertexBuffer = this._emptyVertexBuffer;
                hasMissingBuffer = true;
                if (WebGPUCacheRenderPipeline.LogErrorIfNoVertexBuffer) {
                    Logger.Error(
                        `No vertex buffer is provided for the "${attributeName}" attribute. A default empty vertex buffer will be used, but this may generate errors in some browsers.`
                    );
                }
            } else if (canCacheGeometry && !vertexBuffer._buffer) {
                canCacheGeometry = false;
            }

            const buffer = vertexBuffer.effectiveBuffer?.underlyingResource;

            // We optimize usage of GPUVertexBufferLayout: we will create a single GPUVertexBufferLayout for all the attributes which follow each other and which use the same GPU buffer
            // However, there are some constraints in the attribute.offset value range, so we must check for them before being able to reuse the same GPUVertexBufferLayout
            // See _getVertexInputDescriptor() below
            _HasValidVertexBufferOffsetRange(vertexBuffer, this._kMaxVertexBufferStride);

            const canMergeWithCurrentBuffer = _CanMergeVertexBuffer(currentGPUBuffer, buffer, vertexBuffer);
            if (!canMergeWithCurrentBuffer) {
                // we can't combine the previous vertexBuffer with the current one
                this.vertexBuffers[numVertexBuffers++] = vertexBuffer;
                currentGPUBuffer = vertexBuffer._validOffsetRange ? buffer : null;
            }

            const vid =
                vertexBuffer.hashCode +
                (location << 7) +
                (canMergeWithCurrentBuffer ? vertexBufferLayoutContinuation : 0) +
                (vertexBuffer === this._emptyVertexBuffer ? emptyVertexBufferLayout : 0);
            const descriptorOffset = vertexBuffer._validOffsetRange ? vertexBuffer.effectiveByteOffset : 0;

            this._isDirty = this._isDirty || this._states[newNumStates] !== vid;
            this._states[newNumStates++] = vid;
            if (descriptorOffset !== 0) {
                // Offset states are negative so they cannot collide with vertex format states.
                const offsetState = -descriptorOffset;
                this._isDirty = this._isDirty || this._states[newNumStates] !== offsetState;
                this._states[newNumStates++] = offsetState;
            }
        }

        this.vertexBuffers.length = numVertexBuffers;

        if (vertexStateCache && canCacheGeometry) {
            const stateWordCount = newNumStates - StatePosition.VertexState;
            const effectId = effect.uniqueId;
            let targetSlot: Nullable<IWebGPUGeometryVertexStateCache>;
            let useSlot1: boolean;
            if (!vertexStateCache.slot0 || vertexStateCache.slot0.effectId === effectId) {
                targetSlot = vertexStateCache.slot0;
                useSlot1 = false;
            } else if (!vertexStateCache.slot1 || vertexStateCache.slot1.effectId === effectId) {
                targetSlot = vertexStateCache.slot1;
                useSlot1 = true;
            } else {
                useSlot1 = vertexStateCache.nextSlot === 1;
                vertexStateCache.nextSlot ^= 1;
                targetSlot = useSlot1 ? vertexStateCache.slot1 : vertexStateCache.slot0;
            }

            const maxWatched = Math.max(attributes.length * 2, 1);
            if (!targetSlot) {
                const stateWords = new Int32Array(stateWordCount);
                for (let i = 0; i < stateWordCount; i++) {
                    stateWords[i] = this._states[StatePosition.VertexState + i];
                }
                const mergedBuffers = new Array<VertexBuffer>(numVertexBuffers);
                for (let i = 0; i < numVertexBuffers; i++) {
                    mergedBuffers[i] = this.vertexBuffers[i];
                }
                targetSlot = {
                    effectId,
                    geometryVersion: vertexStateCache.version,
                    maxStride: this._kMaxVertexBufferStride,
                    emptyVertexBuffer: this._emptyVertexBuffer,
                    hasMissingBuffer,
                    watchedBuffers: [],
                    watchedBufferVersions: new Int32Array(maxWatched),
                    watchedBufferCount: 0,
                    mergedBuffers,
                    stateWords,
                    stateWordCount,
                };
                if (useSlot1) {
                    vertexStateCache.slot1 = targetSlot;
                } else {
                    vertexStateCache.slot0 = targetSlot;
                }
            } else {
                if (targetSlot.stateWords.length < stateWordCount) {
                    targetSlot.stateWords = new Int32Array(stateWordCount);
                }
                for (let i = 0; i < stateWordCount; i++) {
                    targetSlot.stateWords[i] = this._states[StatePosition.VertexState + i];
                }
                targetSlot.stateWordCount = stateWordCount;
                if (targetSlot.watchedBufferVersions.length < maxWatched) {
                    targetSlot.watchedBufferVersions = new Int32Array(maxWatched);
                }
                for (let i = 0; i < numVertexBuffers; i++) {
                    targetSlot.mergedBuffers[i] = this.vertexBuffers[i];
                }
                targetSlot.mergedBuffers.length = numVertexBuffers;
                targetSlot.effectId = effectId;
                targetSlot.geometryVersion = vertexStateCache.version;
                targetSlot.maxStride = this._kMaxVertexBufferStride;
                targetSlot.emptyVertexBuffer = this._emptyVertexBuffer;
                targetSlot.hasMissingBuffer = hasMissingBuffer;
            }

            const watchedBuffers = targetSlot.watchedBuffers;
            const watchedVersions = targetSlot.watchedBufferVersions;
            let watchedCount = 0;
            for (let i = 0; i < attributes.length; i++) {
                const vb = vertexBuffers[attributes[i]] ?? this._emptyVertexBuffer;
                watchedCount = WebGPUCacheRenderPipeline._AddWatchedBuffer(watchedBuffers, watchedVersions, watchedCount, vb._buffer);
                watchedCount = WebGPUCacheRenderPipeline._AddWatchedBuffer(watchedBuffers, watchedVersions, watchedCount, vb._alignedBuffer);
            }
            watchedBuffers.length = watchedCount;
            targetSlot.watchedBufferCount = watchedCount;
        }

        for (let i = 0; i < this._secondaryBlendStateCount; i++) {
            const word = this._secondaryBlendStates[i];
            this._isDirty = this._isDirty || this._states[newNumStates] !== word;
            this._states[newNumStates++] = word;
        }

        this._statesLength = newNumStates;
        this._isDirty = this._isDirty || newNumStates !== currStateLen;
        if (this._isDirty) {
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.VertexState);
        }
    }

    private _setTextureState(textureState: number): void {
        this._textureState = textureState;
        const u = textureState >>> 0;
        const lo30 = u & 0x3fffffff;
        this._textureStateHi2 = u >>> 30;
        if (this._textureStateLow !== lo30) {
            this._textureStateLow = lo30;
            this._states[StatePosition.TextureStage] = lo30;
            this._isDirty = true;
            this._stateDirtyLowestIndex = Math.min(this._stateDirtyLowestIndex, StatePosition.TextureStage);
        }
    }

    private _createPipelineLayout(webgpuPipelineContext: WebGPUPipelineContext): GPUPipelineLayout {
        if (this._useTextureStage) {
            return this._createPipelineLayoutWithTextureStage(webgpuPipelineContext);
        }

        const bindGroupLayouts: GPUBindGroupLayout[] = [];
        const bindGroupLayoutEntries = webgpuPipelineContext.shaderProcessingContext.bindGroupLayoutEntries;

        for (let i = 0; i < bindGroupLayoutEntries.length; i++) {
            const setDefinition = bindGroupLayoutEntries[i];

            bindGroupLayouts[i] = this._device.createBindGroupLayout({
                entries: setDefinition,
            });
        }

        webgpuPipelineContext.bindGroupLayouts[0] = bindGroupLayouts;

        return this._device.createPipelineLayout({ bindGroupLayouts });
    }

    private _createPipelineLayoutWithTextureStage(webgpuPipelineContext: WebGPUPipelineContext): GPUPipelineLayout {
        const shaderProcessingContext = webgpuPipelineContext.shaderProcessingContext;
        const bindGroupLayoutEntries = shaderProcessingContext.bindGroupLayoutEntries;

        let bitVal = 1;
        for (let i = 0; i < bindGroupLayoutEntries.length; i++) {
            const setDefinition = bindGroupLayoutEntries[i];

            for (let j = 0; j < setDefinition.length; j++) {
                const entry = bindGroupLayoutEntries[i][j];

                if (entry.texture) {
                    const name = shaderProcessingContext.bindGroupLayoutEntryInfo[i][entry.binding].name;
                    const textureInfo = shaderProcessingContext.availableTextures[name];
                    const samplerInfo = textureInfo.autoBindSampler ? shaderProcessingContext.availableSamplers[name + Constants.AUTOSAMPLERSUFFIX] : null;

                    let sampleType = textureInfo.sampleType;
                    let samplerType = samplerInfo?.type ?? WebGPUConstants.SamplerBindingType.Filtering;

                    if (this._textureState & bitVal && sampleType !== WebGPUConstants.TextureSampleType.Depth) {
                        // The texture is a 32 bits float texture but the system does not support linear filtering for them OR the texture is a depth texture with "float" filtering:
                        // we set the sampler to "non-filtering" and the texture sample type to "unfilterable-float"
                        if (textureInfo.autoBindSampler) {
                            samplerType = WebGPUConstants.SamplerBindingType.NonFiltering;
                        }
                        sampleType = WebGPUConstants.TextureSampleType.UnfilterableFloat;
                    }

                    entry.texture.sampleType = sampleType;

                    if (samplerInfo) {
                        const binding = shaderProcessingContext.bindGroupLayoutEntryInfo[samplerInfo.binding.groupIndex][samplerInfo.binding.bindingIndex].index;
                        bindGroupLayoutEntries[samplerInfo.binding.groupIndex][binding].sampler!.type = samplerType;
                    }

                    bitVal = bitVal << 1;
                }
            }
        }

        const bindGroupLayouts: GPUBindGroupLayout[] = [];

        for (let i = 0; i < bindGroupLayoutEntries.length; ++i) {
            bindGroupLayouts[i] = this._device.createBindGroupLayout({
                entries: bindGroupLayoutEntries[i],
            });
        }

        webgpuPipelineContext.bindGroupLayouts[this._textureState] = bindGroupLayouts;

        return this._device.createPipelineLayout({ bindGroupLayouts });
    }

    private _getVertexInputDescriptor(effect: Effect): GPUVertexBufferLayout[] {
        const descriptors: GPUVertexBufferLayout[] = [];
        const webgpuPipelineContext = effect._pipelineContext as WebGPUPipelineContext;
        const attributes = webgpuPipelineContext.shaderProcessingContext.attributeNamesFromEffect;
        const locations = webgpuPipelineContext.shaderProcessingContext.attributeLocationsFromEffect;

        let currentGPUBuffer;
        let currentGPUAttributes: GPUVertexAttribute[] | undefined;
        for (let index = 0; index < attributes.length; index++) {
            const location = locations[index];
            let vertexBuffer = (this._overrideVertexBuffers && this._overrideVertexBuffers[attributes[index]]) ?? this._vertexBuffers![attributes[index]];
            if (!vertexBuffer) {
                // In WebGL it's valid to not bind a vertex buffer to an attribute, but it's not valid in WebGPU
                // So we must bind a dummy buffer when we are not given one for a specific attribute
                vertexBuffer = this._emptyVertexBuffer;
            }

            let buffer = vertexBuffer.effectiveBuffer?.underlyingResource;

            // We reuse the same GPUVertexBufferLayout for all attributes that use the same underlying GPU buffer (and for attributes that follow each other in the attributes array)
            let offset = vertexBuffer.effectiveByteOffset;
            const invalidOffsetRange = !vertexBuffer._validOffsetRange;
            if (!_CanMergeVertexBuffer(currentGPUBuffer, buffer, vertexBuffer)) {
                const vertexBufferDescriptor: GPUVertexBufferLayout = {
                    // The empty vertex buffer has a single element, so all the vertices must read this one: a browser may skip a draw call that reads out of the bounds of a vertex buffer
                    arrayStride: vertexBuffer === this._emptyVertexBuffer ? 0 : vertexBuffer.effectiveByteStride,
                    stepMode: vertexBuffer.getIsInstanced() ? WebGPUConstants.VertexStepMode.Instance : WebGPUConstants.VertexStepMode.Vertex,
                    attributes: [],
                };

                descriptors.push(vertexBufferDescriptor);
                currentGPUAttributes = vertexBufferDescriptor.attributes;
                if (invalidOffsetRange) {
                    offset = 0; // the offset will be set directly in the setVertexBuffer call
                    buffer = null; // buffer can't be reused
                }
            }

            currentGPUAttributes!.push({
                shaderLocation: location,
                offset,
                format: WebGPUCacheRenderPipeline._GetVertexInputDescriptorFormat(vertexBuffer),
            });

            currentGPUBuffer = buffer;
        }

        return descriptors;
    }

    private _buildRenderPipelineDescriptor(effect: Effect, topology: GPUPrimitiveTopology, sampleCount: number): GPURenderPipelineDescriptor {
        const webgpuPipelineContext = effect._pipelineContext as WebGPUPipelineContext;
        const inputStateDescriptor = this._getVertexInputDescriptor(effect);
        const pipelineLayout = this._createPipelineLayout(webgpuPipelineContext);

        const colorStates: Array<GPUColorTargetState | null> = [];

        if (this._vertexBuffers) {
            checkNonFloatVertexBuffers(this._vertexBuffers, effect);
        }

        if ((this._mrtAttachments1 | this._mrtAttachments2) !== 0) {
            for (let i = 0; i < this._mrtFormats.length; ++i) {
                const format = this._mrtFormats[i];
                if (format) {
                    const descr: GPUColorTargetState = {
                        format,
                        writeMask: (this._mrtEnabledMask & (1 << i)) !== 0 ? this._writeMask : 0,
                    };
                    // Honor explicitly enabled secondary targets even when target 0 is disabled (so _numAlphaBlendTargetsEnabled <= i),
                    // while preserving target-0 blend inheritance for untouched trailing MRT attachments.
                    const blendTargetIndex = i < this._numAlphaBlendTargetsEnabled || this._alphaBlendEnabled[i] ? i : 0;
                    const alphaBlend = this._getAphaBlendState(blendTargetIndex);
                    const colorBlend = this._getColorBlendState(blendTargetIndex);

                    const isIntegerFormat = format.endsWith("uint") || format.endsWith("sint");
                    if (descr.writeMask !== 0 && !isIntegerFormat && alphaBlend && colorBlend) {
                        descr.blend = {
                            alpha: alphaBlend,
                            color: colorBlend,
                        };
                    }
                    colorStates.push(descr);
                } else {
                    colorStates.push(null);
                }
            }
        } else {
            if (this._webgpuColorFormat[0]) {
                const descr: GPUColorTargetState = {
                    format: this._webgpuColorFormat[0],
                    writeMask: this._writeMask,
                };
                const alphaBlend = this._getAphaBlendState(0);
                const colorBlend = this._getColorBlendState(0);

                const format = this._webgpuColorFormat[0];
                const isIntegerFormat = format.endsWith("uint") || format.endsWith("sint");
                if (!isIntegerFormat && alphaBlend && colorBlend) {
                    descr.blend = {
                        alpha: alphaBlend,
                        color: colorBlend,
                    };
                }
                colorStates.push(descr);
            } else {
                colorStates.push(null);
            }
        }

        const stencilFront: GPUStencilFaceState = {
            compare: WebGPUCacheRenderPipeline._GetCompareFunction(this._stencilEnabled ? this._stencilFrontCompare : 7 /* ALWAYS */),
            depthFailOp: WebGPUCacheRenderPipeline._GetStencilOpFunction(this._stencilEnabled ? this._stencilFrontDepthFailOp : 1 /* KEEP */),
            failOp: WebGPUCacheRenderPipeline._GetStencilOpFunction(this._stencilEnabled ? this._stencilFrontFailOp : 1 /* KEEP */),
            passOp: WebGPUCacheRenderPipeline._GetStencilOpFunction(this._stencilEnabled ? this._stencilFrontPassOp : 1 /* KEEP */),
        };

        const stencilBack: GPUStencilFaceState = {
            compare: WebGPUCacheRenderPipeline._GetCompareFunction(this._stencilEnabled ? this._stencilBackCompare : 7 /* ALWAYS */),
            depthFailOp: WebGPUCacheRenderPipeline._GetStencilOpFunction(this._stencilEnabled ? this._stencilBackDepthFailOp : 1 /* KEEP */),
            failOp: WebGPUCacheRenderPipeline._GetStencilOpFunction(this._stencilEnabled ? this._stencilBackFailOp : 1 /* KEEP */),
            passOp: WebGPUCacheRenderPipeline._GetStencilOpFunction(this._stencilEnabled ? this._stencilBackPassOp : 1 /* KEEP */),
        };

        const topologyIsTriangle = topology === WebGPUConstants.PrimitiveTopology.TriangleList || topology === WebGPUConstants.PrimitiveTopology.TriangleStrip;

        let stripIndexFormat: GPUIndexFormat | undefined = undefined;
        if (topology === WebGPUConstants.PrimitiveTopology.LineStrip || topology === WebGPUConstants.PrimitiveTopology.TriangleStrip) {
            stripIndexFormat = !this.indexBuffer || this.indexBuffer.is32Bits ? WebGPUConstants.IndexFormat.Uint32 : WebGPUConstants.IndexFormat.Uint16;
        }

        const depthStencilFormatHasStencil = this._webgpuDepthStencilFormat ? WebGPUTextureHelper.HasStencilAspect(this._webgpuDepthStencilFormat) : false;

        const primitiveState: GPUPrimitiveState = {
            topology,
            frontFace: this._frontFace === 1 ? WebGPUConstants.FrontFace.CCW : WebGPUConstants.FrontFace.CW,
            cullMode: !this._cullEnabled ? WebGPUConstants.CullMode.None : this._cullFace === 2 ? WebGPUConstants.CullMode.Front : WebGPUConstants.CullMode.Back,
        };

        if (stripIndexFormat) {
            primitiveState.stripIndexFormat = stripIndexFormat;
        }

        return {
            label: `RenderPipeline_${colorStates[0]?.format ?? "nooutput"}_${this._webgpuDepthStencilFormat ?? "nodepth"}_samples${sampleCount}_textureState${this._textureState}`,
            layout: pipelineLayout,
            vertex: {
                module: webgpuPipelineContext.stages!.vertexStage.module,
                entryPoint: webgpuPipelineContext.stages!.vertexStage.entryPoint,
                buffers: inputStateDescriptor,
            },
            primitive: primitiveState,
            fragment: !webgpuPipelineContext.stages!.fragmentStage
                ? undefined
                : {
                      module: webgpuPipelineContext.stages!.fragmentStage.module,
                      entryPoint: webgpuPipelineContext.stages!.fragmentStage.entryPoint,
                      targets: colorStates,
                  },

            multisample: {
                count: sampleCount,
            },
            depthStencil:
                this._webgpuDepthStencilFormat === undefined
                    ? undefined
                    : {
                          depthWriteEnabled: this._depthWriteEnabled,
                          depthCompare: this._depthTestEnabled ? WebGPUCacheRenderPipeline._GetCompareFunction(this._depthCompare) : WebGPUConstants.CompareFunction.Always,
                          format: this._webgpuDepthStencilFormat,
                          stencilFront: this._stencilEnabled && depthStencilFormatHasStencil ? stencilFront : undefined,
                          stencilBack: this._stencilEnabled && depthStencilFormatHasStencil ? stencilBack : undefined,
                          stencilReadMask: this._stencilEnabled && depthStencilFormatHasStencil ? this._stencilReadMask : 0xffffffff,
                          stencilWriteMask: this._stencilEnabled && depthStencilFormatHasStencil ? this._stencilWriteMask : 0xffffffff,
                          depthBias: this._depthBias,
                          depthBiasClamp: topologyIsTriangle ? this._depthBiasClamp : 0,
                          depthBiasSlopeScale: topologyIsTriangle ? this._depthBiasSlopeScale : 0,
                      },
        };
    }

    private _createRenderPipeline(effect: Effect, topology: GPUPrimitiveTopology, sampleCount: number): GPURenderPipeline {
        return this._device.createRenderPipeline(this._buildRenderPipelineDescriptor(effect, topology, sampleCount));
    }

    /**
     * Pre-warms a render pipeline asynchronously. Sets up the cache state,
     * checks for a cache hit, and on miss starts an async pipeline compilation.
     * @param fillMode - the fill mode (triangle list, wireframe, etc.)
     * @param effect - the effect to create the pipeline for
     * @param sampleCount - the MSAA sample count
     * @param textureState - the texture state bitmask
     * @returns a Promise that resolves when the pipeline is compiled and cached, or null if already cached
     */
    public preWarmPipeline(fillMode: number, effect: Effect, sampleCount: number, textureState: number = 0): Nullable<Promise<GPURenderPipeline>> {
        sampleCount = WebGPUTextureHelper.GetSample(sampleCount);

        const cached = this._lookupRenderPipeline(fillMode, effect, sampleCount, textureState);
        if (cached) {
            return null;
        }

        // Capture the cache token before any subsequent cache operations overwrite it
        const token = this._parameter.token;

        // the same pipeline configuration is created once
        const pending = WebGPUCacheRenderPipeline._PendingPipelines.get(token);
        if (pending) {
            this._awaitPipeline(pending);
            return pending;
        }

        const topology = WebGPUCacheRenderPipeline._GetTopology(fillMode);
        const descriptor = this._buildRenderPipelineDescriptor(effect, topology, sampleCount);
        const generation = WebGPUCacheRenderPipeline._AsyncGeneration;

        // eslint-disable-next-line github/no-then
        const promise = this._device.createRenderPipelineAsync(descriptor).then(
            (pipeline) => {
                if (generation !== WebGPUCacheRenderPipeline._AsyncGeneration) {
                    return pipeline;
                }
                WebGPUCacheRenderPipeline._PendingPipelines.delete(token);
                this._setRenderPipeline({ token, pipeline });

                WebGPUCacheRenderPipeline.NumCacheMiss++;

                return pipeline;
            },
            (error) => {
                if (generation !== WebGPUCacheRenderPipeline._AsyncGeneration) {
                    throw error;
                }
                WebGPUCacheRenderPipeline._PendingPipelines.delete(token);
                WebGPUCacheRenderPipeline._FailedPipelines.add(token);
                Logger.Error(`WebGPU: the asynchronous creation of the render pipeline "${descriptor.label}" failed: ${error?.message ?? error}`);
                throw error;
            }
        );
        WebGPUCacheRenderPipeline._PendingPipelines.set(token, promise);
        this._awaitPipeline(promise);
        // the error is reported above; callers still get the rejection
        // eslint-disable-next-line github/no-then
        promise.catch(() => {});

        return promise;
    }

    // this cache waits for the creation until it completes or fails
    private _awaitPipeline(promise: Promise<GPURenderPipeline>): void {
        const awaitedPipelines = this._awaitedPipelines;
        if (awaitedPipelines.has(promise)) {
            return;
        }
        awaitedPipelines.add(promise);
        const done = () => awaitedPipelines.delete(promise);
        // eslint-disable-next-line github/no-then
        promise.then(done, done);
    }
}
