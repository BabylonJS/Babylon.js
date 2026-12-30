import { Observable, type Observer } from "../Misc/observable";
import { type Nullable } from "../types";
import { type Scene } from "../scene";
import { type SubMesh } from "../Meshes/subMesh";
import { type Material } from "./material";
import { type IEffectCreationOptions, Effect } from "./effect";
import { type AbstractMesh } from "../Meshes/abstractMesh";
import { type Node } from "../node";
import { type ShadowGenerator } from "../Lights/Shadows/shadowGenerator";
import { RandomGUID } from "../Misc/guid";
import { DrawWrapper } from "./drawWrapper";
import { EngineStore } from "../Engines/engineStore";
import { ShaderLanguage } from "./shaderLanguage";
import { Logger } from "../Misc/logger";
import { type UniformBuffer } from "./uniformBuffer";
import { type MaterialDefines } from "./materialDefines";

/**
 * Options to be used when creating a shadow depth material
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export interface IIOptionShadowDepthMaterial {
    /** Variables in the vertex shader code that need to have their names remapped.
     * The format is: ["var_name", "var_remapped_name", "var_name", "var_remapped_name", ...]
     * "var_name" should be either: worldPos or vNormalW
     * So, if the variable holding the world position in your vertex shader is not named worldPos, you must tell the system
     * the name to use instead by using: ["worldPos", "myWorldPosVar"] assuming the variable is named myWorldPosVar in your code.
     * If the normal must also be remapped: ["worldPos", "myWorldPosVar", "vNormalW", "myWorldNormal"]
     * WGSL shaders declaring a vNormalW varying default to vertexOutputs.vNormalW unless a vNormalW variable exists or is explicitly remapped.
     */
    remappedVariables?: string[];

    /** Set standalone to true if the base material wrapped by ShadowDepthMaterial is not used for a regular object but for depth shadow generation only */
    standalone?: boolean;

    /** Set doNotInjectCode if the specific shadow map generation code is already implemented by the material. That will prevent this code to be injected twice by ShadowDepthWrapper */
    doNotInjectCode?: boolean;
}

class MapMap<Ka, Kb, V> {
    readonly mm = new Map<Ka, Map<Kb, V>>();

    get(a: Ka, b: Kb): V | undefined {
        const m = this.mm.get(a);
        if (m !== undefined) {
            return m.get(b);
        }
        return undefined;
    }

    set(a: Ka, b: Kb, v: V): void {
        let m = this.mm.get(a);
        if (m === undefined) {
            this.mm.set(a, (m = new Map()));
        }
        m.set(b, v);
    }
}

// the depth effect of a sub mesh in a render pass of a shadow map: its draw wrapper, the effect of the base material it is built from,
// and the shadow map defines it is built with
type DepthPass = { drawWrapper: DrawWrapper; sourceEffect: Nullable<Effect>; depthDefines: string };

/**
 * Class that can be used to wrap a base material to generate accurate shadows when using custom vertex/fragment code in the base material
 */
export class ShadowDepthWrapper {
    private _scene: Scene;
    private _options?: IIOptionShadowDepthMaterial;
    private _baseMaterial: Material;
    private _onEffectCreatedObserver: Nullable<Observer<{ effect: Effect; subMesh: Nullable<SubMesh> }>>;
    // the effect of the base material for a sub mesh, the render pass it was created for, and the uniform buffer of the material it was created with
    private _subMeshToEffect: Map<Nullable<SubMesh>, [Effect, number | undefined, UniformBuffer]>;
    // for a material bound in place of the base material: whether its uniform buffer can be bound to an effect compiled for the
    // layout of the base material buffer it was compared with
    private _boundBufferStates = new WeakMap<Material, [UniformBuffer, UniformBuffer, boolean]>();
    // a render pass of the wrapper, to create the effect of the base material again when the pass it was created for draws another material
    private _renderPassId: number | undefined;
    // uniform buffer of the base material for which a draw slot was last reset, per sub mesh and render pass
    private _renderPassUniformBuffers = new WeakMap<SubMesh, Map<number, UniformBuffer>>();
    // standalone: the effect of the base material in each draw slot, and the uniform buffer it was created with, per sub mesh and render
    // pass (each shadow map pass has its own slot, with defines that can differ)
    private _standaloneEffects = new WeakMap<SubMesh, Map<number, [Effect, UniformBuffer]>>();
    // materials found binding no uniform buffer to the Material block at draw time, warned about once
    private _unboundMaterials = new WeakSet<Material>();
    // a base material keeping its effect itself (storeEffectOnSubMeshes false): the uniform buffer each effect it notified was created
    // with, and the last buffer notified (see _getBaseEffect)
    private _materialEffects = new WeakMap<Effect, UniformBuffer>();
    private _materialUniformBuffer: Nullable<UniformBuffer> = null;
    // the depth effect of each render pass of a shadow map (the faces of a cube map have their own pass), key is (subMesh + shadowGenerator)
    private _subMeshToDepthWrapper: MapMap<Nullable<SubMesh>, ShadowGenerator, Array<DepthPass | undefined>>;
    // the token of the code of the depth effects built from an effect of the base material, in the effect cache of the engine
    private _sourceEffectTokens = new WeakMap<Effect, string>();
    // the meshes the wrapper keeps something for, watched to release it when they are disposed
    private _meshes: Map<AbstractMesh, Nullable<Observer<Node>>>;
    // releases the depth effects of a render pass released by the engine (see _releaseRenderPass)
    private _releaseRenderPassObserver: Nullable<Observer<number>> = null;
    // the materials that use this wrapper
    private _users = new Set<Material>();

    /**
     * Set when the base material only exists for the wrapper: it is disposed with the last user of the wrapper
     * @internal
     */
    public _ownsBaseMaterial = false;

    /** Gets the standalone status of the wrapper */
    public get standalone(): boolean {
        return this._options?.standalone ?? false;
    }

    /** Gets the base material the wrapper is built upon */
    public get baseMaterial(): Material {
        return this._baseMaterial;
    }

    /** Gets the doNotInjectCode status of the wrapper */
    public get doNotInjectCode(): boolean {
        return this._options?.doNotInjectCode ?? false;
    }

    /**
     * Instantiate a new shadow depth wrapper.
     * It works by injecting some specific code in the vertex/fragment shaders of the base material and is used by a shadow generator to
     * generate the shadow depth map. For more information, please refer to the documentation:
     * https://doc.babylonjs.com/features/featuresDeepDive/lights/shadows
     * @param baseMaterial Material to wrap
     * @param scene Define the scene the material belongs to
     * @param options Options used to create the wrapper
     */
    constructor(baseMaterial: Material, scene?: Scene, options?: IIOptionShadowDepthMaterial) {
        this._baseMaterial = baseMaterial;
        this._scene = scene ?? <Scene>EngineStore.LastCreatedScene;
        this._options = options;

        this._subMeshToEffect = new Map();
        this._subMeshToDepthWrapper = new MapMap();
        this._meshes = new Map();

        // Register for onEffectCreated to store the effect of the base material when it is (re)generated. This effect will be used
        // to create the depth effect later on
        this._onEffectCreatedObserver = this._baseMaterial.onEffectCreatedObservable.add((params: { effect: Effect; subMesh: Nullable<SubMesh> }) => {
            const mesh = params.subMesh?.getMesh();
            if (mesh) {
                this._watchMesh(mesh);
            }

            const uniformBuffer = this._baseMaterial._uniformBuffer;
            if (!this._baseMaterial._storeEffectOnSubMeshes) {
                // the material switches between the variants of the meshes sharing it (vertex colors, bones...) and notifies each switch:
                // a variant is not a new source for the other meshes, whose depth effects are built again when their own source changes
                // (see _makeEffect), but a new layout releases them all
                if (this._materialUniformBuffer && this._materialUniformBuffer !== uniformBuffer) {
                    for (const subMesh of this._subMeshToDepthWrapper.mm.keys()) {
                        this._deleteDepthWrapperEffect(subMesh);
                    }
                }
                this._materialUniformBuffer = uniformBuffer;
                this._materialEffects.set(params.effect, uniformBuffer);
                return;
            }
            if (!params.subMesh) {
                // nothing is drawn without a sub mesh (forceCompilation of some materials): a record would keep the observer of the
                // render pass releases for good
                return;
            }

            const renderPassId = this._scene.getEngine().currentRenderPassId;
            if (this.standalone) {
                let slots = this._standaloneEffects.get(params.subMesh);
                if (!slots) {
                    slots = new Map();
                    this._standaloneEffects.set(params.subMesh, slots);
                }
                // the depth effect of each shadow generator is built again if the effect of its pass changes (see _makeEffect)
                slots.set(renderPassId, [params.effect, uniformBuffer]);
            }
            const previous = this._subMeshToEffect.get(params.subMesh);
            if (previous?.[0] !== params.effect || previous[2] !== uniformBuffer) {
                // standalone: a new variant in one pass rebuilds the depth effect of its generators only (see _makeEffect), but a new
                // layout releases them all
                if (!this.standalone || previous?.[2] !== uniformBuffer) {
                    this._deleteDepthWrapperEffect(params.subMesh);
                }
                this._subMeshToEffect.set(params.subMesh, [params.effect, renderPassId, uniformBuffer]);
                // the render pass recorded must not outlive its release (see _releaseRenderPass)
                this._watchRenderPasses();
            }
        });
    }

    // The effect of the base material the depth effect of a sub mesh is built from, the render pass it was created for, and the uniform
    // buffer of the material it was created with. A base material that keeps its effect itself (storeEffectOnSubMeshes false, as a
    // ShaderMaterial can) creates it once for all the sub meshes and passes it is made ready for with the same defines, notifying it for
    // the first sub mesh only: its current effect is the source of the sub mesh it was last made ready for, with no render pass of its
    // own (it does not depend on the pass it is made ready in). Meshes needing other defines (vertex colors, bones...) switch it to
    // their variant when made ready: the material is made ready for the sub mesh before this is read (see _isBaseEffectUpToDate)
    private _getBaseEffect(subMesh: Nullable<SubMesh>): [Effect, number | undefined, UniformBuffer] | undefined {
        if (this._baseMaterial._storeEffectOnSubMeshes) {
            return this._subMeshToEffect.get(subMesh);
        }
        const effect = this._baseMaterial._getDrawWrapper().effect;
        const uniformBuffer = effect && this._materialEffects.get(effect);
        return effect && uniformBuffer ? [effect, undefined, uniformBuffer] : undefined;
    }

    private _watchRenderPasses(): void {
        const engine = this._scene.getEngine();
        this._releaseRenderPassObserver ??= (engine._onReleaseRenderPassObservable ??= new Observable<number>()).add((renderPassId) => this._releaseRenderPass(renderPassId));
    }

    // Releases what the wrapper keeps for the sub meshes of a mesh when the mesh is disposed. A mesh is watched as soon as the wrapper
    // keeps something for one of its sub meshes, a notified effect or a depth effect: a base material that keeps its effect itself
    // notifies it for the first sub mesh made ready only, the other casters sharing it get their depth effects without a notification
    private _watchMesh(mesh: AbstractMesh): void {
        if (this._meshes.has(mesh)) {
            return;
        }
        this._meshes.set(
            mesh,
            mesh.onDisposeObservable.add(() => {
                this._meshes.delete(mesh);
                for (const subMesh of this._subMeshToEffect.keys()) {
                    if (subMesh?.getMesh() === mesh) {
                        this._subMeshToEffect.delete(subMesh);
                    }
                }
                for (const subMesh of this._subMeshToDepthWrapper.mm.keys()) {
                    if (subMesh?.getMesh() === mesh) {
                        this._deleteDepthWrapperEffect(subMesh);
                    }
                }
                this._stopWatchingRenderPassesIfIdle();
            })
        );
    }

    // The engine does not use a released render pass id again: a shadow map that is recreated (after a size change for instance)
    // releases its passes and gets new ones, a disposed shadow map releases its passes. The depth effects of a released pass are
    // released the way the engine releases the draw wrappers of the pass (DrawWrapper.dispose): at the end of the next frame, so that
    // a recreated map takes them again from the effect cache instead of compiling them again. An effect of the base material recorded
    // for a released pass (a disposed camera, possibly before any shadow map is checked) is forgotten: it is created again in a pass of
    // the wrapper when needed (see _isBaseEffectUpToDate), or recorded again when a camera pass notifies it. An effect the base material
    // keeps itself is not recorded per pass (see _getBaseEffect)
    private _releaseRenderPass(renderPassId: number): void {
        for (const [subMesh, entries] of this._subMeshToDepthWrapper.mm) {
            for (const [shadowGenerator, passes] of entries) {
                const pass = passes[renderPassId];
                if (pass) {
                    pass.drawWrapper.dispose();
                    passes[renderPassId] = undefined;
                    if (!passes.some((other) => other)) {
                        entries.delete(shadowGenerator);
                    }
                }
            }
            if (!entries.size) {
                this._subMeshToDepthWrapper.mm.delete(subMesh);
            }
        }
        for (const [subMesh, origEffectAndRenderPassId] of this._subMeshToEffect) {
            if (origEffectAndRenderPassId[1] === renderPassId) {
                this._subMeshToEffect.delete(subMesh);
            }
        }
        // what is kept per render pass for the sub meshes of the meshes watched, including the ones that share the effect of a material
        // keeping it itself without being recorded
        for (const mesh of this._meshes.keys()) {
            for (const subMesh of mesh.subMeshes ?? []) {
                this._standaloneEffects.get(subMesh)?.delete(renderPassId);
                this._renderPassUniformBuffers.get(subMesh)?.delete(renderPassId);
            }
        }
        this._stopWatchingRenderPassesIfIdle();
    }

    // The engine keeps its observers as long as it lives: the wrapper only watches the release of render passes while it keeps depth
    // effects or effects recorded for a render pass, so that a wrapper whose meshes are all disposed can be collected without being
    // disposed
    private _stopWatchingRenderPassesIfIdle(): void {
        if (!this._subMeshToDepthWrapper.mm.size && !this._subMeshToEffect.size && this._releaseRenderPassObserver) {
            this._scene.getEngine()._onReleaseRenderPassObservable?.remove(this._releaseRenderPassObserver);
            this._releaseRenderPassObserver = null;
        }
    }

    // Gets the token of the depth effects built from an effect of the base material: they share their code, and so their compiled
    // effect when their defines are the same (the passes of a shadow map, a map recreated with new passes). A new source effect gets
    // a new token, so that a source whose code changes with the same defines does not get the depth effect compiled from the code
    // of the previous one
    private _getSourceEffectToken(sourceEffect: Effect): string {
        let token = this._sourceEffectTokens.get(sourceEffect);
        if (!token) {
            token = RandomGUID();
            this._sourceEffectTokens.set(sourceEffect, token);
        }
        return token;
    }

    private _deleteDepthWrapperEffect(subMesh: Nullable<SubMesh>): void {
        const depthWrapperEntries = this._subMeshToDepthWrapper.mm.get(subMesh);
        if (depthWrapperEntries) {
            // release the depth effects (each pass holds a reference to its own) and the draw contexts of the passes: an effect shared
            // with the depth entries of other casters stays alive, while the draw context of this entry is not used any more
            depthWrapperEntries.forEach((passes) => {
                for (const pass of passes) {
                    pass?.drawWrapper.dispose(true);
                }
            });
            this._subMeshToDepthWrapper.mm.delete(subMesh); // trigger a depth effect recreation
            this._stopWatchingRenderPassesIfIdle();
        }
    }

    /**
     * Gets the effect to use to generate the depth map
     * @param subMesh subMesh to get the effect for
     * @param shadowGenerator shadow generator to get the effect for
     * @param passIdForDrawWrapper Id of the pass for which the effect from the draw wrapper must be retrieved from
     * @returns the effect to use to generate the depth map for the subMesh + shadow generator specified
     */
    public getEffect(subMesh: Nullable<SubMesh>, shadowGenerator: ShadowGenerator, passIdForDrawWrapper: number): Nullable<DrawWrapper> {
        // the depth effect of the pass is made by isReadyForSubMesh, called for that pass before the sub mesh is drawn in it
        const passes = this._subMeshToDepthWrapper.mm.get(subMesh)?.get(shadowGenerator);
        if (!passes) {
            return null;
        }
        let pass = passes[passIdForDrawWrapper];
        if (!pass) {
            // a pass not made ready yet gets its own draw wrapper, with the depth effect of another pass of the shadow generator until
            // isReadyForSubMesh checks it for its own source: the pass holds a reference to that effect, as to the one it builds
            const other = passes.find((candidate) => candidate?.drawWrapper.effect);
            pass = passes[passIdForDrawWrapper] = {
                drawWrapper: new DrawWrapper(this._scene.getEngine()),
                sourceEffect: other?.sourceEffect ?? null,
                depthDefines: other?.depthDefines ?? "",
            };
            const effect = other?.drawWrapper.effect;
            if (effect) {
                // a reference of its own, which the wrapper releases when disposed, even once it draws with the depth effect it builds
                effect._refCount++;
                pass.drawWrapper._takeEffect(effect, other.drawWrapper.defines);
            }
        }
        return pass.drawWrapper;
    }

    /**
     * Invalidates cached vertex bindings for this submesh without releasing shadow draw resources.
     * @param subMesh defines the submesh whose shadow draws must be invalidated
     * @internal
     */
    public _invalidateVertexBuffers(subMesh: SubMesh): void {
        const entries = this._subMeshToDepthWrapper.mm.get(subMesh);
        if (!entries) {
            return;
        }

        for (const passes of entries.values()) {
            for (const pass of passes) {
                pass?.drawWrapper.drawContext?._invalidateVertexBuffers?.();
            }
        }
    }

    /**
     * Specifies that the submesh is ready to be used for depth rendering
     * @param subMesh submesh to check
     * @param defines the list of defines to take into account when checking the effect
     * @param shadowGenerator combined with subMesh, it defines the effect to check
     * @param useInstances specifies that instances should be used
     * @param passIdForDrawWrapper Id of the pass for which the draw wrapper should be created
     * @returns a boolean indicating that the submesh is ready or not
     */
    public isReadyForSubMesh(subMesh: SubMesh, defines: string[], shadowGenerator: ShadowGenerator, useInstances: boolean, passIdForDrawWrapper: number): boolean {
        if (this.standalone) {
            // the base material creates its effect in the draw slot of the shadow map pass, for a mesh drawn with another material: adding
            // a plugin to the base material does not reset that slot, which keeps the effect of the previous layout (see _isBaseEffectUpToDate).
            // Each shadow map pass has its own slot, checked on its own
            const renderPassId = this._scene.getEngine().currentRenderPassId;
            const slotEffect = this._standaloneEffects.get(subMesh)?.get(renderPassId);
            if (slotEffect && slotEffect[1] !== this._baseMaterial._uniformBuffer) {
                this._resetDrawSlotOnce(subMesh, renderPassId);
            }
            // will ensure the effect is (re)created for the base material
            if (!this._baseMaterial.isReadyForSubMesh(subMesh.getMesh(), subMesh, useInstances)) {
                return false;
            }
        } else if (!this._isBaseEffectUpToDate(subMesh, useInstances) || this._getBoundBufferState(subMesh, true) !== true) {
            return false;
        }

        return this._makeEffect(subMesh, defines, shadowGenerator, passIdForDrawWrapper)?.isReady() ?? false;
    }

    // Adding a plugin to the material recreates its uniform buffer, with a layout that can move the uniforms of the effect (a plugin
    // that sorts ahead of an existing one shifts its uniforms): the effect and its depth effect read the previous layout. The camera
    // pass, which usually creates the effect again, may not draw the caster any more (it can stay in the render list of the shadow
    // generator while masked out of the camera): create the effect again here (isReadyForSubMesh builds the layout first), in the
    // render pass the previous one was created for if the base material still draws the sub mesh there, else in a pass of the wrapper:
    // the draw slot of a pass belongs to the material that pass draws (the camera material may have been swapped, while the base
    // material stays the material of the shadow map pass), which could otherwise take the effect and defines of the base material as
    // its own. The draw cache of the previous pass has been reset with the buffer, so the instancing flag of the shadow map is used: if
    // the camera pass draws the caster with another one, it creates the effect once more. The material does not reset the slot of the
    // pass of the wrapper (the base material is not the material of that pass), which keeps the effect of the previous layout: it is
    // reset here, once per new buffer (not on each retry, which would drop an effect being compiled). An effect that has not been
    // created yet is created in the pass of the wrapper as well: the shadow map can be checked before any camera pass draws the caster
    // (forceCompilation before the first frame), and the camera may never draw the base material (a material set for the shadow map pass)
    private _isBaseEffectUpToDate(subMesh: SubMesh, useInstances: boolean): boolean {
        const engine = this._scene.getEngine();
        if (!this._baseMaterial._storeEffectOnSubMeshes) {
            // the effect of a material keeping it itself is the variant of the sub mesh it was last made ready for (see _getBaseEffect):
            // make it ready for this one (nothing is created again while its defines stay the same), in the pass of the wrapper, where
            // no draw slot of the sub mesh is used. A material that is not ready (a texture still loading) may not have switched to the
            // variant of the sub mesh: its effect can be the variant of another mesh. A material that picks its shader from
            // engine.currentRenderPassId (customShaderNameResolve) sees the pass of the wrapper here, not the pass of a camera: the depth
            // effect is built from the variant it gives outside the camera passes, which a camera may never draw
            this._renderPassId ??= engine.createRenderPassId(`ShadowDepthWrapper - ${this._baseMaterial.name}`);
            const currentRenderPassId = engine.currentRenderPassId;
            engine.currentRenderPassId = this._renderPassId;
            let isReady: boolean;
            try {
                isReady = this._baseMaterial.isReadyForSubMesh(subMesh.getMesh(), subMesh, useInstances);
            } finally {
                engine.currentRenderPassId = currentRenderPassId;
            }
            return isReady && this._getBaseEffect(subMesh)?.[2] === this._baseMaterial._uniformBuffer;
        }

        const origEffectAndRenderPassId = this._getBaseEffect(subMesh);
        if (origEffectAndRenderPassId?.[2] === this._baseMaterial._uniformBuffer) {
            return true;
        }

        let renderPassId = origEffectAndRenderPassId?.[1];
        if (renderPassId === undefined || (renderPassId !== this._renderPassId && subMesh.getMaterial(false, renderPassId) !== this._baseMaterial)) {
            this._renderPassId ??= engine.createRenderPassId(`ShadowDepthWrapper - ${this._baseMaterial.name}`);
            renderPassId = this._renderPassId;
        }
        if (renderPassId === this._renderPassId) {
            this._resetDrawSlotOnce(subMesh, renderPassId);
        }

        const currentRenderPassId = engine.currentRenderPassId;
        engine.currentRenderPassId = renderPassId;
        try {
            this._baseMaterial.isReadyForSubMesh(subMesh.getMesh(), subMesh, useInstances);
        } finally {
            engine.currentRenderPassId = currentRenderPassId;
        }

        // the effect created with the new uniform buffer has been recorded by the onEffectCreated observer
        return this._getBaseEffect(subMesh)?.[2] === this._baseMaterial._uniformBuffer;
    }

    // Resets the draw slot of the sub mesh in a render pass the base material creates its effect in without being the material of that
    // pass, once per new uniform buffer of the base material and per pass: not on each retry, which would drop an effect being compiled,
    // and not once for all the passes, as a pass that resets its slot while the material is not ready may never be checked again
    private _resetDrawSlotOnce(subMesh: SubMesh, renderPassId: number): void {
        let uniformBuffers = this._renderPassUniformBuffers.get(subMesh);
        if (!uniformBuffers) {
            uniformBuffers = new Map();
            this._renderPassUniformBuffers.set(subMesh, uniformBuffers);
        }
        if (uniformBuffers.get(renderPassId) !== this._baseMaterial._uniformBuffer) {
            uniformBuffers.set(renderPassId, this._baseMaterial._uniformBuffer);
            subMesh.resetDrawCache(renderPassId);
        }
    }

    // The shadow generator binds the material of its render pass, which can differ from the base material the shader comes from
    // (setMaterialForRenderPass). The depth effect is built from the shaders of the base material: when the base material binds a
    // uniform buffer to their "Material" block, the bound material must bind one with the same layout. Returns true when the sub mesh
    // can be drawn (nothing to check, matching layouts, or no buffer the material binds itself: one can be bound by an observer of the
    // draw, which is checked then, see _startMaterialBlockCheck), false when it cannot be before the materials change (a layout that
    // differs), and null when it is not known yet because a layout is not final. A layout is final once its
    // buffer is created (not every material sets _uniformBufferLayoutBuilt): the managed buffer of the bound material is built here
    // when buildLayout is set (adding a plugin recreates the buffer, and the material may never go through its own isReadyForSubMesh),
    // an explicit buffer is completed by its owner. A buffer that is not a uniform buffer binds nothing. Only final layouts are compared
    // and cached
    private _getBoundBufferState(subMesh: SubMesh, buildLayout: boolean): Nullable<boolean> {
        const material = subMesh.getMaterial();
        if (!material || material === this._baseMaterial || !this._getBaseEffect(subMesh)) {
            return true;
        }

        // without uniform buffers, materials set the uniforms of the block one by one
        const requiredBuffer = this._baseMaterial._getMaterialBlockUniformBuffer();
        if (!requiredBuffer?.useUbo) {
            return true;
        }

        let boundBuffer = material._getMaterialBlockUniformBuffer();
        if (!boundBuffer?.useUbo) {
            boundBuffer = null;
        } else if (boundBuffer === material._uniformBuffer && !boundBuffer.getBuffer()) {
            if (!buildLayout) {
                return null;
            }
            material.buildUniformLayout();
        }
        if (!boundBuffer) {
            return true;
        }
        if (!requiredBuffer.getBuffer() || !boundBuffer.getBuffer()) {
            return null;
        }

        let state = this._boundBufferStates.get(material);
        if (state?.[0] !== requiredBuffer || state[1] !== boundBuffer) {
            state = [requiredBuffer, boundBuffer, boundBuffer._hasCompatibleLayout(requiredBuffer)];
            this._boundBufferStates.set(material, state);
            if (!state[2]) {
                Logger.Warn(
                    `ShadowDepthWrapper: the material "${material.name}" has a uniform buffer layout that does not match the one of the material "${this._baseMaterial.name}" the depth effect is built from, "${subMesh.getMesh().name}" is not rendered in the shadow map`
                );
            }
        }

        return state[2];
    }

    /**
     * Starts checking, before the material bound in the current render pass is bound for a shadow map draw, that a buffer gets bound to
     * the Material block of the depth effect when that material binds none of its own the wrapper can see (a ShaderMaterial without a
     * "Material" uniform buffer, a material without uniform buffers): an observer of the draw can bind one
     * (ShadowGenerator.onBeforeShadowMapRenderObservable). Nothing is checked otherwise, nor when the linked depth program does not
     * have the block (its declaration is compiled out of the selected variant): no buffer is needed then
     * @param subMesh the sub mesh drawn
     * @param effect the depth effect it is drawn with
     * @returns true if the binding must be checked with _endMaterialBlockCheck once the observers have run
     * @internal
     */
    public _startMaterialBlockCheck(subMesh: SubMesh, effect: Effect): boolean {
        const material = subMesh.getMaterial();
        if (!material || material === this._baseMaterial || this.standalone || !this._baseMaterial._getMaterialBlockUniformBuffer()?.useUbo) {
            return false;
        }
        if (material._getMaterialBlockUniformBuffer()?.useUbo) {
            return false;
        }
        // the material bound for the pass has no Material buffer the wrapper can see: one must be bound during the draw only if the
        // depth program has the block, which the variant of the source material's shaders it is built from may compile out
        if (!effect._isUniformBlockActive("Material")) {
            return false;
        }
        effect._forgetUniformBufferBinding("Material");
        return true;
    }

    /**
     * Ends the check started by _startMaterialBlockCheck, after the material and the observers of the draw have run: without a buffer
     * bound to the Material block, the depth effect would read the buffer of another draw, so the sub mesh must not be drawn
     * @param subMesh the sub mesh drawn
     * @param material the material bound for the draw, selected before the observers ran (they can change the material of the sub mesh)
     * @param effect the depth effect it is drawn with
     * @returns true if a buffer is bound to the Material block of the effect
     * @internal
     */
    public _endMaterialBlockCheck(subMesh: SubMesh, material: Material, effect: Effect): boolean {
        if (effect._getBoundUniformBuffer("Material")) {
            return true;
        }
        if (!this._unboundMaterials.has(material)) {
            this._unboundMaterials.add(material);
            Logger.Warn(
                `ShadowDepthWrapper: no uniform buffer is bound to the Material block read by the material "${this._baseMaterial.name}" the depth effect is built from when the material "${material.name}" is bound, "${subMesh.getMesh().name}" is not drawn in the shadow map`
            );
        }
        return false;
    }

    /**
     * Checks whether the sub mesh is left out of the shadow map until its materials change: the effect of the base material is up
     * to date, but the material bound in the current render pass has a final uniform buffer layout that does not match it. Trying again would not draw it, so the shadow generator does not wait for it (a
     * shadow map rendered once is not rendered again for it)
     * @param subMesh the sub mesh to check
     * @returns true if the sub mesh is left out of the shadow map
     * @internal
     */
    public _isLeftOutOfShadowMap(subMesh: SubMesh): boolean {
        if (this.standalone || this._getBaseEffect(subMesh)?.[2] !== this._baseMaterial._uniformBuffer) {
            return false;
        }

        return this._getBoundBufferState(subMesh, false) === false;
    }

    /** @internal */
    public _addUser(material: Material): void {
        this._users.add(material);
    }

    /** @internal */
    public _removeUser(material: Material): void {
        this._users.delete(material);
        if (this._ownsBaseMaterial && this._users.size === 0) {
            this._baseMaterial.dispose();
        }
    }

    /**
     * Disposes the resources
     */
    public dispose(): void {
        this._baseMaterial.onEffectCreatedObservable.remove(this._onEffectCreatedObserver);
        this._onEffectCreatedObserver = null;

        const iterator = this._meshes.entries();
        for (let entry = iterator.next(); entry.done !== true; entry = iterator.next()) {
            const [mesh, observer] = entry.value;

            mesh.onDisposeObservable.remove(observer);
        }
        this._meshes.clear();

        this._scene.getEngine()._onReleaseRenderPassObservable?.remove(this._releaseRenderPassObserver);
        this._releaseRenderPassObserver = null;

        // release the depth effects (each pass holds a reference to its own)
        for (const subMesh of this._subMeshToDepthWrapper.mm.keys()) {
            this._deleteDepthWrapperEffect(subMesh);
        }
        this._subMeshToEffect.clear();
        this._materialEffects = new WeakMap();
        this._materialUniformBuffer = null;

        if (this._renderPassId !== undefined) {
            this._scene.getEngine().releaseRenderPassId(this._renderPassId);
            this._renderPassId = undefined;
        }
    }

    // Gives a pass of a shadow map its depth effect, built from sourceEffect with the shadow map defines: the draw wrapper of the pass
    // holds a reference to it and to the ones it replaces (createEffect counts the passes that share one)
    private _setDepthEffect(
        passes: Array<DepthPass | undefined>,
        passId: number,
        effect: Effect,
        materialDefines: Nullable<MaterialDefines>,
        sourceEffect: Effect,
        depthDefines: string
    ): Effect {
        let pass = passes[passId];
        if (!pass) {
            pass = passes[passId] = { drawWrapper: new DrawWrapper(this._scene.getEngine()), sourceEffect, depthDefines };
        }
        pass.drawWrapper._takeEffect(effect, materialDefines);
        pass.sourceEffect = sourceEffect;
        pass.depthDefines = depthDefines;

        return effect;
    }

    private _makeEffect(subMesh: SubMesh, defines: string[], shadowGenerator: ShadowGenerator, passIdForDrawWrapper: number): Nullable<Effect> {
        const engine = this._scene.getEngine();
        let origEffectAndRenderPassId = this._getBaseEffect(subMesh);
        if (this.standalone && this._baseMaterial._storeEffectOnSubMeshes) {
            // the effect of the base material in the draw slot of the shadow map pass (see isReadyForSubMesh); the effect of a base
            // material that keeps it itself is the one it has just been made ready with (see _getBaseEffect)
            const renderPassId = engine.currentRenderPassId;
            const slotEffect = this._standaloneEffects.get(subMesh)?.get(renderPassId);
            origEffectAndRenderPassId = slotEffect ? [slotEffect[0], renderPassId, slotEffect[1]] : undefined;
        }

        if (!origEffectAndRenderPassId) {
            return null;
        }

        const [origEffect, origRenderPassId, origUniformBuffer] = origEffectAndRenderPassId;

        // the effect reads the layout of a previous uniform buffer of the material (see _isBaseEffectUpToDate)
        if (origUniformBuffer !== this._baseMaterial._uniformBuffer) {
            return null;
        }

        if (!origEffect.isReady()) {
            return null;
        }

        let passes = this._subMeshToDepthWrapper.get(subMesh, shadowGenerator);
        if (!passes) {
            passes = [];
            this._subMeshToDepthWrapper.set(subMesh, shadowGenerator, passes);
            // the depth effects of the sub mesh are released when its mesh is disposed, and the ones of a pass when the pass is released
            this._watchMesh(subMesh.getMesh());
            this._watchRenderPasses();
        }

        const join = defines.join("\n");

        // each pass has its own depth effect, built from the effect of the base material for that pass (standalone: the variant made
        // ready in the pass, which can differ from one pass to another, a face of a cube map to another)
        const pass = passes[passIdForDrawWrapper];
        if (pass?.drawWrapper.effect && join === pass.depthDefines && pass.sourceEffect === origEffect) {
            // we already created the depth effect and it is still up to date for this submesh + shadow generator + pass
            return pass.drawWrapper.effect;
        }

        const uniforms = origEffect.getUniformNames().slice();

        // the depth effect is either out of date or has not been created yet
        let vertexCode = origEffect.vertexSourceCodeBeforeMigration,
            fragmentCode = origEffect.fragmentSourceCodeBeforeMigration;

        if (!vertexCode && !fragmentCode) {
            passes[passIdForDrawWrapper] ??= { drawWrapper: new DrawWrapper(engine), sourceEffect: origEffect, depthDefines: join };
            return null;
        }

        if (!this.doNotInjectCode) {
            let normalBiasRemappedVariables = this._options?.remappedVariables;
            if (
                origEffect.shaderLanguage === ShaderLanguage.WGSL &&
                /\bvarying\s+vNormalW\s*:/.test(vertexCode) &&
                !/\b(?:var(?:\s*<[^>]+>)?|let|const)\s+vNormalW\b/.test(vertexCode) &&
                !normalBiasRemappedVariables?.some((name, index) => index % 2 === 0 && name === "vNormalW")
            ) {
                normalBiasRemappedVariables = [...(normalBiasRemappedVariables ?? []), "vNormalW", "vertexOutputs.vNormalW"];
            }

            // A WGSL function can't be declared twice and the shader of the material can have its own dither functions, with the usual
            // names: the ones injected here take the suffix of the shadow map names
            const ditherRenaming = ["bayerDither", "bayerDitherSM"];
            const softTransparentShadowRemappedVariables =
                origEffect.shaderLanguage === ShaderLanguage.WGSL ? [...ditherRenaming, ...(this._options?.remappedVariables ?? [])] : this._options?.remappedVariables;

            // Declare the shadow map includes
            const vertexNormalBiasCode = normalBiasRemappedVariables
                    ? `#include<shadowMapVertexNormalBias>(${normalBiasRemappedVariables.join(",")})`
                    : `#include<shadowMapVertexNormalBias>`,
                vertexMetricCode =
                    this._options && this._options.remappedVariables
                        ? `#include<shadowMapVertexMetric>(${this._options.remappedVariables.join(",")})`
                        : `#include<shadowMapVertexMetric>`,
                fragmentSoftTransparentShadow = softTransparentShadowRemappedVariables
                    ? `#include<shadowMapFragmentSoftTransparentShadow>(${softTransparentShadowRemappedVariables.join(",")})`
                    : `#include<shadowMapFragmentSoftTransparentShadow>`,
                fragmentBlockCode = `#include<shadowMapFragment>`,
                vertexExtraDeclartion = `#include<shadowMapVertexExtraDeclaration>`,
                // The dither functions with their new names, instead of the ones that the declarations include
                fragmentExtraDeclaration = `#if SM_SOFTTRANSPARENTSHADOW == 1
#include<bayerDitherFunctions>(${ditherRenaming.join(",")})
#endif
#include<shadowMapFragmentExtraDeclaration>(#include<bayerDitherFunctions>,)`;

            // vertex code
            if (origEffect.shaderLanguage === ShaderLanguage.GLSL) {
                vertexCode = vertexCode.replace(/void\s+?main/g, `\n${vertexExtraDeclartion}\nvoid main`);
            } else {
                vertexCode = vertexCode.replace(/@vertex/g, `\n${vertexExtraDeclartion}\n@vertex`);
            }
            vertexCode = vertexCode.replace(/#define SHADOWDEPTH_NORMALBIAS|#define CUSTOM_VERTEX_UPDATE_WORLDPOS/g, vertexNormalBiasCode);

            if (vertexCode.indexOf("#define SHADOWDEPTH_METRIC") !== -1) {
                vertexCode = vertexCode.replace(/#define SHADOWDEPTH_METRIC/g, vertexMetricCode);
            } else {
                vertexCode = vertexCode.replace(/}\s*$/g, vertexMetricCode + "\n}");
            }
            vertexCode = vertexCode.replace(/#define SHADER_NAME.*?\n|out vec4 glFragColor;\n/g, "");

            // fragment code
            const hasLocationForSoftTransparentShadow =
                fragmentCode.indexOf("#define SHADOWDEPTH_SOFTTRANSPARENTSHADOW") >= 0 || fragmentCode.indexOf("#define CUSTOM_FRAGMENT_BEFORE_FOG") >= 0;
            const hasLocationForFragment = fragmentCode.indexOf("#define SHADOWDEPTH_FRAGMENT") !== -1;

            let fragmentCodeToInjectAtEnd = "";

            if (!hasLocationForSoftTransparentShadow) {
                fragmentCodeToInjectAtEnd = fragmentSoftTransparentShadow + "\n";
            } else {
                fragmentCode = fragmentCode.replace(/#define SHADOWDEPTH_SOFTTRANSPARENTSHADOW|#define CUSTOM_FRAGMENT_BEFORE_FOG/g, fragmentSoftTransparentShadow);
            }

            if (origEffect.shaderLanguage === ShaderLanguage.GLSL) {
                fragmentCode = fragmentCode.replace(/void\s+?main/g, Effect.IncludesShadersStore["shadowMapFragmentExtraDeclaration"] + "\nvoid main");
            } else {
                // At the start: the text of the entry point can also be in a comment of an include or of a plugin
                fragmentCode = `${fragmentExtraDeclaration}\n${fragmentCode}`;
            }

            if (hasLocationForFragment) {
                fragmentCode = fragmentCode.replace(/#define SHADOWDEPTH_FRAGMENT/g, fragmentBlockCode);
            } else {
                fragmentCodeToInjectAtEnd += fragmentBlockCode + "\n";
            }
            if (fragmentCodeToInjectAtEnd) {
                fragmentCode = fragmentCode.replace(/}\s*$/g, fragmentCodeToInjectAtEnd + "}");
            }

            uniforms.push("biasAndScaleSM", "depthValuesSM", "lightDataSM", "softTransparentShadowSM");
        }

        // the engine caches the depth effects by token and defines (see _getSourceEffectToken)
        const token = this._getSourceEffectToken(origEffect);
        const effect = engine.createEffect(
            {
                vertexSource: vertexCode,
                fragmentSource: fragmentCode,
                vertexToken: token,
                fragmentToken: token,
            },
            <IEffectCreationOptions>{
                attributes: origEffect.getAttributesNames(),
                uniformsNames: uniforms,
                uniformBuffersNames: origEffect.getUniformBuffersNames(),
                samplers: origEffect.getSamplers(),
                defines: join + "\n" + origEffect.defines.replace("#define SHADOWS", "").replace(/#define SHADOW\d/g, ""),
                indexParameters: origEffect.getIndexParameters(),
                shaderLanguage: origEffect.shaderLanguage,
            },
            engine
        );

        // the defines of the base material, read when it is bound with the depth effect (kept by the material or by the sub mesh)
        const originalDefines = (this._baseMaterial._storeEffectOnSubMeshes ? subMesh._getDrawWrapper(origRenderPassId) : this._baseMaterial._getDrawWrapper())?.defines;
        return this._setDepthEffect(passes, passIdForDrawWrapper, effect, typeof originalDefines === "string" ? null : (originalDefines ?? null), origEffect, join);
    }
}
