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

    const createTexture = (name: string, samples: number, format = Constants.TEXTUREFORMAT_RGBA) =>
        graph.textureManager.createRenderTargetTexture(name, {
            size: { width: 4, height: 4 },
            sizeIsPercentage: false,
            options: { createMipMaps: false, samples, types: [Constants.TEXTURETYPE_FLOAT], formats: [format] },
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

    // A task whose caller gives it a layer texture, multisampled by default
    const createTask = (outlineMethod: number, layerTextureFormat = Constants.TEXTUREFORMAT_RGBA, layerTextureSamples = 4) => {
        const objectTask = new FrameGraphObjectRendererTask("objects", graph, scene);
        objectTask.targetTexture = createTexture("objects", 1);
        objectTask.camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        objectTask.objectList = { meshes: [], particleSystems: [] };
        const task = new FrameGraphSelectionOutlineLayerTask("outline", graph, scene, { outlineMethod, useDepthOcclusion: false });
        task.targetTexture = objectTask.outputTexture;
        task.objectRendererTask = objectTask;
        task.layerTexture = createTexture("layer", layerTextureSamples, layerTextureFormat);
        graph.addTask(objectTask);
        graph.addTask(task);
        for (const pass of [objectTask, task]) {
            vi.spyOn(pass, "_initializePasses").mockImplementation(() => {});
            vi.spyOn(pass, "_execute").mockImplementation(() => {});
        }
        vi.spyOn(graph, "whenReadyAsync").mockResolvedValue();
        return { task, objectTask };
    };
    const maskFormat = (task: FrameGraphSelectionOutlineLayerTask) => {
        const handle = task.objectRendererForLayer.targetTexture as FrameGraphTextureHandle;
        return graph.textureManager.getTextureCreationOptions(handle).options.formats![0];
    };
    const maskSamples = (task: FrameGraphSelectionOutlineLayerTask) => {
        const handle = task.objectRendererForLayer.targetTexture as FrameGraphTextureHandle;
        return graph.textureManager.getTextureCreationOptions(handle).options.samples;
    };

    it("should keep a multisampled layer texture for the default outline", async () => {
        const { task } = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        await graph.buildAsync(false);
        expect(maskSamples(task)).toBe(4);
    });

    it("should render the antialiased outline's mask to a single-sample texture, also after switching to it", async () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const { task } = createTask(Constants.OUTLINELAYER_SAMPLING_ANTIALIASED);
        await graph.buildAsync(false);
        // A multisample resolve would average the selection ids the antialiased outline reads
        expect(maskSamples(task)).toBe(1);
        expect(warn).toHaveBeenCalledTimes(1);

        // Switching methods records the graph again before it next executes, which picks the mask texture for the new method
        const build = vi.spyOn(graph, "buildAsync");
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL;
        expect(build).not.toHaveBeenCalled();
        graph.execute();
        expect(build).toHaveBeenCalledTimes(1);
        await build.mock.results[0].value;
        expect(maskSamples(task)).toBe(4);
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        graph.execute();
        await build.mock.results[1].value;
        expect(maskSamples(task)).toBe(1);
    });

    it("should rebuild after the frame when the outline method changes while the graph executes", async () => {
        const { task, objectTask } = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        await graph.buildAsync(false);
        const build = vi.spyOn(graph, "buildAsync");
        const release = vi.spyOn(graph.textureManager, "_releaseTextures");
        const executeTask = vi.spyOn(task, "_execute");

        // A render callback of the frame changes the method: the frame's passes keep their textures
        vi.mocked(objectTask._execute).mockImplementationOnce(() => {
            task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        });
        graph.execute();
        expect(build).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
        expect(executeTask).toHaveBeenCalledTimes(1);

        // The next execute builds instead of running the passes
        graph.execute();
        expect(build).toHaveBeenCalledTimes(1);
        expect(executeTask).toHaveBeenCalledTimes(1);
        await build.mock.results[0].value;
        expect(maskSamples(task)).toBe(1);
        graph.execute();
        expect(executeTask).toHaveBeenCalledTimes(2);
    });

    it("should run one rebuild at a time for overlapping changes, and report a failed one", async () => {
        const { task } = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        await graph.buildAsync(false);
        const build = vi.spyOn(graph, "buildAsync");

        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_OCTADIRECTIONAL;
        graph.execute();
        expect(build).toHaveBeenCalledTimes(1);

        // Changes while that build runs wait for it, then make one more build
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        graph.execute();
        graph.execute();
        expect(build).toHaveBeenCalledTimes(1);
        await build.mock.results[0].value;
        graph.execute();
        expect(build).toHaveBeenCalledTimes(2);
        await build.mock.results[1].value;
        expect(maskSamples(task)).toBe(1);

        // A rebuild that fails is reported, not left as an unhandled rejection
        const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});
        build.mockRejectedValueOnce(new Error("no device"));
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL;
        graph.execute();
        await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
        expect(error.mock.calls[0][0]).toContain("no device");
    });

    it("should not use a single-channel layer texture for the antialiased outline, nor create one", async () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        // The antialiased outline keeps the depth in the green channel, to tell which of two touching selections is in front
        const { task } = createTask(Constants.OUTLINELAYER_SAMPLING_ANTIALIASED, Constants.TEXTUREFORMAT_R, 1);
        task.layer._options.mainTextureFormat = Constants.TEXTUREFORMAT_R;
        await graph.buildAsync(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(maskFormat(task)).toBe(Constants.TEXTUREFORMAT_RG);
        expect(maskSamples(task)).toBe(1);
    });

    it("should keep a single-channel layer texture for the default outline", async () => {
        const { task } = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL, Constants.TEXTUREFORMAT_R, 1);
        await graph.buildAsync(false);
        expect(maskFormat(task)).toBe(Constants.TEXTUREFORMAT_R);
    });

    it("should record the graph again, after the frame, with a mask that has a color channel when the first color is used", async () => {
        const { task, objectTask } = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        task.layerTexture = undefined;
        await graph.buildAsync(false);
        expect(maskFormat(task)).toBe(Constants.TEXTUREFORMAT_RG);

        const build = vi.spyOn(graph, "buildAsync");
        task.layer.addSelection(MeshBuilder.CreateBox("plain", {}, scene));
        graph.execute();
        expect(build).not.toHaveBeenCalled();

        // The first color, added by a render callback while the graph executes, waits for the next execute
        vi.mocked(objectTask._execute).mockImplementationOnce(() => task.layer.addSelection(MeshBuilder.CreateBox("colored", {}, scene), 1));
        graph.execute();
        expect(build).not.toHaveBeenCalled();
        graph.execute();
        expect(build).toHaveBeenCalledTimes(1);
        await build.mock.results[0].value;
        expect(maskFormat(task)).toBe(Constants.TEXTUREFORMAT_RGBA);
        expect(maskSamples(task)).toBe(1);
    });

    it("should not use a caller's multisampled or two-channel layer texture once colors are used", async () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const { task } = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL, Constants.TEXTUREFORMAT_RG, 1);
        task.layer.addSelection(MeshBuilder.CreateBox("colored", {}, scene), 1);
        await graph.buildAsync(false);
        expect(maskFormat(task)).toBe(Constants.TEXTUREFORMAT_RGBA);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("should not build a graph that was never built when the outline method changes", () => {
        const { task } = createTask(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        const build = vi.spyOn(graph, "buildAsync");
        task.layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        graph.execute();
        expect(build).not.toHaveBeenCalled();
    });
});
