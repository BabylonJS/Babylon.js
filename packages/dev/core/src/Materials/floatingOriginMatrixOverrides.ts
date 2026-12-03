import { Effect } from "../Materials/effect";
import { Matrix, Vector3 } from "../Maths/math.vector.pure";
import { type IMatrixLike, type IVector3Like } from "../Maths/math.like";
import { InvertMatrixToRef, MultiplyMatricesToRef } from "../Maths/ThinMaths/thinMath.matrix.functions";
import { type Scene } from "../scene";
import { type DeepImmutable } from "../types";
import { UniformBuffer } from "./uniformBuffer";
import { type Plane } from "../Maths/math.plane";

const TempFinalMat: Matrix = new Matrix();
const TempMat1: Matrix = new Matrix();
const TempMat2: Matrix = new Matrix();

/**
 * When rendering, each scene will reset this to ensure the correct floating origin offset is when overriding the below functions
 */
export const FloatingOriginCurrentScene = {
    getScene: () => undefined as Scene | undefined,
    eyeAtCamera: true, // When true, we can assume viewMatrix translation is at origin. Otherwise, we must do full offset calculations
};

function OffsetWorldToRef(offset: IVector3Like, world: DeepImmutable<IMatrixLike>, ref: Matrix): DeepImmutable<IMatrixLike> {
    const refArray = ref.asArray();
    const worldArray = world.asArray();
    for (let i = 0; i < 16; i++) {
        refArray[i] = worldArray[i];
    }
    // world * translation(-offset): each row moves by its w (its last column) times the offset. For an affine matrix that's
    // only the translation row, but a projective one (such as CameraGizmo's frustum, drawn through an inverse
    // projection) has w in the other rows too
    for (let row = 0; row < 16; row += 4) {
        const w = refArray[row + 3];
        refArray[row] -= w * offset.x;
        refArray[row + 1] -= w * offset.y;
        refArray[row + 2] -= w * offset.z;
    }
    ref.markAsUpdated();
    return ref;
}

function GetFullOffsetView(offset: IVector3Like, viewMatrix: DeepImmutable<IMatrixLike>, ref: IMatrixLike) {
    InvertMatrixToRef(viewMatrix, TempMat1); // TempMat1 = light world matrix (inverse of view)
    OffsetWorldToRef(offset, TempMat1, TempMat2); // TempMat2 = offset light world matrix
    InvertMatrixToRef(TempMat2, ref); // TempMat1 = offset view matrix
    return ref;
}

export function OffsetViewToRef(offset: IVector3Like, view: DeepImmutable<IMatrixLike>, ref: Matrix): DeepImmutable<IMatrixLike> {
    // When eye is not at camera, we cannot assume the translation of view matrix is at origin, so we perform full offset calculation
    if (!FloatingOriginCurrentScene.eyeAtCamera) {
        return GetFullOffsetView(offset, view, ref);
    }
    const refArray = ref.asArray();
    const viewArray = view.asArray();
    for (let i = 0; i < 16; i++) {
        refArray[i] = viewArray[i];
    }
    refArray[12] = 0;
    refArray[13] = 0;
    refArray[14] = 0;
    ref.markAsUpdated();
    return ref;
}

function OffsetViewProjectionToRef(offset: IVector3Like, view: DeepImmutable<IMatrixLike>, projection: DeepImmutable<IMatrixLike>, ref: Matrix): DeepImmutable<IMatrixLike> {
    MultiplyMatricesToRef(OffsetViewToRef(offset, view, ref), projection, ref);
    return ref;
}

export function OffsetClipPlaneToRef(offset: Vector3, plane: Plane, ref: Plane): Plane {
    // Original clipplane is using equation normal.dot(p) + d = 0
    // Assume we have p' = p - offset, that means normal.dot(p') + d' = 0
    // So to get the offset plane,
    // normal.dot(p' + offset) + d = 0
    // normal.dot(p') + normal.dot(offset) + d = 0
    // -d' + normal.dot(offset) + d = 0
    // d' = d + normal.dot(offset)
    ref.normal.copyFrom(plane.normal);
    ref.d = plane.d + Vector3.Dot(plane.normal, offset);
    return ref;
}

export function GetOffsetTransformMatrices(
    offset: IVector3Like,
    viewMatrices: Array<Matrix>,
    projectionMatrices: Array<Matrix>,
    length: number,
    resultArray: Float32Array
): Float32Array {
    for (let cascadeIndex = 0; cascadeIndex < length; ++cascadeIndex) {
        GetFullOffsetViewProjectionToRef(offset, viewMatrices[cascadeIndex], projectionMatrices[cascadeIndex], TempMat1);
        TempMat1.copyToArray(resultArray, cascadeIndex * 16);
    }
    return resultArray;
}

function OffsetWorldViewToRef(offset: IVector3Like, worldView: DeepImmutable<IMatrixLike>, view: DeepImmutable<IMatrixLike>, ref: Matrix): DeepImmutable<IMatrixLike> {
    // ( world * view ) * inverse ( view ) = world
    InvertMatrixToRef(view, TempMat1); // TempMat1 = inverseView
    MultiplyMatricesToRef(worldView, TempMat1, TempMat2); // TempMat2 = world, TempMat1 can be reused

    // ( offsetWorld * offsetView ) = offsetWorldView
    OffsetWorldToRef(offset, TempMat2, TempMat1); // TempMat1 = offsetWorld
    OffsetViewToRef(offset, view, TempMat2); // TempMat2 = offsetView
    MultiplyMatricesToRef(TempMat1, TempMat2, ref);

    return ref;
}

export function GetFullOffsetViewProjectionToRef(
    offset: IVector3Like,
    viewMatrix: DeepImmutable<IMatrixLike>,
    projectionMatrix: DeepImmutable<IMatrixLike>,
    ref: IMatrixLike
): DeepImmutable<IMatrixLike> {
    GetFullOffsetView(offset, viewMatrix, TempMat2);
    MultiplyMatricesToRef(TempMat2, projectionMatrix, ref);
    return ref;
}

function OffsetWorldViewProjectionToRef(
    offset: IVector3Like,
    worldViewProjection: DeepImmutable<IMatrixLike>,
    viewProjection: DeepImmutable<IMatrixLike>,
    view: DeepImmutable<IMatrixLike>,
    projection: DeepImmutable<IMatrixLike>,
    ref: IMatrixLike
): DeepImmutable<IMatrixLike> {
    // ( world * view * projection ) * inverse(projection) * inverse(view) = world
    // ( world * view * projection ) * inverse (view * projection) = world
    InvertMatrixToRef(viewProjection, TempMat1); // TempMat1 = inverse (view * projection)
    MultiplyMatricesToRef(worldViewProjection, TempMat1, TempMat2); // TempMat2 = world, TempMat1 can be reused

    // ( offsetWorld * offsetViewProjection)  = offsetWorldViewProjection
    OffsetWorldToRef(offset, TempMat2, TempMat1); // TempMat1 = offsetWorld
    OffsetViewProjectionToRef(offset, view, projection, TempMat2); // TempMat2 = offsetViewProjection
    MultiplyMatricesToRef(TempMat1, TempMat2, ref);

    return ref;
}

// UniformBuffer._cacheMatrix skips a matrix whose update flag it has already stored, but the Offset*ToRef functions give TempFinalMat a new
// flag on every call, so every offset matrix would be written to the uniform buffers on every frame, even when nothing moved. To keep that
// cache working, the flag an offset matrix was given is used again while its source matrix, the floating origin offset and (for the matrices
// that depend on the view) the scene's view and projection matrices stay the same. Each map goes from a source matrix flag to that flag
const MaxCachedFlags = 4096;
const WorldFlags = new Map<number, number>();
const ViewFlags = new Map<number, number>();
const WorldViewFlags = new Map<number, number>();
const ViewProjectionFlags = new Map<number, number>();
const WorldViewProjectionFlags = new Map<number, number>();
const CachedOffset = { x: NaN, y: NaN, z: NaN, eyeAtCamera: true };
const CachedCameraFlags = { view: NaN, projection: NaN, transform: NaN };

function CheckCachedOffset(offset: IVector3Like) {
    const eyeAtCamera = FloatingOriginCurrentScene.eyeAtCamera;
    if (offset.x !== CachedOffset.x || offset.y !== CachedOffset.y || offset.z !== CachedOffset.z || eyeAtCamera !== CachedOffset.eyeAtCamera) {
        CachedOffset.x = offset.x;
        CachedOffset.y = offset.y;
        CachedOffset.z = offset.z;
        CachedOffset.eyeAtCamera = eyeAtCamera;
        WorldFlags.clear();
        ViewFlags.clear();
        WorldViewFlags.clear();
        ViewProjectionFlags.clear();
        WorldViewProjectionFlags.clear();
    }
}

function CheckCachedCamera(scene: Scene) {
    const view = scene.getViewMatrix().updateFlag;
    const projection = scene.getProjectionMatrix().updateFlag;
    const transform = scene.getTransformMatrix().updateFlag;
    if (view !== CachedCameraFlags.view || projection !== CachedCameraFlags.projection || transform !== CachedCameraFlags.transform) {
        CachedCameraFlags.view = view;
        CachedCameraFlags.projection = projection;
        CachedCameraFlags.transform = transform;
        WorldViewFlags.clear();
        ViewProjectionFlags.clear();
        WorldViewProjectionFlags.clear();
    }
}

// Called right after TempFinalMat was computed, when it holds the new flag it was just given
function ReuseFlag(flags: Map<number, number>, sourceFlag: number): DeepImmutable<IMatrixLike> {
    const flag = flags.get(sourceFlag);
    if (flag !== undefined) {
        TempFinalMat.updateFlag = flag;
    } else {
        if (flags.size >= MaxCachedFlags) {
            flags.clear();
        }
        flags.set(sourceFlag, TempFinalMat.updateFlag);
    }
    return TempFinalMat;
}

function GetOffsetWorld(offset: IVector3Like, world: IMatrixLike) {
    OffsetWorldToRef(offset, world, TempFinalMat);
    return ReuseFlag(WorldFlags, world.updateFlag);
}

function GetOffsetView(offset: IVector3Like, view: IMatrixLike) {
    OffsetViewToRef(offset, view, TempFinalMat);
    return ReuseFlag(ViewFlags, view.updateFlag);
}

function GetOffsetWorldView(scene: Scene, offset: IVector3Like, worldView: IMatrixLike) {
    CheckCachedCamera(scene);
    OffsetWorldViewToRef(offset, worldView, scene.getViewMatrix(), TempFinalMat);
    return ReuseFlag(WorldViewFlags, worldView.updateFlag);
}

function GetOffsetViewProjection(scene: Scene, offset: IVector3Like) {
    CheckCachedCamera(scene);
    OffsetViewProjectionToRef(offset, scene.getViewMatrix(), scene.getProjectionMatrix(), TempFinalMat);
    // Only the scene's view and projection matrices are used here, and CheckCachedCamera tracks them
    return ReuseFlag(ViewProjectionFlags, 0);
}

function GetOffsetWorldViewProjection(scene: Scene, offset: IVector3Like, worldViewProjection: IMatrixLike) {
    CheckCachedCamera(scene);
    OffsetWorldViewProjectionToRef(offset, worldViewProjection, scene.getTransformMatrix(), scene.getViewMatrix(), scene.getProjectionMatrix(), TempFinalMat);
    return ReuseFlag(WorldViewProjectionFlags, worldViewProjection.updateFlag);
}

function GetOffsetMatrix(uniformName: string, mat: IMatrixLike): IMatrixLike {
    const scene = FloatingOriginCurrentScene.getScene();
    // Early out for scenes that don't have floatingOriginMode enabled
    // Effect.setMatrix will call pipelineContext.setMatrix. In WebGPU, this will in turn call ubo.updateMatrix. To avoid double offset, early out if mat is TempFinalMat
    if (!scene || TempFinalMat === mat) {
        return mat;
    }
    const offset = scene.floatingOriginOffset;
    CheckCachedOffset(offset);
    switch (uniformName) {
        case "world":
            return GetOffsetWorld(offset, mat);
        case "view":
            return GetOffsetView(offset, mat);
        case "worldView":
            return GetOffsetWorldView(scene, offset, mat);
        case "viewProjection":
            return GetOffsetViewProjection(scene, offset);
        case "worldViewProjection":
            return GetOffsetWorldViewProjection(scene, offset, mat);
        default:
            // Node material blocks uniforms are formatted u_BlockName, with trailing numbers if there are multiple blocks of the same name
            // Check u_ first so that we can early out for non-node material uniforms
            if (uniformName.startsWith("u_")) {
                const lowercaseUniformName = uniformName.toLowerCase();
                if (lowercaseUniformName.startsWith("u_worldviewprojection")) {
                    return GetOffsetWorldViewProjection(scene, offset, mat);
                }
                if (lowercaseUniformName.startsWith("u_viewprojection")) {
                    return GetOffsetViewProjection(scene, offset);
                }
                if (lowercaseUniformName.startsWith("u_worldview")) {
                    return GetOffsetWorldView(scene, offset, mat);
                }
                if (lowercaseUniformName.startsWith("u_world")) {
                    return GetOffsetWorld(offset, mat);
                }
                if (lowercaseUniformName.startsWith("u_view")) {
                    return GetOffsetView(offset, mat);
                }
            }
            return mat;
    }
}

// ---- Overriding the prototypes of effect and uniformBuffer's setMatrix functions ----
const UniformBufferInternal = UniformBuffer as any;
const EffectInternal = Effect as any;
const OriginalUpdateMatrixForUniform = UniformBufferInternal.prototype._updateMatrixForUniform;
const OriginalSetMatrix = Effect.prototype.setMatrix;

export function ResetMatrixFunctions() {
    Effect.prototype.setMatrix = OriginalSetMatrix;
    EffectInternal._setMatrixOverride = undefined;
    UniformBufferInternal.prototype._updateMatrixForUniform = OriginalUpdateMatrixForUniform;
    UniformBufferInternal.prototype._updateMatrixForUniformOverride = undefined;
}

export function OverrideMatrixFunctions() {
    EffectInternal.prototype._setMatrixOverride = OriginalSetMatrix;
    EffectInternal.prototype.setMatrix = function (uniformName: string, matrix: IMatrixLike) {
        this._setMatrixOverride(uniformName, GetOffsetMatrix(uniformName, matrix));
        return this;
    };
    UniformBufferInternal.prototype._updateMatrixForUniformOverride = OriginalUpdateMatrixForUniform;
    UniformBufferInternal.prototype._updateMatrixForUniform = function (uniformName: string, matrix: IMatrixLike) {
        this._updateMatrixForUniformOverride(uniformName, GetOffsetMatrix(uniformName, matrix));
    };
}
