import { Epsilon } from "core/Maths/math.constants";
import { Matrix, TmpVectors, Vector3 } from "core/Maths/math.vector.pure";
import { BuildArray } from "core/Misc/arrayTools";
import { IntersectionInfo } from "../Collisions/intersectionInfo";
import { type BoundingInfo } from "./boundingInfo";
import { type BoundingBox } from "./boundingBox";
import { type BoundingSphere } from "./boundingSphere";
import { type DeepImmutable, type float, type Nullable } from "core/types";
import { type Plane } from "core/Maths/math.plane";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { EngineStore } from "core/Engines/engineStore";
import { type AbstractEngine } from "core/Engines/abstractEngine";
import { type Scene } from "core/scene";
import { type Camera } from "core/Cameras/camera";
import { type Mesh } from "core/Meshes/mesh";
import { _ImportHelper } from "core/import.helper";

type RayDepthConvention = Pick<AbstractEngine, "isNDCHalfZRange" | "useReverseDepthBuffer">;

/**
 * Type used to define predicate for selecting meshes and instances (if exist)
 */
export type MeshPredicate = (mesh: AbstractMesh, thinInstanceIndex: number) => boolean;

/**
 * Type used to define predicate used to select faces when a mesh intersection is detected
 */
export type TrianglePickingPredicate = (p0: Vector3, p1: Vector3, p2: Vector3, ray: Ray, i0: number, i1: number, i2: number) => boolean;

/**
 * This class allows user to customize internal picking mechanism
 */
export interface IPickingCustomization {
    /**
     * Predicate to select faces when a mesh intersection is detected
     */
    internalPickerForMesh?: (
        pickingInfo: Nullable<PickingInfo>,
        rayFunction: (world: Matrix, enableDistantPicking: boolean) => Ray,
        mesh: AbstractMesh,
        world: Matrix,
        fastCheck?: boolean,
        onlyBoundingInfo?: boolean,
        trianglePredicate?: TrianglePickingPredicate,
        skipBoundingInfo?: boolean
    ) => PickingInfo;
}

/**
 * Use this object to customize mesh picking behavior
 */
export const PickingCustomization: IPickingCustomization = {
    internalPickerForMesh: undefined,
};

/**
 * Class representing a ray with position and direction
 */
export class Ray {
    private static readonly _TmpVector3 = BuildArray(6, Vector3.Zero);
    private static _RayDistant = Ray.Zero();
    private _tmpRay: Ray;

    /**
     * Creates a new ray
     * @param origin origin point
     * @param direction direction
     * @param length length of the ray
     * @param epsilon The epsilon value to use when calculating the ray/triangle intersection (default: Epsilon from math constants)
     */
    constructor(
        /** origin point */
        public origin: Vector3,
        /** direction */
        public direction: Vector3,
        /** [Number.MAX_VALUE] length of the ray */
        public length: number = Number.MAX_VALUE,
        /** [Epsilon] The epsilon value to use when calculating the ray/triangle intersection (default: Epsilon from math constants) */
        public epsilon: number = Epsilon
    ) {}

    // Methods

    /**
     * Clone the current ray
     * @returns a new ray
     */
    public clone(): Ray {
        return new Ray(this.origin.clone(), this.direction.clone(), this.length);
    }

    /**
     * Checks if the ray intersects a box
     * This does not account for the ray length by design to improve perfs.
     * @param minimum bound of the box
     * @param maximum bound of the box
     * @param intersectionTreshold extra extend to be added to the box in all direction
     * @returns if the box was hit
     */
    public intersectsBoxMinMax(minimum: DeepImmutable<Vector3>, maximum: DeepImmutable<Vector3>, intersectionTreshold: number = 0): boolean {
        const newMinimum = Ray._TmpVector3[0].copyFromFloats(minimum.x - intersectionTreshold, minimum.y - intersectionTreshold, minimum.z - intersectionTreshold);
        const newMaximum = Ray._TmpVector3[1].copyFromFloats(maximum.x + intersectionTreshold, maximum.y + intersectionTreshold, maximum.z + intersectionTreshold);
        let d = 0.0;
        let maxValue = Number.MAX_VALUE;
        let inv: number;
        let min: number;
        let max: number;
        let temp: number;
        if (Math.abs(this.direction.x) < 0.0000001) {
            if (this.origin.x < newMinimum.x || this.origin.x > newMaximum.x) {
                return false;
            }
        } else {
            inv = 1.0 / this.direction.x;
            min = (newMinimum.x - this.origin.x) * inv;
            max = (newMaximum.x - this.origin.x) * inv;
            if (max === -Infinity) {
                max = Infinity;
            }

            if (min > max) {
                temp = min;
                min = max;
                max = temp;
            }

            d = Math.max(min, d);
            maxValue = Math.min(max, maxValue);

            if (d > maxValue) {
                return false;
            }
        }

        if (Math.abs(this.direction.y) < 0.0000001) {
            if (this.origin.y < newMinimum.y || this.origin.y > newMaximum.y) {
                return false;
            }
        } else {
            inv = 1.0 / this.direction.y;
            min = (newMinimum.y - this.origin.y) * inv;
            max = (newMaximum.y - this.origin.y) * inv;

            if (max === -Infinity) {
                max = Infinity;
            }

            if (min > max) {
                temp = min;
                min = max;
                max = temp;
            }

            d = Math.max(min, d);
            maxValue = Math.min(max, maxValue);

            if (d > maxValue) {
                return false;
            }
        }

        if (Math.abs(this.direction.z) < 0.0000001) {
            if (this.origin.z < newMinimum.z || this.origin.z > newMaximum.z) {
                return false;
            }
        } else {
            inv = 1.0 / this.direction.z;
            min = (newMinimum.z - this.origin.z) * inv;
            max = (newMaximum.z - this.origin.z) * inv;

            if (max === -Infinity) {
                max = Infinity;
            }

            if (min > max) {
                temp = min;
                min = max;
                max = temp;
            }

            d = Math.max(min, d);
            maxValue = Math.min(max, maxValue);

            if (d > maxValue) {
                return false;
            }
        }
        return true;
    }

    /**
     * Checks if the ray intersects a box
     * This does not account for the ray length by design to improve perfs.
     * @param box the bounding box to check
     * @param intersectionTreshold extra extend to be added to the BoundingBox in all direction
     * @returns if the box was hit
     */
    public intersectsBox(box: DeepImmutable<BoundingBox>, intersectionTreshold: number = 0): boolean {
        return this.intersectsBoxMinMax(box.minimum, box.maximum, intersectionTreshold);
    }

    /**
     * If the ray hits a sphere
     * @param sphere the bounding sphere to check
     * @param intersectionTreshold extra extend to be added to the BoundingSphere in all direction
     * @returns true if it hits the sphere
     */
    public intersectsSphere(sphere: DeepImmutable<BoundingSphere>, intersectionTreshold: number = 0): boolean {
        const x = sphere.center.x - this.origin.x;
        const y = sphere.center.y - this.origin.y;
        const z = sphere.center.z - this.origin.z;
        const pyth = x * x + y * y + z * z;
        const radius = sphere.radius + intersectionTreshold;
        const rr = radius * radius;

        if (pyth <= rr) {
            return true;
        }

        const dot = x * this.direction.x + y * this.direction.y + z * this.direction.z;
        if (dot < 0.0) {
            return false;
        }

        const temp = pyth - dot * dot;

        return temp <= rr;
    }

    /**
     * If the ray hits a triange
     * @param vertex0 triangle vertex
     * @param vertex1 triangle vertex
     * @param vertex2 triangle vertex
     * @returns intersection information if hit
     */
    public intersectsTriangle(vertex0: DeepImmutable<Vector3>, vertex1: DeepImmutable<Vector3>, vertex2: DeepImmutable<Vector3>): Nullable<IntersectionInfo> {
        const edge1 = Ray._TmpVector3[0];
        const edge2 = Ray._TmpVector3[1];
        const pvec = Ray._TmpVector3[2];
        const tvec = Ray._TmpVector3[3];
        const qvec = Ray._TmpVector3[4];

        vertex1.subtractToRef(vertex0, edge1);
        vertex2.subtractToRef(vertex0, edge2);
        Vector3.CrossToRef(this.direction, edge2, pvec);
        const det = Vector3.Dot(edge1, pvec);

        if (det === 0) {
            return null;
        }

        const invdet = 1 / det;

        this.origin.subtractToRef(vertex0, tvec);

        const bv = Vector3.Dot(tvec, pvec) * invdet;

        if (bv < -this.epsilon || bv > 1.0 + this.epsilon) {
            return null;
        }

        Vector3.CrossToRef(tvec, edge1, qvec);

        const bw = Vector3.Dot(this.direction, qvec) * invdet;

        if (bw < -this.epsilon || bv + bw > 1.0 + this.epsilon) {
            return null;
        }

        //check if the distance is longer than the predefined length.
        const distance = Vector3.Dot(edge2, qvec) * invdet;
        if (distance > this.length || distance < 0) {
            return null;
        }

        return new IntersectionInfo(1 - bv - bw, bv, distance);
    }

    /**
     * Checks if ray intersects a plane
     * @param plane the plane to check
     * @returns the distance away it was hit
     */
    public intersectsPlane(plane: DeepImmutable<Plane>): Nullable<number> {
        let distance: number;
        const result1 = Vector3.Dot(plane.normal, this.direction);
        if (Math.abs(result1) < 9.99999997475243e-7) {
            return null;
        } else {
            const result2 = Vector3.Dot(plane.normal, this.origin);
            distance = (-plane.d - result2) / result1;
            if (distance < 0.0) {
                if (distance < -9.99999997475243e-7) {
                    return null;
                } else {
                    return 0;
                }
            }

            return distance;
        }
    }
    /**
     * Calculate the intercept of a ray on a given axis
     * @param axis to check 'x' | 'y' | 'z'
     * @param offset from axis interception (i.e. an offset of 1y is intercepted above ground)
     * @returns a vector containing the coordinates where 'axis' is equal to zero (else offset), or null if there is no intercept.
     */
    public intersectsAxis(axis: string, offset: number = 0): Nullable<Vector3> {
        switch (axis) {
            case "y": {
                const t = (this.origin.y - offset) / this.direction.y;
                if (t > 0) {
                    return null;
                }
                return new Vector3(this.origin.x + this.direction.x * -t, offset, this.origin.z + this.direction.z * -t);
            }
            case "x": {
                const t = (this.origin.x - offset) / this.direction.x;
                if (t > 0) {
                    return null;
                }
                return new Vector3(offset, this.origin.y + this.direction.y * -t, this.origin.z + this.direction.z * -t);
            }
            case "z": {
                const t = (this.origin.z - offset) / this.direction.z;
                if (t > 0) {
                    return null;
                }
                return new Vector3(this.origin.x + this.direction.x * -t, this.origin.y + this.direction.y * -t, offset);
            }
            default:
                return null;
        }
    }

    /**
     * Checks if ray intersects a mesh. The ray is defined in WORLD space. A mesh triangle can be picked both from its front and back sides,
     * irrespective of orientation.
     * @param mesh the mesh to check
     * @param fastCheck defines if the first intersection will be used (and not the closest)
     * @param trianglePredicate defines an optional predicate used to select faces when a mesh intersection is detected
     * @param onlyBoundingInfo defines a boolean indicating if picking should only happen using bounding info (false by default)
     * @param worldToUse defines the world matrix to use to get the world coordinate of the intersection point
     * @param skipBoundingInfo a boolean indicating if we should skip the bounding info check
     * @returns picking info of the intersection
     */
    public intersectsMesh(
        mesh: DeepImmutable<AbstractMesh>,
        fastCheck?: boolean,
        trianglePredicate?: TrianglePickingPredicate,
        onlyBoundingInfo = false,
        worldToUse?: Matrix,
        skipBoundingInfo = false
    ): PickingInfo {
        const tm = TmpVectors.Matrix[0];

        mesh.getWorldMatrix().invertToRef(tm);

        if (this._tmpRay) {
            Ray.TransformToRef(this, tm, this._tmpRay);
        } else {
            this._tmpRay = Ray.Transform(this, tm);
        }

        return mesh.intersects(this._tmpRay, fastCheck, trianglePredicate, onlyBoundingInfo, worldToUse, skipBoundingInfo);
    }

    /**
     * Checks if ray intersects a mesh
     * @param meshes the meshes to check
     * @param fastCheck defines if the first intersection will be used (and not the closest)
     * @param results array to store result in
     * @returns Array of picking infos
     */
    public intersectsMeshes(meshes: Array<DeepImmutable<AbstractMesh>>, fastCheck?: boolean, results?: Array<PickingInfo>): Array<PickingInfo> {
        if (results) {
            results.length = 0;
        } else {
            results = [];
        }

        for (let i = 0; i < meshes.length; i++) {
            const pickInfo = this.intersectsMesh(meshes[i], fastCheck);

            if (pickInfo.hit) {
                results.push(pickInfo);
            }
        }

        results.sort(this._comparePickingInfo);

        return results;
    }

    private _comparePickingInfo(pickingInfoA: DeepImmutable<PickingInfo>, pickingInfoB: DeepImmutable<PickingInfo>): number {
        if (pickingInfoA.distance < pickingInfoB.distance) {
            return -1;
        } else if (pickingInfoA.distance > pickingInfoB.distance) {
            return 1;
        } else {
            return 0;
        }
    }

    private static _Smallnum = 0.00000001;
    private static _Rayl = 10e8;

    /**
     * Intersection test between the ray and a given segment within a given tolerance (threshold)
     * @param sega the first point of the segment to test the intersection against
     * @param segb the second point of the segment to test the intersection against
     * @param threshold the tolerance margin, if the ray doesn't intersect the segment but is close to the given threshold, the intersection is successful
     * @returns the distance from the ray origin to the intersection point if there's intersection, or -1 if there's no intersection
     */
    intersectionSegment(sega: DeepImmutable<Vector3>, segb: DeepImmutable<Vector3>, threshold: number): number {
        const o = this.origin;
        const u = TmpVectors.Vector3[0];
        const rsegb = TmpVectors.Vector3[1];
        const v = TmpVectors.Vector3[2];
        const w = TmpVectors.Vector3[3];

        segb.subtractToRef(sega, u);

        this.direction.scaleToRef(Ray._Rayl, v);
        // tc runs along direction * Ray._Rayl, so the ray end is at tc = length / Ray._Rayl
        const tMax = Math.min(this.length / Ray._Rayl, 1);
        o.addToRef(v, rsegb);

        sega.subtractToRef(o, w);

        const a = Vector3.Dot(u, u); // always >= 0
        const b = Vector3.Dot(u, v);
        const c = Vector3.Dot(v, v); // always >= 0
        const d = Vector3.Dot(u, w);
        const e = Vector3.Dot(v, w);
        const discriminant = a * c - b * b; // always >= 0
        let sN: number,
            sD = discriminant; // sc = sN / sD, default sD = D >= 0
        let tN: number,
            tD = discriminant; // tc = tN / tD, default tD = D >= 0
        let isClampedAtRayEnd = false;

        // compute the line parameters of the two closest points
        if (discriminant < Ray._Smallnum) {
            // the lines are almost parallel
            sN = 0.0; // force using point P0 on segment S1
            sD = 1.0; // to prevent possible division by 0.0 later
            tN = e;
            tD = c;
        } else {
            // get the closest points on the infinite lines
            sN = b * e - c * d;
            tN = a * e - b * d;
            if (sN < 0.0) {
                // sc < 0 => the s=0 edge is visible
                sN = 0.0;
                tN = e;
                tD = c;
            } else if (sN > sD) {
                // sc > 1 => the s=1 edge is visible
                sN = sD;
                tN = e + b;
                tD = c;
            }
        }

        if (tN < 0.0) {
            // tc < 0 => the t=0 edge is visible
            tN = 0.0;
            // recompute sc for this edge
            if (-d < 0.0) {
                sN = 0.0;
            } else if (-d > a) {
                sN = sD;
            } else {
                sN = -d;
                sD = a;
            }
        } else if (tN > tMax * tD) {
            // tc > tMax => the ray end is visible
            isClampedAtRayEnd = true;
            tN = tMax * tD;
            // recompute sc for this edge
            if (-d + b * tMax < 0.0) {
                sN = 0;
            } else if (-d + b * tMax > a) {
                sN = sD;
            } else {
                sN = -d + b * tMax;
                sD = a;
            }
        }
        // finally do the division to get sc and tc
        let sc: number, tc: number;
        if (isClampedAtRayEnd) {
            // tc is tMax and 0 <= sN <= sD, but for a short ray or segment both numerators can be below _Smallnum:
            // keep the normalized values and only guard the division for a zero-length segment (sD = a = 0)
            sc = sD > 0.0 ? sN / sD : 0.0;
            tc = tMax;
        } else {
            sc = Math.abs(sN) < Ray._Smallnum ? 0.0 : sN / sD;
            tc = Math.abs(tN) < Ray._Smallnum ? 0.0 : tN / tD;
        }

        // get the difference of the two closest points
        const qtc = TmpVectors.Vector3[4];
        v.scaleToRef(tc, qtc);
        const qsc = TmpVectors.Vector3[5];
        u.scaleToRef(sc, qsc);
        qsc.addInPlace(w);
        const dP = TmpVectors.Vector3[6];
        qsc.subtractToRef(qtc, dP); // = S1(sc) - S2(tc)

        const isIntersected = tc > 0 && tc <= 1 && dP.lengthSquared() < threshold * threshold; // return intersection result

        if (isIntersected) {
            return qsc.length();
        }
        return -1;
    }

    /**
     * Update the ray from viewport position
     * @param x position
     * @param y y position
     * @param viewportWidth viewport width
     * @param viewportHeight viewport height
     * @param world world matrix
     * @param view view matrix
     * @param projection projection matrix
     * @param enableDistantPicking defines if picking should handle large values for mesh position/scaling (false by default)
     * @param depthConvention defines the projection's depth range and order (defaults to the last created engine's convention)
     * @returns this ray updated
     */
    public update(
        x: number,
        y: number,
        viewportWidth: number,
        viewportHeight: number,
        world: DeepImmutable<Matrix>,
        view: DeepImmutable<Matrix>,
        projection: DeepImmutable<Matrix>,
        enableDistantPicking: boolean = false,
        depthConvention?: RayDepthConvention
    ): Ray {
        if (enableDistantPicking) {
            // With world matrices having great values (like 8000000000 on 1 or more scaling or position axis),
            // multiplying view/projection/world and doing invert will result in loss of float precision in the matrix.
            // One way to fix it is to compute the ray with world at identity then transform the ray in object space.
            // This is slower (2 matrix inverts instead of 1) but precision is preserved.
            // This is hidden behind `EnableDistantPicking` flag (default is false)
            if (!Ray._RayDistant) {
                Ray._RayDistant = Ray.Zero();
            }

            Ray._RayDistant.unprojectRayToRef(x, y, viewportWidth, viewportHeight, Matrix.IdentityReadOnly, view, projection, depthConvention);

            const tm = TmpVectors.Matrix[0];
            world.invertToRef(tm);
            Ray.TransformToRef(Ray._RayDistant, tm, this);
        } else {
            this.unprojectRayToRef(x, y, viewportWidth, viewportHeight, world, view, projection, depthConvention);
        }

        return this;
    }

    // Statics
    /**
     * Creates a ray with origin and direction of 0,0,0
     * @returns the new ray
     */
    public static Zero(): Ray {
        return new Ray(Vector3.Zero(), Vector3.Zero());
    }

    /**
     * Creates a new ray from screen space and viewport
     * @param x position
     * @param y y position
     * @param viewportWidth viewport width
     * @param viewportHeight viewport height
     * @param world world matrix
     * @param view view matrix
     * @param projection projection matrix
     * @returns new ray
     */
    public static CreateNew(
        x: number,
        y: number,
        viewportWidth: number,
        viewportHeight: number,
        world: DeepImmutable<Matrix>,
        view: DeepImmutable<Matrix>,
        projection: DeepImmutable<Matrix>
    ): Ray {
        const result = Ray.Zero();

        return result.update(x, y, viewportWidth, viewportHeight, world, view, projection);
    }

    /**
     * Function will create a new transformed ray starting from origin and ending at the end point. Ray's length will be set, and ray will be
     * transformed to the given world matrix.
     * @param origin The origin point
     * @param end The end point
     * @param world a matrix to transform the ray to. Default is the identity matrix.
     * @returns the new ray
     */
    public static CreateNewFromTo(origin: Vector3, end: Vector3, world: DeepImmutable<Matrix> = Matrix.IdentityReadOnly): Ray {
        const result = new Ray(new Vector3(0, 0, 0), new Vector3(0, 0, 0));
        return Ray.CreateFromToToRef(origin, end, result, world);
    }

    /**
     * Function will update a transformed ray starting from origin and ending at the end point. Ray's length will be set, and ray will be
     * transformed to the given world matrix.
     * @param origin The origin point
     * @param end The end point
     * @param result the object to store the result
     * @param world a matrix to transform the ray to. Default is the identity matrix.
     * @returns the ref ray
     */
    public static CreateFromToToRef(origin: Vector3, end: Vector3, result: Ray, world: DeepImmutable<Matrix> = Matrix.IdentityReadOnly): Ray {
        result.origin.copyFrom(origin);
        const direction = end.subtractToRef(origin, result.direction);
        const length = Math.sqrt(direction.x * direction.x + direction.y * direction.y + direction.z * direction.z);
        result.length = length;
        result.direction.normalize();

        return Ray.TransformToRef(result, world, result);
    }

    /**
     * Transforms a ray by a matrix
     * @param ray ray to transform
     * @param matrix matrix to apply
     * @returns the resulting new ray
     */
    public static Transform(ray: DeepImmutable<Ray>, matrix: DeepImmutable<Matrix>): Ray {
        const result = new Ray(new Vector3(0, 0, 0), new Vector3(0, 0, 0));
        Ray.TransformToRef(ray, matrix, result);

        return result;
    }

    /**
     * Transforms a ray by a matrix
     * @param ray ray to transform
     * @param matrix matrix to apply
     * @param result ray to store result in
     * @returns the updated result ray
     */
    public static TransformToRef(ray: DeepImmutable<Ray>, matrix: DeepImmutable<Matrix>, result: Ray): Ray {
        Vector3.TransformCoordinatesToRef(ray.origin, matrix, result.origin);
        Vector3.TransformNormalToRef(ray.direction, matrix, result.direction);
        result.length = ray.length;
        result.epsilon = ray.epsilon;

        const dir = result.direction;
        const len = dir.length();

        if (!(len === 0 || len === 1)) {
            const num = 1.0 / len;
            dir.x *= num;
            dir.y *= num;
            dir.z *= num;
            result.length *= len;
        }

        return result;
    }

    /**
     * Unproject a ray from screen space to object space
     * @param sourceX defines the screen space x coordinate to use
     * @param sourceY defines the screen space y coordinate to use
     * @param viewportWidth defines the current width of the viewport
     * @param viewportHeight defines the current height of the viewport
     * @param world defines the world matrix to use (can be set to Identity to go to world space)
     * @param view defines the view matrix to use
     * @param projection defines the projection matrix to use
     * @param depthConvention defines the projection's depth range and order (defaults to the last created engine's convention)
     */
    public unprojectRayToRef(
        sourceX: float,
        sourceY: float,
        viewportWidth: number,
        viewportHeight: number,
        world: DeepImmutable<Matrix>,
        view: DeepImmutable<Matrix>,
        projection: DeepImmutable<Matrix>,
        depthConvention?: RayDepthConvention
    ): void {
        const matrix = TmpVectors.Matrix[0];
        world.multiplyToRef(view, matrix);
        matrix.multiplyToRef(projection, matrix);
        matrix.invert();

        const convention = depthConvention ?? EngineStore.LastCreatedEngine;
        const reverseDepth = convention?.useReverseDepthBuffer;
        const minNdcZ = convention?.isNDCHalfZRange ? 0 : -1;
        const nearScreenSource = TmpVectors.Vector3[0];
        nearScreenSource.x = (sourceX / viewportWidth) * 2 - 1;
        nearScreenSource.y = -((sourceY / viewportHeight) * 2 - 1);
        nearScreenSource.z = reverseDepth ? 1 : minNdcZ;

        // In reversed Z, a sample too close to the near plane can round to the ray origin after unprojection.
        // Use the midpoint for reversed depth and stay just short of the far plane for standard depth to avoid infinity.
        const directionZ = reverseDepth ? (1 + minNdcZ) * 0.5 : 1.0 - 1e-8;
        const directionScreenSource = TmpVectors.Vector3[1].copyFromFloats(nearScreenSource.x, nearScreenSource.y, directionZ);
        const nearPoint = TmpVectors.Vector3[2];
        const directionPoint = TmpVectors.Vector3[3];
        Vector3.TransformCoordinatesToRef(nearScreenSource, matrix, nearPoint);
        Vector3.TransformCoordinatesToRef(directionScreenSource, matrix, directionPoint);

        this.origin.copyFrom(nearPoint);
        directionPoint.subtractToRef(nearPoint, this.direction);
        this.direction.normalize();
    }
}

/**
 * Creates a ray that can be used to pick in the scene
 * @param scene defines the scene to use for the picking
 * @param x defines the x coordinate of the origin (on-screen)
 * @param y defines the y coordinate of the origin (on-screen)
 * @param world defines the world matrix to use if you want to pick in object space (instead of world space)
 * @param camera defines the camera to use for the picking
 * @param cameraViewSpace defines if picking will be done in view space (false by default)
 * @returns a Ray
 */
export function CreatePickingRay(scene: Scene, x: number, y: number, world: Nullable<Matrix>, camera: Nullable<Camera>, cameraViewSpace = false): Ray {
    const result = Ray.Zero();

    CreatePickingRayToRef(scene, x, y, world, result, camera, cameraViewSpace);

    return result;
}

/**
 * Creates a ray that can be used to pick in the scene
 * @param scene defines the scene to use for the picking
 * @param x defines the x coordinate of the origin (on-screen)
 * @param y defines the y coordinate of the origin (on-screen)
 * @param world defines the world matrix to use if you want to pick in object space (instead of world space)
 * @param result defines the ray where to store the picking ray
 * @param camera defines the camera to use for the picking
 * @param cameraViewSpace defines if picking will be done in view space (false by default)
 * @param enableDistantPicking defines if picking should handle large values for mesh position/scaling (false by default)
 * @returns the current scene
 */
export function CreatePickingRayToRef(
    scene: Scene,
    x: number,
    y: number,
    world: Nullable<Matrix>,
    result: Ray,
    camera: Nullable<Camera>,
    cameraViewSpace = false,
    enableDistantPicking = false
): Scene {
    const engine = scene.getEngine();

    if (!camera && !(camera = scene.activeCamera!) && !(camera = scene.cameraToUseForPointers)) {
        return scene;
    }

    const cameraViewport = camera.viewport;
    const renderWidth = engine.getRenderWidth();
    const renderHeight = engine.getRenderHeight();
    const vx = cameraViewport.x * renderWidth;
    const vy = cameraViewport.y * renderHeight;
    const width = cameraViewport.width * renderWidth;
    const height = cameraViewport.height * renderHeight;

    // Moving coordinates to local viewport world
    const levelInv = 1 / engine.getHardwareScalingLevel();
    x = x * levelInv - vx;
    y = y * levelInv - (renderHeight - vy - height);

    result.update(
        x,
        y,
        width,
        height,
        world ? world : Matrix.IdentityReadOnly,
        cameraViewSpace ? Matrix.IdentityReadOnly : camera.getViewMatrix(),
        camera.getProjectionMatrix(),
        enableDistantPicking,
        engine
    );
    return scene;
}

/**
 * Creates a ray that can be used to pick in the scene
 * @param scene defines the scene to use for the picking
 * @param x defines the x coordinate of the origin (on-screen)
 * @param y defines the y coordinate of the origin (on-screen)
 * @param camera defines the camera to use for the picking
 * @returns a Ray
 */
export function CreatePickingRayInCameraSpace(scene: Scene, x: number, y: number, camera?: Camera): Ray {
    const result = Ray.Zero();

    CreatePickingRayInCameraSpaceToRef(scene, x, y, result, camera);

    return result;
}

/**
 * Creates a ray that can be used to pick in the scene
 * @param scene defines the scene to use for the picking
 * @param x defines the x coordinate of the origin (on-screen)
 * @param y defines the y coordinate of the origin (on-screen)
 * @param result defines the ray where to store the picking ray
 * @param camera defines the camera to use for the picking
 * @returns the current scene
 */
export function CreatePickingRayInCameraSpaceToRef(scene: Scene, x: number, y: number, result: Ray, camera?: Camera): Scene {
    if (!PickingInfo) {
        return scene;
    }

    const engine = scene.getEngine();

    if (!camera && !(camera = scene.activeCamera!) && !(camera = scene.cameraToUseForPointers!)) {
        throw new Error("Active camera not set");
    }

    const cameraViewport = camera.viewport;
    const renderWidth = engine.getRenderWidth();
    const renderHeight = engine.getRenderHeight();
    const vx = cameraViewport.x * renderWidth;
    const vy = cameraViewport.y * renderHeight;
    const width = cameraViewport.width * renderWidth;
    const height = cameraViewport.height * renderHeight;
    const identity = Matrix.IdentityReadOnly;

    // Moving coordinates to local viewport world
    const levelInv = 1 / engine.getHardwareScalingLevel();
    x = x * levelInv - vx;
    y = y * levelInv - (renderHeight - vy - height);
    result.update(x, y, width, height, identity, identity, camera.getProjectionMatrix(), false, engine);
    return scene;
}

function InternalPickForMesh(
    pickingInfo: Nullable<PickingInfo>,
    rayFunction: (world: Matrix, enableDistantPicking: boolean) => Ray,
    mesh: AbstractMesh,
    world: Matrix,
    fastCheck?: boolean,
    onlyBoundingInfo?: boolean,
    trianglePredicate?: TrianglePickingPredicate,
    skipBoundingInfo?: boolean
) {
    const ray = rayFunction(world, mesh.enableDistantPicking);

    return InternalPickForMeshWithRay(pickingInfo, mesh, world, ray, fastCheck, onlyBoundingInfo, trianglePredicate, skipBoundingInfo);
}

// Used when a caller already has the mesh-local ray and wants to avoid rebuilding it through rayFunction.
function InternalPickForMeshWithRay(
    pickingInfo: Nullable<PickingInfo>,
    mesh: AbstractMesh,
    world: Matrix,
    ray: Ray,
    fastCheck?: boolean,
    onlyBoundingInfo?: boolean,
    trianglePredicate?: TrianglePickingPredicate,
    skipBoundingInfo?: boolean
) {
    const result = mesh._intersectsLocalRay
        ? mesh._intersectsLocalRay(ray, fastCheck, trianglePredicate, onlyBoundingInfo, world, skipBoundingInfo)
        : mesh.intersects(ray, fastCheck, trianglePredicate, onlyBoundingInfo, world, skipBoundingInfo);
    if (!result || !result.hit) {
        return null;
    }

    if (!fastCheck && pickingInfo != null && result.distance >= pickingInfo.distance) {
        return null;
    }

    return result;
}

function GetThinInstancePickingIntersectionThreshold(className: string, mesh: AbstractMesh): number {
    return className === "InstancedLinesMesh" || className === "LinesMesh" ? (mesh as any).intersectionThreshold : 0;
}

function GetThinInstanceRawBoundingInfo(mesh: AbstractMesh): { rawBoundingInfo: Nullable<BoundingInfo>; intersectionThreshold: number } {
    const className = mesh.getClassName();

    // GreasedLineMesh has a custom width-aware pick path, so the generic raw sphere+box precheck is not safe there.
    if (className === "GreasedLineMesh") {
        return { rawBoundingInfo: null, intersectionThreshold: 0 };
    }

    const rawBoundingInfo = mesh.rawBoundingInfo;

    return { rawBoundingInfo, intersectionThreshold: rawBoundingInfo ? GetThinInstancePickingIntersectionThreshold(className, mesh) : 0 };
}

// Returns null when the raw-bounds precheck rejects; otherwise returns the mesh-local thin-instance ray to reuse downstream.
function ThinInstanceIntersectsRawBoundingInfo(
    rayFunction: (world: Matrix, enableDistantPicking: boolean) => Ray,
    mesh: AbstractMesh,
    world: Matrix,
    rawBoundingInfo: BoundingInfo,
    intersectionThreshold: number
): Nullable<Ray> {
    const ray = rayFunction(world, mesh.enableDistantPicking);

    if (!ray.intersectsSphere(rawBoundingInfo.boundingSphere, intersectionThreshold) || !ray.intersectsBox(rawBoundingInfo.boundingBox, intersectionThreshold)) {
        return null;
    }

    return ray;
}

interface IThinInstanceSpherePrefilter {
    rox: number;
    roy: number;
    roz: number;
    rdx: number;
    rdy: number;
    rdz: number;
    rawCx: number;
    rawCy: number;
    rawCz: number;
    rawRadiusSq: number;
}

const _ThinInstanceSpherePrefilterPool: IThinInstanceSpherePrefilter[] = [];

function AcquireThinInstanceSpherePrefilter(
    useFastPath: boolean,
    mesh: AbstractMesh,
    world: Matrix,
    rayFunction: (world: Matrix, enableDistantPicking: boolean) => Ray,
    rawBoundingInfo: Nullable<BoundingInfo>,
    intersectionThreshold: number
): Nullable<IThinInstanceSpherePrefilter> {
    if (!useFastPath || !rawBoundingInfo || mesh.enableDistantPicking) {
        return null;
    }
    const worldM = world.m;
    if (worldM[3] !== 0 || worldM[7] !== 0 || worldM[11] !== 0 || worldM[15] !== 1 || Math.abs(world.determinant()) <= 1e-12) {
        return null;
    }
    const meshLocalRay = rayFunction(world, false);
    const dir = meshLocalRay.direction;
    const dirLenSq = dir.x * dir.x + dir.y * dir.y + dir.z * dir.z;
    if (dirLenSq <= 1e-12) {
        return null;
    }

    const invDirLen = 1 / Math.sqrt(dirLenSq);
    const rawSphere = rawBoundingInfo.boundingSphere;
    const rawRadius = rawSphere.radius + intersectionThreshold;
    const state = _ThinInstanceSpherePrefilterPool.pop() || {
        rox: 0,
        roy: 0,
        roz: 0,
        rdx: 0,
        rdy: 0,
        rdz: 0,
        rawCx: 0,
        rawCy: 0,
        rawCz: 0,
        rawRadiusSq: 0,
    };
    state.rox = meshLocalRay.origin.x;
    state.roy = meshLocalRay.origin.y;
    state.roz = meshLocalRay.origin.z;
    state.rdx = dir.x * invDirLen;
    state.rdy = dir.y * invDirLen;
    state.rdz = dir.z * invDirLen;
    state.rawCx = rawSphere.center.x;
    state.rawCy = rawSphere.center.y;
    state.rawCz = rawSphere.center.z;
    state.rawRadiusSq = rawRadius * rawRadius;
    return state;
}

const _ThinInstanceBlockShift = 4;
const _ThinInstanceBlockSize = 1 << _ThinInstanceBlockShift;
const _ThinInstanceBlockCacheMinCount = 64;

// Conservative mesh-local bounding-sphere rejection uses ||L||_2^2 <= ||L||_F^2 to bound the image of rawBoundingInfo.boundingSphere
// under any 3x3 linear transform (rotation, non-uniform or negative scale, and shear) without a 4x4 multiply or matrix inverse.
// Synchronizes compact 16-byte/instance spheres `(cx, cy, cz, radiusSq)` and 16-instance block spheres `(bcx, bcy, bcz, blockRadiusSq)`
// in a single fused pass over dirty blocks with zero per-instance Math.sqrt calls. Returns false when consecutive rendered frames are
// bulk-streaming >50% of the instance buffer so callers bypass cache writes until the stream settles.
function SyncThinInstancePickingSpheres(
    storage: Mesh["_thinInstanceDataStorage"],
    thinMatrixData: Float32Array,
    instancesCount: number,
    prefilter: IThinInstanceSpherePrefilter,
    frameId: number
): boolean {
    const dataBuffer = storage.matrixBuffer?.getBuffer() ?? null;
    const bufferVersion = dataBuffer ? dataBuffer._updateVersion : -1;
    const rawCx = prefilter.rawCx;
    const rawCy = prefilter.rawCy;
    const rawCz = prefilter.rawCz;
    const rawRadiusSq = prefilter.rawRadiusSq;
    const numBlocks = (instancesCount + (_ThinInstanceBlockSize - 1)) >> _ThinInstanceBlockShift;
    const neededSphereFloats = instancesCount << 2;
    const neededBlockFloats = numBlocks << 2;

    let sphereData = storage.pickingSphereData;
    let blockData = storage.pickingBlockData;
    const fullRebuild =
        !sphereData ||
        sphereData.length < neededSphereFloats ||
        !blockData ||
        blockData.length < neededBlockFloats ||
        storage.pickingMatrixRef !== thinMatrixData ||
        storage.pickingDataBufferRef !== dataBuffer ||
        storage.pickingRawCx !== rawCx ||
        storage.pickingRawCy !== rawCy ||
        storage.pickingRawCz !== rawCz ||
        storage.pickingRawRadiusSq !== rawRadiusSq;

    if (
        !fullRebuild &&
        storage.pickingMatrixVersion === storage.pickingMutationVersion &&
        storage.pickingBufferVersion === bufferVersion &&
        storage.pickingCacheCount === instancesCount
    ) {
        return true;
    }

    if (
        frameId === storage.pickingLastFullDirtyFrameId &&
        storage.pickingMutationVersion === storage.pickingBypassMatrixVersion &&
        bufferVersion === storage.pickingBypassBufferVersion
    ) {
        return false;
    }

    let dirtyStart = instancesCount;
    let dirtyEnd = 0;
    let dirtyBlockStart = numBlocks;
    let dirtyBlockEnd = 0;

    if (fullRebuild) {
        dirtyBlockStart = 0;
        dirtyBlockEnd = numBlocks;
    } else {
        if (storage.pickingMatrixVersion !== storage.pickingMutationVersion) {
            if (storage.pickingDirtyStart < dirtyStart) {
                dirtyStart = storage.pickingDirtyStart;
            }
            if (storage.pickingDirtyEnd > dirtyEnd) {
                dirtyEnd = storage.pickingDirtyEnd;
            }
        }
        if (dataBuffer && storage.pickingBufferVersion !== bufferVersion) {
            if (dataBuffer._dirtyOwnerId === storage.pickingOwnerId && storage.pickingBufferVersion === dataBuffer._dirtyBaseVersion) {
                if (dataBuffer._dirtyByteEnd > dataBuffer._dirtyByteStart) {
                    const bufStart = dataBuffer._dirtyByteStart >> 6;
                    const bufEnd = (dataBuffer._dirtyByteEnd + 63) >> 6;
                    if (bufStart < dirtyStart) {
                        dirtyStart = bufStart;
                    }
                    if (bufEnd > dirtyEnd) {
                        dirtyEnd = bufEnd;
                    }
                }
            } else {
                dirtyBlockStart = 0;
                dirtyBlockEnd = numBlocks;
            }
        }
        const prevCount = storage.pickingCacheCount;
        if (instancesCount > prevCount) {
            if (prevCount < dirtyStart) {
                dirtyStart = prevCount;
            }
            if (instancesCount > dirtyEnd) {
                dirtyEnd = instancesCount;
            }
        } else if (instancesCount < prevCount && instancesCount > 0) {
            const tailBlock = (instancesCount - 1) >> _ThinInstanceBlockShift;
            dirtyBlockStart = tailBlock;
            dirtyBlockEnd = tailBlock + 1;
        }
        if (dirtyStart < 0) {
            dirtyStart = 0;
        }
        if (dirtyEnd > instancesCount) {
            dirtyEnd = instancesCount;
        }
        if (dirtyStart < dirtyEnd) {
            const b0 = dirtyStart >> _ThinInstanceBlockShift;
            const b1 = ((dirtyEnd - 1) >> _ThinInstanceBlockShift) + 1;
            if (b0 < dirtyBlockStart) {
                dirtyBlockStart = b0;
            }
            if (b1 > dirtyBlockEnd) {
                dirtyBlockEnd = b1;
            }
        }
    }

    if (dirtyBlockEnd > numBlocks) {
        dirtyBlockEnd = numBlocks;
    }

    const dirtyBlocks = dirtyBlockEnd > dirtyBlockStart ? dirtyBlockEnd - dirtyBlockStart : 0;
    const isBulkDirty = dirtyBlocks > numBlocks >> 1;
    const hasNewUpdate = storage.pickingMutationVersion !== storage.pickingBypassMatrixVersion || bufferVersion !== storage.pickingBypassBufferVersion;
    if (
        isBulkDirty &&
        hasNewUpdate &&
        storage.pickingLastFullDirtyFrameId >= 0 &&
        frameId > storage.pickingLastFullDirtyFrameId &&
        frameId - storage.pickingLastFullDirtyFrameId <= 2
    ) {
        storage.pickingLastFullDirtyFrameId = frameId;
        storage.pickingBypassMatrixVersion = storage.pickingMutationVersion;
        storage.pickingBypassBufferVersion = bufferVersion;
        return false;
    }

    if (!sphereData || sphereData.length < neededSphereFloats) {
        const capInstances = Math.max(instancesCount, sphereData ? sphereData.length >> 1 : instancesCount);
        sphereData = storage.pickingSphereData = new Float32Array(capInstances << 2);
    }
    if (!blockData || blockData.length < neededBlockFloats) {
        const capBlocks = Math.max(numBlocks, blockData ? blockData.length >> 1 : numBlocks);
        blockData = storage.pickingBlockData = new Float32Array(capBlocks << 2);
    }

    const rawRadiusSqScaled = rawRadiusSq * 1.0001;
    for (let b = dirtyBlockStart; b < dirtyBlockEnd; b++) {
        const blockStart = b << _ThinInstanceBlockShift;
        let blockEnd = blockStart + _ThinInstanceBlockSize;
        if (blockEnd > instancesCount) {
            blockEnd = instancesCount;
        }
        const bOff = b << 2;
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let minZ = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let maxZ = Number.NEGATIVE_INFINITY;
        let maxRr = 0;
        let hasFallback = false;
        for (let i = blockStart; i < blockEnd; i++) {
            const mOff = i << 4;
            const sOff = i << 2;
            if (thinMatrixData[mOff + 3] !== 0 || thinMatrixData[mOff + 7] !== 0 || thinMatrixData[mOff + 11] !== 0 || thinMatrixData[mOff + 15] !== 1) {
                sphereData[sOff] = 0;
                sphereData[sOff + 1] = 0;
                sphereData[sOff + 2] = 0;
                sphereData[sOff + 3] = -1;
                hasFallback = true;
                continue;
            }
            const m0 = thinMatrixData[mOff];
            const m1 = thinMatrixData[mOff + 1];
            const m2 = thinMatrixData[mOff + 2];
            const m4 = thinMatrixData[mOff + 4];
            const m5 = thinMatrixData[mOff + 5];
            const m6 = thinMatrixData[mOff + 6];
            const m8 = thinMatrixData[mOff + 8];
            const m9 = thinMatrixData[mOff + 9];
            const m10 = thinMatrixData[mOff + 10];
            const cx = rawCx * m0 + rawCy * m4 + rawCz * m8 + thinMatrixData[mOff + 12];
            const cy = rawCx * m1 + rawCy * m5 + rawCz * m9 + thinMatrixData[mOff + 13];
            const cz = rawCx * m2 + rawCy * m6 + rawCz * m10 + thinMatrixData[mOff + 14];
            const frobSq = m0 * m0 + m1 * m1 + m2 * m2 + m4 * m4 + m5 * m5 + m6 * m6 + m8 * m8 + m9 * m9 + m10 * m10;
            const delta = (Math.abs(cx) + Math.abs(cy) + Math.abs(cz)) * 1e-6 + 1e-4;
            const rrBound = (frobSq * rawRadiusSqScaled + 1e-6) * 1.0003 + 5001 * delta * delta;
            if (rrBound - rrBound === 0) {
                sphereData[sOff] = cx;
                sphereData[sOff + 1] = cy;
                sphereData[sOff + 2] = cz;
                sphereData[sOff + 3] = rrBound;
                if (cx < minX) {
                    minX = cx;
                }
                if (cx > maxX) {
                    maxX = cx;
                }
                if (cy < minY) {
                    minY = cy;
                }
                if (cy > maxY) {
                    maxY = cy;
                }
                if (cz < minZ) {
                    minZ = cz;
                }
                if (cz > maxZ) {
                    maxZ = cz;
                }
                if (rrBound > maxRr) {
                    maxRr = rrBound;
                }
            } else {
                sphereData[sOff] = 0;
                sphereData[sOff + 1] = 0;
                sphereData[sOff + 2] = 0;
                sphereData[sOff + 3] = -1;
                hasFallback = true;
            }
        }
        if (hasFallback) {
            blockData[bOff] = 0;
            blockData[bOff + 1] = 0;
            blockData[bOff + 2] = 0;
            blockData[bOff + 3] = -1;
            continue;
        }
        const bcx = Math.fround(0.5 * (minX + maxX));
        const bcy = Math.fround(0.5 * (minY + maxY));
        const bcz = Math.fround(0.5 * (minZ + maxZ));
        const hx = Math.max(bcx - minX, maxX - bcx);
        const hy = Math.max(bcy - minY, maxY - bcy);
        const hz = Math.max(bcz - minZ, maxZ - bcz);
        const blockR = (Math.sqrt(hx * hx + hy * hy + hz * hz) + Math.sqrt(maxRr)) * 1.0002 + (Math.abs(bcx) + Math.abs(bcy) + Math.abs(bcz)) * 1e-6 + 1e-3;
        const blockRr = blockR * blockR;
        if (blockRr - blockRr === 0) {
            blockData[bOff] = bcx;
            blockData[bOff + 1] = bcy;
            blockData[bOff + 2] = bcz;
            blockData[bOff + 3] = blockRr;
        } else {
            blockData[bOff] = 0;
            blockData[bOff + 1] = 0;
            blockData[bOff + 2] = 0;
            blockData[bOff + 3] = -1;
        }
    }

    storage.pickingMatrixRef = thinMatrixData;
    storage.pickingDataBufferRef = dataBuffer;
    storage.pickingMatrixVersion = storage.pickingMutationVersion;
    storage.pickingBufferVersion = bufferVersion;
    storage.pickingCacheCount = instancesCount;
    storage.pickingDirtyStart = 0x7fffffff;
    storage.pickingDirtyEnd = 0;
    storage.pickingRawCx = rawCx;
    storage.pickingRawCy = rawCy;
    storage.pickingRawCz = rawCz;
    storage.pickingRawRadiusSq = rawRadiusSq;
    storage.pickingLastFullDirtyFrameId = isBulkDirty ? frameId : -1;
    storage.pickingBypassMatrixVersion = -1;
    storage.pickingBypassBufferVersion = -1;
    if (dataBuffer && (dataBuffer._dirtyOwnerId === 0 || dataBuffer._dirtyOwnerId === storage.pickingOwnerId)) {
        dataBuffer._dirtyOwnerId = storage.pickingOwnerId;
        dataBuffer._dirtyBaseVersion = bufferVersion;
        dataBuffer._dirtyByteStart = 0x7fffffff;
        dataBuffer._dirtyByteEnd = 0;
    }
    return true;
}

function PickThinInstances(
    scene: Scene,
    mesh: AbstractMesh,
    world: Matrix,
    rayFunction: (world: Matrix, enableDistantPicking: boolean) => Ray,
    picker: typeof InternalPickForMesh,
    useFastPath: boolean,
    pickingInfo: Nullable<PickingInfo>,
    pickingInfos: Nullable<PickingInfo[]>,
    predicate?: MeshPredicate,
    fastCheck?: boolean,
    onlyBoundingInfo?: boolean,
    trianglePredicate?: TrianglePickingPredicate
): Nullable<PickingInfo> {
    const { rawBoundingInfo: thinInstanceRawBoundingInfo, intersectionThreshold: thinInstanceIntersectionThreshold } = GetThinInstanceRawBoundingInfo(mesh);
    const thinStorage = (mesh as Mesh)._thinInstanceDataStorage;
    const thinMatrixData = thinStorage.matrixData;
    if (!thinMatrixData) {
        return pickingInfo;
    }

    const spherePrefilter = AcquireThinInstanceSpherePrefilter(useFastPath, mesh, world, rayFunction, thinInstanceRawBoundingInfo, thinInstanceIntersectionThreshold);
    try {
        const thinMatrix = TmpVectors.Matrix[0];
        const combinedWorld = TmpVectors.Matrix[1];
        const instancesCount = Math.min((mesh as Mesh).thinInstanceCount, thinMatrixData.length >> 4);
        if (
            spherePrefilter &&
            instancesCount >= _ThinInstanceBlockCacheMinCount &&
            SyncThinInstancePickingSpheres(thinStorage, thinMatrixData, instancesCount, spherePrefilter, scene.getFrameId())
        ) {
            const sphereData = thinStorage.pickingSphereData!;
            const blockData = thinStorage.pickingBlockData!;
            const numBlocks = (instancesCount + (_ThinInstanceBlockSize - 1)) >> _ThinInstanceBlockShift;
            const rox = spherePrefilter.rox;
            const roy = spherePrefilter.roy;
            const roz = spherePrefilter.roz;
            const rdx = spherePrefilter.rdx;
            const rdy = spherePrefilter.rdy;
            const rdz = spherePrefilter.rdz;
            for (let b = 0; b < numBlocks; b++) {
                const bOff = b << 2;
                const brSq = blockData[bOff + 3];
                if (brSq >= 0) {
                    const bvx = blockData[bOff] - rox;
                    const bvy = blockData[bOff + 1] - roy;
                    const bvz = blockData[bOff + 2] - roz;
                    const bDot = bvx * rdx + bvy * rdy + bvz * rdz;
                    let bDistSq: number;
                    if (bDot <= 0) {
                        bDistSq = bvx * bvx + bvy * bvy + bvz * bvz;
                    } else {
                        const bpx = bvx - bDot * rdx;
                        const bpy = bvy - bDot * rdy;
                        const bpz = bvz - bDot * rdz;
                        bDistSq = bpx * bpx + bpy * bpy + bpz * bpz;
                    }
                    if (bDistSq > brSq) {
                        continue;
                    }
                }
                const blockStart = b << _ThinInstanceBlockShift;
                let blockEnd = blockStart + _ThinInstanceBlockSize;
                if (blockEnd > instancesCount) {
                    blockEnd = instancesCount;
                }
                for (let index = blockStart; index < blockEnd; index++) {
                    const sOff = index << 2;
                    const srSq = sphereData[sOff + 3];
                    if (srSq >= 0) {
                        const vx = sphereData[sOff] - rox;
                        const vy = sphereData[sOff + 1] - roy;
                        const vz = sphereData[sOff + 2] - roz;
                        const dot = vx * rdx + vy * rdy + vz * rdz;
                        let distSq: number;
                        if (dot <= 0) {
                            distSq = vx * vx + vy * vy + vz * vz;
                        } else {
                            const px = vx - dot * rdx;
                            const py = vy - dot * rdy;
                            const pz = vz - dot * rdz;
                            distSq = px * px + py * py + pz * pz;
                        }
                        if (distSq > srSq) {
                            continue;
                        }
                    }
                    if (predicate && !predicate(mesh, index)) {
                        continue;
                    }
                    Matrix.FromArrayToRef(thinMatrixData, index << 4, thinMatrix);
                    thinMatrix.multiplyToRef(world, combinedWorld);
                    const thinInstanceRay =
                        useFastPath && thinInstanceRawBoundingInfo
                            ? ThinInstanceIntersectsRawBoundingInfo(rayFunction, mesh, combinedWorld, thinInstanceRawBoundingInfo, thinInstanceIntersectionThreshold)
                            : null;

                    if (useFastPath && thinInstanceRawBoundingInfo && !thinInstanceRay) {
                        continue;
                    }

                    const candidateResult: Nullable<PickingInfo> =
                        useFastPath && thinInstanceRay
                            ? InternalPickForMeshWithRay(pickingInfo, mesh, combinedWorld, thinInstanceRay, fastCheck, onlyBoundingInfo, trianglePredicate, true)
                            : picker(pickingInfo, rayFunction, mesh, combinedWorld, fastCheck, onlyBoundingInfo, trianglePredicate, true);

                    if (candidateResult) {
                        candidateResult.thinInstanceIndex = index;
                        if (pickingInfos) {
                            pickingInfos.push(candidateResult);
                        } else {
                            pickingInfo = candidateResult;
                            if (fastCheck) {
                                return pickingInfo;
                            }
                        }
                    }
                }
            }
        } else if (spherePrefilter) {
            const rox = spherePrefilter.rox;
            const roy = spherePrefilter.roy;
            const roz = spherePrefilter.roz;
            const rdx = spherePrefilter.rdx;
            const rdy = spherePrefilter.rdy;
            const rdz = spherePrefilter.rdz;
            const rawCx = spherePrefilter.rawCx;
            const rawCy = spherePrefilter.rawCy;
            const rawCz = spherePrefilter.rawCz;
            const rawRadiusSqScaled = spherePrefilter.rawRadiusSq * 1.0001;
            for (let index = 0; index < instancesCount; index++) {
                const matrixOffset = index << 4;
                if (
                    thinMatrixData[matrixOffset + 3] === 0 &&
                    thinMatrixData[matrixOffset + 7] === 0 &&
                    thinMatrixData[matrixOffset + 11] === 0 &&
                    thinMatrixData[matrixOffset + 15] === 1
                ) {
                    const m0 = thinMatrixData[matrixOffset];
                    const m1 = thinMatrixData[matrixOffset + 1];
                    const m2 = thinMatrixData[matrixOffset + 2];
                    const m4 = thinMatrixData[matrixOffset + 4];
                    const m5 = thinMatrixData[matrixOffset + 5];
                    const m6 = thinMatrixData[matrixOffset + 6];
                    const m8 = thinMatrixData[matrixOffset + 8];
                    const m9 = thinMatrixData[matrixOffset + 9];
                    const m10 = thinMatrixData[matrixOffset + 10];
                    const vx = rawCx * m0 + rawCy * m4 + rawCz * m8 + thinMatrixData[matrixOffset + 12] - rox;
                    const vy = rawCx * m1 + rawCy * m5 + rawCz * m9 + thinMatrixData[matrixOffset + 13] - roy;
                    const vz = rawCx * m2 + rawCy * m6 + rawCz * m10 + thinMatrixData[matrixOffset + 14] - roz;
                    const frobSq = m0 * m0 + m1 * m1 + m2 * m2 + m4 * m4 + m5 * m5 + m6 * m6 + m8 * m8 + m9 * m9 + m10 * m10;
                    const rrBound = frobSq * rawRadiusSqScaled + 1e-6;
                    const dot = vx * rdx + vy * rdy + vz * rdz;
                    let distSq: number;
                    if (dot <= 0) {
                        distSq = vx * vx + vy * vy + vz * vz;
                    } else {
                        const px = vx - dot * rdx;
                        const py = vy - dot * rdy;
                        const pz = vz - dot * rdz;
                        distSq = px * px + py * py + pz * pz;
                    }
                    if (distSq > rrBound) {
                        continue;
                    }
                }
                if (predicate && !predicate(mesh, index)) {
                    continue;
                }
                Matrix.FromArrayToRef(thinMatrixData, matrixOffset, thinMatrix);
                thinMatrix.multiplyToRef(world, combinedWorld);
                const thinInstanceRay =
                    useFastPath && thinInstanceRawBoundingInfo
                        ? ThinInstanceIntersectsRawBoundingInfo(rayFunction, mesh, combinedWorld, thinInstanceRawBoundingInfo, thinInstanceIntersectionThreshold)
                        : null;

                if (useFastPath && thinInstanceRawBoundingInfo && !thinInstanceRay) {
                    continue;
                }

                const candidateResult: Nullable<PickingInfo> =
                    useFastPath && thinInstanceRay
                        ? InternalPickForMeshWithRay(pickingInfo, mesh, combinedWorld, thinInstanceRay, fastCheck, onlyBoundingInfo, trianglePredicate, true)
                        : picker(pickingInfo, rayFunction, mesh, combinedWorld, fastCheck, onlyBoundingInfo, trianglePredicate, true);

                if (candidateResult) {
                    candidateResult.thinInstanceIndex = index;
                    if (pickingInfos) {
                        pickingInfos.push(candidateResult);
                    } else {
                        pickingInfo = candidateResult;
                        if (fastCheck) {
                            return pickingInfo;
                        }
                    }
                }
            }
        } else {
            for (let index = 0; index < instancesCount; index++) {
                if (predicate && !predicate(mesh, index)) {
                    continue;
                }
                Matrix.FromArrayToRef(thinMatrixData, index << 4, thinMatrix);
                thinMatrix.multiplyToRef(world, combinedWorld);
                const thinInstanceRay =
                    useFastPath && thinInstanceRawBoundingInfo
                        ? ThinInstanceIntersectsRawBoundingInfo(rayFunction, mesh, combinedWorld, thinInstanceRawBoundingInfo, thinInstanceIntersectionThreshold)
                        : null;

                if (useFastPath && thinInstanceRawBoundingInfo && !thinInstanceRay) {
                    continue;
                }

                const candidateResult: Nullable<PickingInfo> =
                    useFastPath && thinInstanceRay
                        ? InternalPickForMeshWithRay(pickingInfo, mesh, combinedWorld, thinInstanceRay, fastCheck, onlyBoundingInfo, trianglePredicate, true)
                        : picker(pickingInfo, rayFunction, mesh, combinedWorld, fastCheck, onlyBoundingInfo, trianglePredicate, true);

                if (candidateResult) {
                    candidateResult.thinInstanceIndex = index;
                    if (pickingInfos) {
                        pickingInfos.push(candidateResult);
                    } else {
                        pickingInfo = candidateResult;
                        if (fastCheck) {
                            return pickingInfo;
                        }
                    }
                }
            }
        }
    } finally {
        if (spherePrefilter) {
            _ThinInstanceSpherePrefilterPool.push(spherePrefilter);
        }
    }

    return pickingInfo;
}

function InternalPick(
    scene: Scene,
    rayFunction: (world: Matrix, enableDistantPicking: boolean) => Ray,
    predicate?: MeshPredicate,
    fastCheck?: boolean,
    onlyBoundingInfo?: boolean,
    trianglePredicate?: TrianglePickingPredicate,
    camera?: Nullable<Camera>
): PickingInfo {
    let pickingInfo: Nullable<PickingInfo> = null;

    const scenePickingCamera = scene.cameraToUseForPointers || scene.activeCamera;
    const currentCamera = camera || scenePickingCamera;
    const computeWorldMatrixForCamera =
        currentCamera !== scenePickingCamera || !!(scene.activeCameras && scene.activeCameras.length > 1 && scene.cameraToUseForPointers !== scene.activeCamera);
    const picker = PickingCustomization.internalPickerForMesh || InternalPickForMesh;
    const useFastPath = picker === InternalPickForMesh;

    for (let meshIndex = 0; meshIndex < scene.meshes.length; meshIndex++) {
        const mesh = scene.meshes[meshIndex];

        if (predicate) {
            if (!predicate(mesh, -1)) {
                continue;
            }
        } else if (!mesh.isEnabled() || !mesh.isVisible || !mesh.isPickable) {
            continue;
        }

        const forceCompute = computeWorldMatrixForCamera && mesh.isWorldMatrixCameraDependent();
        const world = mesh.computeWorldMatrix(forceCompute, currentCamera);

        if (mesh.hasThinInstances && (mesh as Mesh).thinInstanceEnablePicking) {
            // first check if the ray intersects the whole bounding box/sphere of the mesh
            const result = picker(pickingInfo, rayFunction, mesh, world, true, true, trianglePredicate);
            if (result) {
                if (onlyBoundingInfo) {
                    // the user only asked for a bounding info check so we can return
                    return result;
                }
                pickingInfo = PickThinInstances(scene, mesh, world, rayFunction, picker, useFastPath, pickingInfo, null, predicate, fastCheck, onlyBoundingInfo, trianglePredicate);
                if (fastCheck && pickingInfo) {
                    return pickingInfo;
                }
            }
        } else {
            const result = picker(pickingInfo, rayFunction, mesh, world, fastCheck, onlyBoundingInfo, trianglePredicate);

            if (result) {
                pickingInfo = result;

                if (fastCheck) {
                    return pickingInfo;
                }
            }
        }
    }

    return pickingInfo || new PickingInfo();
}

function InternalMultiPick(
    scene: Scene,
    rayFunction: (world: Matrix, enableDistantPicking: boolean) => Ray,
    predicate?: MeshPredicate,
    trianglePredicate?: TrianglePickingPredicate
): Nullable<PickingInfo[]> {
    if (!PickingInfo) {
        return null;
    }
    const pickingInfos: PickingInfo[] = [];
    const computeWorldMatrixForCamera = !!(scene.activeCameras && scene.activeCameras.length > 1 && scene.cameraToUseForPointers !== scene.activeCamera);
    const currentCamera = scene.cameraToUseForPointers || scene.activeCamera;
    const picker = PickingCustomization.internalPickerForMesh || InternalPickForMesh;
    const useFastPath = picker === InternalPickForMesh;

    for (let meshIndex = 0; meshIndex < scene.meshes.length; meshIndex++) {
        const mesh = scene.meshes[meshIndex];

        if (predicate) {
            if (!predicate(mesh, -1)) {
                continue;
            }
        } else if (!mesh.isEnabled() || !mesh.isVisible || !mesh.isPickable) {
            continue;
        }

        const forceCompute = computeWorldMatrixForCamera && mesh.isWorldMatrixCameraDependent();
        const world = mesh.computeWorldMatrix(forceCompute, currentCamera);

        if (mesh.hasThinInstances && (mesh as Mesh).thinInstanceEnablePicking) {
            const result = picker(null, rayFunction, mesh, world, true, true, trianglePredicate);
            if (result) {
                PickThinInstances(scene, mesh, world, rayFunction, picker, useFastPath, null, pickingInfos, predicate, false, false, trianglePredicate);
            }
        } else {
            const result = picker(null, rayFunction, mesh, world, false, false, trianglePredicate);

            if (result) {
                pickingInfos.push(result);
            }
        }
    }

    return pickingInfos;
}

/** Launch a ray to try to pick a mesh in the scene using only bounding information of the main mesh (not using submeshes)
 * @param scene defines the scene to use for the picking
 * @param x position on screen
 * @param y position on screen
 * @param predicate Predicate function used to determine eligible meshes. Can be set to null. In this case, a mesh must be enabled, visible and with isPickable set to true. thinInstanceIndex is -1 when the mesh is non-instanced
 * @param fastCheck defines if the first intersection will be used (and not the closest)
 * @param camera to use for computing the picking ray. Can be set to null. In this case, the scene.activeCamera will be used
 * @returns a PickingInfo (Please note that some info will not be set like distance, bv, bu and everything that cannot be capture by only using bounding infos)
 */
export function PickWithBoundingInfo(scene: Scene, x: number, y: number, predicate?: MeshPredicate, fastCheck?: boolean, camera?: Nullable<Camera>): Nullable<PickingInfo> {
    if (!PickingInfo) {
        return null;
    }
    const result = InternalPick(
        scene,
        (world) => {
            if (!scene._tempPickingRay) {
                scene._tempPickingRay = Ray.Zero();
            }

            CreatePickingRayToRef(scene, x, y, world, scene._tempPickingRay, camera || null);
            return scene._tempPickingRay;
        },
        predicate,
        fastCheck,
        true
    );
    if (result) {
        result.ray = CreatePickingRay(scene, x, y, null, camera || null);
    }
    return result;
}

/** Launch a ray to try to pick a mesh in the scene
 * @param scene defines the scene to use for the picking
 * @param x position on screen
 * @param y position on screen
 * @param predicate Predicate function used to determine eligible meshes. Can be set to null. In this case, a mesh must be enabled, visible and with isPickable set to true. thinInstanceIndex is -1 when the mesh is non-instanced
 * @param fastCheck defines if the first intersection will be used (and not the closest)
 * @param camera to use for the picking ray and camera-dependent mesh transforms. When omitted, the scene's default cameras are used
 * @param trianglePredicate defines an optional predicate used to select faces when a mesh intersection is detected
 * @param _enableDistantPicking defines if picking should handle large values for mesh position/scaling (false by default)
 * @returns a PickingInfo
 */
export function Pick(
    scene: Scene,
    x: number,
    y: number,
    predicate?: MeshPredicate,
    fastCheck?: boolean,
    camera?: Nullable<Camera>,
    trianglePredicate?: TrianglePickingPredicate,
    _enableDistantPicking = false
): PickingInfo {
    const result = InternalPick(
        scene,
        (world, enableDistantPicking) => {
            if (!scene._tempPickingRay) {
                scene._tempPickingRay = Ray.Zero();
            }

            CreatePickingRayToRef(scene, x, y, world, scene._tempPickingRay, camera || null, false, enableDistantPicking);
            return scene._tempPickingRay;
        },
        predicate,
        fastCheck,
        false,
        trianglePredicate,
        camera
    );
    if (result) {
        result.ray = CreatePickingRay(scene, x, y, null, camera || null);
    }
    return result;
}

/**
 * Use the given ray to pick a mesh in the scene. A mesh triangle can be picked both from its front and back sides,
 * irrespective of orientation.
 * @param scene defines the scene to use for the picking
 * @param ray The ray to use to pick meshes
 * @param predicate Predicate function used to determine eligible meshes. Can be set to null. In this case, a mesh must have isPickable set to true. thinInstanceIndex is -1 when the mesh is non-instanced
 * @param fastCheck defines if the first intersection will be used (and not the closest)
 * @param trianglePredicate defines an optional predicate used to select faces when a mesh intersection is detected
 * @returns a PickingInfo
 */
export function PickWithRay(scene: Scene, ray: Ray, predicate?: MeshPredicate, fastCheck?: boolean, trianglePredicate?: TrianglePickingPredicate): Nullable<PickingInfo> {
    const result = InternalPick(
        scene,
        (world) => {
            if (!scene._pickWithRayInverseMatrix) {
                scene._pickWithRayInverseMatrix = Matrix.Identity();
            }
            world.invertToRef(scene._pickWithRayInverseMatrix);

            if (!scene._cachedRayForTransform) {
                scene._cachedRayForTransform = Ray.Zero();
            }

            Ray.TransformToRef(ray, scene._pickWithRayInverseMatrix, scene._cachedRayForTransform);
            return scene._cachedRayForTransform;
        },
        predicate,
        fastCheck,
        false,
        trianglePredicate
    );
    if (result) {
        result.ray = ray;
    }
    return result;
}

/**
 * Launch a ray to try to pick a mesh in the scene. A mesh triangle can be picked both from its front and back sides,
 * irrespective of orientation.
 * @param scene defines the scene to use for the picking
 * @param x X position on screen
 * @param y Y position on screen
 * @param predicate Predicate function used to determine eligible meshes and instances. Can be set to null. In this case, a mesh must be enabled, visible and with isPickable set to true. thinInstanceIndex is -1 when the mesh is non-instanced
 * @param camera camera to use for computing the picking ray. Can be set to null. In this case, the scene.activeCamera will be used
 * @param trianglePredicate defines an optional predicate used to select faces when a mesh intersection is detected
 * @returns an array of PickingInfo
 */
export function MultiPick(scene: Scene, x: number, y: number, predicate?: MeshPredicate, camera?: Camera, trianglePredicate?: TrianglePickingPredicate): Nullable<PickingInfo[]> {
    return InternalMultiPick(scene, (world) => CreatePickingRay(scene, x, y, world, camera || null), predicate, trianglePredicate);
}

/**
 * Launch a ray to try to pick a mesh in the scene
 * @param scene defines the scene to use for the picking
 * @param ray Ray to use
 * @param predicate Predicate function used to determine eligible meshes and instances. Can be set to null. In this case, a mesh must be enabled, visible and with isPickable set to true. thinInstanceIndex is -1 when the mesh is non-instanced
 * @param trianglePredicate defines an optional predicate used to select faces when a mesh intersection is detected
 * @returns an array of PickingInfo
 */
export function MultiPickWithRay(scene: Scene, ray: Ray, predicate?: MeshPredicate, trianglePredicate?: TrianglePickingPredicate): Nullable<PickingInfo[]> {
    return InternalMultiPick(
        scene,
        (world) => {
            if (!scene._pickWithRayInverseMatrix) {
                scene._pickWithRayInverseMatrix = Matrix.Identity();
            }
            world.invertToRef(scene._pickWithRayInverseMatrix);

            if (!scene._cachedRayForTransform) {
                scene._cachedRayForTransform = Ray.Zero();
            }

            Ray.TransformToRef(ray, scene._pickWithRayInverseMatrix, scene._cachedRayForTransform);
            return scene._cachedRayForTransform;
        },
        predicate,
        trianglePredicate
    );
}

/**
 * Gets a ray in the forward direction from the camera.
 * @param camera Defines the camera to use to get the ray from
 * @param length Defines the length of the ray to create
 * @param transform Defines the transform to apply to the ray, by default the world matrix is used to create a workd space ray
 * @param origin Defines the start point of the ray which defaults to the camera position
 * @returns the forward ray
 */
export function GetForwardRay(camera: Camera, length = 100, transform?: Matrix, origin?: Vector3): Ray {
    return GetForwardRayToRef(camera, new Ray(Vector3.Zero(), Vector3.Zero(), length), length, transform, origin);
}

/**
 * Gets a ray in the forward direction from the camera.
 * @param camera Defines the camera to use to get the ray from
 * @param refRay the ray to (re)use when setting the values
 * @param length Defines the length of the ray to create
 * @param transform Defines the transform to apply to the ray, by default the world matrx is used to create a workd space ray
 * @param origin Defines the start point of the ray which defaults to the camera position
 * @returns the forward ray
 */
export function GetForwardRayToRef(camera: Camera, refRay: Ray, length = 100, transform?: Matrix, origin?: Vector3): Ray {
    if (!transform) {
        transform = camera.getWorldMatrix();
    }
    refRay.length = length;

    if (origin) {
        refRay.origin.copyFrom(origin);
    } else {
        refRay.origin.copyFrom(camera.position);
    }
    const forward = TmpVectors.Vector3[2];
    forward.set(0, 0, camera._scene.useRightHandedSystem ? -1 : 1);
    const worldForward = TmpVectors.Vector3[3];
    Vector3.TransformNormalToRef(forward, transform, worldForward);
    Vector3.NormalizeToRef(worldForward, refRay.direction);

    return refRay;
}

/**
 * Initialize the minimal interdependecies between the Ray and Scene and Camera
 * @param sceneClass defines the scene prototype to use
 * @param cameraClass defines the camera prototype to use
 */
export function AddRayExtensions(sceneClass: typeof Scene, cameraClass: typeof Camera): void {
    if (cameraClass) {
        cameraClass.prototype.getForwardRay = function (length = 100, transform?: Matrix, origin?: Vector3): Ray {
            return GetForwardRayToRef(this, new Ray(Vector3.Zero(), Vector3.Zero(), length), length, transform, origin);
        };

        cameraClass.prototype.getForwardRayToRef = function (refRay: Ray, length = 100, transform?: Matrix, origin?: Vector3): Ray {
            return GetForwardRayToRef(this, refRay, length, transform, origin);
        };
    }

    if (!sceneClass) {
        return;
    }

    _ImportHelper._IsPickingAvailable = true;

    sceneClass.prototype.createPickingRay = function (x: number, y: number, world: Nullable<Matrix>, camera: Nullable<Camera>, cameraViewSpace = false): Ray {
        return CreatePickingRay(this, x, y, world, camera, cameraViewSpace);
    };
}
