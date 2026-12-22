/* eslint-disable babylonjs/available */
import { type Nullable } from "../../types";
import { WebGPUCacheRenderPipeline } from "./webgpuCacheRenderPipeline";

/** @internal */
class NodeState {
    public values: { [id: number]: NodeState };
    public pipeline: GPURenderPipeline;

    constructor() {
        this.values = {};
    }

    public count(): [number, number] {
        let countNode = 0,
            countPipeline = this.pipeline ? 1 : 0;
        for (const value in this.values) {
            const node = this.values[value];
            const [childCountNodes, childCoundPipeline] = node.count();
            countNode += childCountNodes;
            countPipeline += childCoundPipeline;
            countNode++;
        }
        return [countNode, countPipeline];
    }
}

/** @internal */
export class WebGPUCacheRenderPipelineTree extends WebGPUCacheRenderPipeline {
    private static _Cache: NodeState = new NodeState();
    // For each effect id, the nodes its pipelines are cached under, so that they can be forgotten when the effect is released
    private static _EffectParentNodes = new Map<number, NodeState[]>();

    private _nodeStack: NodeState[];

    public static GetNodeCounts(): { nodeCount: number; pipelineCount: number } {
        const counts = WebGPUCacheRenderPipelineTree._Cache.count();

        return { nodeCount: counts[0], pipelineCount: counts[1] };
    }

    public static _GetPipelines(node: NodeState, pipelines: Array<Array<number>>, curPath: Array<number>, curPathLen: number): void {
        if (node.pipeline) {
            const path = curPath.slice();
            path.length = curPathLen;
            pipelines.push(path);
        }
        for (const value in node.values) {
            const nnode = node.values[value];
            curPath[curPathLen] = parseInt(value);
            WebGPUCacheRenderPipelineTree._GetPipelines(nnode, pipelines, curPath, curPathLen + 1);
        }
    }

    public static GetPipelines(): Array<Array<number>> {
        const pipelines: Array<Array<number>> = [];
        WebGPUCacheRenderPipelineTree._GetPipelines(WebGPUCacheRenderPipelineTree._Cache, pipelines, [], 0);
        return pipelines;
    }

    public static ResetCache() {
        WebGPUCacheRenderPipelineTree._Cache = new NodeState();
        WebGPUCacheRenderPipelineTree._EffectParentNodes.clear();
        WebGPUCacheRenderPipeline._ResetAsyncCreations();
    }

    /**
     * Forgets the pipelines created for an effect, as its id will never be used again
     * @param effectUniqueId the uniqueId of the effect being released
     */
    public static ReleaseEffect(effectUniqueId: number): void {
        const parentNodes = WebGPUCacheRenderPipelineTree._EffectParentNodes.get(effectUniqueId);
        if (parentNodes) {
            for (const node of parentNodes) {
                delete node.values[effectUniqueId];
            }
            WebGPUCacheRenderPipelineTree._EffectParentNodes.delete(effectUniqueId);
        }
    }

    public override reset(): void {
        this._nodeStack = [];
        this._nodeStack[0] = WebGPUCacheRenderPipelineTree._Cache;
        super.reset();
    }

    protected _getRenderPipeline(param: { token: any; pipeline: Nullable<GPURenderPipeline> }): void {
        let node = this._nodeStack[this._stateDirtyLowestIndex];
        for (let i = this._stateDirtyLowestIndex; i < this._statesLength; ++i) {
            let nn: NodeState | undefined = node.values[this._states[i]];
            if (!nn) {
                nn = new NodeState();
                node.values[this._states[i]] = nn;
                if (i === WebGPUCacheRenderPipeline._ShaderStageIndex) {
                    const parentNodes = WebGPUCacheRenderPipelineTree._EffectParentNodes.get(this._states[i]);
                    if (parentNodes) {
                        parentNodes.push(node);
                    } else {
                        WebGPUCacheRenderPipelineTree._EffectParentNodes.set(this._states[i], [node]);
                    }
                }
            }
            node = nn;
            this._nodeStack[i + 1] = node;
        }

        param.token = node;
        param.pipeline = node.pipeline;
    }

    protected _setRenderPipeline(param: { token: NodeState; pipeline: Nullable<GPURenderPipeline> }): void {
        param.token.pipeline = param.pipeline!;
    }
}
