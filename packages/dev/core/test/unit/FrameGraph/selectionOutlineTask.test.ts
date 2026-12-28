import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { type FrameGraphTextureHandle } from "core/FrameGraph/frameGraphTypes";
import { FrameGraphSelectionOutlineLayerTask } from "core/FrameGraph/Tasks/Layers/selectionOutlineTask";
import { FrameGraphObjectRendererTask } from "core/FrameGraph/Tasks/Rendering/objectRendererTask";
import { Logger } from "core/Misc/logger";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { MeshBuilder } from "core/Meshes/meshBuilder";

describe("FrameGraphSelectionOutlineLayerTask", () => {
    let engine: NullEngine;
    let scene: Scene;
    let graph: FrameGraph;

    const createTexture = (name: string, samples: number) =>
        graph.textureManager.createRenderTargetTexture(name, {
            size: { width: 4, height: 4 },
            sizeIsPercentage: false,
            options: { createMipMaps: false, samples, types: [Constants.TEXTURETYPE_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA] },
        });

    beforeEach(() => {
        engine = new NullEngine();
        // The object renderer task's depth peeling renderer asks for a texture layout, which the null engine has no context for
        (engine as unknown as { buildTextureLayout: () => number[] }).buildTextureLayout = () => [];
        scene = new Scene(engine);
        graph = new FrameGraph(scene);
        vi.spyOn(graph.textureManager, "_allocateTextures").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    // A task whose caller gives it a multisampled layer texture
    const createTask = (outlineMethod: number) => {
        const objectTask = new FrameGraphObjectRendererTask("objects", graph, scene);
        objectTask.targetTexture = createTexture("objects", 1);
        objectTask.camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        objectTask.objectList = { meshes: [], particleSystems: [] };
        const task = new FrameGraphSelectionOutlineLayerTask("outline", graph, scene, { outlineMethod, useDepthOcclusion: false });
        task.targetTexture = objectTask.outputTexture;
        task.objectRendererTask = objectTask;
        task.layerTexture = createTexture("layer", 4);
        graph.addTask(objectTask);
        graph.addTask(task);
        for (const pass of [objectTask, task]) {
            vi.spyOn(pass, "_initializePasses").mockImplementation(() => {});
        }
        return task;
    };
    const maskSamples = (task: FrameGraphSelectionOutlineLayerTask) => {
        const handle = task.objectRendererForLayer.targetTexture as FrameGraphTextureHandle;
        return graph.textureManager.getTextureCreationOptions(handle).options.samples;
    };

    it("should keep a multisampled layer texture for the default outline", async () => {
        const task = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        await graph.buildAsync(false);
        expect(maskSamples(task)).toBe(4);
    });

    it("should render the antialiased outline's mask to a single-sample texture, also after switching to it", async () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const task = createTask(Constants.OUTLINELAYER_SAMPLING_ANTIALIASED);
        await graph.buildAsync(false);
        // A multisample resolve would average the selection ids the antialiased outline reads
        expect(maskSamples(task)).toBe(1);
        expect(warn).toHaveBeenCalledTimes(1);

        // Switching methods records the graph again, which picks the mask texture for the new method
        const build = vi.spyOn(graph, "buildAsync");
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL;
        await build.mock.results[0].value;
        expect(maskSamples(task)).toBe(4);
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        await build.mock.results[1].value;
        expect(maskSamples(task)).toBe(1);
        expect(build).toHaveBeenCalledTimes(2);
    });

    it("should record the graph again with a mask that has a color channel when the first color is used", async () => {
        const task = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        task.layerTexture = undefined;
        await graph.buildAsync(false);
        const maskFormat = () => {
            const handle = task.objectRendererForLayer.targetTexture as FrameGraphTextureHandle;
            return graph.textureManager.getTextureCreationOptions(handle).options.formats![0];
        };
        expect(maskFormat()).toBe(Constants.TEXTUREFORMAT_RG);

        const build = vi.spyOn(graph, "buildAsync");
        task.layer.addSelection(MeshBuilder.CreateBox("plain", {}, scene));
        expect(build).not.toHaveBeenCalled();
        task.layer.addSelection(MeshBuilder.CreateBox("colored", {}, scene), 1);
        expect(build).toHaveBeenCalledTimes(1);
        await build.mock.results[0].value;
        expect(maskFormat()).toBe(Constants.TEXTUREFORMAT_RGBA);
        expect(maskSamples(task)).toBe(1);
    });

    it("should not use a caller's multisampled or two-channel layer texture once colors are used", async () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const task = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        task.layer.addSelection(MeshBuilder.CreateBox("colored", {}, scene), 1);
        await graph.buildAsync(false);
        expect(maskSamples(task)).toBe(1);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("should not build a graph that was never built when the outline method changes", () => {
        const task = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        const build = vi.spyOn(graph, "buildAsync");
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        expect(build).not.toHaveBeenCalled();
    });
});
