import { type Nullable } from "../types";
import { type IEffectFallbacks } from "./iEffectFallbacks";
import { type _IProcessingOptions } from "../Engines/Processors/shaderProcessingOptions";
import { _ReadDefine } from "../Engines/Processors/shaderProcessor";

import { type Effect } from "./effect";
import { type AbstractMesh } from "../Meshes/abstractMesh";

/** Matches a #define directive after leading block comments that close on its line, which GLSL reads as whitespace. */
const CommentedDefineDirectiveRegex = /^(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/)*#define\s+([A-Za-z_]\w*)/;

/**
 * Finds the block comment still open at the end of a line.
 * @param line defines the line to scan
 * @param start defines the position to scan from, outside of a comment
 * @returns the text of the block comment still open at the end of the line, or null if there is none
 */
function FindOpenBlockComment(line: string, start: number): Nullable<string> {
    let index = start;
    for (;;) {
        const lineComment = line.indexOf("//", index);
        const blockComment = line.indexOf("/*", index);
        if (blockComment === -1 || (lineComment !== -1 && lineComment < blockComment)) {
            return null;
        }
        const end = line.indexOf("*/", blockComment + 2);
        if (end === -1) {
            return line.substring(blockComment);
        }
        index = end + 2;
    }
}

/**
 * Removes the #define directives of some macros, values included, and leaves the rest of their lines.
 * After the end of a block comment, or at the start of a line outside of one, a directive that only block comments closing on its
 * line come before is one the driver's preprocessor reads, as it reads them as whitespace: its text goes to the end of the line, but
 * for a block comment still open there, which keeps its text so that the comments stay balanced.
 * Babylon's own preprocessor reads the first word of every line of the defines as a define, comment text included (see _ReadDefine).
 * On a line that a block comment continues, the text of that comment goes too, up to its end, if Babylon would read it as one of
 * these macros, as with a #define directive inside the comment.
 * @param defines defines the define statements
 * @param names defines the names of the macros to remove
 * @returns the define statements without the directives of these macros
 */
function RemoveDefineDirectives(defines: string, names: string[]): string {
    const result: string[] = [];
    let inBlockComment = false;
    for (const line of defines.split("\n")) {
        let kept = line;
        const startsInBlockComment = inBlockComment;
        // Where the text outside of a block comment starts on the line.
        let outside = 0;
        if (inBlockComment) {
            const commentEnd = line.indexOf("*/");
            if (commentEnd !== -1) {
                outside = commentEnd + 2;
                inBlockComment = false;
            }
        }
        if (!inBlockComment) {
            const directive = CommentedDefineDirectiveRegex.exec(kept.substring(outside));
            if (directive && names.indexOf(directive[1]) !== -1) {
                const before = kept.substring(0, outside + directive[0].lastIndexOf("#define")).trimEnd();
                const openComment = FindOpenBlockComment(kept, outside + directive[0].length);
                kept = openComment === null ? before : before ? before + " " + openComment : openComment;
                inBlockComment = openComment !== null;
            } else {
                inBlockComment = FindOpenBlockComment(kept, outside) !== null;
            }
        }
        // The text of the comment that the line continues is unchanged, so the first "*/" still ends it.
        if (startsInBlockComment && names.indexOf(_ReadDefine(kept)[0]) !== -1) {
            const commentEnd = kept.indexOf("*/");
            kept = commentEnd === -1 ? "" : kept.substring(commentEnd);
        }
        if (kept === line || kept.trim()) {
            result.push(kept);
        }
    }
    return result.join("\n");
}

/**
 * Checks whether a fallback can switch a mesh to CPU skinning.
 * @param mesh defines the mesh the fallbacks are bound to
 * @returns whether the mesh is skinned on the GPU
 */
function IsSkinnedOnGPU(mesh: Nullable<AbstractMesh>): mesh is AbstractMesh {
    return !!mesh && mesh.computeBonesUsingShaders && mesh.numBoneInfluencers > 0;
}

/**
 * EffectFallbacks can be used to add fallbacks (properties to disable) to certain properties when desired to improve performance.
 * (Eg. Start at high quality with reflection and fog, if fps is low, remove reflection, if still low remove fog)
 */
export class EffectFallbacks implements IEffectFallbacks {
    private _defines: { [key: string]: Array<string> } = {};

    private _currentRank = 32;
    private _maxRank = -1;

    private _mesh: Nullable<AbstractMesh> = null;
    /** The ranks up to this one are reduced before switching to CPU skinning (see addFallbackBeforeCPUSkinning). */
    private _lastRankBeforeCPUSkinning = Number.NEGATIVE_INFINITY;

    /**
     * Removes the fallback from the bound mesh.
     */
    public unBindMesh() {
        this._mesh = null;
    }

    /**
     * Adds a fallback on the specified property.
     * @param rank The rank of the fallback (Lower ranks will be fallbacked to first)
     * @param define The name of the define in the shader
     */
    public addFallback(rank: number, define: string): void {
        if (!this._defines[rank]) {
            if (rank < this._currentRank) {
                this._currentRank = rank;
            }

            if (rank > this._maxRank) {
                this._maxRank = rank;
            }

            this._defines[rank] = new Array<string>();
        }

        this._defines[rank].push(define);
    }

    /**
     * Adds a fallback on the specified property, to try before switching the mesh to CPU skinning.
     * Otherwise the first fallback switches a mesh skinned on the GPU to CPU skinning, which changes the mesh and the other meshes that
     * share the effect, before any define is removed. Once this fallback is added, the defines of its rank and of every lower rank are
     * removed first, and the switch to CPU skinning comes after them.
     * @param rank The rank of the fallback (Lower ranks will be fallbacked to first)
     * @param define The name of the define in the shader
     */
    public addFallbackBeforeCPUSkinning(rank: number, define: string): void {
        this.addFallback(rank, define);
        this._lastRankBeforeCPUSkinning = Math.max(this._lastRankBeforeCPUSkinning, rank);
    }

    /**
     * Sets the mesh to use CPU skinning when needing to fallback.
     * Whatever its rank, the switch to CPU skinning is the first fallback, unless addFallbackBeforeCPUSkinning added some before it.
     * @param rank The rank of the fallback (Lower ranks will be fallbacked to first)
     * @param mesh The mesh to use the fallbacks.
     */
    public addCPUSkinningFallback(rank: number, mesh: AbstractMesh) {
        this._mesh = mesh;

        if (rank < this._currentRank) {
            this._currentRank = rank;
        }
        if (rank > this._maxRank) {
            this._maxRank = rank;
        }
    }

    /**
     * Checks to see if more fallbacks are still available.
     */
    public get hasMoreFallbacks(): boolean {
        // When every rank goes before the switch to CPU skinning, the switch is still to come once they are all reduced.
        return this._currentRank <= this._maxRank || (this._lastRankBeforeCPUSkinning === this._maxRank && IsSkinnedOnGPU(this._mesh));
    }

    /**
     * Removes the defines that should be removed when falling back.
     * @param currentDefines defines the current define statements for the shader.
     * @param effect defines the current effect we try to compile
     * @returns The resulting defines with defines of the current rank removed.
     */
    public reduce(currentDefines: string, effect: Effect): string {
        // First we try to switch to CPU skinning, unless the current rank goes before it
        if (this._currentRank > this._lastRankBeforeCPUSkinning && IsSkinnedOnGPU(this._mesh)) {
            this._mesh.computeBonesUsingShaders = false;
            currentDefines = currentDefines.replace("#define NUM_BONE_INFLUENCERS " + this._mesh.numBoneInfluencers, "#define NUM_BONE_INFLUENCERS 0");
            effect._bonesComputationForcedToCPU = true;

            const scene = this._mesh.getScene();
            for (let index = 0; index < scene.meshes.length; index++) {
                const otherMesh = scene.meshes[index];

                if (!otherMesh.material) {
                    if (!this._mesh.material && otherMesh.computeBonesUsingShaders && otherMesh.numBoneInfluencers > 0) {
                        otherMesh.computeBonesUsingShaders = false;
                    }
                    continue;
                }

                if (!otherMesh.computeBonesUsingShaders || otherMesh.numBoneInfluencers === 0) {
                    continue;
                }

                if (otherMesh.material.getEffect() === effect) {
                    otherMesh.computeBonesUsingShaders = false;
                } else if (otherMesh.subMeshes) {
                    for (const subMesh of otherMesh.subMeshes) {
                        const subMeshEffect = subMesh.effect;

                        if (subMeshEffect === effect) {
                            otherMesh.computeBonesUsingShaders = false;
                            break;
                        }
                    }
                }
            }
        } else {
            const currentFallbacks = this._defines[this._currentRank];
            if (currentFallbacks) {
                // Remove each directive that defines one of these macros, with its value: a substring would also match a macro whose name starts with it.
                currentDefines = RemoveDefineDirectives(currentDefines, currentFallbacks);
            }

            this._currentRank++;
        }

        return currentDefines;
    }

    /**
     * The prepared sources of an effect have the preprocessor resolved with the defines they were prepared with, so a define
     * fallback only takes effect once the sources are prepared again. This prepares the sources and includes the effect
     * already loaded, with its current defines and the integer vertex inputs and index parameters it was prepared for. It
     * loads none of them again, and fails on an include it no longer has, so the preparation completes, or fails, before this returns.
     * @param effect defines the effect whose defines a fallback reduced
     * @returns false if the prepared sources already have these defines, or leave their conditionals to the driver, or the effect
     * was restored from a cached pipeline and has no sources to prepare again
     * @internal
     */
    public _prepareSourcesAgain(effect: Effect): boolean {
        const prepared = effect._preparedSources;
        if (!prepared || effect.defines === prepared.defines || !effect._rawVertexSourceCode || !effect._rawFragmentSourceCode) {
            return false;
        }
        const name = typeof effect.name === "string" ? { spectorName: effect.name } : effect.name;
        const loadedSources = { ...name, vertexSource: effect._rawVertexSourceCode, fragmentSource: effect._rawFragmentSourceCode };
        const processingContext = effect.getEngine()._getShaderProcessingContext(effect.shaderLanguage, false);
        if (processingContext && prepared.integerVertexInputs) {
            processingContext.vertexBufferKindToNumberOfComponents = { ...prepared.integerVertexInputs };
        }
        // The includes each stage expanded take precedence over the registered ones, which may have changed or gone since, or which
        // a hook changed between the stages.
        // Loading an include could not report a failure to the fallbacks, so preparing the sources again fails instead.
        // This does not cover the includes a material plugin with `resolveIncludes` expands in its `processCodeAfterIncludes`
        // hook: that hook resolves them from the includes store, and with the index parameters, as they are when it runs again.
        const options: Partial<_IProcessingOptions> = {
            recordedIncludes: prepared.includes,
            failOnMissingInclude: true,
            // Likewise for the count each expansion of an indexed include had, which the caller may have changed since. A copy, as the
            // preparation consumes them. Without recorded counts they are read from the caller's index parameters, and an effect created
            // without any expands no copies of a range.
            recordedIndexParameters: prepared.indexParameters && { vertex: prepared.indexParameters.vertex.slice(), fragment: prepared.indexParameters.fragment.slice() },
            indexParameters: effect.getIndexParameters() ?? {},
        };
        // The previous pipeline is gone: the effect is ready again once the retry compiles.
        effect._isReady = false;
        effect._isShaderCodeProcessingPending = true;
        // eslint-disable-next-line github/no-then
        void effect._processShaderCodeAsync(null, false, processingContext, undefined, loadedSources, options).catch((error) => {
            effect._isShaderCodeProcessingPending = false;
            if (effect.isDisposed) {
                return;
            }
            // Preparing the sources can depend on the defines, so the remaining fallbacks may still produce a variant that prepares.
            effect._processCompilationErrors(error, null, true, effect.defines);
        });
        return true;
    }
}
