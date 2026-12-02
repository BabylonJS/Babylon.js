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
    "draws a mesh whose submeshes were kept across $setup, next to submeshes without bounds ($queue)",
    async ({ mode, compare, prepare, disposed }) => {
        const { engine, scene, material } = CreateSortedScene(mode, compare);
        try {
            const draws = new Map<string, number>();
            const originalRender = SubMesh.prototype.render;
            vi.spyOn(SubMesh.prototype, "render").mockImplementation(function (this: SubMesh, enableAlphaMode: boolean) {
                const name = this.getMesh().name;
                draws.set(name, (draws.get(name) ?? 0) + 1);
                return originalRender.call(this, enableAlphaMode);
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

            scene.render();
            await scene.whenReadyAsync();
            for (let frame = 0; frame < 2; frame++) {
                draws.clear();
                scene.render();
                expect(draws.get("kept")).toBe(kept.subMeshes.length);
                expect(draws.get("keyed")).toBe(2);
            }
            expect(kept.subMeshes.every((sub) => sub._isDisposed === disposed)).toBe(true);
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
        vi.spyOn(engine, "createIndexBuffer").mockImplementation(function (this: NullEngine, indices, updatable, label) {
            lineBuffers.push(Array.from(indices as ArrayLike<number>));
            return originalCreateIndexBuffer.call(this, indices, updatable, label);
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
    // The queue checks of the scene and of the target, named after the queue checked.
    const checks: string[] = [];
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
    return { engine, scene, boxes, checks, draws, state };
}

it.each([{ queues: "queues emptied each frame" }, { queues: "frozen active meshes", frozen: true }])(
    "checks no queue for retired entries on steady frames with submeshes keyed from their world matrix ($queues)",
    async ({ frozen }) => {
        const { engine, scene, checks, draws } = CreateKeyedGroups();
        try {
            scene.render();
            await scene.whenReadyAsync();
            scene.render();
            if (frozen) {
                scene.freezeActiveMeshes();
                scene.render();
            }
            checks.length = 0;
            for (let frame = 0; frame < 5; frame++) {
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
            expect(checks).toEqual([]);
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
        // The queue being keyed, then the ones not drawn yet. The depth only queue of the first group is already drawn.
        checked: ["target opaque 0", "target alphaTest 0", "target transparent 0", "target depthOnly 1", "target opaque 1", "target alphaTest 1", "target transparent 1"],
        drawn: ["material0 0+18", "material0 18+18", "transparent0 0+18", "transparent0 18+18", "material1 0+18", "material1 18+18"],
    },
    {
        stage: "the transparent sort of the first group",
        observed: 1,
        // The opaque and alpha test queues of the first group are already drawn: they are not checked again.
        checked: ["target transparent 0", "target depthOnly 1", "target opaque 1", "target alphaTest 1", "target transparent 1"],
        drawn: ["material0 0+18", "material0 18+18", "transparent0 0+18", "transparent0 18+18", "material1 0+18", "material1 18+18"],
    },
    {
        stage: "the opaque sort of the second group",
        observed: 2,
        checked: ["target opaque 1", "target alphaTest 1", "target transparent 1"],
        drawn: ["material0 0+18", "material0 18+18", "transparent0 0+18", "transparent0 18+18", "material1 0+18", "material1 18+18"],
    },
])("checks only the queues still to draw, once, when a sort key observer retires a submesh during $stage", async ({ observed, checked, drawn }) => {
    const { engine, scene, boxes, checks, draws, state } = CreateKeyedGroups();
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
        draws.length = 0;
        scene.blockfreeActiveMeshesAndRenderingGroups = true;
        scene.render();
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        expect(retirements).toBe(1);
        expect(retired.every((sub) => sub._isDisposed)).toBe(true);
        expect(checks).toEqual(checked);
        expect(draws).toEqual(drawn);

        // The following frames queue the replacement, with no check.
        boxes[observed].onAfterWorldMatrixUpdateObservable.remove(observer);
        checks.length = 0;
        for (let frame = 0; frame < 3; frame++) {
            draws.length = 0;
            scene.render();
            expect(draws).toEqual([...drawn, "transparent1 0+3"]);
        }
        expect(checks).toEqual([]);
    } finally {
        vi.restoreAllMocks();
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        scene.dispose();
        engine.dispose();
    }
});
