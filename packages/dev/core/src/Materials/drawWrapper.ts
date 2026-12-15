import { type IDrawContext } from "../Engines/IDrawContext";
import { type IMaterialContext } from "../Engines/IMaterialContext";
import { type Nullable } from "../types";

import { type AbstractEngine } from "../Engines/abstractEngine";
import { type Effect } from "./effect";
import { type MaterialDefines } from "./materialDefines";
import { TimingTools } from "core/Misc/timingTools";

/**
 * Wrapper for an effect and its associated material context and draw context.
 * This class is meant to encapsulate the effect and its related contexts, allowing for easier management of rendering states.
 */
export class DrawWrapper {
    /**
     * The effect associated with this wrapper.
     */
    public effect: Nullable<Effect>;
    /**
     * @internal The other effects the wrapper holds a reference to until it is disposed: the ones setEffect replaced, so that it can switch
     * back to one (like a material shared by meshes with and without instances) without compiling it again, and a variant compiling
     * (see _holdEffect)
     */
    public _heldEffects: Nullable<Effect[]> = null;
    /**
     * The defines associated with this wrapper.
     */
    public defines: Nullable<string | MaterialDefines>;
    /**
     * The material context associated with this wrapper.
     */
    public materialContext?: IMaterialContext;
    /**
     * The draw context associated with this wrapper.
     */
    public drawContext?: IDrawContext;

    /**
     * @internal
     * Specifies if the effect was previously ready
     */
    public _wasPreviouslyReady = false;

    /**
     * @internal
     * Forces the code from bindForSubMesh to be fully run the next time it is called
     */
    public _forceRebindOnNextCall = true;

    /**
     * @internal
     * Specifies if the effect was previously using instances
     */
    public _wasPreviouslyUsingInstances: Nullable<boolean> = null;

    /** @internal What the draw last recorded by a snapshot was rendered with: the draw is encoded again while they did not change */
    public _recordedMaterial: Nullable<object> = null;
    /** @internal */
    public _recordedMaterialVersion = -1;
    /** @internal */
    public _recordedTexturesVersion = -1;
    /** @internal */
    public _recordedWorldFlag = -1;
    /** @internal */
    public _recordedVisibility = -1;
    /** @internal */
    public _recordedStart = -1;
    /** @internal */
    public _recordedCount = -1;
    /** @internal The vertex range, which unindexed and point draws use */
    public _recordedVerticesStart = -1;
    /** @internal */
    public _recordedVerticesCount = -1;
    /** @internal The plain fields its material applies to the pipeline state when it binds (Material._getPipelineStateKey) */
    public _recordedMaterialState = -1;
    /** @internal */
    public _recordedZOffset = 0;
    /** @internal */
    public _recordedZOffsetUnits = 0;
    /** @internal The states the draw inherited from the engine (see AbstractEngine._keepInheritedState) */
    public _recordedEngineState: Nullable<number[]> = null;
    /**
     * @internal What its domain and its render pass set in its full draws: the culling a shadow generator forces and the texture of its
     * alpha test, and the culling, object ID and mesh-blending tag the geometry rendering of the pass writes
     */
    public _recordedDomainState = 0;
    /** @internal The effective fill mode (Mesh._getRenderingFillMode), which sets the topology and the index buffer of a wireframe */
    public _recordedFillMode = -1;
    /** @internal The effective side orientation, which _preBind turns into the culling and front face state */
    public _recordedOrientation = -1;
    /** @internal Whether its full draw reversed the culling (Material._preBind): a draw encoded again sets the same states */
    public _recordedReverse = false;
    /** @internal The index buffer the draw uses, null for an unindexed mesh */
    public _recordedIndexBuffer: Nullable<object> = null;
    /**
     * @internal The scene uniform buffer bound by the recorded bind groups: a scene rendered more than once in a frame (a render target
     * of two active cameras) takes another one for each render, on the same draw contexts
     */
    public _recordedSceneUbo: Nullable<object> = null;
    /**
     * @internal The vertex buffers of the geometry and of the thin instances, each with the GPU buffer it binds, where it is read and
     * its hash code (the vertex layout of the pipeline)
     */
    public _recordedVertexBuffers: Nullable<Array<Nullable<object> | number>> = null;
    /** @internal */
    public _recordedInstances = -1;
    /** @internal The shadow map and the buffer the generator binds to receivers, for each light the draw was recorded with: they are in its bind groups */
    public _recordedLights: Nullable<Array<Nullable<object>>> = null;

    /**
     * Retrieves the effect from a DrawWrapper or Effect instance.
     * @param effect The effect or DrawWrapper instance to retrieve the effect from.
     * @returns The effect associated with the given instance, or null if not found.
     */
    public static GetEffect(effect: Effect | DrawWrapper): Nullable<Effect> {
        return (effect as Effect).getPipelineContext === undefined ? (effect as DrawWrapper).effect : (effect as Effect);
    }

    /**
     * Creates a new DrawWrapper instance.
     * Note that drawContext is always created (but may end up being undefined if the engine doesn't need draw contexts), but materialContext is optional.
     * @param engine The engine to create the draw wrapper for.
     * @param createMaterialContext If true, creates a material context for this wrapper (default is true).
     */
    constructor(engine: AbstractEngine, createMaterialContext = true) {
        this.effect = null;
        this.defines = null;
        this.drawContext = engine.createDrawContext();
        if (createMaterialContext) {
            this.materialContext = engine.createMaterialContext();
        }
    }

    /**
     * Sets the effect and its associated defines for this wrapper.
     * The wrapper takes the reference to the effect the caller got from engine.createEffect, and releases it when disposed, along with
     * the effects it replaced.
     * @param effect The effect to associate with this wrapper.
     * @param defines The defines to associate with this wrapper.
     * @param resetContext If true, resets the draw context (default is true).
     */
    public setEffect(effect: Nullable<Effect>, defines?: Nullable<string | MaterialDefines>, resetContext = true): void {
        const current = this.effect;
        if (!resetContext && current !== effect) {
            this.drawContext?._releaseUniformBufferSlots?.();
        }
        if (effect && (effect === current || this._unholdEffect(effect))) {
            this._releaseExtraReference(effect);
        }
        if (current && current !== effect && !current.isDisposed) {
            (this._heldEffects ??= []).push(current);
        }
        this.effect = effect;
        if (defines !== undefined) {
            this.defines = defines;
        }
        if (resetContext) {
            this.drawContext?.reset();
        }
    }

    /**
     * @internal
     * Replaces the draw context with a new one created by the engine, keeping its instancing setting.
     * After a context restoration, the old draw context can still hold resources of the lost device (in WebGPU,
     * the indirect draw buffer used for instanced draws, and the buffer manager that created it).
     * @param engine The engine to create the new draw context with.
     */
    public _recreateDrawContext(engine: AbstractEngine): void {
        const oldContext = this.drawContext;
        if (!oldContext) {
            return;
        }
        const useInstancing = oldContext.useInstancing;
        oldContext.dispose();
        this.drawContext = engine.createDrawContext();
        if (this.drawContext && useInstancing) {
            this.drawContext.useInstancing = true;
        }
    }

    /**
     * Disposes the effect wrapper and its resources
     * @param immediate if the effect should be disposed immediately or on the next frame.
     * If dispose() is not called during a scene or engine dispose, we want to delay the dispose of the underlying effect. Mostly to give a chance to user code to reuse the effect in some way.
     */
    public dispose(immediate = false): void {
        this._releaseEffects(immediate);
        this.drawContext?.dispose();
    }

    /**
     * @internal
     * Releases the references the wrapper holds to its effect and to the effects it replaced
     * @param immediate if the effects should be released immediately or at the end of the next frame
     */
    public _releaseEffects(immediate = false): void {
        const effects = this._heldEffects ?? [];
        if (this.effect) {
            effects.push(this.effect);
        }
        this._heldEffects = null;
        this.effect = null;
        if (!effects.length) {
            return;
        }
        const release = () => {
            for (const effect of effects) {
                // an effect the engine released with its cache (engine.releaseEffects) is not released again
                if (!effect.isDisposed) {
                    effect.dispose();
                }
            }
        };
        if (immediate) {
            release();
        } else {
            TimingTools.SetImmediate(() => {
                effects[0].getEngine().onEndFrameObservable.addOnce(release);
            });
        }
    }

    /**
     * @internal
     * Takes the reference the caller got to an effect the wrapper does not draw with yet: a variant a material compiles while it keeps
     * drawing with the previous one (allowShaderHotSwapping), which it requests again from the engine cache until it is ready
     * @param effect The effect to hold
     */
    public _holdEffect(effect: Effect): void {
        if (effect === this.effect || this._heldEffects?.includes(effect)) {
            this._releaseExtraReference(effect);
        } else {
            (this._heldEffects ??= []).push(effect);
        }
    }

    // The wrapper already holds a reference to the effect: gives back the one the caller got from engine.createEffect (never the one
    // of the wrapper, should a caller pass an effect it did not request again)
    private _releaseExtraReference(effect: Effect): void {
        if (effect._refCount > 1) {
            effect.dispose();
        }
    }

    private _unholdEffect(effect: Effect): boolean {
        const held = this._heldEffects;
        const index = held ? held.indexOf(effect) : -1;
        if (index === -1) {
            return false;
        }
        held![index] = held![held!.length - 1];
        held!.pop();
        return true;
    }
}
