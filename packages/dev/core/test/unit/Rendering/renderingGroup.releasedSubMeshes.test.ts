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
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { type Mesh } from "core/Meshes/mesh";
import "core/Meshes/instancedMesh";
import { SubMesh } from "core/Meshes/subMesh";
import { SmartArray } from "core/Misc/smartArray";
import { DepthRenderer } from "core/Rendering/depthRenderer";
import "core/Rendering/boundingBoxRenderer";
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
async function AddFrameGraphAsync(recorded: ReturnType<typeof CreateRecordedScene>, taskCount = 1) {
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
    const tasks: FrameGraphObjectRendererTask[] = [];
    for (let index = 0; index < taskCount; index++) {
        const task = new FrameGraphObjectRendererTask(`objects${index}`, frameGraph, scene);
        task.targetTexture = color;
        task.camera = camera;
        task.objectList = { meshes: boxes, particleSystems: [] };
        frameGraph.addTask(task);
        tasks.push(task);
    }
    await frameGraph.buildAsync(false);
    scene.frameGraph = frameGraph;
    return { frameGraph, task: tasks[0], renderer: tasks[0].objectRenderer, tasks };
}

it.each(
    Replacements.flatMap((replacement) =>
        [false, true].flatMap((freezeMeshes) =>
            [false, true].flatMap((flagsReset) => [
                { ...replacement, freezeMeshes, flagsReset, when: "between two frames", duringRender: false },
                { ...replacement, freezeMeshes, flagsReset, when: "after the queues are filled, in the frame", duringRender: true },
            ])
        )
    )
)(
    "adds the replacement to the frozen queues of a frame graph object renderer when a mesh receives $change $when (freezeMeshes: $freezeMeshes, dispatch flags reset first: $flagsReset)",
    async ({ replace, expected, freezeMeshes, flagsReset, duringRender }) => {
        const recorded = CreateRecordedScene();
        const { scene, changed, rendered, render } = recorded;
        try {
            const { frameGraph, renderer } = await AddFrameGraphAsync(recorded);
            const fills = vi.spyOn(renderer.renderingManager, "reset");
            const refreshes = vi.spyOn(renderer as any, "_dispatchReplacementSubMeshes");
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
            if (flagsReset) {
                // Another rendering manager turns maintainStateBetweenFrames off: that clears the dispatch flag of every submesh of the scene.
                scene.renderingManager.maintainStateBetweenFrames = true;
                scene.renderingManager.maintainStateBetweenFrames = false;
                expect(retired.some((sub) => sub._wasDispatched)).toBe(false);
            }
            if (duringRender) {
                // The frozen queues hold the released entry for this frame: it is not drawn, and the others are.
                scene.onBeforeRenderingGroupObservable.addOnce(() => replace(changed));
                expect(render()).toEqual(Others);
                expect(fills).not.toHaveBeenCalled();
            } else {
                replace(changed);
            }

            // The replacement draws on the first frame that follows and on the next ones, without an unfreeze: it was added to the queues
            // once, and the entries of the other meshes were kept (the queues are not emptied).
            refreshes.mockClear();
            for (let frame = 0; frame < 4; frame++) {
                expect(render()).toEqual([...expected, ...Others].sort());
                for (const sub of retired) {
                    expect(rendered).not.toContain(sub);
                }
                for (const sub of changed.subMeshes) {
                    expect(rendered).toContain(sub);
                }
                if (frame === 0) {
                    // the frame that added the replacement removed the released entry from the queues, if no draw had met it yet
                    lookups.mockClear();
                }
            }
            expect(refreshes).toHaveBeenCalledTimes(1);
            expect(fills).not.toHaveBeenCalled();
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
    "adds the replacements to frozen queues once per frame, and keeps them frozen, when an application replaces several submeshes on every frame, through $path (freezeMeshes: $freezeMeshes)",
    async ({ frameGraph: useFrameGraph, freezeMeshes }) => {
        const recorded = CreateRecordedScene();
        const { scene, boxes, render } = recorded;
        try {
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            let evaluations = 0;
            scene.onBeforeActiveMeshesEvaluationObservable.add(() => evaluations++);
            const manager = (graph ? graph.renderer.renderingManager : scene.renderingManager) as RenderingManager;
            const fills = vi.spyOn(manager, "reset");
            const refreshes = vi.spyOn((graph ? graph.renderer : scene) as any, "_dispatchReplacementSubMeshes");
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes(false, undefined, undefined, freezeMeshes);
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(render()).toEqual(All);

            // The frozen queues are never emptied, nor the active meshes evaluated again: the replacements are added to the queues.
            const count = () => {
                expect(fills).not.toHaveBeenCalled();
                expect(evaluations).toBe(0);
                return refreshes.mock.calls.length;
            };
            const clear = () => {
                fills.mockClear();
                refreshes.mockClear();
                evaluations = 0;
            };
            // Steady frames first: nothing is evaluated or filled.
            clear();
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(All);
            }
            expect(count()).toBe(0);

            // Each frame: the three boxes get new indices, one of them twice, and one is cut in two and merged back. Ten submeshes are released,
            const lengths = [36, 30, 24, 18, 12];
            for (const length of lengths) {
                clear();
                const released = scene._releasedSubMeshCounts[manager._releaseBit];
                for (const box of boxes) {
                    box.setIndices(box.getIndices()!.slice(0, length));
                }
                boxes[0].setIndices([...boxes[0].getIndices()!].reverse());
                boxes[1].subdivide(2);
                boxes[1].subdivide(1);
                // only the three that were dispatched count: the others were never queued
                expect(scene._releasedSubMeshCounts[manager._releaseBit] - released).toBe(3);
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

it.each(ComparedQueues.flatMap((queue) => Releases.flatMap((release) => [false, true].map((flagsReset) => ({ ...queue, ...release, flagsReset })))))(
    "gives a custom comparer of the $queue queue no submesh released after the queues were filled, when a mesh receives $change (dispatch flags reset first: $flagsReset)",
    async ({ mode, replace, expected, flagsReset }) => {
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
            scene.onBeforeRenderingGroupObservable.addOnce(() => {
                if (flagsReset) {
                    // what turning maintainStateBetweenFrames off on any rendering manager does to every submesh of the scene
                    scene.renderingManager.restoreDispachedFlags();
                }
                replace(changed);
            });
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
it.each(
    [
        ...Releases.map((release) => ({ ...release, queues: "queues emptied each frame", maintained: false, when: "after the queues are filled", duringRender: true })),
        ...Replacements.flatMap((release) => [
            { ...release, queues: "queues kept between frames", maintained: true, when: "after the queues are filled", duringRender: true },
            { ...release, queues: "queues kept between frames", maintained: true, when: "between two frames", duringRender: false },
        ]),
    ]
        // (Between two frames, a reset of the flags makes a rendering manager that keeps its queues dispatch every submesh again.)
        .flatMap((variant) => (variant.maintained && !variant.duringRender ? [false] : [false, true]).map((flagsReset) => ({ ...variant, flagsReset })))
)(
    "hands a custom render function no submesh released $when, when a mesh receives $change ($queues, dispatch flags reset first: $flagsReset)",
    async ({ replace, expected, maintained, duringRender, flagsReset }) => {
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
            target.customRenderFunction = (opaque: SmartArray<SubMesh>, alphaTest: SmartArray<SubMesh>, transparent: SmartArray<SubMesh>, depthOnly: SmartArray<SubMesh>) => {
                for (const queue of [opaque, alphaTest, transparent, depthOnly]) {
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
            const release = () => {
                if (flagsReset) {
                    // what turning maintainStateBetweenFrames off on any rendering manager does to every submesh of the scene
                    scene.renderingManager.restoreDispachedFlags();
                }
                replace(changed);
            };
            if (duringRender) {
                // the first rendering group of the frame is the one of the target
                scene.onBeforeRenderingGroupObservable.addOnce(release);
            } else {
                release();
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
    }
);

it.each(Replacements.flatMap((replacement) => [false, true].map((freezeMeshes) => ({ ...replacement, freezeMeshes }))))(
    "completes the frame and draws the replacement when a world matrix observer of a frozen active mesh gives another one $change (freezeMeshes: $freezeMeshes)",
    async ({ replace, expected, freezeMeshes }) => {
        const recorded = CreateRecordedScene();
        const { scene, boxes, changed, rendered, render } = recorded;
        try {
            let evaluations = 0;
            scene.onBeforeActiveMeshesEvaluationObservable.add(() => evaluations++);
            const refreshes = vi.spyOn(scene as any, "_dispatchReplacementSubMeshes");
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
            // added to the frozen queues once, without an evaluation of the active meshes
            expect(refreshes).toHaveBeenCalledTimes(1);
            expect(evaluations).toBe(0);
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

// The order independent transparency of a frame graph object renderer task hands the transparent queue alone to its own function.
it.each(
    [
        ...Releases.map((release) => ({ ...release, queues: "queue emptied each frame", maintained: false })),
        ...Replacements.map((release) => ({ ...release, queues: "queue kept between frames", maintained: true })),
    ]
        .flatMap((variant) => [false, true].map((flagsReset) => ({ ...variant, flagsReset })))
        .flatMap((variant) => [false, true].map((formerlyShared) => ({ ...variant, formerlyShared })))
)(
    "hands a transparent-only render function no submesh released after its queue was filled, and reads no queue for a release in another renderer, when a mesh receives $change ($queues, dispatch flags reset first: $flagsReset, released mesh formerly drawn by the target too: $formerlyShared)",
    async ({ replace, expected, maintained, flagsReset, formerlyShared }) => {
        const recorded = CreateRecordedScene(Material.MATERIAL_ALPHABLEND);
        const { scene, camera, boxes, changed } = recorded;
        try {
            const target = new RenderTargetTexture("target", 16, scene);
            target.activeCamera = camera;
            target.renderList = boxes;
            scene.customRenderTargets.push(target);
            const renderer = (target as any)._objectRenderer;
            // The function of the application: it reads every entry of the transparent queue and draws them itself.
            const handed: SubMesh[] = [];
            const drawn: string[] = [];
            renderer.customRenderTransparentSubMeshes = (queue: SmartArray<SubMesh>) => {
                for (let index = 0; index < queue.length; index++) {
                    const sub = queue.data[index];
                    handed.push(sub);
                    if (sub._isDisposed) {
                        throw new Error("the render function was handed a disposed submesh");
                    }
                    sub.getBoundingInfo().boundingSphere.centerWorld.length();
                    expect(sub.indexStart + sub.indexCount).toBeLessThanOrEqual(sub.getMesh().getTotalIndices());
                    drawn.push(`${sub.getMesh().name} ${sub.indexStart}+${sub.indexCount}`);
                }
            };
            // Another renderer, which draws a mesh the camera of the scene and the target do not see.
            const other = CreateBox("other", {}, scene);
            other.material = recorded.material;
            other.layerMask = 0x10000000;
            const otherTarget = new RenderTargetTexture("other target", 16, scene);
            otherTarget.activeCamera = camera;
            otherTarget.renderList = [other];
            scene.customRenderTargets.push(otherTarget);
            let otherDraws: string[] = [];
            let otherStart = 0;
            otherTarget.onBeforeRenderObservable.add(() => (otherStart = recorded.draws.length));
            otherTarget.onAfterRenderObservable.add(() => (otherDraws = recorded.draws.slice(otherStart)));

            const transparentQueue = () => renderer.renderingManager._renderingGroups[0]._transparentSubMeshes as SmartArray<SubMesh>;
            const removeRetired = (RenderingGroup as any)._RemoveRetired;
            let targetPasses = 0;
            vi.spyOn(RenderingGroup as any, "_RemoveRetired").mockImplementation((queue: unknown) => {
                if (queue === transparentQueue()) {
                    targetPasses++;
                }
                removeRetired(queue);
            });
            const render = () => {
                handed.length = 0;
                drawn.length = 0;
                recorded.draws.length = 0;
                scene.render();
                return drawn.slice().sort();
            };
            if (formerlyShared) {
                // The target draws the mesh of the other renderer too, then fills its queue again without it.
                target.renderList = [...boxes, other];
            }
            render();
            await scene.whenReadyAsync();
            expect(render()).toEqual(formerlyShared ? [...All, "other 0+36"].sort() : All);
            target.renderList = boxes;
            expect(render()).toEqual(All);
            renderer.renderingManager.maintainStateBetweenFrames = maintained;
            expect(render()).toEqual(All);

            // Steady frames, and a release in the other renderer: no queue of the target is read before the function.
            targetPasses = 0;
            for (let frame = 0; frame < 5; frame++) {
                if (frame === 2) {
                    other.setIndices([0, 1, 2]);
                }
                expect(render()).toEqual(All);
            }
            expect(otherDraws).toEqual(["other 0+3"]);
            expect(targetPasses).toBe(0);

            const retired = [...changed.subMeshes];
            // Keeps the queues filled when a mesh is disposed (setting it empties them: not for a queue kept between frames).
            scene.blockfreeActiveMeshesAndRenderingGroups = !maintained;
            // the first rendering group of the frame is the one of the target
            scene.onBeforeRenderingGroupObservable.addOnce(() => {
                if (flagsReset) {
                    // what turning maintainStateBetweenFrames off on any rendering manager does to every submesh of the scene
                    scene.renderingManager.restoreDispachedFlags();
                }
                replace(changed);
            });
            expect(render()).toEqual(Others);
            scene.blockfreeActiveMeshesAndRenderingGroups = false;
            for (const sub of retired) {
                expect(sub._isDisposed).toBe(true);
                expect(handed).not.toContain(sub);
            }
            // one pass over the queue for this release
            expect(targetPasses).toBe(1);

            // The next frames: a queue kept between frames does not take the replacement the scene dispatched first (see above), and no queue
            // is read before the function.
            targetPasses = 0;
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(maintained ? Others : [...expected, ...Others].sort());
            }
            expect(targetPasses).toBe(0);
        } finally {
            scene.blockfreeActiveMeshesAndRenderingGroups = false;
            recorded.dispose();
        }
    }
);

const FrozenPaths = [
    { path: "the scene", frameGraph: false },
    { path: "a frame graph object renderer", frameGraph: true },
];

it.each(FrozenPaths.flatMap((path) => [false, true].map((freezeMeshes) => ({ ...path, freezeMeshes }))))(
    "keeps drawing a frozen mesh that is not ready when another mesh's submesh is released, through $path (freezeMeshes: $freezeMeshes)",
    async ({ frameGraph: useFrameGraph, freezeMeshes }) => {
        const recorded = CreateRecordedScene();
        const { scene, boxes, changed, render } = recorded;
        try {
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes(false, undefined, undefined, freezeMeshes);
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(render()).toEqual(All);

            // "near" is not ready for the frame that takes the replacement: what the readiness check of its renderer would skip.
            const near = boxes[2];
            const notReady = vi.spyOn(near, "isReady").mockReturnValue(false);
            const isReadyFunction = graph?.renderer.customIsReadyFunction;
            if (graph) {
                graph.renderer.customIsReadyFunction = (mesh: unknown) => mesh !== near;
            }
            changed.setIndices([0, 1, 2]);
            expect(render()).toEqual(["changed 0+3", "far 0+36", "near 0+36"]);
            notReady.mockRestore();
            if (graph) {
                graph.renderer.customIsReadyFunction = isReadyFunction!;
            }
            // It keeps drawing, without another release or an unfreeze.
            for (let frame = 0; frame < 4; frame++) {
                expect(render()).toEqual(["changed 0+3", "far 0+36", "near 0+36"]);
            }
            expect(scene._activeMeshesFrozen).toBe(true);
            if (graph) {
                expect(graph.renderer._isFrozen).toBe(true);
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
        } finally {
            recorded.dispose();
        }
    }
);

it.each(FrozenPaths.flatMap((path) => [false, true].map((freezeMeshes) => ({ ...path, freezeMeshes }))))(
    "draws the replacement once its shaders are ready, through $path (freezeMeshes: $freezeMeshes)",
    async ({ frameGraph: useFrameGraph, freezeMeshes }) => {
        const recorded = CreateRecordedScene();
        const { scene, material, changed, render } = recorded;
        try {
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes(false, undefined, undefined, freezeMeshes);
            expect(scene._activeMeshesFrozen).toBe(true);
            expect(render()).toEqual(All);

            // The shaders of the submeshes that replace the released one compile asynchronously: they are not ready for two frames.
            const compiled = new Set(scene.meshes.flatMap((mesh) => mesh.subMeshes ?? []));
            let compiling = true;
            const isReadyForSubMesh = material.isReadyForSubMesh.bind(material);
            vi.spyOn(material, "isReadyForSubMesh").mockImplementation((mesh, sub, instanced) =>
                compiling && !compiled.has(sub) ? false : isReadyForSubMesh(mesh, sub, instanced)
            );
            vi.spyOn(changed, "isReady").mockImplementation(() => !compiling);
            changed.setIndices([0, 1, 2]);
            for (let frame = 0; frame < 2; frame++) {
                expect(render()).toEqual(Others);
            }
            compiling = false;
            for (let frame = 0; frame < 4; frame++) {
                expect(render()).toEqual(["changed 0+3", ...Others]);
            }
            expect(scene._activeMeshesFrozen).toBe(true);
            if (graph) {
                expect(graph.renderer._isFrozen).toBe(true);
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
        } finally {
            recorded.dispose();
        }
    }
);

it.each(FrozenPaths)(
    "unfreezes a mesh it froze that is hidden when another mesh's submesh is released, so that its instances move again after the unfreeze, through $path",
    async ({ frameGraph: useFrameGraph }) => {
        const recorded = CreateRecordedScene();
        const { engine, scene, boxes, changed, material, render } = recorded;
        try {
            // hardware instancing: the matrices of the instances are written to a buffer, which a frozen mesh does not update
            engine.getCaps().instancedArrays = true;
            const instanced = CreateBox("instanced", {}, scene);
            instanced.material = material;
            instanced.position.z = 3;
            const instance = instanced.createInstance("instance");
            instance.position.z = -3;
            (boxes as AbstractMesh[]).push(instanced, instance);
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes(false, undefined, undefined, true);
            expect(scene._activeMeshesFrozen).toBe(true);
            render();
            expect(instanced._instanceDataStorage.isFrozen).toBe(true);

            // Hidden while the active meshes are frozen, when another mesh gets new indices.
            instanced.isVisible = false;
            instance.isVisible = false;
            changed.setIndices([0, 1, 2]);
            render();
            render();

            scene.unfreezeActiveMeshes();
            expect(instanced._instanceDataStorage.isFrozen).toBe(false);
            instanced.isVisible = true;
            instance.isVisible = true;
            render();
            // The instance moves: the matrices of the instances follow.
            instance.position.y = 5;
            render();
            const storage = instanced._instanceDataStorage;
            const passes = [storage.dataStorageRenderPass, ...Object.values(storage.renderPasses)].filter((pass) => pass && pass.instancesData);
            expect(passes.length).toBeGreaterThan(0);
            expect(passes.some((pass) => Array.from(pass.instancesData).some((value) => value === 5))).toBe(true);
            if (graph) {
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
        } finally {
            recorded.dispose();
        }
    }
);

it.each(FrozenPaths)(
    "adds only the replacement to frozen queues: the frozen meshes are not selected again (render list, visibility, rendering group), through $path",
    async ({ frameGraph: useFrameGraph }) => {
        const recorded = CreateRecordedScene();
        const { scene, boxes, changed, render } = recorded;
        try {
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes(false, undefined, undefined, false);
            expect(render()).toEqual(All);
            const active = graph ? graph.renderer.getActiveMeshes() : scene.getActiveMeshes();
            const frozen = active.data.slice(0, active.length);

            // While frozen: "far" is hidden (a frozen mesh is drawn only while visible, as before), "near" leaves the render list or the
            // frustum (it is still drawn: the selection is frozen), and "changed" moves to another rendering group and gets new indices.
            const [far, , near] = boxes;
            far.isVisible = false;
            if (graph) {
                graph.task.objectList = { meshes: [far, changed], particleSystems: [] };
            } else {
                near.position.x = -100;
            }
            changed.renderingGroupId = 1;
            changed.setIndices([0, 1, 2]);
            for (let frame = 0; frame < 4; frame++) {
                expect(render()).toEqual(["changed 0+3", "near 0+36"]);
            }
            expect(active.data.slice(0, active.length)).toEqual(frozen);

            // After the unfreeze, the meshes are selected again.
            scene.unfreezeActiveMeshes();
            expect(render()).toEqual(["changed 0+3"]);
            if (graph) {
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
        } finally {
            recorded.dispose();
        }
    }
);

it.each(FrozenPaths)("disposes the scene, or its renderers, while a replacement waits for frozen queues, through $path", async ({ frameGraph: useFrameGraph }) => {
    for (const disposed of ["scene", "renderer"]) {
        const recorded = CreateRecordedScene();
        const { scene, changed, render } = recorded;
        try {
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes();
            expect(render()).toEqual(All);
            changed.setIndices([0, 1, 2]);
            if (disposed === "scene") {
                expect(() => scene.dispose()).not.toThrow();
                continue;
            }
            if (graph) {
                scene.frameGraph = null;
                expect(() => graph.frameGraph.dispose()).not.toThrow();
                expect(() => scene.unfreezeActiveMeshes()).not.toThrow();
            }
        } finally {
            recorded.dispose();
        }
    }
});

it("drops a mesh disposed while the active meshes are frozen from the frozen list of a frame graph object renderer, and keeps drawing the others", async () => {
    const recorded = CreateRecordedScene();
    const { scene, changed, render } = recorded;
    try {
        const { frameGraph, renderer } = await AddFrameGraphAsync(recorded);
        render();
        await scene.whenReadyAsync();
        render();
        scene.freezeActiveMeshes();
        expect(render()).toEqual(All);
        changed.dispose();
        for (let frame = 0; frame < 3; frame++) {
            expect(render()).toEqual(Others);
        }
        const active = renderer.getActiveMeshes();
        expect(active.data.slice(0, active.length).map((mesh) => mesh.name)).toEqual(["far", "near"]);
        expect(active.data).not.toContain(changed);
        expect(renderer._isFrozen).toBe(true);
        scene.frameGraph = null;
        frameGraph.dispose();
    } finally {
        recorded.dispose();
    }
});

// Several renderers draw the same mesh: the first that dispatches a replacement sets its dispatch flag, which a rendering manager that keeps its
// queues between frames reads as "already queued".
it.each([
    { path: "two frame graph object renderers", frameGraph: true, firstToDispatch: "the first renderer" },
    { path: "two frame graph object renderers", frameGraph: true, firstToDispatch: "the second renderer" },
    { path: "the scene and a render target", frameGraph: false, firstToDispatch: "the render target" },
    { path: "the scene and a render target", frameGraph: false, firstToDispatch: "the scene" },
])(
    "adds the replacement to every frozen queue kept between frames that held the released submesh, whoever dispatches it first ($path, $firstToDispatch first)",
    async ({ frameGraph: useFrameGraph, firstToDispatch }) => {
        const recorded = CreateRecordedScene();
        const { scene, camera, boxes, changed, draws, render } = recorded;
        try {
            // the draws of each renderer
            const passes: Record<string, string[]> = {};
            const watch = (name: string, before: { add: (callback: () => void) => unknown }, after: { add: (callback: () => void) => unknown }) => {
                let start = 0;
                before.add(() => (start = draws.length));
                after.add(() => (passes[name] = draws.slice(start).sort()));
            };
            let graph: Awaited<ReturnType<typeof AddFrameGraphAsync>> | null = null;
            let target: RenderTargetTexture | null = null;
            const kept: RenderingManager[] = [];
            if (useFrameGraph) {
                graph = await AddFrameGraphAsync(recorded, 2);
                graph.tasks.forEach((task, index) => {
                    watch(`renderer${index}`, task.objectRenderer.onBeforeRenderObservable, task.objectRenderer.onAfterRenderObservable);
                    kept.push(task.objectRenderer.renderingManager);
                });
            } else {
                target = new RenderTargetTexture("target", 16, scene);
                target.activeCamera = camera;
                target.renderList = boxes;
                watch("target", target.onBeforeRenderObservable, target.onAfterRenderObservable);
                kept.push(scene.renderingManager);
            }
            const frame = () => {
                if (target && firstToDispatch === "the render target") {
                    target.render();
                }
                const all = render();
                if (target && firstToDispatch === "the scene") {
                    target.render();
                }
                return all;
            };
            frame();
            await scene.whenReadyAsync();
            frame();
            scene.freezeActiveMeshes(false, undefined, undefined, false);
            expect(scene._activeMeshesFrozen).toBe(true);
            frame();
            for (const manager of kept) {
                manager.maintainStateBetweenFrames = true;
            }
            if (graph && firstToDispatch === "the second renderer") {
                // the second renderer takes the replacement first: its queues are refreshed before those of the first one
                const second = graph.tasks[1].objectRenderer as any;
                const first = graph.tasks[0].objectRenderer as any;
                const refresh = first._dispatchReplacementSubMeshes.bind(first);
                vi.spyOn(first, "_dispatchReplacementSubMeshes").mockImplementation((camera: unknown) => {
                    second._dispatchReplacementSubMeshes(camera);
                    second._releasedSubMeshCount = scene._releasedSubMeshCounts[second.renderingManager._releaseBit];
                    refresh(camera);
                });
            }
            const expected = ["changed 0+3", "far 0+36", "near 0+36"];
            changed.setIndices([0, 1, 2]);
            for (let index = 0; index < 4; index++) {
                const all = frame();
                if (graph) {
                    expect(passes.renderer0).toEqual(expected);
                    expect(passes.renderer1).toEqual(expected);
                } else {
                    expect(all).toEqual(expected);
                    expect(passes.target).toEqual(expected);
                }
            }
            expect(scene._activeMeshesFrozen).toBe(true);
            if (graph) {
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
            target?.dispose();
        } finally {
            recorded.dispose();
        }
    }
);

it("refreshes the submesh bounding boxes a frozen frame graph object renderer shows when a mesh receives new submeshes", async () => {
    const recorded = CreateRecordedScene();
    const { scene, changed, render } = recorded;
    try {
        const { frameGraph, renderer } = await AddFrameGraphAsync(recorded);
        renderer.enableBoundingBoxRendering = true;
        changed.showSubMeshesBoundingBox = true;
        const boundingBoxRenderer = scene.getBoundingBoxRenderer();
        // what is shown is checked, not drawn: its shaders are not loaded
        vi.spyOn(boundingBoxRenderer, "render").mockImplementation(() => {});
        let shown: unknown[] = [];
        renderer.onBeforeRenderingManagerRenderObservable.add(() => (shown = boundingBoxRenderer.renderList.data.slice(0, boundingBoxRenderer.renderList.length)));
        render();
        await scene.whenReadyAsync();
        render();
        scene.freezeActiveMeshes();
        render();
        const retired = changed.subMeshes.map((sub) => sub.getBoundingInfo().boundingBox);
        expect(shown).toEqual(retired);

        changed.subdivide(2);
        const replaced = changed.subMeshes.map((sub) => sub.getBoundingInfo().boundingBox);
        for (let frame = 0; frame < 3; frame++) {
            render();
            expect(shown).toEqual(replaced);
        }
        expect(renderer._isFrozen).toBe(true);
        scene.frameGraph = null;
        frameGraph.dispose();
    } finally {
        recorded.dispose();
    }
});

// A frozen refresh evaluates only the meshes that lost entries of the frozen queues, as an unfrozen evaluation does, and puts the submeshes that
// replace an entry where it was.

it.each(
    FrozenPaths.flatMap((path) => [
        ...Replacements.map((replacement) => ({ ...path, ...replacement, queue: "opaque", mode: Material.MATERIAL_OPAQUE })),
        // (one submesh: two halves of the box would be sorted by their own centers)
        ...Replacements.slice(0, 3).map((replacement) => ({ ...path, ...replacement, queue: "transparent", mode: Material.MATERIAL_ALPHABLEND })),
    ])
)(
    "keeps the draw order of a frozen $queue entry for the submeshes replacing it when its mesh receives $change, through $path",
    async ({ frameGraph: useFrameGraph, mode, replace, expected }) => {
        const recorded = CreateRecordedScene(mode);
        const { scene, boxes, changed, draws } = recorded;
        try {
            // "changed" and "near" are at the same distance from the camera, and have the same alpha index: a stable sort keeps their order.
            changed.position.set(0, 3, 0);
            boxes[2].position.set(0, -3, 0);
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            const ordered = () => {
                draws.length = 0;
                scene.render();
                return draws.slice();
            };
            ordered();
            await scene.whenReadyAsync();
            ordered();
            scene.freezeActiveMeshes();
            expect(ordered()).toEqual(["far 0+36", "changed 0+36", "near 0+36"]);
            replace(changed);
            for (let frame = 0; frame < 3; frame++) {
                expect(ordered()).toEqual(["far 0+36", ...expected, "near 0+36"]);
            }
            if (graph) {
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
        } finally {
            recorded.dispose();
        }
    }
);

it.each(FrozenPaths)(
    "draws only the level of detail selected when the active meshes were frozen, after a camera switch, when another mesh's submesh is released, through $path",
    async ({ frameGraph: useFrameGraph }) => {
        const recorded = CreateRecordedScene();
        const { scene, camera, boxes, changed, material, render } = recorded;
        try {
            // the camera is 13 units from "far": its lower level is drawn
            const low = CreateBox("far low", { size: 0.5 }, scene);
            low.material = material;
            boxes[0].addLODLevel(5, low);
            // the other two between "far" and the camera that follows
            changed.position.x = 1;
            boxes[2].position.x = 2;
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            if (graph) {
                graph.renderer.cameraForLOD = camera;
            }
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes();
            expect(render()).toEqual(["changed 0+36", "far low 0+36", "near 0+36"]);

            // A camera 4.5 units from "far", which would select "far" itself: the task switches to it, and the camera of the scene moves there
            // while a render target that draws "far" with it selects again the level of detail the scene and the target share for it.
            if (graph) {
                const close = new FreeCamera("close", new Vector3(-1.5, 0, 0), scene);
                close.setTarget(new Vector3(3, 0, 0));
                graph.task.camera = close;
                graph.renderer.cameraForLOD = close;
            } else {
                camera.position.set(-1.5, 0, 0);
                camera.setTarget(new Vector3(3, 0, 0));
                const target = new RenderTargetTexture("target", 16, scene);
                target.activeCamera = camera;
                target.renderList = [boxes[0]];
                target.customRenderFunction = () => {};
                scene.customRenderTargets.push(target);
            }
            expect(render()).toEqual(["changed 0+36", "far low 0+36", "near 0+36"]);
            changed.setIndices([0, 1, 2]);
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(["changed 0+3", "far low 0+36", "near 0+36"]);
            }
            if (graph) {
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
        } finally {
            recorded.dispose();
        }
    }
);

it.each(FrozenPaths)(
    "queues a replacement only once the readiness check of its renderer accepts its mesh, without another release, and keeps drawing the other meshes, through $path",
    async ({ frameGraph: useFrameGraph }) => {
        const recorded = CreateRecordedScene();
        const { scene, boxes, changed, render } = recorded;
        try {
            const graph = useFrameGraph ? await AddFrameGraphAsync(recorded) : null;
            const manager = (graph ? graph.renderer.renderingManager : scene.renderingManager) as RenderingManager;
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes();
            expect(render()).toEqual(All);

            // The check rejects "changed" (its replacement) and "near" (not affected: it is not checked again, and keeps drawing).
            const near = boxes[2];
            let accepted = false;
            if (graph) {
                graph.renderer.customIsReadyFunction = (mesh: AbstractMesh) => (mesh !== changed || accepted) && mesh !== near;
            } else {
                vi.spyOn(changed, "isReady").mockImplementation(() => accepted);
                vi.spyOn(near, "isReady").mockReturnValue(false);
            }
            changed.setIndices([0, 1, 2]);
            const released = scene._releasedSubMeshCounts[manager._releaseBit];
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(Others);
            }
            accepted = true;
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(["changed 0+3", ...Others]);
            }
            expect(scene._releasedSubMeshCounts[manager._releaseBit]).toBe(released);
            expect(scene._activeMeshesFrozen).toBe(true);
            if (graph) {
                expect(graph.renderer._isFrozen).toBe(true);
                scene.frameGraph = null;
                graph.frameGraph.dispose();
            }
        } finally {
            recorded.dispose();
        }
    }
);

it("honours the submesh candidates of the scene for the replacements it adds to frozen queues, and admits no excluded submesh of another mesh", async () => {
    const recorded = CreateRecordedScene();
    const { scene, boxes, changed, render } = recorded;
    try {
        // The application draws only the first submesh of "changed" and "near" (both in the frustum).
        scene.getActiveSubMeshCandidates = (mesh: AbstractMesh) => {
            const subMeshes = mesh.subMeshes.filter((sub) => mesh === boxes[0] || sub.indexStart === 0);
            return { data: subMeshes, length: subMeshes.length };
        };
        boxes[2].subdivide(2);
        render();
        await scene.whenReadyAsync();
        render();
        scene.freezeActiveMeshes();
        expect(render()).toEqual(["changed 0+36", "far 0+36", "near 0+18"]);
        changed.subdivide(2);
        for (let frame = 0; frame < 3; frame++) {
            expect(render()).toEqual(["changed 0+18", "far 0+36", "near 0+18"]);
        }
        boxes[0].setIndices([0, 1, 2]);
        for (let frame = 0; frame < 3; frame++) {
            expect(render()).toEqual(["changed 0+18", "far 0+3", "near 0+18"]);
        }
    } finally {
        recorded.dispose();
    }
});

it.each([false, true])(
    "tests the submeshes replacing a frozen global one against the frustum with their world bounds, for a mesh whose local origin is outside it (keepFrustumCulling: %s)",
    async (keepFrustumCulling) => {
        const recorded = CreateRecordedScene();
        const { scene, camera, boxes, changed, render } = recorded;
        try {
            // Everything is 100 units up: the local bounds of the boxes are outside the frustum, their world bounds inside.
            camera.position.set(-10, 100, 0);
            camera.setTarget(new Vector3(0, 100, 0));
            for (const box of boxes) {
                box.position.y = 100;
            }
            render();
            await scene.whenReadyAsync();
            render();
            scene.freezeActiveMeshes(false, undefined, undefined, true, keepFrustumCulling);
            expect(render()).toEqual(All);
            changed.releaseSubMeshes();
            const vertices = changed.getTotalVertices();
            new SubMesh(0, 0, vertices, 0, 18, changed);
            new SubMesh(0, 0, vertices, 18, 18, changed);
            for (let frame = 0; frame < 3; frame++) {
                expect(render()).toEqual(["changed 0+18", "changed 18+18", ...Others]);
            }
        } finally {
            recorded.dispose();
        }
    }
);

it("shows the bounding boxes of the entries of the frozen queues of the scene, and none of the submeshes they replaced", async () => {
    const recorded = CreateRecordedScene();
    const { scene, boxes, changed, render } = recorded;
    try {
        boxes[0].showBoundingBox = true;
        changed.showSubMeshesBoundingBox = true;
        const boundingBoxRenderer = scene.getBoundingBoxRenderer();
        // what is shown is checked, not drawn: its shaders are not loaded
        vi.spyOn(boundingBoxRenderer, "render").mockImplementation(() => {});
        const shown = () => boundingBoxRenderer.renderList.data.slice(0, boundingBoxRenderer.renderList.length);
        const expected = () => [boxes[0].getBoundingInfo().boundingBox, ...changed.subMeshes.map((sub) => sub.getBoundingInfo().boundingBox)];
        render();
        await scene.whenReadyAsync();
        render();
        scene.freezeActiveMeshes();
        render();
        expect(shown()).toHaveLength(2);
        expect(new Set(shown())).toEqual(new Set(expected()));
        for (const count of [2, 3, 2, 1]) {
            changed.subdivide(count);
            for (let frame = 0; frame < 2; frame++) {
                render();
                expect(shown()).toHaveLength(1 + changed.subMeshes.length);
                expect(new Set(shown())).toEqual(new Set(expected()));
            }
        }
    } finally {
        recorded.dispose();
    }
});

it("renders the render target of the material of an entry of the frozen queues of the scene, and stops one no entry uses after a replacement", async () => {
    const recorded = CreateRecordedScene();
    const { scene, changed, material, render } = recorded;
    try {
        // A material with a render target texture (a mirror, a refraction texture).
        const mirror = new RenderTargetTexture("mirror", 16, scene);
        const mirrored = new StandardMaterial("mirrored", scene);
        Object.defineProperty(mirrored, "hasRenderTargetTextures", { get: () => true });
        mirrored.getRenderTargetTextures = () => {
            const targets = new SmartArray<RenderTargetTexture>(1);
            targets.push(mirror);
            return targets;
        };
        const renders = vi.spyOn(mirror, "render");
        changed.material = mirrored;
        render();
        await scene.whenReadyAsync();
        render();
        scene.freezeActiveMeshes();
        render();
        renders.mockClear();
        render();
        expect(renders).toHaveBeenCalledTimes(1);

        // The material changes and the mesh gets new indices: no entry uses the mirror anymore.
        changed.material = material;
        changed.setIndices([0, 1, 2]);
        render();
        renders.mockClear();
        for (let frame = 0; frame < 3; frame++) {
            expect(render()).toEqual(["changed 0+3", ...Others]);
        }
        expect(renders).not.toHaveBeenCalled();

        // And back: the replacement uses it again.
        changed.material = mirrored;
        changed.setIndices([0, 1, 2, 3, 4, 5]);
        render();
        renders.mockClear();
        render();
        expect(renders).toHaveBeenCalledTimes(1);
    } finally {
        recorded.dispose();
    }
});
