import { expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { type Mesh } from "core/Meshes/mesh";
import { SubMesh } from "core/Meshes/subMesh";
import "core/Meshes/instancedMesh";
import { VertexBuffer } from "core/Buffers/buffer";
import { Skeleton } from "core/Bones/skeleton";
import { Bone } from "core/Bones/bone";
import { RenderingGroup } from "core/Rendering/renderingGroup";
import { ThinDepthPeelingRenderer } from "core/Rendering/thinDepthPeelingRenderer";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FrameGraphObjectRendererTask } from "core/FrameGraph/Tasks/Rendering/objectRendererTask";
import { SmartArray } from "core/Misc/smartArray";
import "core/Engines/Extensions/engine.multiRender";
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
)("draws no stale range when a world matrix observer run for a sort key $reason, for $target ($queue)", async ({ mode, compare, nearFirst, indices, retire }) => {
    const { engine, scene, material, camera } = CreateSortedScene(mode, compare);
    try {
        // The draws the engine receives, with the submesh that submitted each of them.
        const draws: { mesh: Mesh; start: number; count: number }[] = [];
        const rendered: SubMesh[] = [];
        let drawing: Nullable<Mesh> = null;
        // Only the draws of the target pass: the main camera pass draws the meshes too.
        const record = (_fillMode: number, start: number, count: number) => {
            if (inTarget) {
                draws.push({ mesh: drawing!, start, count });
            }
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
        // The materials compile asynchronously: until they are ready, no submesh draws and the range checks below would check nothing.
        await scene.whenReadyAsync();
        render();
        expect(draws.map((draw) => `${draw.mesh.name} ${draw.start}+${draw.count}`)).toEqual(
            nearFirst ? ["mesh0 0+36", "mesh1 0+18", "mesh1 18+18", "mesh2 0+36"] : ["mesh2 0+36", "mesh1 0+18", "mesh1 18+18", "mesh0 0+36"]
        );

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
        // Exactly the surviving entries draw, in distance order (the moved box is still between the two others), with the ranges they were queued with.
        const expectedDraws = (nearFirst ? meshes : [...meshes].reverse())
            .filter((mesh) => !victims.includes(mesh))
            .flatMap((mesh) => (mesh === keyed ? [`${mesh.name} 0+18`, `${mesh.name} 18+18`] : [`${mesh.name} 0+36`]));
        expect(draws.map((draw) => `${draw.mesh.name} ${draw.start}+${draw.count}`)).toEqual(expectedDraws);
        // Every draw fits the indices its mesh has now.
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

// Ways a mesh keeps its submesh objects across a geometry change that recreates its global submesh (which disposes them).
const SubMeshRestorations = [
    {
        setup: "CPU skinning set up on first use for an unindexed mesh",
        // Disposed by the geometry change, then attached again: live all the same.
        disposed: true,
        prepare: (mesh: Mesh) => {
            mesh.convertToUnIndexedMesh();
            const vertices = mesh.getTotalVertices();
            const weights = new Float32Array(vertices * 4);
            for (let i = 0; i < vertices; i++) {
                weights[i * 4] = 1;
            }
            mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, new Float32Array(vertices * 4));
            mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
            const skeleton = new Skeleton("skeleton", "skeleton", mesh.getScene());
            new Bone("root", skeleton);
            mesh.skeleton = skeleton;
            mesh.computeBonesUsingShaders = false;
        },
    },
    {
        setup: "optimizeIndices",
        disposed: true,
        prepare: async (mesh: Mesh) => await new Promise<void>((resolve) => mesh.optimizeIndices(() => resolve())),
    },
    {
        setup: "application code saving and restoring the submeshes around new positions",
        disposed: true,
        prepare: (mesh: Mesh) => {
            mesh.convertToUnIndexedMesh();
            const subMeshes = mesh.subMeshes.slice();
            mesh.setVerticesData(VertexBuffer.PositionKind, mesh.getVerticesData(VertexBuffer.PositionKind)!, true);
            mesh.subMeshes = subMeshes;
        },
    },
];

it.each(SortedQueues.flatMap((queue) => SubMeshRestorations.map((restoration) => ({ ...queue, ...restoration }))))(
    "draws a mesh whose submeshes were kept across $setup, when another entry of its queue is retired and removed ($queue)",
    async ({ mode, compare, prepare, disposed }) => {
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
            // The queues retired entries were removed from, as they were left.
            const compacted: SubMesh[][] = [];
            const removeRetired = (RenderingGroup as any)._RemoveRetired;
            vi.spyOn(RenderingGroup as any, "_RemoveRetired").mockImplementation((queue: any) => {
                removeRetired(queue);
                compacted.push(queue.data.slice(0, queue.length));
            });
            const kept = CreateBox("kept", {}, scene);
            kept.material = material;
            kept.position.x = -3;
            await prepare(kept);
            // In the same queue, a box whose submeshes have no bounds: its key comes from its world matrix.
            const keyed = CreateBox("keyed", {}, scene);
            keyed.material = material;
            keyed.position.x = 3;
            keyed.alwaysSelectAsActiveMesh = true;
            const vertices = keyed.getTotalVertices();
            keyed.releaseSubMeshes();
            new SubMesh(0, 0, vertices, 0, 18, keyed, undefined, false);
            new SubMesh(0, 0, vertices, 18, 18, keyed, undefined, false);
            // And a box retired after it is queued.
            const victim = CreateBox("victim", {}, scene);
            victim.material = material;
            const render = () => {
                draws.length = 0;
                rendered.length = 0;
                scene.render();
                return draws.slice().sort();
            };

            render();
            await scene.whenReadyAsync();
            const keptDraws = kept.subMeshes.map((sub) => (kept.isUnIndexed ? `kept ${sub.verticesStart}+${sub.verticesCount}` : `kept ${sub.indexStart}+${sub.indexCount}`));
            expect(keptDraws.length).toBeGreaterThan(0);
            const others = [...keptDraws, "keyed 0+18", "keyed 18+18"];
            expect(render()).toEqual([...others, "victim 0+36"].sort());
            expect(kept.subMeshes.every((sub) => sub._isDisposed === disposed)).toBe(true);
            // A queue sorted by a comparer of the application is read once before the comparer when the geometry change released dispatched
            // submeshes after the queues were filled: the restored entries stay in it. No other queue is read.
            const builtIn = [null, RenderingGroup.frontToBackSortCompare, RenderingGroup.backToFrontSortCompare, RenderingGroup.defaultTransparentSortCompare];
            const before = compacted.length;
            expect(before).toBeLessThanOrEqual(builtIn.includes(compare) ? 0 : 1);
            for (const queue of compacted) {
                for (const sub of [...kept.subMeshes, ...keyed.subMeshes, ...victim.subMeshes]) {
                    expect(queue).toContain(sub);
                }
            }

            // Retired after the dispatch: the queue holds the entry of the victim, next to the disposed and restored ones.
            const retired = victim.subMeshes[0];
            scene.onBeforeRenderingGroupObservable.addOnce(() => victim.setIndices([0, 1, 2]));
            expect(render()).toEqual(others.slice().sort());
            expect(rendered).not.toContain(retired);
            // The retired entry was removed from its queue, once; the restored entries and the ones without bounds are still in it.
            expect(compacted.length).toBe(before + 1);
            expect(compacted[before]).not.toContain(retired);
            for (const sub of [...kept.subMeshes, ...keyed.subMeshes]) {
                expect(compacted[before]).toContain(sub);
            }

            // The next frame queues the replacement, with nothing to remove.
            expect(render()).toEqual([...others, "victim 0+3"].sort());
            expect(compacted.length).toBe(before + 1);
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    }
);

// The queue of the mesh a world matrix observer retires, drawn after the sorted opaque queue whose key ran the observer.
const LaterQueues = [
    { queue: "transparent queue, default order", mode: Material.MATERIAL_ALPHABLEND, renderingGroupId: 0 },
    { queue: "alpha test queue, material order", mode: Material.MATERIAL_ALPHATEST, renderingGroupId: 0 },
    { queue: "transparent queue of a later rendering group", mode: Material.MATERIAL_ALPHABLEND, renderingGroupId: 1 },
];

it.each(LaterQueues)(
    "draws no stale range from the $queue when an opaque sort key observer gives a mesh with bounded partial submeshes three indices",
    async ({ mode, renderingGroupId }) => {
        const { engine, scene, material, camera } = CreateSortedScene(Material.MATERIAL_OPAQUE, RenderingGroup.frontToBackSortCompare);
        try {
            const draws: string[] = [];
            const rendered: SubMesh[] = [];
            let drawing: Nullable<Mesh> = null;
            let inTarget = false;
            const record = (_fillMode: number, start: number, count: number) => {
                if (inTarget) {
                    draws.push(`${drawing!.name} ${start}+${count}`);
                    expect(start + count).toBeLessThanOrEqual(drawing!.getTotalIndices());
                }
            };
            vi.spyOn(engine, "drawElementsType").mockImplementation(record);
            vi.spyOn(engine, "drawArraysType").mockImplementation(record);
            const originalRender = SubMesh.prototype.render;
            vi.spyOn(SubMesh.prototype, "render").mockImplementation(function (this: SubMesh, enableAlphaMode: boolean) {
                drawing = this.getMesh() as Mesh;
                if (inTarget) {
                    rendered.push(this);
                }
                return originalRender.call(this, enableAlphaMode);
            });

            // An opaque box sorted front to back from its world matrix (its submeshes have no bounds).
            const keyed = CreateBox("keyed", {}, scene);
            keyed.material = material;
            keyed.alwaysSelectAsActiveMesh = true;
            const vertices = keyed.getTotalVertices();
            keyed.releaseSubMeshes();
            new SubMesh(0, 0, vertices, 0, 18, keyed, undefined, false);
            new SubMesh(0, 0, vertices, 18, 18, keyed, undefined, false);
            // A box of the later queue whose partial submeshes have bounds: they keep them when their mesh releases them.
            const later = CreateBox("later", {}, scene);
            const laterMaterial = new StandardMaterial("later", scene);
            laterMaterial.transparencyMode = mode;
            later.material = laterMaterial;
            later.position.x = 3;
            later.alwaysSelectAsActiveMesh = true;
            later.renderingGroupId = renderingGroupId;
            later.releaseSubMeshes();
            new SubMesh(0, 0, vertices, 0, 18, later);
            new SubMesh(0, 0, vertices, 18, 18, later);
            const retired = [...later.subMeshes];

            const target = new RenderTargetTexture("target", 16, scene);
            target.activeCamera = camera;
            target.renderList = [keyed, later];
            target.setRenderingOrder(0, RenderingGroup.frontToBackSortCompare, null, null);
            scene.customRenderTargets.push(target);
            target.onBeforeRenderObservable.add(() => (inTarget = true));
            target.onAfterRenderObservable.add(() => (inTarget = false));
            const render = () => {
                draws.length = 0;
                rendered.length = 0;
                scene.render();
                return draws;
            };
            render();
            await scene.whenReadyAsync();
            expect(render()).toEqual(["keyed 0+18", "keyed 18+18", "later 0+18", "later 18+18"]);

            let retirements = 0;
            keyed.onAfterWorldMatrixUpdateObservable.add(() => {
                if (inTarget && retirements++ === 0) {
                    later.setIndices([0, 1, 2]);
                }
            });
            keyed.position.y = 1;
            scene.blockfreeActiveMeshesAndRenderingGroups = true;
            expect(render()).toEqual(["keyed 0+18", "keyed 18+18"]);
            scene.blockfreeActiveMeshesAndRenderingGroups = false;
            expect(retirements).toBe(1);
            for (const sub of retired) {
                expect(sub.getBoundingInfo()).toBeDefined();
                expect(rendered).not.toContain(sub);
            }

            // The next frame queues the submesh that replaced them.
            expect(render()).toEqual(["keyed 0+18", "keyed 18+18", "later 0+3"]);
        } finally {
            vi.restoreAllMocks();
            scene.blockfreeActiveMeshesAndRenderingGroups = false;
            scene.dispose();
            engine.dispose();
        }
    }
);

it("keeps the submesh layout of the instances of an indexed mesh when CPU skinning is set up on first use", async () => {
    const { engine, scene, material } = CreateSortedScene(Material.MATERIAL_OPAQUE, RenderingGroup.frontToBackSortCompare);
    try {
        const draws: string[] = [];
        let drawing = "";
        vi.spyOn(engine, "drawElementsType").mockImplementation((_fillMode: number, start: number, count: number) => {
            draws.push(`${drawing} ${start}+${count}`);
        });
        const originalRender = SubMesh.prototype.render;
        vi.spyOn(SubMesh.prototype, "render").mockImplementation(function (this: SubMesh, enableAlphaMode: boolean) {
            drawing = this.getMesh().name;
            return originalRender.call(this, enableAlphaMode);
        });

        // An indexed box with one submesh per material, skinned on the CPU.
        const source = CreateBox("source", {}, scene);
        const vertices = source.getTotalVertices();
        const weights = new Float32Array(vertices * 4);
        for (let i = 0; i < vertices; i++) {
            weights[i * 4] = 1;
        }
        source.setVerticesData(VertexBuffer.MatricesIndicesKind, new Float32Array(vertices * 4));
        source.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
        const skeleton = new Skeleton("skeleton", "skeleton", scene);
        new Bone("root", skeleton);
        source.skeleton = skeleton;
        source.computeBonesUsingShaders = false;
        const materials = new MultiMaterial("materials", scene);
        materials.subMaterials.push(material, material.clone("second"));
        source.material = materials;
        source.releaseSubMeshes();
        new SubMesh(0, 0, vertices, 0, 18, source);
        new SubMesh(1, 0, vertices, 18, 18, source);
        const layout = [...source.subMeshes];
        // A mirrored instance is drawn as a regular mesh, from its own submeshes.
        const mirrored = source.createInstance("mirrored");
        mirrored.position.x = 3;
        mirrored.scaling.x = -1;
        const ranges = (mesh: { subMeshes: SubMesh[] }) => mesh.subMeshes.map((sub) => `${sub.materialIndex}: ${sub.indexStart}+${sub.indexCount}`);
        expect(ranges(mirrored)).toEqual(["0: 0+18", "1: 18+18"]);
        expect(source.isVertexBufferUpdatable(VertexBuffer.PositionKind)).toBe(false);

        // The first render sets up CPU skinning, which replaces the position buffer by an updatable one.
        scene.render();
        await scene.whenReadyAsync();
        expect(source.isVertexBufferUpdatable(VertexBuffer.PositionKind)).toBe(true);
        expect(source.subMeshes).toEqual(layout);
        expect(layout.every((sub) => !sub._isDisposed)).toBe(true);
        expect(ranges(mirrored)).toEqual(["0: 0+18", "1: 18+18"]);
        for (let frame = 0; frame < 2; frame++) {
            draws.length = 0;
            scene.render();
            expect(draws).toEqual(["source 0+18", "source 18+18", "mirrored 0+18", "mirrored 18+18"]);
        }
    } finally {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    }
});

it("builds the wireframe index buffer of a kept submesh from the indices remapped by optimizeIndices", async () => {
    const { engine, scene, material } = CreateSortedScene(Material.MATERIAL_OPAQUE, RenderingGroup.frontToBackSortCompare);
    try {
        const lineBuffers: number[][] = [];
        const originalCreateIndexBuffer = engine.createIndexBuffer;
        vi.spyOn(engine, "createIndexBuffer").mockImplementation(function (this: NullEngine, ...args: Parameters<NullEngine["createIndexBuffer"]>) {
            lineBuffers.push(Array.from(args[0] as ArrayLike<number>));
            return originalCreateIndexBuffer.apply(this, args);
        });
        const lines = (indices: ArrayLike<number>) => {
            const result: number[] = [];
            for (let index = 0; index < indices.length; index += 3) {
                result.push(indices[index], indices[index + 1], indices[index + 1], indices[index + 2], indices[index + 2], indices[index]);
            }
            return result;
        };

        const box = CreateBox("box", {}, scene);
        material.wireframe = true;
        box.material = material;
        const kept = box.subMeshes[0];
        const before = Array.from(box.getIndices()!);

        // Warm the wireframe cache of the submesh.
        scene.render();
        await scene.whenReadyAsync();
        scene.render();
        expect(lineBuffers).toContainEqual(lines(before));
        lineBuffers.length = 0;
        scene.render();
        expect(lineBuffers).toEqual([]);
        expect((kept as any)._linesIndexBuffer).not.toBeNull();

        await new Promise<void>((resolve) => box.optimizeIndices(() => resolve()));
        const after = Array.from(box.getIndices()!);
        expect(after).not.toEqual(before);
        expect(box.subMeshes).toEqual([kept]);

        // The next wireframe draw builds its lines from the remapped indices, once.
        lineBuffers.length = 0;
        scene.render();
        scene.render();
        expect(lineBuffers).toEqual([lines(after)]);

        // A wireframe drawn for the first time after the optimization binds the same lines.
        box.releaseSubMeshes();
        box._createGlobalSubMesh(true);
        lineBuffers.length = 0;
        scene.render();
        expect(lineBuffers).toEqual([lines(after)]);
    } finally {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    }
});

// Two rendering groups, each with a box keyed from its world matrix (no bounds) in its sorted opaque and transparent queues.
// A render target draws them before the scene evaluates its active meshes: its sort keys are the first reads of the world matrices.
function CreateKeyedGroups() {
    const { engine, scene, material, camera } = CreateSortedScene(Material.MATERIAL_OPAQUE, RenderingGroup.frontToBackSortCompare);
    scene.setRenderingOrder(1, RenderingGroup.frontToBackSortCompare, null, null);
    const transparent = new StandardMaterial("transparent", scene);
    transparent.transparencyMode = Material.MATERIAL_ALPHABLEND;
    const boxes: Mesh[] = [];
    for (const renderingGroupId of [0, 1]) {
        for (const boxMaterial of [material, transparent]) {
            const box = CreateBox(`${boxMaterial.name}${renderingGroupId}`, {}, scene);
            box.material = boxMaterial;
            box.renderingGroupId = renderingGroupId;
            box.position.x = boxes.length * 3;
            box.alwaysSelectAsActiveMesh = true;
            const vertices = box.getTotalVertices();
            box.releaseSubMeshes();
            new SubMesh(0, 0, vertices, 0, 18, box, undefined, false);
            new SubMesh(0, 0, vertices, 18, 18, box, undefined, false);
            boxes.push(box);
        }
    }
    const target = new RenderTargetTexture("target", 16, scene);
    target.activeCamera = camera;
    target.renderList = boxes;
    target.setRenderingOrder(0, RenderingGroup.frontToBackSortCompare, null, null);
    target.setRenderingOrder(1, RenderingGroup.frontToBackSortCompare, null, null);
    scene.customRenderTargets.push(target);
    const state = { inTarget: false };
    target.onBeforeRenderObservable.add(() => (state.inTarget = true));
    target.onAfterRenderObservable.add(() => (state.inTarget = false));
    // The queues of the scene and of the target that retired entries are removed from, named after the queue.
    const checks: string[] = [];
    // The work beyond the read of the flag of each entry drawn: the lookups of a disposed entry in its mesh, the evaluations of the active meshes.
    const counts = { lookups: 0, evaluations: 0 };
    const isRetired = SubMesh.prototype._isRetired;
    vi.spyOn(SubMesh.prototype, "_isRetired").mockImplementation(function (this: SubMesh) {
        counts.lookups++;
        return isRetired.call(this);
    });
    scene.onBeforeActiveMeshesEvaluationObservable.add(() => counts.evaluations++);
    const removeRetired = (RenderingGroup as any)._RemoveRetired;
    vi.spyOn(RenderingGroup as any, "_RemoveRetired").mockImplementation((queue: unknown) => {
        const managers = { scene: (scene as any)._renderingManager, target: (target as any)._objectRenderer._renderingManager };
        for (const [pass, manager] of Object.entries(managers)) {
            for (const group of manager._renderingGroups) {
                for (const name of ["depthOnly", "opaque", "alphaTest", "transparent"]) {
                    if (group && group[`_${name}SubMeshes`] === queue) {
                        checks.push(`${pass} ${name} ${group.index}`);
                    }
                }
            }
        }
        removeRetired(queue);
    });
    // The draws of the target pass.
    const draws: string[] = [];
    const originalRender = SubMesh.prototype.render;
    vi.spyOn(SubMesh.prototype, "render").mockImplementation(function (this: SubMesh, enableAlphaMode: boolean) {
        if (state.inTarget) {
            draws.push(`${this.getMesh().name} ${this.indexStart}+${this.indexCount}`);
        }
        return originalRender.call(this, enableAlphaMode);
    });
    return { engine, scene, boxes, checks, counts, draws, state };
}

it.each([{ queues: "queues emptied each frame" }, { queues: "frozen active meshes", frozen: true }])(
    "does no retirement work on steady frames with submeshes keyed from their world matrix, nor after an unrelated disposal ($queues)",
    async ({ frozen }) => {
        const { engine, scene, checks, counts, draws } = CreateKeyedGroups();
        // Not rendered: its submeshes are in no queue.
        const unrelated = CreateBox("unrelated", {}, scene);
        unrelated.setEnabled(false);
        try {
            scene.render();
            await scene.whenReadyAsync();
            scene.render();
            if (frozen) {
                scene.freezeActiveMeshes();
                scene.render();
            }
            checks.length = 0;
            counts.lookups = counts.evaluations = 0;
            for (let frame = 0; frame < 6; frame++) {
                if (frame === 3) {
                    // A disposal that concerns no queue, between two draws of the queues (which stay frozen in the second case).
                    unrelated.setIndices([0, 1, 2]);
                }
                draws.length = 0;
                scene.render();
                expect(draws).toEqual([
                    "material0 0+18",
                    "material0 18+18",
                    "transparent0 0+18",
                    "transparent0 18+18",
                    "material1 0+18",
                    "material1 18+18",
                    "transparent1 0+18",
                    "transparent1 18+18",
                ]);
            }
            // No queue is scanned, no disposed entry is looked up, and frozen active meshes are not evaluated again.
            expect(checks).toEqual([]);
            expect(counts.lookups).toBe(0);
            expect(counts.evaluations).toBe(frozen ? 0 : 6);
            expect(scene._activeMeshesFrozen).toBe(!!frozen);
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    }
);

it.each([
    {
        stage: "the opaque sort of the first group",
        observed: 0,
        drawn: ["material0 0+18", "material0 18+18", "transparent0 0+18", "transparent0 18+18", "material1 0+18", "material1 18+18"],
    },
    {
        stage: "the transparent sort of the first group",
        observed: 1,
        drawn: ["material0 0+18", "material0 18+18", "transparent0 0+18", "transparent0 18+18", "material1 0+18", "material1 18+18"],
    },
    {
        stage: "the opaque sort of the second group",
        observed: 2,
        drawn: ["material0 0+18", "material0 18+18", "transparent0 0+18", "transparent0 18+18", "material1 0+18", "material1 18+18"],
    },
])("touches only the queue that holds the retired entries, once, when a sort key observer retires a submesh during $stage", async ({ observed, drawn }) => {
    const { engine, scene, boxes, checks, counts, draws, state } = CreateKeyedGroups();
    try {
        scene.render();
        await scene.whenReadyAsync();
        scene.render();

        // The observer gives the last box drawn (the transparent queue of the second group) three indices, which retires its two submeshes.
        const last = boxes[3];
        const retired = [...last.subMeshes];
        let retirements = 0;
        const observer = boxes[observed].onAfterWorldMatrixUpdateObservable.add(() => {
            if (state.inTarget && retirements++ === 0) {
                last.setIndices([0, 1, 2]);
            }
        });
        boxes[observed].position.y = 1;
        checks.length = 0;
        counts.lookups = 0;
        draws.length = 0;
        scene.blockfreeActiveMeshesAndRenderingGroups = true;
        scene.render();
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        expect(retirements).toBe(1);
        expect(retired.every((sub) => sub._isDisposed)).toBe(true);
        // The retired entries are met where they would be drawn, whatever the stage that retired them: no other queue is scanned, drawn
        // already or not. Each of the two is looked up in its mesh for its key (it has no bounds), when met by the draw loop and when removed.
        expect(checks).toEqual(["target transparent 1"]);
        expect(counts.lookups).toBe(6);
        expect(draws).toEqual(drawn);

        // The following frames queue the replacement, with no check.
        boxes[observed].onAfterWorldMatrixUpdateObservable.remove(observer);
        checks.length = 0;
        counts.lookups = 0;
        for (let frame = 0; frame < 3; frame++) {
            draws.length = 0;
            scene.render();
            expect(draws).toEqual([...drawn, "transparent1 0+3"]);
        }
        expect(checks).toEqual([]);
        expect(counts.lookups).toBe(0);
    } finally {
        vi.restoreAllMocks();
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        scene.dispose();
        engine.dispose();
    }
});

// Order independent transparency: depth peeling returns the entries it does not handle, which the rendering group then draws.
// It captures that list before it draws, so an observer of one of its draws can retire an entry of the list.
const PeelingHandoffs = [
    { path: "the scene", bounds: true },
    { path: "the scene", bounds: false },
    { path: "a frame graph object renderer task", bounds: true },
    { path: "a frame graph object renderer task", bounds: false },
].flatMap((handoff) => [
    { ...handoff, reason: "gives its mesh fewer indices", retire: (mesh: Mesh) => mesh.setIndices([0, 1, 2]) },
    { ...handoff, reason: "gives its mesh more indices", retire: (mesh: Mesh) => mesh.setIndices([...mesh.getIndices()!, 0, 1, 2]) },
    { ...handoff, reason: "disposes its mesh", retire: (mesh: Mesh) => mesh.dispose() },
]);

it.each(PeelingHandoffs)(
    "draws no stale range from the list depth peeling excludes when a callback of the peeling $reason, through $path (retired submeshes with bounds: $bounds)",
    async ({ path, bounds, retire }) => {
        const { engine, scene, material } = CreateSortedScene(Material.MATERIAL_ALPHABLEND, null);
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((enabled) => enabled.map((value, index) => (value ? index + 1 : 0)));
        try {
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
            // Three transparent boxes, each with two partial submeshes. Those of the first one have no bounds: its key comes from its world matrix.
            const boxes = [3, 0, -3].map((x, index) => {
                const box = CreateBox(["far", "changed", "near"][index], {}, scene);
                box.material = material;
                box.position.x = x;
                box.alwaysSelectAsActiveMesh = true;
                const vertices = box.getTotalVertices();
                box.releaseSubMeshes();
                const createBounds = index === 1 ? bounds : index !== 0;
                new SubMesh(0, 0, vertices, 0, 18, box, undefined, createBounds);
                new SubMesh(0, 0, vertices, 18, 18, box, undefined, createBounds);
                return box;
            });
            const changed = boxes[1];
            const retired = [...changed.subMeshes];
            // Stands for depth peeling with every mesh excluded: the list is captured, then the peeling draws (here, only their callback runs).
            const excluded = new SmartArray<SubMesh>(8);
            let onPeel: Nullable<() => void> = null;
            const peel = (queue: SmartArray<SubMesh>) => {
                excluded.reset();
                for (let index = 0; index < queue.length; index++) {
                    excluded.push(queue.data[index]);
                }
                onPeel?.();
                return excluded;
            };
            const all = ["far 0+18", "far 18+18", "changed 0+18", "changed 18+18", "near 0+18", "near 18+18"];

            let render: () => string[];
            let dispose = () => {};
            if (path === "the scene") {
                Object.defineProperty(scene, "depthPeelingRenderer", { value: { render: peel, bind: () => {}, isReady: () => true }, configurable: true });
                Object.defineProperty(scene, "useOrderIndependentTransparency", { value: true, configurable: true });
                render = () => {
                    draws.length = 0;
                    rendered.length = 0;
                    scene.render();
                    return draws;
                };
            } else {
                // The task hands the transparent queue of a rendering group to its own peeling renderer, then the excluded list back to the group.
                const frameGraph = new FrameGraph(scene);
                const task = new FrameGraphObjectRendererTask("renderer", frameGraph, scene);
                vi.spyOn((task as any)._oitRenderer, "render").mockImplementation(peel as any);
                const group = new RenderingGroup(0, scene);
                dispose = () => {
                    task.dispose();
                    frameGraph.dispose();
                };
                scene.render();
                render = () => {
                    draws.length = 0;
                    rendered.length = 0;
                    group.prepare();
                    for (const box of boxes) {
                        if (!box.isDisposed()) {
                            for (const sub of box.subMeshes) {
                                group.dispatch(sub);
                            }
                        }
                    }
                    (task as any)._renderTransparentMeshesWithOIT(group._transparentSubMeshes, group);
                    return draws;
                };
            }
            try {
                render();
                await scene.whenReadyAsync();
                expect(render()).toEqual(all);

                // Keeps the queues filled when a mesh is disposed, as an application disposing many meshes at once does.
                scene.blockfreeActiveMeshesAndRenderingGroups = true;
                onPeel = () => retire(changed);
                expect(render()).toEqual(all.filter((draw) => !draw.startsWith("changed")));
                for (const sub of retired) {
                    expect(sub._isDisposed).toBe(true);
                    expect(!!sub.getBoundingInfo()).toBe(bounds);
                    expect(rendered).not.toContain(sub);
                }
                // The entries are gone from the list the group was handed.
                expect(excluded.data.slice(0, excluded.length).some((sub) => retired.includes(sub))).toBe(false);

                // The next frame queues what replaced them.
                onPeel = null;
                scene.blockfreeActiveMeshesAndRenderingGroups = false;
                const replaced = changed.isDisposed() ? [] : [`changed 0+${changed.getTotalIndices()}`];
                expect(render().slice().sort()).toEqual([...all.filter((draw) => !draw.startsWith("changed")), ...replaced].sort());
            } finally {
                dispose();
            }
        } finally {
            vi.restoreAllMocks();
            scene.blockfreeActiveMeshesAndRenderingGroups = false;
            scene.dispose();
            engine.dispose();
        }
    }
);

it("draws no retired submesh in the passes of depth peeling", () => {
    const { engine, scene, material } = CreateSortedScene(Material.MATERIAL_ALPHABLEND, null);
    vi.spyOn(engine, "buildTextureLayout").mockImplementation((enabled) => enabled.map((value, index) => (value ? index + 1 : 0)));
    try {
        const boxes = ["kept", "changed"].map((name) => {
            const box = CreateBox(name, {}, scene);
            box.material = material;
            return box;
        });
        const peeling = new ThinDepthPeelingRenderer(scene);
        const queue = new SmartArray<SubMesh>(4);
        const retired = boxes[1].subMeshes[0];
        queue.push(boxes[0].subMeshes[0]);
        queue.push(retired);
        const rendered: SubMesh[] = [];
        vi.spyOn(SubMesh.prototype, "render").mockImplementation(function (this: SubMesh) {
            rendered.push(this);
            return this;
        });

        (peeling as any)._renderSubMeshes(queue);
        expect(rendered).toEqual([boxes[0].subMeshes[0], retired]);

        // Retired between two passes, by an observer of a draw for instance.
        boxes[1].setIndices([0, 1, 2]);
        rendered.length = 0;
        (peeling as any)._renderSubMeshes(queue);
        expect(rendered).toEqual([boxes[0].subMeshes[0]]);
        peeling.dispose();
    } finally {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    }
});

// Frozen active meshes: the queues are kept from frame to frame and nothing dispatches the submeshes that replace a released one.
const FrozenQueues = [{ queue: "opaque, default material order", mode: Material.MATERIAL_OPAQUE, compare: null }, ...SortedQueues];
const FrozenReplacements = [
    { change: "indices of the same length", replace: (mesh: Mesh) => mesh.setIndices([...mesh.getIndices()!].reverse()), expected: ["changed 0+36"] },
    { change: "fewer indices", replace: (mesh: Mesh) => mesh.setIndices([0, 1, 2]), expected: ["changed 0+3"] },
    { change: "more indices", replace: (mesh: Mesh) => mesh.setIndices([...mesh.getIndices()!, 0, 1, 2]), expected: ["changed 0+39"] },
    { change: "two submeshes", replace: (mesh: Mesh) => mesh.subdivide(2), expected: ["changed 0+18", "changed 18+18"] },
];

it.each(
    FrozenQueues.flatMap((queue) =>
        FrozenReplacements.flatMap((replacement) =>
            [false, true].flatMap((freezeMeshes) => [
                { ...queue, ...replacement, freezeMeshes, when: "between two frames", duringRender: false },
                { ...queue, ...replacement, freezeMeshes, when: "after the queues are filled, in the frame", duringRender: true },
            ])
        )
    )
)(
    "keeps drawing a mesh of frozen active meshes that receives $change $when ($queue, freezeMeshes: $freezeMeshes)",
    async ({ mode, compare, replace, expected, duringRender, freezeMeshes }) => {
        const { engine, scene, material } = CreateSortedScene(mode, compare);
        try {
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
            let evaluations = 0;
            scene.onBeforeActiveMeshesEvaluationObservable.add(() => evaluations++);
            const refreshes = vi.spyOn(scene as any, "_dispatchReplacementSubMeshes");
            const lookups = vi.spyOn(SubMesh.prototype, "_isRetired");
            const [, changed] = [3, 0, -3].map((x) => {
                const mesh = CreateBox(x === 0 ? "changed" : x < 0 ? "near" : "far", {}, scene);
                mesh.material = material;
                mesh.position.x = x;
                return mesh;
            });
            const render = () => {
                draws.length = 0;
                rendered.length = 0;
                scene.render();
                return draws.slice().sort();
            };
            render();
            await scene.whenReadyAsync();
            // With freezeMeshes (the default) the draw state of each mesh is frozen too: such a mesh draws only the submeshes that were ready
            // when it was frozen, so the one whose submesh is released is unfrozen (the others and the list stay frozen).
            scene.freezeActiveMeshes(false, undefined, undefined, freezeMeshes);
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(render()).toEqual(["changed 0+36", "far 0+36", "near 0+36"]);
            evaluations = 0;
            expect(render()).toEqual(["changed 0+36", "far 0+36", "near 0+36"]);
            expect(evaluations).toBe(0);

            const retired = changed.subMeshes[0];
            const others = ["far 0+36", "near 0+36"];
            if (duringRender) {
                // The frozen queues hold the released entry for this frame: it is not drawn, and the others are.
                scene.onBeforeRenderingGroupObservable.addOnce(() => replace(changed));
                expect(render()).toEqual(others);
            } else {
                replace(changed);
            }
            expect(retired._isDisposed).toBe(true);

            // The replacement draws on the first frame that follows, and on the next ones, from frozen queues again.
            lookups.mockClear();
            refreshes.mockClear();
            evaluations = 0;
            for (let frame = 0; frame < 4; frame++) {
                expect(render()).toEqual([...expected, ...others].sort());
                expect(rendered).not.toContain(retired);
                for (const sub of changed.subMeshes) {
                    expect(rendered).toContain(sub);
                }
                if (frame === 0) {
                    // the frame that added the replacement removed the released entry from the queues, if no draw had met it yet
                    lookups.mockClear();
                }
            }
            // The replacement was added to the frozen queues once, without an evaluation of the active meshes; they stay frozen and the
            // frames after it look up no entry.
            expect(refreshes).toHaveBeenCalledTimes(1);
            expect(evaluations).toBe(0);
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(lookups).not.toHaveBeenCalled();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    }
);
