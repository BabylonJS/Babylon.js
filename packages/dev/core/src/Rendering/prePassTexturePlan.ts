import { type Camera } from "../Cameras/camera.pure";
import { type PrePassRenderTarget } from "../Materials/Textures/prePassRenderTarget";
import { type PostProcess } from "../PostProcesses/postProcess.pure";
import { type Nullable } from "../types";

/**
 * The render target textures with a prepass that take part in the renders of a scene, each with the camera scheduling it, in flat arrays
 * reused from render to render. The prepass renderer creates it with the first prepass of a render target texture: scenes without one
 * never use it.
 * @internal
 */
export interface IPrePassTexturePlan {
    /** The prepass targets of the planned textures (null: a free entry) */
    readonly targets: Nullable<PrePassRenderTarget>[];
    /** The camera scheduling each of them (null: the scene, or nothing for a texture rendered by hand) */
    readonly cameras: Nullable<Camera>[];
    /** The last render of the scene each entry counts in (Infinity: a texture rendered by hand, until it is disposed) */
    readonly last: number[];
    /** True for an entry scheduled for its camera as it is rendered: it counts until that camera is rendered again */
    readonly gathered: boolean[];
    /** The number of entries, free ones included */
    count: number;
    /** True if an entry was added or released since the layout of the prepass was last updated */
    changed: boolean;
}

/**
 * @returns an empty plan
 * @internal
 */
export function CreatePrePassTexturePlan(): IPrePassTexturePlan {
    return { targets: [], cameras: [], last: [], gathered: [], count: 0, changed: false };
}

/**
 * Plans the texture of a target with the camera scheduling it, up to a render of the scene
 * @param plan the plan
 * @param target the prepass target of a render target texture
 * @param camera the camera scheduling it (null: the scene, or nothing)
 * @param last the last render of the scene the entry counts in
 * @param gathered true if the texture is scheduled for the camera as it is rendered
 * @internal
 */
export function PlanPrePassTexture(plan: IPrePassTexturePlan, target: PrePassRenderTarget, camera: Nullable<Camera>, last: number, gathered: boolean): void {
    if (last !== Infinity) {
        target._renderId = Math.max(target._renderId, last);
    }
    let index = 0;
    while (index < plan.count && (plan.targets[index] !== target || plan.cameras[index] !== camera)) {
        index++;
    }
    if (index === plan.count) {
        index = 0;
        while (index < plan.count && plan.targets[index]) {
            index++;
        }
        plan.count = Math.max(plan.count, index + 1);
        plan.targets[index] = target;
        plan.cameras[index] = camera;
        plan.last[index] = last;
        // (a texture rendered by hand takes the layout of the camera drawing it, as before)
        plan.changed ||= last !== Infinity;
    }
    plan.last[index] = Math.max(plan.last[index], last);
    plan.gathered[index] = gathered;
}

/**
 * Releases entries, so that no camera is held past the renders it scheduled textures in
 * @param plan the plan
 * @param renderId the entries counting up to an earlier render are released
 * @param camera if given, only its gathered entries are released (the camera is rendered again, and has scheduled its textures)
 * @param target if given, only its entries are released, whatever their last render (a disposed target)
 * @internal
 */
export function ReleasePrePassTextures(plan: IPrePassTexturePlan, renderId: number, camera?: Camera, target?: PrePassRenderTarget): void {
    for (let i = 0; i < plan.count; i++) {
        const released = target ? plan.targets[i] === target : plan.last[i] < renderId && (!camera || (plan.cameras[i] === camera && plan.gathered[i]));
        if (plan.targets[i] && released) {
            plan.targets[i] = null;
            plan.cameras[i] = null;
            plan.changed ||= !target;
        }
    }
    while (plan.count > 0 && !plan.targets[plan.count - 1]) {
        plan.count--;
    }
}

/**
 * @param plan the plan
 * @param index an entry of the plan
 * @param renderId the render of the scene
 * @returns true if the entry counts in that render. A texture rendered by hand counts only in the renders that do not schedule it.
 * @internal
 */
export function CountsIn(plan: IPrePassTexturePlan, index: number, renderId: number): boolean {
    const target = plan.targets[index];
    return !!target && plan.last[index] >= renderId && (plan.last[index] !== Infinity || target._renderId < renderId);
}

/**
 * @param plan the plan
 * @param index an entry of the plan
 * @param camera the camera being rendered
 * @returns the post-processes the texture of the entry renders: its own, or those of its camera, else those of the camera scheduling it
 * (the camera given when it is that camera or one of its eyes, or when the scene schedules the texture, else its first eye)
 * @internal
 */
export function GetPlannedPostProcesses(plan: IPrePassTexturePlan, index: number, camera: Nullable<Camera>): Nullable<Nullable<PostProcess>[]> {
    const texture = plan.targets[index]!.renderTargetTexture!;
    const scheduler = plan.cameras[index];
    const owner =
        texture.activeCamera ??
        (!scheduler || scheduler === camera || camera?.rigParent === scheduler ? camera : scheduler._rigCameras.length ? scheduler._rigCameras[0] : scheduler);
    return texture.useCameraPostProcesses ? (owner?._postProcesses ?? null) : texture.postProcesses;
}

/**
 * @param postProcesses a chain of post-processes
 * @param state if given, only the post-processes keeping their state this way count
 * @param source if given, only the post-processes in it count
 * @returns true if one of them keeps state sized from its input (see PostProcess._prePassSizedState)
 * @internal
 */
export function KeepsSizedState(postProcesses: Nullable<Nullable<PostProcess>[]>, state?: "shared" | "perCamera", source?: Nullable<Nullable<PostProcess>[]>): boolean {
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
 * @param sceneCamera the camera rendering the render targets of the scene
 * @param postProcesses receives the post-processes of every camera scheduling the texture, whose layout its prepass takes
 * @returns false if the texture is not planned, or has a camera of its own
 * @internal
 */
export function CollectPlannedPostProcesses(
    plan: IPrePassTexturePlan,
    target: PrePassRenderTarget,
    renderId: number,
    sceneCamera: Nullable<Camera>,
    postProcesses: Nullable<PostProcess>[]
): boolean {
    const texture = target.renderTargetTexture!;
    postProcesses.length = 0;
    let found = false;
    for (let i = 0; texture.useCameraPostProcesses && !texture.activeCamera && i < plan.count; i++) {
        const planned = plan.targets[i] === target && CountsIn(plan, i, renderId);
        const camera = planned ? (plan.cameras[i] ?? sceneCamera) : null;
        found ||= planned;
        // (a rig camera renders its list with each of its eyes)
        const eyes = camera ? camera._rigCameras.length : 0;
        for (let j = 0; camera && j < Math.max(1, eyes); j++) {
            const source = eyes ? camera._rigCameras[j]._postProcesses : camera._postProcesses;
            for (let k = 0; k < source.length; k++) {
                if (postProcesses.indexOf(source[k]) === -1) {
                    postProcesses.push(source[k]);
                }
            }
        }
    }
    return found;
}
