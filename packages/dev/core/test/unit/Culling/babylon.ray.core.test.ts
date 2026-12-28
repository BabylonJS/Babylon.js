import { CreatePickingRayInCameraSpaceToRef, CreatePickingRayToRef, MultiPickWithRay, Pick, PickWithRay, PickingCustomization, Ray } from "core/Culling/ray.core";
import { FreeCamera } from "core/Cameras/freeCamera";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { Matrix, Vector3 } from "core/Maths/math.vector.pure";
import { Viewport } from "core/Maths/math.viewport";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Mesh } from "core/Meshes/mesh";
import { VertexData } from "core/Meshes/mesh.vertexData";
import { Scene } from "core/scene";
import { describe, expect, it, vi } from "vitest";

describe("Ray.intersectionSegment", () => {
    const segmentAt = (x: number, z = 0): [Vector3, Vector3] => [new Vector3(x, -1, z), new Vector3(x, 1, z)];

    it("respects the ray length", () => {
        const ray = new Ray(Vector3.Zero(), Vector3.Right(), 10);

        expect(ray.intersectionSegment(...segmentAt(5), 0.1)).toBe(5);
        expect(ray.intersectionSegment(...segmentAt(10), 0.1)).toBe(10);
        expect(ray.intersectionSegment(...segmentAt(20), 0.1)).toBe(-1);

        ray.length = 100;
        expect(ray.intersectionSegment(...segmentAt(20), 0.1)).toBe(20);

        const unboundedRay = new Ray(Vector3.Zero(), Vector3.Right());
        expect(unboundedRay.intersectionSegment(...segmentAt(20), 0.1)).toBe(20);
    });

    it("scales the ray extent with non-unit directions", () => {
        const shortDirectionRay = new Ray(Vector3.Zero(), Vector3.Right().scale(0.5), 10);
        expect(shortDirectionRay.intersectionSegment(...segmentAt(5), 0.1)).toBe(5);
        expect(shortDirectionRay.intersectionSegment(...segmentAt(10), 0.1)).toBe(-1);

        const longDirectionRay = new Ray(Vector3.Zero(), Vector3.Right().scale(2), 10);
        expect(longDirectionRay.intersectionSegment(...segmentAt(20), 0.1)).toBe(20);
        expect(longDirectionRay.intersectionSegment(...segmentAt(21), 0.1)).toBe(-1);
    });

    it("accepts collinear and near-parallel segments in either endpoint order", () => {
        const ray = new Ray(Vector3.Zero(), Vector3.Right(), 10);

        // collinear segment that overlaps the ray
        for (const [a, b] of [
            [new Vector3(20, 0, 0), new Vector3(5, 0, 0)],
            [new Vector3(5, 0, 0), new Vector3(20, 0, 0)],
        ]) {
            const distance = ray.intersectionSegment(a, b, 0.1);
            expect(distance).toBeGreaterThanOrEqual(5);
            expect(distance).toBeLessThanOrEqual(10);
        }

        // near-parallel segment whose infinite line crosses the ray line past the ray end (x = 15)
        for (const [a, b] of [
            [new Vector3(5, 0.05, 0), new Vector3(25, -0.05, 0)],
            [new Vector3(25, -0.05, 0), new Vector3(5, 0.05, 0)],
        ]) {
            expect(ray.intersectionSegment(a, b, 0.1)).toBeCloseTo(10, 3);
        }
    });

    it("handles short rays", () => {
        const ray = new Ray(Vector3.Zero(), Vector3.Right(), 0.01);

        expect(ray.intersectionSegment(new Vector3(0.005, -0.001, 0), new Vector3(0.005, 0.001, 0), 0.0001)).toBeCloseTo(0.005, 8);
        expect(ray.intersectionSegment(new Vector3(0.02, -0.001, 0), new Vector3(0.02, 0.001, 0), 0.0001)).toBe(-1);
    });

    it("keeps the projection of the ray end on short collinear segments in either endpoint order", () => {
        const ray = new Ray(Vector3.Zero(), Vector3.Right(), 10);
        const delta = 2 ** -15;

        for (const [a, b] of [
            [new Vector3(10 + delta, 0, 0), new Vector3(10 - delta, 0, 0)],
            [new Vector3(10 - delta, 0, 0), new Vector3(10 + delta, 0, 0)],
        ]) {
            const distance = ray.intersectionSegment(a, b, 1e-6);
            expect(distance).toBeGreaterThanOrEqual(10 - delta);
            expect(distance).toBeLessThanOrEqual(10);
        }
    });

    it("accepts near-parallel short segments that straddle the ray end in either endpoint order", () => {
        // the infinite lines cross past the ray end, at 10 + delta / 2
        const ray = new Ray(Vector3.Zero(), Vector3.Right(), 10);
        const delta = 2 ** -15;
        for (const [a, b] of [
            [new Vector3(10 - delta, -1.5e-4 * delta, 0), new Vector3(10 + delta, 0.5e-4 * delta, 0)],
            [new Vector3(10 + delta, 0.5e-4 * delta, 0), new Vector3(10 - delta, -1.5e-4 * delta, 0)],
        ]) {
            expect(ray.intersectionSegment(a, b, 1e-6)).toBeCloseTo(10, 6);
        }

        // on a short ray the clamped tc numerator (tMax * discriminant) is also below 1e-8
        const shortRay = new Ray(Vector3.Zero(), Vector3.Right(), 0.01);
        for (const [a, b] of [
            [new Vector3(0.0099, -1.5e-8, 0), new Vector3(0.0101, 0.5e-8, 0)],
            [new Vector3(0.0101, 0.5e-8, 0), new Vector3(0.0099, -1.5e-8, 0)],
        ]) {
            expect(shortRay.intersectionSegment(a, b, 1e-6)).toBeCloseTo(0.01, 8);
        }
    });

    it("handles zero-length segments at the ray end", () => {
        const ray = new Ray(Vector3.Zero(), Vector3.Right(), 10);
        const pointAt = (x: number, y = 0): [Vector3, Vector3] => [new Vector3(x, y, 0), new Vector3(x, y, 0)];

        expect(ray.intersectionSegment(...pointAt(10), 1e-6)).toBe(10);
        // past the ray end but within the threshold
        expect(ray.intersectionSegment(...pointAt(10 + 1e-7), 1e-6)).toBeCloseTo(10, 6);
        expect(ray.intersectionSegment(...pointAt(10.001), 1e-6)).toBe(-1);
        expect(ray.intersectionSegment(...pointAt(10, 0.001), 1e-6)).toBe(-1);
    });

    it("rejects segments behind the ray and applies the threshold", () => {
        const ray = new Ray(Vector3.Zero(), Vector3.Right(), 10);

        expect(ray.intersectionSegment(...segmentAt(-5), 0.1)).toBe(-1);
        expect(ray.intersectionSegment(...segmentAt(5), 0)).toBe(-1);
        expect(ray.intersectionSegment(...segmentAt(5, 0.05), 0.01)).toBe(-1);
        expect(ray.intersectionSegment(...segmentAt(5, 0.05), 0.1)).toBeCloseTo(Math.sqrt(5 * 5 + 0.05 * 0.05));
    });
});

describe("Picking allocation and override contracts", () => {
    it("computes picking rays for sub-viewports without allocating temporary Viewport or Identity Matrix objects", () => {
        const engine = new NullEngine({ renderWidth: 800, renderHeight: 600, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine.setHardwareScalingLevel(0.5);
        const scene = new Scene(engine);
        const camera = new FreeCamera("cam", new Vector3(0, 2, -10), scene);
        camera.setTarget(Vector3.Zero());
        camera.viewport = new Viewport(0.15, 0.2, 0.6, 0.5);
        camera.computeWorldMatrix(true);
        camera.getViewMatrix(true);
        camera.getProjectionMatrix(true);

        const globalVp = camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
        const expectedWorldRay = Ray.Zero();
        const levelInv = 1 / engine.getHardwareScalingLevel();
        expectedWorldRay.update(
            250 * levelInv - globalVp.x,
            180 * levelInv - (engine.getRenderHeight() - globalVp.y - globalVp.height),
            globalVp.width,
            globalVp.height,
            Matrix.IdentityReadOnly,
            camera.getViewMatrix(),
            camera.getProjectionMatrix(),
            false,
            engine
        );

        const expectedCamSpaceRay = Ray.Zero();
        expectedCamSpaceRay.update(
            250 * levelInv - globalVp.x,
            180 * levelInv - (engine.getRenderHeight() - globalVp.y - globalVp.height),
            globalVp.width,
            globalVp.height,
            Matrix.IdentityReadOnly,
            Matrix.IdentityReadOnly,
            camera.getProjectionMatrix(),
            false,
            engine
        );

        const toGlobalSpy = vi.spyOn(Viewport.prototype, "toGlobal");
        const identitySpy = vi.spyOn(Matrix, "Identity");
        try {
            const worldRay = Ray.Zero();
            CreatePickingRayToRef(scene, 250, 180, null, worldRay, camera);
            expect(worldRay.origin.asArray()).toEqual(expectedWorldRay.origin.asArray());
            expect(worldRay.direction.asArray()).toEqual(expectedWorldRay.direction.asArray());

            const camSpaceRay = Ray.Zero();
            CreatePickingRayInCameraSpaceToRef(scene, 250, 180, camSpaceRay, camera);
            expect(camSpaceRay.origin.asArray()).toEqual(expectedCamSpaceRay.origin.asArray());
            expect(camSpaceRay.direction.asArray()).toEqual(expectedCamSpaceRay.direction.asArray());

            const pickResult = Pick(scene, 250, 180, undefined, false, camera);
            expect(pickResult.hit).toBe(false);
            expect(pickResult.ray).not.toBeNull();
            expect(pickResult.ray!.origin.asArray()).toEqual(expectedWorldRay.origin.asArray());

            expect(toGlobalSpy).not.toHaveBeenCalled();
            expect(identitySpy).not.toHaveBeenCalled();
        } finally {
            toGlobalSpy.mockRestore();
            identitySpy.mockRestore();
            scene.dispose();
            engine.dispose();
        }
    });

    it("does not allocate per-mesh PickingInfo objects for standard meshes that miss bounding or triangle tests", () => {
        const engine = new NullEngine({ renderWidth: 256, renderHeight: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        const scene = new Scene(engine);
        new FreeCamera("cam", new Vector3(0, 0, -10), scene);

        // 8 boxes whose bounding volumes miss the ray entirely.
        for (let i = 0; i < 8; i++) {
            const box = CreateBox(`missBox${i}`, { size: 1 }, scene);
            box.position.set(20 + i * 3, 0, 0);
            box.computeWorldMatrix(true);
        }

        // A mesh whose AABB surrounds the origin (so bounding sphere + box hit) with two corner triangles that miss the z-axis ray.
        const hollowMesh = new Mesh("hollowBoundsMissTriangles", scene);
        hollowMesh.material = new Material("hollowMat", scene);
        const vd = new VertexData();
        vd.positions = [-2, -2, 5, -1.5, -2, 5, -2, -1.5, 5, 2, 2, 5, 1.5, 2, 5, 2, 1.5, 5];
        vd.indices = [0, 1, 2, 3, 4, 5];
        vd.applyToMesh(hollowMesh);
        hollowMesh.computeWorldMatrix(true);

        // Warm lazy PickingInfo allocations outside the measured region, then count PickingInfo prototype initializations via hit field setter.
        let pickingInfoAllocations = 0;
        const origHitDescriptor = Object.getOwnPropertyDescriptor(PickingInfo.prototype, "hit");
        Object.defineProperty(PickingInfo.prototype, "hit", {
            configurable: true,
            set(value: boolean) {
                if (value === false && !Object.prototype.hasOwnProperty.call(this, "_hit")) {
                    pickingInfoAllocations++;
                }
                Object.defineProperty(this, "_hit", { value, writable: true, configurable: true });
            },
            get() {
                return this._hit ?? false;
            },
        });

        try {
            const missRay = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);

            pickingInfoAllocations = 0;
            const multiMiss = MultiPickWithRay(scene, missRay);
            expect(multiMiss).toEqual([]);
            expect(pickingInfoAllocations).toBe(0);

            pickingInfoAllocations = 0;
            const singleMiss = PickWithRay(scene, missRay);
            expect(singleMiss?.hit).toBe(false);
            // Only the single final miss PickingInfo returned to the caller is constructed.
            expect(pickingInfoAllocations).toBe(1);
        } finally {
            if (origHitDescriptor) {
                Object.defineProperty(PickingInfo.prototype, "hit", origHitDescriptor);
            } else {
                delete (PickingInfo.prototype as any).hit;
            }
            scene.dispose();
            engine.dispose();
        }
    });

    it("preserves custom mesh.intersects overrides, subclass overrides, and PickingCustomization.internalPickerForMesh", () => {
        const engine = new NullEngine({ renderWidth: 256, renderHeight: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        const scene = new Scene(engine);
        new FreeCamera("cam", new Vector3(0, 0, -10), scene);

        const box = CreateBox("customBox", { size: 1 }, scene);
        box.position.set(100, 100, 100); // far away so standard bounds would miss
        box.computeWorldMatrix(true);

        const customHit = new PickingInfo();
        customHit.hit = true;
        customHit.distance = 4.25;
        customHit.pickedMesh = box;
        const customIntersects = vi.fn(() => customHit);
        box.intersects = customIntersects;

        const ray = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
        const picked = PickWithRay(scene, ray);
        expect(customIntersects).toHaveBeenCalledTimes(1);
        expect(picked).toBe(customHit);

        const customPickerSpy = vi.fn((_pickingInfo, rayFn, mesh, world) => {
            const localRay = rayFn(world, false);
            return mesh.intersects(localRay);
        });
        PickingCustomization.internalPickerForMesh = customPickerSpy;
        try {
            const pickedViaCustomization = PickWithRay(scene, ray);
            expect(customPickerSpy).toHaveBeenCalledTimes(1);
            expect(pickedViaCustomization).toBe(customHit);
        } finally {
            PickingCustomization.internalPickerForMesh = undefined;
            scene.dispose();
            engine.dispose();
        }
    });
});
