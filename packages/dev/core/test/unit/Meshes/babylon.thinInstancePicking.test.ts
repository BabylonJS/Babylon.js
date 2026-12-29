import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { Matrix, Quaternion, Vector3 } from "core/Maths/math.vector";
import { Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { PickingCustomization, Ray } from "core/Culling/ray";
import { VertexBuffer } from "core/Buffers/buffer";
import { BakedVertexAnimationManager } from "core/BakedVertexAnimation/bakedVertexAnimationManager";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Texture } from "core/Materials/Textures/texture";
import "core/Materials/standardMaterial";
import "core/Meshes/thinInstanceMesh";

describe("ThinInstance picking", () => {
    let engine: NullEngine;
    let scene: Scene;
    let box: Mesh;

    /**
     * Creates thin instances of `box` at (0,0,0), (5,0,0) and (10,0,0).
     */
    function createThinInstancesOnXAxis() {
        const m0 = Matrix.Translation(0, 0, 0);
        const m1 = Matrix.Translation(5, 0, 0);
        const m2 = Matrix.Translation(10, 0, 0);

        box.thinInstanceAdd(m0, false);
        box.thinInstanceAdd(m1, false);
        box.thinInstanceAdd(m2, true);
        box.thinInstanceEnablePicking = true;
    }

    function createThinInstancesAroundAggregateRayGap() {
        box.thinInstanceAdd(Matrix.Translation(0, 0, 0), false);
        box.thinInstanceAdd(Matrix.Translation(10, 0, 0), true);
        box.thinInstanceEnablePicking = true;
    }

    function setSingleBoneInfluence(mesh: Mesh) {
        const vertexCount = mesh.getTotalVertices();
        const matricesIndices = new Float32Array(vertexCount * 4);
        const matricesWeights = new Float32Array(vertexCount * 4);

        for (let index = 0; index < vertexCount; ++index) {
            matricesWeights[index * 4] = 1;
        }

        mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, matricesIndices);
        mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, matricesWeights);
        mesh.numBoneInfluencers = 1;
    }

    function createBakedVertexAnimationTexture() {
        const textureData = new Float32Array(64);

        Matrix.Identity().copyToArray(textureData, 0);
        Matrix.Identity().copyToArray(textureData, 16);
        Matrix.Translation(0, 10, 0).copyToArray(textureData, 32);
        Matrix.Identity().copyToArray(textureData, 48);

        return RawTexture.CreateRGBATexture(textureData, 8, 2, scene, false, false, Texture.NEAREST_NEAREST, Constants.TEXTURETYPE_FLOAT);
    }

    function createBakedVertexAnimationManager(mesh: Mesh) {
        setSingleBoneInfluence(mesh);

        const manager = new BakedVertexAnimationManager(scene);
        manager.texture = createBakedVertexAnimationTexture();
        mesh.bakedVertexAnimationManager = manager;

        return manager;
    }

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        // NullEngine reports no instancedArrays support by default; thinInstanceAdd requires it.
        engine.getCaps().instancedArrays = true;
        scene = new Scene(engine);
        box = MeshBuilder.CreateBox("box", { size: 1 }, scene);
    });

    afterEach(() => {
        PickingCustomization.internalPickerForMesh = undefined;
        scene.dispose();
        engine.dispose();
    });

    describe("refreshBoundingInfo", () => {
        it("does not apply baked vertex animation unless requested", () => {
            const manager = createBakedVertexAnimationManager(box);

            box.thinInstanceAdd(Matrix.Identity(), true);
            box.thinInstanceSetBuffer("bakedVertexAnimationSettingsInstanced", new Float32Array([0, 1, 0, 30]), 4);

            manager.time = 1 / 30;
            box.thinInstanceRefreshBoundingInfo(true);
            expect(box.getBoundingInfo().minimum.y).toBeCloseTo(-0.5);
            expect(box.getBoundingInfo().maximum.y).toBeCloseTo(0.5);
        });

        it("updates bounds from instanced baked vertex animation settings", () => {
            const manager = createBakedVertexAnimationManager(box);

            box.thinInstanceAdd(Matrix.Identity(), true);
            box.thinInstanceSetBuffer("bakedVertexAnimationSettingsInstanced", new Float32Array([0, 1, 0, 30]), 4);

            manager.time = 0;
            box.thinInstanceRefreshBoundingInfo(true, false, false, true);
            expect(box.getBoundingInfo().minimum.y).toBeCloseTo(-0.5);
            expect(box.getBoundingInfo().maximum.y).toBeCloseTo(0.5);

            manager.time = 1 / 30;
            box.thinInstanceRefreshBoundingInfo(true, false, false, true);
            expect(box.getBoundingInfo().minimum.y).toBeCloseTo(9.5);
            expect(box.getBoundingInfo().maximum.y).toBeCloseTo(10.5);
            expect(box.rawBoundingInfo!.minimum.y).toBeCloseTo(9.5);
            expect(box.rawBoundingInfo!.maximum.y).toBeCloseTo(10.5);
        });

        it("aggregates bounds from multiple instanced baked vertex animation settings", () => {
            const manager = createBakedVertexAnimationManager(box);

            box.thinInstanceAdd(Matrix.Identity(), false);
            box.thinInstanceAdd(Matrix.Translation(20, 0, 0), true);
            box.thinInstanceSetBuffer("bakedVertexAnimationSettingsInstanced", new Float32Array([0, 1, 0, 30, 0, 1, 1, 30]), 4);

            manager.time = 0;
            box.thinInstanceRefreshBoundingInfo(true, false, false, true);

            expect(box.getBoundingInfo().minimum.x).toBeCloseTo(-0.5);
            expect(box.getBoundingInfo().maximum.x).toBeCloseTo(20.5);
            expect(box.getBoundingInfo().minimum.y).toBeCloseTo(-0.5);
            expect(box.getBoundingInfo().maximum.y).toBeCloseTo(10.5);
            expect(box.rawBoundingInfo!.minimum.x).toBeCloseTo(-0.5);
            expect(box.rawBoundingInfo!.maximum.x).toBeCloseTo(0.5);
            expect(box.rawBoundingInfo!.minimum.y).toBeCloseTo(-0.5);
            expect(box.rawBoundingInfo!.maximum.y).toBeCloseTo(10.5);
        });

        it("uses animated vertices instead of local animated AABB corners for thin-instance bounds", () => {
            const diagonalMesh = new Mesh("diagonal", scene);
            diagonalMesh.setVerticesData(VertexBuffer.PositionKind, new Float32Array([0, 0, 0, 1, 1, 0]));
            createBakedVertexAnimationManager(diagonalMesh);

            diagonalMesh.thinInstanceAdd(Matrix.RotationZ(Math.PI / 4), true);
            diagonalMesh.thinInstanceSetBuffer("bakedVertexAnimationSettingsInstanced", new Float32Array([0, 0, 0, 30]), 4);

            diagonalMesh.thinInstanceRefreshBoundingInfo(true, false, false, true);
            expect(diagonalMesh.getBoundingInfo().minimum.x).toBeCloseTo(0);
            expect(diagonalMesh.getBoundingInfo().maximum.x).toBeCloseTo(0);
            expect(diagonalMesh.getBoundingInfo().maximum.y).toBeCloseTo(Math.SQRT2);
        });
    });

    describe("pickWithRay", () => {
        it("returns the correct thinInstanceIndex for a ray hitting a specific instance", () => {
            createThinInstancesOnXAxis();

            // Ray straight down through the instance at x=5
            const ray = new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0));
            const info = scene.pickWithRay(ray);

            expect(info).toBeTruthy();
            expect(info!.hit).toBe(true);
            expect(info!.thinInstanceIndex).toBe(1);
            expect(info!.pickedMesh).toBe(box);
            expect(info!.pickedPoint!.x).toBeCloseTo(5);
            expect(info!.pickedPoint!.y).toBeCloseTo(0.5);
            expect(info!.pickedPoint!.z).toBeCloseTo(0);
        });

        it("reports a miss when the ray does not intersect any thin instance", () => {
            createThinInstancesOnXAxis();

            const ray = new Ray(new Vector3(100, 5, 0), new Vector3(0, -1, 0));
            const info = scene.pickWithRay(ray);

            // pickWithRay returns a PickingInfo with hit=false on miss.
            expect(info!.hit).toBe(false);
            expect(info!.thinInstanceIndex).toBe(-1);
        });

        it("picks the first instance along the ray when fastCheck is true", () => {
            createThinInstancesOnXAxis();

            // Horizontal ray passing through all 3 instances
            const ray = new Ray(new Vector3(-5, 0, 0), new Vector3(1, 0, 0));
            const info = scene.pickWithRay(ray, undefined, true);

            expect(info!.hit).toBe(true);
            expect(info!.thinInstanceIndex).toBe(0);
        });

        it("picks the closest instance along the ray when fastCheck is false", () => {
            createThinInstancesOnXAxis();

            const ray = new Ray(new Vector3(-5, 0, 0), new Vector3(1, 0, 0));
            const info = scene.pickWithRay(ray, undefined, false);

            expect(info!.hit).toBe(true);
            expect(info!.thinInstanceIndex).toBe(0);
            expect(info!.pickedPoint!.x).toBeCloseTo(-0.5);
        });

        it("honors the mesh world matrix on top of the thin-instance matrix", () => {
            createThinInstancesOnXAxis();

            // Lift the whole batch by y=10 via the mesh's own world matrix.
            box.position.set(0, 10, 0);
            box.computeWorldMatrix(true);

            // A ray at y=10 should hit instance 1 (at x=5, now y=10)
            const ray = new Ray(new Vector3(5, 20, 0), new Vector3(0, -1, 0));
            const info = scene.pickWithRay(ray);

            expect(info!.hit).toBe(true);
            expect(info!.thinInstanceIndex).toBe(1);
            expect(info!.pickedPoint!.y).toBeCloseTo(10.5);
        });

        it("observes in-place matrixData mutations followed by thinInstanceBufferUpdated", () => {
            createThinInstancesOnXAxis();

            // Move instance 1 from x=5 to x=2, staying within the aggregated mesh bounding box
            // so the outer (mesh-level) bounding check still succeeds.
            const matrixData = box._thinInstanceDataStorage.matrixData!;
            // Translation components are at offsets 12, 13, 14 of the 4x4 matrix stored in column-major form.
            matrixData[1 * 16 + 12] = 2;
            box.thinInstanceBufferUpdated("matrix");

            // Old position (x=5) no longer has an instance
            const oldRay = new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0));
            const oldInfo = scene.pickWithRay(oldRay);
            expect(oldInfo!.hit).toBe(false);

            // New position (x=2) is picked and reports the correct thinInstanceIndex
            const newRay = new Ray(new Vector3(2, 5, 0), new Vector3(0, -1, 0));
            const newInfo = scene.pickWithRay(newRay);
            expect(newInfo!.hit).toBe(true);
            expect(newInfo!.thinInstanceIndex).toBe(1);
            expect(newInfo!.pickedPoint!.x).toBeCloseTo(2);
        });

        it("returns a world-space normal transformed by the thin-instance matrix", () => {
            // Single thin instance rotated 90deg around Z: the local +X face ends up facing world +Y.
            const rot = Matrix.RotationZ(Math.PI / 2);
            box.thinInstanceAdd(rot, true);
            box.thinInstanceEnablePicking = true;

            const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
            const info = scene.pickWithRay(ray);

            expect(info!.hit).toBe(true);
            expect(info!.thinInstanceIndex).toBe(0);

            const normal = info!.getNormal(true, true);
            expect(normal).toBeTruthy();
            // Local face normal of the picked top side is (+1,0,0) in rotated-box-local space (it was +X pre-rotation).
            // RotationZ(+π/2) maps (1,0,0) -> (0,1,0). Ray direction is (0,-1,0); Dot=-1 so no flip.
            expect(normal!.x).toBeCloseTo(0);
            expect(normal!.y).toBeCloseTo(1);
            expect(normal!.z).toBeCloseTo(0);
        });

        it.each([
            ["a rotation", new Vector3(1, 1, 1), Matrix.Identity()],
            ["a uniform scaling", new Vector3(3, 3, 3), Matrix.Identity()],
            ["a non-uniform scaling", new Vector3(4, 1, 0.5), Matrix.Identity()],
            ["a mirrored non-uniform scaling", new Vector3(4, -1, 0.5), Matrix.Identity()],
            ["a shear", new Vector3(4, 1, 0.5), Matrix.Scaling(1, 2, 3)],
        ])("returns a world-space normal orthogonal to the picked face of a thin instance with %s", (_name, scaling, parent) => {
            // The faces are not aligned with the axes of the scaling
            box.bakeTransformIntoVertices(Matrix.RotationYawPitchRoll(0.5, 0.6, 0.7));
            const transform = Matrix.Compose(scaling, Quaternion.FromEulerAngles(0.2, 0.3, 0.4), Vector3.Zero()).multiply(parent);
            box.thinInstanceAdd(transform, true);
            box.thinInstanceEnablePicking = true;

            const info = scene.pickWithRay(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)))!;
            expect(info.thinInstanceIndex).toBe(0);
            // The normals of the box point outwards, also when they are not turned towards the ray
            info.ray = null;

            const positions = box.getVerticesData(VertexBuffer.PositionKind)!;
            const indices = box.getIndices()!;
            const [p0, p1, p2] = [0, 1, 2].map((i) => Vector3.TransformCoordinates(Vector3.FromArray(positions, indices[info.faceId * 3 + i] * 3), transform));
            for (const useVerticesNormals of [true, false]) {
                const normal = info.getNormal(true, useVerticesNormals)!;
                expect(normal.length()).toBeCloseTo(1);
                expect(Vector3.Dot(normal, p1.subtract(p0))).toBeCloseTo(0, 5);
                expect(Vector3.Dot(normal, p2.subtract(p0))).toBeCloseTo(0, 5);
                expect(normal.y).toBeGreaterThan(0);
            }
        });

        it("picks thin instances with mirrored non-uniform transforms", () => {
            const transform = Matrix.Compose(new Vector3(-2, 0.5, 1.5), Quaternion.FromEulerAngles(0, 0, Math.PI / 4), new Vector3(3, 1, 0));
            box.thinInstanceAdd(transform, true);
            box.thinInstanceEnablePicking = true;

            const ray = new Ray(new Vector3(3, 5, 0), new Vector3(0, -1, 0));
            const info = scene.pickWithRay(ray);

            expect(info!.hit).toBe(true);
            expect(info!.thinInstanceIndex).toBe(0);
            expect(info!.pickedMesh).toBe(box);
        });

        it("preserves thin-instance picking when rawBoundingInfo is missing", () => {
            box.thinInstanceAdd(Matrix.Translation(5, 0, 0), false);
            box.thinInstanceAdd(Matrix.Translation(10, 0, 0), true);
            box.thinInstanceEnablePicking = true;

            expect(box.getBoundingInfo().boundingBox.minimum.x).toBeCloseTo(4.5);
            box.rawBoundingInfo = null;

            const ray = new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0));
            const info = scene.pickWithRay(ray);

            expect(info!.hit).toBe(true);
            expect(info!.thinInstanceIndex).toBe(0);
            expect(info!.pickedMesh).toBe(box);
        });

        it("uses the line intersectionThreshold for thin-instance raw-bounds checks", () => {
            const line = MeshBuilder.CreateLines(
                "line",
                {
                    points: [new Vector3(0, -1, 0), new Vector3(0, 1, 0)],
                },
                scene
            );
            line.intersectionThreshold = 0.1;
            line.thinInstanceAdd(Matrix.Translation(5, 0, 0), true);
            line.thinInstanceEnablePicking = true;

            const ray = new Ray(new Vector3(5.05, 2, 0), new Vector3(0, -1, 0));
            const info = scene.pickWithRay(ray);

            expect(info!.hit).toBe(true);
            expect(info!.thinInstanceIndex).toBe(0);
            expect(info!.pickedMesh).toBe(line);
        });

        it("rejects thin instances with raw bounds before triangle intersection", () => {
            createThinInstancesAroundAggregateRayGap();

            const ray = new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0));
            let trianglePredicateCalled = false;
            const info = scene.pickWithRay(ray, undefined, false, () => {
                trianglePredicateCalled = true;
                return true;
            });

            expect(info!.hit).toBe(false);
            expect(trianglePredicateCalled).toBe(false);
        });

        it("does not raw-bounds reject thin instances before a custom picker", () => {
            createThinInstancesAroundAggregateRayGap();

            let thinInstancePickerCalls = 0;
            PickingCustomization.internalPickerForMesh = (_pickingInfo, _rayFunction, mesh, _world, _fastCheck, onlyBoundingInfo) => {
                if (onlyBoundingInfo) {
                    const result = new PickingInfo();
                    result.hit = true;
                    result.pickedMesh = mesh;
                    return result;
                }

                thinInstancePickerCalls++;
                return null!;
            };

            const ray = new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0));
            const info = scene.pickWithRay(ray);

            expect(info!.hit).toBe(false);
            expect(thinInstancePickerCalls).toBe(2);
        });
    });

    describe("multiPickWithRay", () => {
        it("returns one PickingInfo per intersected thin instance", () => {
            createThinInstancesOnXAxis();

            const ray = new Ray(new Vector3(-5, 0, 0), new Vector3(1, 0, 0));
            const infos = scene.multiPickWithRay(ray);

            expect(infos).toBeTruthy();
            expect(infos!.length).toBe(3);
            const indices = infos!.map((i) => i.thinInstanceIndex).sort((a, b) => a - b);
            expect(indices).toEqual([0, 1, 2]);
        });

        it("skips instances rejected by the predicate", () => {
            createThinInstancesOnXAxis();

            const ray = new Ray(new Vector3(-5, 0, 0), new Vector3(1, 0, 0));
            const infos = scene.multiPickWithRay(ray, (_m, instanceIndex) => instanceIndex !== 1);

            expect(infos).toBeTruthy();
            const indices = infos!.map((i) => i.thinInstanceIndex).sort((a, b) => a - b);
            // Predicate also runs for the mesh-level pick (instanceIndex = -1), which is accepted.
            // For the thin-instance loop, index 1 is skipped.
            expect(indices).toEqual([0, 2]);
        });

        it("observes in-place matrixData mutations", () => {
            createThinInstancesOnXAxis();

            const matrixData = box._thinInstanceDataStorage.matrixData!;
            // Move instance 2 from x=10 to x=-20 (out of the ray path)
            matrixData[2 * 16 + 12] = -20;
            box.thinInstanceBufferUpdated("matrix");

            // Ray from x=-5 going +x will hit only instances 0 and 1 (and miss relocated 2)
            const ray = new Ray(new Vector3(-5, 0, 0), new Vector3(1, 0, 0));
            const infos = scene.multiPickWithRay(ray);

            expect(infos).toBeTruthy();
            const indices = infos!.map((i) => i.thinInstanceIndex).sort((a, b) => a - b);
            expect(indices).toEqual([0, 1]);
        });

        it("rejects thin instances with raw bounds before triangle intersection", () => {
            createThinInstancesAroundAggregateRayGap();

            const ray = new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0));
            let trianglePredicateCalled = false;
            const infos = scene.multiPickWithRay(ray, undefined, () => {
                trianglePredicateCalled = true;
                return true;
            });

            expect(infos).toEqual([]);
            expect(trianglePredicateCalled).toBe(false);
        });

        it("does not raw-bounds reject thin instances before a custom picker", () => {
            createThinInstancesAroundAggregateRayGap();

            let thinInstancePickerCalls = 0;
            PickingCustomization.internalPickerForMesh = (_pickingInfo, _rayFunction, mesh, _world, _fastCheck, onlyBoundingInfo) => {
                if (onlyBoundingInfo) {
                    const result = new PickingInfo();
                    result.hit = true;
                    result.pickedMesh = mesh;
                    return result;
                }

                thinInstancePickerCalls++;
                return null!;
            };

            const ray = new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0));
            const infos = scene.multiPickWithRay(ray);

            expect(infos).toEqual([]);
            expect(thinInstancePickerCalls).toBe(2);
        });

        it("prefilters distant affine thin instances in mesh-local space without inverting every instance world matrix", () => {
            // 20x25 = 500 thin instances spaced 4 units apart under a rotated/scaled/translated parent mesh
            box.position.set(3, -2, 7);
            box.rotation.set(0.25, -0.4, 0.15);
            box.scaling.set(1.5, -1.25, 0.8);
            const count = 500;
            const buf = new Float32Array(count * 16);
            let targetWorldCenter = Vector3.Zero();
            const targetIdx = 317;
            box.computeWorldMatrix(true);
            for (let i = 0; i < count; i++) {
                const gx = (i % 20) * 4;
                const gz = Math.floor(i / 20) * 4;
                // Include non-uniform / negative scale and a mild shear on targetIdx
                const m = Matrix.Scaling(i % 2 === 0 ? 0.8 : -0.9, 1.1, 0.7)
                    .multiply(Matrix.RotationYawPitchRoll(i * 0.1, i * 0.05, 0))
                    .multiply(Matrix.Translation(gx, (i % 3) * 2, gz));
                if (i === targetIdx) {
                    m.setRowFromFloats(1, 0.25, 1.1, -0.15, 0);
                }
                m.copyToArray(buf, i * 16);
                if (i === targetIdx) {
                    const combined = m.multiply(box.getWorldMatrix());
                    targetWorldCenter = Vector3.TransformCoordinates(Vector3.Zero(), combined);
                }
            }
            box.thinInstanceSetBuffer("matrix", buf, 16, false);
            box.thinInstanceRefreshBoundingInfo(true);
            box.thinInstanceEnablePicking = true;

            const rayOrigin = targetWorldCenter.add(new Vector3(0.1, 25, -0.05));
            const rayDir = targetWorldCenter.subtract(rayOrigin).normalize();
            const hitRay = new Ray(rayOrigin, rayDir, 100);

            const invertSpy = vi.spyOn(Matrix.prototype, "invertToRef");
            try {
                const hit = scene.pickWithRay(hitRay);
                expect(hit?.hit).toBe(true);
                expect(hit?.thinInstanceIndex).toBe(targetIdx);
                // Without the mesh-local sphere prefilter, invertToRef is called 501+ times per pick;
                // with the prefilter, only the mesh world matrix + the ~1-3 candidate instances near the ray are inverted.
                expect(invertSpy.mock.calls.length).toBeLessThan(15);

                invertSpy.mockClear();
                const multiHits = scene.multiPickWithRay(hitRay);
                expect(multiHits?.map((h) => h.thinInstanceIndex)).toContain(targetIdx);
                expect(invertSpy.mock.calls.length).toBeLessThan(15);
            } finally {
                invertSpy.mockRestore();
            }
        });

        it("falls back to full matrix picking for non-affine thin-instance matrices and grazing scaled LinesMesh instances", () => {
            // Non-affine homogeneous w != 1 matrix (uniform 2x effective homogeneous scale via m[15] = 0.5)
            const nonAffine = Matrix.Translation(4, 0, 0);
            nonAffine.setRowFromFloats(3, 4, 0, 0, 0.5);
            box.thinInstanceAdd(Matrix.Translation(0, 0, 0), false);
            box.thinInstanceAdd(nonAffine, true);
            box.thinInstanceEnablePicking = true;

            const nonAffineRay = new Ray(new Vector3(8, 5, 0), new Vector3(0, -1, 0));
            const nonAffineHit = scene.pickWithRay(nonAffineRay);
            expect(nonAffineHit?.hit).toBe(true);
            expect(nonAffineHit?.thinInstanceIndex).toBe(1);

            const line = MeshBuilder.CreateLines(
                "scaledLine",
                {
                    points: [new Vector3(0, -1, 0), new Vector3(0, 1, 0)],
                },
                scene
            );
            line.position.set(2, 1, -3);
            line.rotation.set(0.1, -0.2, 0.05);
            line.intersectionThreshold = 0.25;
            line.computeWorldMatrix(true);
            const lineInst = Matrix.Scaling(2, 1.5, 2).multiply(Matrix.Translation(6, 0, 0));
            line.thinInstanceAdd(Matrix.Translation(-6, 0, 0), false);
            line.thinInstanceAdd(lineInst, true);
            line.thinInstanceEnablePicking = true;

            // At instance-local (0.11, 1.0, z), distance to rawSphere.center (0,0,0) is sqrt(1.0121) > rawSphere.radius (1.0),
            // while distance to segment endpoint (0, 1, 0) is 0.11 < intersectionThreshold (0.25), exercising the threshold term in the prefilter.
            const combined = lineInst.multiply(line.getWorldMatrix());
            const grazingOrigin = Vector3.TransformCoordinates(new Vector3(0.11, 1.0, 5), combined);
            const grazingTarget = Vector3.TransformCoordinates(new Vector3(0.11, 1.0, -5), combined);
            const grazingRay = new Ray(grazingOrigin, grazingTarget.subtract(grazingOrigin).normalize(), 50);
            const lineHit = scene.pickWithRay(grazingRay);
            expect(lineHit?.hit).toBe(true);
            expect(lineHit?.pickedMesh).toBe(line);
            expect(lineHit?.thinInstanceIndex).toBe(1);
        });

        it("reuses picking arrays on same-size replacement and releases them on shrink or removal", () => {
            const matrices = new Float32Array(64 * 16);
            for (let i = 0; i < 64; i++) {
                Matrix.Translation(i * 2, 0, 0).copyToArray(matrices, i * 16);
            }
            const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
            box.thinInstanceEnablePicking = true;
            box.thinInstanceSetBuffer("matrix", matrices);
            expect(scene.pickWithRay(ray)?.thinInstanceIndex).toBe(0);
            const storage = box._thinInstanceDataStorage;
            const spheres = storage.pickingSphereData;
            const blocks = storage.pickingBlockData;
            const replacement = matrices.slice();
            Matrix.Translation(2, 0, 0).copyToArray(replacement, 0);
            Matrix.Identity().copyToArray(replacement, 16);
            box.thinInstanceSetBuffer("matrix", replacement);
            expect(storage.pickingMatrixRef).toBeNull();
            expect(storage.pickingDataBufferRef).toBeNull();
            expect(scene.pickWithRay(ray)?.thinInstanceIndex).toBe(1);
            expect(storage.pickingSphereData).toBe(spheres);
            expect(storage.pickingBlockData).toBe(blocks);

            const expectReleased = () => {
                expect(storage.pickingMatrixRef).toBeNull();
                expect(storage.pickingDataBufferRef).toBeNull();
                expect(storage.pickingSphereData).toBeNull();
                expect(storage.pickingBlockData).toBeNull();
            };
            box.thinInstanceSetBuffer("matrix", matrices.slice(0, 8 * 16));
            expectReleased();
            expect(scene.pickWithRay(ray)?.thinInstanceIndex).toBe(0);

            box.thinInstanceSetBuffer("matrix", matrices);
            expect(scene.pickWithRay(ray)?.thinInstanceIndex).toBe(0);
            expect(storage.pickingSphereData).not.toBeNull();
            box.thinInstanceSetBuffer("matrix", null);
            expectReleased();
        });

        it("skips distant 16-instance blocks and predicate calls and stays synchronized across partial and direct buffer updates", () => {
            const count = 512;
            const buf = new Float32Array(count * 16);
            // Arrange 32 spatially separated 16-instance clusters along X (cluster c centered near x = c * 30)
            for (let i = 0; i < count; i++) {
                const cluster = i >> 4;
                const local = i & 15;
                const x = cluster * 30 + (local % 4) * 2;
                const z = Math.floor(local / 4) * 2;
                Matrix.Translation(x, 0, z).copyToArray(buf, i * 16);
            }
            // Stack instance 291 behind instance 290 along -Y at (18 * 30 + 4, -3, 0) so predicate rejection can fall through
            const cluster18X = 18 * 30 + 4;
            Matrix.Translation(cluster18X, 0, 0).copyToArray(buf, 290 * 16);
            Matrix.Translation(cluster18X, -3, 0).copyToArray(buf, 291 * 16);

            box.thinInstanceSetBuffer("matrix", buf, 16, false);
            box.thinInstanceEnablePicking = true;

            const ray = new Ray(new Vector3(cluster18X, 10, 0), new Vector3(0, -1, 0), 100);
            let predicateCalls = 0;
            const hit = scene.pickWithRay(ray, (_m, idx) => {
                predicateCalls++;
                return idx !== 290;
            });
            expect(hit?.hit).toBe(true);
            expect(hit?.thinInstanceIndex).toBe(291);
            // Mesh-level (-1) + only the hit candidate spheres in cluster 18, not all 512 instances
            expect(predicateCalls).toBeLessThan(20);

            // 1) thinInstanceSetMatrixAt(..., false) without GPU upload must still update CPU picking spheres
            box.thinInstanceSetMatrixAt(290, Matrix.Translation(cluster18X + 9, 0, 0), false);
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 9, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(290);

            // 2) In-place Float32Array slice mutation uploaded directly via engine.updateDynamicVertexBuffer
            Matrix.Translation(cluster18X + 12, 0, 0).copyToArray(buf, 290 * 16);
            const gpuBuffer = box.getVertexBuffer("world0")!.getBuffer()!;
            engine.updateDynamicVertexBuffer(gpuBuffer, buf.subarray(290 * 16, 291 * 16), 290 * 64);
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 9, 10, 0), new Vector3(0, -1, 0), 100))?.hit).toBe(false);
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 12, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(290);

            // 3) thinInstancePartialBufferUpdate on a single slot
            const singlePatch = new Float32Array(16);
            Matrix.Translation(cluster18X + 15, 0, 0).copyToArray(singlePatch, 0);
            buf.set(singlePatch, 290 * 16);
            box.thinInstancePartialBufferUpdate("matrix", singlePatch, 290 * 16);
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 12, 10, 0), new Vector3(0, -1, 0), 100))?.hit).toBe(false);
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 15, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(290);

            // 4) Non-affine instance inside a >= 64 block falls back cleanly without false rejection
            const nonAffine = Matrix.Translation(cluster18X + 9, 0, 0);
            nonAffine.setRowFromFloats(3, cluster18X + 9, 0, 0, 0.5);
            box.thinInstanceSetMatrixAt(99, nonAffine, true);
            expect(scene.pickWithRay(new Ray(new Vector3((cluster18X + 9) * 2, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(99);

            // 5) Shrinking and regrowing thinInstanceCount respects active bounds
            box.thinInstanceCount = 80;
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 15, 10, 0), new Vector3(0, -1, 0), 100))?.hit).toBe(false);
            box.thinInstanceCount = count;
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 15, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(290);

            // 6) Consecutive rendered-frame bulk updates bypass redundant cache writes during active streaming, then re-sync on the first steady frame
            new FreeCamera("cam", Vector3.Zero(), scene);
            const advanceFrame = () => {
                box.setEnabled(false);
                scene.render();
                box.setEnabled(true);
            };
            advanceFrame();
            Matrix.Translation(cluster18X + 18, 0, 0).copyToArray(buf, 290 * 16);
            box.thinInstanceBufferUpdated("matrix");
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 18, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(290);

            advanceFrame();
            Matrix.Translation(cluster18X + 21, 0, 0).copyToArray(buf, 290 * 16);
            box.thinInstanceBufferUpdated("matrix");
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 21, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(290);
            // Cache stayed bypassed during consecutive bulk-churn frames
            expect(box._thinInstanceDataStorage.pickingMatrixVersion).not.toBe(box._thinInstanceDataStorage.pickingMutationVersion);

            // Bulk CPU-only animation must not rebuild the sphere cache every other frame.
            expect(gpuBuffer._dynamicUploadMirror).toBeUndefined();
            const uploadVersion = gpuBuffer._updateVersion;
            for (const delta of [18, 21, 18, 21]) {
                advanceFrame();
                for (let i = 0; i < count; i++) {
                    box.thinInstanceSetMatrixAt(i, i === 290 ? Matrix.Translation(cluster18X + delta, 0, 0) : Matrix.FromArray(buf, i * 16), false);
                }
                expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + delta, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(290);
                expect(box._thinInstanceDataStorage.pickingMatrixVersion).not.toBe(box._thinInstanceDataStorage.pickingMutationVersion);
                expect(gpuBuffer._updateVersion).toBe(uploadVersion);
            }

            // Next steady rendered frame with no matrix write re-synchronizes the 2-level cache
            advanceFrame();
            expect(scene.pickWithRay(new Ray(new Vector3(cluster18X + 21, 10, 0), new Vector3(0, -1, 0), 100))?.thinInstanceIndex).toBe(290);
            expect(box._thinInstanceDataStorage.pickingMatrixVersion).toBe(box._thinInstanceDataStorage.pickingMutationVersion);
        });
    });
});
