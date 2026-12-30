import { type Nullable } from "core/types";
import { type Material } from "core/Materials/material";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { type Scene } from "core/scene";
import { type Camera } from "core/Cameras/camera";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { type InstancedMesh } from "core/Meshes/instancedMesh";
import { type Mesh } from "core/Meshes/mesh";
import { type SubMesh } from "core/Meshes/subMesh";
import { type Texture } from "core/Materials/Textures/texture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { type Observer, Observable } from "core/Misc/observable";
import { Constants } from "core/Engines/constants";
import { Tools } from "core/Misc/tools";
import { type Color4 } from "core/Maths/math.color";
import { ObjectRenderer } from "core/Rendering/objectRenderer";
import { type IMaterialLoadingAdapter } from "../materialLoadingAdapter";
import { type GLTFLoader } from "../glTFLoader";

/**
 * Describes a material class and its corresponding loading adapter.
 * Passed to TransmissionHelper so it can classify and interact with materials
 * independently of any specific loader instance.
 */
export interface ITransmissionHelperMaterialImpl {
    /** The material class constructor */
    materialClass: typeof Material;
    /** The adapter class constructor */
    adapterClass: new (material: Material) => IMaterialLoadingAdapter;
}

/**
 * @internal
 */
export interface ITransmissionHelperHolder {
    /** The transmission helper instance, if created on the scene */
    _transmissionHelper: TransmissionHelper | undefined;
}

/**
 * Options for the TransmissionHelper.
 */
export interface ITransmissionHelperOptions {
    /**
     * The size of the render buffers (default: 1024)
     */
    renderSize: number;

    /**
     * The number of samples to use when generating the render target texture for opaque meshes (default: 4)
     */
    samples: number;

    /**
     * Scale to apply when selecting the LOD level to sample the refraction texture (default: 1)
     */
    lodGenerationScale: number;

    /**
     * Offset to apply when selecting the LOD level to sample the refraction texture (default: -4)
     */
    lodGenerationOffset: number;

    /**
     * Type of the refraction render target texture (default: TEXTURETYPE_HALF_FLOAT)
     */
    renderTargetTextureType: number;

    /**
     * Defines if the mipmaps for the refraction render target texture must be generated (default: true)
     */
    generateMipmaps: boolean;

    /**
     * Clear color of the opaque texture. If not provided, use the scene clear color (which will be converted to linear space).
     * If provided, should be in linear space
     */
    clearColor?: Color4;
}

/**
 * A class to handle setting up the rendering of opaque objects to be shown through transmissive objects.
 * The glTF loader uses the scene's helper for the materials it loads with transmission. An application can use it for the
 * materials it builds itself: get the scene's helper with TransmissionHelper.GetOrCreate, register the material classes with
 * addMaterialImpl, and add the materials with addMaterial.
 */
export class TransmissionHelper {
    // The materials removed with removeMaterial, which the capture isn't bound to again until they are added again. Shared by the
    // helpers, so that the removal holds for the next helper of the scene once the one it was removed from is disposed.
    private static readonly _RemovedMaterials = new WeakSet<Material>();

    /**
     * Creates the default options for the helper.
     * @returns the default options
     */
    private static _GetDefaultOptions(): ITransmissionHelperOptions {
        return {
            renderSize: 1024,
            samples: 4,
            lodGenerationScale: 1,
            lodGenerationOffset: -4,
            renderTargetTextureType: Constants.TEXTURETYPE_HALF_FLOAT,
            generateMipmaps: true,
        };
    }

    private readonly _scene: Scene & ITransmissionHelperHolder;

    private _options: ITransmissionHelperOptions;

    private _opaqueRenderTarget: Nullable<RenderTargetTexture> = null;
    private _opaqueMeshesCache: AbstractMesh[] = [];
    private _transparentMeshesCache: AbstractMesh[] = [];
    // Tracked meshes, with the observer of their material changes.
    private _materialObservers = new Map<AbstractMesh, Nullable<Observer<AbstractMesh>>>();
    private _newMeshObserver: Nullable<Observer<AbstractMesh>> = null;
    private _removedMeshObserver: Nullable<Observer<AbstractMesh>> = null;
    private _disposed = false;
    // The materials the capture is bound to, or that were added with addMaterial. A container can
    // retain a material even when none of its meshes are currently in the scene.
    private readonly _consumers = new Map<Material, Observer<Material>>();
    // Only the helpers created by GetOrCreate (as the loader does) are owned by their consumers, and disposed with the last one.
    private _shared = false;
    private readonly _sceneDisposeObserver: Observer<Scene>;

    // A mesh added to the scene is classified two SetImmediate ticks later: Scene.addMesh defers onNewMeshAddedObservable,
    // and _addMesh defers the classification again. Until then the mesh is in neither cache, so the scene must not report
    // ready: the opaque render target would be rendered without it. Each pending mesh maps to the token of its latest
    // request; removing the mesh drops the token, so a stale deferred classification does nothing.
    private _pendingClassifications = new Map<AbstractMesh, object>();
    private readonly _readyCheck = { isReady: () => this._areAllMeshesClassified() };
    // The scene's default material that the meshes without a material were classified with, once one was.
    private _classifiedDefaultMaterial: Nullable<Material> = null;
    // The meshes without a material that were classified while they had no submeshes, so were drawing nothing. A mesh can get
    // its geometry later (a ground from a height map gets it when the image is loaded); it is then drawn with the default material.
    // The scene doesn't notify that, and nothing else need tell (a frozen world matrix isn't updated, an instance copies the
    // submeshes of its source): the opaque target finds such a mesh in its render list as it prepares a capture (see
    // _isMeshReadyForCapture), and queues it in _meshesWithNewSubMeshes to be classified again.
    private readonly _meshesWithoutSubMeshes = new Set<AbstractMesh>();
    private _meshesWithNewSubMeshes = new Set<AbstractMesh>();
    // The tracked meshes all the materials of which are translucent, as last classified. They are in the transparent cache, but for
    // those drawn through LOD levels, which stay in the render list (see _goesInTransparentCache).
    private readonly _translucentMeshes = new Set<AbstractMesh>();
    /**
     * Tell the opaque target whether it can draw a mesh of its render list, as it prepares a pass of a capture or checks its
     * readiness. It visits each of them, so a mesh without a material that got submeshes since it was classified without any is
     * found here at no extra cost. It is queued, to be moved between the caches once the target is unbound, or by the scene's ready
     * check after a readiness check, which renders nothing. Until then it stays in the render list, and each pass visits it again
     * (the target renders a pass per eye in multiview): it is left out of all of them when the material it is now drawn with is
     * translucent, since it would sample the capture it draws into. A mesh drawn through LOD levels is drawn as the mesh selected
     * for its distance to the camera, so the submeshes of that one drawn with a translucent material are left out of a pass (see
     * _leaveOutTranslucentSubMeshes), and the mesh is skipped if none is left (see _skipMeshInPass), without failing the check, which
     * would reset the target's refresh counter.
     * @param mesh - The mesh
     * @param refreshRate - The target's refresh rate
     * @param preWarm - Whether the target checks its readiness rather than prepares a pass
     * @returns Whether the mesh is ready to be drawn into the capture
     */
    private readonly _isMeshReadyForCapture = (mesh: AbstractMesh, refreshRate: number, preWarm?: boolean): boolean => {
        if (this._meshesWithoutSubMeshes.has(mesh) && mesh.subMeshes?.length) {
            this._meshesWithNewSubMeshes.add(mesh);
        }
        const drawnThroughLODLevels = TransmissionHelper._HasLODLevels(mesh) || this._translucentMeshes.has(mesh);
        if (this._meshesWithNewSubMeshes.has(mesh)) {
            const classification = this._classifyMeshMaterials(mesh);
            if (preWarm) {
                // Nothing of a mesh the next capture leaves out need be ready for it. Failing the check instead would leave the next
                // such mesh to the next check, since the target's check stops at the first mesh that isn't ready.
                if (classification === "transparent" && !drawnThroughLODLevels) {
                    return true;
                }
            } else if (classification !== "opaque") {
                return false;
            }
        }
        if (drawnThroughLODLevels && !preWarm) {
            const drawnMesh = this._getMeshDrawnInCapture(mesh);
            // The target draws nothing for the mesh if it draws no submesh of the mesh drawn.
            if (drawnMesh && this._leaveOutTranslucentSubMeshes(drawnMesh)) {
                this._skipMeshInPass(mesh);
                return true;
            }
        }
        // What the target checks without this function.
        return mesh.isReady(!!preWarm || refreshRate === 0);
    };
    // The targets the helper created. A refraction texture that is one of them was bound by the helper, not by the application.
    private readonly _createdTargets = new WeakSet<object>();

    // Material implementations registered by loaders. Each entry maps a material class
    // to its adapter class so the helper can classify and interact with materials
    // independently of whichever loader originally created them.
    private readonly _materialImpls: ITransmissionHelperMaterialImpl[] = [];
    private readonly _adapterCache: WeakMap<Material, IMaterialLoadingAdapter> = new WeakMap();

    /**
     * This observable will be notified with any error during the creation of the environment,
     * mainly texture creation errors.
     */
    public onErrorObservable: Observable<{ message?: string; exception?: any }>;

    // For MultiMaterial meshes with mixed opaque/translucent sub-materials:
    // maps mesh → set of materialIndex values that are translucent.
    private _translucentMaterialIndices: Map<AbstractMesh, Set<number>> = new Map();
    // Precomputed opaque-only submesh arrays for mixed meshes, swapped in
    // during the opaque RT render to avoid per-frame allocations.
    private _opaqueOnlySubMeshes: Map<AbstractMesh, SubMesh[]> = new Map();
    // The submesh arrays of the mixed meshes, swapped out from the opaque RT's bind until it is unbound.
    private _savedSubMeshes: Map<AbstractMesh, SubMesh[]> = new Map();
    // The submeshes swapped in for a mesh drawn through LOD levels that has translucent ones, reused from a pass to the next (see
    // _leaveOutTranslucentSubMeshes). Weak, as the mesh may be one the helper doesn't track.
    private readonly _lodOpaqueSubMeshes = new WeakMap<AbstractMesh, SubMesh[]>();
    // The meshes drawn through LOD levels the pass the opaque RT dispatches has resolved, mapped to whether it draws none of their
    // submeshes, and the submesh arrays it swapped out of them, as well as the selections of the frame it unset for the meshes it
    // skips, mapped to the mesh selected: they get them back once it is dispatched.
    private readonly _lodMeshesResolvedInPass = new Map<AbstractMesh, boolean>();
    private readonly _lodSubMeshesSwappedInPass = new Map<AbstractMesh, SubMesh[]>();
    private readonly _lodSelectionsUnsetInPass = new Map<[Nullable<AbstractMesh>, number], AbstractMesh>();

    /**
     * constructor
     * @param options Defines the options we want to customize the helper
     * @param scene The scene to add the material to
     */
    constructor(options: Partial<ITransmissionHelperOptions>, scene: Scene) {
        this._options = {
            ...TransmissionHelper._GetDefaultOptions(),
            ...options,
        };
        this._scene = scene as any;
        this._scene._transmissionHelper = this;

        this.onErrorObservable = new Observable();
        this._sceneDisposeObserver = this._scene.onDisposeObservable.addOnce(() => {
            this.dispose();
        });
        this._scene.addIsReadyCheck(this._readyCheck);

        this._parseScene();
        this._setupRenderTargets();
    }

    /**
     * Gets the scene's helper, or creates one. A helper created here is shared with the glTF loader, and disposed, with its
     * render target, once the last material using it is disposed or removed with removeMaterial: the materials added with
     * addMaterial, the materials the glTF loader loads with transmission, and the materials the capture is bound to (until then, it
     * is kept with the scene). Call this again rather than keeping the helper. A helper created with its constructor is left to its
     * owner.
     * @param scene The scene
     * @returns The scene's helper
     */
    public static GetOrCreate(scene: Scene): TransmissionHelper {
        const existingHelper = (scene as Scene & ITransmissionHelperHolder)._transmissionHelper;
        if (existingHelper) {
            return existingHelper;
        }
        const helper = new TransmissionHelper({}, scene);
        helper._shared = true;
        return helper;
    }

    /**
     * Registers a material implementation with the helper so it can classify and create
     * adapters for materials of that type. Safe to call multiple times with the same
     * implementation — duplicates are ignored.
     * @param impl The material implementation to register
     */
    public addMaterialImpl(impl: ITransmissionHelperMaterialImpl): void {
        if (!this._materialImpls.some((i) => i.materialClass === impl.materialClass)) {
            this._materialImpls.push(impl);
        }
    }

    /**
     * Updates the helper options.
     * @param options the options to update
     */
    public updateOptions(options: Partial<ITransmissionHelperOptions>) {
        // First check if any options are actually being changed. If not, exit.
        const newValues = Object.keys(options).filter((key: string) => (this._options as any)[key] !== (options as any)[key]);
        if (!newValues.length) {
            return;
        }

        const newOptions = {
            ...this._options,
            ...options,
        };

        const oldOptions = this._options;
        this._options = newOptions;

        // If size changes, recreate everything
        if (
            newOptions.renderSize !== oldOptions.renderSize ||
            newOptions.renderTargetTextureType !== oldOptions.renderTargetTextureType ||
            newOptions.generateMipmaps !== oldOptions.generateMipmaps ||
            !this._opaqueRenderTarget
        ) {
            this._setupRenderTargets();
        } else {
            this._opaqueRenderTarget.samples = newOptions.samples;
            this._opaqueRenderTarget.lodGenerationScale = newOptions.lodGenerationScale;
            this._opaqueRenderTarget.lodGenerationOffset = newOptions.lodGenerationOffset;
        }
    }

    /**
     * When the camera renders both eyes at once (WebXR multiview), the target renders the view of each eye in a layer of a texture array
     * that the transmissive materials sample, and keeps the image it rendered last.
     * @returns the opaque render target texture or null if not available.
     */
    public getOpaqueTarget(): Nullable<Texture> {
        return this._opaqueRenderTarget;
    }

    /**
     * Uses the capture for a material the application built, as the refraction background of a PBRMaterial or an OpenPBRMaterial
     * (or of a material of another class registered with addMaterialImpl). The capture is bound to the material when it is
     * translucent (when its transmission or subsurface weight isn't 0), and the meshes drawn with it are left out of the capture
     * as long as it is, as for the materials the glTF loader loads. The helper's meshes are classified when they are added to the
     * scene or their material changes, but a material notifies no change of its properties: call this again after turning the
     * material's transmission on or off. The material is used, and a helper created by GetOrCreate kept, even while none of its
     * meshes is in the scene, until the material is disposed or removed with removeMaterial.
     * @param material The material, of a class registered with addMaterialImpl
     */
    public addMaterial(material: Material): void {
        if (this._disposed) {
            throw new Error("TransmissionHelper: addMaterial was called on a disposed helper. Get the scene's helper with TransmissionHelper.GetOrCreate.");
        }
        const adapter = this._getOrCreateAdapter(material);
        if (!adapter) {
            throw new Error(`TransmissionHelper: no material implementation is registered for ${material.getClassName()}. Register one with addMaterialImpl.`);
        }
        if (material._isMaterialDisposed) {
            return;
        }
        TransmissionHelper._RemovedMaterials.delete(material);
        // Like the loader, recreate the render target if it was disposed in this turn (with a material's textures, for example).
        if (!this._isRenderTargetValid()) {
            this._setupRenderTargets();
        }
        this._trackConsumer(material);
        if (!adapter.isTranslucent()) {
            // Its meshes are drawn into the capture: it mustn't sample it, nor have the scene render it.
            this._unbindCapture(adapter);
        } else if (adapter.refractionBackgroundTexture !== this._opaqueRenderTarget) {
            adapter.refractionBackgroundTexture = this._opaqueRenderTarget;
        }
        this._reclassifyMeshesDrawnWith(material);
    }

    /**
     * Stops using the capture for a material: it is unbound from the material, and isn't bound to it again, by this helper or the
     * scene's next one, until it is added again with addMaterial. The meshes drawn with it are classified again. A helper created by
     * GetOrCreate is disposed if no other material uses it.
     * @param material The material
     */
    public removeMaterial(material: Material): void {
        if (this._disposed) {
            return;
        }
        TransmissionHelper._RemovedMaterials.add(material);
        const adapter = this._getOrCreateAdapter(material);
        if (adapter) {
            this._unbindCapture(adapter);
        }
        this._reclassifyMeshesDrawnWith(material);
        const observer = this._consumers.get(material);
        if (observer) {
            observer.remove();
            this._consumers.delete(material);
            this._disposeIfUnused();
        }
    }

    /**
     * Unbind the capture from a material, if it is bound to one of the helper's targets. A texture the application bound is kept.
     * @param adapter The adapter of the material
     */
    private _unbindCapture(adapter: IMaterialLoadingAdapter): void {
        const texture = adapter.refractionBackgroundTexture;
        if (texture && this._createdTargets.has(texture)) {
            adapter.refractionBackgroundTexture = null;
        }
    }

    /**
     * Classify again the classified meshes drawn with a material, in one pass over the caches.
     * @param material The material
     */
    private _reclassifyMeshesDrawnWith(material: Material): void {
        this._refreshMeshesWithoutMaterial();
        this._reclassifyCachedMeshes((mesh) => {
            const meshMaterial = mesh.material ?? this._classifiedDefaultMaterial;
            return meshMaterial === material || (meshMaterial instanceof MultiMaterial && meshMaterial.subMaterials.includes(material));
        });
    }

    /**
     * Records a user of the shared capture, even if its mesh is not in the scene yet.
     * @param material The material using the capture
     * @internal
     */
    public _trackConsumer(material: Material): void {
        if (this._disposed || this._consumers.has(material)) {
            return;
        }
        this._consumers.set(material, material.onDisposeObservable.addOnce(this._onConsumerDisposed));
    }

    private readonly _onConsumerDisposed = (material: Material) => {
        if (this._consumers.delete(material)) {
            this._disposeIfUnused();
        }
    };

    private _disposeIfUnused(): void {
        const consumers = this._consumers;
        // A check deferred while meshes were waiting to be classified can run after another one disposed the helper.
        if (this._disposed || !this._shared || consumers.size > 0) {
            return;
        }

        // A new mesh can need the capture before its mesh-added notification arrives.
        // Reconcile on each check in case a mesh was removed or added again while waiting.
        this._reconcileMeshes();
        if (this._pendingClassifications.size > 0) {
            Tools.SetImmediate(() => this._disposeIfUnused());
            return;
        }

        // Cloning a material shares its render target. A clone can already use the capture
        // before its mesh's deferred classification, so check once when the last known user goes away.
        const target = this._opaqueRenderTarget;
        if (target) {
            this._trackCopies(target);
        }
        if (consumers.size === 0) {
            this.dispose();
        }
    }

    private _trackCopies(target: RenderTargetTexture): void {
        for (const other of this._scene.materials) {
            if (other.hasTexture(target)) {
                this._trackConsumer(other);
            }
        }
    }

    private _getOrCreateAdapter(material: Material): IMaterialLoadingAdapter | undefined {
        let adapter = this._adapterCache.get(material);
        if (!adapter) {
            for (const impl of this._materialImpls) {
                if (material instanceof impl.materialClass) {
                    adapter = new impl.adapterClass(material);
                    this._adapterCache.set(material, adapter);
                    break;
                }
            }
        }
        return adapter;
    }

    /**
     * Get the material a mesh is drawn with.
     * @param mesh - The mesh
     * @returns The mesh's material or, like SubMesh.getMaterial, the scene's default material for a mesh without one
     */
    private _getEffectiveMaterial(mesh: AbstractMesh): Nullable<Material> {
        if (mesh.material) {
            this._meshesWithoutSubMeshes.delete(mesh);
            return mesh.material;
        }
        // The default material is created on first use, so it isn't requested for a mesh that draws nothing. The mesh is
        // classified again when it gets submeshes (see _meshesWithoutSubMeshes).
        if (!mesh.subMeshes?.length) {
            this._meshesWithoutSubMeshes.add(mesh);
            return null;
        }
        this._meshesWithoutSubMeshes.delete(mesh);
        if (!this._scene._hasDefaultMaterial) {
            return null;
        }
        const defaultMaterial = this._scene.defaultMaterial;
        // Recorded on first use only: a later change is found by _refreshMeshesWithoutMaterial, which reclassifies all the meshes using it.
        if (!this._classifiedDefaultMaterial) {
            this._classifiedDefaultMaterial = defaultMaterial;
        }
        return defaultMaterial;
    }

    /**
     * Reclassify the meshes without a material when the scene's default material, which they are drawn with, has changed, and
     * the meshes queued since they got submeshes. The scene notifies neither: the default material is compared, and the meshes
     * are queued by the opaque target (see _isMeshReadyForCapture). This is checked before a mesh is classified or its cache
     * indices are read, by the ready check, and before and after each capture, and costs a comparison and a queue size unless
     * something changed (see _reclassifyCachedMeshes otherwise).
     */
    private _refreshMeshesWithoutMaterial(): void {
        // The default material is checked only once it is used, so that the check doesn't create it.
        const defaultMaterialChanged = !!this._classifiedDefaultMaterial && this._scene.defaultMaterial !== this._classifiedDefaultMaterial;
        if (!defaultMaterialChanged && !this._meshesWithNewSubMeshes.size) {
            return;
        }
        if (defaultMaterialChanged) {
            this._classifiedDefaultMaterial = this._scene.defaultMaterial;
        }
        // Take the queue before classifying the meshes in it.
        const meshesWithNewSubMeshes = this._meshesWithNewSubMeshes;
        if (meshesWithNewSubMeshes.size) {
            this._meshesWithNewSubMeshes = new Set();
        }
        const needsClassification = (mesh: AbstractMesh) => (defaultMaterialChanged && !mesh.material) || meshesWithNewSubMeshes.has(mesh);
        this._reclassifyCachedMeshes(needsClassification);
    }

    /**
     * Reclassify the cached meshes that need it, and move those whose cache changed (see _goesInTransparentCache) to the end of
     * the other one. The caches are updated in place, in one pass over each: the opaque one is the target's render list.
     * @param needsClassification - Whether a cached mesh needs to be classified again
     */
    private _reclassifyCachedMeshes(needsClassification: (mesh: AbstractMesh) => boolean): void {
        const opaqueMeshes = this._opaqueMeshesCache;
        const transparentMeshes = this._transparentMeshesCache;
        const toTransparent: AbstractMesh[] = [];
        const toOpaque: AbstractMesh[] = [];
        let kept = 0;
        for (let i = 0; i < opaqueMeshes.length; i++) {
            const mesh = opaqueMeshes[i];
            if (needsClassification(mesh) && this._goesInTransparentCache(mesh, this._classifyMeshMaterials(mesh))) {
                toTransparent.push(mesh);
            } else {
                opaqueMeshes[kept++] = mesh;
            }
        }
        opaqueMeshes.length = kept;
        kept = 0;
        for (let i = 0; i < transparentMeshes.length; i++) {
            const mesh = transparentMeshes[i];
            if (needsClassification(mesh) && !this._goesInTransparentCache(mesh, this._classifyMeshMaterials(mesh))) {
                toOpaque.push(mesh);
            } else {
                transparentMeshes[kept++] = mesh;
            }
        }
        transparentMeshes.length = kept;
        for (const mesh of toOpaque) {
            opaqueMeshes.push(mesh);
        }
        for (const mesh of toTransparent) {
            transparentMeshes.push(mesh);
        }
    }

    /**
     * Whether a mesh is drawn through LOD levels: as the mesh selected for its distance to the camera, which is the mesh itself (its
     * source for an instance) or one with its own materials.
     * @param mesh - The mesh
     * @returns Whether the mesh, or its source for an instance, has LOD levels
     */
    private static _HasLODLevels(mesh: AbstractMesh): boolean {
        const source = mesh.isAnInstance ? (mesh as InstancedMesh).sourceMesh : mesh;
        return !!(source as Mesh).hasLODLevels;
    }

    /**
     * Tell which cache a classified mesh goes in, and record whether all its materials are translucent. Such a mesh goes in the
     * transparent cache, out of the target's render list, unless it is drawn through LOD levels (see _HasLODLevels): the mesh it is
     * drawn as depends on its distance, and may have opaque materials, so it stays in the render list, and the target leaves it out
     * of the passes where that mesh is translucent (see _isMeshReadyForCapture), as it does a mesh with opaque materials and LOD levels.
     * @param mesh - The mesh
     * @param classification - The mesh's classification
     * @returns Whether the mesh goes in the transparent cache
     */
    private _goesInTransparentCache(mesh: AbstractMesh, classification: "transparent" | "opaque" | "mixed"): boolean {
        if (classification !== "transparent") {
            this._translucentMeshes.delete(mesh);
            return false;
        }
        this._translucentMeshes.add(mesh);
        return !TransmissionHelper._HasLODLevels(mesh);
    }

    /**
     * Get the mesh the opaque target draws for a mesh of its render list, as it prepares a pass: the LOD level selected for the
     * mesh's distance to the camera. It is selected as the target selects it next, and recorded for the frame like the target and
     * the scene record it, so that the target doesn't select it again. A selection that runs application code (the scene's custom
     * selector, or the callback of the mesh that has the levels) may change the materials meshes are drawn with in the pass, or their
     * submeshes: the meshes drawn through LOD levels get their own submeshes back before it, and the meshes skipped their selection
     * for the frame, and they are resolved again after it (see _leaveOutTranslucentSubMeshes). The meshes the target dispatched before
     * are dispatched already.
     * @param mesh - The mesh
     * @returns The mesh drawn, or null if none is
     */
    private _getMeshDrawnInCapture(mesh: AbstractMesh): Nullable<AbstractMesh> {
        const scene = this._scene;
        const camera = this._getCameraForLOD();
        if (!camera) {
            return mesh;
        }
        const frameId = scene.getFrameId();
        const currentLOD = mesh._internalAbstractMeshDataInfo._currentLOD;
        let selected = currentLOD.get(camera);
        if (!selected || selected[1] !== frameId) {
            const source = mesh.isAnInstance ? (mesh as InstancedMesh).sourceMesh : (mesh as Mesh);
            // Unset unless the application sets them, though typed as always set.
            if (!!scene.customLODSelector || !!source.onLODLevelSelection) {
                this._restoreLODSubMeshesAndSelections();
            }
            const lod = scene.customLODSelector ? scene.customLODSelector(mesh, camera) : mesh.getLOD(camera);
            if (selected) {
                selected[0] = lod;
                selected[1] = frameId;
            } else {
                selected = [lod, frameId];
                currentLOD.set(camera, selected);
            }
        }
        const drawnMesh = selected[0];
        // An instance mirrored with respect to that mesh is drawn by itself, with the materials of its source (see InstancedMesh._activate).
        if (drawnMesh && mesh.isAnInstance && drawnMesh._getWorldMatrixDeterminant() >= 0 !== mesh._getWorldMatrixDeterminant() >= 0) {
            return mesh;
        }
        return drawnMesh;
    }

    /**
     * Leave the submeshes of the mesh drawn for a mesh with LOD levels that are drawn with a translucent material out of a pass of the
     * capture: the others are swapped in until the target has dispatched the pass, so that the mesh has its own submeshes again for
     * whatever runs after (see _restoreLODSubMeshesAndSelections). They are found by the materials the target draws them with in the
     * pass, rather than by the classification: the mesh may be one the helper doesn't track, as a level removed from the scene is still
     * drawn for its source, and a material's transmission can be turned on or off without a notification. They are found once per
     * pass for all the meshes drawn as the mesh, as the instances of a source that select the same level, unless a selection that may
     * change the materials comes in between (see _getMeshDrawnInCapture).
     * @param drawnMesh - The mesh drawn
     * @returns Whether the target draws none of its submeshes
     */
    private _leaveOutTranslucentSubMeshes(drawnMesh: AbstractMesh): boolean {
        const resolved = this._lodMeshesResolvedInPass.get(drawnMesh);
        if (resolved !== undefined) {
            return resolved;
        }
        // The mesh's own submeshes, if the swap of a mixed mesh swapped them out.
        const subMeshes = this._savedSubMeshes.get(drawnMesh) ?? drawnMesh.subMeshes;
        if (!subMeshes) {
            return false;
        }
        let opaqueSubMeshes: Nullable<SubMesh[]> = null;
        for (let i = 0; i < subMeshes.length; i++) {
            const material = subMeshes[i].getMaterial();
            const adapter = material && this._getOrCreateAdapter(material);
            if (adapter && adapter.isTranslucent()) {
                if (!opaqueSubMeshes) {
                    opaqueSubMeshes = this._lodOpaqueSubMeshes.get(drawnMesh) ?? [];
                    this._lodOpaqueSubMeshes.set(drawnMesh, opaqueSubMeshes);
                    opaqueSubMeshes.length = 0;
                    for (let j = 0; j < i; j++) {
                        opaqueSubMeshes.push(subMeshes[j]);
                    }
                }
            } else if (opaqueSubMeshes) {
                opaqueSubMeshes.push(subMeshes[i]);
            }
        }
        const drawnSubMeshes = opaqueSubMeshes ?? subMeshes;
        if (drawnMesh.subMeshes !== drawnSubMeshes) {
            this._lodSubMeshesSwappedInPass.set(drawnMesh, drawnMesh.subMeshes);
            drawnMesh.subMeshes = drawnSubMeshes;
        }
        const drawsNothing = !!opaqueSubMeshes && !opaqueSubMeshes.length;
        this._lodMeshesResolvedInPass.set(drawnMesh, drawsNothing);
        return drawsNothing;
    }

    /**
     * Get the camera the opaque target selects LOD levels for, as it prepares a pass.
     * @returns The camera, or null if there is none
     */
    private _getCameraForLOD(): Nullable<Camera> {
        return this._opaqueRenderTarget?.cameraForLOD ?? this._scene.activeCamera;
    }

    /**
     * Have the opaque target skip a mesh of its render list it draws nothing for in a pass before it activates it, as it skips a mesh
     * no LOD level is selected for. The first instance activated in a pass for a mesh drawn as instances claims its dispatch, and the
     * others join its batch (see InstancedMesh._activate): one the target draws nothing for would keep a later instance that draws
     * some submeshes of the mesh from dispatching them, or be drawn with them. The mesh's selection for the frame is unset until the
     * target has dispatched the pass (see _restoreLODSubMeshesAndSelections), as the scene and the other targets reuse it.
     * @param mesh - The mesh
     */
    private _skipMeshInPass(mesh: AbstractMesh): void {
        const camera = this._getCameraForLOD();
        const selected = camera && mesh._internalAbstractMeshDataInfo._currentLOD.get(camera);
        if (selected && selected[0]) {
            this._lodSelectionsUnsetInPass.set(selected, selected[0]);
            selected[0] = null;
        }
    }

    /**
     * Give the meshes drawn through LOD levels the submeshes the pass the opaque target dispatched swapped out of them (see
     * _leaveOutTranslucentSubMeshes), and the meshes it skipped their selection for the frame (see _skipMeshInPass): the rendering
     * manager draws the submeshes dispatched to it, so none is drawn differently, and a submesh the application adds to such a mesh
     * as the target renders is added to the mesh's own submeshes. The meshes are resolved again in the next pass, or after a selection
     * that may change their materials (see _getMeshDrawnInCapture).
     */
    private _restoreLODSubMeshesAndSelections(): void {
        // Called for each pass and again once the target is unbound: nothing is allocated when there is nothing to restore.
        if (this._lodSubMeshesSwappedInPass.size) {
            this._lodSubMeshesSwappedInPass.forEach(TransmissionHelper._RestoreSubMeshes);
            this._lodSubMeshesSwappedInPass.clear();
        }
        if (this._lodSelectionsUnsetInPass.size) {
            this._lodSelectionsUnsetInPass.forEach(TransmissionHelper._RestoreSelection);
            this._lodSelectionsUnsetInPass.clear();
        }
        if (this._lodMeshesResolvedInPass.size) {
            this._lodMeshesResolvedInPass.clear();
        }
    }

    private static readonly _RestoreSubMeshes = (subMeshes: SubMesh[], mesh: AbstractMesh): void => {
        mesh.subMeshes = subMeshes;
    };

    private static readonly _RestoreSelection = (drawnMesh: AbstractMesh, selected: [Nullable<AbstractMesh>, number]): void => {
        selected[0] = drawnMesh;
    };

    /**
     * Bind the capture to a translucent material. The helper binds the materials the meshes are given. The scene's default
     * material, used by the meshes without a material, keeps its own refraction texture, which the application owns, unless
     * the helper bound it to one of its targets: then it is moved to the current one, as the target may have been recreated.
     * A material already bound to the current target isn't written again: a material such as OpenPBR invalidates its texture
     * state on each write, and the default material is bound once per mesh without a material.
     * @param adapter - The adapter of the translucent material
     * @param mesh - The mesh explicitly assigned this material, if any
     */
    private _bindCapture(adapter: IMaterialLoadingAdapter, mesh?: AbstractMesh): void {
        // MultiMaterial can still reference a disposed sub-material when deferred classification runs.
        // Its disposal notification has already fired, so it could never release the capture.
        // Nor is the capture bound to a material the application removed.
        if (adapter.material._isMaterialDisposed || TransmissionHelper._RemovedMaterials.has(adapter.material)) {
            return;
        }
        const texture = adapter.refractionBackgroundTexture;
        if (mesh || (texture && this._createdTargets.has(texture))) {
            // A stopped removal notification can leave a stale classification queued.
            // Only check scene membership for a potential first user during deferred disposal.
            if (mesh && this._shared && this._consumers.size === 0 && !this._scene.meshes.includes(mesh)) {
                return;
            }
            // A material assigned after import (for example a clone) can share the same capture.
            this._trackConsumer(adapter.material);
            if (texture !== this._opaqueRenderTarget) {
                adapter.refractionBackgroundTexture = this._opaqueRenderTarget;
            }
        }
    }

    /**
     * Classify a mesh's materials as transparent, opaque, or mixed.
     * Binds the capture to the translucent materials (see _bindCapture).
     * For mixed MultiMaterial meshes, populates _translucentMaterialIndices so
     * their translucent submeshes can be excluded from the opaque render target.
     * @param mesh - The mesh to classify
     * @returns 'transparent' if all materials are translucent, 'opaque' if none are, 'mixed' if both
     */
    private _classifyMeshMaterials(mesh: AbstractMesh): "transparent" | "opaque" | "mixed" {
        const material = this._getEffectiveMaterial(mesh);

        // A single material, or none
        if (!(material instanceof MultiMaterial)) {
            // The mesh isn't mixed any more if it was: its translucent submeshes must no longer be left out of the capture.
            this._translucentMaterialIndices.delete(mesh);
            this._opaqueOnlySubMeshes.delete(mesh);
            const adapter = material && this._getOrCreateAdapter(material);
            if (adapter && adapter.isTranslucent()) {
                this._bindCapture(adapter, material === mesh.material ? mesh : undefined);
                return "transparent";
            }
            return "opaque";
        }
        const isMeshMaterial = material === mesh.material;

        // MultiMaterial case: check each sub-material individually
        let hasTranslucent = false;
        let hasOpaque = false;
        const translucentIndices = new Set<number>();

        for (let i = 0; i < material.subMaterials.length; i++) {
            const subMat = material.subMaterials[i];
            if (!subMat) {
                hasOpaque = true;
                continue;
            }
            const adapter = this._getOrCreateAdapter(subMat);
            if (adapter) {
                if (adapter.isTranslucent()) {
                    this._bindCapture(adapter, isMeshMaterial ? mesh : undefined);
                    hasTranslucent = true;
                    translucentIndices.add(i);
                } else {
                    hasOpaque = true;
                }
            } else {
                hasOpaque = true;
            }
        }

        if (hasTranslucent && hasOpaque) {
            this._translucentMaterialIndices.set(mesh, translucentIndices);
            this._rebuildOpaqueOnlySubMeshes(mesh, translucentIndices);
            return "mixed";
        }
        this._translucentMaterialIndices.delete(mesh);
        this._opaqueOnlySubMeshes.delete(mesh);
        return hasTranslucent ? "transparent" : "opaque";
    }

    /**
     * Rebuild the cached opaque-only submesh array for a mixed mesh.
     * Called when classification changes so the per-frame swap is allocation-free.
     * @param mesh - The mesh to rebuild for
     * @param translucentIndices - Set of materialIndex values that are translucent
     */
    private _rebuildOpaqueOnlySubMeshes(mesh: AbstractMesh, translucentIndices: Set<number>): void {
        if (mesh.subMeshes) {
            this._opaqueOnlySubMeshes.set(
                mesh,
                mesh.subMeshes.filter((sm: SubMesh) => !translucentIndices.has(sm.materialIndex))
            );
        }
    }

    private _addMesh(mesh: AbstractMesh): void {
        // _reconcileMeshes can track a mesh before its onNewMeshAddedObservable notification arrives.
        if (this._materialObservers.has(mesh)) {
            return;
        }
        this._materialObservers.set(mesh, mesh.onMaterialChangedObservable.add(this._onMeshMaterialChanged.bind(this)));

        // we need to defer the processing because _addMesh may be called as part as an instance mesh creation, in which case some
        // internal properties are not setup yet, like _sourceMesh (needed when doing mesh.material below)
        const token = {};
        this._pendingClassifications.set(mesh, token);
        Tools.SetImmediate(() => {
            // Guard: skip if the helper was disposed before this deferred callback fires.
            // Without this, a disposed helper with a null _opaqueRenderTarget would stamp
            // null onto transmission materials, overriding any texture already assigned by
            // an active frame graph or other external code.
            // Also skip if the mesh was removed since, even if it was added again: that addition has its own request.
            if (this._disposed || this._pendingClassifications.get(mesh) !== token) {
                return;
            }
            // Scene.addMesh may notify us after disposal. Classifying that mesh could
            // register a material whose disposal notification has already fired.
            if (mesh.isDisposed()) {
                this._removeMesh(mesh);
                return;
            }
            this._pendingClassifications.delete(mesh);
            // A mesh without a material is classified by the scene's default material, which it is drawn with.
            this._refreshMeshesWithoutMaterial();
            const classification = this._classifyMeshMaterials(mesh);
            if (this._goesInTransparentCache(mesh, classification)) {
                if (this._transparentMeshesCache.indexOf(mesh) === -1) {
                    this._transparentMeshesCache.push(mesh);
                }
            } else {
                // Both 'opaque' and 'mixed' go in the opaque cache, and so do the meshes drawn through LOD levels.
                // For 'mixed', the translucent submeshes are temporarily
                // excluded during the opaque render target render.
                if (this._opaqueMeshesCache.indexOf(mesh) === -1) {
                    this._opaqueMeshesCache.push(mesh);
                }
            }
        });
    }

    private _areAllMeshesClassified(): boolean {
        if (this._pendingClassifications.size > 0) {
            return false;
        }
        // Compare the tracked meshes with the scene's by identity: if every scene mesh is tracked and the counts match,
        // the sets are equal. Otherwise a notification is late or was stopped, and the mesh lists are reconciled.
        const meshes = this._scene.meshes;
        let reconcile = this._materialObservers.size !== meshes.length;
        for (let i = 0; !reconcile && i < meshes.length; i++) {
            reconcile = !this._materialObservers.has(meshes[i]);
        }
        if (reconcile) {
            this._reconcileMeshes();
        }
        this._refreshMeshesWithoutMaterial();
        return this._pendingClassifications.size === 0;
    }

    // Tracks exactly the scene's meshes without relying on onNewMeshAddedObservable and onMeshRemovedObservable,
    // whose notifications can arrive later or be stopped by an earlier observer.
    private _reconcileMeshes(): void {
        const meshes = this._scene.meshes;
        for (const mesh of meshes) {
            this._addMesh(mesh);
        }
        if (this._materialObservers.size > meshes.length) {
            const sceneMeshes = new Set(meshes);
            for (const mesh of Array.from(this._materialObservers.keys())) {
                if (!sceneMeshes.has(mesh)) {
                    this._removeMesh(mesh);
                }
            }
        }
    }

    private _removeMesh(mesh: AbstractMesh): void {
        mesh.onMaterialChangedObservable.remove(this._materialObservers.get(mesh) ?? null);
        this._materialObservers.delete(mesh);
        this._pendingClassifications.delete(mesh);
        let idx = this._transparentMeshesCache.indexOf(mesh);
        if (idx !== -1) {
            this._transparentMeshesCache.splice(idx, 1);
        }
        idx = this._opaqueMeshesCache.indexOf(mesh);
        if (idx !== -1) {
            this._opaqueMeshesCache.splice(idx, 1);
        }
        this._translucentMaterialIndices.delete(mesh);
        this._opaqueOnlySubMeshes.delete(mesh);
        this._meshesWithoutSubMeshes.delete(mesh);
        this._meshesWithNewSubMeshes.delete(mesh);
        this._translucentMeshes.delete(mesh);
    }

    private _parseScene(): void {
        this._scene.meshes.forEach(this._addMesh.bind(this));
        // Listen for when a mesh is added to the scene and add it to our cache lists.
        this._newMeshObserver = this._scene.onNewMeshAddedObservable.add(this._addMesh.bind(this));
        // Listen for when a mesh is removed from to the scene and remove it from our cache lists.
        this._removedMeshObserver = this._scene.onMeshRemovedObservable.add(this._removeMesh.bind(this));
    }

    // When one of the meshes in the scene has its material changed, make sure that it's in the correct cache list.
    private _onMeshMaterialChanged(mesh: AbstractMesh) {
        // Reclassify the meshes using a changed default material first: that moves this mesh too if it has no material any more.
        this._refreshMeshesWithoutMaterial();
        const transparentIdx = this._transparentMeshesCache.indexOf(mesh);
        const opaqueIdx = this._opaqueMeshesCache.indexOf(mesh);

        const classification = this._classifyMeshMaterials(mesh);

        if (this._goesInTransparentCache(mesh, classification)) {
            // Fully translucent: move to transparent cache
            if (opaqueIdx !== -1) {
                this._opaqueMeshesCache.splice(opaqueIdx, 1);
                this._transparentMeshesCache.push(mesh);
            } else if (transparentIdx === -1) {
                this._transparentMeshesCache.push(mesh);
            }
        } else {
            // Opaque or mixed, or drawn through LOD levels: move to opaque cache (mixed meshes have their
            // translucent submeshes excluded during opaque RT render)
            if (transparentIdx !== -1) {
                this._transparentMeshesCache.splice(transparentIdx, 1);
                this._opaqueMeshesCache.push(mesh);
            } else if (opaqueIdx === -1) {
                this._opaqueMeshesCache.push(mesh);
            }
        }

        // The instances of a mesh are drawn with its material, but only the mesh notifies the change. The tracked ones are moved
        // with it, in one pass over the caches however many there are. An instance still pending is classified with the current
        // material when its classification runs.
        const instances = (mesh as { instances?: AbstractMesh[] }).instances;
        if (instances?.length) {
            const classifiedInstances = new Set<AbstractMesh>();
            for (const instance of instances) {
                if (this._materialObservers.has(instance) && !this._pendingClassifications.has(instance)) {
                    classifiedInstances.add(instance);
                }
            }
            if (classifiedInstances.size) {
                this._reclassifyCachedMeshes((cached) => classifiedInstances.has(cached));
            }
        }
    }

    /**
     * @internal
     * Check if the opaque render target has not been disposed and can still be used.
     * @returns
     */
    public _isRenderTargetValid() {
        return this._opaqueRenderTarget?.getInternalTexture() !== null;
    }

    /**
     * @internal
     * Setup the render targets according to the specified options.
     */
    public _setupRenderTargets(): void {
        const previousTarget = this._opaqueRenderTarget;
        previousTarget?.dispose();
        const objectRenderer = new ObjectRenderer("opaqueSceneTexture", this._scene);
        this._opaqueRenderTarget = new RenderTargetTexture("opaqueSceneTexture", this._options.renderSize, this._scene, {
            generateMipMaps: this._options.generateMipmaps,
            type: this._options.renderTargetTextureType,
            existingObjectRenderer: objectRenderer,
        });
        this._createdTargets.add(this._opaqueRenderTarget);
        this._opaqueRenderTarget.onDisposeObservable.addOnce((target) => {
            objectRenderer.dispose();
            // A material disposed with its textures disposes the target it shares with the others, which would never be ready
            // again: they are bound to a new one, once the material is done with its disposal.
            // The helper replaces its target itself: a replaced one isn't the current one by then.
            if (!this._disposed && target === this._opaqueRenderTarget) {
                Tools.SetImmediate(() => {
                    if (!this._disposed && target === this._opaqueRenderTarget) {
                        this._setupRenderTargets();
                    }
                });
            }
        });
        objectRenderer.customIsReadyFunction = this._isMeshReadyForCapture;
        // The submeshes of the meshes drawn through LOD levels are swapped, and the selections of those skipped unset, only for the
        // target's dispatch (see _isMeshReadyForCapture).
        objectRenderer.onBeforeRenderingManagerRenderObservable.add(() => this._restoreLODSubMeshesAndSelections());
        this._opaqueRenderTarget.ignoreCameraViewport = true;
        this._opaqueRenderTarget.renderList = this._opaqueMeshesCache;
        // The opaque cache holds every opaque mesh of the scene, regardless of the camera currently rendering.
        // Providing a renderList normally disables the layerMask check, which would make meshes hidden from the
        // active camera show up in the refraction texture, so force the check back on.
        this._opaqueRenderTarget.forceLayerMaskCheck = true;
        this._opaqueRenderTarget.clearColor = this._options.clearColor?.clone() ?? this._scene.clearColor.clone();
        this._opaqueRenderTarget.clearColor.a = 0.0;
        this._opaqueRenderTarget.gammaSpace = false;
        this._opaqueRenderTarget.lodGenerationScale = this._options.lodGenerationScale;
        this._opaqueRenderTarget.lodGenerationOffset = this._options.lodGenerationOffset;
        this._opaqueRenderTarget.samples = this._options.samples;
        this._opaqueRenderTarget.renderSprites = true;
        this._opaqueRenderTarget.renderParticles = true;
        this._opaqueRenderTarget.disableImageProcessing = true;
        // The materials sample the background per eye: when the camera renders both eyes at once (multiview), the target renders the
        // view of each eye in a layer (of its eye layers texture) rather than the left eye's view in itself
        this._opaqueRenderTarget._renderEyeLayersInMultiview = true;

        let saveSceneEnvIntensity: number;
        this._opaqueRenderTarget.onBeforeBindObservable.add((opaqueRenderTarget) => {
            // Meshes without a material are drawn with the scene's default material, which may have changed since they were classified,
            // or which they may have started to draw with by getting submeshes.
            this._refreshMeshesWithoutMaterial();
            // Scene depth peeling uses the camera's prepass even with no transparent meshes.
            // Capture only the opaque background when OIT is active, without changing the camera pass.
            objectRenderer.renderTransparentMeshes = !this._scene._useOrderIndependentTransparency;
            saveSceneEnvIntensity = this._scene.environmentIntensity;
            this._scene.environmentIntensity = 1.0;
            if (!this._options.clearColor) {
                this._scene.clearColor.toLinearSpaceToRef(opaqueRenderTarget.clearColor, this._scene.getEngine().useExactSrgbConversions);
            } else {
                opaqueRenderTarget.clearColor.copyFrom(this._options.clearColor);
            }
            opaqueRenderTarget.clearColor.a = 0.0;

            // For mixed MultiMaterial meshes, swap in the precomputed opaque-only
            // submesh array so translucent submeshes don't render into the opaque texture.
            const tlEntries = this._opaqueOnlySubMeshes.entries();
            for (let tlEntry = tlEntries.next(); !tlEntry.done; tlEntry = tlEntries.next()) {
                const mesh = tlEntry.value[0];
                const opaqueOnly = tlEntry.value[1];
                if (mesh.subMeshes) {
                    this._savedSubMeshes.set(mesh, mesh.subMeshes);
                    mesh.subMeshes = opaqueOnly;
                }
            }
        });
        this._opaqueRenderTarget.onAfterUnbindObservable.add(() => {
            this._scene.environmentIntensity = saveSceneEnvIntensity;

            // A pass the target prepared without dispatching it, if any, swapped submeshes out of meshes drawn through LOD levels, and
            // unset the selections of the meshes it skipped.
            this._restoreLODSubMeshesAndSelections();
            // Restore the full submesh list after the opaque RT render
            const savedEntries = this._savedSubMeshes.entries();
            for (let savedEntry = savedEntries.next(); !savedEntry.done; savedEntry = savedEntries.next()) {
                savedEntry.value[0].subMeshes = savedEntry.value[1];
            }
            this._savedSubMeshes.clear();

            // Move the meshes the capture found with new submeshes (see _isMeshReadyForCapture), now that it's done with its render list.
            this._refreshMeshesWithoutMaterial();
        });

        // Detached containers and copies awaiting their first classification are not in the mesh caches.
        if (previousTarget) {
            this._trackCopies(previousTarget);
            this._consumers.forEach((_, material) => {
                if (material.hasTexture(previousTarget)) {
                    const adapter = this._getOrCreateAdapter(material);
                    if (adapter) {
                        this._bindCapture(adapter);
                    }
                }
            });
        }

        // Bind the new target to the translucent materials of the translucent and mixed meshes (see _bindCapture), once the
        // meshes without a material are classified with the current default material.
        this._refreshMeshesWithoutMaterial();
        this._translucentMeshes.forEach((mesh) => this._classifyMeshMaterials(mesh));
        const mixedEntries = this._translucentMaterialIndices.entries();
        for (let mixedEntry = mixedEntries.next(); !mixedEntry.done; mixedEntry = mixedEntries.next()) {
            this._classifyMeshMaterials(mixedEntry.value[0]);
        }
    }

    /**
     * Dispose all the elements created by the Helper.
     */
    public dispose(): void {
        if (this._disposed) {
            return;
        }

        // Set the disposed flag first so any pending SetImmediate callbacks (from _addMesh)
        // are no-ops. Without this guard a deferred _classifyMeshMaterials call would stamp
        // a null _opaqueRenderTarget onto transmission materials after disposal.
        this._disposed = true;
        this._sceneDisposeObserver.remove(true);
        // The materials the capture is bound to would keep sampling a disposed target, and never be ready again.
        const target = this._opaqueRenderTarget;
        if (target) {
            const unbind = (material: Material) => {
                const adapter = !material._isMaterialDisposed && material.hasTexture(target) && this._getOrCreateAdapter(material);
                if (adapter) {
                    this._unbindCapture(adapter);
                }
            };
            this._consumers.forEach((_, material) => unbind(material));
            this._scene.materials.forEach(unbind);
        }
        this._consumers.forEach((observer) => observer.remove(true));
        this._consumers.clear();

        // Unregister scene-level observers so this helper stops reacting to mesh changes.
        this._newMeshObserver?.remove();
        this._removedMeshObserver?.remove();
        this._newMeshObserver = null;
        this._removedMeshObserver = null;

        // Remove the material-change observers of all tracked meshes, including those still waiting for classification.
        this._materialObservers.forEach((observer) => observer?.remove());
        this._materialObservers.clear();
        this._pendingClassifications.clear();
        this._classifiedDefaultMaterial = null;
        this._meshesWithoutSubMeshes.clear();
        this._meshesWithNewSubMeshes.clear();
        this._translucentMeshes.clear();

        this._scene.removeIsReadyCheck(this._readyCheck);
        if (this._scene._transmissionHelper === this) {
            this._scene._transmissionHelper = undefined;
        }
        if (this._opaqueRenderTarget) {
            this._opaqueRenderTarget.dispose();
            this._opaqueRenderTarget = null;
        }
        this._transparentMeshesCache = [];
        this._opaqueMeshesCache = [];
        this._translucentMaterialIndices.clear();
        this._opaqueOnlySubMeshes.clear();
        this._savedSubMeshes.clear();
    }
}

/**
 * Ensures a TransmissionHelper exists on the scene and has all of the loader's material
 * implementations registered with it. Creates the helper if one does not yet exist on the
 * scene, and recreates its render target if it has been disposed. A loader-created helper
 * is released with the last material that uses it. Does nothing when the loader's parent
 * has `dontUseTransmissionHelper` set.
 * @param loader The glTF loader whose material implementations should be registered
 * @param babylonMaterial A material belonging to the scene where the helper should live
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export function ensureTransmissionHelper(loader: GLTFLoader, babylonMaterial: Material): void {
    if (loader.parent.dontUseTransmissionHelper) {
        return;
    }
    const helper = TransmissionHelper.GetOrCreate(babylonMaterial.getScene());
    helper._trackConsumer(babylonMaterial);
    for (const impl of Array.from(loader._pbrMaterialImpls.values())) {
        helper.addMaterialImpl(impl);
    }
    if (!helper._isRenderTargetValid()) {
        helper._setupRenderTargets();
    }

    // An AssetContainer can be cloned and disposed without ever entering the scene.
    // Bind its material before cloning so the copy inherits the shared capture.
    if (loader._assetContainer) {
        const adapter = loader._getOrCreateMaterialAdapter(babylonMaterial);
        adapter.refractionBackgroundTexture ??= helper.getOpaqueTarget();
    }
}
