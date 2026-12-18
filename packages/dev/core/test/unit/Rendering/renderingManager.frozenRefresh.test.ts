import { expect, it, vi } from "vitest";
import { BoundingInfo } from "core/Culling/boundingInfo";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FrameGraphObjectRendererTask } from "core/FrameGraph/Tasks/Rendering/objectRendererTask";
import { Material } from "core/Materials/material";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { type Plane } from "core/Maths/math.plane";
import { type Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { AbstractMesh } from "core/Meshes/abstractMesh";
import { Mesh } from "core/Meshes/mesh";
import "core/Meshes/instancedMesh";
import { SubMesh } from "core/Meshes/subMesh";
import { Observable } from "core/Misc/observable";
import { SmartArray } from "core/Misc/smartArray";
import { EdgesRenderer } from "core/Rendering/edgesRenderer";
import { type RenderingGroup } from "core/Rendering/renderingGroup";
import { type ObjectRenderer } from "core/Rendering/objectRenderer";
import { type ISpriteManager } from "core/Sprites/spriteManager";
import { RenderingManager } from "core/Rendering/renderingManager";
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
    renderer: () => ObjectRenderer | null;
}

interface IScenario {
    name: string;
    paths: Path[];
    // builds the meshes, in the order of the list the evaluation walks
    build: (world: IWorld) => void;
    // changes the frozen scene, renders the frames it needs (frozen) and leaves what holds for the frame compared
    change: (world: IWorld, frame: () => void) => void;
    // runs code of the application in the evaluation that freezes (before freezeActiveMeshes is called)
    freeze?: (world: IWorld) => void;
    // a source stays rejected: its mesh waits, and each frame checks its readiness again (without changing the queues)
    waits?: boolean;
    // the count of rendering groups (RenderingManager.MAX_RENDERINGGROUPS) of the world
    groups?: number;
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
    // what the batch of each draw submits: the mesh itself or not, and the instances
    const originalProcess = Mesh.prototype._processRendering;
    vi.spyOn(Mesh.prototype, "_processRendering").mockImplementation(function (this: Mesh, ...args: Parameters<Mesh["_processRendering"]>) {
        const [, subMesh, , , batch] = args;
        const instances = batch.visibleInstances[subMesh._id];
        const text = `batch of ${Describe(subMesh)}: self ${batch.renderSelf[subMesh._id]}, instances [${instances ? instances.map((instance) => instance.name).join(", ") : ""}]`;
        draws.push(text);
        batches.push({ pass: engine.currentRenderPassId, text });
        return originalProcess.apply(this, args);
    });
    // the batches submitted, with the render pass of each
    const batches: { pass: number; text: string }[] = [];
    let task: FrameGraphObjectRendererTask | null = null;
    const tasks: FrameGraphObjectRendererTask[] = [];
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
    // the frame graph draws the meshes with as many object renderer tasks, in this order (task: the first)
    const addFrameGraphAsync = async (count = 1) => {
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
        for (let index = 0; index < count; index++) {
            const added = new FrameGraphObjectRendererTask(index ? `objects ${index}` : "objects", frameGraph, scene);
            added.targetTexture = color;
            added.camera = camera;
            added.objectList = { meshes: world.meshes, particleSystems: [] };
            // the levels of detail are selected with the camera of the task
            added.objectRenderer.cameraForLOD = camera;
            frameGraph.addTask(added);
            tasks.push(added);
        }
        task = tasks[0];
        await frameGraph.buildAsync(false);
        scene.frameGraph = frameGraph;
        return frameGraph;
    };
    const manager = () => (path === "the scene" ? scene.renderingManager : task!.objectRenderer.renderingManager) as RenderingManager;
    const owner = () => (path === "the scene" ? scene : task!.objectRenderer) as unknown as { _dispatchReplacementSubMeshes: () => boolean };
    const frame = () => {
        draws.length = batches.length = 0;
        scene.render();
    };
    // freezes the active meshes once the scene and the renderer are ready (the readiness of a renderer is checked at an interval)
    const freezeAsync = async () => {
        world.scene.freezeActiveMeshes();
        for (let attempt = 0; attempt < 200 && !(world.scene._activeMeshesFrozen && tasks.every((added) => added.objectRenderer._isFrozen)); attempt++) {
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
    return { world, addFrameGraphAsync, manager, owner, frame, freezeAsync, snapshot, dispose, draws, batches, tasks };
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

// a camera with the pose of the camera of the world: an evaluation draws the same with either
function Twin(world: IWorld) {
    const twin = new FreeCamera("twin", world.camera.position.clone(), world.scene);
    twin.rotation.copyFrom(world.camera.rotation);
    return twin;
}

// switches the camera of the scene until the next frame
function SwitchCamera(world: IWorld, camera: FreeCamera) {
    world.scene.activeCamera = camera;
    world.scene.onBeforeRenderObservable.addOnce(() => (world.scene.activeCamera = world.camera));
}

// a material whose render target the scene renders while an entry of the queues uses it
function TargetMaterial(world: IWorld, name: string, mode: number) {
    const target = new RenderTargetTexture(`${name} target`, 16, world.scene);
    const material = world.material(name, mode);
    Object.defineProperty(material, "hasRenderTargetTextures", { get: () => true });
    material.getRenderTargetTextures = () => {
        const targets = new SmartArray<RenderTargetTexture>(1);
        targets.push(target);
        return targets;
    };
    return material;
}

// two submeshes: the first uses the first material of the mesh (a multi material), the second the second one
function SplitInTwo(mesh: Mesh) {
    mesh.subdivide(2);
    mesh.subMeshes[1].materialIndex = 1;
}

// a mesh with two submeshes whose materials have render targets, a producer then a consumer, that the scene evaluates in the reverse order
// (an object renderer dispatches them in their order): the consumer is opaque, or transparent as the producer (one queue)
function BuildReversedPair(world: IWorld, consumerMode = Material.MATERIAL_OPAQUE) {
    const pair = new MultiMaterial("pair", world.scene);
    pair.subMaterials.push(TargetMaterial(world, "producer", Material.MATERIAL_ALPHABLEND), TargetMaterial(world, "consumer", consumerMode));
    SplitInTwo(world.box("pair", 0, 0, 2, pair));
    world.box("unrelated", 0, 0, -2, world.material("plain", Material.MATERIAL_OPAQUE));
    world.scene.getActiveSubMeshCandidates = (mesh: AbstractMesh) => {
        const subMeshes = mesh.subMeshes.slice().reverse();
        return { data: subMeshes, length: subMeshes.length };
    };
}

// a source, a mesh between, an instance and a mirrored instance of the source
function BuildInstances(world: IWorld) {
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
}

// a source, an instance of it with its own edges renderer, and another mesh
function BuildEdgedInstance(world: IWorld) {
    const material = world.material("opaque", Material.MATERIAL_OPAQUE);
    const source = world.box("source", 0, 0, 2, material);
    const instance = source.createInstance("edged instance");
    instance.position.set(0, 2, 0);
    instance.enableEdgesRendering();
    world.meshes.push(instance);
    world.box("other", 0, 0, -2, material);
}

// a custom level of detail selector draws "chosen" (an invisible mesh of its own) for "chooser"
function BuildCustomSelection(world: IWorld) {
    const material = world.material("transparent");
    world.box("first", 0, 0, 2, material);
    const chooser = world.box("chooser", 0, 0, 0, material);
    world.box("last", 0, 0, -2, material);
    const chosen = CreateBox("chosen", { size: 0.5 }, world.scene);
    chosen.material = material;
    chosen.isVisible = false;
    world.scene.customLODSelector = (mesh) => (mesh === chooser ? chosen : mesh);
}

// a custom level of detail selector draws "chosen" for "chooser" with the camera of the world, "twin chosen" with any other camera
function BuildCameraSelection(world: IWorld) {
    BuildCustomSelection(world);
    const chooser = world.scene.getMeshByName("chooser");
    const chosen = world.scene.getMeshByName("chosen");
    const twinChosen = CreateBox("twin chosen", { size: 0.25 }, world.scene);
    twinChosen.material = chosen!.material;
    twinChosen.isVisible = false;
    world.scene.customLODSelector = (mesh, camera) => (mesh === chooser ? (camera === world.camera ? chosen : twinChosen) : mesh);
}

const Scenarios: IScenario[] = [
    {
        // the readiness is checked for each source, as the normal path does
        name: "an instance of a replaced mesh is rejected by the readiness check: the source and its other instances draw the replacements",
        paths: Paths,
        build: BuildInstances,
        waits: true,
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
        build: BuildCustomSelection,
        change: (world, frame) => {
            Reverse(world.scene.getMeshByName("chosen") as Mesh);
            frame();
        },
    },
    {
        // the association is recorded as the evaluation that freezes dispatched, before its observers run
        name: "an observer of the evaluation that freezes switches the camera, then a mesh a custom level of detail selector draws for another mesh is replaced",
        paths: Paths,
        build: BuildCustomSelection,
        freeze: (world) => {
            const twin = Twin(world);
            const renderer = world.renderer();
            if (!renderer) {
                world.scene.onAfterActiveMeshesEvaluationObservable.addOnce(() => SwitchCamera(world, twin));
                return;
            }
            // the last observer of the evaluation of the renderer (outside its renderings: the evaluation that freezes) selects with the twin
            const observer = world.scene.onAfterParticlesRenderingObservable.add(() => {
                if (world.engine.currentRenderPassId !== renderer.renderPassId) {
                    world.scene.onAfterParticlesRenderingObservable.remove(observer);
                    renderer.cameraForLOD = twin;
                    world.scene.onBeforeRenderObservable.addOnce(() => (renderer.cameraForLOD = world.camera));
                }
            });
        },
        change: (world, frame) => {
            Reverse(world.scene.getMeshByName("chosen") as Mesh);
            frame();
        },
    },
    {
        // the selection of a source is the one the evaluation made for it, whatever camera it made it with
        name: "the readiness check of the last mesh switches the camera during the evaluation that freezes, then a mesh a custom level of detail selector draws for an earlier mesh is replaced",
        paths: ["the scene"],
        build: BuildCustomSelection,
        freeze: (world) => {
            const twin = Twin(world);
            const last = world.meshes[2];
            const isReady = last.isReady.bind(last);
            let armed = true;
            vi.spyOn(last, "isReady").mockImplementation((completeCheck?: boolean) => {
                // the check of the evaluation (the one of the readiness of the scene is complete)
                if (armed && !completeCheck) {
                    armed = false;
                    SwitchCamera(world, twin);
                }
                return isReady(completeCheck);
            });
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
    {
        // within a source, the order of the evaluation is the order of its submesh candidates, not the one of the submeshes of its mesh
        name: "an unrelated mesh is replaced while the submesh candidates reverse a producer and a consumer of render targets on one mesh",
        paths: Paths,
        build: (world) => BuildReversedPair(world),
        change: (world, frame) => {
            Reverse(world.meshes[1] as Mesh);
            frame();
        },
    },
    {
        name: "a mesh whose submesh candidates reverse a producer and a consumer of render targets gets two new submeshes",
        paths: Paths,
        build: (world) => BuildReversedPair(world),
        change: (world, frame) => {
            SplitInTwo(world.meshes[0] as Mesh);
            frame();
        },
    },
    {
        // an edges renderer registered by the activation of an instance (InstancedMesh._postActivate), not by a dispatch
        name: "an instance with its own edges renderer shares the geometry of its source, and another mesh is replaced",
        paths: Paths,
        build: BuildEdgedInstance,
        change: (world, frame) => {
            Reverse(world.meshes[2] as Mesh);
            frame();
        },
    },
    {
        name: "the source of an instance with its own edges renderer is replaced",
        paths: Paths,
        build: BuildEdgedInstance,
        change: (world, frame) => {
            Reverse(world.meshes[0] as Mesh);
            frame();
        },
    },
    {
        // the batch draws the accepted sources only (the scene asks the source for the readiness of its instances: the frame graph only)
        name: "the source of a replaced mesh is rejected by the readiness check: its instances draw the replacements without it",
        paths: ["a frame graph object renderer"],
        build: BuildInstances,
        waits: true,
        change: (world, frame) => {
            Reject(world, [world.meshes[0]]);
            Reverse(world.meshes[0] as Mesh);
            frame();
        },
    },
    {
        // a rejected source waits on its own: it draws once it is ready, with no new release
        name: "an instance of a replaced mesh is rejected by the readiness check for one frame, then accepted",
        paths: Paths,
        build: BuildInstances,
        change: (world, frame) => {
            const accept = Reject(world, [world.meshes[2]]);
            Reverse(world.meshes[0] as Mesh);
            frame();
            accept();
            frame();
        },
    },
    {
        // the edges renderer an instance's activation registered follows the accepted sources
        name: "an instance with its own edges renderer is rejected by the readiness check, and its source is replaced",
        paths: Paths,
        build: BuildEdgedInstance,
        waits: true,
        change: (world, frame) => {
            Reject(world, [world.meshes[1]]);
            Reverse(world.meshes[0] as Mesh);
            frame();
        },
    },
    {
        // the activation of the instance registers its own edges renderer when the shared one is disabled (InstancedMesh._postActivate)
        name: "the source shares a disabled edges renderer with an instance that has its own, and another mesh is replaced",
        paths: Paths,
        build: (world) => {
            BuildEdgedInstance(world);
            const source = world.meshes[0] as Mesh;
            source.enableEdgesRendering();
            source.edgesShareWithInstances = true;
            source.edgesRenderer!.isEnabled = false;
        },
        change: (world, frame) => {
            Reverse(world.meshes[2] as Mesh);
            frame();
        },
    },
    {
        // the groups an edges renderer was registered in are distinct for each of the 33 groups (no 32 bit mask aliasing)
        name: "an instance with its own edges renderer draws in rendering group 32, no mesh draws in group 0, and another mesh is replaced",
        paths: Paths,
        groups: 33,
        build: (world) => {
            BuildEdgedInstance(world);
            world.meshes[0].renderingGroupId = 32;
            world.meshes[2].renderingGroupId = 1;
        },
        change: (world, frame) => {
            Reverse(world.meshes[2] as Mesh);
            frame();
        },
    },
    {
        // the mesh drawn for a source is the one the evaluation dispatched, not the selection of another camera stamped with the same frame
        name: "the readiness check of the last mesh switches to a camera that selected another level of detail in the same frame, during the evaluation that freezes, then the mesh drawn for an earlier mesh is replaced",
        paths: ["the scene"],
        build: BuildCameraSelection,
        freeze: (world) => {
            const twin = Twin(world);
            // both cameras select in the frame of the freeze
            world.scene.activeCameras = [twin, world.camera];
            world.scene.render();
            world.scene.activeCameras = [];
            world.scene.activeCamera = world.camera;
            const last = world.meshes[2];
            const isReady = last.isReady.bind(last);
            let armed = true;
            vi.spyOn(last, "isReady").mockImplementation((completeCheck?: boolean) => {
                if (armed && !completeCheck) {
                    armed = false;
                    SwitchCamera(world, twin);
                }
                return isReady(completeCheck);
            });
        },
        change: (world, frame) => {
            Reverse(world.scene.getMeshByName("chosen") as Mesh);
            frame();
        },
    },
    {
        // the entries kept since before the freeze (maintainStateBetweenFrames) keep the order of the evaluation that froze them
        name: "maintainStateBetweenFrames is on before the freeze, and an unrelated mesh is replaced while the submesh candidates reverse a producer and a consumer of render targets on one mesh",
        paths: ["the scene"],
        build: (world) => BuildReversedPair(world),
        freeze: (world) => {
            world.scene.renderingManager.maintainStateBetweenFrames = true;
        },
        change: (world, frame) => {
            Reverse(world.meshes[1] as Mesh);
            frame();
        },
    },
    {
        // the scene ranks the two submeshes in the reverse order, the object renderer in their order: each manager keeps its own ranks
        name: "the scene and an object renderer dispatch two transparent submeshes of a mesh in opposite orders, and an unrelated mesh is replaced",
        paths: Paths,
        build: (world) => BuildReversedPair(world, Material.MATERIAL_ALPHABLEND),
        change: (world, frame) => {
            Reverse(world.meshes[1] as Mesh);
            frame();
        },
    },
    {
        // in the default frozen mode, the replacements of a mesh off camera are queued: the frozen selection draws them once it is in view
        name: "a mesh gets two submeshes while the camera looks away, then the camera looks back",
        paths: Paths,
        build: (world) => {
            const material = world.material("transparent");
            world.box("first", 0, 0, 2, material);
            world.box("split", 0, 0, 0, material);
        },
        change: (world, frame) => {
            world.camera.setTarget(new Vector3(-20, 0, 0));
            frame();
            (world.meshes[1] as Mesh).subdivide(2);
            frame();
            world.camera.setTarget(Vector3.Zero());
            frame();
        },
    },
];

it.each(Scenarios.flatMap((scenario) => scenario.paths.map((path) => ({ ...scenario, path }))))(
    "refreshes frozen queues as an unfrozen evaluation of the same frame fills them, when $name, through $path",
    async ({ path, build, change, freeze, waits, groups }) => {
        const maxGroups = RenderingManager.MAX_RENDERINGGROUPS;
        RenderingManager.MAX_RENDERINGGROUPS = groups ?? maxGroups;
        const { world, addFrameGraphAsync, manager, owner, frame, freezeAsync, snapshot, dispose } = CreateWorld(path);
        try {
            build(world);
            if (path !== "the scene") {
                await addFrameGraphAsync();
            }
            frame();
            await world.scene.whenReadyAsync();
            frame();
            freeze?.(world);
            await freezeAsync();
            frame();
            const refreshes = vi.spyOn(owner(), "_dispatchReplacementSubMeshes");

            change(world, frame);
            expect(world.scene._activeMeshesFrozen).toBe(true);
            const refreshed = snapshot();
            expect(refreshes).toHaveBeenCalled();

            // Steady frames after the refresh: no refresh (a rejected source only has its readiness checked again), nothing changes. While
            // a source waits, its mesh is not evaluated again: nothing is dispatched, the queues are not merged (same backing arrays).
            refreshes.mockClear();
            const queues = manager().renderingGroups.flatMap((group) => (group ? group._queues.map((queue) => queue.data) : []));
            const evaluations = vi.spyOn(manager(), "_beginMeshReplacement");
            const merges = vi.spyOn(manager(), "_endReplacement");
            const dispatches = vi.spyOn(manager(), "dispatch");
            frame();
            frame();
            expect(refreshes.mock.results.map((result) => result.value)).toEqual(waits ? [true, true] : []);
            expect(evaluations.mock.results.every((result) => result.value === false)).toBe(true);
            expect(merges.mock.results.map((result) => result.value)).toEqual(waits ? [false, false] : []);
            expect(dispatches).not.toHaveBeenCalled();
            const after = manager().renderingGroups.flatMap((group) => (group ? group._queues.map((queue) => queue.data) : []));
            expect(after.length === queues.length && after.every((data, index) => data === queues[index])).toBe(true);
            expect(snapshot()).toEqual(refreshed);

            world.scene.unfreezeActiveMeshes();
            frame();
            expect(refreshed).toEqual(snapshot());
        } finally {
            dispose();
            RenderingManager.MAX_RENDERINGGROUPS = maxGroups;
        }
    }
);

// the searches of an edges renderer in an array (Array.prototype.indexOf, of which SmartArray.indexOf is one)
function SpyEdgesSearches() {
    const searches = vi.spyOn(Array.prototype, "indexOf");
    return {
        count: () => searches.mock.calls.filter((call) => call[0] instanceof EdgesRenderer).length,
        restore: () => searches.mockRestore(),
    };
}

it.each(Paths)("refreshes a batch of replaced meshes with one readiness check per source and no search of the queues, through %s", async (path) => {
    const { world, addFrameGraphAsync, frame, freezeAsync, snapshot, dispose } = CreateWorld(path);
    try {
        const material = world.material("transparent");
        for (let index = 0; index < 48; index++) {
            world.box(`box${index}`, 0, (index % 8) - 4, Math.floor(index / 8) - 3, material).enableEdgesRendering();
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
        expect(refreshed.groups[0].edges).toHaveLength(48);

        // One replacement among 47 retained edged meshes: the edges renderers they keep are found without a search.
        const retainedSearches = vi.spyOn(SmartArray.prototype, "indexOf");
        const edgesSearches = SpyEdgesSearches();
        Reverse(world.meshes[20] as Mesh);
        frame();
        const edgesSearchCount = edgesSearches.count();
        edgesSearches.restore();
        expect(edgesSearchCount).toBe(0);
        expect(retainedSearches).not.toHaveBeenCalled();
        retainedSearches.mockRestore();
        const retained = snapshot();
        expect(retained.groups[0].edges).toEqual(refreshed.groups[0].edges);

        world.scene.unfreezeActiveMeshes();
        frame();
        expect(retained).toEqual(snapshot());
    } finally {
        dispose();
    }
});

// What a readiness check run by a refresh can do to the queues being merged: turn maintainStateBetweenFrames on (which claims and compacts the
// queues), or render them. Two meshes are replaced; the readiness check of the second runs the code once the first one's replacement is queued.
const RefreshCallbacks = [
    { callback: "turns maintainStateBetweenFrames on", run: (manager: RenderingManager) => (manager.maintainStateBetweenFrames = true) },
    {
        callback: "renders",
        run: (manager: RenderingManager, world: IWorld) => {
            const renderer = world.renderer();
            if (renderer) {
                renderer.render();
            } else {
                world.scene.render();
            }
        },
    },
];

it.each(Paths.flatMap((path) => RefreshCallbacks.map((callback) => ({ path, ...callback }))))(
    "keeps the replacements of two meshes when the readiness check of the second $callback during the refresh, through $path",
    async ({ path, run }) => {
        const { world, addFrameGraphAsync, manager, frame, freezeAsync, dispose, draws } = CreateWorld(path);
        try {
            const material = world.material("transparent");
            const [a, b] = ["a", "b"].map((name, index) => world.box(name, 0, 0, 2 - 4 * index, material));
            world.box("other", 0, 3, 0, material);
            if (path !== "the scene") {
                await addFrameGraphAsync();
                world.renderer()!.customIsReadyFunction = (mesh) => mesh.isReady(true);
            }
            frame();
            await world.scene.whenReadyAsync();
            frame();
            await freezeAsync();
            const isReady = b.isReady.bind(b);
            let calls = 0;
            let waiting: AbstractMesh[] = [];
            vi.spyOn(b, "isReady").mockImplementation((...args) => {
                if (manager()._refreshing && calls++ === 0) {
                    // in the refresh, once the replacement of "a" is in the queues
                    waiting = manager()._replacedMeshes.slice();
                    run(manager(), world);
                }
                return isReady(...args);
            });
            Reverse(a);
            Reverse(b);
            for (let index = 0; index < 3; index++) {
                frame();
                const drawn = draws.slice();
                expect(drawn.filter((draw) => draw === "a 0+36")).toHaveLength(1);
                expect(drawn.filter((draw) => draw === "b 0+36")).toHaveLength(1);
                expect(drawn.filter((draw) => draw === "other 0+36")).toHaveLength(1);
            }
            expect(calls).toBeGreaterThan(0);
            expect(waiting).toEqual([a, b]);
            for (const mesh of [a, b]) {
                const queued = manager().renderingGroups[0]._queues[2];
                expect(queued.data.slice(0, queued.length)).toContain(mesh.subMeshes[0]);
            }
            manager().maintainStateBetweenFrames = false;
        } finally {
            dispose();
        }
    }
);

// everything an object reaches through its properties, arrays, maps and sets, except through a scene (which references all its meshes)
function ReachedMeshes(root: object) {
    const seen = new Set<object>([root]);
    const reached: string[] = [];
    const pending: object[] = [root];
    while (pending.length) {
        const value = pending.pop()!;
        const children = value instanceof Map ? [...value.keys(), ...value.values()] : value instanceof Set ? [...value] : Object.values(value);
        for (const child of children) {
            if (!child || typeof child !== "object" || seen.has(child) || child instanceof Scene) {
                continue;
            }
            seen.add(child);
            if (child instanceof AbstractMesh || child instanceof SubMesh) {
                reached.push(child instanceof SubMesh ? `submesh of ${child.getMesh().name}` : child.name);
                continue;
            }
            pending.push(child);
        }
    }
    return reached;
}

it.each(Paths)("references no mesh from the rendering manager of %s once it is disposed while frozen, without an unfreeze", async (path) => {
    const { world, addFrameGraphAsync, manager, frame, freezeAsync, dispose } = CreateWorld(path);
    try {
        const material = world.material("transparent");
        const [replaced, waiting] = ["replaced", "waiting"].map((name, index) => world.box(name, 0, 0, 2 - 4 * index, material));
        world.box("kept", 0, 3, 0, material);
        if (path !== "the scene") {
            await addFrameGraphAsync();
            world.renderer()!.customIsReadyFunction = (mesh) => mesh.isReady(true);
        }
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();
        // a refresh lists the entries (RenderingManager._dispatchOrder), and a mesh waits for its readiness (_replacedMeshes)
        Reject(world, [waiting]);
        Reverse(replaced);
        Reverse(waiting);
        frame();
        const disposed = manager();
        expect(disposed._replacedMeshes).toEqual([waiting]);
        expect(ReachedMeshes(disposed)).toContain("kept");
        if (path === "the scene") {
            world.scene.dispose();
        } else {
            // the renderer of the task (FrameGraph.dispose leaves its tasks to their owner)
            world.renderer()!.dispose();
        }
        expect(ReachedMeshes(disposed)).toEqual([]);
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

// A group that only draws sprites is not empty: with maintainStateBetweenFrames, the sprites stay dispatched and are not dispatched again.
it("keeps drawing the sprites of a group without meshes after a frozen refresh of a mesh of another group, with maintainStateBetweenFrames", async () => {
    const { world, frame, freezeAsync, dispose } = CreateWorld("the scene");
    try {
        world.box("replaced", 0, 0, 0, world.material("transparent"));
        const render = vi.fn();
        const sprites = { name: "sprites", renderingGroupId: 1, layerMask: 0x0fffffff, isReady: () => true, render, dispose: () => {} } as unknown as ISpriteManager;
        // what the sprite scene component sets on the scene
        for (const [key, value] of [
            ["spriteManagers", [sprites]],
            ["onBeforeSpritesRenderingObservable", new Observable()],
            ["onAfterSpritesRenderingObservable", new Observable()],
        ] as const) {
            Object.defineProperty(world.scene, key, { value, writable: true, configurable: true });
        }
        world.scene.renderingManager.maintainStateBetweenFrames = true;
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();
        for (const change of [() => Reverse(world.meshes[0] as Mesh), () => {}, () => {}]) {
            change();
            render.mockClear();
            frame();
            expect(render).toHaveBeenCalledTimes(1);
            expect(world.scene.renderingManager.renderingGroups[1]._empty).toBe(false);
        }
        world.scene.renderingManager.maintainStateBetweenFrames = false;
    } finally {
        dispose();
    }
});

// Without maintainStateBetweenFrames, removing the last sprite manager in a sprite-only group before an unrelated frozen refresh marks the group
// empty again once resetSprites() clears the non-retained sprite queue, so the group stops clearing depth/stencil.
it("stops clearing depth/stencil for a sprite-only group when its last sprite manager is removed before an unrelated frozen refresh", async () => {
    const { world, frame, freezeAsync, dispose } = CreateWorld("the scene");
    try {
        world.box("replaced", 0, 0, 0, world.material("transparent"));
        const render = vi.fn();
        const sprites = { name: "sprites", renderingGroupId: 1, layerMask: 0x0fffffff, isReady: () => true, render, dispose: () => {} } as unknown as ISpriteManager;
        for (const [key, value] of [
            ["spriteManagers", [sprites]],
            ["onBeforeSpritesRenderingObservable", new Observable()],
            ["onAfterSpritesRenderingObservable", new Observable()],
        ] as const) {
            Object.defineProperty(world.scene, key, { value, writable: true, configurable: true });
        }
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();

        const clearSpy = vi.spyOn(world.engine, "_clearBetweenRenderingGroups");
        render.mockClear();
        frame();
        expect(render).toHaveBeenCalledTimes(1);
        expect(clearSpy).toHaveBeenCalledTimes(1);
        expect(world.scene.renderingManager.renderingGroups[1]._empty).toBe(false);

        // Remove the last sprite manager from group 1, then trigger an unrelated frozen refresh in group 0
        (world.scene as unknown as { spriteManagers: ISpriteManager[] }).spriteManagers.length = 0;
        Reverse(world.meshes[0] as Mesh);
        clearSpy.mockClear();
        render.mockClear();
        frame();
        expect(render).not.toHaveBeenCalled();
        expect(world.scene.renderingManager.renderingGroups[1]._empty).toBe(true);
        expect(clearSpy).not.toHaveBeenCalled();
    } finally {
        dispose();
    }
});

// Two frozen object renderers sharing a mesh whose submesh array is reordered between their evaluations keep independent dispatch ranks.
it("keeps per-manager dispatch ranks when two frozen frame graph renderers record opposite submesh orders for a shared mesh", async () => {
    const { world, addFrameGraphAsync, frame, freezeAsync, dispose, tasks } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("transparent");
        const shared = world.box("shared", 0, 0, 0, material);
        shared.subdivide(2);
        const unrelated = world.box("unrelated", 0, 0, -2, material);
        await addFrameGraphAsync(2);
        const [sub0, sub1] = shared.subMeshes;
        const [rendererA, rendererB] = tasks.map((t) => t.objectRenderer);
        // Reorder shared.subMeshes during each renderer's readiness check so rendererA records [sub0, sub1] and rendererB records [sub1, sub0]
        rendererA.customIsReadyFunction = (mesh) => {
            if (mesh === shared) {
                shared.subMeshes = [sub0, sub1];
            }
            return mesh.isReady(true);
        };
        rendererB.customIsReadyFunction = (mesh) => {
            if (mesh === shared) {
                shared.subMeshes = [sub1, sub0];
            }
            return mesh.isReady(true);
        };
        frame();
        await world.scene.whenReadyAsync();
        frame();
        // Keep rendererB retained so its freeze evaluation also exercises the maintainStateBetweenFrames early return
        rendererB.renderingManager.maintainStateBetweenFrames = true;
        await freezeAsync();

        // Trigger a frozen refresh on unrelated; rendererA must keep [sub0, sub1] even after rendererB recorded [sub1, sub0]
        shared.subMeshes = [sub0, sub1];
        Reverse(unrelated);
        frame();
        expect(rendererA.renderingManager._dispatchOrder.filter((sm) => sm.getMesh() === shared)).toEqual([sub0, sub1]);
        expect(rendererB.renderingManager._dispatchOrder.filter((sm) => sm.getMesh() === shared)).toEqual([sub1, sub0]);
        rendererB.renderingManager.maintainStateBetweenFrames = false;
    } finally {
        dispose();
    }
});

// Nested ObjectRenderer draw: A rejects an instance, its before-rendering-manager observer renders B (which accepts the instance),
// and A still excludes the instance when A resumes drawing.
it("preserves an outer frozen renderer's rejected-instance batch when its before-rendering-manager observer renders another renderer that accepts the instance", async () => {
    const { world, addFrameGraphAsync, frame, freezeAsync, dispose, batches, tasks } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("transparent");
        const source = world.box("source", 0, 0, 0, material);
        const instance = source.createInstance("instance");
        instance.position.set(0, 2, 0);
        world.meshes.push(instance);
        await addFrameGraphAsync(2);
        const [rendererA, rendererB] = tasks.map((t) => t.objectRenderer);
        rendererA.customIsReadyFunction = (mesh) => mesh.isReady(true);
        rendererB.customIsReadyFunction = (mesh) => mesh.isReady(true);
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();

        rendererA.customIsReadyFunction = (mesh) => mesh !== instance && mesh.isReady(true);
        let nest = false;
        rendererA.onBeforeRenderingManagerRenderObservable.add(() => {
            if (nest) {
                nest = false;
                rendererB.render();
            }
        });

        Reverse(source);
        // First refresh both renderers, then run frames where A's observer nests B.render()
        for (let index = 0; index < 3; index++) {
            nest = true;
            frame();
            const batchesA = batches.filter((b) => b.pass === rendererA.renderPassId).map((b) => b.text);
            const batchesB = batches.filter((b) => b.pass === rendererB.renderPassId).map((b) => b.text);
            expect(batchesA).toEqual(["batch of source 0+36: self true, instances []"]);
            expect(batchesB.length).toBeGreaterThanOrEqual(1);
            for (const text of batchesB) {
                expect(text).toBe("batch of source 0+36: self true, instances [instance]");
            }
        }
    } finally {
        dispose();
    }
});

// If mesh A completes a material-target change and mesh B throws during the same refresh (and then stays unready),
// the completed material render target change is still published before the next draw.
it("publishes a completed material-target change when a later mesh throws during the same frozen refresh and then stays unready", async () => {
    const { world, manager, frame, freezeAsync, dispose } = CreateWorld("the scene");
    try {
        const plainMat = world.material("plain");
        const targetMat = world.material("withTarget");
        const rtt = new RenderTargetTexture("matTarget", 64, world.scene);
        Object.defineProperty(targetMat, "hasRenderTargetTextures", { get: () => true });
        targetMat.getRenderTargetTextures = () => {
            const arr = new SmartArray<RenderTargetTexture>(1);
            arr.push(rtt);
            return arr;
        };
        const a = world.box("a", 0, 0, 2, plainMat);
        const b = world.box("b", 0, 0, -2, plainMat);
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();
        expect(world.scene._materialsRenderTargets.data.slice(0, world.scene._materialsRenderTargets.length)).not.toContain(rtt);

        // Mesh A changes to targetMat and replaces its submeshes; mesh B replaces its submeshes and throws, then stays unready
        a.material = targetMat;
        Reverse(a);
        Reverse(b);
        const candidates = world.scene.getActiveSubMeshCandidates.bind(world.scene);
        let bReady = true;
        vi.spyOn(b, "isReady").mockImplementation(() => bReady);
        world.scene.getActiveSubMeshCandidates = (mesh: AbstractMesh) => {
            if (mesh === b && manager()._refreshing) {
                bReady = false;
                throw new Error("b failed");
            }
            return candidates(mesh);
        };

        expect(() => frame()).toThrow("b failed");
        expect(world.scene._materialsRenderTargets.data.slice(0, world.scene._materialsRenderTargets.length)).toContain(rtt);

        // Subsequent frames while b stays unready still have rtt published
        frame();
        expect(world.scene._materialsRenderTargets.data.slice(0, world.scene._materialsRenderTargets.length)).toContain(rtt);
    } finally {
        dispose();
    }
});

// Default frozen refresh culls replacement submeshes against the frozen evaluation's frustum, so an offscreen replacement range with its own
// material render target is not queued; keepFrustumCulling retains draw-time clipping when the camera looks away.
it("culls an offscreen replacement submesh with its own material target against the frozen frustum and retains draw-time clipping for keepFrustumCulling", async () => {
    const { world, frame, freezeAsync, dispose, draws } = CreateWorld("the scene");
    try {
        const visibleMat = world.material("visible");
        const offscreenMat = world.material("offscreen");
        const offscreenRtt = new RenderTargetTexture("offscreenTarget", 64, world.scene);
        Object.defineProperty(offscreenMat, "hasRenderTargetTextures", { get: () => true });
        offscreenMat.getRenderTargetTextures = () => {
            const arr = new SmartArray<RenderTargetTexture>(1);
            arr.push(offscreenRtt);
            return arr;
        };
        const multi = new MultiMaterial("multi", world.scene);
        multi.subMaterials.push(visibleMat, offscreenMat);
        // Build a mesh with vertices at x=0 (in view from camera at x=-10 looking at origin) and x=-30 (behind camera, outside frozen frustum)
        const mesh = world.box("splitMesh", 0, 0, 0, multi);
        const pos = mesh.getVerticesData("position")!;
        const vertCount = pos.length / 3;
        const halfVerts = vertCount / 2;
        for (let v = halfVerts; v < vertCount; v++) {
            pos[v * 3] -= 30;
        }
        mesh.setVerticesData("position", pos, true);
        mesh.subMeshes = [];
        new SubMesh(0, 0, halfVerts, 0, 18, mesh);
        new SubMesh(1, halfVerts, halfVerts, 18, 18, mesh);

        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();
        expect(world.scene._materialsRenderTargets.data.slice(0, world.scene._materialsRenderTargets.length)).not.toContain(offscreenRtt);

        // Replace both submeshes while frozen (camera unchanged): the offscreen range must stay culled and its RTT must not be added
        const oldSubs = mesh.subMeshes.slice();
        mesh.subMeshes = [];
        for (const s of oldSubs) {
            s.dispose();
        }
        new SubMesh(0, 0, halfVerts, 0, 18, mesh);
        new SubMesh(1, halfVerts, halfVerts, 18, 18, mesh);
        frame();
        expect(world.scene._materialsRenderTargets.data.slice(0, world.scene._materialsRenderTargets.length)).not.toContain(offscreenRtt);
        expect(draws).toContain("splitMesh 0+18");
        expect(draws).not.toContain("splitMesh 18+18");

        // Now verify keepFrustumCulling retains draw-time clipping when looking away and draws again when looking back
        world.scene.unfreezeActiveMeshes();
        const single = world.box("clipped", 0, 0, 0, visibleMat);
        frame();
        await world.scene.whenReadyAsync();
        await new Promise<void>((resolve, reject) => world.scene.freezeActiveMeshes(false, resolve, (msg) => reject(new Error(msg)), true, true));
        world.camera.setTarget(new Vector3(-20, 0, 0));
        Reverse(single);
        frame();
        expect(draws).not.toContain("clipped 0+36");
        world.camera.setTarget(Vector3.Zero());
        frame();
        expect(draws).toContain("clipped 0+36");
    } finally {
        dispose();
    }
});

// A failed initial freeze clears staged _recorded references so meshes from the partial evaluation are not retained.
it("clears staged LOD recording references when an initial freeze throws after recording a source", async () => {
    const { world, manager, frame, dispose } = CreateWorld("the scene");
    try {
        const material = world.material("transparent");
        const first = world.box("first", 0, 0, 2, material);
        const second = world.box("second", 0, 0, -2, material);
        frame();
        await world.scene.whenReadyAsync();
        const origCandidates = world.scene.getActiveSubMeshCandidates.bind(world.scene);
        world.scene.getActiveSubMeshCandidates = (mesh: AbstractMesh) => {
            if (mesh === second) {
                throw new Error("freeze interrupted");
            }
            return origCandidates(mesh);
        };
        expect(() => world.scene.freezeActiveMeshes()).toThrow("freeze interrupted");
        expect(first.isDisposed()).toBe(false);
        expect((manager() as unknown as { _recorded: AbstractMesh[]; _recordedCount: number })._recorded).toEqual([]);
        expect((manager() as unknown as { _recordedCount: number })._recordedCount).toBe(0);
    } finally {
        dispose();
    }
});

// Nested ObjectRenderer draw from a rendering-group observer: A rejects an instance, A installs its selector before rendering groups,
// and A's rendering-group observer triggers B's first refresh (which accepts the instance). B's refresh must not clobber A's installed
// selector before saving it, and steady draws must reuse save/restore storage without allocating.
it("preserves an outer frozen renderer's batch when a rendering-group observer renders a first-refresh inner renderer", async () => {
    const { world, addFrameGraphAsync, frame, freezeAsync, dispose, batches, tasks } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("transparent");
        const source = world.box("source", 0, 0, 0, material);
        source.enableEdgesRendering();
        source.edgesShareWithInstances = true;
        const instance = source.createInstance("instance");
        instance.position.set(0, 2, 0);
        world.meshes.push(instance);
        await addFrameGraphAsync(2);
        const [rendererA, rendererB] = tasks.map((t) => t.objectRenderer);
        rendererA.customIsReadyFunction = (mesh) => mesh.isReady(true);
        rendererB.customIsReadyFunction = (mesh) => mesh.isReady(true);
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();

        rendererA.customIsReadyFunction = (mesh) => mesh !== instance && mesh.isReady(true);
        const sharedEdges = source._edgesRenderer!;
        const edgeDraws: Array<{ pass: number; count: number }> = [];
        const origEdgeRender = sharedEdges.render.bind(sharedEdges);
        vi.spyOn(sharedEdges, "render").mockImplementation(() => {
            edgeDraws.push({ pass: world.engine.currentRenderPassId, count: sharedEdges.customInstances.length });
            origEdgeRender();
        });

        let nest = false;
        let insideOuterGroupObserver = false;
        let innerRefreshedInsideObserver = false;
        rendererB.customIsReadyFunction = (mesh) => {
            if (insideOuterGroupObserver) {
                innerRefreshedInsideObserver = true;
            }
            return mesh.isReady(true);
        };
        world.scene.onBeforeRenderingGroupObservable.add((info) => {
            if (nest && info.renderingManager === rendererA.renderingManager) {
                nest = false;
                insideOuterGroupObserver = true;
                try {
                    rendererB.initRender(64, 64);
                    rendererB.render();
                    rendererB.finishRender();
                } finally {
                    insideOuterGroupObserver = false;
                }
            }
        });

        Reverse(source);
        // Frame 0 exercises B's very first refresh nested inside A's rendering-group observer; frames 1-2 exercise steady nested draws
        for (let index = 0; index < 3; index++) {
            edgeDraws.length = 0;
            nest = true;
            frame();
            expect(innerRefreshedInsideObserver).toBe(true);
            const batchesA = batches.filter((b) => b.pass === rendererA.renderPassId).map((b) => b.text);
            const batchesB = batches.filter((b) => b.pass === rendererB.renderPassId).map((b) => b.text);
            expect(batchesA).toEqual(["batch of source 0+36: self true, instances []"]);
            expect(batchesB.length).toBeGreaterThanOrEqual(1);
            for (const text of batchesB) {
                expect(text).toBe("batch of source 0+36: self true, instances [instance]");
            }
            const edgesA = edgeDraws.filter((e) => e.pass === rendererA.renderPassId).map((e) => e.count);
            const edgesB = edgeDraws.filter((e) => e.pass === rendererB.renderPassId).map((e) => e.count);
            expect(edgesA).toEqual([1]);
            expect(edgesB.length).toBeGreaterThanOrEqual(1);
            for (const count of edgesB) {
                expect(count).toBe(2);
            }
        }

        // Steady frame where inner B throws during shared-edge world-matrix setup and A catches it:
        // A must resume with A's own renderPassId, batch, and edge list instead of inheriting B's pass ID.
        let throwOnceInB = false;
        let caughtInnerError = false;
        let passAfterCatch = -1;
        instance.onAfterWorldMatrixUpdateObservable.add(() => {
            if (throwOnceInB && world.engine.currentRenderPassId === rendererB.renderPassId) {
                throwOnceInB = false;
                throw new Error("inner B shared-edge matrix read failed");
            }
        });
        world.scene.onBeforeRenderingGroupObservable.clear();
        world.scene.onBeforeRenderingGroupObservable.add((info) => {
            if (nest && info.renderingManager === rendererA.renderingManager) {
                nest = false;
                try {
                    rendererB.initRender(64, 64);
                    rendererB.render();
                    rendererB.finishRender();
                } catch (err) {
                    if ((err as Error).message === "inner B shared-edge matrix read failed") {
                        caughtInnerError = true;
                        passAfterCatch = world.engine.currentRenderPassId;
                        rendererB.finishRender();
                    } else {
                        throw err;
                    }
                }
            }
        });
        edgeDraws.length = 0;
        instance.position.set(0, 3, 0);
        throwOnceInB = true;
        nest = true;
        frame();
        expect(caughtInnerError).toBe(true);
        expect(passAfterCatch).toBe(rendererA.renderPassId);
        expect(batches.filter((b) => b.pass === rendererA.renderPassId).map((b) => b.text)).toEqual(["batch of source 0+36: self true, instances []"]);
        expect(edgeDraws.filter((e) => e.pass === rendererA.renderPassId).map((e) => e.count)).toEqual([1]);
    } finally {
        dispose();
    }
});

// Two frozen object renderers whose readiness checks answer differently on the frame of the refresh: each one's batch and shared-edge
// instance list draws its own accepted sources (renderSelf, instances, customInstances), on that frame and on the steady frames after it,
// whatever the order of the renderers.
it.each((["the instance", "the source"] as const).flatMap((rejected) => (["first", "second"] as const).map((renderer) => ({ rejected, renderer }))))(
    "submits the batch of each of two frozen frame graph renderers when $rejected of a replaced mesh is rejected by the $renderer one",
    async ({ rejected, renderer }) => {
        const { world, addFrameGraphAsync, frame, freezeAsync, dispose, batches, tasks } = CreateWorld("a frame graph object renderer");
        try {
            const material = world.material("transparent");
            const source = world.box("source", 0, 0, 0, material);
            source.enableEdgesRendering();
            source.edgesShareWithInstances = true;
            const instance = source.createInstance("instance");
            instance.position.set(0, 2, 0);
            world.meshes.push(instance);
            await addFrameGraphAsync(2);
            for (const added of tasks) {
                added.objectRenderer.customIsReadyFunction = (mesh) => mesh.isReady(true);
            }
            frame();
            await world.scene.whenReadyAsync();
            frame();
            await freezeAsync();
            const rejecting = tasks[renderer === "first" ? 0 : 1].objectRenderer;
            const rejectedMesh = rejected === "the instance" ? instance : source;
            rejecting.customIsReadyFunction = (mesh) => mesh !== rejectedMesh && mesh.isReady(true);
            const sharedEdges = source._edgesRenderer!;
            const edgeDraws: Array<{ pass: number; matrices: unknown[] }> = [];
            const origEdgeRender = sharedEdges.render.bind(sharedEdges);
            vi.spyOn(sharedEdges, "render").mockImplementation(() => {
                edgeDraws.push({
                    pass: world.engine.currentRenderPassId,
                    matrices: sharedEdges.customInstances.data.slice(0, sharedEdges.customInstances.length),
                });
                origEdgeRender();
            });
            const expected = (pass: number) =>
                pass !== rejecting.renderPassId
                    ? "batch of source 0+36: self true, instances [instance]"
                    : rejected === "the instance"
                      ? "batch of source 0+36: self true, instances []"
                      : "batch of source 0+36: self false, instances [instance]";
            const expectedEdges = (pass: number) =>
                pass !== rejecting.renderPassId
                    ? [source.getWorldMatrix(), instance.getWorldMatrix()]
                    : rejected === "the instance"
                      ? [source.getWorldMatrix()]
                      : [instance.getWorldMatrix()];
            Reverse(source);
            for (let index = 0; index < 3; index++) {
                edgeDraws.length = 0;
                frame();
                expect(batches).toEqual(tasks.map((added) => ({ pass: added.objectRenderer.renderPassId, text: expected(added.objectRenderer.renderPassId) })));
                expect(edgeDraws).toEqual(tasks.map((added) => ({ pass: added.objectRenderer.renderPassId, matrices: expectedEdges(added.objectRenderer.renderPassId) })));
            }
        } finally {
            dispose();
        }
    }
);

// A refresh interrupted by an exception (the submesh candidates of a replaced mesh) keeps the mesh pending: the next frame draws its replacement.
it("draws the replacement of a mesh on the frame after its frozen refresh threw while evaluating its submesh candidates", async () => {
    const { world, manager, frame, freezeAsync, dispose, draws } = CreateWorld("the scene");
    try {
        const material = world.material("transparent");
        const [a] = ["a", "b"].map((name, index) => world.box(name, 0, 0, 2 - 4 * index, material));
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();
        const candidates = world.scene.getActiveSubMeshCandidates.bind(world.scene);
        let armed = true;
        world.scene.getActiveSubMeshCandidates = (mesh: AbstractMesh) => {
            if (armed && mesh === a && manager()._refreshing) {
                armed = false;
                throw new Error("candidates");
            }
            return candidates(mesh);
        };
        Reverse(a);
        expect(() => frame()).toThrow("candidates");
        for (let index = 0; index < 3; index++) {
            frame();
            expect(draws.filter((draw) => draw === "a 0+36")).toHaveLength(1);
            expect(draws.filter((draw) => draw === "b 0+36")).toHaveLength(1);
        }
        expect(manager()._replacedMeshes).toEqual([]);
    } finally {
        dispose();
    }
});

// The order of the entries of a mesh whose submesh candidates the scene reverses is restored in O(n log n), not by an insertion sort, on each
// refresh of another mesh.
it("orders the entries of a mesh with many reversed submesh candidates in a bounded number of writes when another mesh is replaced", async () => {
    const { world, manager, frame, freezeAsync, dispose } = CreateWorld("the scene");
    try {
        const count = 600;
        const material = world.material("transparent");
        const many = world.box("many", 0, 0, 2, material);
        many.subMeshes = [];
        for (let index = 0; index < count; index++) {
            new SubMesh(0, 0, many.getTotalVertices(), 0, 36, many);
        }
        const unrelated = world.box("unrelated", 0, 0, -2, material);
        world.scene.getActiveSubMeshCandidates = (mesh: AbstractMesh) => {
            const subMeshes = mesh.subMeshes.slice().reverse();
            return { data: subMeshes, length: subMeshes.length };
        };
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();
        const order = manager()._dispatchOrder;
        let writes = 0;
        const counted = new Proxy(order, {
            set: (target, key, value) => {
                if (key !== "length") {
                    writes++;
                }
                (target as unknown as Record<string | symbol, unknown>)[key] = value;
                return true;
            },
        });
        Object.defineProperty(manager(), "_dispatchOrder", { value: counted });
        for (let index = 0; index < 2; index++) {
            writes = 0;
            Reverse(unrelated);
            frame();
            expect(writes).toBeLessThan(4 * (count + 1));
            const entries = order.filter((subMesh) => subMesh.getMesh() === many);
            expect(entries).toEqual(many.subMeshes.slice().reverse());
        }
    } finally {
        dispose();
    }
});

// Calling freezeActiveMeshes a second time while a Frame Graph object renderer is already frozen preserves its captured
// instance (I -> S) and custom-selected LOD associations so a subsequent reindex continues drawing both.
it("keeps instance and custom LOD associations after a second freezeActiveMeshes call on a frozen frame graph renderer", async () => {
    const { world, addFrameGraphAsync, frame, freezeAsync, dispose, batches, draws } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("transparent");
        const source = world.box("source", 0, 0, 0, material);
        const instance = source.createInstance("instance");
        instance.position.set(0, 2, 0);
        world.meshes.push(instance);

        const master = world.box("master", 2, 0, 0, material);
        const lod = CreateBox("customLod", { size: 0.5 }, world.scene);
        lod.material = material;
        lod.isVisible = false;
        world.scene.customLODSelector = (mesh, camera) => (mesh === master ? lod : mesh.getLOD(camera));

        await addFrameGraphAsync(1);
        frame();
        await world.scene.whenReadyAsync();
        frame();

        await freezeAsync();
        // Second freeze while already frozen must not overwrite the recorded I -> S / master -> customLod mapping.
        await freezeAsync();

        Reverse(source);
        Reverse(lod);
        frame();

        expect(batches).toContainEqual(expect.objectContaining({ text: "batch of source 0+36: self true, instances [instance]" }));
        expect(draws).toContain("customLod 0+36");
    } finally {
        dispose();
    }
});

// With freezeMeshes = false (both keepFrustumCulling = false and true), moving both a mesh and the camera before subdividing preserves
// the frozen selection by evaluating replacement visibility in the frozen selection's coordinate space.
it.each([false, true])("keeps replacement submeshes when both mesh and camera moved under freezeMeshes=false and keepFrustumCulling=%s", async (keepFrustumCulling) => {
    const { world, frame, dispose, draws } = CreateWorld("the scene");
    try {
        const material = world.material("opaque");
        const mesh = world.box("moving", 0, 0, 0, material);
        frame();
        await world.scene.whenReadyAsync();
        await new Promise<void>((resolve, reject) => world.scene.freezeActiveMeshes(false, resolve, (msg) => reject(new Error(msg)), false, keepFrustumCulling));

        // Move both mesh and camera far outside the original freeze-time frustum while keeping the mesh in front of the moved camera.
        mesh.position.set(100, 0, 0);
        mesh.computeWorldMatrix(true);
        world.camera.position.set(100, 0, -10);
        world.camera.setTarget(new Vector3(100, 0, 0));
        world.scene.updateTransformMatrix(true);

        // Subdivide into 2 submeshes (len > 1) so frustum culling runs when keepFrustumCulling is false.
        mesh.subdivide(2);
        frame();

        expect(draws.filter((draw) => draw.startsWith("moving "))).toHaveLength(2);
    } finally {
        dispose();
    }
});

// Shared-edge world-matrix reads happen at draw time, never inside queue commit: if a world-matrix observer throws once on a replacement
// frame, the next frame still has both the updated material render target and the shared edge registrations/instances.
it.each([false, true])(
    "keeps edge registrations and material targets consistent on the next frame when a shared-edge world-matrix observer throws once (skipEvaluateActiveMeshes=%s)",
    async (skipEvaluateActiveMeshes) => {
        const { world, frame, dispose, draws } = CreateWorld("the scene");
        try {
            const oldMat = world.material("oldTarget");
            const oldRtt = new RenderTargetTexture("oldMatTarget", 64, world.scene);
            Object.defineProperty(oldMat, "hasRenderTargetTextures", { get: () => true });
            oldMat.getRenderTargetTextures = () => {
                const arr = new SmartArray<RenderTargetTexture>(1);
                arr.push(oldRtt);
                return arr;
            };
            const newMat = world.material("newTarget");
            const newRtt = new RenderTargetTexture("newMatTarget", 64, world.scene);
            Object.defineProperty(newMat, "hasRenderTargetTextures", { get: () => true });
            newMat.getRenderTargetTextures = () => {
                const arr = new SmartArray<RenderTargetTexture>(1);
                arr.push(newRtt);
                return arr;
            };

            const source = world.box("source", 0, 0, 0, oldMat);
            source.enableEdgesRendering();
            source.edgesShareWithInstances = true;
            const inst = source.createInstance("inst");
            inst.position.set(1, 0, 0);

            frame();
            await world.scene.whenReadyAsync();
            frame();
            await new Promise<void>((resolve, reject) => world.scene.freezeActiveMeshes(skipEvaluateActiveMeshes, resolve, (msg) => reject(new Error(msg)), false, false));
            const materialsRenderTargets = () => {
                const targets = (world.scene as unknown as { _materialsRenderTargets: SmartArray<RenderTargetTexture> })._materialsRenderTargets;
                return targets.data.slice(0, targets.length);
            };
            expect(materialsRenderTargets()).toContain(oldRtt);
            expect(materialsRenderTargets()).not.toContain(newRtt);

            // Change material target, dirty the instance's world matrix, and arm a throw-once world-matrix observer before replacing submeshes
            source.material = newMat;
            inst.position.set(2, 0, 0);
            let armed = true;
            inst.onAfterWorldMatrixUpdateObservable.add(() => {
                if (armed) {
                    armed = false;
                    throw new Error("world-matrix observer failed");
                }
            });
            Reverse(source);

            expect(() => frame()).toThrow("world-matrix observer failed");

            // Next frame must draw the replacement with the new material target (not the old one) and full shared-edge registrations/instances
            frame();
            const scheduledTargets = materialsRenderTargets();
            expect(scheduledTargets).toContain(newRtt);
            expect(scheduledTargets).not.toContain(oldRtt);
            const sharedEdges = source._edgesRenderer!;
            const groupEdges = source._renderingGroup!._edgesRenderers;
            expect(groupEdges.data.slice(0, groupEdges.length)).toContain(sharedEdges);
            const edgeMatrices = sharedEdges.customInstances.data.slice(0, sharedEdges.customInstances.length);
            expect(edgeMatrices).toHaveLength(2);
            expect(edgeMatrices).toContain(source.getWorldMatrix());
            expect(edgeMatrices).toContain(inst.getWorldMatrix());
            expect(draws).toContain("source 0+36");
        } finally {
            dispose();
        }
    }
);

// Shared edges (edgesShareWithInstances = true) rebuild customInstances from readiness-accepted sources on refresh so
// readiness-rejected instances do not keep drawing edges, and reappear once ready.
it("excludes readiness-rejected instances from shared edges customInstances on frozen refresh", async () => {
    const { world, frame, freezeAsync, dispose } = CreateWorld("the scene");
    try {
        const material = world.material("opaque");
        const source = world.box("source", 0, 0, 0, material);
        source.enableEdgesRendering();
        source.edgesShareWithInstances = true;
        const readyInst = source.createInstance("readyInst");
        readyInst.position.set(1, 0, 0);
        const rejectedInst = source.createInstance("rejectedInst");
        rejectedInst.position.set(2, 0, 0);
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();

        const sharedEdges = source._edgesRenderer!;
        expect(sharedEdges.customInstances.data.slice(0, sharedEdges.customInstances.length)).toContain(rejectedInst.getWorldMatrix());

        let rejectedReady = false;
        const origIsReady = rejectedInst.isReady.bind(rejectedInst);
        rejectedInst.isReady = (completeCheck?: boolean) => (rejectedReady ? origIsReady(completeCheck) : false);

        Reverse(source);
        frame();
        expect(sharedEdges.customInstances.length).toBe(2);
        const keptMatrices = sharedEdges.customInstances.data.slice(0, sharedEdges.customInstances.length);
        expect(keptMatrices).toContain(source.getWorldMatrix());
        expect(keptMatrices).toContain(readyInst.getWorldMatrix());
        expect(keptMatrices).not.toContain(rejectedInst.getWorldMatrix());

        rejectedReady = true;
        frame();
        expect(sharedEdges.customInstances.length).toBe(3);
        expect(sharedEdges.customInstances.data.slice(0, sharedEdges.customInstances.length)).toContain(rejectedInst.getWorldMatrix());
    } finally {
        dispose();
    }
});

// When a nested inner draw's shared-edge world-matrix observer unfreezes the scene, the active scopes must unwind in call order
// (inner B before outer A) and stop writing edges once invalidated so original selectors and edge matrices are restored.
it("unwinds nested frozen draw state in call order when a world-matrix observer unfreezes the scene", async () => {
    const { world, addFrameGraphAsync, frame, freezeAsync, dispose, tasks } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("transparent");
        const source = world.box("source", 0, 0, 0, material);
        source.enableEdgesRendering();
        source.edgesShareWithInstances = true;
        const instance = source.createInstance("instance");
        instance.position.set(0, 2, 0);
        world.meshes.push(instance);
        await addFrameGraphAsync(2);
        const [rendererA, rendererB] = tasks.map((t) => t.objectRenderer);
        rendererA.customIsReadyFunction = (mesh) => mesh.isReady(true);
        rendererB.customIsReadyFunction = (mesh) => mesh.isReady(true);
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();

        // Differing readiness so A skips instance (leaving instance's world matrix dirty until B reads it) while B accepts both
        rendererA.customIsReadyFunction = (mesh) => mesh !== instance && mesh.isReady(true);
        rendererB.customIsReadyFunction = (mesh) => mesh.isReady(true);
        Reverse(source);
        frame();

        const sharedEdges = source._edgesRenderer!;
        const storage = source._getInstanceDataStorage();
        const originalOnlyForInstancesIntermediate = source._internalAbstractMeshDataInfo._onlyForInstancesIntermediate;
        const originalIntermediateDefaultRenderId = storage.visibleInstances!.intermediateDefaultRenderId;
        const originalEdgeMatrices = sharedEdges.customInstances.data.slice(0, sharedEdges.customInstances.length);

        let unfreezeOnceInB = true;
        let nest = true;
        instance.onAfterWorldMatrixUpdateObservable.add(() => {
            if (unfreezeOnceInB && world.engine.currentRenderPassId === rendererB.renderPassId) {
                unfreezeOnceInB = false;
                world.scene.unfreezeActiveMeshes();
            }
        });
        world.scene.onBeforeRenderingGroupObservable.add((info) => {
            if (nest && info.renderingManager === rendererA.renderingManager) {
                nest = false;
                rendererB.initRender(64, 64);
                rendererB.render();
                rendererB.finishRender();
            }
        });

        instance.position.set(0, 3, 0);
        world.scene.incrementRenderId();
        // Run rendererA directly (wrapping inner rendererB) without the subsequent frame-graph task rebuilding edges
        rendererA.initRender(64, 64);
        rendererA.render();
        rendererA.finishRender();

        expect(unfreezeOnceInB).toBe(false);
        expect(source._internalAbstractMeshDataInfo._onlyForInstancesIntermediate).toBe(originalOnlyForInstancesIntermediate);
        expect(storage.visibleInstances!.intermediateDefaultRenderId).toBe(originalIntermediateDefaultRenderId);
        expect(sharedEdges.customInstances.data.slice(0, sharedEdges.customInstances.length)).toEqual(originalEdgeMatrices);
    } finally {
        dispose();
    }
});

// Frozen-space replacement culling must not construct bounds on bounds-less replacement submeshes or overwrite live bounds
// when a moved mesh opts out of bounds synchronization.
it("preserves missing submesh bounds and doNotSyncBoundingInfo during frozen-space replacement culling", async () => {
    const { world, frame, dispose, draws } = CreateWorld("the scene");
    try {
        const material = world.material("opaque", Material.MATERIAL_OPAQUE);
        const boundsLessMesh = world.box("boundsLess", 0, 0, 0, material);
        const optOutMesh = world.box("optOut", 0, 0, 0, material);
        frame();
        await world.scene.whenReadyAsync();
        await new Promise<void>((resolve, reject) => world.scene.freezeActiveMeshes(false, resolve, (msg) => reject(new Error(msg)), false, false));

        // Move both meshes (opting out of bounds synchronization) and the camera perpendicular to +X (outside the freeze-time frustum)
        const savedFrustumPlanes = (world.scene as unknown as { _frozenFrustumPlanes: Plane[] })._frozenFrustumPlanes;
        expect(savedFrustumPlanes).toBeTruthy();

        boundsLessMesh.doNotSyncBoundingInfo = true;
        boundsLessMesh.position.set(0, 100, 0);
        boundsLessMesh.computeWorldMatrix(true);
        optOutMesh.doNotSyncBoundingInfo = true;
        optOutMesh.position.set(0, 100, 0);
        optOutMesh.computeWorldMatrix(true);

        world.camera.position.set(-10, 100, 0);
        world.camera.setTarget(new Vector3(0, 100, 0));
        world.scene.updateTransformMatrix(true);

        // Replace boundsLessMesh's submeshes with two submeshes deliberately created without bounding boxes
        const totalVertices = boundsLessMesh.getTotalVertices();
        const totalIndices = boundsLessMesh.getTotalIndices();
        const halfIndices = totalIndices / 2;
        boundsLessMesh.releaseSubMeshes();
        const sub0 = new SubMesh(0, 0, totalVertices, 0, halfIndices, boundsLessMesh, undefined, false);
        const sub1 = new SubMesh(0, 0, totalVertices, halfIndices, totalIndices - halfIndices, boundsLessMesh, undefined, false);
        expect((sub0 as unknown as { _boundingInfo: unknown })._boundingInfo).toBeFalsy();
        expect((sub1 as unknown as { _boundingInfo: unknown })._boundingInfo).toBeFalsy();

        // Also subdivide optOutMesh whose bounds were not synced with its moved world matrix;
        // verify its moved live bounds are genuinely outside the saved freeze-time frustum before refresh.
        optOutMesh.subdivide(2);
        const optOutCenterBefore = optOutMesh.getBoundingInfo().boundingBox.centerWorld.clone();
        const optOutSub0CenterBefore = optOutMesh.subMeshes[0].getBoundingInfo().boundingBox.centerWorld.clone();
        expect(optOutMesh.subMeshes[0].isInFrustum(savedFrustumPlanes)).toBe(false);
        expect(optOutMesh.subMeshes[1].isInFrustum(savedFrustumPlanes)).toBe(false);

        frame();

        // Bounds-less replacement submeshes must remain bounds-less and excluded from the queue
        expect((sub0 as unknown as { _boundingInfo: unknown })._boundingInfo).toBeFalsy();
        expect((sub1 as unknown as { _boundingInfo: unknown })._boundingInfo).toBeFalsy();
        expect(draws.filter((draw) => draw.startsWith("boundsLess "))).toHaveLength(0);
        // Opted-out mesh's subdivided replacements still draw via frozen-space scratch culling while keeping live bounds untouched
        expect(draws.filter((draw) => draw.startsWith("optOut "))).toHaveLength(2);
        expect(optOutMesh.getBoundingInfo().boundingBox.centerWorld.equals(optOutCenterBefore)).toBe(true);
        expect(optOutMesh.subMeshes[0].getBoundingInfo().boundingBox.centerWorld.equals(optOutSub0CenterBefore)).toBe(true);
    } finally {
        dispose();
    }
});

// A custom BoundingInfo subclass requiring extra constructor arguments and overriding isInFrustum must stay scoped
// to its own replacement submesh without throwing or leaking onto the scene-wide scratch BoundingInfo.
it("keeps custom BoundingInfo subclass culling scoped to its own replacement without leaking onto ordinary replacements", async () => {
    class CustomTagBoundingInfo extends BoundingInfo {
        public calls = 0;

        constructor(
            min: Vector3,
            max: Vector3,
            world: Matrix,
            private readonly _allow: boolean
        ) {
            if (arguments.length < 4) {
                throw new Error("CustomTagBoundingInfo requires explicit allow flag");
            }
            super(min, max, world);
        }

        public override isInFrustum(): boolean {
            this.calls++;
            return this._allow;
        }
    }

    const { world, frame, dispose, draws } = CreateWorld("the scene");
    try {
        const material = world.material("opaque", Material.MATERIAL_OPAQUE);
        const customMesh = world.box("custom", 0, 0, 0, material);
        const ordinaryMesh = world.box("ordinary", 0, 0, 0, material);
        frame();
        await world.scene.whenReadyAsync();
        await new Promise<void>((resolve, reject) => world.scene.freezeActiveMeshes(false, resolve, (msg) => reject(new Error(msg)), false, false));

        // Move both meshes and camera perpendicular to +X (outside the freeze-time frustum)
        customMesh.position.set(0, 100, 0);
        customMesh.computeWorldMatrix(true);
        ordinaryMesh.position.set(0, 100, 0);
        ordinaryMesh.computeWorldMatrix(true);
        world.camera.position.set(-10, 100, 0);
        world.camera.setTarget(new Vector3(0, 100, 0));
        world.scene.updateTransformMatrix(true);

        // Replace customMesh with 2 submeshes using CustomTagBoundingInfo (sub0 rejected, sub1 allowed).
        // Install customSub0Bounds with the mesh's un-cloned mutable world matrix before moving customMesh further
        // with doNotSyncBoundingInfo=true so its stored box/sphere stay at (0, 100, 0) while the matrix moves to (0, 200, 0).
        customMesh.subdivide(2);
        const origSub0Bounds = customMesh.subMeshes[0].getBoundingInfo();
        const origSub1Bounds = customMesh.subMeshes[1].getBoundingInfo();
        const customSub0Bounds = new CustomTagBoundingInfo(origSub0Bounds.minimum.clone(), origSub0Bounds.maximum.clone(), customMesh.getWorldMatrix(), false);
        const customSub1Bounds = new CustomTagBoundingInfo(origSub1Bounds.minimum.clone(), origSub1Bounds.maximum.clone(), customMesh.getWorldMatrix(), true);
        customMesh.subMeshes[0].setBoundingInfo(customSub0Bounds);
        customMesh.subMeshes[1].setBoundingInfo(customSub1Bounds);
        customMesh.doNotSyncBoundingInfo = true;
        customMesh.position.set(0, 200, 0);
        customMesh.computeWorldMatrix(true);

        const sub0BoxCenterBefore = customSub0Bounds.boundingBox.centerWorld.clone();
        const sub0BoxMinBefore = customSub0Bounds.boundingBox.minimumWorld.clone();
        const sub0BoxMaxBefore = customSub0Bounds.boundingBox.maximumWorld.clone();
        const sub0SphereCenterBefore = customSub0Bounds.boundingSphere.centerWorld.clone();
        const sub0SphereRadiusBefore = customSub0Bounds.boundingSphere.radiusWorld;

        // Also subdivide ordinaryMesh after customMesh
        ordinaryMesh.subdivide(2);

        frame();

        expect(customSub0Bounds.calls).toBe(1);
        expect(customSub1Bounds.calls).toBe(1);
        // Custom culling must remain strictly read-only with respect to the installed boundingBox and boundingSphere
        expect(customSub0Bounds.boundingBox.centerWorld.equals(sub0BoxCenterBefore)).toBe(true);
        expect(customSub0Bounds.boundingBox.minimumWorld.equals(sub0BoxMinBefore)).toBe(true);
        expect(customSub0Bounds.boundingBox.maximumWorld.equals(sub0BoxMaxBefore)).toBe(true);
        expect(customSub0Bounds.boundingSphere.centerWorld.equals(sub0SphereCenterBefore)).toBe(true);
        expect(customSub0Bounds.boundingSphere.radiusWorld).toBe(sub0SphereRadiusBefore);
        expect(draws.filter((draw) => draw.startsWith("custom "))).toHaveLength(1);
        expect(draws.filter((draw) => draw.startsWith("ordinary "))).toHaveLength(2);
    } finally {
        dispose();
    }
});

// Classic scene draws have no _popFrozenDrawState restore scope: if a world-matrix observer unfreezes during
// _applyFrozenSharedEdges, staging matrices before resetting customInstances keeps the prior edge list intact.
it("keeps prior shared-edge customInstances intact on a classic scene draw when unfreeze happens during a matrix read", async () => {
    const { world, frame, dispose } = CreateWorld("the scene");
    try {
        const material = world.material("opaque", Material.MATERIAL_OPAQUE);
        const source = world.box("source", 0, 0, 0, material);
        source.enableEdgesRendering();
        source.edgesShareWithInstances = true;
        const instance = source.createInstance("instance");
        instance.position.set(1, 0, 0);
        world.meshes.push(instance);

        frame();
        await world.scene.whenReadyAsync();
        await new Promise<void>((resolve, reject) => world.scene.freezeActiveMeshes(false, resolve, (msg) => reject(new Error(msg)), false, false));

        // Trigger a frozen refresh so shared-edge sources are recorded on the scene's RenderingManager
        Reverse(source);
        frame();

        const sharedEdges = source._edgesRenderer!;
        const priorCount = sharedEdges.customInstances.length;
        expect(priorCount).toBe(2);

        // On classic scene refreshes, lazy batchCaches stay null until _pushFrozenDrawState is called
        const frozenState = (world.scene as unknown as { _renderingManager: { _frozen: { batchCaches: unknown[] } } })._renderingManager._frozen;
        expect(frozenState.batchCaches.length).toBeGreaterThan(0);
        expect(frozenState.batchCaches.every((c) => c === null)).toBe(true);

        // Dirty the instance in onBeforeDrawPhaseObservable and unfreeze inside its world-matrix observer
        let unfrozeDuringEdgeRead = false;
        let observedEdgeCountAtRender = -1;
        const origEdgeRender = sharedEdges.render;
        vi.spyOn(sharedEdges, "render").mockImplementation(() => {
            observedEdgeCountAtRender = sharedEdges.customInstances.length;
            origEdgeRender.call(sharedEdges);
        });
        world.scene.onBeforeDrawPhaseObservable.addOnce(() => {
            instance.position.set(2, 0, 0);
            world.scene.incrementRenderId();
            instance.onAfterWorldMatrixUpdateObservable.addOnce(() => {
                unfrozeDuringEdgeRead = true;
                world.scene.unfreezeActiveMeshes();
            });
        });

        frame();

        expect(unfrozeDuringEdgeRead).toBe(true);
        expect(observedEdgeCountAtRender).toBe(priorCount);
    } finally {
        dispose();
    }
});

// When renderOpaqueMeshes is false, RenderingGroup.render skips the entire edge loop, so steady frozen draws must not read
// world matrices or copy/restore shared-edge instance lists.
it("skips shared-edge world-matrix reads when renderOpaqueMeshes is false on a refreshed frozen renderer", async () => {
    const { world, addFrameGraphAsync, frame, freezeAsync, dispose, tasks } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("opaque", Material.MATERIAL_OPAQUE);
        const source = world.box("source", 0, 0, 0, material);
        source.enableEdgesRendering();
        source.edgesShareWithInstances = true;
        const instance = source.createInstance("instance");
        instance.position.set(1, 0, 0);
        world.meshes.push(instance);
        await addFrameGraphAsync(1);
        const [renderer] = tasks.map((t) => t.objectRenderer);
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();

        // Trigger a frozen refresh so shared-edge sources are recorded for this renderer
        Reverse(source);
        frame();

        renderer.renderOpaqueMeshes = false;
        const sourceMatrixSpy = vi.spyOn(source, "getWorldMatrix");
        const instanceMatrixSpy = vi.spyOn(instance, "getWorldMatrix");
        renderer.initRender(64, 64);
        renderer.render();
        renderer.finishRender();

        expect(sourceMatrixSpy).not.toHaveBeenCalled();
        expect(instanceMatrixSpy).not.toHaveBeenCalled();
    } finally {
        dispose();
    }
});

// Nesting a second frozen renderer from a mesh's onBeforeRenderObservable must not clobber the outer draw's in-flight batchCache.
it("preserves the outer frozen renderer's batchCache when onBeforeRenderObservable nests another frozen renderer", async () => {
    const { world, addFrameGraphAsync, frame, freezeAsync, dispose, batches, tasks } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("opaque");
        const source = world.box("source", 0, 0, 0, material);
        const instance = source.createInstance("instance");
        instance.position.set(1, 0, 0);
        world.meshes.push(instance);
        await addFrameGraphAsync(2);
        const [rendererA, rendererB] = tasks.map((t) => t.objectRenderer);
        rendererA.customIsReadyFunction = (mesh) => mesh.isReady(true);
        rendererB.customIsReadyFunction = (mesh) => mesh.isReady(true);
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();

        rendererA.customIsReadyFunction = (mesh) => mesh !== instance && mesh.isReady(true);
        rendererB.customIsReadyFunction = (mesh) => mesh.isReady(true);
        Reverse(source);
        frame();

        let nest = true;
        source.onBeforeRenderObservable.add(() => {
            if (nest && world.engine.currentRenderPassId === rendererA.renderPassId) {
                nest = false;
                rendererB.initRender(64, 64);
                rendererB.render();
                rendererB.finishRender();
            }
        });

        frame();
        expect(nest).toBe(false);
        expect(batches.filter((b) => b.pass === rendererA.renderPassId).map((b) => b.text)).toEqual(["batch of source 0+36: self true, instances []"]);
        expect(batches.filter((b) => b.pass === rendererB.renderPassId).map((b) => b.text)).toContain("batch of source 0+36: self true, instances [instance]");
    } finally {
        dispose();
    }
});

// When a dirty instance's world-matrix observer recursively renders the same frozen ObjectRenderer during
// _applyFrozenSharedEdges, depth-owned staging keeps both inner and outer draws' full edge matrix lists intact.
it("preserves full shared-edge matrix lists for both inner and outer draws when an instance observer reenters the same frozen renderer", async () => {
    const { world, addFrameGraphAsync, frame, freezeAsync, dispose, tasks } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("opaque", Material.MATERIAL_OPAQUE);
        const source = world.box("source", 0, 0, 0, material);
        source.enableEdgesRendering();
        source.edgesShareWithInstances = true;
        const instance = source.createInstance("instance");
        instance.position.set(1, 0, 0);
        world.meshes.push(instance);
        await addFrameGraphAsync(1);
        const [renderer] = tasks.map((t) => t.objectRenderer);
        frame();
        await world.scene.whenReadyAsync();
        frame();
        await freezeAsync();

        // Refresh so shared-edge sources [source, instance] are recorded on renderer's RenderingManager
        Reverse(source);
        frame();

        const sharedEdges = source._edgesRenderer!;
        const recordedDrawMatrices: number[][] = [];
        const origEdgeRender = sharedEdges.render;
        vi.spyOn(sharedEdges, "render").mockImplementation(() => {
            const xs: number[] = [];
            for (let i = 0; i < sharedEdges.customInstances.length; i++) {
                xs.push(sharedEdges.customInstances.data[i].m[12]);
            }
            recordedDrawMatrices.push(xs);
            origEdgeRender.call(sharedEdges);
        });

        let reentered = false;
        instance.position.set(4, 0, 0);
        world.scene.incrementRenderId();
        instance.onAfterWorldMatrixUpdateObservable.addOnce(() => {
            reentered = true;
            renderer.initRender(64, 64);
            renderer.render();
            renderer.finishRender();
        });

        renderer.initRender(64, 64);
        renderer.render();
        renderer.finishRender();

        expect(reentered).toBe(true);
        // Both the inner reentrant draw and the outer resumed draw must see both source (x=0) and instance (x=4).
        expect(recordedDrawMatrices).toEqual([
            [0, 4],
            [0, 4],
        ]);
    } finally {
        dispose();
    }
});

// Two frame-graph ObjectRenderers with disjoint culled instance lists freezing together under WebGL2 mono storage
// (freezeMeshes = true) must keep instances from both cameras without wiping the first camera's instances or duplicating them.
it("keeps instances from all frame-graph object renderers when freezing together under mono instance storage", async () => {
    const { world, addFrameGraphAsync, frame, dispose, tasks } = CreateWorld("a frame graph object renderer");
    try {
        const material = world.material("opaque", Material.MATERIAL_OPAQUE);
        const source = world.box("source", -50, 0, 0, material);
        const instCam1 = source.createInstance("instCam1");
        instCam1.position.set(0, 0, 0);
        const instShared = source.createInstance("instShared");
        instShared.position.set(-25, 0, 0);
        const instCam2 = source.createInstance("instCam2");
        instCam2.position.set(-50, 1, 0);
        world.meshes.push(instCam1, instShared, instCam2);

        await addFrameGraphAsync(2);
        // Mirror FrameGraph nrge frozen meshes: task 0 sees instCam1 + instShared (source culled), task 1 sees source + instShared + instCam2.
        tasks[0].objectList = { meshes: [instCam1, instShared], particleSystems: [] };
        tasks[1].objectList = { meshes: [source, instShared, instCam2], particleSystems: [] };
        world.scene.frameGraph!.buildAsync && (await world.scene.frameGraph!.buildAsync());

        frame();
        await world.scene.whenReadyAsync();
        await new Promise<void>((resolve, reject) => world.scene.freezeActiveMeshes(true, resolve, (msg) => reject(new Error(msg)), true, false));

        const storage = source._getInstanceDataStorage();
        const frozenVisible = storage.previousBatch?.visibleInstances[0] ?? [];
        expect(frozenVisible).toEqual([instCam1, instShared, instCam2]);
    } finally {
        dispose();
    }
});
