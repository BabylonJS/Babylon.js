/** This file must only contain pure code and pure imports */

/* eslint-disable @typescript-eslint/naming-convention */
/* eslint-disable babylonjs/available */
/* eslint-disable jsdoc/require-jsdoc */
import { type Nullable } from "../../types";
import { type _IShaderProcessingContext } from "../Processors/shaderProcessingOptions";
import { type WebGPUBufferDescription, WebGPUShaderProcessingContext } from "./webgpuShaderProcessingContext";
import * as WebGPUConstants from "./webgpuConstants";
import { Logger } from "../../Misc/logger";
import { WebGPUShaderProcessor } from "./webgpuShaderProcessor";
import { RemoveComments, InjectStartingAndEndingCode } from "../../Misc/codeStringParsingTools";
import { ShaderLanguage } from "../../Materials/shaderLanguage";

import { Constants } from "../constants";

const builtInName_frag_depth = "fragmentOutputs.fragDepth";

const leftOverVarName = "uniforms";
const internalsVarName = "internals";

type UniformDescription = { name: string; type: string; length: number };

const gpuTextureViewDimensionByWebGPUTextureFunction: { [key: string]: Nullable<GPUTextureViewDimension> } = {
    texture_1d: WebGPUConstants.TextureViewDimension.E1d,
    texture_2d: WebGPUConstants.TextureViewDimension.E2d,
    texture_2d_array: WebGPUConstants.TextureViewDimension.E2dArray,
    texture_3d: WebGPUConstants.TextureViewDimension.E3d,
    texture_cube: WebGPUConstants.TextureViewDimension.Cube,
    texture_cube_array: WebGPUConstants.TextureViewDimension.CubeArray,
    texture_multisampled_2d: WebGPUConstants.TextureViewDimension.E2d,
    texture_depth_2d: WebGPUConstants.TextureViewDimension.E2d,
    texture_depth_2d_array: WebGPUConstants.TextureViewDimension.E2dArray,
    texture_depth_cube: WebGPUConstants.TextureViewDimension.Cube,
    texture_depth_cube_array: WebGPUConstants.TextureViewDimension.CubeArray,
    texture_depth_multisampled_2d: WebGPUConstants.TextureViewDimension.E2d,
    texture_storage_1d: WebGPUConstants.TextureViewDimension.E1d,
    texture_storage_2d: WebGPUConstants.TextureViewDimension.E2d,
    texture_storage_2d_array: WebGPUConstants.TextureViewDimension.E2dArray,
    texture_storage_3d: WebGPUConstants.TextureViewDimension.E3d,
    texture_external: null,
};

// Matches both numeric Adreno 5xx SKUs (e.g. "Adreno (TM) 540", "adreno-530") and sanitized
// family identifiers (e.g. Chromium's privacy-sanitized GPUAdapterInfo.architecture "adreno-5xx").
const Adreno5xxPattern = /(?:^|[^a-z0-9])adreno(?:[^a-z0-9]+|\s*\(tm\)\s*)(?:5\d{2}|5xx)(?![a-z0-9])/i;

// WebGPU guarantees at least 16 inter-stage shader variables; FragmentInputs always includes
// `@builtin(front_facing)`, which consumes 1 inter-stage slot under WebGPU pipeline validation.
const DefaultMaxInterStageShaderVariables = 16;
const BuiltInFragmentInterStageVariables = 1;

/**
 * Returns whether the given WebGPU adapter is known to suffer from stale/corrupted
 * fragment-stage reads of `vEyePosition` from uniform buffers (Qualcomm Adreno 5xx
 * Vulkan drivers, e.g. Quest 1 / Adreno 540, which reports `architecture: "adreno-5xx"`
 * with empty `description`/`device` in sanitized Chromium WebGPU or `description: "Adreno (TM) 540"`
 * in unredacted/native builds) and therefore benefits from forwarding the eye position
 * from the vertex stage via a `flat` varying.
 * @param adapterInfo the WebGPU adapter info
 * @returns true when vertex-forwarded eye position should be enabled by default
 * @internal
 */
export function ShouldUseVertexEyePosition(adapterInfo?: Partial<GPUAdapterInfo>): boolean {
    if (!adapterInfo) {
        return false;
    }
    const fields = [adapterInfo.description, adapterInfo.architecture, adapterInfo.device];
    return fields.some((value) => typeof value === "string" && Adreno5xxPattern.test(value));
}

function IsWGSLIdentChar(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function IsWGSLWhitespace(ch: string): boolean {
    return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function SkipWGSLComment(code: string, pos: number): number {
    if (code.charCodeAt(pos) !== 47) {
        return pos;
    }
    const next = code.charCodeAt(pos + 1);
    if (next === 47) {
        // Line comment `// ...`
        let i = pos + 2;
        while (i < code.length && code.charCodeAt(i) !== 10) {
            i++;
        }
        return i;
    }
    if (next === 42) {
        // WGSL supports nested `/* ... */` block comments.
        let i = pos + 2;
        let depth = 1;
        while (i < code.length && depth > 0) {
            if (code.charCodeAt(i) === 47 && code.charCodeAt(i + 1) === 42) {
                depth++;
                i += 2;
            } else if (code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47) {
                depth--;
                i += 2;
            } else {
                i++;
            }
        }
        return i;
    }
    return pos;
}

function SkipWGSLSpaceAndComments(code: string, pos: number): number {
    let i = pos;
    while (i < code.length) {
        const afterComment = SkipWGSLComment(code, i);
        if (afterComment !== i) {
            i = afterComment;
        } else if (IsWGSLWhitespace(code[i])) {
            i++;
        } else {
            break;
        }
    }
    return i;
}

function ReadWGSLIdent(code: string, pos: number): { ident: string; next: number } {
    let end = pos;
    while (end < code.length && IsWGSLIdentChar(code[end])) {
        end++;
    }
    return { ident: code.slice(pos, end), next: end };
}

function StripWGSLComments(code: string): string {
    let out = "";
    let i = 0;
    while (i < code.length) {
        const afterComment = SkipWGSLComment(code, i);
        if (afterComment !== i) {
            out += " ";
            i = afterComment;
        } else {
            out += code[i++];
        }
    }
    return out;
}

const WGSLBuiltinScalarAndVecMatTypes = /*#__PURE__*/ new Set([
    "f32",
    "i32",
    "u32",
    "f16",
    "vec2<f32>",
    "vec3<f32>",
    "vec4<f32>",
    "vec2<i32>",
    "vec3<i32>",
    "vec4<i32>",
    "vec2<u32>",
    "vec3<u32>",
    "vec4<u32>",
    "vec2<f16>",
    "vec3<f16>",
    "vec4<f16>",
    "mat2x2<f32>",
    "mat2x3<f32>",
    "mat2x4<f32>",
    "mat3x2<f32>",
    "mat3x3<f32>",
    "mat3x4<f32>",
    "mat4x2<f32>",
    "mat4x3<f32>",
    "mat4x4<f32>",
    "mat2x2<f16>",
    "mat2x3<f16>",
    "mat2x4<f16>",
    "mat3x2<f16>",
    "mat3x3<f16>",
    "mat3x4<f16>",
    "mat4x2<f16>",
    "mat4x3<f16>",
    "mat4x4<f16>",
]);

const WGSLTypeAliasMap = /*#__PURE__*/ new Map<string, string>([
    ["vec2f", "vec2<f32>"],
    ["vec3f", "vec3<f32>"],
    ["vec4f", "vec4<f32>"],
    ["vec2i", "vec2<i32>"],
    ["vec3i", "vec3<i32>"],
    ["vec4i", "vec4<i32>"],
    ["vec2u", "vec2<u32>"],
    ["vec3u", "vec3<u32>"],
    ["vec4u", "vec4<u32>"],
    ["vec2h", "vec2<f16>"],
    ["vec3h", "vec3<f16>"],
    ["vec4h", "vec4<f16>"],
    ["mat2x2f", "mat2x2<f32>"],
    ["mat2x3f", "mat2x3<f32>"],
    ["mat2x4f", "mat2x4<f32>"],
    ["mat3x2f", "mat3x2<f32>"],
    ["mat3x3f", "mat3x3<f32>"],
    ["mat3x4f", "mat3x4<f32>"],
    ["mat4x2f", "mat4x2<f32>"],
    ["mat4x3f", "mat4x3<f32>"],
    ["mat4x4f", "mat4x4<f32>"],
    ["mat2x2h", "mat2x2<f16>"],
    ["mat2x3h", "mat2x3<f16>"],
    ["mat2x4h", "mat2x4<f16>"],
    ["mat3x2h", "mat3x2<f16>"],
    ["mat3x3h", "mat3x3<f16>"],
    ["mat3x4h", "mat3x4<f16>"],
    ["mat4x2h", "mat4x2<f16>"],
    ["mat4x3h", "mat4x3<f16>"],
    ["mat4x4h", "mat4x4<f16>"],
]);

const WGSLPredeclaredBaseTypeNames = /*#__PURE__*/ new Set([
    "bool",
    "f32",
    "i32",
    "u32",
    "f16",
    "vec2",
    "vec3",
    "vec4",
    "mat2x2",
    "mat2x3",
    "mat2x4",
    "mat3x2",
    "mat3x3",
    "mat3x4",
    "mat4x2",
    "mat4x3",
    "mat4x4",
    "array",
]);

function CollectShadowedWGSLPredeclaredTypes(wgslNoComments: string): Set<string> {
    const shadowed = new Set<string>();
    const declPattern = /\b(?:alias|struct)\s+([A-Za-z_]\w*)\b/g;
    let match: RegExpExecArray | null;
    while ((match = declPattern.exec(wgslNoComments)) !== null) {
        const name = match[1];
        if (WGSLPredeclaredBaseTypeNames.has(name) || WGSLTypeAliasMap.has(name)) {
            shadowed.add(name);
        }
    }
    return shadowed;
}

type ParsedWGSLField = {
    name: string;
    rawType: string;
    attrs: string;
};

function SplitWGSLTopLevelCommas(text: string): string[] {
    const parts: string[] = [];
    let angleDepth = 0;
    let parenDepth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "<") {
            angleDepth++;
        } else if (ch === ">") {
            angleDepth--;
        } else if (ch === "(") {
            parenDepth++;
        } else if (ch === ")") {
            parenDepth--;
        } else if (ch === "," && angleDepth === 0 && parenDepth === 0) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
    }
    if (start < text.length) {
        parts.push(text.slice(start));
    }
    return parts;
}

function CanonicalizeWGSLType(rawType: string, shadowedPredeclaredTypes: ReadonlySet<string>): Nullable<string> {
    const trimmed = rawType
        .trim()
        .replace(/\s+/g, " ")
        .replace(/\s*([<>,])\s*/g, "$1");
    if (!trimmed) {
        return null;
    }

    const templateStart = trimmed.indexOf("<");
    if (templateStart === -1) {
        if (shadowedPredeclaredTypes.has(trimmed)) {
            return null;
        }
        const mappedAlias = WGSLTypeAliasMap.get(trimmed);
        return mappedAlias !== undefined ? mappedAlias : trimmed;
    }

    if (!trimmed.endsWith(">")) {
        return null;
    }
    const baseName = trimmed.slice(0, templateStart);
    if (!/^[A-Za-z_]\w*$/.test(baseName) || shadowedPredeclaredTypes.has(baseName)) {
        return null;
    }
    const inner = trimmed.slice(templateStart + 1, -1);
    const args = SplitWGSLTopLevelCommas(inner);
    if (baseName === "array") {
        if (args.length === 1) {
            const elem = CanonicalizeWGSLType(args[0], shadowedPredeclaredTypes);
            return elem ? `array<${elem}>` : null;
        }
        if (args.length === 2) {
            const elem = CanonicalizeWGSLType(args[0], shadowedPredeclaredTypes);
            if (!elem) {
                return null;
            }
            const len = args[1].trim().replace(/^(\d+)[ui]$/, "$1");
            return `array<${elem},${len}>`;
        }
        return null;
    }

    if (args.length !== 1) {
        return null;
    }
    const elem = CanonicalizeWGSLType(args[0], shadowedPredeclaredTypes);
    return elem ? `${baseName}<${elem}>` : null;
}

function ParseWGSLStructFields(wgslNoComments: string, structName: string): Nullable<ParsedWGSLField[]> {
    const pattern = new RegExp(`\\bstruct\\s+${structName}\\s*\\{([^}]*)\\}`, "g");
    const match = pattern.exec(wgslNoComments);
    if (!match || pattern.exec(wgslNoComments) !== null) {
        return null;
    }
    const fields: ParsedWGSLField[] = [];
    for (const rawEntry of SplitWGSLTopLevelCommas(match[1])) {
        const entry = rawEntry.trim();
        if (!entry) {
            continue;
        }
        const colonIdx = entry.indexOf(":");
        if (colonIdx === -1) {
            return null;
        }
        const lhs = entry.slice(0, colonIdx).trim();
        const rhs = entry.slice(colonIdx + 1).trim();
        const nameMatch = /([A-Za-z_]\w*)$/.exec(lhs);
        if (!nameMatch) {
            return null;
        }
        const name = nameMatch[1];
        const rawAttrs = lhs.slice(0, nameMatch.index).trim();
        // Normalize attribute formatting (e.g. `@align( 16 )` -> `@align(16)`) and sort attributes so order doesn't matter.
        const attrTokens: string[] = [];
        let pos = 0;
        while (pos < rawAttrs.length) {
            while (pos < rawAttrs.length && IsWGSLWhitespace(rawAttrs[pos])) {
                pos++;
            }
            if (pos >= rawAttrs.length) {
                break;
            }
            if (rawAttrs[pos] !== "@") {
                return null;
            }
            const start = pos++;
            while (pos < rawAttrs.length && IsWGSLIdentChar(rawAttrs[pos])) {
                pos++;
            }
            while (pos < rawAttrs.length && IsWGSLWhitespace(rawAttrs[pos])) {
                pos++;
            }
            if (pos < rawAttrs.length && rawAttrs[pos] === "(") {
                let depth = 1;
                pos++;
                while (pos < rawAttrs.length && depth > 0) {
                    if (rawAttrs[pos] === "(") {
                        depth++;
                    } else if (rawAttrs[pos] === ")") {
                        depth--;
                    }
                    pos++;
                }
                if (depth !== 0) {
                    return null;
                }
            }
            const normalizedAttr = rawAttrs
                .slice(start, pos)
                .replace(/\s+/g, "")
                .replace(/(\d+)[ui]\)/g, "$1)");
            // Only accept layout attributes with plain integer literals so stage-local `const` expressions cannot silently diverge.
            if (!/^@(?:align|size)\(\d+\)$/.test(normalizedAttr)) {
                return null;
            }
            attrTokens.push(normalizedAttr);
        }
        attrTokens.sort();
        fields.push({
            name,
            rawType: rhs,
            attrs: attrTokens.join(" "),
        });
    }
    return fields;
}

function ParseUniformBinding(wgslNoComments: string, varName: string): Nullable<{ group: string; binding: string; structName: string }> {
    const pattern = new RegExp(`((?:@(?:group|binding)\\s*\\(\\s*\\d+[ui]?\\s*\\)\\s*){2})var\\s*<\\s*uniform\\s*>\\s*${varName}\\s*:\\s*([A-Za-z_]\\w*)\\s*;`, "g");
    const match = pattern.exec(wgslNoComments);
    if (!match || pattern.exec(wgslNoComments) !== null) {
        return null;
    }
    const attrs = match[1];
    const groupMatch = /@group\s*\(\s*(\d+)[ui]?\s*\)/.exec(attrs);
    const bindingMatch = /@binding\s*\(\s*(\d+)[ui]?\s*\)/.exec(attrs);
    if (!groupMatch || !bindingMatch) {
        return null;
    }
    return {
        group: groupMatch[1],
        binding: bindingMatch[1],
        structName: match[2],
    };
}

function WGSLTypesHaveMatchingLayout(
    vertexScan: string,
    fragmentScan: string,
    vShadowed: ReadonlySet<string>,
    fShadowed: ReadonlySet<string>,
    vType: string,
    fType: string,
    active: Set<string>,
    verified: Set<string>
): boolean {
    if (vType !== fType) {
        // Two differently named structs could only be compared if both are struct types,
        // but for array elements / nested structs we still validate identical layout.
        if (vType.startsWith("array<") && vType.endsWith(">") && fType.startsWith("array<") && fType.endsWith(">")) {
            const vArgs = SplitWGSLTopLevelCommas(vType.slice(6, -1));
            const fArgs = SplitWGSLTopLevelCommas(fType.slice(6, -1));
            if (vArgs.length !== fArgs.length) {
                return false;
            }
            if (vArgs.length === 2 && vArgs[1] !== fArgs[1]) {
                return false;
            }
            if (vArgs.length === 2 && !/^\d+$/.test(vArgs[1])) {
                return false;
            }
            return WGSLTypesHaveMatchingLayout(vertexScan, fragmentScan, vShadowed, fShadowed, vArgs[0], fArgs[0], active, verified);
        }
        if (WGSLBuiltinScalarAndVecMatTypes.has(vType) || WGSLBuiltinScalarAndVecMatTypes.has(fType)) {
            return false;
        }
        if (!/^[A-Za-z_]\w*$/.test(vType) || !/^[A-Za-z_]\w*$/.test(fType)) {
            return false;
        }
        return WGSLStructsHaveMatchingFullLayout(vertexScan, fragmentScan, vShadowed, fShadowed, vType, fType, active, verified);
    }

    if (WGSLBuiltinScalarAndVecMatTypes.has(vType)) {
        return true;
    }
    if (vType.startsWith("array<") && vType.endsWith(">")) {
        const args = SplitWGSLTopLevelCommas(vType.slice(6, -1));
        if (args.length === 2 && !/^\d+$/.test(args[1])) {
            return false;
        }
        return WGSLTypesHaveMatchingLayout(vertexScan, fragmentScan, vShadowed, fShadowed, args[0], args[0], active, verified);
    }
    if (/^[A-Za-z_]\w*$/.test(vType)) {
        return WGSLStructsHaveMatchingFullLayout(vertexScan, fragmentScan, vShadowed, fShadowed, vType, fType, active, verified);
    }
    return false;
}

function WGSLStructsHaveMatchingFullLayout(
    vertexScan: string,
    fragmentScan: string,
    vShadowed: ReadonlySet<string>,
    fShadowed: ReadonlySet<string>,
    vStruct: string,
    fStruct: string,
    active: Set<string>,
    verified: Set<string>
): boolean {
    const key = `${vStruct}:${fStruct}`;
    if (verified.has(key)) {
        return true;
    }
    if (active.has(key)) {
        return false;
    }
    const vFields = ParseWGSLStructFields(vertexScan, vStruct);
    const fFields = ParseWGSLStructFields(fragmentScan, fStruct);
    if (!vFields || !fFields || vFields.length !== fFields.length) {
        return false;
    }
    active.add(key);
    try {
        for (let i = 0; i < vFields.length; i++) {
            if (vFields[i].attrs !== fFields[i].attrs) {
                return false;
            }
            const vFieldType = CanonicalizeWGSLType(vFields[i].rawType, vShadowed);
            const fFieldType = CanonicalizeWGSLType(fFields[i].rawType, fShadowed);
            if (!vFieldType || !fFieldType) {
                return false;
            }
            if (!WGSLTypesHaveMatchingLayout(vertexScan, fragmentScan, vShadowed, fShadowed, vFieldType, fFieldType, active, verified)) {
                return false;
            }
        }
    } finally {
        active.delete(key);
    }
    verified.add(key);
    return true;
}

/**
 * Verifies that both vertex and fragment shaders bind `var<uniform> <varName>` at the same
 * `@group/@binding` with identical struct memory layout up through every requested `vec4<f32>`
 * member (same field indices, preceding member types, `@align`/`@size` attributes, and nested
 * struct definitions).
 * @param vertexScan comment-stripped vertex WGSL source
 * @param fragmentScan comment-stripped fragment WGSL source
 * @param varName uniform variable name (e.g. "scene" or "uniforms")
 * @param memberNames required `vec4<f32>` struct member names
 * @returns true when both stages share an identical layout through all requested members
 */
function HasMatchingUniformVec4Layout(vertexScan: string, fragmentScan: string, varName: string, memberNames: string[]): boolean {
    const vBind = ParseUniformBinding(vertexScan, varName);
    const fBind = ParseUniformBinding(fragmentScan, varName);
    if (!vBind || !fBind || vBind.group !== fBind.group || vBind.binding !== fBind.binding) {
        return false;
    }
    const vShadowed = CollectShadowedWGSLPredeclaredTypes(vertexScan);
    const fShadowed = CollectShadowedWGSLPredeclaredTypes(fragmentScan);
    // Reject if the injected varying types (`vec4<f32>` / `f32`) or the uniform struct name itself shadow a predeclared type.
    if (vShadowed.has("vec4") || vShadowed.has("f32") || fShadowed.has("vec4") || fShadowed.has("f32") || vShadowed.has(vBind.structName) || fShadowed.has(fBind.structName)) {
        return false;
    }
    const vFields = ParseWGSLStructFields(vertexScan, vBind.structName);
    const fFields = ParseWGSLStructFields(fragmentScan, fBind.structName);
    if (!vFields || !fFields) {
        return false;
    }

    let maxRequiredIndex = -1;
    for (const memberName of memberNames) {
        const vIdx = vFields.findIndex((f) => f.name === memberName);
        const fIdx = fFields.findIndex((f) => f.name === memberName);
        if (vIdx === -1 || fIdx === -1 || vIdx !== fIdx) {
            return false;
        }
        const vMemberType = CanonicalizeWGSLType(vFields[vIdx].rawType, vShadowed);
        const fMemberType = CanonicalizeWGSLType(fFields[fIdx].rawType, fShadowed);
        if (vMemberType !== "vec4<f32>" || fMemberType !== "vec4<f32>") {
            return false;
        }
        if (vIdx > maxRequiredIndex) {
            maxRequiredIndex = vIdx;
        }
    }

    const active = new Set<string>();
    const verified = new Set<string>();
    for (let i = 0; i <= maxRequiredIndex; i++) {
        if (vFields[i].attrs !== fFields[i].attrs) {
            return false;
        }
        const vFieldType = CanonicalizeWGSLType(vFields[i].rawType, vShadowed);
        const fFieldType = CanonicalizeWGSLType(fFields[i].rawType, fShadowed);
        if (!vFieldType || !fFieldType) {
            return false;
        }
        if (!WGSLTypesHaveMatchingLayout(vertexScan, fragmentScan, vShadowed, fShadowed, vFieldType, fFieldType, active, verified)) {
            return false;
        }
    }
    return true;
}

function HasLocalOrParamShadow(wgslNoComments: string, varName: string): boolean {
    if (new RegExp(`\\b(?:let|var|const|override|fn|alias|struct)\\s+${varName}\\b`).test(wgslNoComments)) {
        return true;
    }
    if (new RegExp(`\\bvar\\s*<\\s*(?:function|private)\\s*>\\s*${varName}\\b`).test(wgslNoComments)) {
        return true;
    }
    const fnParamPattern = /\bfn\s+[A-Za-z_]\w*\s*\(([^)]*)\)/g;
    const paramNamePattern = new RegExp(`(?:^|,)\\s*(?:@[A-Za-z_][^(,]*\\([^)]*\\)\\s*)*${varName}\\s*:`);
    let match: RegExpExecArray | null;
    while ((match = fnParamPattern.exec(wgslNoComments)) !== null) {
        if (paramNamePattern.test(match[1])) {
            return true;
        }
    }
    return false;
}

function ExtractVertexMainBody(wgslNoComments: string): Nullable<string> {
    const mainMatch = /\bfn\s+main\s*\(/.exec(wgslNoComments);
    if (!mainMatch) {
        return null;
    }
    const openBrace = wgslNoComments.indexOf("{", mainMatch.index);
    if (openBrace === -1) {
        return null;
    }
    let depth = 1;
    let i = openBrace + 1;
    while (i < wgslNoComments.length && depth > 0) {
        const ch = wgslNoComments[i];
        if (ch === "{") {
            depth++;
        } else if (ch === "}") {
            depth--;
        }
        i++;
    }
    if (depth !== 0) {
        return null;
    }
    return wgslNoComments.slice(openBrace + 1, i - 1);
}

function VertexMainHasReturn(wgslNoComments: string): boolean {
    const body = ExtractVertexMainBody(wgslNoComments);
    return body === null || /\breturn\b/.test(body);
}

function MatchStandaloneMemberChain(code: string, start: number, varName: string, memberName: string): number {
    const first = ReadWGSLIdent(code, start);
    if (first.ident !== varName) {
        return -1;
    }
    let j = SkipWGSLSpaceAndComments(code, first.next);
    if (j >= code.length || code[j] !== ".") {
        return -1;
    }
    j = SkipWGSLSpaceAndComments(code, j + 1);
    const second = ReadWGSLIdent(code, j);
    if (second.ident !== memberName) {
        return -1;
    }
    return second.next;
}

function HasStandaloneMemberReadOutsideComments(code: string, varName: string, memberName: string): boolean {
    let i = 0;
    let prevSignificantChar = "";

    while (i < code.length) {
        const afterComment = SkipWGSLComment(code, i);
        if (afterComment !== i) {
            i = afterComment;
            continue;
        }
        const ch = code[i];
        if (IsWGSLWhitespace(ch)) {
            i++;
            continue;
        }
        if (IsWGSLIdentChar(ch)) {
            const { ident, next } = ReadWGSLIdent(code, i);
            if (ident === varName && prevSignificantChar !== ".") {
                if (MatchStandaloneMemberChain(code, i, varName, memberName) !== -1) {
                    return true;
                }
            }
            i = next;
            prevSignificantChar = ident[ident.length - 1];
            continue;
        }
        prevSignificantChar = ch;
        i++;
    }
    return false;
}

/**
 * Replaces standalone value reads of `<varName>.<memberName>` outside comments, skipping:
 * - member accesses on another receiver (e.g. `state.<varName>.<memberName>` or `state . <varName>.<memberName>`)
 * - address-of expressions (`&<varName>.<memberName>`, `& <varName> . <memberName>`, `&(<varName>.<memberName>)`),
 *   while still rewriting value reads after logical AND (`a && <varName>.<memberName>.x > 0.0`).
 * When `requiredSwizzle` is provided, only matches `<varName>.<memberName>.<requiredSwizzle>` and
 * replaces the full swizzled expression.
 * @param code WGSL source
 * @param varName root uniform binding identifier
 * @param memberName member identifier to rewrite
 * @param replacement replacement expression
 * @param requiredSwizzle optional exact swizzle suffix required after `<varName>.<memberName>` (e.g. "w")
 * @returns updated WGSL source and whether any standalone value read was matched
 */
function ReplaceStandaloneMemberReadOutsideComments(
    code: string,
    varName: string,
    memberName: string,
    replacement: string,
    requiredSwizzle?: string
): { code: string; replaced: boolean } {
    let out = "";
    let copyFrom = 0;
    let i = 0;
    let prevSignificantChar = "";
    let afterUnaryAmp = false;
    let replaced = false;

    while (i < code.length) {
        const afterComment = SkipWGSLComment(code, i);
        if (afterComment !== i) {
            i = afterComment;
            continue;
        }

        const ch = code[i];
        if (IsWGSLWhitespace(ch)) {
            i++;
            continue;
        }

        if (ch === "&") {
            if (code[i + 1] === "&" || code[i + 1] === "=") {
                afterUnaryAmp = false;
                prevSignificantChar = code[i + 1];
                i += 2;
                continue;
            }
            afterUnaryAmp = true;
            prevSignificantChar = "&";
            i++;
            continue;
        }

        if (ch === "(") {
            // Preserve `afterUnaryAmp` across grouping parens such as `&(scene.vEyePosition)`.
            prevSignificantChar = "(";
            i++;
            continue;
        }

        if (IsWGSLIdentChar(ch)) {
            const identStart = i;
            const { ident, next } = ReadWGSLIdent(code, i);
            i = next;
            const isAddressOf = afterUnaryAmp;
            afterUnaryAmp = false;

            if (ident === varName && prevSignificantChar !== "." && !isAddressOf) {
                const afterMember = MatchStandaloneMemberChain(code, identStart, varName, memberName);
                if (afterMember !== -1) {
                    let matchEnd = afterMember;
                    let matched = true;
                    if (requiredSwizzle !== undefined) {
                        const dotPos = SkipWGSLSpaceAndComments(code, afterMember);
                        if (dotPos < code.length && code[dotPos] === ".") {
                            const swizzleStart = SkipWGSLSpaceAndComments(code, dotPos + 1);
                            const swizzleToken = ReadWGSLIdent(code, swizzleStart);
                            if (swizzleToken.ident === requiredSwizzle) {
                                matchEnd = swizzleToken.next;
                            } else {
                                matched = false;
                            }
                        } else {
                            matched = false;
                        }
                    }
                    if (matched) {
                        out += code.slice(copyFrom, identStart) + replacement;
                        copyFrom = matchEnd;
                        i = matchEnd;
                        prevSignificantChar = code[matchEnd - 1];
                        replaced = true;
                        continue;
                    }
                }
            }

            prevSignificantChar = ident[ident.length - 1];
            continue;
        }

        afterUnaryAmp = false;
        prevSignificantChar = ch;
        i++;
    }

    if (!replaced) {
        return { code, replaced: false };
    }
    out += code.slice(copyFrom);
    return { code: out, replaced: true };
}

function IsXyzOnlySwizzle(swizzle: string): boolean {
    return swizzle.length > 1 && /^\.[xyzrgb]{1,4}$/.test(swizzle);
}

function MatchOptionalSwizzle(code: string, pos: number): { swizzle: string; next: number } {
    const dotPos = SkipWGSLSpaceAndComments(code, pos);
    if (dotPos < code.length && code[dotPos] === ".") {
        const swizzleStart = SkipWGSLSpaceAndComments(code, dotPos + 1);
        const token = ReadWGSLIdent(code, swizzleStart);
        if (token.ident.length > 0 && /^(?:[xyzw]{1,4}|[rgba]{1,4})$/.test(token.ident)) {
            return { swizzle: `.${token.ident}`, next: token.next };
        }
    }
    return { swizzle: "", next: pos };
}

/**
 * Replaces standalone multiview eye-selection expressions outside comments:
 *   - `select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)`
 *   - `select(scene.vEyePositionL, scene.vEyePositionR, 0u != fragmentInputs.vEyeLayer)`
 *   - `select(scene.vEyePositionR, scene.vEyePositionL, fragmentInputs.vEyeLayer == 0u)`
 *   - `select(scene.vEyePositionR, scene.vEyePositionL, 0u == fragmentInputs.vEyeLayer)`
 * (also supporting `0` in place of `0u`, optional parens around the condition, and identical
 * component swizzles on both eye arguments such as `select(scene.vEyePositionL.xyz, scene.vEyePositionR.xyz, ...)`).
 * @param code WGSL fragment shader source
 * @param replacement replacement expression (e.g. `fragmentInputs.vEyePositionVertex_`)
 * @returns updated WGSL source, whether any multiview select was replaced, and whether every replaced
 * select only accesses `.x`/`.y`/`.z` components (never `.w`/`.a` or full `vec4`)
 */
function ReplaceMultiviewEyeSelectOutsideComments(code: string, replacement: string): { code: string; replaced: boolean; onlyXyzSwizzle: boolean } {
    let out = "";
    let copyFrom = 0;
    let i = 0;
    let prevSignificantChar = "";
    let replaced = false;
    let onlyXyzSwizzle = true;

    while (i < code.length) {
        const afterComment = SkipWGSLComment(code, i);
        if (afterComment !== i) {
            i = afterComment;
            continue;
        }

        const ch = code[i];
        if (IsWGSLWhitespace(ch)) {
            i++;
            continue;
        }

        if (IsWGSLIdentChar(ch)) {
            const identStart = i;
            const { ident, next } = ReadWGSLIdent(code, i);
            i = next;

            if (ident === "select" && prevSignificantChar !== ".") {
                const openParen = SkipWGSLSpaceAndComments(code, i);
                if (openParen < code.length && code[openParen] === "(") {
                    const arg0Start = SkipWGSLSpaceAndComments(code, openParen + 1);
                    let arg0End = MatchStandaloneMemberChain(code, arg0Start, "scene", "vEyePositionL");
                    let leftFirst = true;
                    if (arg0End === -1) {
                        arg0End = MatchStandaloneMemberChain(code, arg0Start, "scene", "vEyePositionR");
                        leftFirst = false;
                    }
                    if (arg0End !== -1) {
                        const swizzle0 = MatchOptionalSwizzle(code, arg0End);
                        const comma1 = SkipWGSLSpaceAndComments(code, swizzle0.next);
                        if (comma1 < code.length && code[comma1] === ",") {
                            const arg1Start = SkipWGSLSpaceAndComments(code, comma1 + 1);
                            const arg1End = MatchStandaloneMemberChain(code, arg1Start, "scene", leftFirst ? "vEyePositionR" : "vEyePositionL");
                            if (arg1End !== -1) {
                                const swizzle1 = MatchOptionalSwizzle(code, arg1End);
                                const comma2 = SkipWGSLSpaceAndComments(code, swizzle1.next);
                                if (swizzle0.swizzle === swizzle1.swizzle && comma2 < code.length && code[comma2] === ",") {
                                    let condPos = SkipWGSLSpaceAndComments(code, comma2 + 1);
                                    let condParens = 0;
                                    while (condPos < code.length && code[condPos] === "(") {
                                        condParens++;
                                        condPos = SkipWGSLSpaceAndComments(code, condPos + 1);
                                    }

                                    const expectedOp = leftFirst ? "!=" : "==";
                                    let afterCond = -1;

                                    // Form A: `fragmentInputs.vEyeLayer (!=|==) (0u|0)`
                                    const afterLayer = MatchStandaloneMemberChain(code, condPos, "fragmentInputs", "vEyeLayer");
                                    if (afterLayer !== -1) {
                                        const opPos = SkipWGSLSpaceAndComments(code, afterLayer);
                                        if (code.slice(opPos, opPos + 2) === expectedOp) {
                                            const zeroStart = SkipWGSLSpaceAndComments(code, opPos + 2);
                                            const zeroTok = ReadWGSLIdent(code, zeroStart);
                                            if (zeroTok.ident === "0u" || zeroTok.ident === "0") {
                                                afterCond = zeroTok.next;
                                            }
                                        }
                                    } else {
                                        // Form B: `(0u|0) (!=|==) fragmentInputs.vEyeLayer`
                                        const zeroTok = ReadWGSLIdent(code, condPos);
                                        if (zeroTok.ident === "0u" || zeroTok.ident === "0") {
                                            const opPos = SkipWGSLSpaceAndComments(code, zeroTok.next);
                                            if (code.slice(opPos, opPos + 2) === expectedOp) {
                                                const layerStart = SkipWGSLSpaceAndComments(code, opPos + 2);
                                                const layerEnd = MatchStandaloneMemberChain(code, layerStart, "fragmentInputs", "vEyeLayer");
                                                if (layerEnd !== -1) {
                                                    afterCond = layerEnd;
                                                }
                                            }
                                        }
                                    }

                                    if (afterCond !== -1) {
                                        let closePos = SkipWGSLSpaceAndComments(code, afterCond);
                                        let parensValid = true;
                                        while (condParens > 0) {
                                            if (closePos >= code.length || code[closePos] !== ")") {
                                                parensValid = false;
                                                break;
                                            }
                                            condParens--;
                                            closePos = SkipWGSLSpaceAndComments(code, closePos + 1);
                                        }
                                        if (parensValid && closePos < code.length && code[closePos] === ")") {
                                            const matchEnd = closePos + 1;
                                            if (swizzle0.swizzle) {
                                                if (!IsXyzOnlySwizzle(swizzle0.swizzle)) {
                                                    onlyXyzSwizzle = false;
                                                }
                                            } else {
                                                const trailingSwizzle = MatchOptionalSwizzle(code, matchEnd);
                                                if (!IsXyzOnlySwizzle(trailingSwizzle.swizzle)) {
                                                    onlyXyzSwizzle = false;
                                                }
                                            }
                                            out += code.slice(copyFrom, identStart) + replacement + swizzle0.swizzle;
                                            copyFrom = matchEnd;
                                            i = matchEnd;
                                            prevSignificantChar = swizzle0.swizzle ? swizzle0.swizzle[swizzle0.swizzle.length - 1] : replacement[replacement.length - 1];
                                            replaced = true;
                                            continue;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            prevSignificantChar = ident[ident.length - 1];
            continue;
        }

        prevSignificantChar = ch;
        i++;
    }

    if (!replaced) {
        return { code, replaced: false, onlyXyzSwizzle: false };
    }
    out += code.slice(copyFrom);
    return { code: out, replaced: true, onlyXyzSwizzle };
}

/** @internal */
export class WebGPUShaderProcessorWGSL extends WebGPUShaderProcessor {
    protected _attributesInputWGSL: string[];
    protected _attributesWGSL: string[];
    protected _attributesConversionCodeWGSL: string[];
    protected _hasNonFloatAttribute: boolean;
    protected _varyingsWGSL: string[];
    protected _varyingNamesWGSL: string[];
    protected _stridedUniformArrays: string[];
    private _namedUniformBuffers: Map<string, UniformDescription[]>;
    private _uniformBufferByName: Map<string, string>;

    public override shaderLanguage = ShaderLanguage.WGSL;
    public uniformRegexp = /uniform(?:\s*<\s*(\w+)\s*>)?\s+(\w+)\s*:\s*(.+)\s*;/;
    public textureRegexp = /var\s+(\w+)\s*:\s*((array<\s*)?(texture_\w+)\s*(<\s*(.+)\s*>)?\s*(,\s*\w+\s*>\s*)?);/;
    public noPrecision = true;
    public pureMode = false;
    /**
     * Whether the device has the "view-instancing" feature (a render pass drawing several views at once, one per layer of its attachments).
     * A vertex shader reading the view it renders (vertexInputs.viewIndex) then enables the WGSL extension that declares the view_index
     * built-in. An implementation providing the built-in without the extension (and the feature) gets the built-in alone.
     */
    public viewInstancing = false;
    /**
     * When true, forwards `scene.vEyePosition` (and `uniforms.vEyePosition`) from the vertex shader
     * to the fragment shader via `@interpolate(flat)` varyings to work around Vulkan drivers (e.g.
     * Qualcomm Adreno 5xx) that can return corrupted/stale eye-position UBO values in fragment stages.
     */
    public useVertexEyePosition = false;
    /**
     * Maximum number of inter-stage shader variables supported by the active WebGPU device.
     * Used to ensure injected flat varyings never exceed the device's inter-stage budget.
     */
    public maxInterStageShaderVariables = DefaultMaxInterStageShaderVariables;

    protected _getArraySize(name: string, uniformType: string, preProcessors: { [key: string]: string }): [string, string, number] {
        let length = 0;

        const endArray = uniformType.lastIndexOf(">");
        if (uniformType.indexOf("array") >= 0 && endArray > 0) {
            let startArray = endArray;
            while (startArray > 0 && uniformType.charAt(startArray) !== " " && uniformType.charAt(startArray) !== ",") {
                startArray--;
            }
            const lengthInString = uniformType.substring(startArray + 1, endArray);
            length = +lengthInString;
            if (isNaN(length)) {
                length = +preProcessors[lengthInString.trim()];
            }
            while (startArray > 0 && (uniformType.charAt(startArray) === " " || uniformType.charAt(startArray) === ",")) {
                startArray--;
            }
            uniformType = uniformType.substring(uniformType.indexOf("<") + 1, startArray + 1);
        }

        return [name, uniformType, length];
    }

    public initializeShaders(processingContext: Nullable<_IShaderProcessingContext>): void {
        this._webgpuProcessingContext = processingContext as WebGPUShaderProcessingContext;

        this._attributesInputWGSL = [];
        this._attributesWGSL = [];
        this._attributesConversionCodeWGSL = [];
        this._hasNonFloatAttribute = false;
        this._varyingsWGSL = [];
        this._varyingNamesWGSL = [];
        this._stridedUniformArrays = [];
        this._namedUniformBuffers = new Map();
        this._uniformBufferByName = new Map();
    }

    public preProcessShaderCode(code: string): string {
        // Same check as in webgpuShaderProcessorsGLSL to avoid same ubDelcaration to be injected twice.
        const ubDeclaration = this.pureMode
            ? ""
            : `struct ${WebGPUShaderProcessor.InternalsUBOName} {\n  yFactor_: f32,\n  textureOutputHeight_: f32,\n};\nvar<uniform> ${internalsVarName} : ${WebGPUShaderProcessor.InternalsUBOName};\n`;
        const alreadyInjected = code.indexOf(ubDeclaration) !== -1;
        return alreadyInjected ? code : ubDeclaration + RemoveComments(code);
    }

    public varyingCheck(varying: string): boolean {
        const regex = /(flat|linear|perspective)?\s*(center|centroid|sample)?\s*\bvarying\b/;

        return regex.test(varying);
    }

    public varyingProcessor(varying: string, isFragment: boolean, preProcessors: { [key: string]: string }) {
        const varyingRegex = /\s*(flat|linear|perspective)?\s*(center|centroid|sample)?\s*varying\s+(?:(?:highp)?|(?:lowp)?)\s*(\S+)\s*:\s*(.+)\s*;/gm;
        const match = varyingRegex.exec(varying);
        if (match !== null) {
            const interpolationType = match[1] ?? "perspective";
            const interpolationSampling = match[2] ?? "center";
            const varyingType = match[4];
            const name = match[3];
            const interpolation = interpolationType === "flat" ? `@interpolate(${interpolationType})` : `@interpolate(${interpolationType}, ${interpolationSampling})`;
            let location: number;
            if (isFragment) {
                location = this._webgpuProcessingContext.availableVaryings[name];
                if (location === undefined) {
                    Logger.Warn(`Invalid fragment shader: The varying named "${name}" is not declared in the vertex shader! This declaration will be ignored.`);
                }
            } else {
                location = this._webgpuProcessingContext.getVaryingNextLocation(varyingType, this._getArraySize(name, varyingType, preProcessors)[2]);
                this._webgpuProcessingContext.availableVaryings[name] = location;
                this._varyingsWGSL.push(`  @location(${location}) ${interpolation} ${name} : ${varyingType},`);
                this._varyingNamesWGSL.push(name);
            }

            varying = "";
        }
        return varying;
    }

    public attributeProcessor(attribute: string, preProcessors: { [key: string]: string }) {
        const attribRegex = /\s*attribute\s+(\S+)\s*:\s*(.+)\s*;/gm;
        const match = attribRegex.exec(attribute);
        if (match !== null) {
            const attributeType = match[2];
            const name = match[1];
            const location = this._webgpuProcessingContext.getAttributeNextLocation(attributeType, this._getArraySize(name, attributeType, preProcessors)[2]);

            this._webgpuProcessingContext.availableAttributes[name] = location;
            this._webgpuProcessingContext.orderedAttributes[location] = name;

            const numComponents = this._webgpuProcessingContext.vertexBufferKindToNumberOfComponents[name];
            if (numComponents !== undefined) {
                // Special case for an int/ivecX vertex buffer that is used as a float/vecX attribute in the shader.
                const newType =
                    numComponents < 0 ? (numComponents === -1 ? "i32" : "vec" + -numComponents + "<i32>") : numComponents === 1 ? "u32" : "vec" + numComponents + "<u32>";
                const newName = `_int_${name}_`;

                this._attributesInputWGSL.push(`@location(${location}) ${newName} : ${newType},`);
                this._attributesWGSL.push(`${name} : ${attributeType},`);
                this._attributesConversionCodeWGSL.push(`vertexInputs.${name} = ${attributeType}(vertexInputs_.${newName});`);
                this._hasNonFloatAttribute = true;
            } else {
                this._attributesInputWGSL.push(`@location(${location}) ${name} : ${attributeType},`);
                this._attributesWGSL.push(`${name} : ${attributeType},`);
                this._attributesConversionCodeWGSL.push(`vertexInputs.${name} = vertexInputs_.${name};`);
            }
            attribute = "";
        }
        return attribute;
    }

    public uniformProcessor(uniform: string, isFragment: boolean, preProcessors: { [key: string]: string }): string {
        const match = this.uniformRegexp.exec(uniform);
        if (match !== null) {
            const bufferName = match[1] === "Material" && "DISABLE_MATERIAL_UNIFORM_BUFFER" in preProcessors ? undefined : match[1];
            const name = match[2];
            const uniformType = match[3];
            const previousBuffer = this._uniformBufferByName.get(name);
            const targetBuffer = bufferName || WebGPUShaderProcessor.LeftOvertUBOName;
            if (previousBuffer !== undefined && previousBuffer !== targetBuffer) {
                throw new Error(`Uniform ${name} is declared in both ${previousBuffer} and ${targetBuffer}.`);
            }
            this._uniformBufferByName.set(name, targetBuffer);

            if (bufferName) {
                if (bufferName === WebGPUShaderProcessor.LeftOvertUBOName || bufferName === WebGPUShaderProcessor.InternalsUBOName) {
                    throw new Error(`Uniform buffer name ${bufferName} is reserved.`);
                }
                let uniforms = this._namedUniformBuffers.get(bufferName);
                if (!uniforms) {
                    uniforms = [];
                    this._namedUniformBuffers.set(bufferName, uniforms);
                }
                const [, type, length] = this._getArraySize(name, uniformType, preProcessors);
                const previous = uniforms.find((uniform) => uniform.name === name);
                if (previous && (previous.type !== type || previous.length !== length)) {
                    throw new Error(`Uniform ${name} has inconsistent declarations in ${bufferName}.`);
                }
                if (!previous) {
                    uniforms.push({ name, type, length });
                }
            } else {
                this._addUniformToLeftOverUBO(name, uniformType, preProcessors);
            }

            uniform = "";
        }
        return uniform;
    }

    public textureProcessor(texture: string, isFragment: boolean, preProcessors: { [key: string]: string }): string {
        const match = this.textureRegexp.exec(texture);
        if (match !== null) {
            const name = match[1]; // name of the variable
            const type = match[2]; // texture_2d<f32> or array<texture_2d_array<f32>, 5> for eg
            const isArrayOfTexture = !!match[3];
            const textureFunc = match[4]; // texture_2d, texture_depth_2d, etc
            const isStorageTexture = textureFunc.indexOf("storage") > 0;
            const componentType = match[6]; // f32 or i32 or u32 or undefined
            let storageTextureFormat: GPUTextureFormat | null = null;
            let storageTextureAccess = WebGPUConstants.StorageTextureAccess.WriteOnly as GPUStorageTextureAccess;

            if (isStorageTexture) {
                const commaIndex = componentType.indexOf(",");
                storageTextureFormat = componentType.substring(0, commaIndex).trim() as GPUTextureFormat;
                const accessMode = componentType.substring(commaIndex + 1).trim();
                switch (accessMode) {
                    case "read":
                        storageTextureAccess = WebGPUConstants.StorageTextureAccess.ReadOnly;
                        break;
                    case "read_write":
                        storageTextureAccess = WebGPUConstants.StorageTextureAccess.ReadWrite;
                        break;
                    default:
                        storageTextureAccess = WebGPUConstants.StorageTextureAccess.WriteOnly;
                        break;
                }
            }

            let arraySize = isArrayOfTexture ? this._getArraySize(name, type, preProcessors)[2] : 0;
            let textureInfo = this._webgpuProcessingContext.availableTextures[name];
            if (!textureInfo) {
                textureInfo = {
                    isTextureArray: arraySize > 0,
                    isStorageTexture,
                    storageTextureAccess: isStorageTexture ? storageTextureAccess : undefined,
                    textures: [],
                    sampleType: WebGPUConstants.TextureSampleType.Float,
                };
                arraySize = arraySize || 1;
                for (let i = 0; i < arraySize; ++i) {
                    textureInfo.textures.push(this._webgpuProcessingContext.getNextFreeUBOBinding());
                }
            } else {
                arraySize = textureInfo.textures.length;
            }

            this._webgpuProcessingContext.availableTextures[name] = textureInfo;

            const isDepthTexture = textureFunc.indexOf("depth") > 0;
            const textureDimension = gpuTextureViewDimensionByWebGPUTextureFunction[textureFunc];
            const sampleType = isDepthTexture
                ? WebGPUConstants.TextureSampleType.Depth
                : componentType === "u32"
                  ? WebGPUConstants.TextureSampleType.Uint
                  : componentType === "i32"
                    ? WebGPUConstants.TextureSampleType.Sint
                    : WebGPUConstants.TextureSampleType.Float;

            textureInfo.sampleType = sampleType;

            if (textureDimension === undefined) {
                // eslint-disable-next-line no-throw-literal
                throw `Can't get the texture dimension corresponding to the texture function "${textureFunc}"!`;
            }

            for (let i = 0; i < arraySize; ++i) {
                // Avoid destructuring: in the minified ES5 bundle its temporary can collide with the texture dimension local.
                const groupIndex = textureInfo.textures[i].groupIndex;
                const bindingIndex = textureInfo.textures[i].bindingIndex;

                if (i === 0) {
                    texture = `@group(${groupIndex}) @binding(${bindingIndex}) ${texture}`;
                }

                this._addTextureBindingDescription(name, textureInfo, i, textureDimension, storageTextureFormat, !isFragment, storageTextureAccess);
            }
        }

        return texture;
    }

    private _convertDefinesToConst(preProcessors: { [key: string]: string }) {
        let code = "";
        for (const key in preProcessors) {
            const value = preProcessors[key];
            if (key.startsWith("__")) {
                continue;
            }
            if (!isNaN(parseInt(value)) || !isNaN(parseFloat(value))) {
                code += `const ${key} = ${value};\n`;
            } else if (key && value === "") {
                code += `const ${key} = true;\n`;
            }
        }
        return code;
    }

    public postProcessor(
        code: string,
        _defines: string[],
        _isFragment: boolean,
        _processingContext: Nullable<_IShaderProcessingContext>,
        _parameters: {
            [key: string]: number | string | boolean | undefined;
        },
        preProcessors: { [key: string]: string },
        preProcessorsFromCode: { [key: string]: string }
    ) {
        // Collect the preprocessor names (coming from a "#define NAME VALUE" declaration) directly defined in the shader code (preProcessorsFromCode) and not defined at the material level (preProcessors).
        // This is because we will have to perform a replace on the code to replace the defines with their values.
        //
        // We don't have to do it for preprocessor names defined at the material level because replacing them by "const NAME = VALUE;" will take care of it (see _convertDefinesToConst()) and is faster than doing a search/replace for each of them.
        //
        // The reason why doing "const NAME = VALUE;" doesn't work for preprocessor names defined in the code is that VALUE can be any string and not only numbers or booleans.
        // So, if we have this code:
        //
        //      #define vDiffuseUV vMainUV
        //      textureSample(..., fragmentInputs.vDiffuseUV)
        ///
        // only a search/replace will work, 'const vDiffuseUV = "vMainUV";' will not work
        //
        // Note that the search/replace text processing will also apply to the "#define NAME VALUE" definition itself, so it will become "#define VALUE VALUE"
        // It's not a problem, though, because all #define XXX will be commented out in the final code.
        const defineList: string[] = [];

        for (const key in preProcessorsFromCode) {
            const value = preProcessorsFromCode[key];

            // Excludes the defines that are booleans (note that there aren't "false" booleans: we simply don't add them in the preProcessorsFromCode object).
            // That's because we need (at least some of) them to stay untouched, like #define DISABLE_UNIFORMTY_ANALYSIS or #define CUSTOM_VERTEX_BEGIN (else, they would be replaced with "#define true" after the search/replace processing)
            if (value !== "true") {
                defineList.push(key);
            }
        }

        // We must sort the define names by length to avoid replacing a define with a longer name (ex: #define A 1 and #define AB 2, if we replace A with 1, we will have #define 1B 2)
        // So, we start by longest names and we finish with the shortest ones.
        defineList.sort((a, b) => (a.length - b.length > 0 ? -1 : a.length === b.length ? 0 : 1));

        for (const name of defineList) {
            // Let's retrieve the value of the define from the code
            // Note that we can't use the value from preProcessorsFromCode[name] because this value could have been changed from a previous replace
            // For example:
            //      #define IOR 1.333
            //      #define ETA 1.0/IOR
            //
            // After IOR replacement is performed, we will have:
            //      #define 1.333 1.333
            //      #define ETA 1.0/1.333
            //
            // but preProcessorsFromCode["ETA"] is still "1.0/IOR" and not "1.0/1.333", so we must retrieve the value for ETA from the current code
            const i0 = code.indexOf("#define " + name);

            let i1 = code.indexOf("\n", i0);
            if (i1 === -1) {
                i1 = code.length;
            }

            const value = code.substring(i0 + 8 + name.length + 1, i1);

            code = code.replace(new RegExp(name, "g"), value);
        }

        code = this._convertDefinesToConst(preProcessors) + code;

        if ("VERTEXOUTPUT_INVARIANT" in preProcessors) {
            code = "#define VERTEXOUTPUT_INVARIANT\n" + code;
        }

        return code;
    }

    public finalizeShaders(vertexCode: string, fragmentCode: string): { vertexCode: string; fragmentCode: string } {
        const enabledExtensions: string[] = [];

        // Explicitly owned uniforms keep the existing uniforms.member spelling, including plugin code.
        // Their layout is shared by both shader stages and matches UniformBuffer.addUniform order.
        let namedBuffers = "";
        for (const [name, uniforms] of this._namedUniformBuffers) {
            namedBuffers += this._generateUniformBufferStruct(name, uniforms) + `var<uniform> _uniforms${name}: ${name};\n`;
        }
        const replaceUniform = (match: string, name: string) => {
            const buffer = this._uniformBufferByName.get(name);
            return buffer && this._namedUniformBuffers.has(buffer) ? `_uniforms${buffer}.${name}` : match;
        };
        vertexCode = namedBuffers + vertexCode.replace(/\buniforms\s*\.\s*(\w+)\b/g, replaceUniform);
        fragmentCode = namedBuffers + fragmentCode.replace(/\buniforms\s*\.\s*(\w+)\b/g, replaceUniform);

        const fragCoordCode =
            fragmentCode.indexOf("fragmentInputs.position") >= 0 && !this.pureMode
                ? `
            if (internals.yFactor_ == 1.) {
                fragmentInputs.position.y = internals.textureOutputHeight_ - fragmentInputs.position.y;
            }
        `
                : "";

        // Add the group/binding info to the sampler declaration (var xxx: sampler|sampler_comparison)
        vertexCode = this._processSamplers(vertexCode, true);
        fragmentCode = this._processSamplers(fragmentCode, false);

        // Add the group/binding info to the uniform/storage buffer declarations (var<uniform> XXX:YYY or var<storage(,read_write|read)> XXX:YYY)
        vertexCode = this._processCustomBuffers(vertexCode, true);
        fragmentCode = this._processCustomBuffers(fragmentCode, false);

        // Builds the leftover UBOs.
        const leftOverUBO = this._buildLeftOverUBO();

        vertexCode = leftOverUBO + vertexCode;
        fragmentCode = leftOverUBO + fragmentCode;

        // Vertex code
        vertexCode = vertexCode.replace(/#define /g, "//#define ");
        vertexCode = this._processStridedUniformArrays(vertexCode);

        // The view a vertex shader renders when a pass draws several views at once (multiview): declared only for a shader reading it,
        // since it is valid in a view-instanced pass only (and not if the shader declared a custom vertex attribute named `viewIndex`)
        const usesViewIndex =
            !("viewIndex" in this._webgpuProcessingContext.availableAttributes) && HasStandaloneMemberReadOutsideComments(vertexCode, "vertexInputs", "viewIndex");

        // fragment code preprocessing needed before eye-position forwarding
        fragmentCode = fragmentCode.replace(/#define /g, "//#define ");
        fragmentCode = this._processStridedUniformArrays(fragmentCode);
        if (!this.pureMode) {
            fragmentCode = fragmentCode.replace(/dpdy/g, "(-internals.yFactor_)*dpdy"); // will also handle dpdyCoarse and dpdyFine
        }

        let vertexEyePositionInit = "";
        let vertexEyePositionEnd = "";
        if (this.useVertexEyePosition) {
            const vertexScan = StripWGSLComments(vertexCode);
            const forwarded = this._forwardEyePositionFromVertex(vertexScan, fragmentCode);
            fragmentCode = forwarded.fragmentCode;
            vertexEyePositionInit = forwarded.vertexInit;
            vertexEyePositionEnd = forwarded.vertexEnd;
        }

        let vertexInputs = "struct VertexInputs {\n  @builtin(vertex_index) vertexIndex : u32,\n  @builtin(instance_index) instanceIndex : u32,\n";
        if (usesViewIndex) {
            vertexInputs += "  @builtin(view_index) viewIndex : u32,\n";
        }
        if (this._attributesInputWGSL.length > 0) {
            vertexInputs += this._attributesInputWGSL.join("\n");
        }
        vertexInputs += "\n};\nvar<private> vertexInputs" + (this._hasNonFloatAttribute ? "_" : "") + " : VertexInputs;\n";
        if (this._hasNonFloatAttribute) {
            vertexInputs += "struct VertexInputs_ {\n  vertexIndex : u32, instanceIndex : u32,\n";
            if (usesViewIndex) {
                vertexInputs += "  viewIndex : u32,\n";
            }
            vertexInputs += this._attributesWGSL.join("\n");
            vertexInputs += "\n};\nvar<private> vertexInputs : VertexInputs_;\n";
        }

        let vertexOutputs =
            "struct FragmentInputs {\n  @builtin(position)" + (vertexCode.indexOf("#define VERTEXOUTPUT_INVARIANT") >= 0 ? " @invariant" : "") + " position : vec4<f32>,\n";
        if (this._varyingsWGSL.length > 0) {
            vertexOutputs += this._varyingsWGSL.join("\n");
        }
        vertexOutputs += "\n};\nvar<private> vertexOutputs : FragmentInputs;\n";

        vertexCode = vertexInputs + vertexOutputs + vertexCode;

        let vertexMainStartingCode = `\n  vertexInputs${this._hasNonFloatAttribute ? "_" : ""} = input;\n`;
        if (this._hasNonFloatAttribute) {
            vertexMainStartingCode += "vertexInputs.vertexIndex = vertexInputs_.vertexIndex;\nvertexInputs.instanceIndex = vertexInputs_.instanceIndex;\n";
            if (usesViewIndex) {
                vertexMainStartingCode += "vertexInputs.viewIndex = vertexInputs_.viewIndex;\n";
            }
            vertexMainStartingCode += this._attributesConversionCodeWGSL.join("\n");
            vertexMainStartingCode += "\n";
        }
        if (vertexEyePositionInit) {
            vertexMainStartingCode += vertexEyePositionInit;
        }
        const vertexMainEndingCode = this.pureMode
            ? `${vertexEyePositionEnd}  return vertexOutputs;`
            : `${vertexEyePositionEnd}  vertexOutputs.position.y = vertexOutputs.position.y * internals.yFactor_;\n  return vertexOutputs;`;
        let needDiagnosticOff = vertexCode.indexOf(Constants.DISABLEUA) !== -1;

        vertexCode =
            // the extension of the view_index built-in (WebGPU view instancing), which a directive must enable before any other declaration
            (usesViewIndex && this.viewInstancing ? "enable view_instancing;\n" : "") +
            (needDiagnosticOff ? "diagnostic(off, derivative_uniformity);\n" : "") +
            "diagnostic(off, chromium.unreachable_code);\n" +
            InjectStartingAndEndingCode(vertexCode, "fn main", vertexMainStartingCode, vertexMainEndingCode);

        // fragment code

        let fragmentInputs = "struct FragmentInputs {\n  @builtin(position) position : vec4<f32>,\n  @builtin(front_facing) frontFacing : bool,\n";
        if (this._varyingsWGSL.length > 0) {
            fragmentInputs += this._varyingsWGSL.join("\n");
        }
        fragmentInputs += "\n};\nvar<private> fragmentInputs : FragmentInputs;\n";

        let fragmentOutputs = "struct FragmentOutputs {\n";

        // A fragData location is float (vec4<f32>) unless the shader writes an integer vector to it — a shader
        // rendering into an integer color target (e.g. RGBA_INTEGER u32) must declare a matching integer output.
        // Detect the integer type from the assignment's right-hand side: an inline vec4<u32>/vec4<i32> constructor,
        // or a plain identifier whose declaration is an integer vec4. Defaults to vec4<f32> (backward compatible).
        // LIMITATION: this is a lightweight regex scan, not a type checker. Any other RHS shape — a function call, a
        // `select(...)`, or a conditional expression that yields an integer vec4 — is NOT recognized and defaults to
        // vec4<f32>; that surfaces later as a WGSL "cannot assign vec4<u32> to vec4<f32>" compile error rather than
        // here. Shaders that render to integer targets should assign an inline vec4<u32>/vec4<i32> (constructor or a
        // directly-typed local) so the output type is detected. Extend the patterns below if new forms are needed.
        // Scan a comment-stripped copy so a commented-out integer write can't flip a real float output.
        const scanCode = fragmentCode.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
        // fragData writes are in `fn main`; scope the RHS-identifier declaration lookup there so a same-named integer
        // local in a helper function can't win. Match the entry point exactly (not a substring, which `fn mainHelper`
        // would satisfy); a no-match (-1) bails to the vec4<f32> default rather than scanning the whole source.
        const mainBodyStart = scanCode.search(/\bfn\s+main\s*\(/);
        const detectIntVec = (expr: string): Nullable<string> => {
            if (/^\s*(vec4<u32>|vec4u\s*\()/.test(expr)) {
                return "vec4<u32>";
            }
            if (/^\s*(vec4<i32>|vec4i\s*\()/.test(expr)) {
                return "vec4<i32>";
            }
            return null;
        };
        const fragDataOutputType = (index: number): string => {
            const assign = scanCode.match(new RegExp(`fragmentOutputs\\.fragData${index}\\s*=\\s*([^;]+);`));
            if (!assign) {
                return "vec4<f32>";
            }
            const rhs = assign[1].trim();
            const direct = detectIntVec(rhs);
            if (direct) {
                return direct;
            }
            // Bare identifier RHS (e.g. `fragData0 = computedUintColor;`): resolve its type from a `var/let NAME :
            // vec4<u32>` or `var/let NAME = vec4<u32>(...)` declaration, searched only in main up to this write.
            const id = rhs.match(/^([A-Za-z_]\w*)$/);
            if (id && mainBodyStart >= 0) {
                const declScope = scanCode.slice(mainBodyStart, assign.index ?? scanCode.length);
                const typed = declScope.match(new RegExp(`(?:var|let)\\s+${id[1]}\\s*:\\s*(vec4<u32>|vec4<i32>)`));
                if (typed) {
                    return typed[1];
                }
                const inited = declScope.match(new RegExp(`(?:var|let)\\s+${id[1]}\\s*=\\s*([^;]+);`));
                if (inited) {
                    const t = detectIntVec(inited[1].trim());
                    if (t) {
                        return t;
                    }
                }
            }
            return "vec4<f32>";
        };

        // Adding fragData output locations
        const regexRoot = "fragmentOutputs\\.fragData";
        let match = scanCode.match(new RegExp(regexRoot + "0", "g"));
        let indexLocation = 0;

        if (match) {
            fragmentOutputs += ` @location(${indexLocation}) fragData0 : ${fragDataOutputType(0)},\n`;
            indexLocation++;
            for (let index = 1; index < 8; index++) {
                match = scanCode.match(new RegExp(regexRoot + index, "g"));
                if (match) {
                    fragmentOutputs += ` @location(${indexLocation}) fragData${indexLocation} : ${fragDataOutputType(index)},\n`;
                    indexLocation++;
                }
            }
            if (fragmentCode.indexOf("MRT_AND_COLOR") !== -1) {
                fragmentOutputs += `  @location(${indexLocation}) color : vec4<f32>,\n`;
                indexLocation++;
            }
        }

        // Adding fragData output locations
        const regex = /oitDepthSampler/;
        match = fragmentCode.match(regex);

        if (match) {
            fragmentOutputs += ` @location(${indexLocation++}) depth : vec2<f32>,\n`;
            fragmentOutputs += ` @location(${indexLocation++}) frontColor : vec4<f32>,\n`;
            fragmentOutputs += ` @location(${indexLocation++}) backColor : vec4<f32>,\n`;
        }

        if (indexLocation === 0) {
            const useDualSourceBlending = fragmentCode.indexOf("DUAL_SOURCE_BLENDING") !== -1;

            if (useDualSourceBlending) {
                enabledExtensions.push("dual_source_blending");

                fragmentOutputs += "  @location(0) @blend_src(0) color : vec4<f32>,\n";
                fragmentOutputs += "  @location(0) @blend_src(1) color2 : vec4<f32>,\n";
            } else {
                fragmentOutputs += "  @location(0) color : vec4<f32>,\n";
            }
            // indexLocation++; // if you need this variable after this block, uncomment this
        }

        // FragDepth
        let hasFragDepth = false;
        let idx = 0;
        while (!hasFragDepth) {
            idx = fragmentCode.indexOf(builtInName_frag_depth, idx);
            if (idx < 0) {
                break;
            }
            const saveIndex = idx;
            hasFragDepth = true;
            while (idx > 1 && fragmentCode.charAt(idx) !== "\n") {
                if (fragmentCode.charAt(idx) === "/" && fragmentCode.charAt(idx - 1) === "/") {
                    hasFragDepth = false;
                    break;
                }
                idx--;
            }
            idx = saveIndex + builtInName_frag_depth.length;
        }

        if (hasFragDepth) {
            fragmentOutputs += "  @builtin(frag_depth) fragDepth: f32,\n";
        }

        fragmentOutputs += "};\nvar<private> fragmentOutputs : FragmentOutputs;\n";

        fragmentCode = fragmentInputs + fragmentOutputs + fragmentCode;

        const fragmentStartingCode = "  fragmentInputs = input;\n  " + fragCoordCode;
        const fragmentEndingCode = "  return fragmentOutputs;";
        needDiagnosticOff = fragmentCode.indexOf(Constants.DISABLEUA) !== -1;

        if (enabledExtensions.length > 0) {
            fragmentCode = "enable " + enabledExtensions.join(";\nenable ") + ";\n" + fragmentCode;
        }

        fragmentCode =
            (needDiagnosticOff ? "diagnostic(off, derivative_uniformity);\n" : "") +
            "diagnostic(off, chromium.unreachable_code);\n" +
            InjectStartingAndEndingCode(fragmentCode, "fn main", fragmentStartingCode, fragmentEndingCode);

        this._collectBindingNames();
        this._preCreateBindGroupEntries();

        this._webgpuProcessingContext.vertexBufferKindToNumberOfComponents = {};

        return { vertexCode, fragmentCode };
    }

    private _tryForwardUniformEyePosition(
        vertexScan: string,
        fragmentScan: string,
        fragmentCode: string,
        varName: string,
        varyingName: string
    ): { fragmentCode: string; vertexInit: string } {
        if (varyingName in this._webgpuProcessingContext.availableVaryings) {
            return { fragmentCode, vertexInit: "" };
        }
        // Respect the device's inter-stage variable budget (accounting for `@builtin(front_facing)` in FragmentInputs).
        if (this._webgpuProcessingContext.varyingNextLocation + BuiltInFragmentInterStageVariables >= this.maxInterStageShaderVariables) {
            return { fragmentCode, vertexInit: "" };
        }
        if (
            !HasMatchingUniformVec4Layout(vertexScan, fragmentScan, varName, ["vEyePosition"]) ||
            HasLocalOrParamShadow(vertexScan, varName) ||
            HasLocalOrParamShadow(vertexScan, "vertexOutputs") ||
            HasLocalOrParamShadow(fragmentScan, varName) ||
            HasLocalOrParamShadow(fragmentScan, "fragmentInputs")
        ) {
            return { fragmentCode, vertexInit: "" };
        }

        const rewritten = ReplaceStandaloneMemberReadOutsideComments(fragmentCode, varName, "vEyePosition", `fragmentInputs.${varyingName}`);
        if (!rewritten.replaced) {
            return { fragmentCode, vertexInit: "" };
        }

        const location = this._webgpuProcessingContext.getVaryingNextLocation("vec4<f32>", 0);
        this._webgpuProcessingContext.availableVaryings[varyingName] = location;
        this._varyingsWGSL.push(`  @location(${location}) @interpolate(flat) ${varyingName} : vec4<f32>,`);
        this._varyingNamesWGSL.push(varyingName);

        return {
            fragmentCode: rewritten.code,
            vertexInit: `  vertexOutputs.${varyingName} = ${varName}.vEyePosition;\n`,
        };
    }

    private _tryForwardMultiviewSceneEyePosition(
        vertexScan: string,
        fragmentScan: string,
        fragmentCode: string,
        varyingName: string
    ): { fragmentCode: string; vertexInit: string; vertexEnd: string } {
        if (varyingName in this._webgpuProcessingContext.availableVaryings) {
            return { fragmentCode, vertexInit: "", vertexEnd: "" };
        }
        if (this._webgpuProcessingContext.varyingNextLocation + BuiltInFragmentInterStageVariables >= this.maxInterStageShaderVariables) {
            return { fragmentCode, vertexInit: "", vertexEnd: "" };
        }
        if (
            !HasMatchingUniformVec4Layout(vertexScan, fragmentScan, "scene", ["vEyePosition", "vEyePositionL", "vEyePositionR"]) ||
            HasLocalOrParamShadow(vertexScan, "scene") ||
            HasLocalOrParamShadow(vertexScan, "vertexOutputs") ||
            HasLocalOrParamShadow(fragmentScan, "scene") ||
            HasLocalOrParamShadow(fragmentScan, "fragmentInputs") ||
            HasLocalOrParamShadow(fragmentScan, "select")
        ) {
            return { fragmentCode, vertexInit: "", vertexEnd: "" };
        }

        // Require a declared `vEyeLayer : u32` varying so fragment eye selection matches vertex output.
        const hasEyeLayerVarying = this._varyingsWGSL.some((decl) => /\bvEyeLayer\s*:\s*u32\b/.test(decl));
        if (!hasEyeLayerVarying) {
            return { fragmentCode, vertexInit: "", vertexEnd: "" };
        }

        // Only forward when `vertexOutputs.vEyeLayer` is assigned in the vertex shader and `fn main` has no
        // early `return` statements. Evaluating right before `return vertexOutputs;` guarantees the forwarded
        // eye matches the final flat `vEyeLayer` on every path (instanced stereo or hardware multiview).
        if (!/(?:^|[^.\w])vertexOutputs\s*\.\s*vEyeLayer\s*=(?!=)/.test(vertexScan) || VertexMainHasReturn(vertexScan)) {
            return { fragmentCode, vertexInit: "", vertexEnd: "" };
        }

        const selectRewritten = ReplaceMultiviewEyeSelectOutsideComments(fragmentCode, `fragmentInputs.${varyingName}`);
        if (!selectRewritten.replaced) {
            return { fragmentCode, vertexInit: "", vertexEnd: "" };
        }
        // If any standalone `scene.vEyePositionL` or `scene.vEyePositionR` remains (e.g. a custom non-select branch), leave the shader untouched.
        if (
            HasStandaloneMemberReadOutsideComments(selectRewritten.code, "scene", "vEyePositionL") ||
            HasStandaloneMemberReadOutsideComments(selectRewritten.code, "scene", "vEyePositionR")
        ) {
            return { fragmentCode, vertexInit: "", vertexEnd: "" };
        }

        const location = this._webgpuProcessingContext.getVaryingNextLocation("vec4<f32>", 0);
        this._webgpuProcessingContext.availableVaryings[varyingName] = location;
        this._varyingsWGSL.push(`  @location(${location}) @interpolate(flat) ${varyingName} : vec4<f32>,`);
        this._varyingNamesWGSL.push(varyingName);

        let finalFragmentCode = selectRewritten.code;
        let vertexInit = "";
        // Emit `if/else` instead of calling `select(...)` so vertex-side `select` bindings (module-level
        // functions, main-scope locals, or closed-block locals) cannot shadow or interfere with forwarding.
        let vertexEnd =
            `  if (vertexOutputs.vEyeLayer != 0u) {\n` +
            `    vertexOutputs.${varyingName} = scene.vEyePositionR;\n` +
            `  } else {\n` +
            `    vertexOutputs.${varyingName} = scene.vEyePositionL;\n` +
            `  }\n`;

        // Preserve explicit standalone `scene.vEyePosition.w` reads (the `.w` of the head's position, which a shader may read
        // apart from the eye's `.w`):
        // - If every replaced `select(...)` only accesses `.x`/`.y`/`.z` (e.g. Babylon PBR/Standard shaders),
        //   pack per-eye `.xyz` with the head's `.w` in the same `vec4<f32>` varying (0 extra varying slots).
        // - Otherwise, forward the head's `scene.vEyePosition.w` in a separate `flat` `f32` varying when an
        //   inter-stage slot is available, or leave standalone `scene.vEyePosition.w` reads untouched.
        const packedWCheck = ReplaceStandaloneMemberReadOutsideComments(selectRewritten.code, "scene", "vEyePosition", `fragmentInputs.${varyingName}.w`, "w");
        if (packedWCheck.replaced) {
            if (selectRewritten.onlyXyzSwizzle) {
                finalFragmentCode = packedWCheck.code;
                vertexEnd =
                    `  if (vertexOutputs.vEyeLayer != 0u) {\n` +
                    `    vertexOutputs.${varyingName} = scene.vEyePositionR;\n` +
                    `  } else {\n` +
                    `    vertexOutputs.${varyingName} = scene.vEyePositionL;\n` +
                    `  }\n` +
                    `  vertexOutputs.${varyingName}.w = scene.vEyePosition.w;\n`;
            } else {
                const leftWVaryingName = "vEyePositionWVertex_";
                if (
                    !(leftWVaryingName in this._webgpuProcessingContext.availableVaryings) &&
                    this._webgpuProcessingContext.varyingNextLocation + BuiltInFragmentInterStageVariables < this.maxInterStageShaderVariables
                ) {
                    const separateW = ReplaceStandaloneMemberReadOutsideComments(selectRewritten.code, "scene", "vEyePosition", `fragmentInputs.${leftWVaryingName}`, "w");
                    if (separateW.replaced) {
                        const wLocation = this._webgpuProcessingContext.getVaryingNextLocation("f32", 0);
                        this._webgpuProcessingContext.availableVaryings[leftWVaryingName] = wLocation;
                        this._varyingsWGSL.push(`  @location(${wLocation}) @interpolate(flat) ${leftWVaryingName} : f32,`);
                        this._varyingNamesWGSL.push(leftWVaryingName);
                        finalFragmentCode = separateW.code;
                        vertexInit = `  vertexOutputs.${leftWVaryingName} = scene.vEyePosition.w;\n`;
                    }
                }
            }
        }

        return {
            fragmentCode: finalFragmentCode,
            vertexInit,
            vertexEnd,
        };
    }

    private _forwardEyePositionFromVertex(vertexScan: string, fragmentCode: string): { fragmentCode: string; vertexInit: string; vertexEnd: string } {
        const fragmentScan = StripWGSLComments(fragmentCode);
        let vertexInit = "";
        let vertexEnd = "";

        // 1. Scene UBO: multiview (`select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u)`)
        //    or single-view (`scene.vEyePosition`). If the fragment references an eye's position, NEVER fall back
        //    to the single-view path — preserve eye selection untouched if the vertex multiview check fails.
        if (HasStandaloneMemberReadOutsideComments(fragmentCode, "scene", "vEyePositionL") || HasStandaloneMemberReadOutsideComments(fragmentCode, "scene", "vEyePositionR")) {
            const multiviewForward = this._tryForwardMultiviewSceneEyePosition(vertexScan, fragmentScan, fragmentCode, "vEyePositionVertex_");
            fragmentCode = multiviewForward.fragmentCode;
            vertexInit += multiviewForward.vertexInit;
            vertexEnd += multiviewForward.vertexEnd;
        } else {
            const sceneForward = this._tryForwardUniformEyePosition(vertexScan, fragmentScan, fragmentCode, "scene", "vEyePositionVertex_");
            fragmentCode = sceneForward.fragmentCode;
            vertexInit += sceneForward.vertexInit;
        }

        // 2. Leftover UBO (`uniforms.vEyePosition`, used by custom / materials-library WGSL shaders).
        const uniformForward = this._tryForwardUniformEyePosition(vertexScan, fragmentScan, fragmentCode, leftOverVarName, "vUniformEyePositionVertex_");
        fragmentCode = uniformForward.fragmentCode;
        vertexInit += uniformForward.vertexInit;

        return { fragmentCode, vertexInit, vertexEnd };
    }

    protected _generateLeftOverUBOCode(name: string, uniformBufferDescription: WebGPUBufferDescription): string {
        return (
            this._generateUniformBufferStruct(name, this._webgpuProcessingContext.leftOverUniforms) +
            `@group(${uniformBufferDescription.binding.groupIndex}) @binding(${uniformBufferDescription.binding.bindingIndex}) var<uniform> ${leftOverVarName} : ${name};\n`
        );
    }

    private _generateUniformBufferStruct(name: string, uniforms: UniformDescription[]): string {
        let stridedArrays = "";
        let ubo = `struct ${name} {\n`;
        for (const leftOverUniform of uniforms) {
            const genericStart = leftOverUniform.type.indexOf("<");
            const type = genericStart === -1 ? leftOverUniform.type : leftOverUniform.type.substring(0, genericStart);
            const size = WebGPUShaderProcessor.UniformSizes[type];

            if (leftOverUniform.length > 0) {
                if (size <= 2) {
                    const stridedArrayType = `${name}_${this._stridedUniformArrays.length}_strided_arr`;
                    stridedArrays += `struct ${stridedArrayType} {
                        @size(16)
                        el: ${leftOverUniform.type},
                    }`;
                    this._stridedUniformArrays.push(leftOverUniform.name);

                    ubo += ` @align(16) ${leftOverUniform.name} : array<${stridedArrayType}, ${leftOverUniform.length}>,\n`;
                } else {
                    ubo += ` ${leftOverUniform.name} : array<${leftOverUniform.type}, ${leftOverUniform.length}>,\n`;
                }
            } else {
                ubo += `  ${leftOverUniform.name} : ${leftOverUniform.type},\n`;
            }
        }
        ubo += "};\n";
        ubo = `${stridedArrays}\n${ubo}`;
        return ubo;
    }

    private _processSamplers(code: string, isVertex: boolean): string {
        const samplerRegexp = /var\s+(\w+Sampler)\s*:\s*(sampler|sampler_comparison)\s*;/gm;

        // eslint-disable-next-line no-constant-condition
        while (true) {
            const match = samplerRegexp.exec(code);
            if (match === null) {
                break;
            }

            const name = match[1]; // name of the variable
            const samplerType = match[2]; // sampler or sampler_comparison
            const suffixLessLength = name.length - Constants.AUTOSAMPLERSUFFIX.length;
            const textureName = name.lastIndexOf(Constants.AUTOSAMPLERSUFFIX) === suffixLessLength ? name.substring(0, suffixLessLength) : null;
            const samplerBindingType = samplerType === "sampler_comparison" ? WebGPUConstants.SamplerBindingType.Comparison : WebGPUConstants.SamplerBindingType.Filtering;

            if (textureName) {
                const textureInfo = this._webgpuProcessingContext.availableTextures[textureName];
                if (textureInfo) {
                    textureInfo.autoBindSampler = true;
                }
            }

            let samplerInfo = this._webgpuProcessingContext.availableSamplers[name];
            if (!samplerInfo) {
                samplerInfo = {
                    binding: this._webgpuProcessingContext.getNextFreeUBOBinding(),
                    type: samplerBindingType,
                };
                this._webgpuProcessingContext.availableSamplers[name] = samplerInfo;
            }

            this._addSamplerBindingDescription(name, samplerInfo, isVertex);

            const part1 = code.substring(0, match.index);
            const insertPart = `@group(${samplerInfo.binding.groupIndex}) @binding(${samplerInfo.binding.bindingIndex}) `;
            const part2 = code.substring(match.index);

            code = part1 + insertPart + part2;

            samplerRegexp.lastIndex += insertPart.length;
        }

        return code;
    }

    private _processCustomBuffers(code: string, isVertex: boolean): string {
        const instantiateBufferRegexp = /var<\s*(uniform|storage)\s*(,\s*(read|read_write)\s*)?>\s+([^\s:]+)\s*:\s*([^\s;]+)\s*;/gm;

        // eslint-disable-next-line no-constant-condition
        while (true) {
            const match = instantiateBufferRegexp.exec(code);
            if (match === null) {
                break;
            }

            const type = match[1];
            const decoration = match[3];
            let name = match[4];
            const structName = match[5];

            let bufferInfo = this._webgpuProcessingContext.availableBuffers[name];
            if (!bufferInfo) {
                const knownUBO =
                    type === "uniform"
                        ? WebGPUShaderProcessingContext.KnownUBOs[structName] ||
                          (this._namedUniformBuffers.has(structName) ? { binding: { groupIndex: -1, bindingIndex: -1 } } : null)
                        : null;

                let binding;
                if (knownUBO) {
                    name = structName;
                    binding = knownUBO.binding;
                    if (binding.groupIndex === -1) {
                        binding = this._webgpuProcessingContext.availableBuffers[name]?.binding;
                        if (!binding) {
                            binding = this._webgpuProcessingContext.getNextFreeUBOBinding();
                        }
                    }
                } else {
                    binding = this._webgpuProcessingContext.getNextFreeUBOBinding();
                }

                bufferInfo = { binding };
                this._webgpuProcessingContext.availableBuffers[name] = bufferInfo;
            }

            this._addBufferBindingDescription(
                name,
                this._webgpuProcessingContext.availableBuffers[name],
                decoration === "read_write"
                    ? WebGPUConstants.BufferBindingType.Storage
                    : type === "storage"
                      ? WebGPUConstants.BufferBindingType.ReadOnlyStorage
                      : WebGPUConstants.BufferBindingType.Uniform,
                isVertex
            );

            const groupIndex = bufferInfo.binding.groupIndex;
            const bindingIndex = bufferInfo.binding.bindingIndex;

            const part1 = code.substring(0, match.index);
            const insertPart = `@group(${groupIndex}) @binding(${bindingIndex}) `;
            const part2 = code.substring(match.index);

            code = part1 + insertPart + part2;

            instantiateBufferRegexp.lastIndex += insertPart.length;
        }

        return code;
    }

    private _processStridedUniformArrays(code: string): string {
        for (const uniformArrayName of this._stridedUniformArrays) {
            code = code.replace(new RegExp(`${uniformArrayName}\\s*\\[(.*?)\\]`, "g"), `${uniformArrayName}[$1].el`);
        }
        return code;
    }
}
