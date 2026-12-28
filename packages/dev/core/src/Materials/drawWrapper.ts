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
     * @internal The effects the wrapper took a reference to (see _takeEffect and _holdEffect), one each, the most recently used last: it
     * releases them when disposed, whatever its current effect is
     */
    public _heldEffects: Nullable<Effect[]> = null;
    /**
     * @internal The number of effects a wrapper keeps when it takes a new one: the variants it switches between are not compiled again,
     * and older ones are released (like the variants of a material changed over time)
     */
    public static _MaxTakenEffects = 3;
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

    /**
     * @internal
     * The effect the material (or material and submesh) of the wrapper last looked up in the engine cache: the handle of the request,
     * whose callbacks are not called by the compilation of the effect once this changes (like when the wrapper or its material is disposed,
     * also while the material uses shader hot swapping and the wrapper holds the previous effect). A callback-free lookup clears it, so
     * the wrapper does not retain the effect once it switches to a new variant. See Effect._getFromCache
     */
    public _pendingEffect?: Nullable<Effect>;

    /** @internal The lookup in the engine cache that last set _pendingEffect, which can undo its change only while it still owns it (see Effect._getFromCache) */
    public _pendingLookup?: number;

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
    /** @internal The shared material GPU buffer referenced by the recorded bind groups. */
    public _recordedMaterialBuffer: Nullable<object> = null;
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
     * @param effect The effect to associate with this wrapper.
     * @param defines The defines to associate with this wrapper.
     * @param resetContext If true, resets the draw context (default is true).
     */
    public setEffect(effect: Nullable<Effect>, defines?: Nullable<string | MaterialDefines>, resetContext = true): void {
        if (!resetContext && this.effect !== effect) {
            this.drawContext?._releaseUniformBufferSlots?.();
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
        // The material of the wrapper no longer waits for the effect it requested from the engine cache (also when it uses shader hot swapping
        // and the wrapper still holds the previous effect)
        this._pendingEffect = null;
        this._releaseEffects(immediate);
        this.drawContext?.dispose();
    }

    /**
     * @internal
     * Releases the references the wrapper took, and the one of its current effect if it did not take it (a caller of setEffect gives
     * the wrapper its reference, as before the wrapper took references)
     * @param immediate if the effects should be released immediately or at the end of the next frame
     * @param releaseCurrent false to release only the references the wrapper took
     */
    public _releaseEffects(immediate = false, releaseCurrent = true): void {
        const effects = this._heldEffects ?? [];
        if (releaseCurrent && this.effect && !effects.includes(this.effect)) {
            effects.push(this.effect);
        }
        this._heldEffects = null;
        this.effect = null;
        if (!effects.length) {
            return;
        }
        if (immediate) {
            ReleaseEffects(effects);
        } else {
            ReleaseEffectsLater(effects);
        }
    }

    /**
     * @internal
     * Sets an effect the caller got from engine.createEffect, and gives the wrapper that reference. The wrapper keeps the last effects it
     * took (see _MaxTakenEffects), so that switching back to one (like a material shared by meshes with and without instances) does not
     * compile it again, and releases older ones at the end of the next frame.
     * @param effect The effect to associate with this wrapper, with a reference the caller got for it
     * @param defines The defines to associate with this wrapper.
     * @param resetContext If true, resets the draw context (default is true).
     */
    public _takeEffect(effect: Nullable<Effect>, defines?: Nullable<string | MaterialDefines>, resetContext = true): void {
        if (effect) {
            this._holdEffect(effect);
        }
        this.setEffect(effect, defines, resetContext);
        this._trimHeldEffects();
    }

    /**
     * @internal
     * Takes the reference the caller got from engine.createEffect, without drawing with the effect yet: like a variant a material
     * compiles while it keeps drawing with the previous one (allowShaderHotSwapping), which it requests again until it is ready
     * @param effect The effect to hold
     */
    public _holdEffect(effect: Effect): void {
        const held = (this._heldEffects ??= []);
        const index = held.indexOf(effect);
        if (index !== -1) {
            // the wrapper already holds a reference to the effect: release the one the caller got
            effect.dispose();
            if (index === held.length - 1) {
                return;
            }
            for (let i = index; i < held.length - 1; i++) {
                held[i] = held[i + 1];
            }
            held[held.length - 1] = effect;
        } else {
            held.push(effect);
        }
    }

    /**
     * @internal
     * Gives the references the wrapper took to another wrapper, which keeps one to each effect, and disposes the draw context of this
     * wrapper (like the scratch sub mesh of Material.forceCompilation, whose effect the material keeps for the draws that follow). The
     * target does not draw with them: the references it no longer keeps are released at once, not at the end of the next frame.
     * @param target The wrapper that takes the references
     */
    public _giveEffectsTo(target: DrawWrapper): void {
        const effects = this._heldEffects;
        this._heldEffects = null;
        this.effect = null;
        this.drawContext?.dispose();
        if (effects) {
            for (const effect of effects) {
                if (!effect.isDisposed) {
                    target._holdEffect(effect);
                }
            }
            target._trimHeldEffects(true);
        }
    }

    // Drops the effects the engine released with its cache (engine.releaseEffects), and releases the oldest ones beyond
    // _MaxTakenEffects, at the end of the next frame unless releaseNow, but the current effect
    private _trimHeldEffects(releaseNow = false): void {
        const held = this._heldEffects;
        if (!held) {
            return;
        }
        let count = 0;
        for (const heldEffect of held) {
            if (!heldEffect.isDisposed) {
                held[count++] = heldEffect;
            }
        }
        held.length = count;
        let excess = count - DrawWrapper._MaxTakenEffects;
        if (excess <= 0) {
            return;
        }
        const released: Effect[] = [];
        count = 0;
        for (const heldEffect of held) {
            if (excess > 0 && heldEffect !== this.effect) {
                released.push(heldEffect);
                excess--;
            } else {
                held[count++] = heldEffect;
            }
        }
        held.length = count;
        if (releaseNow) {
            ReleaseEffects(released);
        } else {
            ReleaseEffectsLater(released);
        }
    }
}

// an effect the engine released with its cache (engine.releaseEffects) is not released again
function ReleaseEffects(effects: Effect[]): void {
    for (const effect of effects) {
        if (!effect.isDisposed) {
            effect.dispose();
        }
    }
}

// at the end of the next frame: the frame in progress can still draw with the effects
function ReleaseEffectsLater(effects: Effect[]): void {
    TimingTools.SetImmediate(() => {
        effects[0].getEngine().onEndFrameObservable.addOnce(() => ReleaseEffects(effects));
    });
}
