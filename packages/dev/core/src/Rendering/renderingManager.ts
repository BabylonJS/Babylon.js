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
import { type Mesh } from "../Meshes/mesh";
import { type InstancedMesh } from "../Meshes/instancedMesh";
import { type IEdgesRenderer } from "./edgesRenderer";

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
            this.restoreDispachedFlags();
        } else {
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
        // the count of the bit of the manager when the queues were last searched for released entries
        searched: number;
        // stamps of a refresh (SubMesh._queueStamp): the submeshes of the meshes evaluated again, and those evaluated for a source
        removed: number;
        claimed: number;
        // set when entries left the queues or meshes are evaluated again: the queues are put in order at _endReplacement
        changed: boolean;
        // set when maintainStateBetweenFrames claimed the queues while a refresh merged into them: they are claimed once it ends
        claimDeferred: boolean;
        // reused storage: the lengths of the queues, the entries a refresh added to a queue and those it kept, the groups each edges
        // renderer was registered in before a refresh (a bit per group)
        lengths: number[];
        added: SubMesh[];
        kept: SubMesh[];
        edgeGroups: Map<IEdgesRenderer, number>;
    }> = null;
    // the rank of the next submesh dispatched while _recordsEvaluation is set (SubMesh._queueRank)
    private _dispatchRank = 0;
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
            for (const step of this._scene._beforeRenderingGroupDrawStage) {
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
            for (const step of this._scene._afterRenderingGroupDrawStage) {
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
        this._releaseFrozenQueues();
        this.freeRenderingGroups();
        this._renderingGroups.length = 0;
        this._renderingGroupInfo = null;
    }

    /**
     * Clear the info related to rendering groups preventing retention points during dispose.
     */
    public freeRenderingGroups(): void {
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
        if (this.maintainStateBetweenFrames && spriteManager._wasDispatched) {
            return;
        }
        spriteManager._wasDispatched = true;
        this.getRenderingGroup(spriteManager.renderingGroupId).dispatchSprites(spriteManager);
    }

    /**
     * Add a particle system to the rendering manager in order to render it this frame.
     * @param particleSystem Define the particle system to render
     */
    public dispatchParticles(particleSystem: IParticleSystem) {
        if (this.maintainStateBetweenFrames && particleSystem._wasDispatched) {
            return;
        }
        particleSystem._wasDispatched = true;
        this.getRenderingGroup(particleSystem.renderingGroupId).dispatchParticles(particleSystem);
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
        if (this.maintainStateBetweenFrames && subMesh._wasDispatched) {
            return;
        }
        subMesh._wasDispatched = true;
        subMesh._queuedMask |= this._releaseMask;
        if (this._recordsEvaluation) {
            subMesh._queueRank = this._dispatchRank++;
        }
        this.getRenderingGroup(mesh.renderingGroupId).dispatch(subMesh, mesh, material);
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
     * The owner of the queues froze them (frozen active meshes): from now on it refreshes them after releases instead of filling them again.
     * Records the frozen evaluation: its sources (the active meshes, in their order) and the mesh each one dispatched the submeshes of (itself, a
     * level of detail, the mesh a custom selector chose, a mirrored instance itself). The entries of a mesh have the place of its first source in
     * the queues, as in an evaluation. Then claims the queues (see _claimQueues).
     * The mesh of a source is the selection the evaluation made in this frame (the level of detail cache, stamped with the frame): the one
     * of the given camera, which the owner reads as its evaluation does, or the one made with another camera if an observer switched the
     * camera of the scene during the evaluation.
     * @param activeMeshes the active meshes of the evaluation
     * @param lodCamera the camera the evaluation selected the levels of detail with
     */
    public _freezeQueues(activeMeshes: SmartArray<AbstractMesh>, lodCamera: Nullable<Camera>): void {
        const frozen = (this._frozen ??= {
            sources: [],
            rendered: [],
            next: [],
            first: new Map(),
            replaced: new Set(),
            evaluated: new Set(),
            searched: 0,
            removed: 0,
            claimed: 0,
            changed: false,
            claimDeferred: false,
            lengths: [],
            added: [],
            kept: [],
            edgeGroups: new Map(),
        });
        this._unfreezeQueues();
        this._refreshesReleases = true;
        this._recordsEvaluation = true;
        const { sources, rendered, next, first } = frozen;
        const length = activeMeshes.length;
        const frameId = this._scene.getFrameId();
        sources.length = rendered.length = next.length = length;
        for (let index = length - 1; index >= 0; index--) {
            const source = activeMeshes.data[index];
            let mesh: AbstractMesh = source;
            if (lodCamera && !(source.isAnInstance && source._internalAbstractMeshDataInfo._actAsRegularMesh)) {
                const selections = source._internalAbstractMeshDataInfo._currentLOD;
                let selection = selections.get(lodCamera);
                if (!selection || selection[1] !== frameId) {
                    selection = undefined;
                    for (const other of selections.values()) {
                        if (other[1] === frameId) {
                            selection = other;
                            break;
                        }
                    }
                }
                mesh = selection?.[0] ?? source;
            }
            sources[index] = source;
            rendered[index] = mesh;
            next[index] = first.get(mesh) ?? -1;
            first.set(mesh, index);
        }
        this._claimQueues();
        frozen.searched = this._scene._releasedSubMeshCounts[this._releaseBit];
    }

    /**
     * @internal
     * The owner of the queues fills them again from now on
     */
    public _unfreezeQueues(): void {
        this._refreshesReleases = false;
        this._recordsEvaluation = false;
        this._refreshing = false;
        this._replacedMeshes.length = 0;
        this._dispatchOrder.length = this._dispatchSources.length = 0;
        const frozen = this._frozen;
        if (frozen) {
            frozen.sources.length = frozen.rendered.length = frozen.next.length = frozen.added.length = frozen.kept.length = 0;
            frozen.first.clear();
            frozen.replaced.clear();
            frozen.evaluated.clear();
            frozen.edgeGroups.clear();
            frozen.changed = false;
            if (frozen.claimDeferred) {
                // a refresh that did not end (an exception in a readiness check) deferred a claim
                frozen.claimDeferred = false;
                this._claimQueues();
            }
        }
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
        }
        if (this._replacedMeshes.length === 0) {
            return false;
        }
        this._refreshing = true;
        frozen.removed = ++RenderingManager._QueueStamp;
        frozen.claimed = ++RenderingManager._QueueStamp;
        frozen.evaluated.clear();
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
     * it dispatches for the mesh (see _claimReplacement) takes their place. Called once the readiness check accepts a source of the mesh, or
     * when no source draws it anymore. Nothing once the queues were unfrozen or released during the refresh.
     * @param mesh the mesh
     */
    public _replaceMesh(mesh: AbstractMesh): void {
        if (!this._refreshing) {
            return;
        }
        const frozen = this._frozen!;
        frozen.evaluated.add(mesh);
        frozen.changed = true;
        const subMeshes = mesh.subMeshes;
        for (let index = 0; subMeshes && index < subMeshes.length; index++) {
            subMeshes[index]._queueStamp = frozen.removed;
        }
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
        if (!this._refreshing || subMesh._queueStamp === frozen.claimed) {
            return false;
        }
        subMesh._queueStamp = frozen.claimed;
        subMesh._queueOrder = source;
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
        const { replaced, evaluated, sources, rendered, next } = frozen;
        const meshes = this._replacedMeshes;
        let kept = 0;
        for (let index = 0; index < meshes.length; index++) {
            const mesh = meshes[index];
            if (evaluated.has(mesh)) {
                replaced.delete(mesh);
                if (mesh.isDisposed()) {
                    // nothing of a disposed mesh stays referenced until the unfreeze
                    for (let source = frozen.first.get(mesh) ?? -1; source !== -1; source = next[source]) {
                        sources[source] = rendered[source] = null;
                    }
                    frozen.first.delete(mesh);
                }
            } else {
                meshes[kept++] = mesh;
            }
        }
        meshes.length = kept;
        if (!frozen.changed) {
            return false;
        }
        frozen.changed = false;

        const { lengths, added, first, removed, claimed } = frozen;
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
                    if (subMesh._queueStamp === removed || subMesh._queueStamp === claimed) {
                        continue;
                    }
                    place = first.get(subMesh.getMesh()) ?? place;
                    subMesh._queueOrder = place;
                    inOrder &&= keptCount === 0 || RenderingManager._CompareEvaluationOrder(data[keptCount - 1], subMesh) <= 0;
                    data[keptCount++] = subMesh;
                }
                if (!inOrder) {
                    // the sort of a draw reorders a queue in place when it is full: the entries kept go back to the order of the evaluation
                    const kept = frozen.kept;
                    kept.length = keptCount;
                    for (let read = 0; read < keptCount; read++) {
                        kept[read] = data[read];
                    }
                    kept.sort(RenderingManager._CompareEvaluationOrder);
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
        this._orderEntries();
        return true;
    }

    // After a refresh: _dispatchOrder lists the entries of the queues in the order of an evaluation (the mesh of each source in their order, its
    // submeshes in the order they were dispatched), and the edges renderers of each group are those an evaluation registers, in its order: at a
    // dispatch (RenderingGroup.dispatch), the one of a mesh evaluated again if it draws in the group, the one the group had for another mesh
    // that still draws in it; at the activation of a source (Mesh._postActivate, InstancedMesh._postActivate), the one it registered, which a
    // refresh does not activate again. The groups the renderers were registered in are read in constant time, from a reused map.
    private _orderEntries(): void {
        const frozen = this._frozen!;
        const { sources, rendered, first, evaluated, edgeGroups } = frozen;
        const groupCount = RenderingManager.MAX_RENDERINGGROUPS - RenderingManager.MIN_RENDERINGGROUPS;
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
                edgeGroups.set(edgesRenderer, (edgeGroups.get(edgesRenderer) ?? 0) | (1 << group));
            }
            groupEdges.reset();
        }

        const order = this._dispatchOrder;
        const orderSources = this._dispatchSources;
        let count = 0;
        for (let index = 0; index < rendered.length; index++) {
            const mesh = rendered[index];
            const subMeshes = mesh?.subMeshes;
            if (mesh && subMeshes && first.get(mesh) === index) {
                const start = count;
                for (let subIndex = 0; subIndex < subMeshes.length; subIndex++) {
                    const subMesh = subMeshes[subIndex];
                    const group = subMesh._queueStamp - stamp;
                    if (group < 0 || group >= groupCount) {
                        continue;
                    }
                    // in the order of the dispatch (Scene.getActiveSubMeshCandidates can reorder the submeshes): a few entries
                    let at = count++;
                    for (; at > start && order[at - 1]._queueRank > subMesh._queueRank; at--) {
                        order[at] = order[at - 1];
                    }
                    order[at] = subMesh;
                    orderSources[at] = sources[index] ?? mesh;
                }
                const edgesRenderer = mesh._edgesRenderer;
                if (edgesRenderer && count > start) {
                    const registered = edgeGroups.get(edgesRenderer) ?? 0;
                    const drawn = evaluated.has(mesh) && mesh.isEnabled() && mesh.isVisible && edgesRenderer.isEnabled;
                    for (let at = start; at < count; at++) {
                        const group = order[at]._queueStamp - stamp;
                        if (evaluated.has(mesh) ? drawn : (registered & (1 << group)) !== 0) {
                            this._renderingGroups[group + RenderingManager.MIN_RENDERINGGROUPS]._edgesRenderers.pushNoDuplicate(edgesRenderer);
                        }
                    }
                }
            }
            const source = sources[index];
            if (source) {
                this._keepActivationEdges(source, edgeGroups);
            }
        }
        order.length = orderSources.length = count;
        edgeGroups.clear();
        for (let group = 0; group < groupCount; group++) {
            this._renderingGroups[group + RenderingManager.MIN_RENDERINGGROUPS]?._updateEmpty();
        }
    }

    // The edges renderer the activation of a source registered (an instance: its own, or the one its source mesh shares with its instances; a
    // mesh that shares its own) goes back where it was, or to the group of its mesh if a refresh dispatched that mesh again elsewhere.
    private _keepActivationEdges(source: AbstractMesh, edgeGroups: Map<IEdgesRenderer, number>): void {
        let owner = source as Mesh;
        let edgesRenderer: Nullable<IEdgesRenderer> = null;
        if (source.isAnInstance) {
            owner = (source as InstancedMesh).sourceMesh;
            edgesRenderer = owner.edgesShareWithInstances ? owner._edgesRenderer : source._edgesRenderer;
        } else if (owner.edgesShareWithInstances && !this._frozen!.evaluated.has(owner)) {
            edgesRenderer = owner._edgesRenderer;
        }
        const registered = edgesRenderer ? (edgeGroups.get(edgesRenderer) ?? 0) : 0;
        if (registered === 0) {
            return;
        }
        const group = owner._renderingGroup;
        if (group && this._frozen!.evaluated.has(owner) && this._renderingGroups[group.index] === group) {
            group._edgesRenderers.pushNoDuplicate(edgesRenderer!);
            return;
        }
        for (let index = 0; index < RenderingManager.MAX_RENDERINGGROUPS - RenderingManager.MIN_RENDERINGGROUPS; index++) {
            if (registered & (1 << index)) {
                this._renderingGroups[index + RenderingManager.MIN_RENDERINGGROUPS]._edgesRenderers.pushNoDuplicate(edgesRenderer!);
            }
        }
    }

    private static _CompareQueueOrder(a: SubMesh, b: SubMesh): number {
        return a._queueOrder - b._queueOrder;
    }

    // the order of an evaluation: the source each entry is drawn for, then the order of the dispatch (SubMesh._queueRank)
    private static _CompareEvaluationOrder(a: SubMesh, b: SubMesh): number {
        return a._queueOrder - b._queueOrder || a._queueRank - b._queueRank;
    }

    /**
     * @internal
     * A refresh evaluates a mesh again for the sources the readiness check accepts: in the frozen frames its batch draws the instances among
     * them, as an evaluation registers them (InstancedMesh._activate), not the ones registered when the queues were frozen. Empties the list
     * of the render pass that the frozen draws of the mesh read (Mesh._getInstancesRenderList); the owner then adds each accepted instance.
     * @param mesh the mesh evaluated again
     * @param intermediate true for an object renderer (the list of its renderings), false for the scene
     * @returns the emptied list, null if the mesh batches no instance
     */
    public static _ResetFrozenInstances(mesh: AbstractMesh, intermediate: boolean): Nullable<AbstractMesh[]> {
        const visible = (mesh as Mesh)._getInstanceDataStorage?.().visibleInstances;
        const instances = visible?.[intermediate ? visible.intermediateDefaultRenderId : visible.defaultRenderId];
        if (!instances) {
            return null;
        }
        instances.length = 0;
        return instances;
    }

    /**
     * @internal
     * Ends the evaluation of a mesh for its accepted sources (see _ResetFrozenInstances): the mesh draws itself only if a source that is not an
     * instance was accepted, and batches instances only if one was accepted, as after an evaluation.
     * @param mesh the mesh evaluated again
     * @param intermediate true for an object renderer, false for the scene
     * @param drawsItself true if a source that is not an instance was accepted
     */
    public static _EndFrozenInstances(mesh: AbstractMesh, intermediate: boolean, drawsItself: boolean): void {
        const info = mesh._internalAbstractMeshDataInfo;
        if (intermediate) {
            info._onlyForInstancesIntermediate = !drawsItself;
        } else {
            info._onlyForInstances = !drawsItself;
        }
        const visible = (mesh as Mesh)._getInstanceDataStorage?.().visibleInstances;
        const renderId = visible ? (intermediate ? visible.intermediateDefaultRenderId : visible.defaultRenderId) : -1;
        if (visible && visible[renderId]?.length === 0) {
            delete visible[renderId];
        }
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
