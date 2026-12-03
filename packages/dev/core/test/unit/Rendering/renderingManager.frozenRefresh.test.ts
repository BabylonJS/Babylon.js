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
import "core/Rendering/edgesRenderer";
import { type RenderingGroup } from "core/Rendering/renderingGroup";
import { type ObjectRenderer } from "core/Rendering/objectRenderer";
import { type RenderingManager } from "core/Rendering/renderingManager";
import "core/Engines/Extensions/engine.multiRender";
import { Scene } from "core/scene";

// The contract of a frozen refresh: when the submeshes of frozen queues are released, the frame that takes their replacements has the queues,
// edges renderers, emptiness of the rendering groups, material render targets and draws that an unfrozen evaluation of the same frame has.
// Each scenario changes a frozen scene; the state of the refreshed frame is compared with the one of the frame after an unfreeze.

type Path = "the scene" | "a frame graph object renderer";
const Paths: Path[] = ["the scene", "a frame graph object renderer"];

interface IWorld {
    engine: NullEngine;
    scene: Scene;
    camera: FreeCamera;
    meshes: AbstractMesh[];
    material: (name: string, mode?: number) => StandardMaterial;
    box: (name: string, x: number, y: number, z: number, material: Material) => Mesh;
    renderer: () => { customIsReadyFunction: (mesh: AbstractMesh, refreshRate: number, preWarm?: boolean) => boolean } | null;
}

interface IScenario {
    name: string;
    paths: Path[];
    // builds the meshes, in the order of the list the evaluation walks
    build: (world: IWorld) => void;
    // changes the frozen scene, renders the frames it needs (frozen) and leaves what holds for the frame compared
    change: (world: IWorld, frame: () => void) => void;
}

const Describe = (subMesh: SubMesh) => `${subMesh.getMesh().name} ${subMesh.indexStart}+${subMesh.indexCount}`;

function CreateWorld(path: Path) {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera("eye", new Vector3(-10, 0, 0), scene);
    camera.setTarget(Vector3.Zero());
    const draws: string[] = [];
    const originalRender = SubMesh.prototype.render;
    vi.spyOn(SubMesh.prototype, "render").mockImplementation(function (this: SubMesh, enableAlphaMode: boolean) {
        draws.push(Describe(this));
        return originalRender.call(this, enableAlphaMode);
    });
    let task: FrameGraphObjectRendererTask | null = null;
    const world: IWorld = {
        engine,
        scene,
        camera,
        meshes: [],
        material: (name, mode = Material.MATERIAL_ALPHABLEND) => {
            const material = new StandardMaterial(name, scene);
            material.transparencyMode = mode;
            material.backFaceCulling = false;
            return material;
        },
        box: (name, x, y, z, material) => {
            const mesh = CreateBox(name, {}, scene);
            mesh.position.set(x, y, z);
            mesh.material = material;
            world.meshes.push(mesh);
            return mesh;
        },
        renderer: () => (task ? task.objectRenderer : null),
    };
    const addFrameGraphAsync = async () => {
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((enabled) => enabled.map((value, index) => (value ? index + 1 : 0)));
        vi.spyOn(engine, "_createInternalTexture").mockImplementation(
            (_size, _options, _delay, source) => new InternalTexture(engine, source ?? InternalTextureSource.RenderTarget)
        );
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
        task = new FrameGraphObjectRendererTask("objects", frameGraph, scene);
        task.targetTexture = color;
        task.camera = camera;
        task.objectList = { meshes: world.meshes, particleSystems: [] };
        // the levels of detail are selected with the camera of the task
        task.objectRenderer.cameraForLOD = camera;
        frameGraph.addTask(task);
        await frameGraph.buildAsync(false);
        scene.frameGraph = frameGraph;
        return frameGraph;
    };
    const manager = () => (path === "the scene" ? scene.renderingManager : task!.objectRenderer.renderingManager) as RenderingManager;
    const owner = () => (path === "the scene" ? scene : task!.objectRenderer) as unknown as { _dispatchReplacementSubMeshes: () => boolean };
    const frame = () => {
        draws.length = 0;
        scene.render();
    };
    // freezes the active meshes once the scene and the renderer are ready (the readiness of a renderer is checked at an interval)
    const freezeAsync = async () => {
        world.scene.freezeActiveMeshes();
        for (let attempt = 0; attempt < 200 && !(world.scene._activeMeshesFrozen && (!task || task.objectRenderer._isFrozen)); attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 5));
            frame();
        }
        expect(world.scene._activeMeshesFrozen).toBe(true);
        frame();
    };
    // the state of the last frame
    const snapshot = () => {
        const groups: Record<number, { queues: string[][]; edges: string[]; empty: boolean }> = {};
        const renderingGroups = manager().renderingGroups as RenderingGroup[];
        for (let index = 0; index < renderingGroups.length; index++) {
            const group = renderingGroups[index];
            if (group) {
                groups[index] = {
                    queues: group._queues.map((queue) => queue.data.slice(0, queue.length).map(Describe)),
                    edges: group._edgesRenderers.data.slice(0, group._edgesRenderers.length).map((edges) => (edges as unknown as { _source: AbstractMesh })._source.name),
                    empty: group._empty,
                };
            }
        }
        const targets = (scene as unknown as { _materialsRenderTargets: SmartArray<RenderTargetTexture> })._materialsRenderTargets;
        return { groups, targets: targets.data.slice(0, targets.length).map((target) => target.name), draws: draws.slice() };
    };
    const dispose = () => {
        vi.restoreAllMocks();
        scene.frameGraph?.dispose();
        scene.frameGraph = null;
        scene.dispose();
        engine.dispose();
    };
    return { world, addFrameGraphAsync, manager, owner, frame, freezeAsync, snapshot, dispose };
}

// what a renderer's readiness check rejects: the scene evaluates a mesh only if it is ready, an object renderer asks its check
function Reject(world: IWorld, rejected: AbstractMesh[]) {
    const renderer = world.renderer();
    if (renderer) {
        renderer.customIsReadyFunction = (mesh) => rejected.indexOf(mesh) === -1 && mesh.isReady(true);
    } else {
        for (const mesh of rejected) {
            vi.spyOn(mesh, "isReady").mockReturnValue(false);
        }
    }
    return () => {
        if (renderer) {
            renderer.customIsReadyFunction = (mesh) => mesh.isReady(true);
        } else {
            for (const mesh of rejected) {
                vi.mocked(mesh.isReady).mockRestore();
            }
        }
    };
}

const Reverse = (mesh: Mesh) => mesh.setIndices([...mesh.getIndices()!].reverse());

const Scenarios: IScenario[] = [
    {
        // the readiness is checked for each source, as the normal path does
        name: "an instance of a replaced mesh is rejected by the readiness check: the source and its other instances draw the replacements",
        paths: Paths,
        build: (world) => {
            const material = world.material("transparent");
            const source = world.box("source", 0, 0, 0, material);
            world.box("between", 0, 0, 2, material);
            const instance = source.createInstance("instance");
            instance.position.set(0, 0, -2);
            world.meshes.push(instance);
            const mirrored = source.createInstance("mirrored");
            mirrored.position.set(0, 2, 0);
            mirrored.scaling.x = -1;
            world.meshes.push(mirrored);
        },
        change: (world, frame) => {
            Reject(world, [world.meshes[2]]);
            Reverse(world.meshes[0] as Mesh);
            frame();
        },
    },
    {
        // adjacent replacements that both wait for readiness keep their order
        name: "two adjacent meshes with equal sort keys are replaced while neither is ready, then both become ready",
        paths: Paths,
        build: (world) => {
            const material = world.material("transparent");
            world.box("first", 0, 0, 4, material);
            world.box("a", 0, 3, 0, material);
            world.box("b", 0, -3, 0, material);
            world.box("last", 0, 0, -4, material);
        },
        change: (world, frame) => {
            const accept = Reject(world, [world.meshes[1], world.meshes[2]]);
            Reverse(world.meshes[1] as Mesh);
            Reverse(world.meshes[2] as Mesh);
            frame();
            accept();
            frame();
        },
    },
    {
        // a mirrored instance is drawn from its own place in the list, not inside its source's batch
        name: "a mesh with a mirrored instance later in the list is replaced",
        paths: Paths,
        build: (world) => {
            const material = world.material("transparent");
            const source = world.box("source", 0, 0, 0, material);
            world.box("between", 0, 0, 2, material);
            const mirrored = source.createInstance("mirrored");
            mirrored.position.set(0, 0, -2);
            mirrored.scaling.x = -1;
            world.meshes.push(mirrored);
        },
        change: (world, frame) => {
            Reverse(world.meshes[0] as Mesh);
            frame();
        },
    },
    {
        // the bounds of a level of detail follow the world matrix of its master (culling, distance keys)
        name: "the level of detail of a translated master gets two submeshes",
        paths: Paths,
        build: (world) => {
            world.camera.position.set(40, 0, 0);
            world.camera.setTarget(new Vector3(50, 0, 0));
            const material = world.material("transparent");
            const master = world.box("master", 50, 0, 0, material);
            world.box("behind", 60, 0, 0, material);
            const low = CreateBox("low", { size: 2 }, world.scene);
            low.material = material;
            master.addLODLevel(5, low);
        },
        change: (world, frame) => {
            (world.scene.getMeshByName("low") as Mesh).subdivide(2);
            frame();
        },
    },
    {
        // the association of a source with the mesh a custom selector chose is the frozen one
        name: "a mesh a custom level of detail selector draws for another mesh is replaced",
        paths: Paths,
        build: (world) => {
            const material = world.material("transparent");
            world.box("first", 0, 0, 2, material);
            const chooser = world.box("chooser", 0, 0, 0, material);
            world.box("last", 0, 0, -2, material);
            const chosen = CreateBox("chosen", { size: 0.5 }, world.scene);
            chosen.material = material;
            chosen.isVisible = false;
            world.scene.customLODSelector = (mesh) => (mesh === chooser ? chosen : mesh);
        },
        change: (world, frame) => {
            Reverse(world.scene.getMeshByName("chosen") as Mesh);
            frame();
        },
    },
    {
        // an edged mesh moved to another rendering group, then replaced
        name: "an edged mesh moves to another rendering group and is then replaced",
        paths: Paths,
        build: (world) => {
            const material = world.material("opaque", Material.MATERIAL_OPAQUE);
            const edged = world.box("edged", 0, 0, 0, material);
            edged.enableEdgesRendering();
            for (const [name, z] of [
                ["left", 2],
                ["right", -2],
            ] as const) {
                world.box(name, 0, 0, z, material).renderingGroupId = 1;
            }
        },
        change: (world, frame) => {
            const edged = world.meshes[0] as Mesh;
            edged.renderingGroupId = 1;
            Reverse(edged);
            frame();
        },
    },
    {
        // a release raised while another mesh's replacements are evaluated is kept for the next refresh
        name: "the readiness check of a replaced mesh gives another mesh new indices",
        paths: Paths,
        build: (world) => {
            const material = world.material("transparent");
            world.box("first", 0, 0, 2, material);
            world.box("a", 0, 0, 0, material);
            world.box("b", 0, 0, -2, material);
        },
        change: (world, frame) => {
            const [, a, b] = world.meshes as Mesh[];
            const isReady = a.isReady.bind(a);
            let armed = true;
            vi.spyOn(a, "isReady").mockImplementation((...args) => {
                if (armed) {
                    armed = false;
                    b.setIndices([0, 1, 2]);
                }
                return isReady(...args);
            });
            const renderer = world.renderer();
            if (renderer) {
                renderer.customIsReadyFunction = (mesh) => mesh.isReady(true);
            }
            Reverse(a);
            frame();
            frame();
        },
    },
    {
        // a dispose frees the active meshes and the queues: the frozen scene evaluates them again, and refreshes its queues from that
        // evaluation on; the queues filled again are full, so the sort of a draw reorders them in place
        name: "a mesh is disposed, then another mesh is replaced",
        paths: Paths,
        build: (world) => {
            const material = world.material("transparent");
            world.box("first", 0, 0, 2, material);
            world.box("disposed", 0, 2, 0, material);
            world.box("a", 0, 0, 0, material);
            world.box("last", 0, 0, -2, material);
        },
        change: (world, frame) => {
            const [, disposed, a] = world.meshes as Mesh[];
            disposed.dispose();
            world.meshes.splice(1, 1);
            frame();
            Reverse(a);
            frame();
        },
    },
    {
        // the material render targets keep the order of an evaluation (a producer before its consumer)
        name: "an unrelated mesh is replaced while a transparent mesh and a later opaque mesh use materials with render targets",
        paths: ["the scene"],
        build: (world) => {
            const targetMaterial = (name: string, mode: number) => {
                const target = new RenderTargetTexture(`${name} target`, 16, world.scene);
                const material = world.material(name, mode);
                Object.defineProperty(material, "hasRenderTargetTextures", { get: () => true });
                material.getRenderTargetTextures = () => {
                    const targets = new SmartArray<RenderTargetTexture>(1);
                    targets.push(target);
                    return targets;
                };
                return material;
            };
            world.box("producer", 0, 0, 2, targetMaterial("producer", Material.MATERIAL_ALPHABLEND));
            world.box("consumer", 0, 0, 0, targetMaterial("consumer", Material.MATERIAL_OPAQUE));
            world.box("unrelated", 0, 0, -2, world.material("plain", Material.MATERIAL_OPAQUE));
        },
        change: (world, frame) => {
            Reverse(world.meshes[2] as Mesh);
            frame();
        },
    },
];

it.each(Scenarios.flatMap((scenario) => scenario.paths.map((path) => ({ ...scenario, path }))))(
    "refreshes frozen queues as an unfrozen evaluation of the same frame fills them, when $name, through $path",
    async ({ path, build, change }) => {
        const { world, addFrameGraphAsync, owner, frame, freezeAsync, snapshot, dispose } = CreateWorld(path);
        try {
            build(world);
            if (path !== "the scene") {
                await addFrameGraphAsync();
            }
            frame();
            await world.scene.whenReadyAsync();
            frame();
            await freezeAsync();
            frame();
            const refreshes = vi.spyOn(owner(), "_dispatchReplacementSubMeshes");

            change(world, frame);
            expect(world.scene._activeMeshesFrozen).toBe(true);
            const refreshed = snapshot();
            expect(refreshes).toHaveBeenCalled();

            // Steady frames after the refresh: no refresh, nothing changes.
            refreshes.mockClear();
            frame();
            frame();
            expect(refreshes).not.toHaveBeenCalled();
            expect(snapshot()).toEqual(refreshed);

            world.scene.unfreezeActiveMeshes();
            frame();
            expect(refreshed).toEqual(snapshot());
        } finally {
            dispose();
        }
    }
);

it.each(Paths)("refreshes a batch of replaced meshes with one readiness check per source and no search of the queues, through %s", async (path) => {
    const { world, addFrameGraphAsync, frame, freezeAsync, snapshot, dispose } = CreateWorld(path);
    try {
        const material = world.material("transparent");
        for (let index = 0; index < 48; index++) {
            world.box(`box${index}`, 0, (index % 8) - 4, Math.floor(index / 8) - 3, material);
        }
        if (path !== "the scene") {
            await addFrameGraphAsync();
            world.renderer()!.customIsReadyFunction = (mesh) => mesh.isReady(true);
        }
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();
        const checks = world.meshes.map((mesh) => vi.spyOn(mesh, "isReady"));
        const searches = vi.spyOn(SmartArray.prototype, "indexOf");
        for (const mesh of world.meshes) {
            Reverse(mesh as Mesh);
        }
        frame();
        expect(searches).not.toHaveBeenCalled();
        for (const check of checks) {
            expect(check).toHaveBeenCalledTimes(1);
        }
        searches.mockRestore();
        const refreshed = snapshot();
        world.scene.unfreezeActiveMeshes();
        frame();
        expect(refreshed).toEqual(snapshot());
    } finally {
        dispose();
    }
});

// turning maintainStateBetweenFrames on claims the queues; it does not consume a release whose entry is still in them.
it("hands a custom render function no entry released in the frame before maintainStateBetweenFrames is turned on", async () => {
    const { world, frame, dispose } = CreateWorld("the scene");
    try {
        const material = world.material("opaque", Material.MATERIAL_OPAQUE);
        const boxes = ["far", "changed", "near"].map((name, index) => world.box(name, 0, 0, 2 - 2 * index, material));
        const target = new RenderTargetTexture("target", 16, world.scene);
        target.activeCamera = world.camera;
        target.renderList = boxes;
        world.scene.customRenderTargets.push(target);
        const handed: SubMesh[] = [];
        target.customRenderFunction = (opaque: SmartArray<SubMesh>, alphaTest: SmartArray<SubMesh>, transparent: SmartArray<SubMesh>, depthOnly: SmartArray<SubMesh>) => {
            for (const queue of [opaque, alphaTest, transparent, depthOnly]) {
                for (let index = 0; index < queue.length; index++) {
                    handed.push(queue.data[index]);
                }
            }
        };
        frame();
        await world.scene.whenReadyAsync();
        frame();
        const objectRenderer = (target as unknown as { _objectRenderer: ObjectRenderer })._objectRenderer;
        const manager = objectRenderer.renderingManager;
        const retired = [...boxes[1].subMeshes];
        // after the target dispatched, before its function: a mesh gets new indices, then the queues are kept from now on
        objectRenderer.onBeforeRenderingManagerRenderObservable.addOnce(() => {
            boxes[1].setIndices([0, 1, 2]);
            manager.maintainStateBetweenFrames = true;
        });
        for (let index = 0; index < 3; index++) {
            handed.length = 0;
            frame();
            expect(handed.map(Describe).sort()).toEqual(["far 0+36", "near 0+36"]);
            for (const subMesh of retired) {
                expect(handed).not.toContain(subMesh);
            }
        }
    } finally {
        dispose();
    }
});
