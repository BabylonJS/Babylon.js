import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { NodeRenderGraphSelectionOutlineLayerBlock } from "core/FrameGraph/Node/Blocks/Layers/selectionOutlineLayerBlock";
import { Scene } from "core/scene";

describe("NodeRenderGraphSelectionOutlineLayerBlock", () => {
    let engine: NullEngine;
    let scene: Scene;
    let graph: FrameGraph;
    let block: NodeRenderGraphSelectionOutlineLayerBlock;

    beforeEach(() => {
        engine = new NullEngine();
        // The block's object renderer task has a depth peeling renderer, which asks for a texture layout the null engine has no context for
        (engine as unknown as { buildTextureLayout: () => number[] }).buildTextureLayout = () => [];
        scene = new Scene(engine);
        graph = new FrameGraph(scene);
        block = new NodeRenderGraphSelectionOutlineLayerBlock("Selection outline", graph, scene);
    });

    afterEach(() => {
        block.dispose();
        graph.dispose();
        scene.dispose();
        engine.dispose();
    });

    it("should expose the outline method of its layer, with the tridirectional default", () => {
        expect(block.outlineMethod).toBe(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        block.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        expect(block.task.layer.outlineMethod).toBe(Constants.OUTLINELAYER_SAMPLING_ANTIALIASED);
    });

    it("should serialize the outline method, and parse older blocks without one as tridirectional", () => {
        block.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        block.outlineThickness = 5;
        const serialized = JSON.parse(JSON.stringify(block.serialize()));
        expect(serialized.outlineMethod).toBe(Constants.OUTLINELAYER_SAMPLING_ANTIALIASED);

        const restored = new NodeRenderGraphSelectionOutlineLayerBlock("Restored", graph, scene);
        try {
            restored._deserialize(serialized);
            expect(restored.outlineMethod).toBe(Constants.OUTLINELAYER_SAMPLING_ANTIALIASED);
            expect(restored.outlineThickness).toBe(5);

            delete serialized.outlineMethod;
            restored._deserialize(serialized);
            expect(restored.outlineMethod).toBe(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        } finally {
            restored.dispose();
        }
    });

    it("should keep the outline method when a texture setting creates the task again", () => {
        block.outlineMethod = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
        const task = block.task;
        block.layerTextureRatio = 0.5;
        expect(block.task).not.toBe(task);
        expect(block.outlineMethod).toBe(Constants.OUTLINELAYER_SAMPLING_ANTIALIASED);
        // From the start, so the new layer tracks bounds and records its mask for that method
        expect(block.task.layer._isAntialiased).toBe(true);
    });
});
