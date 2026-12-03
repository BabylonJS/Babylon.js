import { expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FrameGraphObjectRendererTask } from "core/FrameGraph/Tasks/Rendering/objectRendererTask";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { SubMesh } from "core/Meshes/subMesh";
import { SmartArray } from "core/Misc/smartArray";
import { DepthRenderer } from "core/Rendering/depthRenderer";
import { RenderingGroup } from "core/Rendering/renderingGroup";
import { type RenderingManager } from "core/Rendering/renderingManager";
import { ThinDepthPeelingRenderer } from "core/Rendering/thinDepthPeelingRenderer";
import "core/Engines/Extensions/engine.multiRender";
import { Scene } from "core/scene";

// What a mesh does to its submeshes when its geometry changes: the ones it had are released (disposed and no longer its submeshes).
const Replacements = [
    { change: "indices of the same length", replace: (mesh: Mesh) => mesh.setIndices([...mesh.getIndices()!].reverse()), expected: ["changed 0+36"] },
    { change: "fewer indices", replace: (mesh: Mesh) => mesh.setIndices([0, 1, 2]), expected: ["changed 0+3"] },
    { change: "more indices", replace: (mesh: Mesh) => mesh.setIndices([...mesh.getIndices()!, 0, 1, 2]), expected: ["changed 0+39"] },
    { change: "two submeshes", replace: (mesh: Mesh) => mesh.subdivide(2), expected: ["changed 0+18", "changed 18+18"] },
];

// Three boxes, "far", "changed" and "near" from the camera, and a record of what the engine is asked to draw and of the submeshes rendered.
function CreateRecordedScene(mode = Material.MATERIAL_OPAQUE) {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera("eye", new Vector3(-10, 0, 0), scene);
    camera.setTarget(Vector3.Zero());
    const material = new StandardMaterial("material", scene);
    material.transparencyMode = mode;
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
    const boxes = [3, 0, -3].map((x) => {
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
    const dispose = () => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    };
    return { engine, scene, camera, material, boxes, changed: boxes[1], draws, rendered, render, dispose };
}

const All = ["changed 0+36", "far 0+36", "near 0+36"];
const Others = ["far 0+36", "near 0+36"];

// A frame graph with one object renderer task that draws the boxes to a texture, built in the null engine (which creates no GPU texture).
async function AddFrameGraphAsync(recorded: ReturnType<typeof CreateRecordedScene>) {
    const { engine, scene, camera, boxes } = recorded;
    vi.spyOn(engine, "buildTextureLayout").mockImplementation((enabled) => enabled.map((value, index) => (value ? index + 1 : 0)));
    vi.spyOn(engine, "_createInternalTexture").mockImplementation((_size, _options, _delay, source) => new InternalTexture(engine, source ?? InternalTextureSource.RenderTarget));
    vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
        const target = new RenderTargetWrapper(true, false, size, engine);
        target.setTextures(Array.from({ length: options.textureCount ?? 1 }, () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)));
        return target;
    });
    const frameGraph = new FrameGraph(scene);
    const color = frameGraph.textureManager.createRenderTargetTexture("color", {
        size: { width: 64, height: 64 },
        options: {
            createMipMaps: false,
            types: [Constants.TEXTURETYPE_UNSIGNED_BYTE],
            formats: [Constants.TEXTUREFORMAT_RGBA],
            samples: 1,
            useSRGBBuffers: [false],
            creationFlags: [0],
            labels: ["color"],
        },
        sizeIsPercentage: false,
    });
    const task = new FrameGraphObjectRendererTask("objects", frameGraph, scene);
    task.targetTexture = color;
    task.camera = camera;
    task.objectList = { meshes: boxes, particleSystems: [] };
    frameGraph.addTask(task);
    await frameGraph.buildAsync(false);
    scene.frameGraph = frameGraph;
    return { frameGraph, task, renderer: task.objectRenderer };
}

it.each(
    Replacements.flatMap((replacement) =>
        [false, true].flatMap((freezeMeshes) => [
            { ...replacement, freezeMeshes, when: "between two frames", duringRender: false },
            { ...replacement, freezeMeshes, when: "after the queues are filled, in the frame", duringRender: true },
        ])
    )
)(
    "fills the frozen queues of a frame graph object renderer again when a mesh receives $change $when (freezeMeshes: $freezeMeshes)",
    async ({ replace, expected, freezeMeshes, duringRender }) => {
        const recorded = CreateRecordedScene();
        const { scene, changed, rendered, render } = recorded;
        try {
            const { frameGraph, renderer } = await AddFrameGraphAsync(recorded);
            const fills = vi.spyOn(renderer.renderingManager, "reset");
            const lookups = vi.spyOn(SubMesh.prototype, "_isRetired");
            render();
            await scene.whenReadyAsync();
            expect(render()).toEqual(All);

            scene.freezeActiveMeshes(false, undefined, undefined, freezeMeshes);
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(renderer._isFrozen).toBe(true);
            fills.mockClear();
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(All);
            }
            // frozen: the queues are kept from frame to frame
            expect(fills).not.toHaveBeenCalled();

            const retired = [...changed.subMeshes];
            if (duringRender) {
                // The frozen queues hold the released entry for this frame: it is not drawn, and the others are.
                scene.onBeforeRenderingGroupObservable.addOnce(() => replace(changed));
                expect(render()).toEqual(Others);
                expect(fills).not.toHaveBeenCalled();
            } else {
                replace(changed);
            }

            // The replacement draws on the first frame that follows and on the next ones, without an unfreeze: the queues were filled once.
            lookups.mockClear();
            for (let frame = 0; frame < 4; frame++) {
                expect(render()).toEqual([...expected, ...Others].sort());
                for (const sub of retired) {
                    expect(rendered).not.toContain(sub);
                }
                for (const sub of changed.subMeshes) {
                    expect(rendered).toContain(sub);
                }
            }
            expect(fills).toHaveBeenCalledTimes(1);
            expect(lookups).not.toHaveBeenCalled();
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(renderer._isFrozen).toBe(true);

            scene.frameGraph = null;
            frameGraph.dispose();
        } finally {
            recorded.dispose();
        }
    }
);

it.each([
    { path: "the scene", frameGraph: false, freezeMeshes: true },
    { path: "the scene", frameGraph: false, freezeMeshes: false },
    { path: "a frame graph object renderer", frameGraph: true, freezeMeshes: true },
    { path: "a frame graph object renderer", frameGraph: true, freezeMeshes: false },
])(
    "fills frozen queues once per frame, and keeps them frozen, when an application replaces several submeshes on every frame, through $path (freezeMeshes: $freezeMeshes)",
    async ({ frameGraph: useFrameGraph, freezeMeshes }) => {
        const recorded = CreateRecordedScene();
        const { scene, boxes, render } = recorded;
        try {
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            let evaluations = 0;
            scene.onBeforeActiveMeshesEvaluationObservable.add(() => evaluations++);
            const fills = vi.spyOn((graph ? graph.renderer.renderingManager : scene.renderingManager) as RenderingManager, "reset");
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes(false, undefined, undefined, freezeMeshes);
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(render()).toEqual(All);

            const count = () => (graph ? fills.mock.calls.length : evaluations);
            const clear = () => {
                fills.mockClear();
                evaluations = 0;
            };
            // Steady frames first: nothing is evaluated or filled.
            clear();
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(All);
            }
            expect(count()).toBe(0);
            expect(fills).not.toHaveBeenCalled();

            // Each frame: the three boxes get new indices, one of them twice, and one is cut in two and merged back. Ten submeshes are released,
            const lengths = [36, 30, 24, 18, 12];
            for (const length of lengths) {
                clear();
                const released = scene._releasedSubMeshCount;
                for (const box of boxes) {
                    box.setIndices(box.getIndices()!.slice(0, length));
                }
                boxes[0].setIndices([...boxes[0].getIndices()!].reverse());
                boxes[1].subdivide(2);
                boxes[1].subdivide(1);
                // only the three that were dispatched count: the others were never queued
                expect(scene._releasedSubMeshCount - released).toBe(3);
                expect(render()).toEqual([`changed 0+${length}`, `far 0+${length}`, `near 0+${length}`]);
                expect(count()).toBe(1);
                expect(scene._activeMeshesFrozen).toBe(true);
                if (graph) {
                    expect(graph.renderer._isFrozen).toBe(true);
                }
            }

            // The application stops: the queues are frozen as before, at no cost.
            clear();
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(["changed 0+12", "far 0+12", "near 0+12"]);
            }
            expect(count()).toBe(0);
            expect(fills).not.toHaveBeenCalled();
            expect(scene._activeMeshesFrozen).toBe(true);

            if (graph) {
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
        } finally {
            recorded.dispose();
        }
    }
);

// A comparer of the application: it reads what a real one reads (bounds, material, mesh) from every submesh it is given.
function CreateApplicationComparer(given: Set<SubMesh>) {
    return (a: SubMesh, b: SubMesh) => {
        given.add(a);
        given.add(b);
        if (a._isDisposed || b._isDisposed) {
            throw new Error("the comparer was given a disposed submesh");
        }
        a.getMaterial()!.needAlphaBlendingForMesh(a.getMesh());
        return b.getBoundingInfo().boundingSphere.centerWorld.x - a.getBoundingInfo().boundingSphere.centerWorld.x;
    };
}

const ComparedQueues = [
    { queue: "opaque", mode: Material.MATERIAL_OPAQUE },
    { queue: "alpha test", mode: Material.MATERIAL_ALPHATEST },
    { queue: "transparent", mode: Material.MATERIAL_ALPHABLEND },
];
const Releases = [...Replacements, { change: "a dispose", replace: (mesh: Mesh) => mesh.dispose(), expected: [] as string[] }];

it.each(ComparedQueues.flatMap((queue) => Releases.map((release) => ({ ...queue, ...release }))))(
    "gives a custom comparer of the $queue queue no submesh released after the queues were filled, when a mesh receives $change",
    async ({ mode, replace, expected }) => {
        const recorded = CreateRecordedScene(mode);
        const { scene, changed, rendered, render } = recorded;
        try {
            const given = new Set<SubMesh>();
            const comparer = CreateApplicationComparer(given);
            scene.setRenderingOrder(0, comparer, comparer, comparer);
            const passes = vi.spyOn(RenderingGroup as any, "_RemoveRetired");
            render();
            await scene.whenReadyAsync();
            // sorted by the comparer: far to near
            render();
            expect(recorded.draws).toEqual(["far 0+36", "changed 0+36", "near 0+36"]);

            // Steady frames, and the disposal of a submesh no queue ever held: no queue is read for the comparer.
            passes.mockClear();
            for (let frame = 0; frame < 5; frame++) {
                if (frame === 2) {
                    const unrelated = CreateBox("unrelated", {}, scene);
                    unrelated.setEnabled(false);
                    unrelated.setIndices([0, 1, 2]);
                    unrelated.dispose();
                }
                expect(render()).toEqual(All);
            }
            expect(passes).not.toHaveBeenCalled();

            const retired = [...changed.subMeshes];
            given.clear();
            // Keeps the queues filled when a mesh is disposed, as an application disposing many meshes at once does.
            scene.blockfreeActiveMeshesAndRenderingGroups = true;
            scene.onBeforeRenderingGroupObservable.addOnce(() => replace(changed));
            expect(render()).toEqual(Others);
            scene.blockfreeActiveMeshesAndRenderingGroups = false;
            for (const sub of retired) {
                expect(sub._isDisposed).toBe(true);
                expect(given.has(sub)).toBe(false);
                expect(rendered).not.toContain(sub);
            }
            expect(given.size).toBe(2);
            // one pass over the queue the comparer sorts, for this release
            expect(passes).toHaveBeenCalledTimes(1);

            // The next frames sort and draw what replaced it, and read no queue for the comparer.
            passes.mockClear();
            for (let frame = 0; frame < 3; frame++) {
                given.clear();
                expect(render()).toEqual([...expected, ...Others].sort());
                expect(given.size).toBe(changed.isDisposed() ? 2 : 2 + changed.subMeshes.length);
            }
            expect(passes).not.toHaveBeenCalled();
        } finally {
            scene.blockfreeActiveMeshesAndRenderingGroups = false;
            recorded.dispose();
        }
    }
);

it.each(Releases)("gives a custom comparer no submesh released by a world matrix observer run for a sort key, when a mesh receives $change", async ({ replace }) => {
    const recorded = CreateRecordedScene(Material.MATERIAL_ALPHABLEND);
    const { scene, camera, boxes, changed } = recorded;
    try {
        const given = new Set<SubMesh>();
        const comparer = (a: SubMesh, b: SubMesh) => {
            given.add(a);
            given.add(b);
            if (a._isDisposed || b._isDisposed) {
                throw new Error("the comparer was given a disposed submesh");
            }
            return a._distanceToCamera - b._distanceToCamera;
        };
        // The submeshes of the first box have no bounds: the transparent queue computes their key from the world matrix of the box.
        const keyed = boxes[0];
        const vertices = keyed.getTotalVertices();
        keyed.releaseSubMeshes();
        new SubMesh(0, 0, vertices, 0, 18, keyed, undefined, false);
        new SubMesh(0, 0, vertices, 18, 18, keyed, undefined, false);
        for (const box of boxes) {
            box.alwaysSelectAsActiveMesh = true;
        }
        // A custom render target renders before the scene evaluates its active meshes: the sort computes the matrix of the keyed box.
        const target = new RenderTargetTexture("target", 16, scene);
        target.activeCamera = camera;
        target.renderList = boxes;
        target.setRenderingOrder(0, comparer, comparer, comparer);
        scene.customRenderTargets.push(target);
        let inTarget = false;
        target.onBeforeRenderObservable.add(() => (inTarget = true));
        target.onAfterRenderObservable.add(() => (inTarget = false));
        scene.render();
        await scene.whenReadyAsync();
        scene.render();

        const retired = [...changed.subMeshes];
        let retirements = 0;
        keyed.onAfterWorldMatrixUpdateObservable.add(() => {
            if (inTarget && retirements === 0) {
                retirements++;
                replace(changed);
            }
        });
        keyed.position.y = 1;
        given.clear();
        const targetDraws: string[] = [];
        target.onBeforeRenderObservable.addOnce(() => (recorded.draws.length = 0));
        target.onAfterRenderObservable.addOnce(() => targetDraws.push(...recorded.draws));
        scene.blockfreeActiveMeshesAndRenderingGroups = true;
        scene.render();
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        expect(retirements).toBe(1);
        for (const sub of retired) {
            expect(sub._isDisposed).toBe(true);
            expect(given.has(sub)).toBe(false);
        }
        expect(targetDraws.slice().sort()).toEqual(["far 0+18", "far 18+18", "near 0+36"]);
    } finally {
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        recorded.dispose();
    }
});

// With maintainStateBetweenFrames the queues of the target are never filled again. The disposal of a mesh empties them (freeRenderingGroups),
// so only the replacements are run on them.
it.each([
    ...Releases.map((release) => ({ ...release, queues: "queues emptied each frame", maintained: false, when: "after the queues are filled", duringRender: true })),
    ...Replacements.flatMap((release) => [
        { ...release, queues: "queues kept between frames", maintained: true, when: "after the queues are filled", duringRender: true },
        { ...release, queues: "queues kept between frames", maintained: true, when: "between two frames", duringRender: false },
    ]),
])("hands a custom render function no submesh released $when, when a mesh receives $change ($queues)", async ({ replace, expected, maintained, duringRender }) => {
    const recorded = CreateRecordedScene();
    const { scene, camera, boxes, changed } = recorded;
    try {
        // A second material so that two queues of the group are filled.
        const blended = new StandardMaterial("blended", scene);
        blended.transparencyMode = Material.MATERIAL_ALPHABLEND;
        boxes[2].material = blended;
        const target = new RenderTargetTexture("target", 16, scene);
        target.activeCamera = camera;
        target.renderList = boxes;
        scene.customRenderTargets.push(target);
        // The function of the application: it reads every entry of the four queues and draws them itself.
        const handed: SubMesh[] = [];
        const drawn: string[] = [];
        target.customRenderFunction = (...queues: SmartArray<SubMesh>[]) => {
            for (const queue of queues) {
                for (let index = 0; index < queue.length; index++) {
                    const sub = queue.data[index];
                    handed.push(sub);
                    if (sub._isDisposed) {
                        throw new Error("the render function was handed a disposed submesh");
                    }
                    sub.getBoundingInfo().boundingSphere.centerWorld.length();
                    sub.getMaterial()!.needAlphaBlendingForMesh(sub.getMesh());
                    expect(sub.indexStart + sub.indexCount).toBeLessThanOrEqual(sub.getMesh().getTotalIndices());
                    drawn.push(`${sub.getMesh().name} ${sub.indexStart}+${sub.indexCount}`);
                }
            }
        };
        const passes = vi.spyOn(RenderingGroup as any, "_RemoveRetired");
        const render = () => {
            handed.length = 0;
            drawn.length = 0;
            scene.render();
            return drawn.slice().sort();
        };
        render();
        await scene.whenReadyAsync();
        expect(render()).toEqual(All);
        (target as any)._objectRenderer.renderingManager.maintainStateBetweenFrames = maintained;
        expect(render()).toEqual(All);

        // Steady frames, and the disposal of a submesh no queue ever held: no queue is read before the function.
        passes.mockClear();
        for (let frame = 0; frame < 5; frame++) {
            if (frame === 2) {
                const unrelated = CreateBox("unrelated", {}, scene);
                unrelated.setEnabled(false);
                unrelated.setIndices([0, 1, 2]);
            }
            expect(render()).toEqual(All);
        }
        expect(passes).not.toHaveBeenCalled();

        const retired = [...changed.subMeshes];
        // Keeps the queues filled when a mesh is disposed, as an application disposing many meshes at once does.
        scene.blockfreeActiveMeshesAndRenderingGroups = !maintained;
        if (duringRender) {
            // the first rendering group of the frame is the one of the target
            scene.onBeforeRenderingGroupObservable.addOnce(() => replace(changed));
        } else {
            replace(changed);
        }
        // Kept queues take a submesh no rendering manager dispatched yet: the target, rendered first, takes the replacement made between
        // two frames, while the one made in the frame is dispatched by the scene first and never enters the kept queues of the target.
        const replaced = [...expected, ...Others].sort();
        expect(render()).toEqual(maintained && !duringRender ? replaced : Others);
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        for (const sub of retired) {
            expect(sub._isDisposed).toBe(true);
            expect(handed).not.toContain(sub);
        }
        // The four queues of the group of the target are read once for this release; the groups of the scene, which draw their queues
        // themselves, read theirs only where they meet the entry.
        const targetPasses = passes.mock.calls.length;
        expect(targetPasses).toBeGreaterThanOrEqual(4);
        expect(targetPasses).toBeLessThanOrEqual(5);

        // The next frames: no queue is read before the function.
        passes.mockClear();
        for (let frame = 0; frame < 3; frame++) {
            expect(render()).toEqual(maintained && duringRender ? Others : replaced);
        }
        expect(passes).not.toHaveBeenCalled();
    } finally {
        scene.blockfreeActiveMeshesAndRenderingGroups = false;
        recorded.dispose();
    }
});

it.each(Replacements.flatMap((replacement) => [false, true].map((freezeMeshes) => ({ ...replacement, freezeMeshes }))))(
    "completes the frame and draws the replacement when a world matrix observer of a frozen active mesh gives another one $change (freezeMeshes: $freezeMeshes)",
    async ({ replace, expected, freezeMeshes }) => {
        const recorded = CreateRecordedScene();
        const { scene, boxes, changed, rendered, render } = recorded;
        try {
            let evaluations = 0;
            scene.onBeforeActiveMeshesEvaluationObservable.add(() => evaluations++);
            render();
            await scene.whenReadyAsync();
            scene.freezeActiveMeshes(false, undefined, undefined, freezeMeshes);
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(render()).toEqual(All);
            // The scene computes the world matrices of its frozen active meshes in the order of the list: the observer of the first one
            // runs while the list is read, before the matrix of the mesh it changes is computed.
            const active = scene.getActiveMeshes();
            expect(active.data.slice(0, active.length)).toEqual(boxes);
            const retired = [...changed.subMeshes];
            let runs = 0;
            boxes[0].onAfterWorldMatrixUpdateObservable.add(() => {
                if (runs++ === 0) {
                    replace(changed);
                }
            });
            boxes[0].position.y = 1;
            evaluations = 0;
            // The frame completes: the list is not cleared under the loop, and the released entry is not drawn.
            expect(render()).toEqual(Others);
            expect(runs).toBe(1);
            expect(evaluations).toBe(0);
            expect(active.length).toBe(3);

            for (let frame = 0; frame < 4; frame++) {
                expect(render()).toEqual([...expected, ...Others].sort());
                for (const sub of retired) {
                    expect(rendered).not.toContain(sub);
                }
            }
            expect(evaluations).toBe(1);
            expect(scene._activeMeshesFrozen).toBe(true);
        } finally {
            recorded.dispose();
        }
    }
);

it("gives the depth renderer, which draws the queues of its target itself, no submesh released after they were filled", async () => {
    const recorded = CreateRecordedScene();
    const { scene, camera, changed, draws } = recorded;
    try {
        const depth = new DepthRenderer(scene, undefined, camera);
        const map = depth.getDepthMap();
        scene.customRenderTargets.push(map);
        const depthDraws: string[] = [];
        let start = 0;
        map.onBeforeRenderObservable.add(() => (start = draws.length));
        map.onAfterRenderObservable.add(() => depthDraws.push(...draws.slice(start).map((draw) => draw.slice(draw.indexOf(" ") + 1))));
        const render = () => {
            depthDraws.length = 0;
            recorded.render();
            return depthDraws;
        };
        render();
        await scene.whenReadyAsync();
        for (let frame = 0; frame < 20 && render().length !== 3; frame++) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        expect(render()).toEqual(["0+36", "0+36", "0+36"]);

        // The first rendering group of the frame is the one of the depth map: its queues are filled, the box gets three indices.
        scene.onBeforeRenderingGroupObservable.addOnce(() => changed.setIndices([0, 1, 2]));
        expect(render()).toEqual(["0+36", "0+36"]);
        expect(render().slice().sort()).toEqual(["0+3", "0+36", "0+36"]);
        depth.dispose();
    } finally {
        recorded.dispose();
    }
});

it("removes the released submeshes from a transparent queue kept between frames that depth peeling reads", () => {
    const recorded = CreateRecordedScene(Material.MATERIAL_ALPHABLEND);
    const { engine, scene, boxes, changed } = recorded;
    vi.spyOn(engine, "buildTextureLayout").mockImplementation((enabled) => enabled.map((value, index) => (value ? index + 1 : 0)));
    try {
        const peeling = new ThinDepthPeelingRenderer(scene);
        vi.spyOn(peeling, "isReady").mockReturnValue(true);
        // Every mesh is excluded from the peeling: it only sorts the queue into its lists, and returns the excluded one.
        for (const box of boxes) {
            peeling.addExcludedMesh(box);
        }
        vi.spyOn(peeling as any, "_noTransparentMeshes").mockImplementation(() => {});
        // The transparent queue of a rendering manager with maintainStateBetweenFrames: only the submeshes not dispatched yet are added.
        const queue = new SmartArray<SubMesh>(4);
        const dispatch = () => {
            for (const box of boxes) {
                for (const sub of box.subMeshes) {
                    if (!sub._wasDispatched) {
                        sub._wasDispatched = true;
                        queue.push(sub);
                    }
                }
            }
        };
        const names = (list: SmartArray<SubMesh>) => list.data.slice(0, list.length).map((sub) => `${sub.getMesh().name} ${sub.indexStart}+${sub.indexCount}`);
        dispatch();
        expect(names(peeling.render(queue))).toEqual(["far 0+36", "changed 0+36", "near 0+36"]);
        const lookups = vi.spyOn(SubMesh.prototype, "_isRetired");
        for (let frame = 0; frame < 3; frame++) {
            peeling.render(queue);
        }
        expect(lookups).not.toHaveBeenCalled();

        for (const length of [33, 30, 27, 24, 21]) {
            changed.setIndices(changed.getIndices()!.slice(0, length));
            dispatch();
            expect(names(peeling.render(queue))).toEqual(["far 0+36", "near 0+36", `changed 0+${length}`]);
            // the queue does not grow: the released entry left it
            expect(queue.length).toBe(3);
            expect(names(queue)).toEqual(["far 0+36", "near 0+36", `changed 0+${length}`]);
        }
        lookups.mockClear();
        for (let frame = 0; frame < 3; frame++) {
            peeling.render(queue);
        }
        expect(lookups).not.toHaveBeenCalled();
        peeling.dispose();
    } finally {
        recorded.dispose();
    }
});

it("finds the submeshes optimizeIndices restores without a search of the submeshes of their mesh", async () => {
    const recorded = CreateRecordedScene();
    const { scene, changed, render } = recorded;
    try {
        changed.subdivide(12);
        const original = [...changed.subMeshes];
        render();
        await scene.whenReadyAsync();
        const all = ["far 0+36", "near 0+36", ...original.map((sub) => `changed ${sub.indexStart}+3`)].sort();
        expect(render()).toEqual(all);

        // optimizeIndices disposes the submeshes for its geometry change and puts the same ones back
        await new Promise<void>((resolve) => changed.optimizeIndices(() => resolve()));
        const subMeshes = changed.subMeshes;
        expect(subMeshes).toEqual(original);
        expect(subMeshes.every((sub) => sub._isDisposed)).toBe(true);
        const searches = vi.spyOn(subMeshes, "indexOf");
        for (let frame = 0; frame < 4; frame++) {
            expect(render()).toEqual(all);
        }
        expect(searches).not.toHaveBeenCalled();

        // An array reordered since: the entries are still found, by the search.
        subMeshes.reverse();
        expect(render()).toEqual(all);
        expect(searches).toHaveBeenCalled();
        expect(subMeshes.every((sub) => !sub._isRetired())).toBe(true);
    } finally {
        recorded.dispose();
    }
});
