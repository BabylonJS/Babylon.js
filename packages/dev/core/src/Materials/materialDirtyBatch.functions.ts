import { type Nullable } from "../types";
import { type Scene } from "../scene.pure";
import { type Material } from "./material.pure";
import { type MaterialDefines } from "./materialDefines";

/**
 * @internal
 * A marking of the submeshes of a material, deferred to the end of a batch (see BeginMaterialDirtyBatch)
 */
export interface IDeferredMaterialDirtyMarking {
    /** The material whose submeshes are marked */
    material: Material;
    /** The function marking the defines of each draw wrapper resolving to the material */
    func: (defines: MaterialDefines) => void;
}

/**
 * The markings deferred for a scene, and the function applying them
 */
interface IDeferredSceneMarkings {
    markings: IDeferredMaterialDirtyMarking[];
    flush: (scene: Scene, markings: IDeferredMaterialDirtyMarking[]) => void;
}

let BatchDepth = 0;
let DeferredScenes: Nullable<Map<Scene, IDeferredSceneMarkings>> = null;
let MaterialDirtyObservers: Nullable<WeakMap<object, object>> = null;

/**
 * @internal
 * Gets the function a property name resolves to on an object, without calling any accessor: the value of the first data property found on
 * the prototype chain
 * @param object the object
 * @param name the name of the property
 * @returns the function, or undefined if the object has the property itself, or if it resolves to an accessor or to a value that is not a
 * function
 */
export function GetInheritedMethod(object: object, name: string): Function | undefined {
    if (Object.prototype.hasOwnProperty.call(object, name)) {
        return undefined;
    }
    for (let prototype = Object.getPrototypeOf(object); prototype; prototype = Object.getPrototypeOf(prototype)) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
        if (descriptor) {
            return typeof descriptor.value === "function" ? descriptor.value : undefined;
        }
    }
    return undefined;
}

/**
 * @internal
 * Gets the function of the first class of an object's prototype chain that defines a property name, without calling any accessor: the base
 * implementation, whatever the subclasses or the object itself define
 * @param object the object
 * @param name the name of the property
 * @returns the function, or undefined if the property is not defined as a function by the first class that defines it
 */
export function GetRootMethod(object: object, name: string): Function | undefined {
    let method: Function | undefined = undefined;
    for (let prototype = Object.getPrototypeOf(object); prototype; prototype = Object.getPrototypeOf(prototype)) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
        if (descriptor) {
            method = typeof descriptor.value === "function" ? descriptor.value : undefined;
        }
    }
    return method;
}

/**
 * @internal
 * Opens a batch of material markings: until the matching EndMaterialDirtyBatch, Material._markAllSubMeshesAsDirty records the marking instead
 * of walking the meshes of the scene, and the batch applies the markings of each scene in one walk when it ends. Only Babylon code that marks
 * materials may run while a batch is open: no user callback must find markings pending. Batches can be nested.
 */
export function BeginMaterialDirtyBatch(): void {
    BatchDepth++;
}

/**
 * @internal
 * Closes a batch opened by BeginMaterialDirtyBatch. Closing the outermost one applies the markings recorded in it. Call it in a finally block.
 */
export function EndMaterialDirtyBatch(): void {
    if (--BatchDepth > 0) {
        return;
    }
    BatchDepth = 0;
    const deferredScenes = DeferredScenes;
    DeferredScenes = null;
    if (deferredScenes) {
        for (const [scene, deferred] of deferredScenes) {
            deferred.flush(scene, deferred.markings);
        }
    }
}

/**
 * @internal
 * @returns true if a batch is open: Material._markAllSubMeshesAsDirty then records its marking with DeferMaterialDirtyMarking
 */
export function IsMaterialDirtyBatchOpen(): boolean {
    return BatchDepth > 0;
}

/**
 * @internal
 * Records the marking of a material's submeshes in the open batch
 * @param scene the scene of the material
 * @param marking the marking
 * @param flush the function applying the markings of the scene when the batch ends
 */
export function DeferMaterialDirtyMarking(scene: Scene, marking: IDeferredMaterialDirtyMarking, flush: (scene: Scene, markings: IDeferredMaterialDirtyMarking[]) => void): void {
    DeferredScenes ??= new Map();
    let deferred = DeferredScenes.get(scene);
    if (!deferred) {
        deferred = { markings: [], flush };
        DeferredScenes.set(scene, deferred);
    }
    deferred.markings.push(marking);
}

/**
 * @internal
 * Flags an observer of ImageProcessingConfiguration.onUpdateParameters whose callback only marks the image processing defines of a material
 * dirty: the configuration marks consecutive flagged observers in one batch (see ImageProcessingConfiguration._updateParameters)
 * @param observer the observer
 * @param material the material that added it
 */
export function FlagMaterialDirtyObserver(observer: object, material: object): void {
    (MaterialDirtyObservers ??= new WeakMap()).set(observer, material);
}

/**
 * @internal
 * @param observer the observer
 * @returns true if the observer was flagged with FlagMaterialDirtyObserver and its material runs no code of its own to mark itself dirty. The
 * check is Material's own _canDeferImageProcessingDirty, found without calling accessors, so that it runs no other code either
 */
export function IsMaterialDirtyObserver(observer: object): boolean {
    const material = MaterialDirtyObservers?.get(observer);
    const canDefer = material && GetRootMethod(material, "_canDeferImageProcessingDirty");
    return !!canDefer && canDefer.call(material) === true;
}

/**
 * @internal
 * @param material the material
 * @returns true if the markAsDirty of the material runs no code of its own, so that a batch can defer its marking (see
 * Scene.markAllMaterialsAsDirty). The check is Material's own _canDeferMarkAsDirty, found without calling accessors, so that it runs no other
 * code either
 */
export function CanDeferMarkAsDirty(material: object): boolean {
    const canDefer = GetRootMethod(material, "_canDeferMarkAsDirty");
    return !!canDefer && canDefer.call(material) === true;
}
