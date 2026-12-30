import { type _IProcessingOptions } from "./shaderProcessingOptions";

const DefaultAttributeKeywordName = "attribute";
const DefaultVaryingKeywordName = "varying";
// A GLSL uniform block with a layout, as in "layout(std140) uniform Name {". One that has a binding already is left as it is
const UniformBufferWithLayoutRegex = /^layout\s*\((?![^)]*\bbinding\b)[^)]*\)\s*uniform\s+\w+\s*(?:\{|$)/;

/** @internal */
export class ShaderCodeNode {
    line: string;
    children: ShaderCodeNode[] = [];
    additionalDefineKey?: string;
    additionalDefineValue?: string;
    /** What is read of the line, when it has comments: the line without them */
    code?: string;
    /** The line goes on with the next one on the same line of the source, as in a macro */
    goesOn = false;

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    isValid(preprocessors: { [key: string]: string }): boolean {
        return true;
    }

    process(preprocessors: { [key: string]: string }, options: _IProcessingOptions, preProcessorsFromCode: { [key: string]: string }): string {
        let result = "";
        if (this.line) {
            // The code is read. The line is written out as it is, comments and all, unless reading changed its code
            const code = this.code ?? this.line;
            let value = code;
            const processor = code ? options.processor : null;
            if (processor) {
                // This must be done before other replacements to avoid mistakenly changing something that was already changed.
                if (processor.lineProcessor) {
                    value = processor.lineProcessor(value, options.isFragment, options.processingContext);
                }

                const attributeKeyword = options.processor?.attributeKeywordName ?? DefaultAttributeKeywordName;
                const varyingKeyword =
                    options.isFragment && options.processor?.varyingFragmentKeywordName
                        ? options.processor?.varyingFragmentKeywordName
                        : !options.isFragment && options.processor?.varyingVertexKeywordName
                          ? options.processor?.varyingVertexKeywordName
                          : DefaultVaryingKeywordName;

                if (!options.isFragment && processor.attributeProcessor && code.startsWith(attributeKeyword)) {
                    value = processor.attributeProcessor(code, preprocessors, options.processingContext);
                } else if (processor.varyingProcessor && (processor.varyingCheck?.(code, options.isFragment) || (!processor.varyingCheck && code.startsWith(varyingKeyword)))) {
                    value = processor.varyingProcessor(code, options.isFragment, preprocessors, options.processingContext);
                } else if (processor.uniformProcessor && processor.uniformRegexp && processor.uniformRegexp.test(code)) {
                    if (!options.lookForClosingBracketForUniformBuffer) {
                        value = processor.uniformProcessor(code, options.isFragment, preprocessors, options.processingContext);
                    }
                } else if (processor.uniformBufferProcessor && processor.uniformBufferRegexp && processor.uniformBufferRegexp.test(code)) {
                    if (!options.lookForClosingBracketForUniformBuffer) {
                        value = processor.uniformBufferProcessor(code, options.isFragment, options.processingContext);
                        options.lookForClosingBracketForUniformBuffer = true;
                    }
                } else if (processor.textureProcessor && processor.textureRegexp && processor.textureRegexp.test(code)) {
                    value = processor.textureProcessor(code, options.isFragment, preprocessors, options.processingContext);
                } else if (processor.uniformBufferProcessor && !options.lookForClosingBracketForUniformBuffer && UniformBufferWithLayoutRegex.test(code)) {
                    value = processor.uniformBufferProcessor(code, options.isFragment, options.processingContext);
                    options.lookForClosingBracketForUniformBuffer = true;
                } else if ((processor.uniformProcessor || processor.uniformBufferProcessor) && code.startsWith("uniform") && !options.lookForClosingBracketForUniformBuffer) {
                    const regex = /uniform\s+(?:(?:highp)?|(?:lowp)?)\s*(\S+)\s+(\S+)\s*;/;

                    if (regex.test(code)) {
                        // uniform
                        if (processor.uniformProcessor) {
                            value = processor.uniformProcessor(code, options.isFragment, preprocessors, options.processingContext);
                        }
                    } else {
                        // Uniform buffer
                        if (processor.uniformBufferProcessor) {
                            value = processor.uniformBufferProcessor(code, options.isFragment, options.processingContext);
                            options.lookForClosingBracketForUniformBuffer = true;
                        }
                    }
                }

                if (options.lookForClosingBracketForUniformBuffer && code.indexOf("}") !== -1) {
                    options.lookForClosingBracketForUniformBuffer = false;
                    if (processor.endOfUniformBufferProcessor) {
                        value = processor.endOfUniformBufferProcessor(code, options.isFragment, options.processingContext);
                    }
                }
            }

            result += (value === code ? this.line : value) + (this.goesOn ? " " : "\n");
        }

        for (const child of this.children) {
            result += child.process(preprocessors, options, preProcessorsFromCode);
        }

        if (this.additionalDefineKey) {
            preprocessors[this.additionalDefineKey] = this.additionalDefineValue || "true";
            preProcessorsFromCode[this.additionalDefineKey] = preprocessors[this.additionalDefineKey];
        }

        return result;
    }
}
