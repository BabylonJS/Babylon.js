import { type Immutable, type Nullable } from "../types";
import { type SmartArray } from "../Misc/smartArray";
import { type ISpriteManager } from "../Sprites/spriteManager";
import { type IParticleSystem } from "../Particles/IParticleSystem";
import { type Observable } from "../Misc/observable";
import { RenderingGroup } from "./renderingGroup";
import { Constants } from "../Engines/constants";

import { type Scene } from "../scene";
import { type Camera } from "../Cameras/camera";
import { type Material } from "../Materials/material";
import { type SubMesh } from "../Meshes/subMesh";
import { type AbstractMesh } from "../Meshes/abstractMesh";
import { type Mesh, type _InstancesBatch } from "../Meshes/mesh";
import { type InstancedMesh } from "../Meshes/instancedMesh";
import { type IEdgesRenderer } from "./edgesRenderer";
import { type Matrix } from "../Maths/math.vector";

/**
 * Interface describing the different options available in the rendering manager
 * regarding Auto Clear between groups.
 */
export interface IRenderingManagerAutoClearSetup {
    /**
     * Defines whether or not autoclear is enable.
     */
    autoClear: boolean;
    /**
     * Defines whether or not to autoclear the depth buffer.
     */
    depth: boolean;
    /**
     * Defines whether or not to autoclear the stencil buffer.
     */
    stencil: boolean;
}

/**
 * This class is used by the onRenderingGroupObservable
 */
export class RenderingGroupInfo {
    /**
     * The Scene that being rendered
     */
    scene: Scene;

    /**
     * The camera currently used for the rendering pass
     */
    camera: Nullable<Camera>;

    /**
     * The ID of the renderingGroup being processed
     */
    renderingGroupId: number;

    /**
     * The rendering manager
     */
    renderingManager: RenderingManager;
}

/**
 * This is the manager responsible of all the rendering for meshes sprites and particles.
 * It is enable to manage the different groups as well as the different necessary sort functions.
 * This should not be used directly aside of the few static configurations
 */
export class RenderingManager {
    /**
     * The max id used for rendering groups (not included)
     */
    public static MAX_RENDERINGGROUPS = 4;

    /**
     * The min id used for rendering groups (included)
     */
    public static MIN_RENDERINGGROUPS = 0;

    /**
     * Used to globally prevent autoclearing scenes.
     */
    public static AUTOCLEAR = true;

    /**
     * @internal
     */
    public _useSceneAutoClearSetup = false;

    private _disableDepthPrePass = false;
    /**
     * Specifies to disable depth pre-pass if true (default: false)
     */
    public get disableDepthPrePass() {
        return this._disableDepthPrePass;
    }

    public set disableDepthPrePass(value: boolean) {
        this._disableDepthPrePass = value;
        for (const group of this._renderingGroups) {
            group.disableDepthPrePass = value;
        }
    }

    private _scene: Scene;
    private _renderingGroups = new Array<RenderingGroup>();
    private _depthStencilBufferAlreadyCleaned: boolean;

    private _autoClearDepthStencil: { [id: number]: IRenderingManagerAutoClearSetup } = {};
    private _customOpaqueSortCompareFn: { [id: number]: Nullable<(a: SubMesh, b: SubMesh) => number> } = {};
    private _customAlphaTestSortCompareFn: { [id: number]: Nullable<(a: SubMesh, b: SubMesh) => number> } = {};
    private _customTransparentSortCompareFn: { [id: number]: Nullable<(a: SubMesh, b: SubMesh) => number> } = {};
    private _renderingGroupInfo: Nullable<RenderingGroupInfo> = new RenderingGroupInfo();

    private _maintainStateBetweenFrames = false;
    /**
     * Gets or sets a boolean indicating that the manager will not reset between frames.
     * This means that if a mesh becomes invisible or transparent it will not be visible until this boolean is set to false again.
     * By default, the rendering manager will dispatch all active meshes per frame (moving them to the transparent, opaque or alpha testing lists).
     * By turning this property on, you will accelerate the rendering by keeping all these lists unchanged between frames.
     */
    public get maintainStateBetweenFrames() {
        return this._maintainStateBetweenFrames;
    }

    public set maintainStateBetweenFrames(value: boolean) {
        if (value === this._maintainStateBetweenFrames) {
            return;
        }

        this._maintainStateBetweenFrames = value;
        if (!this._maintainStateBetweenFrames) {
            this._dispatchedSprites?.clear();
            this._dispatchedParticles?.clear();
            this.restoreDispachedFlags();
        } else {
            const dispatchedSprites = (this._dispatchedSprites ??= new Set());
            const dispatchedParticles = (this._dispatchedParticles ??= new Set());
            dispatchedSprites.clear();
            dispatchedParticles.clear();
            for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
                const group = this._renderingGroups[index];
                if (group) {
                    group._collectDispatchedParticlesAndSprites(dispatchedParticles, dispatchedSprites);
                }
            }
            this._claimQueues();
        }
    }

    /**
     * Restore wasDispatched flags on the lists of elements to render.
     */
    public restoreDispachedFlags() {
        for (const mesh of this._scene.meshes) {
            if (mesh.subMeshes) {
                for (const subMesh of mesh.subMeshes) {
                    subMesh._wasDispatched = false;
                }
            }
        }

        if (this._scene.spriteManagers) {
            for (const spriteManager of this._scene.spriteManagers) {
                spriteManager._wasDispatched = false;
            }
        }

        for (const particleSystem of this._scene.particleSystems) {
            particleSystem._wasDispatched = false;
        }
    }

    /** @internal The bit this manager sets in SubMesh._queuedMask, and the index of its count in Scene._releasedSubMeshCounts */
    public readonly _releaseBit: number;
    private readonly _releaseMask: number;
    private _dispatchedSprites: Nullable<Set<ISpriteManager>> = null;
    private _dispatchedParticles: Nullable<Set<IParticleSystem>> = null;
    private static _QueueStamp = 0;
    // The frozen evaluation (see _freezeQueues) and the state of a refresh. Created at the first freeze.
    private _frozen: Nullable<{
        // the sources of the evaluation in their order, the mesh whose submeshes each one dispatched (null once disposed), the next source of
        // the same mesh (-1: none), and the first source of each mesh: the place of the entries of that mesh in the queues
        sources: Array<Nullable<AbstractMesh>>;
        rendered: Array<Nullable<AbstractMesh>>;
        next: number[];
        first: Map<AbstractMesh, number>;
        // the meshes of _replacedMeshes, and those the owner evaluates again in a refresh
        replaced: Set<AbstractMesh>;
        evaluated: Set<AbstractMesh>;
        // meshes whose newly captured selection-only submesh retired during the refresh before its release bit was claimed
        selectionRetried: Set<AbstractMesh>;
        // optional frozen submesh selection tracked for release detection alongside queued entries (e.g. pass-skipped submeshes)
        selection: Nullable<Set<SubMesh>>;
        // the count of the bit of the manager when the queues were last searched for released entries
        searched: number;
        // submeshes claimed by this manager's refresh in progress and their source index (kept per manager so overlapping
        // refreshes from two frozen managers cannot clobber each other's shared SubMesh._queueStamp/_queueOrder)
        claimedSubMeshes: Map<SubMesh, number>;
        // set when entries left the queues or meshes are evaluated again: the queues are put in order at _endReplacement
        changed: boolean;
        // set when maintainStateBetweenFrames claimed the queues while a refresh merged into them: they are claimed once it ends
        claimDeferred: boolean;
        // reused storage: the lengths of the queues, the entries a refresh added to a queue and those it kept, the groups each edges
        // renderer was registered in before a refresh (its slot in edgeMasks, which holds a bit per group, in words of 32 groups)
        lengths: number[];
        added: SubMesh[];
        kept: SubMesh[];
        edgeGroups: Map<IEdgesRenderer, number>;
        edgeMasks: number[];
        // the answer of the readiness check of each source in the refresh in progress, and whether it rejected the source the last time the
        // mesh of the source was evaluated. A mesh evaluated with a rejected source waits (partial) until one of these is accepted.
        ready: boolean[];
        rejected: boolean[];
        partial: Set<AbstractMesh>;
        // the mesh being evaluated, until its evaluation completes: an exception leaves it waiting
        incomplete: Nullable<AbstractMesh>;
        // the batch each mesh with instances draws from these queues once a refresh evaluated it (see _beginMeshReplacement): its instance
        // storage (of the render pass of the refresh), the instances accepted, and whether a source that is not an instance was accepted
        batchMeshes: Mesh[];
        batchStorages: Array<ReturnType<Mesh["_getInstanceDataStorage"]>>;
        batchInstances: InstancedMesh[][];
        batchSelf: boolean[];
        batchCaches: Array<Nullable<_InstancesBatch>>;
        batchIndex: Map<AbstractMesh, number>;
        // per-pass shared-edge sources (edgesShareWithInstances = true) collected during refresh so each consuming pass populates its
        // own customInstances at draw time without clobbering sibling passes or reading notifying world matrices during queue publication
        sharedEdgeOwners: Mesh[];
        sharedEdgeRenderers: IEdgesRenderer[];
        sharedEdgeSources: AbstractMesh[][];
        sharedEdgeIndex: Map<Mesh, number>;
        stagedEdgeMatrixStacks: Matrix[][];
        stagedEdgeDepth: number;
        // monotonic generation incremented on _clearFrozenState so an active shared-edge pass stops writing if unfrozen mid-read
        drawStateGeneration: number;
        clearSavedOnUnwind: boolean;
        // reusable save/restore stacks keyed by nesting depth so steady frozen draws allocate nothing
        savedTokenDepth: number;
        savedTokenBatchStarts: number[];
        savedTokenEdgeStarts: number[];
        savedTokenEdgeMatrixStarts: number[];
        savedBatchCount: number;
        savedBatchMeshes: Array<Nullable<Mesh>>;
        savedBatchStorages: Array<Nullable<ReturnType<Mesh["_getInstanceDataStorage"]>>>;
        savedBatchOnlyForInstances: boolean[];
        savedBatchDefaultRenderIds: number[];
        savedBatchHadVisible: boolean[];
        savedBatchCaches: Array<Nullable<_InstancesBatch>>;
        savedBatchPrevious: Array<Nullable<_InstancesBatch>>;
        savedEdgeCount: number;
        savedEdgeMatrixCount: number;
        savedEdgeRenderers: Array<Nullable<IEdgesRenderer>>;
        savedEdgeLengths: number[];
        savedEdgeMatrices: Array<Nullable<Matrix>>;
    }> = null;
    // the mesh the evaluation that records itself draws for each mesh it activates (see _recordRendered), and their count
    private readonly _recorded: AbstractMesh[] = [];
    private _recordedCount = 0;
    // the key of the instances of the batches of this manager in the instance storage of a mesh, unique to the manager (a render id is not negative)
    private readonly _batchKey = -2 - RenderingManager._BatchKeys++;
    private static _BatchKeys = 0;
    // the rank of the next submesh dispatched while _recordsEvaluation is set, kept per manager so two managers never overwrite each other
    private _dispatchRank = 0;
    private _dispatchRanks: Nullable<WeakMap<SubMesh, number>> = null;
    /**
     * @internal Set from the start of the evaluation that freezes the queues until they are unfrozen: each dispatch ranks its submesh, and
     * the evaluation of the scene records itself (_freezeQueues) before its observers run
     */
    public _recordsEvaluation = false;
    /** @internal Set while a refresh merges into the queues (_beginReplacement to _endReplacement) */
    public _refreshing = false;
    /** @internal The meshes that lost entries of frozen queues and whose replacements are not queued yet (see _beginReplacement) */
    public readonly _replacedMeshes: AbstractMesh[] = [];
    /** @internal After a refresh that changed the queues: their entries in the order of an evaluation, and the source of each */
    public readonly _dispatchOrder: SubMesh[] = [];
    /** @internal */
    public readonly _dispatchSources: AbstractMesh[] = [];
    /** @internal Set while the owner of the queues refreshes them after releases instead of filling them again (frozen active meshes) */
    public _refreshesReleases = false;
    private _rebuildingPass = false;

    /**
     * Instantiates a new rendering group for a particular scene
     * @param scene Defines the scene the groups belongs to
     */
    constructor(scene: Scene) {
        this._scene = scene;
        this._releaseBit = scene._nextReleaseBit;
        this._releaseMask = 1 << this._releaseBit;
        scene._nextReleaseBit = (scene._nextReleaseBit + 1) % 31;
        // from the 32nd manager on, two managers can share a bit
        scene._releaseBitsShared ||= scene._nextReleaseBit === 0;

        for (let i = RenderingManager.MIN_RENDERINGGROUPS; i < RenderingManager.MAX_RENDERINGGROUPS; i++) {
            this._autoClearDepthStencil[i] = { autoClear: true, depth: true, stencil: true };
        }
    }

    /**
     * @returns the list of rendering groups managed by the manager.
     */
    public get renderingGroups(): Immutable<RenderingGroup[]> {
        return this._renderingGroups;
    }

    /**
     * @returns the rendering group with the specified id.
     * @param id the id of the rendering group (0 by default)
     */
    public getRenderingGroup(id: number): RenderingGroup {
        const renderingGroupId = id || 0;

        this._prepareRenderingGroup(renderingGroupId);

        return this._renderingGroups[renderingGroupId];
    }

    private _clearDepthStencilBuffer(depth = true, stencil = true): void {
        if (this._depthStencilBufferAlreadyCleaned) {
            return;
        }

        this._scene.getEngine()._clearBetweenRenderingGroups(depth, stencil);
        this._depthStencilBufferAlreadyCleaned = true;
    }

    // the observers of a rendering group are code of the user between the draws of the frame: they can change any material in place,
    // so no reference kept before them stands for the draws after them (see Material._getRecordedDrawReference)
    private _notifyRenderingGroupObservers(observable: Observable<RenderingGroupInfo>, info: RenderingGroupInfo, renderingGroupMask: number): void {
        if (observable.hasObservers()) {
            observable.notifyObservers(info, renderingGroupMask);
            this._scene.getEngine()._recordedDrawReferencesEpoch++;
        }
    }

    /**
     * Renders the entire managed groups. This is used by the scene or the different render targets.
     * @internal
     */
    public render(
        customRenderFunction: Nullable<
            (
                opaqueSubMeshes: SmartArray<SubMesh>,
                transparentSubMeshes: SmartArray<SubMesh>,
                alphaTestSubMeshes: SmartArray<SubMesh>,
                depthOnlySubMeshes: SmartArray<SubMesh>
            ) => void
        >,
        activeMeshes: Nullable<AbstractMesh[]>,
        renderParticles: boolean,
        renderSprites: boolean,
        renderDepthOnlyMeshes: boolean = true,
        renderOpaqueMeshes: boolean = true,
        renderAlphaTestMeshes: boolean = true,
        renderTransparentMeshes: boolean = true,
        customRenderTransparentSubMeshes?: (transparentSubMeshes: SmartArray<SubMesh>, renderingGroup?: RenderingGroup) => void,
        spriteManagers?: Nullable<ISpriteManager[]>
    ): void {
        if (this._refreshing) {
            // a render from code of the application a refresh runs (a readiness check): the queues are drawn once the refresh merged them
            return;
        }
        // Update the observable context (not null as it only goes away on dispose)
        const info = this._renderingGroupInfo!;
        info.scene = this._scene;
        info.camera = this._scene.activeCamera;
        info.renderingManager = this;

        // Dispatch sprites
        const spriteManagersToRender = spriteManagers ?? this._scene.spriteManagers;
        if (spriteManagersToRender && renderSprites) {
            for (let index = 0; index < spriteManagersToRender.length; index++) {
                const manager = spriteManagersToRender[index];
                this.dispatchSprites(manager);
            }
        }

        // In fast snapshot mode the engine plays the draws it recorded and the groups are empty: only the clears it recorded between
        // the groups are left to issue. While the engine records, the mode is the standard one.
        const engine = this._scene.getEngine();
        if (engine.snapshotRendering && engine.snapshotRenderingMode === Constants.SNAPSHOTRENDERING_FAST) {
            engine._issueRenderingGroupClearsAgain();
        }
        engine._beginRenderingGroups();

        // Render
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            this._depthStencilBufferAlreadyCleaned = index === RenderingManager.MIN_RENDERINGGROUPS;
            const renderingGroup = this._renderingGroups[index];
            if (!renderingGroup || renderingGroup._empty) {
                continue;
            }

            const renderingGroupMask = 1 << index;
            info.renderingGroupId = index;

            // Before Observable
            this._notifyRenderingGroupObservers(this._scene.onBeforeRenderingGroupObservable, info, renderingGroupMask);

            // Clear depth/stencil if needed
            if (RenderingManager.AUTOCLEAR) {
                const autoClear = this._useSceneAutoClearSetup ? this._scene.getAutoClearDepthStencilSetup(index) : this._autoClearDepthStencil[index];

                if (autoClear && autoClear.autoClear) {
                    this._clearDepthStencilBuffer(autoClear.depth, autoClear.stencil);
                }
            }

            // Render
            for (let stepIndex = 0; stepIndex < this._scene._beforeRenderingGroupDrawStage.length; stepIndex++) {
                const step = this._scene._beforeRenderingGroupDrawStage[stepIndex];
                step.action(index);
            }
            renderingGroup.render(
                customRenderFunction,
                renderSprites,
                renderParticles,
                activeMeshes,
                renderDepthOnlyMeshes,
                renderOpaqueMeshes,
                renderAlphaTestMeshes,
                renderTransparentMeshes,
                customRenderTransparentSubMeshes
            );
            for (let stepIndex = 0; stepIndex < this._scene._afterRenderingGroupDrawStage.length; stepIndex++) {
                const step = this._scene._afterRenderingGroupDrawStage[stepIndex];
                step.action(index);
            }

            // After Observable
            this._notifyRenderingGroupObservers(this._scene.onAfterRenderingGroupObservable, info, renderingGroupMask);
        }

        engine._endRenderingGroups();
    }

    /**
     * Resets the different information of the group to prepare a new frame
     * @internal
     */
    public reset(): void {
        if (this.maintainStateBetweenFrames) {
            return;
        }

        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const renderingGroup = this._renderingGroups[index];
            if (renderingGroup) {
                renderingGroup.prepare();
            }
        }
    }

    /**
     * Resets the sprites information of the group to prepare a new frame
     * @internal
     */
    public resetSprites(): void {
        if (this.maintainStateBetweenFrames) {
            return;
        }

        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const renderingGroup = this._renderingGroups[index];
            if (renderingGroup) {
                renderingGroup.prepareSprites();
            }
        }
    }

    /**
     * Dispose and release the group and its associated resources.
     * @internal
     */
    public dispose(): void {
        this._dispatchedSprites?.clear();
        this._dispatchedSprites = null;
        this._dispatchedParticles?.clear();
        this._dispatchedParticles = null;
        this._releaseFrozenQueues();
        this.freeRenderingGroups();
        this._renderingGroups.length = 0;
        this._renderingGroupInfo = null;
    }

    /**
     * Clear the info related to rendering groups preventing retention points during dispose.
     */
    public freeRenderingGroups(): void {
        this._dispatchedSprites?.clear();
        this._dispatchedParticles?.clear();
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const renderingGroup = this._renderingGroups[index];
            if (renderingGroup) {
                renderingGroup.dispose();
            }
        }
    }

    private _prepareRenderingGroup(renderingGroupId: number): void {
        if (this._renderingGroups[renderingGroupId] === undefined) {
            this._renderingGroups[renderingGroupId] = new RenderingGroup(
                renderingGroupId,
                this._scene,
                this._customOpaqueSortCompareFn[renderingGroupId],
                this._customAlphaTestSortCompareFn[renderingGroupId],
                this._customTransparentSortCompareFn[renderingGroupId]
            );
            this._renderingGroups[renderingGroupId].disableDepthPrePass = this._disableDepthPrePass;
            this._renderingGroups[renderingGroupId]._setManager(this);
        }
    }

    /**
     * Add a sprite manager to the rendering manager in order to render it this frame.
     * @param spriteManager Define the sprite manager to render
     */
    public dispatchSprites(spriteManager: ISpriteManager) {
        if (this.maintainStateBetweenFrames && this._dispatchedSprites?.has(spriteManager)) {
            return;
        }
        this.getRenderingGroup(spriteManager.renderingGroupId).dispatchSprites(spriteManager);
        spriteManager._wasDispatched = true;
        if (this.maintainStateBetweenFrames) {
            (this._dispatchedSprites ??= new Set()).add(spriteManager);
        }
    }

    /**
     * Add a particle system to the rendering manager in order to render it this frame.
     * @param particleSystem Define the particle system to render
     */
    public dispatchParticles(particleSystem: IParticleSystem) {
        if (this.maintainStateBetweenFrames && this._dispatchedParticles?.has(particleSystem)) {
            return;
        }
        this.getRenderingGroup(particleSystem.renderingGroupId).dispatchParticles(particleSystem);
        particleSystem._wasDispatched = true;
        if (this.maintainStateBetweenFrames) {
            (this._dispatchedParticles ??= new Set()).add(particleSystem);
        }
    }

    /** @internal */
    public _hasDispatchedParticles(): boolean {
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const group = this._renderingGroups[index];
            if (group && group._hasDispatchedParticles()) {
                return true;
            }
        }
        return false;
    }

    /** @internal */
    public _hasDispatchedSprites(): boolean {
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const group = this._renderingGroups[index];
            if (group && group._hasDispatchedSprites()) {
                return true;
            }
        }
        return false;
    }

    /**
     * Add a submesh to the manager in order to render it this frame
     * @param subMesh The submesh to dispatch
     * @param mesh Optional reference to the submeshes's mesh. Provide if you have an exiting reference to improve performance.
     * @param material Optional reference to the submeshes's material. Provide if you have an exiting reference to improve performance.
     */
    public dispatch(subMesh: SubMesh, mesh?: AbstractMesh, material?: Nullable<Material>): void {
        if (mesh === undefined) {
            mesh = subMesh.getMesh();
        }
        if (this._recordsEvaluation) {
            // also for an entry kept since an earlier frame (maintainStateBetweenFrames): the rank is the order of this evaluation
            (this._dispatchRanks ??= new WeakMap()).set(subMesh, this._dispatchRank++);
        }
        if (this.maintainStateBetweenFrames && !this._rebuildingPass && subMesh._wasDispatched) {
            return;
        }
        subMesh._queuedMask |= this._releaseMask;
        this.getRenderingGroup(mesh.renderingGroupId).dispatch(subMesh, mesh, material);
        subMesh._wasDispatched = true;
    }

    /**
     * @internal
     * The queues are kept from now on (frozen, maintainStateBetweenFrames): the bit of the manager stays only on the submeshes they hold, so the
     * release of a submesh they no longer hold moves no count of it (SubMesh._queuedMask). A bit two managers share is not cleared. An entry
     * released since it was queued leaves its queue first (its mesh waits for the next refresh of frozen queues): the queues hold no released
     * entry when their count is consumed. While a refresh merges into the queues (code of the application run by its readiness check), the
     * claim waits for the end of the refresh: no entry moves under the merge (see _endReplacement).
     */
    public _claimQueues(): void {
        if (this._refreshing) {
            this._frozen!.claimDeferred = true;
            return;
        }
        const mask = this._releaseMask;
        if (!this._scene._releaseBitsShared) {
            const meshes = this._scene.meshes;
            for (let index = 0; index < meshes.length; index++) {
                const subMeshes = meshes[index].subMeshes;
                for (let subIndex = 0; subMeshes && subIndex < subMeshes.length; subIndex++) {
                    subMeshes[subIndex]._queuedMask &= ~mask;
                }
            }
        }
        this._claimCurrentQueues();
        const selection = this._frozen?.selection;
        if (selection) {
            for (const subMesh of selection) {
                if (subMesh._isDisposed && subMesh._isRetired()) {
                    if (this._refreshesReleases) {
                        this._recordReleased(subMesh);
                    }
                } else {
                    subMesh._queuedMask |= mask;
                }
            }
        }
    }

    /**
     * @internal
     * Begins an in-place render-pass rebuild without toggling maintainStateBetweenFrames: clears queue-mask
     * ownership and _wasDispatched flags strictly on the entries currently held by this manager's queues,
     * prepares each group, and lets rebuild dispatches bypass maintainStateBetweenFrames until _endPassRebuild.
     */
    public _beginPassRebuild(): void {
        const clearMasks = (this._refreshesReleases || this._maintainStateBetweenFrames) && !this._scene._releaseBitsShared;
        const clearDispatched = this._maintainStateBetweenFrames;
        const mask = this._releaseMask;
        const selection = this._frozen?.selection ?? null;
        this._dispatchedSprites?.clear();
        this._dispatchedParticles?.clear();
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const group = this._renderingGroups[index];
            if (!group) {
                continue;
            }
            if (clearMasks || clearDispatched) {
                for (const queue of group._queues) {
                    const data = queue.data;
                    for (let read = 0; read < queue.length; read++) {
                        const subMesh = data[read];
                        if (clearDispatched) {
                            subMesh._wasDispatched = false;
                        }
                        if (clearMasks && (!selection || !selection.has(subMesh))) {
                            subMesh._queuedMask &= ~mask;
                        }
                    }
                }
            }
            if (clearDispatched) {
                group._clearDispatchedParticleAndSpriteFlags();
            }
            group.prepare();
        }
        this._rebuildingPass = true;
    }

    /**
     * @internal
     * Ends an in-place render-pass rebuild and claims release-bit ownership for the rebuilt queues without
     * scanning the scene or the frozen selection.
     * @param claimRebuiltQueues whether to claim ownership of the rebuilt queues
     */
    public _endPassRebuild(claimRebuiltQueues: boolean): void {
        this._rebuildingPass = false;
        if (!claimRebuiltQueues) {
            return;
        }
        if (this._refreshing) {
            this._frozen!.claimDeferred = true;
            return;
        }
        this._claimCurrentQueues();
    }

    private _claimCurrentQueues(): void {
        const mask = this._releaseMask;
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const group = this._renderingGroups[index];
            if (group) {
                for (const queue of group._queues) {
                    const data = queue.data;
                    let write = 0;
                    for (let read = 0; read < queue.length; read++) {
                        const subMesh = data[read];
                        if (subMesh._isDisposed && subMesh._isRetired()) {
                            if (this._refreshesReleases) {
                                this._recordReleased(subMesh);
                            }
                            continue;
                        }
                        subMesh._queuedMask |= mask;
                        data[write++] = subMesh;
                    }
                    queue.length = write;
                }
                group._releasedEntriesRemoved();
            }
        }
    }

    /**
     * @internal
     * Updates this manager's frozen selection for a mesh whose replacement evaluation completed,
     * transferring release-bit ownership from removed entries to newly captured ones.
     * @param mesh the mesh whose selection entries are replaced
     * @param replacementCaptured the live submeshes captured by the replacement evaluation, or null if the mesh is gone
     */
    public _replaceFrozenSelection(mesh: AbstractMesh, replacementCaptured: Nullable<Set<SubMesh>>): void {
        const frozen = this._frozen;
        const selection = frozen?.selection;
        if (!this._refreshing || !selection) {
            return;
        }
        const mask = this._releaseMask;
        const clearMask = !this._scene._releaseBitsShared;
        const meshSubMeshes = mesh.subMeshes;
        for (const existing of selection) {
            if (existing.getMesh() !== mesh) {
                continue;
            }
            // When the mesh is gone (replacementCaptured === null), drop all its entries.
            // Otherwise prune only retired or detached entries so an unchanged sibling temporarily
            // omitted by getActiveSubMeshCandidates remains in the frozen selection for later passes.
            const shouldPrune = !replacementCaptured || existing._isRetired() || !meshSubMeshes || meshSubMeshes.indexOf(existing) === -1;
            if (shouldPrune) {
                selection.delete(existing);
                if (clearMask) {
                    existing._queuedMask &= ~mask;
                }
            }
        }
        if (replacementCaptured) {
            for (const added of replacementCaptured) {
                if (added._isDisposed && added._isRetired()) {
                    // Retired during this refresh before its release bit was claimed (e.g. a pass-skipped
                    // submesh disposed by a sibling material callback): keep the mesh pending for retry.
                    frozen.selectionRetried.add(mesh);
                    continue;
                }
                selection.add(added);
                added._queuedMask |= mask;
            }
        }
    }

    /**
     * @internal
     * The owner of the queues froze them (frozen active meshes): from now on it refreshes them after releases instead of filling them again.
     * Records the frozen evaluation: its sources (the active meshes, in their order) and the mesh each one dispatched the submeshes of (itself, a
     * level of detail, the mesh a custom selector chose, a mirrored instance itself). The entries of a mesh have the place of its first source in
     * the queues, as in an evaluation. Then claims the queues (see _claimQueues).
     * The mesh of a source is the one the evaluation recorded when it activated the source (see _recordRendered), whatever camera it selected
     * it with; the source itself if the evaluation recorded nothing.
     * @param activeMeshes the active meshes of the evaluation
     * @param frozenSelection optional frozen submesh selection tracked for release detection alongside queued entries
     */
    public _freezeQueues(activeMeshes: SmartArray<AbstractMesh>, frozenSelection: Nullable<Set<SubMesh>> = null): void {
        const frozen = (this._frozen ??= {
            sources: [],
            rendered: [],
            next: [],
            first: new Map(),
            replaced: new Set(),
            evaluated: new Set(),
            selectionRetried: new Set(),
            selection: null,
            searched: 0,
            claimedSubMeshes: new Map(),
            changed: false,
            claimDeferred: false,
            lengths: [],
            added: [],
            kept: [],
            edgeGroups: new Map(),
            edgeMasks: [],
            ready: [],
            rejected: [],
            partial: new Set(),
            incomplete: null,
            batchMeshes: [],
            batchStorages: [],
            batchInstances: [],
            batchSelf: [],
            batchCaches: [],
            batchIndex: new Map(),
            sharedEdgeOwners: [],
            sharedEdgeRenderers: [],
            sharedEdgeSources: [],
            sharedEdgeIndex: new Map(),
            stagedEdgeMatrixStacks: [],
            stagedEdgeDepth: 0,
            drawStateGeneration: 0,
            clearSavedOnUnwind: false,
            savedTokenDepth: 0,
            savedTokenBatchStarts: [],
            savedTokenEdgeStarts: [],
            savedTokenEdgeMatrixStarts: [],
            savedBatchCount: 0,
            savedBatchMeshes: [],
            savedBatchStorages: [],
            savedBatchOnlyForInstances: [],
            savedBatchDefaultRenderIds: [],
            savedBatchHadVisible: [],
            savedBatchCaches: [],
            savedBatchPrevious: [],
            savedEdgeCount: 0,
            savedEdgeMatrixCount: 0,
            savedEdgeRenderers: [],
            savedEdgeLengths: [],
            savedEdgeMatrices: [],
        });
        const recorded = this._recordedCount === activeMeshes.length ? this._recorded : null;
        this._recordedCount = 0;
        this._clearFrozenState();
        frozen.selection = frozenSelection;
        this._refreshesReleases = true;
        this._recordsEvaluation = true;
        const { sources, rendered, next, first, ready, rejected } = frozen;
        const length = activeMeshes.length;
        sources.length = rendered.length = next.length = ready.length = rejected.length = length;
        for (let index = length - 1; index >= 0; index--) {
            const source = activeMeshes.data[index];
            // a mirrored instance draws itself (InstancedMesh._activate)
            const mesh = source.isAnInstance && source._internalAbstractMeshDataInfo._actAsRegularMesh ? source : (recorded?.[index] ?? source);
            sources[index] = source;
            rendered[index] = mesh;
            ready[index] = rejected[index] = false;
            next[index] = first.get(mesh) ?? -1;
            first.set(mesh, index);
        }
        this._recorded.length = 0;
        this._claimQueues();
        frozen.searched = this._scene._releasedSubMeshCounts[this._releaseBit];
    }

    /**
     * @internal
     * The evaluation that records itself (_recordsEvaluation) activated the mesh at this index of its active meshes, and draws the given mesh
     * for it: itself, a level of detail, the mesh a custom selector chose (see _freezeQueues)
     * @param mesh the mesh drawn
     * @param index the index of the activated mesh in the active meshes
     */
    public _recordRendered(mesh: AbstractMesh, index: number): void {
        this._recorded[index] = mesh;
        this._recordedCount = index + 1;
    }

    /**
     * @internal
     * Returns the freeze-time rendered mesh recorded for `source` at `index` (e.g. its selected LOD),
     * or null when no frozen evaluation entry matches.
     * @param index the index in the frozen active meshes
     * @param source the active mesh at `index`
     * @returns the recorded rendered mesh, or null
     */
    public _getFrozenRenderedMesh(index: number, source: AbstractMesh): Nullable<AbstractMesh> {
        const frozen = this._frozen;
        if (frozen && frozen.sources[index] === source) {
            return frozen.rendered[index];
        }
        return null;
    }

    /**
     * @internal
     * The owner of the queues fills them again from now on (also called when an initial freeze fails: drops any staged recording state)
     */
    public _unfreezeQueues(): void {
        this._clearFrozenState();
        this._recorded.length = this._recordedCount = 0;
        this._dispatchRanks = null;
        this._dispatchRank = 0;
    }

    /**
     * @internal
     * Calls the callback once for each unique rendered mesh captured by the frozen evaluation.
     * @param callback receives each unique rendered mesh
     */
    public _forEachFrozenRenderedMesh(callback: (mesh: AbstractMesh) => void): void {
        const frozen = this._frozen;
        if (!frozen) {
            return;
        }
        for (const mesh of frozen.first.keys()) {
            callback(mesh);
        }
    }

    private _clearFrozenState(): void {
        this._refreshesReleases = false;
        this._recordsEvaluation = false;
        this._refreshing = false;
        this._replacedMeshes.length = 0;
        this._dispatchOrder.length = this._dispatchSources.length = 0;
        const frozen = this._frozen;
        if (frozen) {
            frozen.drawStateGeneration++;
            frozen.sources.length = frozen.rendered.length = frozen.next.length = frozen.added.length = frozen.kept.length = 0;
            frozen.ready.length = frozen.rejected.length = frozen.edgeMasks.length = 0;
            frozen.first.clear();
            frozen.replaced.clear();
            frozen.evaluated.clear();
            frozen.selectionRetried.clear();
            frozen.selection = null;
            frozen.claimedSubMeshes.clear();
            frozen.edgeGroups.clear();
            frozen.partial.clear();
            for (let i = 0; i < frozen.stagedEdgeMatrixStacks.length; i++) {
                frozen.stagedEdgeMatrixStacks[i].length = 0;
            }
            frozen.stagedEdgeDepth = 0;
            frozen.incomplete = null;
            this._releaseFrozenBatches();
            this._releaseFrozenSharedEdges();
            if (frozen.savedTokenDepth > 0) {
                // Leave restoration to each active draw's finally so nested draws unwind in call order (inner before outer)
                frozen.clearSavedOnUnwind = true;
            } else {
                this._resetSavedDrawState();
            }
            frozen.changed = false;
            if (frozen.claimDeferred) {
                // a refresh that did not end (an exception in a readiness check) deferred a claim
                frozen.claimDeferred = false;
                this._claimQueues();
            }
        }
    }

    private _resetSavedDrawState(): void {
        const frozen = this._frozen!;
        frozen.clearSavedOnUnwind = false;
        frozen.savedTokenBatchStarts.length = frozen.savedTokenEdgeStarts.length = frozen.savedTokenEdgeMatrixStarts.length = 0;
        frozen.savedBatchMeshes.length =
            frozen.savedBatchStorages.length =
            frozen.savedBatchOnlyForInstances.length =
            frozen.savedBatchDefaultRenderIds.length =
            frozen.savedBatchHadVisible.length =
            frozen.savedBatchCaches.length =
            frozen.savedBatchPrevious.length =
                0;
        frozen.savedEdgeRenderers.length = frozen.savedEdgeLengths.length = frozen.savedEdgeMatrices.length = 0;
    }

    /**
     * @internal
     * Releases the frozen evaluation when the owner of the queues is disposed, frozen or not: nothing of it stays referenced, and a refresh
     * in progress (disposed from a readiness check) stops (see _claimReplacement)
     */
    public _releaseFrozenQueues(): void {
        if (this._frozen) {
            this._frozen.claimDeferred = false;
        }
        this._unfreezeQueues();
    }

    /**
     * @internal
     * A released entry left a queue of a manager whose owner refreshes them (see RenderingGroup._RemoveRetired): its mesh waits for the next
     * refresh, which puts its replacements at the place of its first source
     * @param entry the released entry
     */
    public _recordReleased(entry: SubMesh): void {
        const frozen = this._frozen!;
        const mesh = entry.getMesh();
        // a mesh waiting for a rejected source is evaluated again at the next refresh
        frozen.partial.delete(mesh);
        if (!frozen.replaced.has(mesh)) {
            frozen.replaced.add(mesh);
            this._replacedMeshes.push(mesh);
        }
        frozen.changed = true;
    }

    /**
     * @internal
     * Starts a refresh of frozen queues: the owner calls it after a submesh this manager dispatched was released, or while replacements wait,
     * never on steady frames. Only after a release, the queues are searched for released entries, whose meshes join _replacedMeshes. The owner
     * then evaluates each of these meshes for its sources (_firstSourceOf, _nextSourceOf) as its evaluation does, and calls _endReplacement,
     * also if that evaluation throws. A refresh started from code of the application that a refresh runs (a readiness check that renders
     * the scene) does nothing: the refresh in progress ends first.
     * @returns false if no mesh lost entries, or if a refresh is in progress
     */
    public _beginReplacement(): boolean {
        if (this._refreshing) {
            return false;
        }
        const frozen = this._frozen!;
        const released = this._scene._releasedSubMeshCounts[this._releaseBit];
        if (frozen.searched !== released) {
            frozen.searched = released;
            for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
                const group = this._renderingGroups[index];
                for (let queueIndex = 0; group && queueIndex < 4; queueIndex++) {
                    const queue = group._queues[queueIndex];
                    for (let subIndex = 0; subIndex < queue.length; subIndex++) {
                        const subMesh = queue.data[subIndex];
                        if (subMesh._isDisposed && subMesh._isRetired()) {
                            this._recordReleased(subMesh);
                        }
                    }
                }
            }
            if (frozen.selection) {
                for (const subMesh of frozen.selection) {
                    if (subMesh._isDisposed && subMesh._isRetired()) {
                        this._recordReleased(subMesh);
                    }
                }
            }
        }
        if (this._replacedMeshes.length === 0) {
            return false;
        }
        this._refreshing = true;
        frozen.incomplete = null;
        frozen.claimedSubMeshes.clear();
        frozen.evaluated.clear();
        frozen.selectionRetried.clear();
        const lengths = frozen.lengths;
        let length = 0;
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const queues = this._renderingGroups[index]?._queues;
            for (let queueIndex = 0; queueIndex < 4; queueIndex++) {
                lengths[length++] = queues ? queues[queueIndex].length : 0;
            }
        }
        return true;
    }

    /**
     * @internal
     * @param mesh a mesh of _replacedMeshes
     * @returns the index of the first source of the frozen evaluation that dispatched the submeshes of the mesh, -1 if none did
     */
    public _firstSourceOf(mesh: AbstractMesh): number {
        return this._frozen!.first.get(mesh) ?? -1;
    }

    /**
     * @internal
     * @param source the index of a source
     * @returns the index of the next source that dispatched the submeshes of the same mesh, -1 if none did
     */
    public _nextSourceOf(source: number): number {
        // -1 once the queues were unfrozen or released during the refresh
        return this._frozen!.next[source] ?? -1;
    }

    /**
     * @internal
     * @param source the index of a source
     * @returns the source, null once it is disposed
     */
    public _sourceAt(source: number): Nullable<AbstractMesh> {
        const sources = this._frozen!.sources;
        const mesh = sources[source];
        if (mesh && mesh.isDisposed()) {
            sources[source] = null;
            return null;
        }
        return mesh;
    }

    /**
     * @internal
     * The owner evaluates a mesh of _replacedMeshes again, as its evaluation does: all its entries leave the queues at _endReplacement, and what
     * it dispatches for the mesh (see _claimReplacement) takes their place. Called by _beginMeshReplacement, or by the owner when no source
     * draws the mesh anymore. Nothing once the queues were unfrozen or released during the refresh.
     * @param mesh the mesh
     */
    public _replaceMesh(mesh: AbstractMesh): void {
        if (!this._refreshing) {
            return;
        }
        const frozen = this._frozen!;
        frozen.evaluated.add(mesh);
        frozen.changed = true;
    }

    /**
     * @internal
     * Records the answer of the readiness check of a source of a mesh of _replacedMeshes in this refresh: the owner checks each source of the
     * mesh, then calls _beginMeshReplacement
     * @param source the index of the source
     * @param ready the answer, false for a disposed source
     */
    public _setSourceReady(source: number, ready: boolean): void {
        if (this._refreshing) {
            this._frozen!.ready[source] = ready;
        }
    }

    /**
     * @internal
     * @param source the index of a source of the mesh being evaluated
     * @returns true if the readiness check accepted the source in this refresh
     */
    public _isSourceAccepted(source: number): boolean {
        return this._refreshing && this._frozen!.ready[source];
    }

    /**
     * @internal
     * Starts the evaluation of a mesh of _replacedMeshes for its accepted sources (see _replaceMesh), once the owner checked the readiness of
     * each one (_setSourceReady). A mesh evaluated with a rejected source waits until one of these is accepted or disposed, or until a new
     * release: meanwhile its accepted sources draw what was dispatched for them. Until _endMeshReplacement, the mesh is incomplete: an
     * exception in its evaluation leaves it waiting.
     * @param mesh the mesh
     * @returns true if the owner evaluates the mesh (and dispatches it) for its accepted sources
     */
    public _beginMeshReplacement(mesh: AbstractMesh): boolean {
        if (!this._refreshing) {
            return false;
        }
        const frozen = this._frozen!;
        const { ready, rejected, sources, next } = frozen;
        let accepted = false;
        let recovered = !frozen.partial.has(mesh);
        for (let source = frozen.first.get(mesh) ?? -1; source !== -1; source = next[source]) {
            accepted ||= ready[source];
            recovered ||= rejected[source] && (ready[source] || !sources[source]);
        }
        if (!accepted || !recovered) {
            return false;
        }
        this._replaceMesh(mesh);
        frozen.incomplete = mesh;
        const batch = frozen.batchIndex.get(mesh);
        if (batch !== undefined) {
            frozen.batchInstances[batch].length = 0;
        } else if ((mesh as Mesh)._getInstanceDataStorage?.().visibleInstances) {
            // it batched instances when the queues were frozen
            this._batchOf(mesh);
        }
        return true;
    }

    /**
     * @internal
     * The readiness check accepted an instance (not a mirrored one) of the mesh being evaluated: the batch of the mesh draws it
     * @param mesh the mesh being evaluated
     * @param instance the instance
     */
    public _addFrozenInstance(mesh: AbstractMesh, instance: AbstractMesh): void {
        if (this._refreshing) {
            this._frozen!.batchInstances[this._batchOf(mesh)].push(instance as InstancedMesh);
        }
    }

    /**
     * @internal
     * Ends the evaluation of a mesh (see _beginMeshReplacement): its batch draws the mesh itself only if a source that is not an instance was
     * accepted, and the instances accepted, as after an evaluation
     * @param mesh the mesh evaluated
     * @param drawsItself true if a source that is not an instance was accepted
     * @param intermediate true for an object renderer, false for the scene
     */
    public _endMeshReplacement(mesh: AbstractMesh, drawsItself: boolean, intermediate: boolean): void {
        const frozen = this._frozen!;
        if (!this._refreshing || frozen.incomplete !== mesh) {
            return;
        }
        frozen.incomplete = null;
        const batch = frozen.batchIndex.get(mesh);
        if (intermediate) {
            // For intermediate renderers, publish only into this manager's private batch key; shared intermediate selectors
            // (_onlyForInstancesIntermediate and intermediateDefaultRenderId) are installed and restored inside _pushFrozenDrawState
            // so a first-refresh inner renderer started from an outer rendering-group observer never clobbers the outer selector before saving it.
            const slot = batch ?? (!drawsItself || mesh._internalAbstractMeshDataInfo._onlyForInstancesIntermediate ? this._batchOf(mesh) : undefined);
            if (slot !== undefined) {
                frozen.batchSelf[slot] = drawsItself;
                this._writeFrozenBatchInstances(slot);
            }
            return;
        }
        if (batch === undefined) {
            mesh._internalAbstractMeshDataInfo._onlyForInstances = !drawsItself;
            return;
        }
        frozen.batchSelf[batch] = drawsItself;
        this._applyFrozenBatch(batch, false);
    }

    /**
     * @internal
     * Installs this intermediate renderer's refreshed batch selections and (when edges can draw) shared-edge instance lists in
     * reusable depth-indexed storage so nested draws restore the outer pass's state without allocating on steady frozen frames.
     * @param includeSharedEdges whether this pass can execute the rendering groups' edge loop
     * @returns the nesting depth token to pass to _popFrozenDrawState, or -1 if nothing was installed
     */
    public _pushFrozenDrawState(includeSharedEdges = true): number {
        const frozen = this._frozen;
        if (!frozen) {
            return -1;
        }
        const batchCount = frozen.batchMeshes.length;
        const edgeCount = includeSharedEdges ? frozen.sharedEdgeRenderers.length : 0;
        if (batchCount === 0 && edgeCount === 0) {
            return -1;
        }
        const generation = frozen.drawStateGeneration;
        const depth = frozen.savedTokenDepth;
        const batchStart = frozen.savedBatchCount;
        const edgeStart = frozen.savedEdgeCount;
        const edgeMatrixStart = frozen.savedEdgeMatrixCount;
        frozen.savedTokenBatchStarts[depth] = batchStart;
        frozen.savedTokenEdgeStarts[depth] = edgeStart;
        frozen.savedTokenEdgeMatrixStarts[depth] = edgeMatrixStart;
        frozen.savedTokenDepth = depth + 1;

        for (let batch = 0; batch < batchCount; batch++) {
            const mesh = frozen.batchMeshes[batch];
            const storage = frozen.batchStorages[batch];
            const visible = storage.visibleInstances;
            const slot = batchStart + batch;
            frozen.savedBatchMeshes[slot] = mesh;
            frozen.savedBatchStorages[slot] = storage;
            frozen.savedBatchOnlyForInstances[slot] = mesh._internalAbstractMeshDataInfo._onlyForInstancesIntermediate;
            frozen.savedBatchDefaultRenderIds[slot] = visible ? visible.intermediateDefaultRenderId : -1;
            frozen.savedBatchHadVisible[slot] = !!visible;
            frozen.savedBatchCaches[slot] = storage.batchCache;
            frozen.savedBatchPrevious[slot] = storage.previousBatch;
            let batchCache = frozen.batchCaches[batch];
            if (!batchCache) {
                const batchCacheCtor = storage.batchCache.constructor as new (parent: typeof storage) => _InstancesBatch;
                batchCache = new batchCacheCtor(storage);
                frozen.batchCaches[batch] = batchCache;
            }
            storage.batchCache = batchCache;
            storage.previousBatch = null;
            this._applyFrozenBatch(batch, true);
        }
        frozen.savedBatchCount = batchStart + batchCount;

        let matrixWrite = edgeMatrixStart;
        for (let edge = 0; edge < edgeCount; edge++) {
            const edgesRenderer = frozen.sharedEdgeRenderers[edge];
            const customInstances = edgesRenderer.customInstances;
            const len = customInstances.length;
            const slot = edgeStart + edge;
            frozen.savedEdgeRenderers[slot] = edgesRenderer;
            frozen.savedEdgeLengths[slot] = len;
            for (let i = 0; i < len; i++) {
                frozen.savedEdgeMatrices[matrixWrite++] = customInstances.data[i];
            }
        }
        frozen.savedEdgeCount = edgeStart + edgeCount;
        frozen.savedEdgeMatrixCount = matrixWrite;

        if (edgeCount > 0) {
            try {
                this._applyFrozenSharedEdges(generation);
            } catch (error) {
                this._popFrozenDrawState(depth);
                throw error;
            }
            if (frozen.drawStateGeneration !== generation) {
                // Unfrozen during a world-matrix observer: unwind this inner scope now before returning to the unfrozen draw
                this._popFrozenDrawState(depth);
                return -1;
            }
        }

        return depth;
    }

    /**
     * @internal
     * Restores the batch selections and shared-edge instance lists saved by the matching _pushFrozenDrawState call.
     * @param depth the nesting depth token returned by _pushFrozenDrawState
     */
    public _popFrozenDrawState(depth: number): void {
        const frozen = this._frozen;
        if (!frozen || depth < 0 || depth >= frozen.savedTokenDepth) {
            return;
        }
        const batchStart = frozen.savedTokenBatchStarts[depth];
        const edgeStart = frozen.savedTokenEdgeStarts[depth];
        const edgeMatrixStart = frozen.savedTokenEdgeMatrixStarts[depth];

        let matrixReadEnd = frozen.savedEdgeMatrixCount;
        for (let slot = frozen.savedEdgeCount - 1; slot >= edgeStart; slot--) {
            const edgesRenderer = frozen.savedEdgeRenderers[slot]!;
            const len = frozen.savedEdgeLengths[slot];
            const matrixReadStart = matrixReadEnd - len;
            const customInstances = edgesRenderer.customInstances;
            customInstances.reset();
            for (let i = matrixReadStart; i < matrixReadEnd; i++) {
                customInstances.push(frozen.savedEdgeMatrices[i]!);
                frozen.savedEdgeMatrices[i] = null;
            }
            frozen.savedEdgeRenderers[slot] = null;
            matrixReadEnd = matrixReadStart;
        }
        frozen.savedEdgeCount = edgeStart;
        frozen.savedEdgeMatrixCount = edgeMatrixStart;

        for (let slot = frozen.savedBatchCount - 1; slot >= batchStart; slot--) {
            const mesh = frozen.savedBatchMeshes[slot]!;
            const storage = frozen.savedBatchStorages[slot]!;
            mesh._internalAbstractMeshDataInfo._onlyForInstancesIntermediate = frozen.savedBatchOnlyForInstances[slot];
            if (frozen.savedBatchHadVisible[slot] && storage.visibleInstances) {
                storage.visibleInstances.intermediateDefaultRenderId = frozen.savedBatchDefaultRenderIds[slot];
            }
            storage.batchCache = frozen.savedBatchCaches[slot]!;
            storage.previousBatch = frozen.savedBatchPrevious[slot];
            frozen.savedBatchMeshes[slot] = null;
            frozen.savedBatchStorages[slot] = null;
            frozen.savedBatchCaches[slot] = null;
            frozen.savedBatchPrevious[slot] = null;
        }
        frozen.savedBatchCount = batchStart;
        frozen.savedTokenDepth = depth;
        if (depth === 0 && frozen.clearSavedOnUnwind) {
            this._resetSavedDrawState();
        }
    }

    /**
     * @internal
     * Populates each refreshed shared-edge renderer's customInstances from the accepted sources recorded for this pass.
     * Runs at draw time rather than during queue commit so notifying world-matrix observers cannot interrupt queue publication.
     * @param expectedGeneration optional draw-state generation; aborts immediately if unfrozen/cleared during a matrix read
     */
    public _applyFrozenSharedEdges(expectedGeneration?: number): void {
        const frozen = this._frozen;
        if (!frozen || frozen.sharedEdgeRenderers.length === 0) {
            return;
        }
        const generation = expectedGeneration ?? frozen.drawStateGeneration;
        const depth = frozen.stagedEdgeDepth++;
        let staged = frozen.stagedEdgeMatrixStacks[depth];
        if (!staged) {
            staged = [];
            frozen.stagedEdgeMatrixStacks[depth] = staged;
        }
        staged.length = 0;
        try {
            for (let slot = 0; slot < frozen.sharedEdgeRenderers.length; slot++) {
                if (frozen.drawStateGeneration !== generation) {
                    return;
                }
                const owner = frozen.sharedEdgeOwners[slot];
                const edgesRenderer = frozen.sharedEdgeRenderers[slot];
                if (owner.isDisposed() || !owner.edgesShareWithInstances || !edgesRenderer.isEnabled) {
                    continue;
                }
                staged.length = 0;
                const sources = frozen.sharedEdgeSources[slot];
                for (let i = 0; i < sources.length; i++) {
                    const source = sources[i];
                    if (!source.isDisposed()) {
                        const worldMatrix = source.getWorldMatrix();
                        if (frozen.drawStateGeneration !== generation) {
                            return;
                        }
                        staged.push(worldMatrix);
                    }
                }
                const customInstances = edgesRenderer.customInstances;
                customInstances.reset();
                for (let i = 0; i < staged.length; i++) {
                    customInstances.push(staged[i]);
                }
            }
        } finally {
            staged.length = 0;
            if (frozen.drawStateGeneration === generation && frozen.stagedEdgeDepth > 0) {
                frozen.stagedEdgeDepth--;
            }
        }
    }

    private _writeFrozenBatchInstances(batch: number): void {
        const frozen = this._frozen!;
        const instances = frozen.batchInstances[batch];
        const storage = frozen.batchStorages[batch];
        let visible = storage.visibleInstances;
        if (!visible) {
            if (instances.length === 0) {
                return;
            }
            visible = storage.visibleInstances = { defaultRenderId: -1, selfDefaultRenderId: -1, intermediateDefaultRenderId: -1 };
        }
        visible[this._batchKey] = instances.length ? instances : null;
    }

    private _sharedEdgesOf(owner: Mesh, edgesRenderer: IEdgesRenderer): number {
        const frozen = this._frozen!;
        let slot = frozen.sharedEdgeIndex.get(owner);
        if (slot === undefined) {
            slot = frozen.sharedEdgeOwners.length;
            frozen.sharedEdgeIndex.set(owner, slot);
            frozen.sharedEdgeOwners.push(owner);
            frozen.sharedEdgeRenderers.push(edgesRenderer);
            frozen.sharedEdgeSources.push([]);
        }
        return slot;
    }

    private _releaseFrozenSharedEdges(): void {
        const frozen = this._frozen!;
        frozen.sharedEdgeOwners.length = frozen.sharedEdgeRenderers.length = frozen.sharedEdgeSources.length = 0;
        frozen.sharedEdgeIndex.clear();
    }

    private _dropSharedEdges(owner: AbstractMesh): void {
        const frozen = this._frozen!;
        const slot = frozen.sharedEdgeIndex.get(owner as Mesh);
        if (slot === undefined) {
            return;
        }
        const last = frozen.sharedEdgeOwners.length - 1;
        frozen.sharedEdgeIndex.delete(owner as Mesh);
        if (slot !== last) {
            frozen.sharedEdgeOwners[slot] = frozen.sharedEdgeOwners[last];
            frozen.sharedEdgeRenderers[slot] = frozen.sharedEdgeRenderers[last];
            frozen.sharedEdgeSources[slot] = frozen.sharedEdgeSources[last];
            frozen.sharedEdgeIndex.set(frozen.sharedEdgeOwners[slot], slot);
        }
        frozen.sharedEdgeOwners.length = frozen.sharedEdgeRenderers.length = frozen.sharedEdgeSources.length = last;
    }

    private _batchOf(mesh: AbstractMesh): number {
        const frozen = this._frozen!;
        let batch = frozen.batchIndex.get(mesh);
        if (batch === undefined) {
            const storage = (mesh as Mesh)._getInstanceDataStorage();
            batch = frozen.batchMeshes.length;
            frozen.batchIndex.set(mesh, batch);
            frozen.batchMeshes.push(mesh as Mesh);
            frozen.batchStorages.push(storage);
            frozen.batchInstances.push([]);
            frozen.batchSelf.push(true);
            frozen.batchCaches.push(null);
        }
        return batch;
    }

    // The batch of the mesh reads the instances of its default render id and whether the mesh renders itself (Mesh._getInstancesRenderList):
    // they are those of this manager, under a key of its own
    private _applyFrozenBatch(batch: number, intermediate: boolean): void {
        const frozen = this._frozen!;
        const info = frozen.batchMeshes[batch]._internalAbstractMeshDataInfo;
        const instances = frozen.batchInstances[batch];
        if (intermediate) {
            info._onlyForInstancesIntermediate = !frozen.batchSelf[batch];
        } else {
            info._onlyForInstances = !frozen.batchSelf[batch];
        }
        const storage = frozen.batchStorages[batch];
        let visible = storage.visibleInstances;
        if (!visible) {
            if (instances.length === 0) {
                return;
            }
            visible = storage.visibleInstances = { defaultRenderId: -1, selfDefaultRenderId: -1, intermediateDefaultRenderId: -1 };
        }
        if (intermediate) {
            visible.intermediateDefaultRenderId = this._batchKey;
        } else {
            visible.defaultRenderId = this._batchKey;
        }
        visible[this._batchKey] = instances.length ? instances : null;
    }

    // The instance storages reference none of the instances of the batches of this manager anymore: an evaluation registers them again
    private _releaseFrozenBatches(): void {
        const frozen = this._frozen!;
        for (let batch = 0; batch < frozen.batchMeshes.length; batch++) {
            const visible = frozen.batchStorages[batch].visibleInstances;
            if (visible?.[this._batchKey]) {
                visible[this._batchKey] = null;
            }
        }
        frozen.batchMeshes.length = frozen.batchStorages.length = frozen.batchInstances.length = frozen.batchSelf.length = frozen.batchCaches.length = 0;
        frozen.batchIndex.clear();
    }

    // A disposed mesh leaves the batches (the last one takes its place)
    private _dropBatch(mesh: AbstractMesh): void {
        const frozen = this._frozen!;
        const batch = frozen.batchIndex.get(mesh);
        if (batch === undefined) {
            return;
        }
        const visible = frozen.batchStorages[batch].visibleInstances;
        if (visible?.[this._batchKey]) {
            visible[this._batchKey] = null;
        }
        const last = frozen.batchMeshes.length - 1;
        frozen.batchIndex.delete(mesh);
        if (batch !== last) {
            frozen.batchMeshes[batch] = frozen.batchMeshes[last];
            frozen.batchStorages[batch] = frozen.batchStorages[last];
            frozen.batchInstances[batch] = frozen.batchInstances[last];
            frozen.batchSelf[batch] = frozen.batchSelf[last];
            frozen.batchCaches[batch] = frozen.batchCaches[last];
            frozen.batchIndex.set(frozen.batchMeshes[batch], batch);
        }
        frozen.batchMeshes.length = frozen.batchStorages.length = frozen.batchInstances.length = frozen.batchSelf.length = frozen.batchCaches.length = last;
    }

    /**
     * @internal
     * @param subMesh a submesh the owner evaluates for a source
     * @param source the index of the source
     * @returns true the first time in a refresh, as the dispatch flag of an evaluation: the owner then evaluates (and dispatches) it. False
     * once the queues were unfrozen or released during the refresh: nothing is dispatched into them anymore.
     */
    public _claimReplacement(subMesh: SubMesh, source: number): boolean {
        const frozen = this._frozen!;
        if (!this._refreshing || frozen.claimedSubMeshes.has(subMesh)) {
            return false;
        }
        frozen.claimedSubMeshes.set(subMesh, source);
        return true;
    }

    /**
     * @internal
     * Ends a refresh. In each queue, the released entries and those of the meshes evaluated again leave it, and what the owner dispatched goes
     * to the place of the source it was dispatched for: a queue keeps the order of an evaluation, its sources in their order, and the submeshes
     * of each in the order they were dispatched. One pass per queue, in reused storage. A release raised meanwhile (an observer, a readiness
     * check) leaves its mesh in _replacedMeshes, as a mesh whose sources were not ready does.
     * The edges renderers of the groups and their emptiness follow their queues as in an evaluation, and _dispatchOrder lists the entries.
     * A claim of the queues deferred during the refresh (see _claimQueues) runs then.
     * @returns true if the queues changed
     */
    public _endReplacement(): boolean {
        if (!this._refreshing) {
            // unfrozen or released during the refresh (code of the application): nothing was kept of it
            return false;
        }
        this._refreshing = false;
        const changed = this._mergeReplacements();
        const frozen = this._frozen!;
        if (frozen.claimDeferred) {
            frozen.claimDeferred = false;
            this._claimQueues();
        }
        return changed;
    }

    private _mergeReplacements(): boolean {
        const frozen = this._frozen!;
        const { replaced, evaluated, sources, rendered, next, ready, rejected, partial } = frozen;
        const meshes = this._replacedMeshes;
        let kept = 0;
        for (let index = 0; index < meshes.length; index++) {
            const mesh = meshes[index];
            if (evaluated.has(mesh)) {
                // an evaluation interrupted by an exception or whose newly captured selection-only entry retired before
                // its release bit was claimed is made again; a source rejected by the readiness check waits on its own
                let waits = mesh === frozen.incomplete || frozen.selectionRetried.has(mesh);
                if (waits) {
                    partial.delete(mesh);
                } else if (!mesh.isDisposed()) {
                    for (let source = frozen.first.get(mesh) ?? -1; source !== -1; source = next[source]) {
                        rejected[source] = !!sources[source] && !ready[source];
                        waits ||= rejected[source];
                    }
                    if (waits) {
                        partial.add(mesh);
                    }
                }
                if (waits) {
                    meshes[kept++] = mesh;
                    continue;
                }
                replaced.delete(mesh);
                partial.delete(mesh);
                if (mesh.isDisposed()) {
                    // nothing of a disposed mesh stays referenced until the unfreeze
                    for (let source = frozen.first.get(mesh) ?? -1; source !== -1; source = next[source]) {
                        sources[source] = rendered[source] = null;
                    }
                    frozen.first.delete(mesh);
                    this._dropBatch(mesh);
                    this._dropSharedEdges(mesh);
                }
            } else {
                meshes[kept++] = mesh;
            }
        }
        meshes.length = kept;
        frozen.incomplete = null;
        frozen.selectionRetried.clear();
        if (!frozen.changed) {
            return false;
        }
        frozen.changed = false;

        const { lengths, added, first, claimedSubMeshes } = frozen;
        const ranks = this._dispatchRanks;
        const compareEvaluationOrder = (a: SubMesh, b: SubMesh) => a._queueOrder - b._queueOrder || (ranks?.get(a) ?? 0) - (ranks?.get(b) ?? 0);
        let queueIndex = 0;
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const group = this._renderingGroups[index];
            if (!group) {
                queueIndex += 4;
                continue;
            }
            for (let queueOfGroup = 0; queueOfGroup < 4; queueOfGroup++) {
                const queue = group._queues[queueOfGroup];
                const data = queue.data;
                const length = queue.length;
                const start = Math.min(lengths[queueIndex++] ?? 0, length);
                let addedCount = 0;
                for (let read = start; read < length; read++) {
                    const subMesh = data[read];
                    if (subMesh._isDisposed && subMesh._isRetired()) {
                        this._recordReleased(subMesh);
                    } else {
                        subMesh._queueOrder = claimedSubMeshes.get(subMesh) ?? 0;
                        added[addedCount++] = subMesh;
                    }
                }
                let keptCount = 0;
                let place = -1;
                let inOrder = true;
                for (let read = 0; read < start; read++) {
                    const subMesh = data[read];
                    if (subMesh._isDisposed && subMesh._isRetired()) {
                        if (!evaluated.has(subMesh.getMesh())) {
                            this._recordReleased(subMesh);
                        }
                        continue;
                    }
                    if (evaluated.has(subMesh.getMesh()) || claimedSubMeshes.has(subMesh)) {
                        continue;
                    }
                    place = first.get(subMesh.getMesh()) ?? place;
                    subMesh._queueOrder = place;
                    inOrder &&= keptCount === 0 || compareEvaluationOrder(data[keptCount - 1], subMesh) <= 0;
                    data[keptCount++] = subMesh;
                }
                if (!inOrder) {
                    // the sort of a draw reorders a queue in place when it is full: the entries kept go back to the order of the evaluation
                    const kept = frozen.kept;
                    kept.length = keptCount;
                    for (let read = 0; read < keptCount; read++) {
                        kept[read] = data[read];
                    }
                    kept.sort(compareEvaluationOrder);
                    for (let read = 0; read < keptCount; read++) {
                        data[read] = kept[read];
                    }
                    kept.length = 0;
                }
                if (addedCount > 1) {
                    // stable: the submeshes dispatched for a source keep the order they were dispatched in
                    added.length = addedCount;
                    added.sort(RenderingManager._CompareQueueOrder);
                }
                // both lists are in order: merged from their ends, in place
                let write = keptCount + addedCount - 1;
                let keptIndex = keptCount - 1;
                for (let addedIndex = addedCount - 1; addedIndex >= 0; write--) {
                    if (keptIndex >= 0 && data[keptIndex]._queueOrder > added[addedIndex]._queueOrder) {
                        data[write] = data[keptIndex--];
                    } else {
                        data[write] = added[addedIndex--];
                    }
                }
                queue.length = keptCount + addedCount;
            }
            group._releasedEntriesRemoved();
        }
        added.length = 0;
        claimedSubMeshes.clear();
        this._orderEntries();
        return true;
    }

    // After a refresh: _dispatchOrder lists the entries of the queues in the order of an evaluation (the mesh of each source in their order, its
    // submeshes in the order they were dispatched), and the edges renderers of each group are those an evaluation registers, in its order: at a
    // dispatch (RenderingGroup.dispatch), the one of a mesh evaluated again if it draws in the group, the one the group had for another mesh
    // that still draws in it; at the activation of a source (Mesh._postActivate, InstancedMesh._postActivate), the one it registered, which a
    // refresh does not activate again. The groups the renderers were registered in are read in constant time, from reused storage.
    private _orderEntries(): void {
        const frozen = this._frozen!;
        const { sources, rendered, first, evaluated, edgeGroups, edgeMasks, kept } = frozen;
        const groupCount = RenderingManager.MAX_RENDERINGGROUPS - RenderingManager.MIN_RENDERINGGROUPS;
        const words = (groupCount + 31) >>> 5;
        // the group of each entry, in its stamp
        const stamp = RenderingManager._QueueStamp + 1;
        RenderingManager._QueueStamp += groupCount;
        for (let group = 0; group < groupCount; group++) {
            const renderingGroup = this._renderingGroups[group + RenderingManager.MIN_RENDERINGGROUPS];
            if (!renderingGroup) {
                continue;
            }
            for (const queue of renderingGroup._queues) {
                for (let index = 0; index < queue.length; index++) {
                    queue.data[index]._queueStamp = stamp + group;
                }
            }
            const groupEdges = renderingGroup._edgesRenderers;
            for (let index = 0; index < groupEdges.length; index++) {
                const edgesRenderer = groupEdges.data[index];
                let slot = edgeGroups.get(edgesRenderer);
                if (slot === undefined) {
                    slot = edgeMasks.length;
                    edgeGroups.set(edgesRenderer, slot);
                    for (let word = 0; word < words; word++) {
                        edgeMasks.push(0);
                    }
                }
                edgeMasks[slot + (group >>> 5)] |= 1 << (group & 31);
            }
            groupEdges.reset();
        }

        for (const mesh of evaluated) {
            const owner = mesh as Mesh;
            const sharedEdges = owner.edgesShareWithInstances ? owner._edgesRenderer : null;
            if (sharedEdges?.isEnabled) {
                const slot = this._sharedEdgesOf(owner, sharedEdges);
                frozen.sharedEdgeRenderers[slot] = sharedEdges;
                frozen.sharedEdgeSources[slot].length = 0;
            } else {
                this._dropSharedEdges(owner);
            }
        }
        const order = this._dispatchOrder;
        const orderSources = this._dispatchSources;
        const ranks = this._dispatchRanks;
        const compareRank = (a: SubMesh, b: SubMesh) => (ranks?.get(a) ?? 0) - (ranks?.get(b) ?? 0);
        let count = 0;
        for (let index = 0; index < rendered.length; index++) {
            const mesh = rendered[index];
            const subMeshes = mesh?.subMeshes;
            if (mesh && subMeshes && first.get(mesh) === index) {
                const start = count;
                let ranked = true;
                for (let subIndex = 0; subIndex < subMeshes.length; subIndex++) {
                    const subMesh = subMeshes[subIndex];
                    const group = subMesh._queueStamp - stamp;
                    if (group < 0 || group >= groupCount) {
                        continue;
                    }
                    ranked &&= count === start || (ranks?.get(order[count - 1]) ?? 0) <= (ranks?.get(subMesh) ?? 0);
                    order[count] = subMesh;
                    orderSources[count++] = sources[index] ?? mesh;
                }
                if (!ranked) {
                    // in the order of the dispatch (Scene.getActiveSubMeshCandidates can reorder the submeshes): sorted in reused storage
                    kept.length = count - start;
                    for (let at = start; at < count; at++) {
                        kept[at - start] = order[at];
                    }
                    kept.sort(compareRank);
                    for (let at = start; at < count; at++) {
                        order[at] = kept[at - start];
                    }
                    kept.length = 0;
                }
                const edgesRenderer = mesh._edgesRenderer;
                if (edgesRenderer && count > start) {
                    const slot = edgeGroups.get(edgesRenderer);
                    const drawn = evaluated.has(mesh) && mesh.isEnabled() && mesh.isVisible && edgesRenderer.isEnabled;
                    for (let at = start; at < count; at++) {
                        const group = order[at]._queueStamp - stamp;
                        if (evaluated.has(mesh) ? drawn : this._edgesRegistered(slot, group)) {
                            this._renderingGroups[group + RenderingManager.MIN_RENDERINGGROUPS]._edgesRenderers.pushNoDuplicate(edgesRenderer);
                        }
                    }
                }
            }
            const source = sources[index];
            if (source) {
                this._keepActivationEdges(index, source);
            }
        }
        order.length = orderSources.length = count;
        edgeGroups.clear();
        edgeMasks.length = 0;
        for (let group = 0; group < groupCount; group++) {
            this._renderingGroups[group + RenderingManager.MIN_RENDERINGGROUPS]?._updateEmpty();
        }
    }

    // whether an edges renderer was registered in a group before the refresh (see _orderEntries)
    private _edgesRegistered(slot: number | undefined, group: number): boolean {
        return slot !== undefined && (this._frozen!.edgeMasks[slot + (group >>> 5)] & (1 << (group & 31))) !== 0;
    }

    // The edges renderer the activation of a source registers (an instance: the one its source mesh shares with its instances if it is enabled,
    // else its own; a mesh: the one it shares) goes back where it was. If a refresh dispatched the mesh of the source again, it goes to the
    // group of that mesh as the activation puts it there: only if the readiness check accepted the source.
    private _keepActivationEdges(index: number, source: AbstractMesh): void {
        const frozen = this._frozen!;
        const { evaluated, edgeGroups } = frozen;
        let owner = source as Mesh;
        let edgesRenderer: Nullable<IEdgesRenderer> = null;
        let isShared = false;
        if (source.isAnInstance) {
            owner = (source as InstancedMesh).sourceMesh;
            const shared = owner.edgesShareWithInstances ? owner._edgesRenderer : null;
            if (evaluated.has(owner)) {
                if (shared?.isEnabled) {
                    edgesRenderer = shared;
                    isShared = true;
                } else if (source._edgesRenderer?.isEnabled) {
                    edgesRenderer = source._edgesRenderer;
                }
            } else {
                edgesRenderer = shared && edgeGroups.has(shared) ? shared : source._edgesRenderer;
            }
        } else if (owner.edgesShareWithInstances) {
            if (evaluated.has(owner)) {
                if (owner._edgesRenderer?.isEnabled) {
                    edgesRenderer = owner._edgesRenderer;
                    isShared = true;
                }
            } else {
                edgesRenderer = owner._edgesRenderer;
            }
        }
        if (!edgesRenderer) {
            return;
        }
        const group = owner._renderingGroup;
        if (evaluated.has(owner)) {
            const rendered = frozen.rendered[index];
            const accepted = (!rendered || !evaluated.has(rendered) || frozen.ready[index]) && (source.isAnInstance || (owner.isEnabled() && owner.isVisible));
            if (accepted && group && this._renderingGroups[group.index] === group) {
                group._edgesRenderers.pushNoDuplicate(edgesRenderer);
                if (isShared) {
                    const slot = frozen.sharedEdgeIndex.get(owner);
                    if (slot !== undefined) {
                        frozen.sharedEdgeSources[slot].push(source);
                    }
                }
            }
            return;
        }
        const slot = edgeGroups.get(edgesRenderer);
        if (slot === undefined) {
            return;
        }
        for (let index = 0; index < RenderingManager.MAX_RENDERINGGROUPS - RenderingManager.MIN_RENDERINGGROUPS; index++) {
            if (this._edgesRegistered(slot, index)) {
                this._renderingGroups[index + RenderingManager.MIN_RENDERINGGROUPS]?._edgesRenderers.pushNoDuplicate(edgesRenderer);
            }
        }
    }

    private static _CompareQueueOrder(a: SubMesh, b: SubMesh): number {
        return a._queueOrder - b._queueOrder;
    }

    /**
     * @internal
     * Synchronizes the bounds of the submeshes of a mesh a refresh evaluates again, as an evaluation does before it reads them (frustum test,
     * distance key): a level of detail with the world matrix of its master (Mesh.getLOD), then a billboard one with its own.
     * @param mesh the mesh whose submeshes are evaluated
     */
    public static _SyncReplacementBounds(mesh: AbstractMesh): void {
        const master = mesh._masterMesh;
        if (master) {
            master.computeWorldMatrix();
            mesh._updateSubMeshesBoundingInfo(master.worldMatrixFromCache);
            if (mesh.billboardMode !== 0) {
                mesh.computeWorldMatrix();
            }
            return;
        }
        mesh.computeWorldMatrix();
        if (!mesh.doNotSyncBoundingInfo) {
            mesh._updateBoundingInfo();
        }
    }

    /**
     * Overrides the default sort function applied in the rendering group to prepare the meshes.
     * This allowed control for front to back rendering or reversely depending of the special needs.
     *
     * @param renderingGroupId The rendering group id corresponding to its index
     * @param opaqueSortCompareFn The opaque queue comparison function use to sort.
     * @param alphaTestSortCompareFn The alpha test queue comparison function use to sort.
     * @param transparentSortCompareFn The transparent queue comparison function use to sort.
     */
    public setRenderingOrder(
        renderingGroupId: number,
        opaqueSortCompareFn: Nullable<(a: SubMesh, b: SubMesh) => number> = null,
        alphaTestSortCompareFn: Nullable<(a: SubMesh, b: SubMesh) => number> = null,
        transparentSortCompareFn: Nullable<(a: SubMesh, b: SubMesh) => number> = null
    ) {
        this._customOpaqueSortCompareFn[renderingGroupId] = opaqueSortCompareFn;
        this._customAlphaTestSortCompareFn[renderingGroupId] = alphaTestSortCompareFn;
        this._customTransparentSortCompareFn[renderingGroupId] = transparentSortCompareFn;

        if (this._renderingGroups[renderingGroupId]) {
            const group = this._renderingGroups[renderingGroupId];
            group.opaqueSortCompareFn = this._customOpaqueSortCompareFn[renderingGroupId];
            group.alphaTestSortCompareFn = this._customAlphaTestSortCompareFn[renderingGroupId];
            group.transparentSortCompareFn = this._customTransparentSortCompareFn[renderingGroupId];
        }
    }

    /**
     * Specifies whether or not the stencil and depth buffer are cleared between two rendering groups.
     *
     * @param renderingGroupId The rendering group id corresponding to its index
     * @param autoClearDepthStencil Automatically clears depth and stencil between groups if true.
     * @param depth Automatically clears depth between groups if true and autoClear is true.
     * @param stencil Automatically clears stencil between groups if true and autoClear is true.
     */
    public setRenderingAutoClearDepthStencil(renderingGroupId: number, autoClearDepthStencil: boolean, depth = true, stencil = true): void {
        this._autoClearDepthStencil[renderingGroupId] = {
            autoClear: autoClearDepthStencil,
            depth: depth,
            stencil: stencil,
        };
    }

    /**
     * Gets the current auto clear configuration for one rendering group of the rendering
     * manager.
     * @param index the rendering group index to get the information for
     * @returns The auto clear setup for the requested rendering group
     */
    public getAutoClearDepthStencilSetup(index: number): IRenderingManagerAutoClearSetup {
        return this._autoClearDepthStencil[index];
    }
}
