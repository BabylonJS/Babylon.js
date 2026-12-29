import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type IGLTF } from "babylonjs-gltf2interface";
import { VertexBuffer } from "core/Buffers/buffer";
import { NullEngine } from "core/Engines/nullEngine";
import { ImportMeshAsync } from "core/Loading/sceneLoader";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { CreateSphere } from "core/Meshes/Builders/sphereBuilder";
import { Mesh } from "core/Meshes/mesh";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { Scene } from "core/scene";
import { type FloatArray } from "core/types";
import "loaders/glTF/2.0";
import { GLTF2Export } from "serializers/glTF/2.0";

describe.each([false, true])("Morph targets of a mesh with sub meshes, useRightHandedSystem: %s", (useRightHandedSystem) => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        scene.useRightHandedSystem = useRightHandedSystem;
    });

    afterEach(() => {
        engine.dispose();
    });

    /** Merges two meshes into one with a sub mesh for each material. The sub meshes use the vertices 0 to 23, and the ones from 24. */
    function createMesh(): Mesh {
        const parts = [CreateBox("box", {}, scene), CreateSphere("sphere", { segments: 2 }, scene)];
        parts.forEach((part, index) => {
            part.position.x = index * 2;
            part.material = new StandardMaterial(part.name, scene);
        });
        return Mesh.MergeMeshes(parts, true, true, undefined, false, true)!;
    }

    function addTarget(mesh: Mesh, name: string): MorphTarget {
        const target = new MorphTarget(name, 1, scene);
        target.setPositions(mesh.getVerticesData(VertexBuffer.PositionKind)!.map((value, index) => value * 2 + (index % 3) + name.length));
        // The x, y and z of the normals change places
        target.setNormals(mesh.getVerticesData(VertexBuffer.NormalKind)!.map((_, index, normals) => normals[index - (index % 3) + ((index + 1) % 3)]));
        mesh.morphTargetManager ??= new MorphTargetManager(scene);
        mesh.morphTargetManager.addTarget(target);
        return target;
    }

    async function exportAsync(): Promise<{ json: IGLTF; glb: Uint8Array }> {
        const data = await GLTF2Export.GLBAsync(scene, "test", { exportWithoutWaitingForScene: true });
        const glb = new Uint8Array(await (data.files["test.glb"] as Blob).arrayBuffer());
        const length = new DataView(glb.buffer).getUint32(12, true);
        return { json: JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))), glb };
    }

    function toWorld(data: FloatArray, mesh: Mesh, transform: typeof Vector3.TransformCoordinates): Vector3[] {
        const matrix = mesh.computeWorldMatrix(true);
        return Array.from({ length: data.length / 3 }, (_, index) => transform(Vector3.FromArray(data, index * 3), matrix));
    }

    it("have as many vertices as the sub meshes, and can be loaded again", async () => {
        const mesh = createMesh();
        const targets = [addTarget(mesh, "first"), addTarget(mesh, "second")];

        const { json, glb } = await exportAsync();

        const primitives = json.meshes![0].primitives;
        const counts = primitives.map(({ attributes, targets }) =>
            [attributes, ...targets!].map(({ POSITION, NORMAL }) => [POSITION, NORMAL].map((i) => json.accessors![i].count))
        );
        const sphereCount = mesh.getTotalVertices() - 24;
        expect(counts).toEqual([Array(3).fill([24, 24]), Array(3).fill([sphereCount, sphereCount])]);

        const loaded = new Scene(engine);
        loaded.useRightHandedSystem = useRightHandedSystem;
        await ImportMeshAsync(glb, loaded, { pluginExtension: ".glb" });
        const loadedMeshes = loaded.meshes.filter((loadedMesh) => loadedMesh.getTotalVertices() > 0) as Mesh[];
        expect(loadedMeshes).toHaveLength(2);
        targets.forEach((target, index) => {
            const loadedTargets = loadedMeshes.map((loadedMesh) => loadedMesh.morphTargetManager!.getTarget(index));
            const positions = loadedMeshes.flatMap((loadedMesh, i) => toWorld(loadedTargets[i].getPositions()!, loadedMesh, Vector3.TransformCoordinates));
            const normals = loadedMeshes.flatMap((loadedMesh, i) => toWorld(loadedTargets[i].getNormals()!, loadedMesh, Vector3.TransformNormal));
            const expectedPositions = toWorld(target.getPositions()!, mesh, Vector3.TransformCoordinates);
            const expectedNormals = toWorld(target.getNormals()!, mesh, Vector3.TransformNormal);
            const getDistance = (a: Vector3[], b: Vector3[]) => Math.max(...a.map((vector, i) => Vector3.Distance(vector, b[i])));
            expect(getDistance(expectedPositions, positions)).toBeLessThan(1e-5);
            expect(getDistance(expectedNormals, normals)).toBeLessThan(1e-5);
        });
    });

    it("have the bounds of the vertices of each sub mesh", async () => {
        const mesh = createMesh();
        const target = addTarget(mesh, "target");

        const { json } = await exportAsync();

        const positions = mesh.getVerticesData(VertexBuffer.PositionKind)!;
        const offsets = target.getPositions()!.map((value, index) => value - positions[index]);
        const [boxTarget, sphereTarget] = json.meshes![0].primitives.map(({ targets }) => json.accessors![targets![0].POSITION]);
        // y is the same in both handednesses
        const getY = (start: number, end?: number) => Array.from(offsets.slice(start * 3, end && end * 3)).filter((_, index) => index % 3 === 1);
        expect([boxTarget.min![1], boxTarget.max![1]]).toEqual([expect.closeTo(Math.min(...getY(0, 24)), 5), expect.closeTo(Math.max(...getY(0, 24)), 5)]);
        expect([sphereTarget.min![1], sphereTarget.max![1]]).toEqual([expect.closeTo(Math.min(...getY(24)), 5), expect.closeTo(Math.max(...getY(24)), 5)]);
        expect(boxTarget.min![0]).not.toBe(sphereTarget.min![0]);
    });

    it("are shared by the sub meshes that use all the vertices", async () => {
        const mesh = createMesh();
        for (const subMesh of mesh.subMeshes) {
            subMesh.verticesStart = 0;
            subMesh.verticesCount = mesh.getTotalVertices();
        }
        addTarget(mesh, "target");

        const { json } = await exportAsync();

        const [first, second] = json.meshes![0].primitives;
        expect(first.targets).toEqual(second.targets);
        expect(json.accessors![first.targets![0].POSITION].count).toBe(mesh.getTotalVertices());
    });
});
