import { describe, expect, it, vi } from "vitest";
import "core/Meshes/thinInstanceMesh";
import { VertexBuffer } from "core/Buffers/buffer";
import { NullEngine } from "core/Engines/nullEngine";
import { BoundingInfo } from "core/Culling/boundingInfo";
import { SubMesh } from "core/Meshes/subMesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { type DeepImmutable, type FloatArray } from "core/types";
import { Matrix, Quaternion, Vector2, Vector3 } from "core/Maths/math.vector";
import { extractMinAndMax, extractMinAndMaxIndexed, extractMinAndMaxIndexedToRef, extractMinAndMaxToRef } from "core/Maths/math.functions";
import { Scene } from "core/scene";

describe("Zero-allocation bounding refreshes and affine thin-instance bounding fast path", () => {
    it("extractMinAndMaxToRef and extractMinAndMaxIndexedToRef match extractMinAndMax and extractMinAndMaxIndexed including bias and stride", () => {
        const positions = new Float32Array([1, -2, 3, 99, -4, 5, -6, 88, 7, 0, 2, 77]);
        const bias = new Vector2(0.1, 0.25);
        const expected = extractMinAndMax(positions, 0, 3, bias, 4);
        const minOut = new Vector3();
        const maxOut = new Vector3();
        extractMinAndMaxToRef(positions, 0, 3, minOut, maxOut, bias, 4);
        expect(minOut.asArray()).toEqual(expected.minimum.asArray());
        expect(maxOut.asArray()).toEqual(expected.maximum.asArray());

        const pos3 = new Float32Array([2, -3, 4, -5, 6, -1, 8, 0, 2, -9, -9, -9]);
        const indices = new Uint16Array([3, 0, 1, 2]);
        const expectedIdx = extractMinAndMaxIndexed(pos3, indices, 1, 3, bias);
        extractMinAndMaxIndexedToRef(pos3, indices, 1, 3, minOut, maxOut, bias);
        expect(minOut.asArray()).toEqual(expectedIdx.minimum.asArray());
        expect(maxOut.asArray()).toEqual(expectedIdx.maximum.asArray());
    });

    it("refreshes mesh, subMesh, and thin-instance bounding info in place without cloning Vector3s or reallocating rawBoundingInfo", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const box = MeshBuilder.CreateBox("box", { width: 2, height: 3, depth: 4, updatable: true }, scene);
            // Add a second partial subMesh to exercise both full-range and partial-range SubMesh._refreshBoundingInfo
            const totalIndices = box.getTotalIndices();
            new SubMesh(0, 0, box.getTotalVertices(), 6, totalIndices - 6, box);

            const m0 = Matrix.Compose(new Vector3(1.5, -2, 0.5), Quaternion.RotationYawPitchRoll(0.7, -0.4, 1.1), new Vector3(10, -4, 7));
            const m1 = Matrix.Compose(new Vector3(0.75, 1.25, -1.5), Quaternion.RotationYawPitchRoll(-1.2, 0.9, -0.3), new Vector3(-6, 8, -11));
            const matrices = new Float32Array(32);
            m0.copyToArray(matrices, 0);
            m1.copyToArray(matrices, 16);
            box.thinInstanceSetBuffer("matrix", matrices, 16, false);

            // Initial refresh populates rawBoundingInfo, boundingVectors, and subMesh snapshots
            box.thinInstanceRefreshBoundingInfo(true);
            const initialRawBoundingInfo = box.rawBoundingInfo;
            const initialBoundingVectors = box._thinInstanceDataStorage.boundingVectors.slice();
            expect(initialRawBoundingInfo).toBeInstanceOf(BoundingInfo);
            expect(initialBoundingVectors).toHaveLength(8);

            const basePositions = Float32Array.from(box.getVerticesData(VertexBuffer.PositionKind) as FloatArray);
            const computeExpectedAggregate = (rawMin: Vector3, rawMax: Vector3, instanceMatrices: Matrix[]) => {
                const rawBox = new BoundingInfo(rawMin, rawMax).boundingBox.vectors;
                const aggMin = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
                const aggMax = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
                for (const mat of instanceMatrices) {
                    for (const corner of rawBox) {
                        const transformed = Vector3.TransformCoordinates(corner, mat);
                        aggMin.minimizeInPlace(transformed);
                        aggMax.maximizeInPlace(transformed);
                    }
                }
                return { aggMin, aggMax };
            };

            const cloneSpy = vi.spyOn(Vector3.prototype, "clone");
            try {
                // Subsequent parent + thin-instance refreshes must reuse rawBoundingInfo, boundingVectors, and subMesh snapshots in place
                m1.setTranslationFromFloats(-12, 15, -20);
                m1.copyToArray(matrices, 16);
                box.thinInstanceRefreshBoundingInfo(true);

                // Mutate source vertex positions and force-refresh repeatedly to verify dynamic geometry updates both raw and aggregate bounds
                const scaledPositions = new Float32Array(basePositions.length);
                for (let i = 0; i < basePositions.length; i += 3) {
                    scaledPositions[i] = basePositions[i] * 3;
                    scaledPositions[i + 1] = basePositions[i + 1] * 2;
                    scaledPositions[i + 2] = basePositions[i + 2] * 0.5;
                }
                box.updateVerticesData(VertexBuffer.PositionKind, scaledPositions);
                box.thinInstanceRefreshBoundingInfo(true);

                const expectedRawMin1 = new Vector3(-3, -3, -1);
                const expectedRawMax1 = new Vector3(3, 3, 1);
                expect(box.rawBoundingInfo!.minimum.asArray()).toEqual(expectedRawMin1.asArray());
                expect(box.rawBoundingInfo!.maximum.asArray()).toEqual(expectedRawMax1.asArray());
                const expectedAgg1 = computeExpectedAggregate(expectedRawMin1, expectedRawMax1, [m0, m1]);
                expect(box.getBoundingInfo().minimum.asArray()).toEqual(expectedAgg1.aggMin.asArray());
                expect(box.getBoundingInfo().maximum.asArray()).toEqual(expectedAgg1.aggMax.asArray());

                // Second dynamic geometry mutation + forced refresh verifies reused boundingVectors never retain stale geometry
                const shiftedPositions = new Float32Array(basePositions.length);
                for (let i = 0; i < basePositions.length; i += 3) {
                    shiftedPositions[i] = basePositions[i] * 2 + 5;
                    shiftedPositions[i + 1] = basePositions[i + 1] * 4 - 2;
                    shiftedPositions[i + 2] = basePositions[i + 2] * 1.5 + 4;
                }
                box.updateVerticesData(VertexBuffer.PositionKind, shiftedPositions);
                box.thinInstanceRefreshBoundingInfo(true);

                const expectedRawMin2 = new Vector3(3, -8, 1);
                const expectedRawMax2 = new Vector3(7, 4, 7);
                expect(box.rawBoundingInfo!.minimum.asArray()).toEqual(expectedRawMin2.asArray());
                expect(box.rawBoundingInfo!.maximum.asArray()).toEqual(expectedRawMax2.asArray());
                const expectedAgg2 = computeExpectedAggregate(expectedRawMin2, expectedRawMax2, [m0, m1]);
                expect(box.getBoundingInfo().minimum.asArray()).toEqual(expectedAgg2.aggMin.asArray());
                expect(box.getBoundingInfo().maximum.asArray()).toEqual(expectedAgg2.aggMax.asArray());

                expect(cloneSpy).not.toHaveBeenCalled();
                expect(box.rawBoundingInfo).toBe(initialRawBoundingInfo);
                for (let i = 0; i < 8; i++) {
                    expect(box._thinInstanceDataStorage.boundingVectors[i]).toBe(initialBoundingVectors[i]);
                }
            } finally {
                cloneSpy.mockRestore();
            }

            // A user-assigned external rawBoundingInfo must not be mutated in place by a forced refresh
            const sharedExternalRaw = new BoundingInfo(new Vector3(-100, -200, -300), new Vector3(100, 200, 300));
            box.rawBoundingInfo = sharedExternalRaw;
            box.thinInstanceRefreshBoundingInfo(true);
            expect(sharedExternalRaw.minimum.asArray()).toEqual([-100, -200, -300]);
            expect(sharedExternalRaw.maximum.asArray()).toEqual([100, 200, 300]);
            expect(box.rawBoundingInfo).not.toBe(sharedExternalRaw);
            expect(box.rawBoundingInfo!.minimum.asArray()).toEqual([3, -8, 1]);
            expect(box.rawBoundingInfo!.maximum.asArray()).toEqual([7, 4, 7]);
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it("computes bit-identical thin-instance bounds for affine, negative-scale, projective, and custom boundingVectors", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const mesh = MeshBuilder.CreateBox("box", { width: 1.75, height: 2.5, depth: 0.8 }, scene);
            const rawCorners = mesh.getBoundingInfo().boundingBox.vectors.map((v) => v.clone());

            const m0 = Matrix.Compose(new Vector3(-1.4, 2.2, -0.6), Quaternion.RotationYawPitchRoll(1.3, -0.85, 0.45), new Vector3(4.5, -3.2, 9.1));
            const m1 = Matrix.Compose(new Vector3(0.5, -0.9, 3.1), Quaternion.RotationYawPitchRoll(-0.5, 1.1, -1.7), new Vector3(-8.25, 6.4, -2.75));
            // Non-affine / projective matrix (m3 !== 0, m15 !== 1) exercises the homogeneous fallback
            const mProj = Matrix.FromValues(1.2, 0.1, -0.2, 0.05, -0.3, 1.4, 0.2, -0.02, 0.25, -0.15, 0.9, 0.04, 3.0, -1.5, 5.0, 1.5);

            for (const matrixList of [
                [m0, m1],
                [m0, mProj, m1],
            ]) {
                const buf = new Float32Array(matrixList.length * 16);
                matrixList.forEach((m, idx) => m.copyToArray(buf, idx * 16));
                mesh.thinInstanceSetBuffer("matrix", buf, 16, false);
                mesh.thinInstanceRefreshBoundingInfo(true);

                const expectedMin = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
                const expectedMax = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
                for (const m of matrixList) {
                    for (const c of rawCorners) {
                        const t = Vector3.TransformCoordinates(c, m);
                        expectedMin.minimizeInPlace(t);
                        expectedMax.maximizeInPlace(t);
                    }
                }

                const actual = mesh.getBoundingInfo();
                expect(actual.minimum.x).toBe(expectedMin.x);
                expect(actual.minimum.y).toBe(expectedMin.y);
                expect(actual.minimum.z).toBe(expectedMin.z);
                expect(actual.maximum.x).toBe(expectedMax.x);
                expect(actual.maximum.y).toBe(expectedMax.y);
                expect(actual.maximum.z).toBe(expectedMax.z);
            }

            // Custom non-AABB boundingVectors fallback
            mesh._thinInstanceDataStorage.boundingVectors[2].set(42, -17, 13);
            mesh.thinInstanceRefreshBoundingInfo(false);
            const customExpectedMin = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
            const customExpectedMax = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
            for (const m of [m0, mProj, m1]) {
                for (const c of mesh._thinInstanceDataStorage.boundingVectors) {
                    const t = Vector3.TransformCoordinates(c, m);
                    customExpectedMin.minimizeInPlace(t);
                    customExpectedMax.maximizeInPlace(t);
                }
            }
            expect(mesh.getBoundingInfo().minimum.asArray()).toEqual(customExpectedMin.asArray());
            expect(mesh.getBoundingInfo().maximum.asArray()).toEqual(customExpectedMax.asArray());
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it("preserves outer mesh, subMesh, and geometry snapshot extrema across reentrant nested bounding refreshes", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const outerMesh = MeshBuilder.CreateBox("outer", { width: 2, height: 4, depth: 6 }, scene);
            const innerMesh = MeshBuilder.CreateBox("inner", { width: 20, height: 30, depth: 40 }, scene);

            // Add partial subMeshes to both meshes so SubMesh._refreshBoundingInfo exercises indexed extrema + geometry snapshots
            const outerTotalIndices = outerMesh.getTotalIndices();
            const outerPartialSub = new SubMesh(0, 0, outerMesh.getTotalVertices(), 0, 6, outerMesh);
            new SubMesh(0, 0, outerMesh.getTotalVertices(), 6, outerTotalIndices - 6, outerMesh);

            const innerTotalIndices = innerMesh.getTotalIndices();
            new SubMesh(0, 0, innerMesh.getTotalVertices(), 0, 6, innerMesh);
            new SubMesh(0, 0, innerMesh.getTotalVertices(), 6, innerTotalIndices - 6, innerMesh);

            const outerPositions = outerMesh.getVerticesData(VertexBuffer.PositionKind) as FloatArray;
            const outerIndices = outerMesh.getIndices()!;
            const expectedOuterSub = extractMinAndMaxIndexed(outerPositions, outerIndices, 0, 6, null);

            // Prime subMesh snapshots once so subsequent refresh updates existing snapshots in place
            outerMesh.refreshBoundingInfo(true);
            innerMesh.refreshBoundingInfo(true);

            class ReentrantBoundingInfo extends BoundingInfo {
                private readonly _onBeforeReconstruct: () => void;

                constructor(minimum: DeepImmutable<Vector3>, maximum: DeepImmutable<Vector3>, onBeforeReconstruct: () => void) {
                    super(minimum, maximum);
                    this._onBeforeReconstruct = onBeforeReconstruct;
                }

                public override reConstruct(min: DeepImmutable<Vector3>, max: DeepImmutable<Vector3>, worldMatrix?: DeepImmutable<Matrix>): void {
                    this._onBeforeReconstruct();
                    super.reConstruct(min, max, worldMatrix);
                }
            }

            let meshNestedCalls = 0;
            let subMeshNestedCalls = 0;
            outerMesh.setBoundingInfo(
                new ReentrantBoundingInfo(new Vector3(-1, -2, -3), new Vector3(1, 2, 3), () => {
                    meshNestedCalls++;
                    innerMesh.refreshBoundingInfo(true);
                })
            );
            outerPartialSub.setBoundingInfo(
                new ReentrantBoundingInfo(expectedOuterSub.minimum, expectedOuterSub.maximum, () => {
                    subMeshNestedCalls++;
                    innerMesh.refreshBoundingInfo(true);
                })
            );

            outerMesh.refreshBoundingInfo(true);

            expect(meshNestedCalls).toBe(1);
            expect(subMeshNestedCalls).toBe(1);
            expect(outerMesh.getBoundingInfo().minimum.asArray()).toEqual([-1, -2, -3]);
            expect(outerMesh.getBoundingInfo().maximum.asArray()).toEqual([1, 2, 3]);
            expect(innerMesh.getBoundingInfo().minimum.asArray()).toEqual([-10, -15, -20]);
            expect(innerMesh.getBoundingInfo().maximum.asArray()).toEqual([10, 15, 20]);

            expect(outerPartialSub.getBoundingInfo().minimum.asArray()).toEqual(expectedOuterSub.minimum.asArray());
            expect(outerPartialSub.getBoundingInfo().maximum.asArray()).toEqual(expectedOuterSub.maximum.asArray());
            expect(outerPartialSub._geometryBoundingSnapshot?.minimum.asArray()).toEqual(expectedOuterSub.minimum.asArray());
            expect(outerPartialSub._geometryBoundingSnapshot?.maximum.asArray()).toEqual(expectedOuterSub.maximum.asArray());
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });
});
