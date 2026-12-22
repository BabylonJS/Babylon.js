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

/**
 * @internal The counts the indexed includes of each stage whose range ends at an index parameter were expanded with, by stage and by
 * "include:parameter", in the order the stage expanded them: an index parameter can give a different count each time it is read.
 */
export interface _IStageIndexParameters {
    vertex: { [includeAndParameter: string]: any[] };
    fragment: { [includeAndParameter: string]: any[] };
}

/** @internal What the prepared sources of an effect, whose conditionals Babylon evaluated, were prepared with. */
export interface _IPreparedSources {
    /** The defines they were prepared with. */
    defines: string;
    /** The includes they expanded, if recorded, by name. */
    includes?: { [key: string]: string };
    /** The counts each stage expanded its indexed includes with, if recorded. */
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
    /** If set, the count the sources expand each indexed include with, when an index parameter gives it, is recorded here, by stage, include and parameter. */
    indexParametersUsed?: _IStageIndexParameters;
    /** If set, the counts each stage expands its indexed includes with, ahead of `indexParameters`. Consumed as they are used, but for the last one. */
    recordedIndexParameters?: _IStageIndexParameters;
    /** If set, an include missing from the includes store throws instead of being loaded. */
    failOnMissingInclude?: boolean;
    /** Set once the preprocessor conditionals of a shader were evaluated with the defines, rather than left to the driver. */
    conditionalsEvaluated?: boolean;
}
