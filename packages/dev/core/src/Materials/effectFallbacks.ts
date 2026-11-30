import { type Nullable } from "../types";
import { type IEffectFallbacks } from "./iEffectFallbacks";

import { type Effect } from "./effect";
import { type AbstractMesh } from "../Meshes/abstractMesh";

/** Matches a #define directive and captures the name of the macro it defines. */
const DefineDirectiveRegex = /^\s*#define\s+([A-Za-z_]\w*)/;

/**
 * Finds the comments of a line from a position.
 * @param line defines the line to scan
 * @param start defines the position to scan from
 * @param inBlockComment defines whether the position is inside a block comment
 * @returns the text of the comments found, and whether the line ends inside a block comment
 */
function ScanComments(line: string, start: number, inBlockComment: boolean): { comments: string[]; inBlockComment: boolean } {
    const comments: string[] = [];
    let index = start;
    // Where the block comment the scan is in starts, or -1 outside of one.
    let blockCommentStart = inBlockComment ? start : -1;
    for (;;) {
        if (blockCommentStart === -1) {
            const lineComment = line.indexOf("//", index);
            const blockComment = line.indexOf("/*", index);
            if (blockComment === -1 || (lineComment !== -1 && lineComment < blockComment)) {
                if (lineComment !== -1) {
                    comments.push(line.substring(lineComment));
                }
                return { comments, inBlockComment: false };
            }
            blockCommentStart = blockComment;
            index = blockComment + 2;
        }
        const end = line.indexOf("*/", index);
        if (end === -1) {
            comments.push(line.substring(blockCommentStart));
            return { comments, inBlockComment: true };
        }
        index = end + 2;
        comments.push(line.substring(blockCommentStart, index));
        blockCommentStart = -1;
    }
}

/**
 * Removes the #define directives of some macros, values included.
 * A block comment that a removed directive's line closes keeps its end delimiter, and one still open where the line ends keeps its
 * text, so that they stay balanced; the line's other text goes, as the shader processors read every line of the defines, and would
 * read the rest of a comment that the line closes as a define.
 * A #define inside a block comment goes too, as Babylon's own preprocessor reads it as a define.
 * @param defines defines the define statements
 * @param names defines the names of the macros to remove
 * @returns the define statements without the directives of these macros
 */
function RemoveDefineDirectives(defines: string, names: string[]): string {
    const result: string[] = [];
    let inBlockComment = false;
    for (const line of defines.split("\n")) {
        const directive = DefineDirectiveRegex.exec(line);
        if (directive && names.indexOf(directive[1]) !== -1) {
            const { comments, inBlockComment: endsInBlockComment } = ScanComments(line, directive[0].length, inBlockComment);
            const kept: string[] = [];
            if (inBlockComment && (comments.length > 1 || !endsInBlockComment)) {
                kept.push("*/");
            }
            if (endsInBlockComment && (comments.length > 1 || !inBlockComment)) {
                kept.push(comments[comments.length - 1]);
            }
            inBlockComment = endsInBlockComment;
            const keptText = kept.join(" ");
            if (keptText.trim()) {
                result.push(keptText);
            }
        } else {
            inBlockComment = ScanComments(line, 0, inBlockComment).inBlockComment;
            result.push(line);
        }
    }
    return result.join("\n");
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
     * Sets the mesh to use CPU skinning when needing to fallback.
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
        return this._currentRank <= this._maxRank;
    }

    /**
     * Removes the defines that should be removed when falling back.
     * @param currentDefines defines the current define statements for the shader.
     * @param effect defines the current effect we try to compile
     * @returns The resulting defines with defines of the current rank removed.
     */
    public reduce(currentDefines: string, effect: Effect): string {
        // First we try to switch to CPU skinning
        if (this._mesh && this._mesh.computeBonesUsingShaders && this._mesh.numBoneInfluencers > 0) {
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
}
