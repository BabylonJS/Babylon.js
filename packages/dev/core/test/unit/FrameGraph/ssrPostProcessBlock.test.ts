import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { NodeRenderGraphBlockConnectionPointTypes } from "core/FrameGraph/Node/Types/nodeRenderGraphTypes";
import { NodeRenderGraphInputBlock } from "core/FrameGraph/Node/Blocks/inputBlock";
import { NodeRenderGraphSSRPostProcessBlock } from "core/FrameGraph/Node/Blocks/PostProcesses/ssrPostProcessBlock";
import { Scene } from "core/scene";

describe("NodeRenderGraphSSRPostProcessBlock", () => {
    let engine: NullEngine;
    let scene: Scene;
    let graph: FrameGraph;
    let block: NodeRenderGraphSSRPostProcessBlock;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        graph = new FrameGraph(scene);
        block = new NodeRenderGraphSSRPostProcessBlock("SSR", graph, scene);
    });

    afterEach(() => {
        block.dispose();
        graph.dispose();
        scene.dispose();
        engine.dispose();
    });

    const buildWith = (normalType: NodeRenderGraphBlockConnectionPointTypes, depthType: NodeRenderGraphBlockConnectionPointTypes) => {
        const normal = new NodeRenderGraphInputBlock("normal", graph, scene, normalType);
        const depth = new NodeRenderGraphInputBlock("depth", graph, scene, depthType);
        block.geomNormal.connectedPoint?.disconnectFrom(block.geomNormal);
        block.geomDepth.connectedPoint?.disconnectFrom(block.geomDepth);
        normal.output.connectTo(block.geomNormal);
        depth.output.connectTo(block.geomDepth);
        (block as unknown as { _buildBlock: (state: object) => void })._buildBlock({});
        const { normalsAreInWorldSpace, normalsAreUnsigned, useScreenspaceDepth } = block.task.ssr;
        return { normalsAreInWorldSpace, normalsAreUnsigned, useScreenspaceDepth };
    };

    it("sets the encoding of the normals and of the depth from the connected textures each time it is built", () => {
        const { TextureViewNormal, TextureWorldNormal, TextureViewDepth, TextureScreenDepth } = NodeRenderGraphBlockConnectionPointTypes;
        const view = { normalsAreInWorldSpace: false, normalsAreUnsigned: false, useScreenspaceDepth: false };

        expect(buildWith(TextureViewNormal, TextureViewDepth)).toEqual(view);
        expect(buildWith(TextureWorldNormal, TextureScreenDepth)).toEqual({ normalsAreInWorldSpace: true, normalsAreUnsigned: true, useScreenspaceDepth: true });
        expect(buildWith(TextureViewNormal, TextureViewDepth)).toEqual(view);
    });
});
