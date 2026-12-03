/* eslint-disable jsdoc/require-jsdoc */
import { type IShaderProcessor } from "./iShaderProcessor";
import { type Nullable } from "../../types";

/**
 * Function for custom code generation
 */
export type ShaderCustomProcessingFunction = (shaderType: string, code: string, defines?: string[]) => string;

/** @internal */
export interface _IShaderProcessingContext {
    // For engines that check for non float vertex buffers, this object is populated only with the vertex kinds known to be FLOAT by the engine (position, uv, ...)
    // and only if the type of the corresponding vertex buffer is an integer type. If the type is a signed integer type, the value is negated.
    vertexBufferKindToNumberOfComponents?: { [kind: string]: number };
}

/** @internal The value of each index parameter the indexed includes of a shader stage were expanded with, by stage and parameter name. */
export interface _IStageIndexParameters {
    vertex: { [key: string]: any };
    fragment: { [key: string]: any };
}

/** @internal What the prepared sources of an effect, whose conditionals Babylon evaluated, were prepared with. */
export interface _IPreparedSources {
    /** The defines they were prepared with. */
    defines: string;
    /** The includes they expanded, if recorded, by name. */
    includes?: { [key: string]: string };
    /** The index parameters each stage expanded its indexed includes with, if recorded. */
    indexParameters?: _IStageIndexParameters;
    /** The integer vertex inputs they were prepared for. */
    integerVertexInputs?: { [kind: string]: number };
}

/** @internal */
export interface _IProcessingOptions {
    defines: string[];
    indexParameters: any;
    isFragment: boolean;
    shouldUseHighPrecisionShader: boolean;
    supportsUniformBuffers: boolean;
    shadersRepository: string;
    includesShadersStore: { [key: string]: string };
    processor: Nullable<IShaderProcessor>;
    version: string;
    platformName: string;
    lookForClosingBracketForUniformBuffer?: boolean;
    processingContext: Nullable<_IShaderProcessingContext>;
    // eslint-disable-next-line @typescript-eslint/naming-convention
    isNDCHalfZRange: boolean;
    useReverseDepthBuffer: boolean;
    processCodeAfterIncludes?: ShaderCustomProcessingFunction;
    /** If set, the content of each include the sources expand is recorded here, by include name. */
    includesUsed?: { [key: string]: string };
    /** If set, the value of each index parameter the sources expand an indexed include with is recorded here, by stage and parameter name. */
    indexParametersUsed?: _IStageIndexParameters;
    /** If set, the index parameter values each stage expands its indexed includes with ahead of `indexParameters`, by stage and parameter name. */
    recordedIndexParameters?: _IStageIndexParameters;
    /** If set, an include missing from the includes store throws instead of being loaded. */
    failOnMissingInclude?: boolean;
    /** Set once the preprocessor conditionals of a shader were evaluated with the defines, rather than left to the driver. */
    conditionalsEvaluated?: boolean;
}
