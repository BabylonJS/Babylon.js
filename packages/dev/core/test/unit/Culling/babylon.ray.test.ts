import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Ray } from "core/Culling";
import { Engine, NullEngine } from "core/Engines";
import { Vector3 } from "core/Maths";
import { VertexData, Mesh, Geometry, MeshBuilder } from "core/Meshes";
import { Scene } from "core/scene";
import "core/Materials/standardMaterial";

/**
 * Describes the test suite.
 */
describe("Babylon Ray", function () {
    let subject: Engine;

    vi.setConfig({ testTimeout: 10000 });

    /**
     * Create a new engine subject before each test.
     */
    beforeEach(function () {
        subject = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });

        // Avoid creating normals in PBR materials.
        subject.getCaps().standardDerivatives = true;
    });

    afterEach(() => {
        subject.dispose();
    });

    /**
     * Ray tests.
     */
    describe("#ray", () => {
        it("picks camera-relative meshes with both cameras even when an observer reads their position", () => {
            const scene = new Scene(subject);
            scene.activeCamera = new FreeCamera("active", new Vector3(0, 0, -10), scene);
            const otherCamera = new FreeCamera("other", new Vector3(10, 0, -10), scene);
            const box = MeshBuilder.CreateBox("camera-relative box", {}, scene);
            box.position.z = 10;
            box.infiniteDistance = true;
            const observedPositions: number[] = [];
            box.onAfterWorldMatrixUpdateObservable.add((node) => {
                observedPositions.push(node.absolutePosition.x);
            });

            const alternatePick = scene.pick(128, 128, undefined, false, otherCamera);
            const defaultPick = scene.pick(128, 128);

            expect(alternatePick.pickedMesh).toBe(box);
            expect(alternatePick.pickedPoint?.x).toBeCloseTo(10);
            expect(defaultPick.pickedMesh).toBe(box);
            expect(defaultPick.pickedPoint?.x).toBeCloseTo(0);
            expect(observedPositions).toEqual([10, 0]);
        });

        it("pickWithRay", () => {
            const scene = new Scene(subject);

            const vertexData = new VertexData();
            vertexData.indices = [0, 1, 2];
            vertexData.positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
            vertexData.normals = [0, 0, -1, 1, 0, -1, 0, 1, -1];

            const mesh = new Mesh("triangle", scene);

            const geometry = new Geometry("triangle", scene, vertexData);
            geometry.applyToMesh(mesh);

            const direction = Vector3.Forward();
            for (const index of vertexData.indices) {
                const position = Vector3.FromArray(vertexData.positions, index * 3);
                const normal = Vector3.FromArray(vertexData.normals, index * 3).normalize();
                const origin = new Vector3(position.x, position.y, position.z - 1);
                const ray = new Ray(origin, direction);
                const hit = scene.pickWithRay(ray);
                expect(hit && hit.hit).toBeTruthy();
                expect(Vector3.DistanceSquared(hit?.pickedPoint!, position)).toBe(0);
                expect(Vector3.DistanceSquared(hit?.getNormal()!, normal)).toBe(0);
            }
        });
    });
});
