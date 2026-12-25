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

/** @internal An expansion of an indexed include whose range ends at an index parameter. */
export interface _IIndexedIncludeExpansion {
    /** The name of the include. */
    include: string;
    /** The name of the index parameter. */
    parameter: string;
    /** The count the include was expanded with: an index parameter can give a different count each time it is read. */
    count: any;
}

/**
 * @internal The expansions of the indexed includes of each stage whose range ends at an index parameter, in the order the stage
 * expanded them. A stage expands its includes in the same order each time it is prepared from the same includes.
 */
export interface _IStageIndexParameters {
    vertex: _IIndexedIncludeExpansion[];
    fragment: _IIndexedIncludeExpansion[];
}

/** @internal The content of each include each stage expanded, by stage and include name. */
export interface _IStageIncludes {
    vertex: { [key: string]: string };
    fragment: { [key: string]: string };
}

/** @internal What the prepared sources of an effect, whose conditionals Babylon evaluated, were prepared with. */
export interface _IPreparedSources {
    /** The defines they were prepared with. */
    defines: string;
    /** The includes each stage expanded, if recorded. */
    includes?: _IStageIncludes;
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
    /** If set, the content of each include the sources expand is recorded here, by stage and include name. */
    includesUsed?: _IStageIncludes;
    /** If set, each expansion of an indexed include whose range ends at an index parameter is recorded here, by stage, in order. */
    indexParametersUsed?: _IStageIndexParameters;
    /** If set, the includes each stage expands, ahead of `includesShadersStore`. */
    recordedIncludes?: _IStageIncludes;
    /** If set, the expansions each stage takes its counts from, ahead of `indexParameters`: each expansion of an include and parameter takes the first one left for them, which it consumes. */
    recordedIndexParameters?: _IStageIndexParameters;
    /** If set, an include missing from the includes store throws instead of being loaded. */
    failOnMissingInclude?: boolean;
    /** Set once the preprocessor conditionals of a shader were evaluated with the defines, rather than left to the driver. */
    conditionalsEvaluated?: boolean;
}
