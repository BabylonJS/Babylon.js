import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FrameGraphSSAO2Task } from "core/FrameGraph/Tasks/PostProcesses/ssao2Task";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

describe("FrameGraphSSAO2Task", () => {
    let engine: NullEngine;
    let scene: Scene;
    let graph: FrameGraph;

    const createTexture = (name: string) =>
        graph.textureManager.createRenderTargetTexture(name, {
            size: { width: 4, height: 4 },
            sizeIsPercentage: false,
            options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA] },
        });

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        graph = new FrameGraph(scene);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("should build the orthographic variant before the graph checks that the SSAO effect is ready", async () => {
        // A standalone task has no camera on its post-process until the pass executes. Recording must build the variant of the
        // task's camera, or the graph waits for the perspective effect and the first frame draws with the wrong projection.
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        const task = new FrameGraphSSAO2Task("SSAO", graph);
        task.sourceTexture = createTexture("source");
        task.depthTexture = createTexture("depth");
        task.normalTexture = createTexture("normal");
        task.camera = camera;
        graph.addTask(task);
        vi.spyOn(graph.textureManager, "_allocateTextures").mockImplementation(() => {});
        vi.spyOn(task, "_initializePasses").mockImplementation(() => {});
        const definesAtReadinessCheck: string[] = [];
        vi.spyOn(task.postProcess, "isReady").mockImplementation(() => {
            definesAtReadinessCheck.push(task.drawWrapper.effect!.defines);
            return true;
        });

        await graph.buildAsync();

        expect(definesAtReadinessCheck).not.toHaveLength(0);
        for (const defines of definesAtReadinessCheck) {
            expect(defines).toContain("#define ORTHOGRAPHIC_CAMERA");
        }
    });
});
