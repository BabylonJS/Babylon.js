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
    // From _beginReplacement to _endReplacement, and for the meshes whose replacements wait: one slot per released entry of the queues, with
    // its queue, the mesh it belonged to, and its place: the entry while the queue holds it, then the live entry that preceded it (null: the
    // first place). Created at the first release.
    private _slots: Nullable<{
        queues: SmartArray<SubMesh>[];
        meshes: AbstractMesh[];
        entries: Array<Nullable<SubMesh>>;
        anchors: Array<Nullable<SubMesh>>;
        lengths: number[];
    }> = null;
    /** @internal The meshes that lost entries of the queues and whose replacements are not in them yet (see _beginReplacement) */
    public readonly _replacedMeshes: AbstractMesh[] = [];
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
        this.getRenderingGroup(mesh.renderingGroupId).dispatch(subMesh, mesh, material);
    }

    /**
     * @internal
     * The queues are kept from now on (frozen, maintainStateBetweenFrames): the bit of the manager stays only on the submeshes they hold, so the
     * release of a submesh they no longer hold moves no count of it (SubMesh._queuedMask). A bit two managers share is not cleared.
     */
    public _claimQueues(): void {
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
                    for (let subIndex = 0; subIndex < queue.length; subIndex++) {
                        queue.data[subIndex]._queuedMask |= mask;
                    }
                }
                group._releasedEntriesRemoved();
            }
        }
    }

    /**
     * @internal
     * Sets whether the owner of the queues refreshes them after releases (frozen active meshes) instead of filling them again
     * @param value true from the freeze to the unfreeze
     */
    public _setRefreshesReleases(value: boolean): void {
        this._refreshesReleases = value;
        if (!value && this._slots) {
            // the queues are filled again
            this._slots.queues.length = this._slots.meshes.length = this._slots.entries.length = this._slots.anchors.length = 0;
            this._replacedMeshes.length = 0;
        }
    }

    /**
     * @internal
     * A released entry left a queue of a manager whose owner refreshes them (see RenderingGroup._RemoveRetired): its slot keeps the live
     * entry that preceded it, for the submeshes that replace it at the next refresh
     * @param queue the queue
     * @param entry the released entry
     * @param anchor the live entry that preceded it (null: the first place)
     */
    public _recordReleased(queue: SmartArray<SubMesh>, entry: SubMesh, anchor: Nullable<SubMesh>): void {
        const slots = (this._slots ??= { queues: [], meshes: [], entries: [], anchors: [], lengths: [] });
        const mesh = entry.getMesh();
        slots.queues.push(queue);
        slots.meshes.push(mesh);
        slots.entries.push(null);
        slots.anchors.push(anchor);
        if (this._replacedMeshes.indexOf(mesh) === -1) {
            this._replacedMeshes.push(mesh);
        }
    }

    /**
     * @internal
     * Starts a refresh of frozen queues, after a submesh this manager dispatched was released (never on steady frames): stamps their live
     * entries (SubMesh._queueStamp), and gives a slot to each released entry, whose mesh joins _replacedMeshes. The owner of the queues then
     * evaluates each of these meshes as its unfrozen evaluation does, between _recordQueueLengths and _placeReplacements, and calls
     * _endReplacement.
     * @returns the stamp
     */
    public _beginReplacement(): number {
        const stamp = ++RenderingManager._QueueStamp;
        const slots = (this._slots ??= { queues: [], meshes: [], entries: [], anchors: [], lengths: [] });
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const group = this._renderingGroups[index];
            if (!group) {
                continue;
            }
            for (const queue of group._queues) {
                for (let subIndex = 0; subIndex < queue.length; subIndex++) {
                    const subMesh = queue.data[subIndex];
                    if (subMesh._isDisposed && subMesh._isRetired()) {
                        const mesh = subMesh.getMesh();
                        slots.queues.push(queue);
                        slots.meshes.push(mesh);
                        slots.entries.push(subMesh);
                        slots.anchors.push(null);
                        if (this._replacedMeshes.indexOf(mesh) === -1) {
                            this._replacedMeshes.push(mesh);
                        }
                    } else {
                        subMesh._queueStamp = stamp;
                    }
                }
            }
        }
        return stamp;
    }

    /**
     * @internal
     * Records the lengths of the queues, before the owner dispatches the replacements of a mesh (see _placeReplacements)
     */
    public _recordQueueLengths(): void {
        const lengths = this._slots!.lengths;
        let length = 0;
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const queues = this._renderingGroups[index]?._queues;
            for (let queue = 0; queue < 4; queue++) {
                lengths[length++] = queues ? queues[queue].length : 0;
            }
        }
    }

    /**
     * @internal
     * Puts the submeshes the owner dispatched for a mesh of _replacedMeshes since _recordQueueLengths where the entries of that mesh were: in
     * each queue, they take the places of its released entries in order, and those left follow the last one. In a queue that held no entry
     * of the mesh, they stay at the end, as in an unfrozen evaluation. The mesh leaves _replacedMeshes.
     * @param mesh the mesh
     */
    public _placeReplacements(mesh: AbstractMesh): void {
        const slots = this._slots!;
        let length = 0;
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const queues = this._renderingGroups[index]?._queues;
            for (let queueIndex = 0; queueIndex < 4; queueIndex++) {
                const start = slots.lengths[length++];
                const queue = queues?.[queueIndex];
                if (!queue || queue.length <= start) {
                    continue;
                }
                const added = queue.data.slice(start, queue.length);
                queue.length = start;
                let placed = 0;
                let last: Nullable<SubMesh> = null;
                let lastAnchor: Nullable<SubMesh> | undefined = undefined;
                for (let slot = 0; slot < slots.meshes.length && placed < added.length; slot++) {
                    if (slots.meshes[slot] !== mesh || slots.queues[slot] !== queue) {
                        continue;
                    }
                    const subMesh = added[placed++];
                    const entry = slots.entries[slot];
                    const at = entry ? queue.indexOf(entry) : -1;
                    if (at !== -1) {
                        queue.data[at] = subMesh;
                        lastAnchor = undefined;
                    } else {
                        // the entry left the queue while the replacements waited: after the live entry that preceded it, and after the
                        // replacement already placed there
                        const anchor = slots.anchors[slot];
                        RenderingManager._InsertAfter(queue, anchor === lastAnchor ? last : anchor, subMesh);
                        lastAnchor = anchor;
                    }
                    last = subMesh;
                }
                for (; placed < added.length; placed++) {
                    if (last) {
                        RenderingManager._InsertAfter(queue, last, added[placed]);
                    } else {
                        queue.push(added[placed]);
                    }
                    last = added[placed];
                }
            }
        }
        let kept = 0;
        for (let slot = 0; slot < slots.meshes.length; slot++) {
            if (slots.meshes[slot] !== mesh) {
                slots.queues[kept] = slots.queues[slot];
                slots.meshes[kept] = slots.meshes[slot];
                slots.entries[kept] = slots.entries[slot];
                slots.anchors[kept++] = slots.anchors[slot];
            }
        }
        slots.queues.length = slots.meshes.length = slots.entries.length = slots.anchors.length = kept;
        this._replacedMeshes.splice(this._replacedMeshes.indexOf(mesh), 1);
    }

    /**
     * @internal
     * Ends a refresh: a slot whose replacements wait keeps the live entry that preceded its entry, and the released entries leave the queues.
     * @returns true if replacements wait: the owner refreshes the queues again at its next start, without another release
     */
    public _endReplacement(): boolean {
        const slots = this._slots!;
        for (let slot = 0; slot < slots.entries.length; slot++) {
            const entry = slots.entries[slot];
            if (entry) {
                const queue = slots.queues[slot];
                let anchor: Nullable<SubMesh> = null;
                for (let at = queue.indexOf(entry) - 1; at >= 0; at--) {
                    const previous = queue.data[at];
                    if (!(previous._isDisposed && previous._isRetired())) {
                        anchor = previous;
                        break;
                    }
                }
                slots.anchors[slot] = anchor;
                slots.entries[slot] = null;
            }
        }
        for (let index = RenderingManager.MIN_RENDERINGGROUPS; index < RenderingManager.MAX_RENDERINGGROUPS; index++) {
            const group = this._renderingGroups[index];
            if (group) {
                for (const queue of group._queues) {
                    RenderingGroup._RemoveRetired(queue);
                }
                group._releasedEntriesRemoved();
            }
        }
        return this._replacedMeshes.length !== 0;
    }

    // Inserts the submesh after an entry of the queue (null: first), or at its end if the queue no longer holds that entry
    private static _InsertAfter(queue: SmartArray<SubMesh>, entry: Nullable<SubMesh>, subMesh: SubMesh): void {
        const at = entry ? queue.indexOf(entry) + 1 : 0;
        queue.push(subMesh);
        if (at === 0 && entry) {
            return;
        }
        for (let index = queue.length - 1; index > at; index--) {
            queue.data[index] = queue.data[index - 1];
        }
        queue.data[at] = subMesh;
    }

    /**
     * @internal
     * @param source a mesh of the list of an evaluation
     * @param mesh a mesh that owns submeshes (a level of detail is owned by its master mesh)
     * @returns true if the submeshes of the mesh are drawn for the source: the mesh itself, or one of its instances
     */
    public static _DrawsSubMeshesOf(source: AbstractMesh, mesh: AbstractMesh): boolean {
        return source === mesh || (source.isAnInstance && (source as unknown as { sourceMesh: AbstractMesh }).sourceMesh === mesh);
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
