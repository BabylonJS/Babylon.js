import { type Camera } from "../Cameras/camera.pure";
import { type PrePassRenderTarget } from "../Materials/Textures/prePassRenderTarget";
import { type PostProcess } from "../PostProcesses/postProcess.pure";
import { type Nullable } from "../types";

/**
 * The render target textures with a prepass that take part in the renders of a scene, in flat arrays reused from render to render. An
 * entry is a texture (its prepass target) with what schedules it: the scene, a camera listing or gathering it, or a camera that rendered
 * it by hand. The entries of a target are chained from its `_planIndex`, so that a target finds its entries without scanning the plan.
 * The prepass renderer creates the plan with the first prepass of a render target texture: scenes without one never use it.
 * @internal
 */
export interface IPrePassTexturePlan {
    /** The prepass targets of the planned textures (null: a free entry) */
    readonly targets: Nullable<PrePassRenderTarget>[];
    /** The camera scheduling each of them (null: the scene), or the camera that rendered a texture by hand */
    readonly cameras: Nullable<Camera>[];
    /** For an entry of the scene: the camera the texture last rendered with (the camera left active by the previous render) */
    readonly renderers: Nullable<Camera>[];
    /** The last render of the scene each entry counts in (Infinity: a texture rendered by hand, until it is disposed) */
    readonly last: number[];
    /** The last render of the scene each entry was listed in (0 when not listed or manual) */
    readonly listedLast: number[];
    /** The last render of the scene each entry was gathered in (0 when not gathered or manual) */
    readonly gatheredLast: number[];
    /** The last render of the scene in which a direct manual draw matched this scheduled entry (0 when none) */
    readonly directRenderId: number[];
    /** The camera that performed the direct manual draw recorded in `directRenderId` */
    readonly directRenderer: Nullable<Camera>[];
    /** The camera-list scan token that last stamped each camera-listed entry (0 for scene, gathered, or manual entries) */
    readonly cameraListScan: number[];
    /** The next entry of the same target (-1: none), or the next free entry */
    readonly next: number[];
    /** The entries in use, in no order: what the sweeps visit, however many entries the plan had before */
    readonly live: number[];
    /** The position of each entry in use in `live` */
    readonly slots: number[];
    /** Scratch buffers reused by ReleasePrePassTextures when checking whether released direct draws need manual promotion */
    readonly pendingDirectTargets: PrePassRenderTarget[];
    readonly pendingDirectCameras: Nullable<Camera>[];
    /** The number of entries, free ones included */
    count: number;
    /** The first free entry (-1: none) */
    free: number;
    /** True if an entry that the layout of the prepass depends on was added or released since that layout was last updated */
    changed: boolean;
}

/**
 * @returns an empty plan
 * @internal
 */
export function CreatePrePassTexturePlan(): IPrePassTexturePlan {
    return {
        targets: [],
        cameras: [],
        renderers: [],
        last: [],
        listedLast: [],
        gatheredLast: [],
        directRenderId: [],
        directRenderer: [],
        cameraListScan: [],
        next: [],
        live: [],
        slots: [],
        pendingDirectTargets: [],
        pendingDirectCameras: [],
        count: 0,
        free: -1,
        changed: false,
    };
}

/**
 * @param target the prepass target of a render target texture
 * @returns true if the layout of that prepass follows the cameras its texture is planned with: it renders the post-processes of the
 * camera drawing it
 * @internal
 */
export function FollowsPlannedCameras(target: PrePassRenderTarget): boolean {
    const texture = target.renderTargetTexture!;
    return !!texture.useCameraPostProcesses && !texture.activeCamera;
}

/**
 * @param postProcess a post-process
 * @returns true if its class (or the post-process itself) overrides `setPrePassRenderer`, through which a post-process declares what
 * it needs of the prepass: the base implementation, defined by the root of its prototype chain, declares its configuration field only
 */
function OverridesPrePassHook(postProcess: PostProcess): boolean {
    let base = postProcess.setPrePassRenderer;
    for (let prototype = Object.getPrototypeOf(postProcess); prototype; prototype = Object.getPrototypeOf(prototype)) {
        base = Object.prototype.hasOwnProperty.call(prototype, "setPrePassRenderer") ? prototype.setPrePassRenderer : base;
    }
    return postProcess.setPrePassRenderer !== base;
}

/**
 * @param plan the plan
 * @param index an entry of the plan
 * @param sceneCamera see GetPlannedCamera
 * @returns true if the entry takes part in the layout of the prepass of its texture: the texture follows the cameras it is planned with
 * (see FollowsPlannedCameras), and a post-process of the camera of the entry uses the prepass (it has a configuration, or overrides
 * the hook declaring one) or applies the image processing (which a pass post-process, say, does not: adding or removing such an entry
 * leaves the layout as it is). Called when the plan changes, not in steady frames.
 * @internal
 */
export function ChangesPrePassLayout(plan: IPrePassTexturePlan, index: number, sceneCamera: Nullable<Camera>): boolean {
    for (let eye = 0; FollowsPlannedCameras(plan.targets[index]!) && eye < GetPlannedCameraCount(plan, index); eye++) {
        const postProcesses = GetPlannedPostProcesses(plan, index, eye, sceneCamera);
        for (let i = 0; postProcesses && i < postProcesses.length; i++) {
            const postProcess = postProcesses[i];
            if (postProcess && (postProcess._prePassEffectConfiguration || postProcess.getClassName() === "ImageProcessingPostProcess" || OverridesPrePassHook(postProcess))) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Plans the texture of a target with what schedules it, up to a render of the scene
 * @param plan the plan
 * @param target the prepass target of a render target texture
 * @param camera the camera scheduling it (null: the scene), or the camera rendering it by hand
 * @param last the last render of the scene the entry counts in (Infinity: rendered by hand)
 * @param gathered true if the texture is scheduled for the camera as it is rendered
 * @param mayChangeLayout false if a new entry cannot change the layout of the prepass (its target is created with that layout)
 * @param sceneCamera see GetPlannedCamera
 * @returns the entry
 * @internal
 */
export function PlanPrePassTexture(
    plan: IPrePassTexturePlan,
    target: PrePassRenderTarget,
    camera: Nullable<Camera>,
    last: number,
    gathered: boolean,
    mayChangeLayout: boolean,
    sceneCamera: Nullable<Camera>,
    cameraListScanId = 0
): number {
    const manual = last === Infinity;
    if (!manual) {
        target._renderId = Math.max(target._renderId, last);
    }
    // (a texture rendered by hand and the same texture scheduled are two entries, even for the same camera)
    let index = target._planIndex;
    while (index !== -1 && (plan.cameras[index] !== camera || (plan.last[index] === Infinity) !== manual)) {
        index = plan.next[index];
    }
    if (index === -1) {
        if (plan.free !== -1) {
            index = plan.free;
            plan.free = plan.next[index];
        } else {
            index = plan.count++;
        }
        plan.targets[index] = target;
        plan.cameras[index] = camera;
        plan.renderers[index] = null;
        plan.last[index] = last;
        plan.listedLast[index] = 0;
        plan.gatheredLast[index] = 0;
        plan.directRenderId[index] = 0;
        plan.directRenderer[index] = null;
        plan.cameraListScan[index] = 0;
        plan.next[index] = target._planIndex;
        target._planIndex = index;
        plan.slots[index] = plan.live.length;
        plan.live.push(index);
        plan.changed ||= mayChangeLayout && ChangesPrePassLayout(plan, index, sceneCamera);
    }
    if (manual) {
        plan.last[index] = Infinity;
    } else {
        if (gathered) {
            plan.gatheredLast[index] = Math.max(plan.gatheredLast[index], last);
        } else {
            plan.listedLast[index] = Math.max(plan.listedLast[index], last);
            if (camera) {
                plan.cameraListScan[index] = cameraListScanId;
            }
        }
        plan.last[index] = Math.max(plan.listedLast[index], plan.gatheredLast[index]);
    }
    return index;
}

function Release(plan: IPrePassTexturePlan, index: number): void {
    const target = plan.targets[index]!;
    if (target._planIndex === index) {
        target._planIndex = plan.next[index];
    } else {
        let previous = target._planIndex;
        while (plan.next[previous] !== index) {
            previous = plan.next[previous];
        }
        plan.next[previous] = plan.next[index];
    }
    plan.targets[index] = null;
    plan.cameras[index] = null;
    plan.renderers[index] = null;
    plan.listedLast[index] = 0;
    plan.gatheredLast[index] = 0;
    plan.directRenderId[index] = 0;
    plan.directRenderer[index] = null;
    plan.cameraListScan[index] = 0;
    plan.next[index] = plan.free;
    plan.free = index;
    // (the last entry in use takes its place)
    const moved = plan.live.pop()!;
    if (moved !== index) {
        plan.live[plan.slots[index]] = moved;
        plan.slots[moved] = plan.slots[index];
    }
}

/**
 * Releases entries, so that no camera is held past the renders it scheduled textures in
 * @param plan the plan
 * @param renderId the entries counting up to an earlier render are released, and the entries of textures rendered by hand from a camera
 * since disposed
 * @param sceneCamera see GetPlannedCamera
 * @param camera if given, only its gathered lifetime is expired (the camera is rendered again, and has scheduled its textures)
 * @param cameraListScanId if given (when camera is omitted), camera-listed lifetimes not stamped by this scan are expired without
 * discarding scene render target entries, live gathered lifetimes, or manual renders
 * @internal
 */
export function ReleasePrePassTextures(plan: IPrePassTexturePlan, renderId: number, sceneCamera: Nullable<Camera>, camera?: Camera, cameraListScanId?: number): void {
    // (visits the entries in use only; the one released is replaced by the last one, already visited)
    for (let k = plan.live.length - 1; k >= 0; k--) {
        const i = plan.live[k];
        if (camera) {
            if (plan.cameras[i] === camera && plan.last[i] !== Infinity && plan.gatheredLast[i] > 0 && plan.gatheredLast[i] < renderId) {
                plan.gatheredLast[i] = 0;
                plan.last[i] = plan.listedLast[i];
                // `_gatherRenderTargets` passes renderId = _sceneRenderId + 1 while current-frame listed entries hold _sceneRenderId.
                if (plan.listedLast[i] < renderId - 1) {
                    plan.changed ||= ChangesPrePassLayout(plan, i, sceneCamera);
                    Release(plan, i);
                }
            }
        } else if (plan.last[i] === Infinity) {
            if (plan.cameras[i]?.isDisposed()) {
                // (a texture rendered by hand from a camera since disposed: the post-processes of that camera are no longer known)
                plan.changed ||= FollowsPlannedCameras(plan.targets[i]!) || ChangesPrePassLayout(plan, i, sceneCamera);
                Release(plan, i);
            }
        } else {
            const removedCameraListEntry = plan.listedLast[i] > 0 && cameraListScanId !== undefined && plan.cameras[i] !== null && plan.cameraListScan[i] !== cameraListScanId;
            if (plan.listedLast[i] > 0 && (plan.listedLast[i] < renderId || removedCameraListEntry)) {
                plan.listedLast[i] = 0;
                plan.cameraListScan[i] = 0;
            }
            if (plan.gatheredLast[i] > 0 && plan.gatheredLast[i] < renderId) {
                plan.gatheredLast[i] = 0;
            }
            plan.last[i] = Math.max(plan.listedLast[i], plan.gatheredLast[i]);
            if (plan.last[i] < renderId) {
                const target = plan.targets[i]!;
                const directCamera = removedCameraListEntry && plan.directRenderId[i] === renderId ? plan.directRenderer[i] : null;
                const hadDirectDraw = removedCameraListEntry && plan.directRenderId[i] === renderId;
                plan.changed ||= ChangesPrePassLayout(plan, i, sceneCamera);
                Release(plan, i);
                if (hadDirectDraw) {
                    plan.pendingDirectTargets.push(target);
                    plan.pendingDirectCameras.push(directCamera);
                }
            }
        }
    }
    for (let d = 0; d < plan.pendingDirectTargets.length; d++) {
        const target = plan.pendingDirectTargets[d];
        const directCamera = plan.pendingDirectCameras[d];
        if (!IsPlannedWith(plan, target, renderId, directCamera, sceneCamera, true)) {
            PlanPrePassTexture(plan, target, directCamera, Infinity, false, true, sceneCamera);
        }
    }
    plan.pendingDirectTargets.length = 0;
    plan.pendingDirectCameras.length = 0;
}

/**
 * Releases the entries of a texture rendered by hand (not the ones scheduling it): it no longer counts with the cameras that rendered it
 * @param plan the plan
 * @param target the prepass target of a render target texture
 * @param camera if given, only the entry of its renders with that camera is released
 * @param sceneCamera see GetPlannedCamera
 * @internal
 */
export function ReleaseManualRenders(plan: IPrePassTexturePlan, target: PrePassRenderTarget, camera: Nullable<Camera> | undefined, sceneCamera: Nullable<Camera>): void {
    for (let index = target._planIndex; index !== -1;) {
        const next = plan.next[index];
        if (plan.last[index] === Infinity && (!camera || plan.cameras[index] === camera)) {
            plan.changed ||= ChangesPrePassLayout(plan, index, sceneCamera);
            Release(plan, index);
        }
        index = next;
    }
}

/**
 * Releases the entries of a target, whatever their last render (a disposed target)
 * @param plan the plan
 * @param target the prepass target of a render target texture
 * @internal
 */
export function ReleasePrePassTarget(plan: IPrePassTexturePlan, target: PrePassRenderTarget): void {
    while (target._planIndex !== -1) {
        Release(plan, target._planIndex);
    }
}

/**
 * @param plan the plan
 * @param index an entry of the plan
 * @param renderId the render of the scene
 * @returns true if the entry counts in that render. A texture rendered by hand counts until it is disposed.
 * @internal
 */
export function CountsIn(plan: IPrePassTexturePlan, index: number, renderId: number): boolean {
    return !!plan.targets[index] && plan.last[index] >= renderId;
}

/**
 * @param plan the plan
 * @param index an entry of the plan
 * @returns the number of cameras the texture of the entry renders with: each eye of a rig camera scheduling it, else one
 * @internal
 */
export function GetPlannedCameraCount(plan: IPrePassTexturePlan, index: number): number {
    const scheduler = plan.cameras[index];
    return !plan.targets[index]!.renderTargetTexture!.activeCamera && scheduler && plan.last[index] !== Infinity ? Math.max(1, scheduler._rigCameras.length) : 1;
}

/**
 * @param plan the plan
 * @param index an entry of the plan
 * @param eye the camera of the entry (see GetPlannedCameraCount)
 * @param sceneCamera the camera the scene renders its render targets with, for an entry of the scene that has not rendered yet
 * @returns the camera the texture of the entry renders with: its own, else the camera that rendered it by hand, else the camera the scene
 * last rendered it with, else that eye of the rig camera scheduling it, else that camera
 * @internal
 */
export function GetPlannedCamera(plan: IPrePassTexturePlan, index: number, eye: number, sceneCamera: Nullable<Camera>): Nullable<Camera> {
    const texture = plan.targets[index]!.renderTargetTexture!;
    const scheduler = plan.cameras[index];
    if (texture.activeCamera) {
        return texture.activeCamera;
    }
    if (!scheduler) {
        return plan.renderers[index] ?? sceneCamera;
    }
    return plan.last[index] !== Infinity && scheduler._rigCameras.length ? scheduler._rigCameras[eye] : scheduler;
}

/**
 * @param plan the plan
 * @param index an entry of the plan
 * @param eye the camera of the entry (see GetPlannedCameraCount)
 * @param sceneCamera see GetPlannedCamera
 * @returns the post-processes the texture of the entry renders with that camera: those of the camera, or its own (null: none)
 * @internal
 */
export function GetPlannedPostProcesses(plan: IPrePassTexturePlan, index: number, eye: number, sceneCamera: Nullable<Camera>): Nullable<Nullable<PostProcess>[]> {
    const texture = plan.targets[index]!.renderTargetTexture!;
    return texture.useCameraPostProcesses ? (GetPlannedCamera(plan, index, eye, sceneCamera)?._postProcesses ?? null) : (texture.postProcesses ?? null);
}

/**
 * @param plan the plan
 * @param target the prepass target of a render target texture
 * @param renderId the render of the scene
 * @param camera a camera rendering the texture
 * @param sceneCamera see GetPlannedCamera
 * @returns true if an entry of the texture scheduled (not rendered by hand) for that render renders it with that camera
 * @internal
 */
export function IsPlannedWith(
    plan: IPrePassTexturePlan,
    target: PrePassRenderTarget,
    renderId: number,
    camera: Nullable<Camera>,
    sceneCamera: Nullable<Camera>,
    markDirectDraw = false
): boolean {
    let matched = false;
    for (let index = target._planIndex; index !== -1; index = plan.next[index]) {
        if (plan.last[index] === Infinity || plan.last[index] < renderId) {
            continue;
        }
        const scheduler = plan.cameras[index];
        if (
            scheduler
                ? scheduler === camera || camera?.rigParent === scheduler || camera === target.renderTargetTexture!.activeCamera
                : GetPlannedCamera(plan, index, 0, sceneCamera) === camera
        ) {
            if (!markDirectDraw) {
                return true;
            }
            plan.directRenderId[index] = renderId;
            plan.directRenderer[index] = camera;
            matched = true;
        }
    }
    return matched;
}

/**
 * @param plan the plan
 * @param target the prepass target of a render target texture
 * @param renderId the render of the scene
 * @param camera a camera being rendered
 * @returns true if that camera (or its rig camera) lists the texture in its render targets for that render
 * @internal
 */
export function IsListedBy(plan: IPrePassTexturePlan, target: PrePassRenderTarget, renderId: number, camera: Camera): boolean {
    for (let index = target._planIndex; index !== -1; index = plan.next[index]) {
        const scheduler = plan.cameras[index];
        if (scheduler && (scheduler === camera || scheduler === camera.rigParent) && plan.last[index] !== Infinity && plan.listedLast[index] >= renderId) {
            return true;
        }
    }
    return false;
}

/**
 * @param plan the plan
 * @param target the prepass target of a render target texture
 * @param renderId the render of the scene
 * @returns true if the render targets of two cameras or more list the texture for that render: each of them draws it
 * @internal
 */
export function IsListedByCameras(plan: IPrePassTexturePlan, target: PrePassRenderTarget, renderId: number): boolean {
    let count = 0;
    for (let index = target._planIndex; index !== -1; index = plan.next[index]) {
        // (one entry per camera listing it)
        if (plan.cameras[index] && plan.last[index] !== Infinity && plan.listedLast[index] >= renderId && ++count === 2) {
            return true;
        }
    }
    return false;
}

/**
 * @param plan the plan
 * @param target the prepass target of a render target texture
 * @param renderId the render of the scene
 * @param camera the camera whose customRenderTargets list was scanned
 * @param cameraListScanId the active camera-list scan token
 * @returns true if that exact camera has a listed lifetime stamped by the active scan for that render
 * @internal
 */
export function HasCameraListedEntry(plan: IPrePassTexturePlan, target: PrePassRenderTarget, renderId: number, camera: Camera, cameraListScanId: number): boolean {
    for (let index = target._planIndex; index !== -1; index = plan.next[index]) {
        if (plan.cameras[index] === camera && plan.last[index] !== Infinity && plan.listedLast[index] >= renderId && plan.cameraListScan[index] === cameraListScanId) {
            return true;
        }
    }
    return false;
}

/**
 * @param postProcesses a chain of post-processes
 * @param state if given, only the post-processes keeping their state this way count
 * @param source if given, only the post-processes in it count
 * @returns true if one of them keeps state sized from its input (see PostProcess._prePassSizedState)
 * @internal
 */
export function KeepsSizedState(postProcesses: Nullable<Nullable<PostProcess>[]>, state?: "shared" | "perCamera", source?: Nullable<PostProcess>[]): boolean {
    for (let i = 0; postProcesses && i < postProcesses.length; i++) {
        const postProcess = postProcesses[i];
        if (postProcess?._prePassSizedState && (!state || postProcess._prePassSizedState === state) && (!source || source.indexOf(postProcess) !== -1)) {
            return true;
        }
    }
    return false;
}

/**
 * @param plan the plan
 * @param target the prepass target of a render target texture rendering the post-processes of the camera drawing it
 * @param renderId the render of the scene
 * @param sceneCamera see GetPlannedCamera
 * @returns true if a camera the texture is planned with in that render has a post-process keeping state sized from its input
 * @internal
 */
export function PlannedCamerasKeepSizedState(plan: IPrePassTexturePlan, target: PrePassRenderTarget, renderId: number, sceneCamera: Nullable<Camera>): boolean {
    for (let index = target._planIndex; index !== -1; index = plan.next[index]) {
        for (let eye = 0; CountsIn(plan, index, renderId) && eye < GetPlannedCameraCount(plan, index); eye++) {
            if (KeepsSizedState(GetPlannedPostProcesses(plan, index, eye, sceneCamera))) {
                return true;
            }
        }
    }
    return false;
}

/**
 * @param plan the plan
 * @param target the prepass target of a render target texture rendering the post-processes of the camera drawing it
 * @param renderId the render of the scene
 * @param sceneCamera see GetPlannedCamera
 * @param postProcesses receives the post-processes of every camera the texture is planned with, whose layout its prepass takes
 * @returns false if the texture is not planned in that render
 * @internal
 */
export function CollectPlannedPostProcesses(
    plan: IPrePassTexturePlan,
    target: PrePassRenderTarget,
    renderId: number,
    sceneCamera: Nullable<Camera>,
    postProcesses: Nullable<PostProcess>[]
): boolean {
    postProcesses.length = 0;
    let found = false;
    for (let index = target._planIndex; index !== -1; index = plan.next[index]) {
        const planned = CountsIn(plan, index, renderId);
        found ||= planned;
        for (let eye = 0; planned && eye < GetPlannedCameraCount(plan, index); eye++) {
            const source = GetPlannedPostProcesses(plan, index, eye, sceneCamera);
            for (let k = 0; source && k < source.length; k++) {
                if (postProcesses.indexOf(source[k]) === -1) {
                    postProcesses.push(source[k]);
                }
            }
        }
    }
    return found;
}
