import { type AbstractEngine } from "core/Engines/abstractEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { ShaderStore } from "core/Engines/shaderStore";
import { WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorWGSL } from "core/Engines/WebGPU/webgpuShaderProcessorsWGSL";
import { type Effect } from "core/Materials/effect";
import { _ProcessShaderCode } from "core/Materials/effect.functions";
import { ShaderLanguage } from "core/Materials/shaderLanguage";

/** The WGSL code of an effect, as the WebGPU engine processes it, and the bindings the processing declared */
export interface IProcessedWGSL {
    vertexCode: string;
    fragmentCode: string;
    context: WebGPUShaderProcessingContext;
}

/**
 * Processes the WGSL shaders of an effect the way an effect does on a WebGPU engine (its defines, index parameters and code processing
 * functions), from the shaders registered in the shader store
 * @param effect the effect (of a material of a scene whose engine is a NullEngine faking WebGPU)
 * @param engine the engine of the effect
 * @param viewInstancing whether the device has the "view-instancing" feature
 * @returns the code and the processing context
 */
export function ProcessEffectWGSL(effect: Effect, engine: AbstractEngine, viewInstancing = false): IProcessedWGSL {
    const internals = effect as unknown as {
        _indexParameters: any;
        _processFinalCode: any;
        _processCodeAfterIncludes: any;
    };
    const processor = new WebGPUShaderProcessorWGSL();
    processor.viewInstancing = viewInstancing;
    const context = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL);
    const options = {
        defines: effect.defines.split("\n"),
        indexParameters: internals._indexParameters,
        isFragment: false,
        shouldUseHighPrecisionShader: true,
        processor,
        supportsUniformBuffers: true,
        shadersRepository: "",
        includesShadersStore: ShaderStore.IncludesShadersStoreWGSL,
        version: "200",
        platformName: "WEBGPU",
        processingContext: context,
        isNDCHalfZRange: true,
        useReverseDepthBuffer: false,
        processCodeAfterIncludes: internals._processCodeAfterIncludes,
    } as unknown as _IProcessingOptions;
    let result: { vertexCode: string; fragmentCode: string } | undefined;
    // synchronous: the shaders are in the shader store
    _ProcessShaderCode(options, effect.name, internals._processFinalCode, (vertexCode, fragmentCode) => (result = { vertexCode, fragmentCode }), ShaderLanguage.WGSL, engine);
    if (!result) {
        throw new Error(`The WGSL shaders of ${JSON.stringify(effect.name)} are not in the shader store`);
    }
    return { ...result, context };
}

/**
 * Gets the view dimension the bind group layout declares for a texture of processed WGSL shaders
 * @param processed the processed shaders
 * @param name the name of the texture
 * @returns the view dimension, or undefined if no texture of this name is bound
 */
export function TextureViewDimension(processed: IProcessedWGSL, name: string): string | undefined {
    const texture = processed.context.availableTextures[name]?.textures[0];
    if (!texture) {
        return undefined;
    }
    return processed.context.bindGroupLayoutEntries[texture.groupIndex].find((entry) => entry.binding === texture.bindingIndex)?.texture?.viewDimension;
}
