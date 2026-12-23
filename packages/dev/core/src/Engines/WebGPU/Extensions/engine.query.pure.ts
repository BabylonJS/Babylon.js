/** This file must only contain pure code and pure imports */

import { ThinWebGPUEngine } from "core/Engines/thinWebGPUEngine";
import { WebGPURenderItemBeginOcclusionQuery, WebGPURenderItemEndOcclusionQuery } from "../webgpuBundleList";
import { type PerfCounter } from "../../../Misc/perfCounter";
import { type OcclusionQuery } from "../../../Engines/AbstractEngine/abstractEngine.query.pure";

// eslint-disable-next-line no-duplicate-imports

// eslint-disable-next-line no-duplicate-imports

export {};

let _Registered = false;
/**
 * Register side effects for enginesWebGPUExtensionsEngineQuery.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterEnginesWebGPUExtensionsEngineQuery(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    ThinWebGPUEngine.prototype.getGPUFrameTimeCounter = function (): PerfCounter {
        return this._timestampQuery.gpuFrameTimeCounter;
    };

    ThinWebGPUEngine.prototype.captureGPUFrameTime = function (value: boolean) {
        this._timestampQuery.enable = value && !!this._caps.timerQuery;
    };

    ThinWebGPUEngine.prototype.createQuery = function (): OcclusionQuery {
        return this._occlusionQuery.createQuery();
    };

    ThinWebGPUEngine.prototype.deleteQuery = function (query: OcclusionQuery): ThinWebGPUEngine {
        this._occlusionQuery.deleteQuery(query as number);

        return this;
    };

    ThinWebGPUEngine.prototype.isQueryResultAvailable = function (query: OcclusionQuery): boolean {
        return this._occlusionQuery.isQueryResultAvailable(query as number);
    };

    ThinWebGPUEngine.prototype.getQueryResult = function (query: OcclusionQuery): number {
        return this._occlusionQuery.getQueryResult(query as number);
    };

    ThinWebGPUEngine.prototype.beginOcclusionQuery = function (algorithmType: number, query: OcclusionQuery): boolean {
        if (this._lazyClearPending) {
            // a draw in the query that samples the target of the recorded clear would issue it, ending the render pass of the query
            // (see AbstractEngine.lazyClear)
            this._flushLazyClear();
        }
        if (this.compatibilityMode) {
            if (this._occlusionQueryActive) {
                return false;
            }

            const renderPass = this._getCurrentRenderPass();
            if (renderPass && this._occlusionQuery.canBeginQuery(query as number)) {
                // Batched draws issued before the query must not be counted by it.
                this._flushRenderPassCommands();
                renderPass.beginOcclusionQuery(query as number);
                this._occlusionQueryActive = true;
                this._lazyClearQueryOpen = true;
                return true;
            }
        } else {
            this._bundleList.addItem(new WebGPURenderItemBeginOcclusionQuery(query as number));
            this._lazyClearQueryOpen = true;
            return true;
        }

        return false;
    };

    ThinWebGPUEngine.prototype.endOcclusionQuery = function (): ThinWebGPUEngine {
        this._lazyClearQueryOpen = false;
        if (this.compatibilityMode) {
            if (this._occlusionQueryActive) {
                // Batched draws issued while the query was open must be recorded inside it, otherwise the
                // query reports zero samples and the mesh is wrongly considered occluded.
                this._flushRenderPassCommands();
                this._currentRenderPass?.endOcclusionQuery();
                this._occlusionQueryActive = false;
            }
        } else {
            this._bundleList.addItem(new WebGPURenderItemEndOcclusionQuery());
        }
        return this;
    };
}
