import { afterEach, describe, expect, it, vi } from "vitest";
import { VertexData } from "core/Meshes/mesh.vertexData";
import { GeometryCollectionBlock } from "core/Meshes/Node/Blocks/geometryCollectionBlock";
import { GeometryInputBlock } from "core/Meshes/Node/Blocks/geometryInputBlock";
import { GeometryOutputBlock } from "core/Meshes/Node/Blocks/geometryOutputBlock";
import { NodeGeometryBlockConnectionPointTypes } from "core/Meshes/Node/Enums/nodeGeometryConnectionPointTypes";
import { NodeGeometry } from "core/Meshes/Node/nodeGeometry";

function buildCollection(count: number) {
    const collection = new GeometryCollectionBlock("Collection");
    const inputs = [collection.geometry0, collection.geometry1, collection.geometry2, collection.geometry3];
    for (let i = 0; i < count; i++) {
        const data = new VertexData();
        // Tag each geometry with its index in the x of its only vertex
        data.positions = [i, 0, 0];
        data.indices = [0, 0, 0];
        const input = new GeometryInputBlock("Geometry" + i, NodeGeometryBlockConnectionPointTypes.Geometry);
        input.value = data;
        input.output.connectTo(inputs[i]);
    }
    const output = new GeometryOutputBlock("Output");
    collection.output.connectTo(output.geometry);
    const nodeGeometry = new NodeGeometry("collection");
    nodeGeometry.outputBlock = output;
    return nodeGeometry;
}

describe("GeometryCollectionBlock", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("picks each connected geometry equally often", () => {
        const count = 4;
        const draws = 400;
        const nodeGeometry = buildCollection(count);
        const picks = new Array(count).fill(0);
        let draw = 0;
        // Evenly spread values over [0, 1), as a uniform generator would give
        vi.spyOn(Math, "random").mockImplementation(() => (draw++ + 0.5) / draws);

        for (let i = 0; i < draws; i++) {
            nodeGeometry.build();
            picks[nodeGeometry.vertexData!.positions![0]]++;
        }

        expect(picks).toEqual([100, 100, 100, 100]);
    });

    it("returns the only geometry when one is connected", () => {
        const nodeGeometry = buildCollection(1);
        vi.spyOn(Math, "random").mockReturnValue(0.999);
        nodeGeometry.build();
        expect(nodeGeometry.vertexData!.positions![0]).toBe(0);
    });
});
