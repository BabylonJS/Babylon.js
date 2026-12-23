/** This file must only contain pure code and pure imports */

import { type Observer, Observable } from "../Misc/observable.pure";
import { type FloatArray, type Nullable } from "../types";
import { Constants } from "../Engines/constants";
import { Logger } from "../Misc/logger";
import { type IDisposable } from "../scene.pure";
import { type IPipelineContext } from "../Engines/IPipelineContext";
import { type DataBuffer } from "../Buffers/dataBuffer";
import { type IShaderProcessor } from "../Engines/Processors/iShaderProcessor";
import {
    type _IProcessingOptions,
    type ShaderCustomProcessingFunction,
    type _IShaderProcessingContext,
    type _IPreparedSources,
} from "../Engines/Processors/shaderProcessingOptions";
import { type IMatrixLike, type IVector2Like, type IVector3Like, type IVector4Like, type IColor3Like, type IColor4Like, type IQuaternionLike } from "../Maths/math.like";
import { type AbstractEngine } from "../Engines/abstractEngine.pure";
import { type IEffectFallbacks } from "./iEffectFallbacks";
import { ShaderStore as EngineShaderStore } from "../Engines/shaderStore";
import { ShaderLanguage } from "./shaderLanguage";
import { type InternalTexture } from "../Materials/Textures/internalTexture";
import { type ThinTexture } from "../Materials/Textures/thinTexture";
import {
    type IPipelineGenerationOptions,
    _ProcessShaderCode,
    getCachedPipeline,
    createAndPreparePipelineContext,
    resetCachedPipeline,
    _RetainSharedPipeline,
    _ReleaseSharedPipeline,
} from "./effect.functions";
import { _RetryWithInterval } from "core/Misc/timingTools";
import { type DrawWrapper } from "./drawWrapper";

/**
 * Defines the route to the shader code. The priority is as follows:
 *  * object: `{ vertexSource: "vertex shader code string", fragmentSource: "fragment shader code string" }` for directly passing the shader code
 *  * object: `{ vertexElement: "vertexShaderCode", fragmentElement: "fragmentShaderCode" }`, used with shader code in script tags
 *  * object: `{ vertex: "custom", fragment: "custom" }`, used with `Effect.ShadersStore["customVertexShader"]` and `Effect.ShadersStore["customFragmentShader"]`
 *  * string: `"./COMMON_NAME"`, used with external files COMMON_NAME.vertex.fx and COMMON_NAME.fragment.fx in index.html folder.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export type IShaderPath = {
    // Should not have `I` prefix as it is a type and not an interface
    /**
     * Directly pass the shader code
     */
    vertexSource?: string;
    /**
     * Directly pass the shader code
     */
    fragmentSource?: string;
    /**
     * Used with Effect.ShadersStore. If the `vertex` is set to `"custom`, then
     * Babylon.js will read from Effect.ShadersStore["customVertexShader"]
     */
    vertex?: string;
    /**
     * Used with Effect.ShadersStore. If the `fragment` is set to `"custom`, then
     * Babylon.js will read from Effect.ShadersStore["customFragmentShader"]
     */
    fragment?: string;
    /**
     * Used with shader code in script tags
     */
    vertexElement?: string;
    /**
     * Used with shader code in script tags
     */
    fragmentElement?: string;
    /**
     * Defines the name appearing in spector when framgent/vertex...source are being used
     */
    spectorName?: string;
};

/**
 * Options to be used when creating an effect.
 */
export interface IEffectCreationOptions {
    /**
     * Attributes that will be used in the shader.
     */
    attributes: string[];
    /**
     * Uniform variable names that will be set in the shader.
     */
    uniformsNames: string[];
    /**
     * Uniform buffer variable names that will be set in the shader.
     */
    uniformBuffersNames?: string[];
    /**
     * Sampler texture variable names that will be set in the shader.
     */
    samplers: string[];
    /**
     * Define statements that will be set in the shader.
     */
    defines: any;
    /**
     * Possible fallbacks for this effect to improve performance when needed.
     */
    fallbacks: Nullable<IEffectFallbacks>;
    /**
     * Callback that will be called when the shader is compiled.
     */
    onCompiled: Nullable<(effect: Effect) => void>;
    /**
     * Callback that will be called if an error occurs during shader compilation.
     */
    onError: Nullable<(effect: Effect, errors: string) => void>;
    /**
     * Parameters to be used with Babylons include syntax to iterate over an array (eg. \{lights: 10\})
     */
    indexParameters?: any;
    /**
     * Max number of lights that can be used in the shader.
     */
    maxSimultaneousLights?: number;
    /**
     * See https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/transformFeedbackVaryings
     */
    transformFeedbackVaryings?: Nullable<string[]>;
    /**
     * If provided, will be called two times with the vertex and fragment code so that this code can be updated before it is compiled by the GPU.
     * When a define fallback applies and the sources are prepared again with the reduced defines, as EffectFallbacks does for sources
     * whose preprocessor conditionals Babylon evaluated, this is called two times more for that variant. A fallback that only
     * recompiles the sources already prepared, as custom IEffectFallbacks implementations do by default, does not call this again.
     */
    processFinalCode?: Nullable<ShaderCustomProcessingFunction>;
    /**
     * If provided, will be called two times with the vertex and fragment code so that this code can be updated after the #include have been processed.
     * When a define fallback applies and the sources are prepared again with the reduced defines, as EffectFallbacks does for sources
     * whose preprocessor conditionals Babylon evaluated, this is called two times more for that variant. A fallback that only
     * recompiles the sources already prepared, as custom IEffectFallbacks implementations do by default, does not call this again.
     */
    processCodeAfterIncludes?: Nullable<ShaderCustomProcessingFunction>;
    /**
     * Is this effect rendering to several color attachments ?
     */
    multiTarget?: boolean;
    /**
     * The language the shader is written in (default: GLSL)
     */
    shaderLanguage?: ShaderLanguage;

    /**
     * Provide an existing pipeline context to avoid creating a new one
     */
    existingPipelineContext?: IPipelineContext;
    /**
     * Additional async code to run before preparing the effect
     */
    extraInitializationsAsync?: () => Promise<void>;

    /**
     * If set to true the shader will not be compiles asynchronously, even if the engine allows it.
     */
    disableParallelShaderCompilation?: boolean;

    /**
     * The draw wrapper of the material (or of the material and submesh) that requests the effect. When the effect is in the engine cache,
     * the lookups with the same requester are retries of one request (like a material that looks the effect up again in every frame until
     * it is compiled): the request gets the result of a compilation once, and is cancelled when the draw wrapper or its material is disposed,
     * or when the requester selects another effect, also one that is not in the engine cache.
     */
    requester?: DrawWrapper;
}

// The callbacks of a request of a caller that got an effect from the engine cache (see Effect._getFromCache), and the number current when
// the record was added, which it keeps, and which tells the notifications that report it (see Effect._notifyCacheHitWaiters)
type CacheHitCallbacks = [Nullable<(effect: Effect) => void> | undefined, Nullable<(effect: Effect, errors: string) => void> | undefined, number];

// A preparation attempt of an effect whose result can still change (see Effect._prepareEffect)
type PreparationAttempt = { settle?: () => void; fail?: (e: unknown) => void };

// The number of the last lookup of a requester in the engine cache, or of the last notification of the requests that wait for an effect:
// identifies the lookup that owns the handle of a requester (see Effect._getFromCache), and the requests made before a notification
let LastCacheLookup = 0;

/**
 * Effect containing vertex and fragment shader that can be executed on an object.
 */
export class Effect implements IDisposable {
    /**
     * Gets or sets the relative url used to load shaders if using the engine in non-minified mode
     */
    public static get ShadersRepository(): string {
        return EngineShaderStore.ShadersRepository;
    }
    public static set ShadersRepository(repo: string) {
        EngineShaderStore.ShadersRepository = repo;
    }
    /**
     * Enable logging of the shader code when a compilation error occurs
     */
    public static LogShaderCodeOnCompilationError = true;

    /**
     * Gets or sets a boolean indicating that effect ref counting is disabled
     * If true, the effect will persist in memory until engine is disposed
     */
    public static PersistentMode: boolean = false;

    /**
     * Use this with caution
     * See ClearCodeCache function comments
     */
    public static AutomaticallyClearCodeCache = false;

    /**
     * Name of the effect.
     */
    public name: IShaderPath | string;
    /**
     * String container all the define statements that should be set on the shader.
     */
    public defines: string = "";
    /**
     * Callback that will be called when the shader is compiled.
     */
    public onCompiled: Nullable<(effect: Effect) => void> = null;
    /**
     * Callback that will be called if an error occurs during shader compilation.
     */
    public onError: Nullable<(effect: Effect, errors: string) => void> = null;
    /**
     * Callback that will be called when effect is bound.
     */
    public onBind: Nullable<(effect: Effect) => void> = null;
    /**
     * Unique ID of the effect.
     */
    public uniqueId = 0;
    /**
     * Observable that will be called when the shader is compiled.
     * It is recommended to use executeWhenCompile() or to make sure that scene.isReady() is called to get this observable raised.
     */
    public onCompileObservable = new Observable<Effect>();
    /**
     * Observable that will be called if an error occurs during shader compilation.
     */
    public onErrorObservable = new Observable<Effect>();

    /** @internal */
    public _onBindObservable: Nullable<Observable<Effect>> = null;

    private _isDisposed = false;

    /**
     * Gets a boolean indicating that the effect was already disposed
     */
    public get isDisposed(): boolean {
        return this._isDisposed;
    }

    /** @internal */
    public _refCount = 1;

    /**
     * Observable that will be called when effect is bound.
     */
    public get onBindObservable(): Observable<Effect> {
        if (!this._onBindObservable) {
            this._onBindObservable = new Observable<Effect>();
        }

        return this._onBindObservable;
    }

    /** @internal */
    public _bonesComputationForcedToCPU = false;
    /** @internal */
    public _uniformBuffersNames: { [key: string]: number } = {};
    /** @internal */
    public _samplerList: string[];
    /** @internal */
    public _multiTarget: boolean = false;

    private static _UniqueIdSeed = 0;
    /** @internal */
    public _engine: AbstractEngine;
    private _uniformBuffersNamesList: string[];
    private _uniformsNames: string[];
    /** @internal */
    public _samplers: { [key: string]: number } = {};
    /** @internal */
    public _isReady = false;
    private _compilationError = "";
    private _allFallbacksProcessed = false;
    // The requester that created the effect, held weakly: the effect must not keep the draw state of its creator (see _getFromCache)
    private _creator?: WeakSet<DrawWrapper>;
    // The waiting requests of the callers that got the effect from the engine cache while it was compiling, by requester (see _getFromCache)
    private _cacheHits?: Map<object, CacheHitCallbacks>;
    // The requesters whose callback was already called, with the number of the result they got (see _cacheHitResult): created once a requester
    // gets a callback, it keeps no requester alive
    private _calledCacheHits?: WeakMap<object, number>;
    // The number of the result the requests get now: a compilation starts another one, and so does an error a validation (WebGPU) finds once
    // the effect is ready for drawing, the context an error restores, and the readiness of an effect after an error it did not recover from
    private _cacheHitResult = 0;
    // The preparation attempt (see _prepareEffect) whose result can still change, until the engine prepared the context. WebGPU validates the shader
    // modules once they compiled, and rejects it after the effect is ready for drawing: until then, the requests it delivered as compiled keep their
    // error callback (see _getFromCache). The other engines report their errors before the readiness, and keep nothing
    private _pendingValidation: Nullable<PreparationAttempt> = null;
    // The number of the last preparation (see _prepareEffect): it identifies the preparation without holding anything of it
    private _preparation = 0;
    private _attributesNames: string[];
    private _attributes: number[];
    private _attributeLocationByName: { [name: string]: number };
    /** @internal */
    public _uniforms: { [key: string]: Nullable<WebGLUniformLocation> } = {};
    /**
     * Key for the effect.
     * @internal
     */
    public _key: string = "";
    private _indexParameters: any;
    private _fallbacks: Nullable<IEffectFallbacks> = null;
    private _vertexSourceCodeOverride: string = "";
    private _fragmentSourceCodeOverride: string = "";
    private _transformFeedbackVaryings: Nullable<string[]> = null;
    private _shaderLanguage: ShaderLanguage;
    private _disableParallelShaderCompilation: boolean = false;
    private readonly _useReverseDepthBuffer: boolean;
    /**
     * Compiled shader to webGL program.
     * @internal
     */
    public _pipelineContext: Nullable<IPipelineContext> = null;
    /** @internal */
    public _vertexSourceCode: string = "";
    /** @internal */
    public _fragmentSourceCode: string = "";

    /** @internal */
    public _vertexSourceCodeBeforeMigration: string = "";
    /** @internal */
    public _fragmentSourceCodeBeforeMigration: string = "";

    /** @internal */
    public _rawVertexSourceCode: string = "";
    /** @internal */
    public _rawFragmentSourceCode: string = "";

    /**
     * True until the initial loading and processing of the shader code (including extraInitializationsAsync) has completed.
     * Until then, the effect has no shader sources and no pipeline context to rebuild after a context loss: it prepares itself once the processing completes.
     * @internal
     */
    public _isShaderCodeProcessingPending = false;

    /**
     * The error of the last loading of the shader code of the effect when it failed (a shader file failed to load or its
     * processing threw), for whenCompiledAsync callers. The effect cannot get ready from it: it is cleared when a later
     * processing of the shader code succeeds. Typed as an object (an Error at run time): the cause of an Error is unknown,
     * which DeepImmutable cannot map, and the effect is reachable from types that it maps.
     * @internal
     */
    public _loadError: Nullable<object>;

    /** Rejections of the whenCompiledAsync calls waiting when the shader code fails to load */
    private _loadWaiters: Nullable<Array<(error: Error) => void>>;

    // True when the asynchronous preparation of the current pipeline context failed and no other preparation was started since
    private _pipelinePreparationFailed = false;

    /**
     * True when the effect has shader sources it can be compiled from (rebuilt after a context loss for instance).
     * An effect whose initial shader file loading failed has none; one whose reprocessing failed keeps the sources it was compiled from.
     * @internal
     */
    public get _hasUsableSources(): boolean {
        return !!(this._vertexSourceCode && this._fragmentSourceCode) || !!(this._vertexSourceCodeOverride && this._fragmentSourceCodeOverride);
    }

    private static _BaseCache: { [key: number]: DataBuffer | undefined } = {};
    private _processingContext: Nullable<_IShaderProcessingContext>;
    /** @internal What the current prepared sources were prepared with, for a define fallback to prepare them again. */
    public _preparedSources?: _IPreparedSources;

    private _processCodeAfterIncludes: ShaderCustomProcessingFunction | undefined = undefined;
    private _processFinalCode: Nullable<ShaderCustomProcessingFunction> = null;

    private _onReleaseEffectsObserver: Nullable<Observer<AbstractEngine>> = null;

    /**
     * Gets the shader language type used to write vertex and fragment source code.
     */
    public get shaderLanguage(): ShaderLanguage {
        return this._shaderLanguage;
    }

    /**
     * Instantiates an effect.
     * An effect can be used to create/manage/execute vertex and fragment shaders.
     * @param baseName Name of the effect.
     * @param attributesNamesOrOptions List of attribute names that will be passed to the shader or set of all options to create the effect.
     * @param uniformsNamesOrEngine List of uniform variable names that will be passed to the shader or the engine that will be used to render effect.
     * @param samplers List of sampler variables that will be passed to the shader.
     * @param engine Engine to be used to render the effect
     * @param defines Define statements to be added to the shader.
     * @param fallbacks Possible fallbacks for this effect to improve performance when needed.
     * @param onCompiled Callback that will be called when the shader is compiled.
     * @param onError Callback that will be called if an error occurs during shader compilation.
     * @param indexParameters Parameters to be used with Babylons include syntax to iterate over an array (eg. \{lights: 10\})
     * @param key Effect Key identifying uniquely compiled shader variants
     * @param shaderLanguage the language the shader is written in (default: GLSL)
     * @param extraInitializationsAsync additional async code to run before preparing the effect
     */
    constructor(
        baseName: IShaderPath | string,
        attributesNamesOrOptions: string[] | IEffectCreationOptions,
        uniformsNamesOrEngine: string[] | AbstractEngine,
        samplers: Nullable<string[]> = null,
        engine?: AbstractEngine,
        defines: Nullable<string> = null,
        fallbacks: Nullable<IEffectFallbacks> = null,
        onCompiled: Nullable<(effect: Effect) => void> = null,
        onError: Nullable<(effect: Effect, errors: string) => void> = null,
        indexParameters?: any,
        key: string = "",
        shaderLanguage = ShaderLanguage.GLSL,
        extraInitializationsAsync?: () => Promise<void>
    ) {
        this.name = baseName;
        this._key = key;
        // split and join make a flat string: a global replace makes a rope of pieces, which the pipeline context keeps.
        // Carriage returns stay in the name: the WebGL2 pipeline cache must not give two effects with different keys the same
        // program, as the first one released would delete the program the other one draws with.
        const pipelineName = this._key.split("\n").join("|");
        let cachedPipeline: IPipelineContext | undefined = undefined;
        let retainedSharedPipeline = false;
        let sharedPipelineWasCounted = false;

        if ((<IEffectCreationOptions>attributesNamesOrOptions).attributes) {
            const options = <IEffectCreationOptions>attributesNamesOrOptions;
            this._engine = <AbstractEngine>uniformsNamesOrEngine;

            this._attributesNames = options.attributes;
            this._uniformsNames = options.uniformsNames.concat(options.samplers);
            this._samplerList = options.samplers.slice();
            this.defines = options.defines;
            this.onError = options.onError;
            this.onCompiled = options.onCompiled;
            this._fallbacks = options.fallbacks;
            this._indexParameters = options.indexParameters;
            this._transformFeedbackVaryings = options.transformFeedbackVaryings || null;
            this._multiTarget = !!options.multiTarget;
            this._shaderLanguage = options.shaderLanguage ?? ShaderLanguage.GLSL;
            this._disableParallelShaderCompilation = !!options.disableParallelShaderCompilation;

            if (options.uniformBuffersNames) {
                this._uniformBuffersNamesList = options.uniformBuffersNames.slice();
                for (let i = 0; i < options.uniformBuffersNames.length; i++) {
                    this._uniformBuffersNames[options.uniformBuffersNames[i]] = i;
                }
            }

            this._processFinalCode = options.processFinalCode ?? null;
            this._processCodeAfterIncludes = options.processCodeAfterIncludes ?? undefined;
            extraInitializationsAsync = options.extraInitializationsAsync;

            cachedPipeline = options.existingPipelineContext;

            // Cancellation committed after all option reads that can throw synchronously: if one throws, the effect is
            // not created and the previous waiter keeps its callback (see _getFromCache)
            const requester = options.requester;
            if (requester) {
                this._creator = new WeakSet([requester]);
                // Like a lookup in the engine cache, the selection of a new effect supersedes the pending request of the requester for a
                // cached effect (see _getFromCache), which the effect does not take over: it calls the callbacks it is created with itself
                requester._pendingEffect = null;
            }
        } else {
            this._engine = <AbstractEngine>engine;
            this.defines = defines == null ? "" : defines;
            this._uniformsNames = (<string[]>uniformsNamesOrEngine).concat(<string[]>samplers);
            this._samplerList = samplers ? samplers.slice() : [];
            this._attributesNames = <string[]>attributesNamesOrOptions;
            this._uniformBuffersNamesList = [];
            this._shaderLanguage = shaderLanguage;

            this.onError = onError;
            this.onCompiled = onCompiled;

            this._indexParameters = indexParameters;
            this._fallbacks = fallbacks;
        }

        // Keep the shader consistent with its cache key if source loading is asynchronous.
        this._useReverseDepthBuffer = this._engine.useReverseDepthBuffer;

        // Use the cache if we can. For now, WebGL2 only.
        if (this._engine.shaderPlatformName === "WEBGL2") {
            const sharedPipeline = getCachedPipeline(pipelineName, (this._engine as any)._gl);
            if (sharedPipeline) {
                // Another effect can still use this pipeline context: it is deleted when the last of them releases it
                sharedPipelineWasCounted = sharedPipeline._effectCount !== undefined;
                _RetainSharedPipeline(sharedPipeline);
                cachedPipeline = sharedPipeline;
                retainedSharedPipeline = true;
            }
        }

        this._attributeLocationByName = {};

        this.uniqueId = Effect._UniqueIdSeed++;
        if (!cachedPipeline) {
            this._isShaderCodeProcessingPending = true;
            // eslint-disable-next-line github/no-then
            void this._processShaderCodeAsync(null, false, null, extraInitializationsAsync).catch((error) => {
                const message = error?.message ?? String(error);
                const asyncError = new Error(`Effect async shader preparation failed for "${String(this.name)}": ${message}`);
                if (error && typeof error.stack === "string") {
                    asyncError.stack = `${asyncError.message}\nCaused by: ${error.stack}`;
                }
                // Define fallbacks cannot recover a failure before shader sources have been prepared.
                this._processCompilationErrors(asyncError, null, false);
            });
        } else {
            try {
                this._pipelineContext = cachedPipeline;
                this._pipelineContext.setEngine(this._engine);
                // The retain stays during onCompiled, which can create and release effects with the same key
                this._onRenderingStateCompiled(this._pipelineContext);
            } catch (e) {
                // The effect is not constructed and nothing will release it: give up its use of the shared pipeline context,
                // unless onCompiled disposed the effect, which already gave it up
                this._pipelineContext = null;
                if (retainedSharedPipeline && !this._isDisposed && !_ReleaseSharedPipeline(cachedPipeline)) {
                    if (sharedPipelineWasCounted) {
                        // The effects that shared it were released during onCompiled: this was its last user
                        this._engine._deletePipelineContext(cachedPipeline);
                    } else {
                        // A precompiled pipeline context: back to uncounted, as before this effect borrowed it
                        cachedPipeline._effectCount = undefined;
                    }
                }
                throw e;
            }
            // rebuildRebind for spector
            if ((this._pipelineContext as any).program) {
                (this._pipelineContext as any).program.__SPECTOR_rebuildProgram = this._rebuildProgram.bind(this);
            }
        }

        this._onReleaseEffectsObserver = this._engine.onReleaseEffectsObservable.addOnce(() => {
            this._onReleaseEffectsObserver = null;
            if (this.isDisposed) {
                return;
            }

            this.dispose(true);
        });
    }

    /** @internal */
    public async _processShaderCodeAsync(
        shaderProcessor: Nullable<IShaderProcessor> = null,
        keepExistingPipelineContext = false,
        shaderProcessingContext: Nullable<_IShaderProcessingContext> = null,
        extraInitializationsAsync?: () => Promise<void>,
        shaderSources: IShaderPath | string = this.name,
        optionOverrides?: Partial<_IProcessingOptions>
    ) {
        if (extraInitializationsAsync) {
            await extraInitializationsAsync();
        }
        if (this.isDisposed) {
            return;
        }

        // The processing fills the binding metadata (WebGPU) of this context: it replaces the effect's one only with the sources it was
        // filled for, so that a reprocessing whose shader file fails to load leaves the effect with a matching pair to rebuild from
        const processingContext = shaderProcessingContext || this._engine._getShaderProcessingContext(this._shaderLanguage, false);
        const defines = this.defines;
        const fallbacks = this._fallbacks;
        // Only a fallback that prepares the sources again reads what they were prepared with.
        let prepared: _IPreparedSources | undefined;
        if (fallbacks?._prepareSourcesAgain) {
            const integerVertexInputs = processingContext?.vertexBufferKindToNumberOfComponents;
            // A copy, as the WebGPU shader processors clear them from the processing context.
            prepared = { defines, integerVertexInputs: integerVertexInputs && { ...integerVertexInputs } };
            // It prepares them again for a define fallback, so record what they used only while a fallback rank remains.
            if (fallbacks.hasMoreFallbacks) {
                prepared.includes = { vertex: {}, fragment: {} };
                prepared.indexParameters = { vertex: [], fragment: [] };
            }
        }

        const processorOptions: _IProcessingOptions = {
            defines: defines.split("\n"),
            indexParameters: this._indexParameters,
            isFragment: false,
            shouldUseHighPrecisionShader: this._engine._shouldUseHighPrecisionShader,
            processor: shaderProcessor ?? this._engine._getShaderProcessor(this._shaderLanguage),
            supportsUniformBuffers: this._engine.supportsUniformBuffers,
            shadersRepository: EngineShaderStore.GetShadersRepository(this._shaderLanguage),
            includesShadersStore: EngineShaderStore.GetIncludesShadersStore(this._shaderLanguage),
            includesUsed: prepared?.includes,
            indexParametersUsed: prepared?.indexParameters,
            version: (this._engine.version * 100).toString(),
            platformName: this._engine.shaderPlatformName,
            processingContext,
            isNDCHalfZRange: this._engine.isNDCHalfZRange,
            useReverseDepthBuffer: this._useReverseDepthBuffer,
            processCodeAfterIncludes: this._processCodeAfterIncludes,
            ...optionOverrides,
        };

        _ProcessShaderCode(
            processorOptions,
            shaderSources,
            this._processFinalCode,
            (migratedVertexCode, migratedFragmentCode) => {
                if (this.isDisposed) {
                    return;
                }

                this._vertexSourceCode = migratedVertexCode;
                this._fragmentSourceCode = migratedFragmentCode;
                this._processingContext = processingContext;
                // Only sources whose conditionals Babylon evaluated are prepared again for a define fallback.
                this._preparedSources = processorOptions.conditionalsEvaluated ? prepared : undefined;
                this._isShaderCodeProcessingPending = false;
                // Sources loaded again (a reprocessing after a failed one): the effect is no longer in the failed state
                this._loadError = null;
                this._prepareEffect(keepExistingPipelineContext);
            },
            this._shaderLanguage,
            this._engine,
            this,
            (error, text) => {
                if (this.isDisposed) {
                    return;
                }
                this._isShaderCodeProcessingPending = false;
                // Recorded before the notification: whenCompiledAsync callers reject with it and the readiness poll stops
                this._loadError = error;
                // Pending whenCompiledAsync calls are settled before the public notification, which a listener can stop
                // (a rejection runs its handlers asynchronously, so the list cannot change during the loop)
                this._loadWaiters?.forEach((settle) => settle(error));
                this._loadWaiters = null;
                // Define fallbacks cannot recover a shader file that failed to load. The diagnostic gets the text already
                // read from the error, which is not read again.
                this._processCompilationErrors(text, null, false);
            }
        );
    }

    /**
     * Unique key for this effect
     */
    public get key(): string {
        return this._key;
    }

    /**
     * If the effect has been compiled and prepared.
     * @returns if the effect is compiled and prepared.
     */
    public isReady(): boolean {
        try {
            return this._isReadyInternal();
        } catch {
            return false;
        }
    }

    private _isReadyInternal(): boolean {
        if (this._engine.isDisposed) {
            // Engine is disposed, we return true to prevent looping over the setTimeout call in _checkIsReady
            return true;
        }
        if (this._isReady) {
            return true;
        }
        if (this._pipelineContext) {
            return this._pipelineContext.isReady;
        }
        return false;
    }

    /**
     * The engine the effect was initialized with.
     * @returns the engine.
     */
    public getEngine(): AbstractEngine {
        return this._engine;
    }

    /**
     * The pipeline context for this effect
     * @returns the associated pipeline context
     */
    public getPipelineContext(): Nullable<IPipelineContext> {
        return this._pipelineContext;
    }

    /**
     * The set of names of attribute variables for the shader.
     * @returns An array of attribute names.
     */
    public getAttributesNames(): string[] {
        return this._attributesNames;
    }

    /**
     * Returns the attribute at the given index.
     * @param index The index of the attribute.
     * @returns The location of the attribute.
     */
    public getAttributeLocation(index: number): number {
        return this._attributes[index];
    }

    /**
     * Returns the attribute based on the name of the variable.
     * @param name of the attribute to look up.
     * @returns the attribute location.
     */
    public getAttributeLocationByName(name: string): number {
        return this._attributeLocationByName[name];
    }

    /**
     * The number of attributes.
     * @returns the number of attributes.
     */
    public getAttributesCount(): number {
        return this._attributes.length;
    }

    /**
     * Gets the index of a uniform variable.
     * @param uniformName of the uniform to look up.
     * @returns the index.
     */
    public getUniformIndex(uniformName: string): number {
        return this._uniformsNames.indexOf(uniformName);
    }

    /**
     * Returns the attribute based on the name of the variable.
     * @param uniformName of the uniform to look up.
     * @returns the location of the uniform.
     */
    public getUniform(uniformName: string): Nullable<WebGLUniformLocation> {
        return this._uniforms[uniformName];
    }

    /**
     * Returns an array of sampler variable names
     * @returns The array of sampler variable names.
     */
    public getSamplers(): string[] {
        return this._samplerList;
    }

    /**
     * Returns an array of uniform variable names
     * @returns The array of uniform variable names.
     */
    public getUniformNames(): string[] {
        return this._uniformsNames;
    }

    /**
     * Returns an array of uniform buffer variable names
     * @returns The array of uniform buffer variable names.
     */
    public getUniformBuffersNames(): string[] {
        return this._uniformBuffersNamesList;
    }

    /**
     * Returns the index parameters used to create the effect
     * @returns The index parameters object
     */
    public getIndexParameters(): any {
        return this._indexParameters;
    }

    /**
     * The error from the last compilation.
     * @returns the error string.
     */
    public getCompilationError(): string {
        return this._compilationError;
    }

    /**
     * Gets a boolean indicating that all fallbacks were used during compilation
     * @returns true if all fallbacks were used
     */
    public allFallbacksProcessed(): boolean {
        return this._allFallbacksProcessed;
    }

    /**
     * Wait until compilation before fulfilling.
     * @returns a promise to wait for completion.
     */
    public async whenCompiledAsync(): Promise<Effect> {
        return await new Promise((resolve, reject) => {
            if (this.isReady()) {
                resolve(this);
                return;
            }
            // A shader file that failed to load will not compile: reject with its error instead of waiting forever
            if (this._loadError) {
                reject(this._loadError as Error);
                return;
            }
            // Other errors keep the wait: a define fallback can still compile the effect.
            // The load-error path settles the waiters before the public error listeners run; a compilation clears them.
            const observer = this.onCompileObservable.add(resolve);
            (this._loadWaiters ??= []).push((error) => {
                this.onCompileObservable.remove(observer);
                reject(error);
            });
            if (!this._pipelineContext || this._pipelineContext.isAsync) {
                this._checkIsReady(null);
            }
        });
    }

    /**
     * Adds a callback to the onCompiled observable and call the callback immediately if already ready.
     * @param func The callback to be used.
     */
    public executeWhenCompiled(func: (effect: Effect) => void): void {
        if (this.isReady()) {
            func(this);
            return;
        }

        this.onCompileObservable.add((effect) => {
            func(effect);
        });

        if ((!this._pipelineContext || this._pipelineContext.isAsync) && !this._loadError && !this._pipelinePreparationFailed) {
            this._checkIsReady(null);
        }
    }

    /**
     * Gets this effect for a caller that found it in the engine cache, and calls the callbacks of the caller with the result of the
     * compilation: right away if the compilation (fallbacks included) is complete, else when it completes.
     * The lookups with the same requester are retries of one request (like a material that looks the effect up again in every frame until
     * it is compiled), which gets the result of a compilation once, with the callbacks of its last lookup. Each lookup without requester is
     * a request of its own. The effect calls the callbacks it was created with itself, so they are not requested again by its creator.
     * A lookup with a requester cancels the request of the requester for another effect, also when it requests no callback.
     * Like for any synchronous callback, if reading the callbacks from the options or a callback called right away throws, the lookup is
     * undone (the reference of the caller is given back, its requester waits again for the effect it waited for before unless the callback
     * looked an effect up for it, and a retry calls the callback again) and the exception is thrown to the caller.
     * The callbacks of the waiting requests are called by the compilation once its result is set (see _notifyCacheHitWaiters).
     * @param options defines the creation options of the caller, if the caller gave options
     * @param onCompiled defines the function to call when the effect is compiled, if the caller did not give options
     * @param onError defines the function to call if the compilation fails, if the caller did not give options
     * @returns this effect
     * @internal
     */
    public _getFromCache(
        options: Nullable<IEffectCreationOptions>,
        onCompiled?: Nullable<(effect: Effect) => void>,
        onError?: Nullable<(effect: Effect, errors: string) => void>
    ): Effect {
        // Taken first: a callback (also one called while checking the readiness) can release the other references
        this._refCount++;
        let requester: DrawWrapper | undefined;
        let previousPendingEffect: Nullable<Effect> | undefined;
        let previousLookup: number | undefined;
        let lookup: number | undefined;
        let delivered = false;
        // The number of the result this lookup delivers, taken before the callback (which can prepare the effect again, which starts another one),
        // and the number of the result the requester had got before (-1 for none), read once for the delivery and for the rollback
        let result: number | undefined;
        let recorded = -1;
        // The record of the requester the end of the lookup updates or drops: read before the callbacks for a lookup with no callback, and
        // once they ran for a lookup that called them (they can change the records)
        let queued: CacheHitCallbacks | undefined;
        try {
            if (options) {
                // Like the constructor, the callbacks come from the options when the caller gave options
                ({ onCompiled, onError, requester } = options);
            }
            if (requester && this._creator?.has(requester)) {
                // Only the callbacks the effect calls itself are not requested
                onCompiled = onCompiled === this.onCompiled ? null : onCompiled;
                onError = onError === this.onError ? null : onError;
            }
            const requested = onCompiled || onError;
            if (requester) {
                // The handle of the request: a requester waits for one effect at a time, and changes it to cancel the request (see
                // DrawWrapper._pendingEffect). Every lookup changes it, also one that requests no callback (like a material that goes back to an
                // effect it created). The handle records this lookup apart from the effect: a nested lookup of the same effect then owns it
                previousPendingEffect = requester._pendingEffect;
                previousLookup = requester._pendingLookup;
                requester._pendingEffect = this;
                requester._pendingLookup = lookup = ++LastCacheLookup;
                // A retry uses the record of the waiting request, before the readiness check, which can call it. Once the result is set, the
                // record is left as it is dispatched: a lookup made by a callback called with the result calls its own callbacks right away, and
                // a lookup that calls them reads the record once they ran. A lookup with no callback reads it only to drop it (below: nothing
                // runs in between)
                if ((!requested || !(this._isReady || this._failed)) && (queued = this._cacheHits?.get(requester)) && requested) {
                    queued[0] = onCompiled;
                    queued[1] = onError;
                }
            }
            if (requested) {
                // isReady() can complete a parallel compilation (WebGL): it returns false if a callback of the effect then throws, but the result is set
                const compiled = this.isReady() || this._isReady;
                if (requester && requester._pendingLookup !== lookup) {
                    // A callback the readiness check called looked an effect up for the requester: that lookup owns the request now
                    return this;
                }
                if (compiled || this._failed) {
                    recorded = (requester && this._calledCacheHits?.get(requester)) ?? -1;
                    this._callCacheHit(compiled, requester, onCompiled, onError, (result = this._cacheHitResult), recorded);
                    delivered = compiled;
                    // The callbacks can change the records
                    queued = requester && this._cacheHits?.get(requester);
                } else {
                    // Still waiting, and nothing ran since the ownership check. The readiness check can only have dropped the record (a parallel
                    // compilation it completes is not validated later, so the notification drops the records it calls): a record still there has
                    // the callbacks of the retry, and a new one is made with them
                    if (!requester || !this._cacheHits?.get(requester)) {
                        this._addCacheHit(requester, onCompiled, onError);
                    }
                    return this;
                }
            }
            // A successful lookup with a result that still owns the request sets its record to the callbacks it still waits for, and a lookup with
            // no callback drops it, so it does not leave the old handler for the dispatcher (see _notifyCacheHitWaiters). A throwing lookup
            // preserves it. Once the effect is ready for drawing, only the error of a validation still pending (WebGPU) remains: read after the
            // callbacks, which can end the validation, dispose the effect, or look the effect up for the requester (that lookup then owns the request)
            if (!requester || requester._pendingLookup === lookup) {
                if (delivered ? !this._isDisposed && this._pendingValidation && this._engine.isWebGPU && onError && (!requester || requester._pendingEffect === this) : requested) {
                    if (queued) {
                        queued[0] = delivered ? null : onCompiled;
                        queued[1] = onError;
                    } else if (delivered) {
                        this._addCacheHit(requester, null, onError);
                    }
                } else if (queued) {
                    // Nothing left to call: the request no longer keeps its requester and callbacks
                    this._cacheHits!.delete(requester!);
                }
                // A callback-free lookup does not retain the effect: the wrapper does not hold the old effect once it switches to a
                // new variant (the lookup number preserves the ownership, see DrawWrapper._pendingLookup)
                if (requester && !requested) {
                    requester._pendingEffect = null;
                }
            }
        } catch (e) {
            // The lookup is undone: a retry calls the callback again, and the reference of the caller is released like an owner releases it (the
            // callback can have released the other references). In persistent mode, where dispose() does not count the references, the
            // reference is given back without disposing the effect
            if (requester) {
                if (result !== undefined && this._calledCacheHits?.get(requester) === result) {
                    // The requester has the record it had before, of an earlier result that a notification still going on reports
                    if (recorded < 0) {
                        this._calledCacheHits.delete(requester);
                    } else {
                        this._calledCacheHits.set(requester, recorded);
                    }
                }
                if (requester._pendingLookup === lookup && requester._pendingEffect === this) {
                    // The handle is still the one of this lookup: the request it replaced waits again
                    requester._pendingEffect = previousPendingEffect;
                    requester._pendingLookup = previousLookup;
                }
            }
            if (Effect.PersistentMode) {
                this._refCount--;
            } else {
                this.dispose();
            }
            throw e;
        }
        return this;
    }

    // The error of a compilation that failed with no fallback left, else a false value: the result is then set, like once the effect is ready
    private get _failed() {
        return this._allFallbacksProcessed && this._compilationError;
    }

    // Records a request that waits for the result (or, ready for drawing, for the validation): a requester has one record at a time
    private _addCacheHit(requester: DrawWrapper | undefined, onCompiled: CacheHitCallbacks[0], onError: CacheHitCallbacks[1]) {
        const request: CacheHitCallbacks = [onCompiled, onError, LastCacheLookup];
        (this._cacheHits ??= new Map()).set(requester ?? request, request);
    }

    // Returns whether a callback disposed the effect, which then reports nothing more (like an effect disposed before it is ready)
    private _notifyCacheHitWaiters(compiled: boolean, ready = compiled) {
        // The requests it calls are recorded with the result it reports, not with a preparation a callback starts: a request it calls after that
        // still gets the result of that preparation. An error that restores the previous context reports the result of the failed preparation:
        // the effect ready again with that context is another one, also for the lookups made by the callbacks of the error
        const result = compiled === ready ? this._cacheHitResult : this._cacheHitResult++;
        const requests = this._cacheHits;
        if (!requests?.size || this._isDisposed) {
            return false;
        }
        // The result is set before it is reported, so a lookup made by a callback gets it right away: only the requests made before it is
        // reported get it here, read from the map as they are called, without a copy. A callback can still update or cancel one of them (also
        // by the disposal of the effect), but a request it makes, also for a requester it cancelled, waits for what follows (like the
        // validation of a restored context). The map has the requests in the order of their numbers (a record gets its number when it is
        // added, and a lookup updates its callbacks only, see _getFromCache), so the first request made by a callback ends the notification
        const reported = ++LastCacheLookup;
        // A callback that prepares the effect again also ends an error notification: the requests it did not reach wait for that preparation
        const preparation = this._preparation;
        for (const [requester, request] of requests) {
            if (request[2] >= reported || (!compiled && this._preparation !== preparation)) {
                break;
            }
            // The number of the last result the requester got (-1 for none), read once for this delivery: for a request whose error callback
            // can be called, and in a compiled notification for every request, whose record is left if the requester already got the result.
            // An anonymous request has no requester, and a cancelled one gets nothing (see _callCacheHit)
            const called = (compiled || request[1]) && (<DrawWrapper>requester)._pendingEffect === this ? (this._calledCacheHits?.get(requester) ?? -1) : -1;
            if (compiled && called >= result) {
                // A lookup made by a callback already gave the requester this result or a later one: its record, kept for the validation or updated
                // by a retry once a callback prepared the effect again, is left for what follows (a requester gets each result once)
                continue;
            }
            const onCompiled = request[0];
            // Ready for drawing while a validation is pending (WebGPU), also after an error that restored the previous context, a request keeps
            // its error callback for the result of the validation, in its own record: a lookup made by a callback for the requester updates it
            // (see _getFromCache)
            const keep = ready && this._pendingValidation && this._engine.isWebGPU && request[1];
            if (keep) {
                request[0] = null;
            } else {
                requests.delete(requester);
            }
            try {
                this._callCacheHit(compiled, requester === request ? undefined : <DrawWrapper>requester, onCompiled, request[1], result, called);
            } catch (e) {
                // Reported on its own: it must not stop the other requests, nor be taken for an error of the compilation running the callback.
                // Neither must the report, which can throw (like a hook of the logger): the thrown value is given as is, not formatted
                try {
                    Logger.Error(["A callback of a caller of the cached effect failed:", e]);
                } catch {
                    // Nothing else can report it
                }
            }
            // Once its callbacks ran, a cancelled request (like for a disposed requester, also by a callback) no longer holds its callbacks
            if (keep && requester !== request && (<DrawWrapper>requester)._pendingEffect !== this) {
                requests.delete(requester);
            }
        }
        return this._isDisposed;
    }

    // Calls the callback of a request that matches the result of the compilation, once per requester for that result (the number of the result,
    // see _cacheHitResult). The numbers only grow: a requester that got a later result, also from a lookup made by a callback of a notification
    // of this one, does not get this one. The caller reads the number the requester got (called, -1 for none) once, before the callback
    private _callCacheHit(compiled: boolean, requester: DrawWrapper | undefined, onCompiled: CacheHitCallbacks[0], onError: CacheHitCallbacks[1], result: number, called: number) {
        if (!(compiled ? onCompiled : onError)) {
            // Not a delivery: a later lookup can give the callback
            return;
        }
        // Each lookup without requester is a request of its own
        if (requester) {
            // A request is cancelled when its requester no longer waits for this effect (like a disposed material), also by a callback called before
            if (requester._pendingEffect !== this || called >= result) {
                return;
            }
            (this._calledCacheHits ??= new WeakMap()).set(requester, result);
        }
        if (compiled) {
            onCompiled!(this);
        } else {
            onError!(this, this._compilationError);
        }
    }

    private _checkIsReady(previousPipelineContext: Nullable<IPipelineContext>) {
        _RetryWithInterval(
            () => {
                // A shader file that failed to load or a pipeline context that failed to prepare already reported its error: the effect will not get ready
                return this._isReadyInternal() || this._isDisposed || !!this._loadError || this._pipelinePreparationFailed;
            },
            () => {
                // no-op - done in the _isReadyInternal call
            },
            (e) => {
                // A preparation still pending fails like one its engine rejects (see _prepareEffect): this reports nothing else
                const failure = this._pendingValidation?.fail;
                if (failure) {
                    failure(e);
                } else {
                    this._processCompilationErrors(e, previousPipelineContext);
                }
            },
            16,
            120000,
            true,
            ` - Effect: ${typeof this.name === "string" ? this.name : this.key}`
        );
    }

    /**
     * Gets the vertex shader source code of this effect
     * This is the final source code that will be compiled, after all the processing has been done (pre-processing applied, code injection/replacement, etc)
     */
    public get vertexSourceCode(): string {
        return this._vertexSourceCodeOverride && this._fragmentSourceCodeOverride
            ? this._vertexSourceCodeOverride
            : (this._pipelineContext?._getVertexShaderCode() ?? this._vertexSourceCode);
    }

    /**
     * Gets the fragment shader source code of this effect
     * This is the final source code that will be compiled, after all the processing has been done (pre-processing applied, code injection/replacement, etc)
     */
    public get fragmentSourceCode(): string {
        return this._vertexSourceCodeOverride && this._fragmentSourceCodeOverride
            ? this._fragmentSourceCodeOverride
            : (this._pipelineContext?._getFragmentShaderCode() ?? this._fragmentSourceCode);
    }

    /**
     * Gets the vertex shader source code before migration.
     * This is the source code after the include directives have been replaced by their contents but before the code is migrated, i.e. before ShaderProcess._ProcessShaderConversion is executed.
     * This method is, among other things, responsible for parsing #if/#define directives as well as converting GLES2 syntax to GLES3 (in the case of WebGL).
     */
    public get vertexSourceCodeBeforeMigration(): string {
        return this._vertexSourceCodeBeforeMigration;
    }

    /**
     * Gets the fragment shader source code before migration.
     * This is the source code after the include directives have been replaced by their contents but before the code is migrated, i.e. before ShaderProcess._ProcessShaderConversion is executed.
     * This method is, among other things, responsible for parsing #if/#define directives as well as converting GLES2 syntax to GLES3 (in the case of WebGL).
     */
    public get fragmentSourceCodeBeforeMigration(): string {
        return this._fragmentSourceCodeBeforeMigration;
    }

    /**
     * Gets the vertex shader source code before it has been modified by any processing
     */
    public get rawVertexSourceCode(): string {
        return this._rawVertexSourceCode;
    }

    /**
     * Gets the fragment shader source code before it has been modified by any processing
     */
    public get rawFragmentSourceCode(): string {
        return this._rawFragmentSourceCode;
    }

    /**
     * Gets the pipeline generation options for this effect.
     * @returns the pipeline generation options for this effect
     */
    public getPipelineGenerationOptions(): IPipelineGenerationOptions {
        return {
            platformName: this._engine.shaderPlatformName,
            shaderLanguage: this._shaderLanguage,
            shaderNameOrContent: this.name,
            key: this._key,
            defines: this.defines.split("\n"),
            addGlobalDefines: false,
            extendedProcessingOptions: {
                indexParameters: this._indexParameters,
                isNDCHalfZRange: this._engine.isNDCHalfZRange,
                useReverseDepthBuffer: this._useReverseDepthBuffer,
                supportsUniformBuffers: this._engine.supportsUniformBuffers,
            },
            extendedCreatePipelineOptions: {
                transformFeedbackVaryings: this._transformFeedbackVaryings,
                createAsRaw: !!(this._vertexSourceCodeOverride && this._fragmentSourceCodeOverride),
            },
        };
    }

    /**
     * Recompiles the webGL program
     * @param vertexSourceCode The source code for the vertex shader.
     * @param fragmentSourceCode The source code for the fragment shader.
     * @param onCompiled Callback called when completed.
     * @param onError Callback called on error.
     * @internal
     */
    public _rebuildProgram(vertexSourceCode: string, fragmentSourceCode: string, onCompiled: (pipelineContext: IPipelineContext) => void, onError: (message: string) => void) {
        this._isReady = false;

        this._vertexSourceCodeOverride = vertexSourceCode;
        this._fragmentSourceCodeOverride = fragmentSourceCode;
        this.onError = (effect, error) => {
            if (onError) {
                onError(error);
            }
        };
        this.onCompiled = () => {
            const scenes = this.getEngine().scenes;
            if (scenes) {
                for (let i = 0; i < scenes.length; i++) {
                    scenes[i].markAllMaterialsAsDirty(Constants.MATERIAL_AllDirtyFlag);
                }
            }

            this._pipelineContext!._handlesSpectorRebuildCallback?.(onCompiled);
        };
        this._fallbacks = null;
        this._prepareEffect();
    }

    private _onRenderingStateCompiled(pipelineContext: IPipelineContext) {
        this._pipelineContext = pipelineContext;
        this._pipelineContext.setEngine(this._engine);
        this._attributes = [];
        this._pipelineContext._fillEffectInformation(
            this,
            this._uniformBuffersNames,
            this._uniformsNames,
            this._uniforms,
            this._samplerList,
            this._samplers,
            this._attributesNames,
            this._attributes
        );

        // Caches attribute locations.
        if (this._attributesNames) {
            for (let i = 0; i < this._attributesNames.length; i++) {
                const name = this._attributesNames[i];
                this._attributeLocationByName[name] = this._attributes[i];
            }
        }

        this._engine.bindSamplers(this);

        // Ready while the effect reports an error it did not recover from (like once the readiness poll of this preparation timed out, or the
        // error of an earlier preparation): another result than that error
        if (this._compilationError && !this._isReady) {
            this._cacheHitResult++;
        }
        this._compilationError = "";
        this._isReady = true;
        // Not through onCompileObservable, which its users can clear, nor after the callbacks of the effect, which can throw. Once a
        // callback disposed the effect, it reports nothing more, but still releases what waits for the compilation
        if (!this._notifyCacheHitWaiters(true)) {
            if (this.onCompiled) {
                this.onCompiled(this);
            }
            this.onCompileObservable.notifyObservers(this);
        } else {
            // Nor is it compiled for the pending whenCompiledAsync calls, which reject
            this._loadWaiters?.forEach((settle) => settle(new Error("The effect was disposed")));
        }
        this.onCompileObservable.clear();
        this._loadWaiters = null;

        // Unbind mesh reference in fallbacks
        if (this._fallbacks) {
            this._fallbacks.unBindMesh();
        }

        if (Effect.AutomaticallyClearCodeCache) {
            this.clearCodeCache();
        }
    }

    /**
     * Prepares the effect
     * @internal
     */
    public _prepareEffect(keepExistingPipelineContext = false) {
        if (this._isDisposed) {
            // The error callback of the effect, or an observer of its error, disposed it before its fallback is prepared (see
            // _processCompilationErrors): nothing would release the new context, nor end its validation
            return;
        }
        const previousPipelineContext = this._pipelineContext;
        // Whether the engine reported the new context compiled: an engine can find an error after that (WebGPU validates the shader
        // modules once they compiled), when the context it replaces is already released
        let renderingStateCompiled = false;
        // Whether the readiness poll of this preparation timed out or failed (see attempt.fail)
        let timedOut = false;
        // Whether the effect kept the context of this preparation when its readiness poll timed out (no context to restore and no fallback):
        // the effect then releases it (on disposal) or the preparation that replaces it does
        let keptOnTimeout = false;
        // The validation of the context this preparation replaces, which applies again if this preparation fails before the effect is ready
        let previousValidation = this._pendingValidation;
        // This preparation attempt: an earlier one that settles once this one started no longer describes the effect (WebGPU can prepare a
        // ready effect again in the same context, like for non-float vertex buffers)
        const attempt: PreparationAttempt = {};
        // Identifies this preparation once it settled, when the effect no longer holds its attempt
        const generation = ++this._preparation;
        this._isReady = false;
        // A new compilation starts (a context restoration compiles the effect again): the previous result no longer describes the effect
        this._allFallbacksProcessed = false;
        this._cacheHitResult++;
        this._pipelinePreparationFailed = false;
        this._pendingValidation = null;

        try {
            const overrides = !!(this._vertexSourceCodeOverride && this._fragmentSourceCodeOverride);
            const defines = overrides ? null : this.defines;
            const vertex = overrides ? this._vertexSourceCodeOverride : this._vertexSourceCode;
            const fragment = overrides ? this._fragmentSourceCodeOverride : this._fragmentSourceCode;
            const engine = this._engine;
            this._pipelineContext = createAndPreparePipelineContext(
                {
                    existingPipelineContext: keepExistingPipelineContext ? previousPipelineContext : null,
                    vertex,
                    fragment,
                    context: engine.shaderPlatformName === "WEBGL2" || engine.shaderPlatformName === "WEBGL1" ? (engine as any)._gl : undefined,
                    rebuildRebind: (
                        vertexSourceCode: string,
                        fragmentSourceCode: string,
                        onCompiled: (pipelineContext: IPipelineContext) => void,
                        onError: (message: string) => void
                    ) => this._rebuildProgram(vertexSourceCode, fragmentSourceCode, onCompiled, onError),
                    defines,
                    transformFeedbackVaryings: this._transformFeedbackVaryings,
                    name: this._key.split("\n").join("|"),
                    createAsRaw: overrides,
                    disableParallelCompilation: this._disableParallelShaderCompilation,
                    shaderProcessingContext: this._processingContext,
                    onRenderingStateCompiled: (pipelineContext) => {
                        renderingStateCompiled = true;
                        if (timedOut) {
                            // Ready once its readiness poll timed out: once a later preparation started or the effect was disposed, its
                            // context is released, else it replaces the one the error restored, and its validation applies again
                            if (this._preparation !== generation || this._isDisposed) {
                                if (!keptOnTimeout && pipelineContext && !keepExistingPipelineContext && !_ReleaseSharedPipeline(pipelineContext)) {
                                    this._engine._deletePipelineContext(pipelineContext);
                                }
                                return;
                            }
                            this._pendingValidation = attempt;
                        }
                        // Ready: a failure no longer restores what this preparation replaced (see _failPreparation), so the attempt no longer holds the
                        // validation it replaced, nor a failure handler
                        attempt.fail = undefined;
                        previousValidation = null;
                        if (previousPipelineContext && !keepExistingPipelineContext && !_ReleaseSharedPipeline(previousPipelineContext)) {
                            this._engine._deletePipelineContext(previousPipelineContext);
                        }
                        // An engine that prepares the context asynchronously can complete after the effect was force-disposed (releaseEffects())
                        if (pipelineContext && !this._isDisposed) {
                            this._onRenderingStateCompiled(pipelineContext);
                        }
                    },
                },
                (shaderProcessingContext) => {
                    const pipelineContext = engine.createPipelineContext(shaderProcessingContext);
                    // Counted before preparation: a same-key effect created while the program compiles can share it from the pipeline cache
                    pipelineContext._effectCount = 1;
                    return pipelineContext;
                },
                (pipelineContext, ...args) => {
                    // Pending before the engine can report the context ready for drawing, in this call or once it returned its promise
                    this._pendingValidation = attempt;
                    // WebGPU prepares the pipeline context asynchronously: a rejection must be handled like a synchronous failure
                    const preparation: unknown = engine._preparePipelineContextAsync(pipelineContext, ...args);
                    if (!(preparation instanceof Promise)) {
                        // Prepared (WebGL, Native): no validation follows, and these engines keep nothing for one
                        this._endAttempt(attempt);
                    } else {
                        if (!renderingStateCompiled) {
                            // The readiness poll of a preparation that is not ready yet can time out (see _checkIsReady): it then ends, and fails
                            // like a rejected one. Only the pending attempt holds this handler, until it is ready
                            attempt.fail = (e) => {
                                timedOut = true;
                                this._pendingValidation = null;
                                this._pipelinePreparationFailed = true;
                                // The error restores the previous context or goes to a fallback, else the effect keeps this one (also when a
                                // callback of the error prepares the effect again, which then replaces it)
                                keptOnTimeout = !previousPipelineContext && !this._fallbacks;
                                this._failPreparation(e, previousPipelineContext, previousValidation);
                            };
                        }
                        // eslint-disable-next-line github/no-then
                        preparation.then(
                            // A successful validation ends: the error callbacks kept for it are dropped once the effect was ready for drawing
                            // (before that, the requests still wait for the compilation)
                            () =>
                                this._settleAttempt(attempt, () => {
                                    this._pendingValidation = null;
                                    if (renderingStateCompiled) {
                                        this._cacheHits?.clear();
                                    }
                                }),
                            (e) =>
                                this._settleAttempt(attempt, () => {
                                    if (this._isDisposed) {
                                        return;
                                    }
                                    // Ended before the error is reported: a lookup made by a callback gets the error right away, and keeps nothing
                                    this._pendingValidation = null;
                                    // Set first: a fallback compiled by the error processing starts a new preparation, which clears it
                                    this._pipelinePreparationFailed = true;
                                    if (!renderingStateCompiled) {
                                        this._failPreparation(e, previousPipelineContext, previousValidation);
                                        return;
                                    }
                                    // The effect was reported compiled with this context (WebGPU finds the errors of its shader modules once they
                                    // compiled): the context it replaced is released, and the draws of the effect may already be cached with this one
                                    // (render pipelines, bind groups, bundles). The effect keeps it, not ready, and no fallback is tried: a fallback
                                    // would replace the context of an effect that was ready, which these caches do not expect.
                                    // Another result, so each live caller's onError is delivered even if its onCompiled was already called
                                    this._cacheHitResult++;
                                    this._isReady = false;
                                    this._processCompilationErrors(e, null, false);
                                })
                        );
                    }
                },
                this._engine._executeWhenRenderingStateIsCompiled.bind(this._engine)
            );

            if (this._pipelineContext.isAsync) {
                this._checkIsReady(previousPipelineContext);
            }
        } catch (e) {
            // The preparation threw (like a callback of the readiness notification of a synchronous engine): no validation follows, and the
            // requests still waiting for the compilation get its error
            this._endAttempt(attempt);
            this._failPreparation(e, previousPipelineContext, previousValidation);
        }
    }

    // Applies the result of the validation of a preparation attempt if it is pending. Once a later preparation started, the result is kept
    // for when that one fails before the effect is ready, and restores the context of this one (see _failPreparation)
    private _settleAttempt(attempt: PreparationAttempt, result: () => void) {
        if (this._pendingValidation === attempt) {
            result();
        } else if (!this._isDisposed) {
            attempt.settle = result;
        }
    }

    // Ends a preparation attempt that no validation follows (see _settleAttempt): only one that a later preparation started before it ended
    // needs a function, for when that one fails and restores it
    private _endAttempt(attempt: PreparationAttempt) {
        if (this._pendingValidation === attempt) {
            this._pendingValidation = null;
        } else if (!this._isDisposed) {
            attempt.settle = () => {
                this._pendingValidation = null;
            };
        }
    }

    // A failure of a preparation before the effect is ready (see _prepareEffect) restores the previous context when the effect has no fallback
    // (see _processCompilationErrors), and with it its validation, before the error is reported: the requests kept for it, and the lookups made
    // by the callbacks of the error, keep their error callback for its result, like the effect. A method: a preparation that does not fail
    // makes no function for it
    private _failPreparation(e: unknown, previousPipelineContext: Nullable<IPipelineContext>, previousValidation: Nullable<PreparationAttempt>) {
        const restores = previousPipelineContext && !this._fallbacks;
        if (restores) {
            this._pendingValidation = previousValidation;
        }
        const applyRestoredResult = () => {
            if (restores && this._pendingValidation === previousValidation) {
                previousValidation?.settle?.();
            }
        };
        try {
            this._processCompilationErrors(e, previousPipelineContext);
        } catch (callbackError) {
            // A callback of the error threw: the restored validation still applies its result, and that error is let out as is. An error
            // a callback throws for the result is reported on its own, like the ones of the callbacks of the callers (see _notifyCacheHitWaiters)
            try {
                applyRestoredResult();
            } catch (resultError) {
                try {
                    Logger.Error(["A callback of the effect failed:", resultError]);
                } catch {
                    // Nothing else can report it
                }
            }
            throw callbackError;
        }
        applyRestoredResult();
    }

    private _getShaderCodeAndErrorLine(code: Nullable<string>, error: Nullable<string>, isFragment: boolean): [Nullable<string>, Nullable<string>] {
        const regexp = isFragment ? /FRAGMENT SHADER ERROR: 0:(\d+?):/ : /VERTEX SHADER ERROR: 0:(\d+?):/;

        let errorLine = null;

        if (error && code) {
            const res = error.match(regexp);
            if (res && res.length === 2) {
                const lineNumber = parseInt(res[1]);
                const lines = code.split("\n", -1);
                if (lines.length >= lineNumber) {
                    errorLine = `Offending line [${lineNumber}] in ${isFragment ? "fragment" : "vertex"} code: ${lines[lineNumber - 1]}`;
                }
            }
        }

        return [code, errorLine];
    }

    /** @internal */
    public _processCompilationErrors(e: any, previousPipelineContext: Nullable<IPipelineContext> = null, allowFallbacks = true, unpreparedDefines?: string) {
        this._compilationError = typeof e?.stack === "string" ? e.stack : (e?.message ?? String(e));
        const attributesNames = this._attributesNames;
        const fallbacks = this._fallbacks;
        const preparation = this._preparation;

        // Let's go through fallbacks then
        Logger.Error("Unable to compile effect:");
        Logger.Error(`Uniforms: ${this._uniformsNames.join(" ")}`);
        Logger.Error(`Attributes: ${attributesNames.join(" ")}`);
        Logger.Error("Defines:\n" + this.defines);
        if (Effect.LogShaderCodeOnCompilationError) {
            let lineErrorVertex = null,
                lineErrorFragment = null;
            let code: Nullable<string>;
            if (this._pipelineContext?._getVertexShaderCode()) {
                [code, lineErrorVertex] = this._getShaderCodeAndErrorLine(this._pipelineContext._getVertexShaderCode(), this._compilationError, false);
                if (code) {
                    Logger.Error("Vertex code:");
                    Logger.Error(code);
                }
            }
            if (this._pipelineContext?._getFragmentShaderCode()) {
                [code, lineErrorFragment] = this._getShaderCodeAndErrorLine(this._pipelineContext?._getFragmentShaderCode(), this._compilationError, true);
                if (code) {
                    Logger.Error("Fragment code:");
                    Logger.Error(code);
                }
            }
            if (lineErrorVertex) {
                Logger.Error(lineErrorVertex);
            }
            if (lineErrorFragment) {
                Logger.Error(lineErrorFragment);
            }
        }
        Logger.Error("Error: " + this._compilationError);

        // The effect stays ready for drawing when the previous context is restored
        const notifyErrors = (ready = false) => {
            // Not through onErrorObservable, which its users can clear, nor after the callbacks of the effect, which can throw
            if (this._notifyCacheHitWaiters(false, ready)) {
                return true;
            }
            if (this.onError) {
                this.onError(this, this._compilationError);
            }
            this.onErrorObservable.notifyObservers(this);
            this._engine.onEffectErrorObservable.notifyObservers({ effect: this, errors: this._compilationError });
            // Also once the error callback of the effect or an observer disposed it
            return this._isDisposed;
        };

        // In case a previous compilation was successful, we need to restore the previous pipeline context
        let disposed = false;
        if (previousPipelineContext) {
            this._pipelineContext = previousPipelineContext;
            this._isReady = true;
            disposed = notifyErrors(true);
            if (!disposed && this._preparation !== preparation) {
                // A callback prepared the effect again: that preparation replaces the context and reports its own result, so the error neither
                // goes to a fallback nor ends the compilation (see _getFromCache)
                return;
            }
        }

        // Lets try to compile fallbacks as long as we have some (not for an effect a callback of the error disposed).
        if (fallbacks && allowFallbacks && !disposed) {
            this._pipelineContext = null;
            // When the error is a variant failing to prepare, a rank that leaves its defines unchanged would only prepare it again.
            let hasNextVariant = false;
            while (!hasNextVariant && fallbacks.hasMoreFallbacks) {
                this.defines = fallbacks.reduce(this.defines, this);
                hasNextVariant = this.defines !== unpreparedDefines;
            }
            if (hasNextVariant) {
                this._allFallbacksProcessed = false;
                Logger.Error("Trying next fallback.");
                // When the fallbacks do not prepare the sources again, the driver compiles the prepared sources with the new defines.
                if (!fallbacks._prepareSourcesAgain?.(this)) {
                    this._prepareEffect();
                }
            } else {
                // Sorry we did everything we can
                this._allFallbacksProcessed = true;
                notifyErrors();
                this.onErrorObservable.clear();

                // Unbind mesh reference in fallbacks
                if (this._fallbacks) {
                    this._fallbacks.unBindMesh();
                }
            }
        } else {
            this._allFallbacksProcessed = true;

            // In case of error, without any prior successful compilation, let s notify observers
            if (!previousPipelineContext) {
                notifyErrors();
            }
            fallbacks?.unBindMesh();
        }
    }

    /**
     * Checks if the effect is supported. (Must be called after compilation)
     */
    public get isSupported(): boolean {
        return this._compilationError === "";
    }

    /**
     * Binds a texture to the engine to be used as output of the shader.
     * @param channel Name of the output variable.
     * @param texture Texture to bind.
     * @internal
     */
    public _bindTexture(channel: string, texture: Nullable<InternalTexture>): void {
        this._engine._bindTexture(this._samplers[channel], texture, channel);
    }

    /**
     * Sets a texture on the engine to be used in the shader.
     * @param channel Name of the sampler variable.
     * @param texture Texture to set.
     */
    public setTexture(channel: string, texture: Nullable<ThinTexture>): void {
        this._engine.setTexture(this._samplers[channel], this._uniforms[channel], texture, channel);
    }

    /**
     * Sets an array of textures on the engine to be used in the shader.
     * @param channel Name of the variable.
     * @param textures Textures to set.
     */
    public setTextureArray(channel: string, textures: ThinTexture[]): void {
        const exName = channel + "Ex";
        if (this._samplerList.indexOf(exName + "0") === -1) {
            const initialPos = this._samplerList.indexOf(channel);
            for (let index = 1; index < textures.length; index++) {
                const currentExName = exName + (index - 1).toString();
                this._samplerList.splice(initialPos + index, 0, currentExName);
            }

            // Reset every channels
            let channelIndex = 0;
            for (const key of this._samplerList) {
                this._samplers[key] = channelIndex;
                channelIndex += 1;
            }
        }

        this._engine.setTextureArray(this._samplers[channel], this._uniforms[channel], textures, channel);
    }

    /**
     * Binds a buffer to a uniform.
     * @param buffer Buffer to bind.
     * @param name Name of the uniform variable to bind to.
     */
    public bindUniformBuffer(buffer: DataBuffer, name: string): void {
        const bufferName = this._uniformBuffersNames[name];
        if (bufferName === undefined || (Effect._BaseCache[bufferName] === buffer && this._engine._features.useUBOBindingCache)) {
            return;
        }
        Effect._BaseCache[bufferName] = buffer;
        this._engine.bindUniformBufferBase(buffer, bufferName, name);
    }

    /**
     * Forgets the buffer bound to a uniform block of the effect, so that its next binding is not skipped by the binding cache, and
     * _getBoundUniformBuffer returns undefined until a buffer is bound to the block again
     * @param name Name of the uniform block
     * @internal
     */
    public _forgetUniformBufferBinding(name: string): void {
        const bufferName = this._uniformBuffersNames[name];
        if (bufferName !== undefined) {
            Effect._BaseCache[bufferName] = undefined;
        }
    }

    /**
     * Gets the buffer last bound to a uniform block of the effect
     * @param name Name of the uniform block
     * @returns the buffer, or undefined if none has been bound since _forgetUniformBufferBinding
     * @internal
     */
    public _getBoundUniformBuffer(name: string): DataBuffer | undefined {
        const bufferName = this._uniformBuffersNames[name];
        return bufferName === undefined ? undefined : Effect._BaseCache[bufferName];
    }

    /**
     * Gets whether the linked program of the effect has a uniform block: false when the block is not active in the program, its
     * declaration being compiled out of the selected variant (WebGL2). The program is asked even for a block the effect does not
     * list, its list being binding metadata and not the blocks of the program. True when the engine cannot tell
     * @param name Name of the uniform block
     * @returns false if no buffer needs to be bound to the block for a draw
     * @internal
     */
    public _isUniformBlockActive(name: string): boolean {
        return this._pipelineContext?._isUniformBlockActive?.(name) ?? true;
    }

    /**
     * Binds block to a uniform.
     * @param blockName Name of the block to bind.
     * @param index Index to bind.
     */
    public bindUniformBlock(blockName: string, index: number): void {
        this._engine.bindUniformBlock(this._pipelineContext!, blockName, index);
    }

    /**
     * Sets an integer value on a uniform variable.
     * @param uniformName Name of the variable.
     * @param value Value to be set.
     * @returns this effect.
     */
    public setInt(uniformName: string, value: number): Effect {
        this._pipelineContext!.setInt(uniformName, value);
        return this;
    }

    /**
     * Sets an int2 value on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First int in int2.
     * @param y Second int in int2.
     * @returns this effect.
     */
    public setInt2(uniformName: string, x: number, y: number): Effect {
        this._pipelineContext!.setInt2(uniformName, x, y);
        return this;
    }

    /**
     * Sets an int3 value on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First int in int3.
     * @param y Second int in int3.
     * @param z Third int in int3.
     * @returns this effect.
     */
    public setInt3(uniformName: string, x: number, y: number, z: number): Effect {
        this._pipelineContext!.setInt3(uniformName, x, y, z);
        return this;
    }

    /**
     * Sets an int4 value on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First int in int4.
     * @param y Second int in int4.
     * @param z Third int in int4.
     * @param w Fourth int in int4.
     * @returns this effect.
     */
    public setInt4(uniformName: string, x: number, y: number, z: number, w: number): Effect {
        this._pipelineContext!.setInt4(uniformName, x, y, z, w);
        return this;
    }

    /**
     * Sets an int array on a uniform variable.
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setIntArray(uniformName: string, array: Int32Array): Effect {
        this._pipelineContext!.setIntArray(uniformName, array);
        return this;
    }

    /**
     * Sets an int array 2 on a uniform variable. (Array is specified as single array eg. [1,2,3,4] will result in [[1,2],[3,4]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setIntArray2(uniformName: string, array: Int32Array): Effect {
        this._pipelineContext!.setIntArray2(uniformName, array);
        return this;
    }

    /**
     * Sets an int array 3 on a uniform variable. (Array is specified as single array eg. [1,2,3,4,5,6] will result in [[1,2,3],[4,5,6]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setIntArray3(uniformName: string, array: Int32Array): Effect {
        this._pipelineContext!.setIntArray3(uniformName, array);
        return this;
    }

    /**
     * Sets an int array 4 on a uniform variable. (Array is specified as single array eg. [1,2,3,4,5,6,7,8] will result in [[1,2,3,4],[5,6,7,8]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setIntArray4(uniformName: string, array: Int32Array): Effect {
        this._pipelineContext!.setIntArray4(uniformName, array);
        return this;
    }

    /**
     * Sets an unsigned integer value on a uniform variable.
     * @param uniformName Name of the variable.
     * @param value Value to be set.
     * @returns this effect.
     */
    public setUInt(uniformName: string, value: number): Effect {
        this._pipelineContext!.setUInt(uniformName, value);
        return this;
    }

    /**
     * Sets an unsigned int2 value on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First unsigned int in uint2.
     * @param y Second unsigned int in uint2.
     * @returns this effect.
     */
    public setUInt2(uniformName: string, x: number, y: number): Effect {
        this._pipelineContext!.setUInt2(uniformName, x, y);
        return this;
    }

    /**
     * Sets an unsigned int3 value on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First unsigned int in uint3.
     * @param y Second unsigned int in uint3.
     * @param z Third unsigned int in uint3.
     * @returns this effect.
     */
    public setUInt3(uniformName: string, x: number, y: number, z: number): Effect {
        this._pipelineContext!.setUInt3(uniformName, x, y, z);
        return this;
    }

    /**
     * Sets an unsigned int4 value on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First unsigned int in uint4.
     * @param y Second unsigned int in uint4.
     * @param z Third unsigned int in uint4.
     * @param w Fourth unsigned int in uint4.
     * @returns this effect.
     */
    public setUInt4(uniformName: string, x: number, y: number, z: number, w: number): Effect {
        this._pipelineContext!.setUInt4(uniformName, x, y, z, w);
        return this;
    }

    /**
     * Sets an unsigned int array on a uniform variable.
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setUIntArray(uniformName: string, array: Uint32Array): Effect {
        this._pipelineContext!.setUIntArray(uniformName, array);
        return this;
    }

    /**
     * Sets an unsigned int array 2 on a uniform variable. (Array is specified as single array eg. [1,2,3,4] will result in [[1,2],[3,4]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setUIntArray2(uniformName: string, array: Uint32Array): Effect {
        this._pipelineContext!.setUIntArray2(uniformName, array);
        return this;
    }

    /**
     * Sets an unsigned int array 3 on a uniform variable. (Array is specified as single array eg. [1,2,3,4,5,6] will result in [[1,2,3],[4,5,6]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setUIntArray3(uniformName: string, array: Uint32Array): Effect {
        this._pipelineContext!.setUIntArray3(uniformName, array);
        return this;
    }

    /**
     * Sets an unsigned int array 4 on a uniform variable. (Array is specified as single array eg. [1,2,3,4,5,6,7,8] will result in [[1,2,3,4],[5,6,7,8]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setUIntArray4(uniformName: string, array: Uint32Array): Effect {
        this._pipelineContext!.setUIntArray4(uniformName, array);
        return this;
    }

    /**
     * Sets an float array on a uniform variable.
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setFloatArray(uniformName: string, array: FloatArray): Effect {
        this._pipelineContext!.setArray(uniformName, array);
        return this;
    }

    /**
     * Sets an float array 2 on a uniform variable. (Array is specified as single array eg. [1,2,3,4] will result in [[1,2],[3,4]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setFloatArray2(uniformName: string, array: FloatArray): Effect {
        this._pipelineContext!.setArray2(uniformName, array);
        return this;
    }

    /**
     * Sets an float array 3 on a uniform variable. (Array is specified as single array eg. [1,2,3,4,5,6] will result in [[1,2,3],[4,5,6]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setFloatArray3(uniformName: string, array: FloatArray): Effect {
        this._pipelineContext!.setArray3(uniformName, array);
        return this;
    }

    /**
     * Sets an float array 4 on a uniform variable. (Array is specified as single array eg. [1,2,3,4,5,6,7,8] will result in [[1,2,3,4],[5,6,7,8]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setFloatArray4(uniformName: string, array: FloatArray): Effect {
        this._pipelineContext!.setArray4(uniformName, array);
        return this;
    }

    /**
     * Sets an array on a uniform variable.
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setArray(uniformName: string, array: number[]): Effect {
        this._pipelineContext!.setArray(uniformName, array);
        return this;
    }

    /**
     * Sets an array 2 on a uniform variable. (Array is specified as single array eg. [1,2,3,4] will result in [[1,2],[3,4]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setArray2(uniformName: string, array: number[]): Effect {
        this._pipelineContext!.setArray2(uniformName, array);
        return this;
    }

    /**
     * Sets an array 3 on a uniform variable. (Array is specified as single array eg. [1,2,3,4,5,6] will result in [[1,2,3],[4,5,6]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setArray3(uniformName: string, array: number[]): Effect {
        this._pipelineContext!.setArray3(uniformName, array);
        return this;
    }

    /**
     * Sets an array 4 on a uniform variable. (Array is specified as single array eg. [1,2,3,4,5,6,7,8] will result in [[1,2,3,4],[5,6,7,8]] in the shader)
     * @param uniformName Name of the variable.
     * @param array array to be set.
     * @returns this effect.
     */
    public setArray4(uniformName: string, array: number[]): Effect {
        this._pipelineContext!.setArray4(uniformName, array);
        return this;
    }

    /**
     * Sets matrices on a uniform variable.
     * @param uniformName Name of the variable.
     * @param matrices matrices to be set.
     * @returns this effect.
     */
    public setMatrices(uniformName: string, matrices: Float32Array | Array<number>): Effect {
        this._pipelineContext!.setMatrices(uniformName, matrices as Float32Array);
        return this;
    }

    /**
     * Sets matrix on a uniform variable.
     * @param uniformName Name of the variable.
     * @param matrix matrix to be set.
     * @returns this effect.
     */
    public setMatrix(uniformName: string, matrix: IMatrixLike): Effect {
        this._pipelineContext!.setMatrix(uniformName, matrix);
        return this;
    }

    /**
     * Sets a 3x3 matrix on a uniform variable. (Specified as [1,2,3,4,5,6,7,8,9] will result in [1,2,3][4,5,6][7,8,9] matrix)
     * @param uniformName Name of the variable.
     * @param matrix matrix to be set.
     * @returns this effect.
     */
    public setMatrix3x3(uniformName: string, matrix: Float32Array | Array<number>): Effect {
        // the cast is ok because it is gl.uniformMatrix3fv() which is called at the end, and this function accepts Float32Array and Array<number>
        this._pipelineContext!.setMatrix3x3(uniformName, matrix as Float32Array);
        return this;
    }

    /**
     * Sets a 2x2 matrix on a uniform variable. (Specified as [1,2,3,4] will result in [1,2][3,4] matrix)
     * @param uniformName Name of the variable.
     * @param matrix matrix to be set.
     * @returns this effect.
     */
    public setMatrix2x2(uniformName: string, matrix: Float32Array | Array<number>): Effect {
        // the cast is ok because it is gl.uniformMatrix3fv() which is called at the end, and this function accepts Float32Array and Array<number>
        this._pipelineContext!.setMatrix2x2(uniformName, matrix as Float32Array);
        return this;
    }

    /**
     * Sets a float on a uniform variable.
     * @param uniformName Name of the variable.
     * @param value value to be set.
     * @returns this effect.
     */
    public setFloat(uniformName: string, value: number): Effect {
        this._pipelineContext!.setFloat(uniformName, value);
        return this;
    }

    /**
     * Sets a boolean on a uniform variable.
     * @param uniformName Name of the variable.
     * @param bool value to be set.
     * @returns this effect.
     */
    public setBool(uniformName: string, bool: boolean): Effect {
        this._pipelineContext!.setInt(uniformName, bool ? 1 : 0);
        return this;
    }

    /**
     * Sets a Vector2 on a uniform variable.
     * @param uniformName Name of the variable.
     * @param vector2 vector2 to be set.
     * @returns this effect.
     */
    public setVector2(uniformName: string, vector2: IVector2Like): Effect {
        this._pipelineContext!.setVector2(uniformName, vector2);
        return this;
    }

    /**
     * Sets a float2 on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First float in float2.
     * @param y Second float in float2.
     * @returns this effect.
     */
    public setFloat2(uniformName: string, x: number, y: number): Effect {
        this._pipelineContext!.setFloat2(uniformName, x, y);
        return this;
    }

    /**
     * Sets a Vector3 on a uniform variable.
     * @param uniformName Name of the variable.
     * @param vector3 Value to be set.
     * @returns this effect.
     */
    public setVector3(uniformName: string, vector3: IVector3Like): Effect {
        this._pipelineContext!.setVector3(uniformName, vector3);
        return this;
    }

    /**
     * Sets a float3 on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First float in float3.
     * @param y Second float in float3.
     * @param z Third float in float3.
     * @returns this effect.
     */
    public setFloat3(uniformName: string, x: number, y: number, z: number): Effect {
        this._pipelineContext!.setFloat3(uniformName, x, y, z);
        return this;
    }

    /**
     * Sets a Vector4 on a uniform variable.
     * @param uniformName Name of the variable.
     * @param vector4 Value to be set.
     * @returns this effect.
     */
    public setVector4(uniformName: string, vector4: IVector4Like): Effect {
        this._pipelineContext!.setVector4(uniformName, vector4);
        return this;
    }

    /**
     * Sets a Quaternion on a uniform variable.
     * @param uniformName Name of the variable.
     * @param quaternion Value to be set.
     * @returns this effect.
     */
    public setQuaternion(uniformName: string, quaternion: IQuaternionLike): Effect {
        this._pipelineContext!.setQuaternion(uniformName, quaternion);
        return this;
    }

    /**
     * Sets a float4 on a uniform variable.
     * @param uniformName Name of the variable.
     * @param x First float in float4.
     * @param y Second float in float4.
     * @param z Third float in float4.
     * @param w Fourth float in float4.
     * @returns this effect.
     */
    public setFloat4(uniformName: string, x: number, y: number, z: number, w: number): Effect {
        this._pipelineContext!.setFloat4(uniformName, x, y, z, w);
        return this;
    }

    /**
     * Sets a Color3 on a uniform variable.
     * @param uniformName Name of the variable.
     * @param color3 Value to be set.
     * @returns this effect.
     */
    public setColor3(uniformName: string, color3: IColor3Like): Effect {
        this._pipelineContext!.setColor3(uniformName, color3);
        return this;
    }

    /**
     * Sets a Color4 on a uniform variable.
     * @param uniformName Name of the variable.
     * @param color3 Value to be set.
     * @param alpha Alpha value to be set.
     * @returns this effect.
     */
    public setColor4(uniformName: string, color3: IColor3Like, alpha: number): Effect {
        this._pipelineContext!.setColor4(uniformName, color3, alpha);
        return this;
    }

    /**
     * Sets a Color4 on a uniform variable
     * @param uniformName defines the name of the variable
     * @param color4 defines the value to be set
     * @returns this effect.
     */
    public setDirectColor4(uniformName: string, color4: IColor4Like): Effect {
        this._pipelineContext!.setDirectColor4(uniformName, color4);
        return this;
    }

    /**
     * Use this wisely: It will remove the cached code from this effect
     * It is probably ok to call it if you are not using ShadowDepthWrapper or if everything is already up and running
     * DO NOT CALL IT if you want to have support for context lost recovery
     */
    public clearCodeCache() {
        this._vertexSourceCode = "";
        this._fragmentSourceCode = "";
        this._fragmentSourceCodeBeforeMigration = "";
        this._vertexSourceCodeBeforeMigration = "";
        delete this._preparedSources?.includes;
    }

    /**
     * Release all associated resources.
     * @param force specifies if the effect must be released no matter what
     **/
    public dispose(force = false) {
        if (force) {
            this._refCount = 0;
        } else {
            if (Effect.PersistentMode) {
                return;
            }
            this._refCount--;
        }

        if (this._refCount > 0 || this._isDisposed) {
            // Others are still using the effect or the effect was already disposed
            return;
        }

        if (this._onReleaseEffectsObserver) {
            this._engine.onReleaseEffectsObservable.remove(this._onReleaseEffectsObserver);
            this._onReleaseEffectsObserver = null;
        }

        // A compilation still running after the disposal must not call the callers that got the effect from the engine cache, nor its
        // validation keep anything for them (see _getFromCache): its result no longer applies
        this._cacheHits?.clear();
        this._pendingValidation = null;

        // A pipeline context shared through the WebGL2 pipeline cache is reset by the release of its last effect only
        if (this._pipelineContext && (this._pipelineContext._effectCount ?? 0) <= 1) {
            resetCachedPipeline(this._pipelineContext);
        }
        this._engine._releaseEffect(this);

        this.clearCodeCache();

        this._isShaderCodeProcessingPending = false;
        this._isDisposed = true;
    }

    /**
     * This function will add a new shader to the shader store
     * @param name the name of the shader
     * @param pixelShader optional pixel shader content
     * @param vertexShader optional vertex shader content
     * @param shaderLanguage the language the shader is written in (default: GLSL)
     */
    public static RegisterShader(name: string, pixelShader?: string, vertexShader?: string, shaderLanguage = ShaderLanguage.GLSL) {
        if (pixelShader) {
            EngineShaderStore.GetShadersStore(shaderLanguage)[`${name}PixelShader`] = pixelShader;
        }

        if (vertexShader) {
            EngineShaderStore.GetShadersStore(shaderLanguage)[`${name}VertexShader`] = vertexShader;
        }
    }

    /**
     * Store of each shader (The can be looked up using effect.key)
     */
    public static ShadersStore: { [key: string]: string } = EngineShaderStore.ShadersStore;
    /**
     * Store of each included file for a shader (The can be looked up using effect.key)
     */
    public static IncludesShadersStore: { [key: string]: string } = EngineShaderStore.IncludesShadersStore;

    /**
     * Resets the cache of effects.
     */
    public static ResetCache() {
        Effect._BaseCache = {};
    }
}
