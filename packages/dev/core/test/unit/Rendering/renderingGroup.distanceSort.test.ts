import { expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { SubMesh } from "core/Meshes/subMesh";
import { RenderingGroup } from "core/Rendering/renderingGroup";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";

it.each([
    { queue: "opaque", mode: Material.MATERIAL_OPAQUE, compare: RenderingGroup.frontToBackSortCompare, first: ["left", "right"] },
    { queue: "alpha test", mode: Material.MATERIAL_ALPHATEST, compare: RenderingGroup.backToFrontSortCompare, first: ["right", "left"] },
    { queue: "opaque with alpha-index ordering", mode: Material.MATERIAL_OPAQUE, compare: RenderingGroup.defaultTransparentSortCompare, first: ["right", "left"] },
])("sorts the $queue queue from the current camera on each render", ({ mode, compare, first }) => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
        const group = new RenderingGroup(0, scene, compare, compare);
        const material = new StandardMaterial("material", scene);
        material.transparencyMode = mode;
        const order: string[] = [];
        for (const [name, x] of [
            ["right", 3],
            ["left", -3],
        ] as const) {
            const mesh = CreateBox(name, {}, scene);
            mesh.material = material;
            mesh.position.x = x;
            mesh.computeWorldMatrix(true);
            const sub = mesh.subMeshes[0];
            vi.spyOn(sub, "render").mockImplementation(() => {
                order.push(name);
                return sub;
            });
            group.dispatch(sub);
        }
        for (const x of [-5, 5]) {
            const camera = new FreeCamera("eye", new Vector3(x, 0, 0), scene);
            scene.activeCamera = camera;
            camera.getViewMatrix(true);
            order.length = 0;
            group.render(null, false, false, null);
            expect(order).toEqual(x < 0 ? first : [...first].reverse());
        }
        if (compare === RenderingGroup.defaultTransparentSortCompare) {
            scene.getMeshByName("left")!.alphaIndex = 1;
            scene.getMeshByName("right")!.alphaIndex = 0;
            order.length = 0;
            group.render(null, false, false, null);
            expect(order).toEqual(["right", "left"]);
        }
    } finally {
        scene.dispose();
        engine.dispose();
    }
});

it("does not read distances for the default opaque material order", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
        const group = new RenderingGroup(0, scene);
        const mesh = CreateBox("opaque", {}, scene);
        mesh.material = new StandardMaterial("material", scene);
        const sub = mesh.subMeshes[0];
        vi.spyOn(sub, "render").mockReturnValue(sub);
        const bounds = vi.spyOn(sub, "getBoundingInfo");
        group.dispatch(sub);
        group.render(null, false, false, null);
        expect(bounds).not.toHaveBeenCalled();
    } finally {
        scene.dispose();
        engine.dispose();
    }
});

const SortedQueues = [
    { queue: "opaque, front to back", mode: Material.MATERIAL_OPAQUE, compare: RenderingGroup.frontToBackSortCompare, nearFirst: true },
    { queue: "alpha test, back to front", mode: Material.MATERIAL_ALPHATEST, compare: RenderingGroup.backToFrontSortCompare, nearFirst: false },
    { queue: "opaque, alpha index then back to front", mode: Material.MATERIAL_OPAQUE, compare: RenderingGroup.defaultTransparentSortCompare, nearFirst: false },
    { queue: "transparent, default order", mode: Material.MATERIAL_ALPHABLEND, compare: null, nearFirst: false },
    {
        queue: "transparent, custom comparer",
        mode: Material.MATERIAL_ALPHABLEND,
        compare: (a: SubMesh, b: SubMesh) => RenderingGroup.frontToBackSortCompare(a, b),
        nearFirst: true,
    },
];

function CreateSortedScene(mode: number, compare: Nullable<(a: SubMesh, b: SubMesh) => number>) {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    scene.setRenderingOrder(0, compare, compare, compare);
    const material = new StandardMaterial("material", scene);
    material.transparencyMode = mode;
    const camera = new FreeCamera("eye", new Vector3(-10, 0, 0), scene);
    camera.setTarget(Vector3.Zero());
    return { engine, scene, material, camera };
}

function RecordDraws(mesh: Mesh, order: string[]) {
    for (const [index, sub] of mesh.subMeshes.entries()) {
        vi.spyOn(sub, "render").mockImplementation(() => {
            order.push(mesh.name + index);
            return sub;
        });
    }
}

it.each(
    SortedQueues.flatMap((queue) => [
        { ...queue, reason: "an always-active mesh that never syncs its bounds", doNotSyncBoundingInfo: true },
        { ...queue, reason: "an always-active mesh", doNotSyncBoundingInfo: false },
    ])
)("draws submeshes created without bounds on $reason in distance order ($queue)", ({ mode, compare, nearFirst, doNotSyncBoundingInfo }) => {
    const { engine, scene, material, camera } = CreateSortedScene(mode, compare);
    try {
        const order: string[] = [];
        const meshes = [3, -3].map((x) => {
            const mesh = CreateBox(x < 0 ? "left" : "right", {}, scene);
            mesh.material = material;
            mesh.position.x = x;
            mesh.alwaysSelectAsActiveMesh = true;
            mesh.doNotSyncBoundingInfo = doNotSyncBoundingInfo;
            const vertices = mesh.getTotalVertices();
            mesh.releaseSubMeshes();
            new SubMesh(0, 0, vertices, 0, 18, mesh, undefined, false);
            new SubMesh(0, 0, vertices, 18, 18, mesh, undefined, false);
            RecordDraws(mesh, order);
            return mesh;
        });
        const leftFirst = ["left0", "left1", "right0", "right1"];
        const rightFirst = ["right0", "right1", "left0", "left1"];
        const render = () => {
            order.length = 0;
            scene.render();
            return order;
        };

        expect(render()).toEqual(nearFirst ? leftFirst : rightFirst);

        // The key follows the camera...
        camera.position.x = 10;
        camera.setTarget(Vector3.Zero());
        expect(render()).toEqual(nearFirst ? rightFirst : leftFirst);

        // ...and the mesh, on every frame.
        meshes[0].position.x = -3;
        meshes[1].position.x = 3;
        expect(render()).toEqual(nearFirst ? leftFirst : rightFirst);

        for (const mesh of meshes) {
            for (const sub of mesh.subMeshes) {
                expect(sub.getBoundingInfo()).toBeUndefined();
            }
        }
    } finally {
        scene.dispose();
        engine.dispose();
    }
});

it.each(
    SortedQueues.flatMap((queue) => [
        {
            ...queue,
            reason: "its mesh was disposed",
            orphan: (mesh: Mesh) => mesh.dispose(),
        },
        {
            ...queue,
            reason: "its mesh received new indices",
            orphan: (mesh: Mesh) => mesh.setIndices([0, 1, 2]),
        },
    ])
)("keeps drawing in distance order when a queued submesh lost its bounds earlier in the frame because $reason ($queue)", ({ mode, compare, nearFirst, orphan }) => {
    const { engine, scene, material } = CreateSortedScene(mode, compare);
    try {
        const order: string[] = [];
        const changed = [3, 0, -3].map((x) => {
            const mesh = CreateBox(x === 0 ? "changed" : x < 0 ? "near" : "far", {}, scene);
            mesh.material = material;
            mesh.position.x = x;
            RecordDraws(mesh, order);
            return mesh;
        })[1];
        const queued = changed.subMeshes[0];
        // Keeps the queues filled when a mesh is disposed, as an application disposing many meshes at once does.
        scene.blockfreeActiveMeshesAndRenderingGroups = true;
        scene.onBeforeRenderingGroupObservable.addOnce(() => orphan(changed));

        scene.render();

        expect(queued.getBoundingInfo()).toBeUndefined();
        expect(order).toEqual(nearFirst ? ["near0", "changed0", "far0"] : ["far0", "changed0", "near0"]);
    } finally {
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        scene.dispose();
        engine.dispose();
    }
});
