import { expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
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
    SortedQueues.flatMap((queue) =>
        [true, false].map((doNotSyncBoundingInfo) => ({
            ...queue,
            doNotSyncBoundingInfo,
            sync: doNotSyncBoundingInfo ? "never syncs its bounds" : "syncs its bounds lazily",
        }))
    )
)("sorts submeshes without bounds by the current world position of a mesh that $sync in a render target pass ($queue)", ({ mode, compare, nearFirst, doNotSyncBoundingInfo }) => {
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
            return mesh;
        });
        // A custom render target renders before the scene evaluates its active meshes: nothing has computed the world matrices of the frame yet.
        const target = new RenderTargetTexture("target", 16, scene);
        target.activeCamera = camera;
        target.renderList = meshes;
        target.setRenderingOrder(0, compare, compare, compare);
        scene.customRenderTargets.push(target);
        let inTarget = false;
        target.onBeforeRenderObservable.add(() => (inTarget = true));
        target.onAfterRenderObservable.add(() => (inTarget = false));
        for (const mesh of meshes) {
            for (const [index, sub] of mesh.subMeshes.entries()) {
                vi.spyOn(sub, "render").mockImplementation(() => {
                    if (inTarget) {
                        order.push(mesh.name + index);
                    }
                    return sub;
                });
            }
        }
        const leftFirst = ["left0", "left1", "right0", "right1"];
        const rightFirst = ["right0", "right1", "left0", "left1"];
        const render = () => {
            order.length = 0;
            scene.render();
            return order;
        };

        expect(render()).toEqual(nearFirst ? leftFirst : rightFirst);

        // The meshes swap places between two frames, and nothing refreshes their matrices before the target renders.
        meshes[0].position.x = -3;
        meshes[1].position.x = 3;
        expect(render()).toEqual(nearFirst ? rightFirst : leftFirst);

        meshes[0].position.x = 3;
        meshes[1].position.x = -3;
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
        { ...queue, reason: "its mesh was disposed", others: true, retire: (mesh: Mesh) => mesh.dispose() },
        { ...queue, reason: "its mesh received fewer indices", others: true, retire: (mesh: Mesh) => mesh.setIndices([0, 1, 2]) },
        { ...queue, reason: "its mesh received more indices", others: true, retire: (mesh: Mesh) => mesh.setIndices([...mesh.getIndices()!, 0, 1, 2]) },
        { ...queue, reason: "its mesh, the only one queued, received fewer indices", others: false, retire: (mesh: Mesh) => mesh.setIndices([0, 1, 2]) },
    ])
)("submits no draw for a queued submesh retired earlier in the frame because $reason ($queue)", async ({ mode, compare, nearFirst, others, retire }) => {
    const { engine, scene, material } = CreateSortedScene(mode, compare);
    try {
        // The draws the engine receives, with the submesh that submitted each of them.
        const draws: string[] = [];
        const rendered: SubMesh[] = [];
        let drawing = "";
        const record = (_fillMode: number, start: number, count: number) => {
            draws.push(`${drawing} ${start}+${count}`);
        };
        vi.spyOn(engine, "drawElementsType").mockImplementation(record);
        vi.spyOn(engine, "drawArraysType").mockImplementation(record);
        const originalRender = SubMesh.prototype.render;
        vi.spyOn(SubMesh.prototype, "render").mockImplementation(function (this: SubMesh, enableAlphaMode: boolean) {
            drawing = this.getMesh().name;
            rendered.push(this);
            return originalRender.call(this, enableAlphaMode);
        });
        const changed = (others ? [3, 0, -3] : [0]).map((x) => {
            const mesh = CreateBox(x === 0 ? "changed" : x < 0 ? "near" : "far", {}, scene);
            mesh.material = material;
            mesh.position.x = x;
            return mesh;
        })[others ? 1 : 0];
        const retired = changed.subMeshes[0];
        const near = others ? ["near 0+36"] : [];
        const far = others ? ["far 0+36"] : [];
        const render = () => {
            draws.length = 0;
            rendered.length = 0;
            scene.render();
            return draws;
        };
        render();
        await scene.whenReadyAsync();
        expect(render()).toEqual(nearFirst ? [...near, "changed 0+36", ...far] : [...far, "changed 0+36", ...near]);

        // Keeps the queues filled when a mesh is disposed, as an application disposing many meshes at once does.
        scene.blockfreeActiveMeshesAndRenderingGroups = true;
        scene.onBeforeRenderingGroupObservable.addOnce(() => retire(changed));

        // The entry was queued with 36 indices: the mesh has none, three, or another submesh for its new ones.
        expect(render()).toEqual(nearFirst ? [...near, ...far] : [...far, ...near]);
        expect(retired.getBoundingInfo()).toBeUndefined();
        expect(rendered).not.toContain(retired);

        // The next frame queues the submesh that replaced it.
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        const replaced = changed.isDisposed() ? [] : [`changed 0+${changed.getTotalIndices()}`];
        expect(render()).toEqual(nearFirst ? [...near, ...replaced, ...far] : [...far, ...replaced, ...near]);
        expect(rendered).not.toContain(retired);
    } finally {
        vi.restoreAllMocks();
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        scene.dispose();
        engine.dispose();
    }
});

// Which queued entry a world matrix observer of the mesh keyed from its matrix retires, relative to that mesh in the queue.
const ObserverRetirements = [
    { target: "an entry the loop already keyed", indices: [0] },
    { target: "an entry the loop has not keyed yet", indices: [2] },
    { target: "the entry of the observed mesh", indices: [1] },
    { target: "the entries before and after the observed mesh", indices: [0, 2] },
];

it.each(
    SortedQueues.flatMap((queue) =>
        ObserverRetirements.flatMap((retirement) => [
            { ...queue, ...retirement, reason: "disposes its mesh", retire: (mesh: Mesh) => mesh.dispose() },
            { ...queue, ...retirement, reason: "gives its mesh fewer indices", retire: (mesh: Mesh) => mesh.setIndices([0, 1, 2]) },
            { ...queue, ...retirement, reason: "gives its mesh more indices", retire: (mesh: Mesh) => mesh.setIndices([...mesh.getIndices()!, 0, 1, 2]) },
        ])
    )
)("draws no stale range when a world matrix observer run for a sort key $reason, for $target ($queue)", ({ mode, compare, indices, retire }) => {
    const { engine, scene, material, camera } = CreateSortedScene(mode, compare);
    try {
        // The draws the engine receives, with the submesh that submitted each of them.
        const draws: { mesh: Mesh; start: number; count: number }[] = [];
        const rendered: SubMesh[] = [];
        let drawing: Nullable<Mesh> = null;
        const record = (_fillMode: number, start: number, count: number) => {
            draws.push({ mesh: drawing!, start, count });
        };
        vi.spyOn(engine, "drawElementsType").mockImplementation(record);
        vi.spyOn(engine, "drawArraysType").mockImplementation(record);
        const originalRender = SubMesh.prototype.render;
        let inTarget = false;
        vi.spyOn(SubMesh.prototype, "render").mockImplementation(function (this: SubMesh, enableAlphaMode: boolean) {
            drawing = this.getMesh() as Mesh;
            if (inTarget) {
                rendered.push(this);
            }
            return originalRender.call(this, enableAlphaMode);
        });

        // Queued in this order: a box with bounds, a box whose submeshes have no bounds (keyed from its world matrix), another box with bounds.
        const meshes = [-3, 0, 3].map((x, i) => {
            const mesh = CreateBox(`mesh${i}`, {}, scene);
            mesh.material = material;
            mesh.position.x = x;
            mesh.alwaysSelectAsActiveMesh = true;
            return mesh;
        });
        const keyed = meshes[1];
        const vertices = keyed.getTotalVertices();
        keyed.releaseSubMeshes();
        new SubMesh(0, 0, vertices, 0, 18, keyed, undefined, false);
        new SubMesh(0, 0, vertices, 18, 18, keyed, undefined, false);

        // A custom render target renders before the scene evaluates its active meshes: the sort computes the matrix of the keyed box.
        const target = new RenderTargetTexture("target", 16, scene);
        target.activeCamera = camera;
        target.renderList = meshes;
        target.setRenderingOrder(0, compare, compare, compare);
        scene.customRenderTargets.push(target);
        target.onBeforeRenderObservable.add(() => (inTarget = true));
        target.onAfterRenderObservable.add(() => (inTarget = false));

        const render = () => {
            draws.length = 0;
            rendered.length = 0;
            scene.render();
        };
        render();

        const victims = indices.map((index) => meshes[index]);
        const retired = victims.flatMap((mesh) => [...mesh.subMeshes]);
        let retirements = 0;
        keyed.onAfterWorldMatrixUpdateObservable.add(() => {
            if (inTarget && retirements === 0) {
                retirements++;
                for (const victim of victims) {
                    retire(victim);
                }
            }
        });
        keyed.position.y = 1;
        // Keeps the queues filled when a mesh is disposed, as an application disposing many meshes at once does.
        scene.blockfreeActiveMeshesAndRenderingGroups = true;
        render();
        scene.blockfreeActiveMeshesAndRenderingGroups = false;

        // The observer ran from the sort, after the entries were queued.
        expect(retirements).toBe(1);
        for (const sub of retired) {
            expect(sub._isDisposed).toBe(true);
            expect(rendered).not.toContain(sub);
        }
        // Every draw fits the indices its mesh has now, and the other entries are still drawn.
        for (const draw of draws) {
            expect(draw.start + draw.count).toBeLessThanOrEqual(draw.mesh.getTotalIndices());
        }
        const survivors = meshes.filter((mesh) => !victims.includes(mesh)).flatMap((mesh) => mesh.subMeshes);
        for (const sub of survivors) {
            expect(rendered).toContain(sub);
        }
        // The two submeshes of the observed box share its position as their key: they keep their queue order.
        const keyedDraws = rendered.filter((sub) => sub.getMesh() === keyed);
        expect(keyedDraws).toEqual(victims.includes(keyed) ? [] : keyed.subMeshes);
    } finally {
        vi.restoreAllMocks();
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        scene.dispose();
        engine.dispose();
    }
});
