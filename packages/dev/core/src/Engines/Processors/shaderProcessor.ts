/* eslint-disable @typescript-eslint/no-unused-vars */
import { ShaderCodeNode } from "./shaderCodeNode";
import { ShaderCodeCursor } from "./shaderCodeCursor";
import { ShaderCodeConditionNode } from "./shaderCodeConditionNode";
import { ShaderCodeTestNode } from "./shaderCodeTestNode";
import { ShaderDefineIsDefinedOperator } from "./Expressions/Operators/shaderDefineIsDefinedOperator";
import { ShaderDefineOrOperator } from "./Expressions/Operators/shaderDefineOrOperator";
import { ShaderDefineAndOperator } from "./Expressions/Operators/shaderDefineAndOperator";
import { ShaderDefineNotOperator } from "./Expressions/Operators/shaderDefineNotOperator";
import { ShaderDefineExpression } from "./Expressions/shaderDefineExpression";
import { ShaderDefineArithmeticOperator } from "./Expressions/Operators/shaderDefineArithmeticOperator";
import { type _IProcessingOptions } from "./shaderProcessingOptions";
import { ShaderLanguage } from "../../Materials/shaderLanguage";

import { type WebRequest } from "../../Misc/webRequest";
import { type LoadFileError } from "../../Misc/fileTools";
import { type IOfflineProvider } from "../../Offline/IOfflineProvider";
import { type IFileRequest } from "../../Misc/fileRequest";
import { _WarnImport } from "../../Misc/devTools";
import { _GetGlobalDefines } from "../abstractEngine.functions";
import { type AbstractEngine } from "../abstractEngine";

const RegexSe = /defined\s*?\((.+?)\)/g;
const RegexSeRevert = /defined\s*?\[(.+?)\]/g;
const RegexMacroName = /^[A-Za-z_]\w*$/;
const RegexShaderDecl = /__decl__/;
const RegexLightX = /light\{X\}.(\w*)/g;
const RegexX = /\{X\}/g;
interface IShaderIncludeMatch {
    /** The position of the directive in the shader code */
    start: number;
    /** The position after the directive */
    end: number;
    /** The include name */
    name: string;
    /** The comma separated replacements inside parentheses, if any */
    replacements?: string;
    /** The index expression inside brackets, if any */
    indices?: string;
}

const ReusableMatches: IShaderIncludeMatch[] = [];

/**
 * Finds where the name of an include directive opens, if "#include" at a position starts one.
 * @param sourceCode The shader code
 * @param directiveStart The position of "#include" in the shader code
 * @returns the position of the angle bracket that opens the name, or -1 if "#include" does not start a directive there
 */
function FindIncludeNameStart(sourceCode: string, directiveStart: number): number {
    let position = directiveStart + 8;
    if (sourceCode[position] === " " || sourceCode[position] === "\t") {
        position++;
    }
    return sourceCode[position] === "<" ? position : -1;
}

/**
 * Checks whether some shader code has an include directive, as FindShaderIncludes starts them.
 * @param sourceCode The shader code
 * @returns true if the code has an include directive
 */
function HasShaderInclude(sourceCode: string): boolean {
    for (let directiveStart = sourceCode.indexOf("#include"); directiveStart !== -1; directiveStart = sourceCode.indexOf("#include", directiveStart + 1)) {
        if (FindIncludeNameStart(sourceCode, directiveStart) !== -1) {
            return true;
        }
    }
    return false;
}

/**
 * Finds the "#include<name>(replacements)[indices]" directives of a shader. The replacements extend to the last ")"
 * of the line and the indices to the first "]". Implemented with forward-only scanning so it stays linear on any input.
 * @param sourceCode The shader code
 * @param matches The array receiving the matches
 */
function FindShaderIncludes(sourceCode: string, matches: IShaderIncludeMatch[]): void {
    const length = sourceCode.length;
    let lineEnd = -1;
    let lastParenthesisInLine = -1;
    let nextClosingAngle = -1;
    let nextClosingBracket = -1;
    let searchFrom = 0;

    while (searchFrom < length) {
        const directiveStart = sourceCode.indexOf("#include", searchFrom);
        if (directiveStart === -1) {
            return;
        }
        searchFrom = directiveStart + 1;

        let position = FindIncludeNameStart(sourceCode, directiveStart);
        if (position === -1) {
            continue;
        }
        const nameStart = position + 1;

        if (lineEnd < nameStart) {
            lineEnd = nameStart;
            lastParenthesisInLine = -1;
            while (lineEnd < length && sourceCode[lineEnd] !== "\n" && sourceCode[lineEnd] !== "\r") {
                if (sourceCode[lineEnd] === ")") {
                    lastParenthesisInLine = lineEnd;
                }
                lineEnd++;
            }
        }
        if (nextClosingAngle !== -2 && nextClosingAngle < nameStart) {
            const index = sourceCode.indexOf(">", nameStart);
            nextClosingAngle = index === -1 ? -2 : index;
        }
        if (nextClosingAngle < 0 || nextClosingAngle >= lineEnd || nextClosingAngle === nameStart) {
            continue;
        }

        const match: IShaderIncludeMatch = { start: directiveStart, end: 0, name: sourceCode.substring(nameStart, nextClosingAngle) };
        position = nextClosingAngle + 1;

        if (sourceCode[position] === "(" && lastParenthesisInLine > position) {
            match.replacements = sourceCode.substring(position + 1, lastParenthesisInLine);
            position = lastParenthesisInLine + 1;
        }

        if (sourceCode[position] === "[") {
            if (nextClosingBracket !== -2 && nextClosingBracket <= position) {
                const index = sourceCode.indexOf("]", position + 1);
                nextClosingBracket = index === -1 ? -2 : index;
            }
            if (nextClosingBracket >= 0 && nextClosingBracket < lineEnd) {
                match.indices = sourceCode.substring(position + 1, nextClosingBracket);
                position = nextClosingBracket + 1;
            }
        }

        match.end = position;
        matches.push(match);
        searchFrom = position;
    }
}

const MoveCursorRegex = /(#ifdef)|(#else)|(#elif)|(#endif)|(#ifndef)|(#if)/;

/** @internal */
export function Initialize(options: _IProcessingOptions): void {
    if (options.processor && options.processor.initializeShaders) {
        options.processor.initializeShaders(options.processingContext);
    }
}

/** @internal */
export function Process(sourceCode: string, options: _IProcessingOptions, callback: (migratedCode: string, codeBeforeMigration: string) => void, engine?: AbstractEngine) {
    if (options.processor?.preProcessShaderCode) {
        sourceCode = options.processor.preProcessShaderCode(sourceCode, options.isFragment);
    }
    ProcessIncludes(sourceCode, options, (codeWithIncludes) => {
        if (options.processCodeAfterIncludes) {
            codeWithIncludes = options.processCodeAfterIncludes(options.isFragment ? "fragment" : "vertex", codeWithIncludes, options.defines);
        }
        const migratedCode = ProcessShaderConversion(codeWithIncludes, options, engine);
        callback(migratedCode, codeWithIncludes);
    });
}

/** @internal */
export function PreProcess(sourceCode: string, options: _IProcessingOptions, callback: (migratedCode: string, codeBeforeMigration: string) => void, engine: AbstractEngine) {
    if (options.processor?.preProcessShaderCode) {
        sourceCode = options.processor.preProcessShaderCode(sourceCode, options.isFragment);
    }
    ProcessIncludes(sourceCode, options, (codeWithIncludes) => {
        if (options.processCodeAfterIncludes) {
            codeWithIncludes = options.processCodeAfterIncludes(options.isFragment ? "fragment" : "vertex", codeWithIncludes, options.defines);
        }
        const migratedCode = ApplyPreProcessing(codeWithIncludes, options, engine);
        callback(migratedCode, codeWithIncludes);
    });
}

/** @internal */
export function Finalize(vertexCode: string, fragmentCode: string, options: _IProcessingOptions): { vertexCode: string; fragmentCode: string } {
    if (!options.processor || !options.processor.finalizeShaders) {
        return { vertexCode, fragmentCode };
    }

    return options.processor.finalizeShaders(vertexCode, fragmentCode, options.processingContext);
}

function ProcessPrecision(source: string, options: _IProcessingOptions): string {
    if (options.processor?.noPrecision) {
        return source;
    }

    const shouldUseHighPrecisionShader = options.shouldUseHighPrecisionShader;

    if (source.indexOf("precision highp float") === -1) {
        if (!shouldUseHighPrecisionShader) {
            source = "precision mediump float;\n" + source;
        } else {
            source = "precision highp float;\n" + source;
        }
    } else {
        if (!shouldUseHighPrecisionShader) {
            // Moving highp to mediump
            source = source.replace("precision highp float", "precision mediump float");
        }
    }

    return source;
}

function ExtractOperation(expression: string) {
    const regex = /defined\((.+)\)/;

    const match = regex.exec(expression);

    if (match && match.length) {
        return new ShaderDefineIsDefinedOperator(match[1].trim(), expression[0] === "!");
    }

    const operators = ["==", "!=", ">=", "<=", "<", ">"];
    let operator = "";
    let indexOperator = 0;

    for (operator of operators) {
        indexOperator = expression.indexOf(operator);

        if (indexOperator > -1) {
            break;
        }
    }

    if (indexOperator === -1) {
        // a define alone: #if !X is #if !defined(X), as #if X is #if defined(X) (it used to test a define named "!X"). Only a macro name
        // is negated so: anything else after the "!" keeps its reading (#if !1 tests a define named "!1", which never exists)
        const define = expression.trim();
        const name = define.substring(1).trim();
        return define[0] === "!" && RegexMacroName.test(name) ? new ShaderDefineIsDefinedOperator(name, true) : new ShaderDefineIsDefinedOperator(expression);
    }

    const define = expression.substring(0, indexOperator).trim();
    const value = expression.substring(indexOperator + operator.length).trim();

    return new ShaderDefineArithmeticOperator(define, operator, value);
}

function BuildSubExpression(expression: string): ShaderDefineExpression {
    expression = expression.replace(RegexSe, "defined[$1]");

    const postfix = ShaderDefineExpression.infixToPostfix(expression);

    const stack: (string | ShaderDefineExpression)[] = [];

    for (const c of postfix) {
        if ((c === "!" || c === "!!") && stack.length >= 1) {
            // a group negated with "!(...)", or twice with "!!(...)"
            let v = stack[stack.length - 1];

            if (typeof v === "string") {
                v = v.replace(RegexSeRevert, "defined($1)");
            }

            const operator = new ShaderDefineNotOperator();
            operator.double = c === "!!";
            operator.operand = typeof v === "string" ? ExtractOperation(v) : v;
            // a literal alone keeps the reading it had as a condition: #if !(1), as #if !1, tests a define that never exists. Under another
            // negation it is negated by its value
            operator.literalAlone = operator.operand instanceof ShaderDefineIsDefinedOperator && !RegexMacroName.test(operator.operand.define);
            stack[stack.length - 1] = operator;
        } else if (c !== "||" && c !== "&&") {
            stack.push(c);
        } else if (stack.length >= 2) {
            let v1 = stack[stack.length - 1],
                v2 = stack[stack.length - 2];

            stack.length -= 2;

            const operator = c == "&&" ? new ShaderDefineAndOperator() : new ShaderDefineOrOperator();

            if (typeof v1 === "string") {
                v1 = v1.replace(RegexSeRevert, "defined($1)");
            }

            if (typeof v2 === "string") {
                v2 = v2.replace(RegexSeRevert, "defined($1)");
            }

            operator.leftOperand = typeof v2 === "string" ? ExtractOperation(v2) : v2;
            operator.rightOperand = typeof v1 === "string" ? ExtractOperation(v1) : v1;

            stack.push(operator);
        }
    }

    let result = stack[stack.length - 1];

    if (typeof result === "string") {
        result = result.replace(RegexSeRevert, "defined($1)");
    }

    // note: stack.length !== 1 if there was an error in the parsing

    return typeof result === "string" ? ExtractOperation(result) : result;
}

function BuildExpression(line: string, start: number): ShaderCodeTestNode {
    const node = new ShaderCodeTestNode();
    const command = line.substring(0, start);
    let expression = line.substring(start);

    expression = expression.substring(0, (expression.indexOf("//") + 1 || expression.length + 1) - 1).trim();

    if (command === "#ifdef") {
        node.testExpression = new ShaderDefineIsDefinedOperator(expression);
    } else if (command === "#ifndef") {
        node.testExpression = new ShaderDefineIsDefinedOperator(expression, true);
    } else {
        node.testExpression = BuildSubExpression(expression);
    }

    return node;
}

function MoveCursorWithinIf(cursor: ShaderCodeCursor, rootNode: ShaderCodeConditionNode, ifNode: ShaderCodeNode, preProcessorsFromCode: { [key: string]: string }) {
    let line: string;
    while (MoveCursor(cursor, ifNode, preProcessorsFromCode)) {
        line = cursor.currentLine;
        const first5 = line.substring(0, 5).toLowerCase();

        if (first5 === "#else") {
            const elseNode = new ShaderCodeNode();
            rootNode.children.push(elseNode);
            MoveCursor(cursor, elseNode, preProcessorsFromCode);
            return;
        } else if (first5 === "#elif") {
            const elifNode = BuildExpression(line, 5);

            rootNode.children.push(elifNode);
            ifNode = elifNode;
        }
    }
}

function MoveCursor(cursor: ShaderCodeCursor, rootNode: ShaderCodeNode, preProcessorsFromCode: { [key: string]: string }): boolean {
    while (cursor.canRead) {
        cursor.lineIndex++;
        const line = cursor.currentLine;
        const code = cursor.currentCode;

        if (code.indexOf("#") >= 0) {
            const matches = MoveCursorRegex.exec(code);

            if (matches && matches.length) {
                const keyword = matches[0];

                switch (keyword) {
                    case "#ifdef": {
                        const newRootNode = new ShaderCodeConditionNode();
                        rootNode.children.push(newRootNode);

                        const ifNode = BuildExpression(line, 6);
                        newRootNode.children.push(ifNode);
                        MoveCursorWithinIf(cursor, newRootNode, ifNode, preProcessorsFromCode);
                        break;
                    }
                    case "#else":
                    case "#elif":
                        return true;
                    case "#endif":
                        return false;
                    case "#ifndef": {
                        const newRootNode = new ShaderCodeConditionNode();
                        rootNode.children.push(newRootNode);

                        const ifNode = BuildExpression(line, 7);
                        newRootNode.children.push(ifNode);
                        MoveCursorWithinIf(cursor, newRootNode, ifNode, preProcessorsFromCode);
                        break;
                    }
                    case "#if": {
                        const newRootNode = new ShaderCodeConditionNode();
                        const ifNode = BuildExpression(line, 3);
                        rootNode.children.push(newRootNode);

                        newRootNode.children.push(ifNode);
                        MoveCursorWithinIf(cursor, newRootNode, ifNode, preProcessorsFromCode);
                        break;
                    }
                }
                continue;
            }
        }

        const newNode = new ShaderCodeNode();
        newNode.line = line;
        if (code !== line) {
            newNode.code = code;
        }
        newNode.goesOn = cursor.currentLineGoesOn;
        rootNode.children.push(newNode);

        // Detect additional defines
        if (code[0] === "#" && code[1] === "d") {
            const split = code.replace(";", "").split(" ");
            newNode.additionalDefineKey = split[1];

            if (split.length === 3) {
                newNode.additionalDefineValue = split[2];
            }
        }
    }
    return false;
}

function EvaluatePreProcessors(
    sourceCode: string,
    preprocessors: { [key: string]: string },
    options: _IProcessingOptions,
    preProcessorsFromCode: { [key: string]: string }
): string {
    const rootNode = new ShaderCodeNode();
    const cursor = new ShaderCodeCursor();

    cursor.lineIndex = -1;
    cursor.nestedBlockComments = options.processor?.shaderLanguage === ShaderLanguage.WGSL;
    cursor.lines = sourceCode.split("\n");

    // Decompose (We keep it in 2 steps so it is easier to maintain and perf hit is insignificant)
    MoveCursor(cursor, rootNode, preProcessorsFromCode);

    options.conditionalsEvaluated = true;

    // Recompose
    return rootNode.process(preprocessors, options, preProcessorsFromCode);
}

/**
 * Reads the name and the value of the macro that a line of the defines gives Babylon's own preprocessor, which reads every line
 * of the defines as a define, whatever it holds.
 * @param define The line of the defines
 * @returns the name of the macro and its value
 * @internal
 */
export function _ReadDefine(define: string): [string, string] {
    const split = define.replace("#define", "").replace(";", "").trim().split(" ");
    return [split[0], split.length > 1 ? split[1] : ""];
}

function PreparePreProcessors(options: _IProcessingOptions, engine?: AbstractEngine): { [key: string]: string } {
    const defines = options.defines;
    const preprocessors: { [key: string]: string } = {};

    for (const define of defines) {
        const [name, value] = _ReadDefine(define);
        preprocessors[name] = value;
    }

    if (options.processor?.shaderLanguage === ShaderLanguage.GLSL) {
        preprocessors["GL_ES"] = "true";
    }
    if (engine?.getCaps().highPrecisionShaderSupported) {
        // Resolve the GLSL capability macro before the driver's own preprocessor runs.
        preprocessors["GL_FRAGMENT_PRECISION_HIGH"] = "true";
    }
    preprocessors["__VERSION__"] = options.version;
    preprocessors[options.platformName] = "true";

    _GetGlobalDefines(preprocessors, engine?.isNDCHalfZRange, engine && options.useReverseDepthBuffer, engine?.useExactSrgbConversions);

    return preprocessors;
}

function ProcessShaderConversion(sourceCode: string, options: _IProcessingOptions, engine?: AbstractEngine): string {
    let preparedSourceCode = ProcessPrecision(sourceCode, options);

    if (!options.processor) {
        return preparedSourceCode;
    }

    // Already converted
    if (options.processor.shaderLanguage === ShaderLanguage.GLSL && preparedSourceCode.indexOf("#version 3") !== -1) {
        preparedSourceCode = preparedSourceCode.replace("#version 300 es", "");
        if (!options.processor.parseGLES3) {
            return preparedSourceCode;
        }
    }

    const defines = options.defines;

    const preprocessors = PreparePreProcessors(options, engine);

    // General pre processing
    if (options.processor.preProcessor) {
        preparedSourceCode = options.processor.preProcessor(preparedSourceCode, defines, preprocessors, options.isFragment, options.processingContext);
    }

    const preProcessorsFromCode: { [key: string]: string } = {};

    preparedSourceCode = EvaluatePreProcessors(preparedSourceCode, preprocessors, options, preProcessorsFromCode);

    // Post processing
    if (options.processor.postProcessor) {
        preparedSourceCode = options.processor.postProcessor(
            preparedSourceCode,
            defines,
            options.isFragment,
            options.processingContext,
            engine
                ? {
                      drawBuffersExtensionDisabled: engine.getCaps().drawBuffersExtension ? false : true,
                  }
                : {},
            preprocessors,
            preProcessorsFromCode
        );
    }

    // Inline functions tagged with #define inline
    if (engine?._features.needShaderCodeInlining) {
        preparedSourceCode = engine.inlineShaderCode(preparedSourceCode);
    }

    return preparedSourceCode;
}

function ApplyPreProcessing(sourceCode: string, options: _IProcessingOptions, engine: AbstractEngine): string {
    let preparedSourceCode = sourceCode;

    const defines = options.defines;

    const preprocessors = PreparePreProcessors(options, engine);

    // General pre processing
    if (options.processor?.preProcessor) {
        preparedSourceCode = options.processor.preProcessor(preparedSourceCode, defines, preprocessors, options.isFragment, options.processingContext);
    }

    const preProcessorsFromCode: { [key: string]: string } = {};

    preparedSourceCode = EvaluatePreProcessors(preparedSourceCode, preprocessors, options, preProcessorsFromCode);

    // Post processing
    if (options.processor?.postProcessor) {
        preparedSourceCode = options.processor.postProcessor(
            preparedSourceCode,
            defines,
            options.isFragment,
            options.processingContext,
            engine
                ? {
                      drawBuffersExtensionDisabled: engine.getCaps().drawBuffersExtension ? false : true,
                  }
                : {},
            preprocessors,
            preProcessorsFromCode
        );
    }

    // Inline functions tagged with #define inline
    if (engine._features.needShaderCodeInlining) {
        preparedSourceCode = engine.inlineShaderCode(preparedSourceCode);
    }

    return preparedSourceCode;
}

/** @internal */
export function ProcessIncludes(sourceCode: string, options: _IProcessingOptions, callback: (data: any) => void): void {
    ReusableMatches.length = 0;
    FindShaderIncludes(sourceCode, ReusableMatches);
    ExpandIncludes(sourceCode, ReusableMatches, [], 0, false, options, callback);
}

/**
 * Expands the include directives of a pass over some shader code, then the includes they bring in, in later passes.
 * @param sourceCode defines the shader code of the pass
 * @param matches defines the include directives of the pass that are left to expand
 * @param parts defines the code the pass expanded so far
 * @param processedUpTo defines the position in the shader code that the code expanded so far ends at
 * @param keepProcessing defines whether the includes expanded so far bring in includes
 * @param options defines the processing options
 * @param callback defines the function called with the code once every include is expanded
 */
function ExpandIncludes(
    sourceCode: string,
    matches: IShaderIncludeMatch[],
    parts: string[],
    processedUpTo: number,
    keepProcessing: boolean,
    options: _IProcessingOptions,
    callback: (data: any) => void
): void {
    const stage = options.isFragment ? "fragment" : "vertex";
    for (let matchIndex = 0; matchIndex < matches.length; matchIndex++) {
        const match = matches[matchIndex];
        let includeFile = match.name;

        // Uniform declaration
        if (includeFile.indexOf("__decl__") !== -1) {
            includeFile = includeFile.replace(RegexShaderDecl, "");
            if (options.supportsUniformBuffers) {
                includeFile = includeFile.replace("Vertex", "Ubo").replace("Fragment", "Ubo");
            }
            includeFile = includeFile + "Declaration";
        }

        // The includes recorded for this stage take precedence over the store.
        let includeContent = options.recordedIncludes?.[stage][includeFile] ?? options.includesShadersStore[includeFile];
        if (includeContent) {
            // Substitution
            if (options.includesUsed) {
                options.includesUsed[stage][includeFile] = includeContent;
            }
            if (match.replacements !== undefined) {
                const splits = match.replacements.split(",");

                for (let index = 0; index < splits.length; index += 2) {
                    const source = new RegExp(splits[index], "g");
                    const dest = splits[index + 1];

                    includeContent = includeContent.replace(source, dest);
                }
            }

            if (match.indices !== undefined) {
                const indexString = match.indices;

                if (indexString.indexOf("..") !== -1) {
                    const indexSplits = indexString.split("..");
                    const minIndex = parseInt(indexSplits[0]);
                    let maxIndex = parseInt(indexSplits[1]);
                    let sourceIncludeContent = includeContent.slice(0);
                    includeContent = "";

                    if (isNaN(maxIndex)) {
                        const parameter = indexSplits[1];
                        // The first recorded expansion of this include and parameter that is left is this one: a stage prepared again
                        // from the includes it recorded expands them in the order it first did, and one prepared from other includes
                        // still matches the expansions of each include and parameter in order. Its count takes precedence; any other is
                        // read from the index parameters themselves.
                        const recorded = options.recordedIndexParameters?.[stage];
                        const recordedIndex = recorded?.findIndex((expansion) => expansion.include === includeFile && expansion.parameter === parameter) ?? -1;
                        maxIndex = recorded && recordedIndex !== -1 ? recorded.splice(recordedIndex, 1)[0].count : options.indexParameters[parameter];
                        options.indexParametersUsed?.[stage].push({ include: includeFile, parameter, count: maxIndex });
                    }

                    for (let i = minIndex; i < maxIndex; i++) {
                        if (!options.supportsUniformBuffers) {
                            // Ubo replacement
                            sourceIncludeContent = sourceIncludeContent.replace(RegexLightX, (str: string, p1: string) => {
                                return p1 + "{X}";
                            });
                        }
                        includeContent += sourceIncludeContent.replace(RegexX, i.toString()) + "\n";
                    }
                } else {
                    if (!options.supportsUniformBuffers) {
                        // Ubo replacement
                        includeContent = includeContent.replace(RegexLightX, (str: string, p1: string) => {
                            return p1 + "{X}";
                        });
                    }
                    includeContent = includeContent.replace(RegexX, indexString);
                }
            }

            // Replace the directive with the include content
            parts.push(sourceCode.substring(processedUpTo, match.start), includeContent);
            processedUpTo = match.end;

            keepProcessing = keepProcessing || HasShaderInclude(includeContent);
        } else if (options.failOnMissingInclude) {
            throw new Error(`Shader include "${includeFile}" is not available.`);
        } else {
            const includeShaderUrl = options.shadersRepository + "ShadersInclude/" + includeFile + ".fx";
            // The pass goes on from this include once it is loaded, so that the includes expand in the same order whether or not one
            // is loaded from a file. A copy of the directives left, as another processing reuses the matches meanwhile.
            const pendingMatches = matches.slice(matchIndex);

            _FunctionContainer.loadFile(includeShaderUrl, (fileContent) => {
                options.includesShadersStore[includeFile] = fileContent as string;
                ExpandIncludes(sourceCode, pendingMatches, parts, processedUpTo, keepProcessing, options, callback);
            });
            return;
        }
    }
    ReusableMatches.length = 0;
    parts.push(sourceCode.substring(processedUpTo));

    const returnValue = parts.join("");

    if (keepProcessing) {
        ProcessIncludes(returnValue.toString(), options, callback);
    } else {
        callback(returnValue);
    }
}

/**
 * @deprecated Use direct imports from fileTools.pure instead. Kept for backwards compatibility.
 * @internal
 */
export const _FunctionContainer = {
    loadFile: (
        url: string,
        onSuccess: (data: string | ArrayBuffer, responseURL?: string) => void,
        onProgress?: (ev: ProgressEvent) => void,
        offlineProvider?: IOfflineProvider,
        useArrayBuffer?: boolean,
        onError?: (request?: WebRequest, exception?: LoadFileError) => void
    ): IFileRequest => {
        throw _WarnImport("FileTools");
    },
};
