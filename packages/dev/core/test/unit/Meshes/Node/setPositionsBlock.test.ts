import { describe, expect, it } from "vitest";
import { VertexData } from "core/Meshes/mesh.vertexData";
import { ConditionBlock, ConditionBlockTests } from "core/Meshes/Node/Blocks/conditionBlock";
import { GeometryInputBlock } from "core/Meshes/Node/Blocks/geometryInputBlock";
import { GeometryOutputBlock } from "core/Meshes/Node/Blocks/geometryOutputBlock";
import { SetPositionsBlock } from "core/Meshes/Node/Blocks/Set/setPositionsBlock";
import { NodeGeometryBlockConnectionPointTypes } from "core/Meshes/Node/Enums/nodeGeometryConnectionPointTypes";
import { NodeGeometryContextualSources } from "core/Meshes/Node/Enums/nodeGeometryContextualSources";
import { NodeGeometry } from "core/Meshes/Node/nodeGeometry";

describe("SetPositionsBlock", () => {
    it("keeps the bone influences of the remaining vertices when a vertex is removed", () => {
        const source = new VertexData();
        source.positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
        source.indices = [0, 1, 2, 1, 2, 3];
        source.matricesIndices = [0, 1, 2, 3, 10, 11, 12, 13, 20, 21, 22, 23, 30, 31, 32, 33];
        source.matricesWeights = [0.4, 0.1, 0.1, 0.1, 0.3, 0.2, 0.1, 0.1, 0.2, 0.2, 0.2, 0.1, 0.1, 0.2, 0.2, 0.2];
        source.matricesIndicesExtra = [4, 5, 6, 7, 14, 15, 16, 17, 24, 25, 26, 27, 34, 35, 36, 37];
        source.matricesWeightsExtra = [0.3, 0, 0, 0, 0.2, 0.1, 0, 0, 0.1, 0.1, 0.1, 0, 0.1, 0.1, 0.05, 0.05];

        const geometry = new GeometryInputBlock("Geometry", NodeGeometryBlockConnectionPointTypes.Geometry);
        geometry.value = source;
        const positions = new GeometryInputBlock("Positions");
        positions.contextualValue = NodeGeometryContextualSources.Positions;
        const vertexId = new GeometryInputBlock("VertexID");
        vertexId.contextualValue = NodeGeometryContextualSources.VertexID;

        // No position for vertex 0, which removes it
        const condition = new ConditionBlock("Condition");
        condition.test = ConditionBlockTests.NotEqual;
        condition.right.value = 0;
        vertexId.output.connectTo(condition.left);
        positions.output.connectTo(condition.ifTrue);

        const setPositions = new SetPositionsBlock("SetPositions");
        geometry.output.connectTo(setPositions.geometry);
        condition.output.connectTo(setPositions.positions);

        const output = new GeometryOutputBlock("Output");
        setPositions.output.connectTo(output.geometry);

        const nodeGeometry = new NodeGeometry("set positions");
        nodeGeometry.outputBlock = output;
        nodeGeometry.build();

        const result = nodeGeometry.vertexData!;
        expect(result.positions).toEqual([1, 0, 0, 1, 1, 0, 0, 1, 0]);
        expect(result.indices).toEqual([0, 1, 2]);
        expect(result.matricesIndices).toEqual(source.matricesIndices.slice(4));
        expect(result.matricesWeights).toEqual(source.matricesWeights.slice(4));
        expect(result.matricesIndicesExtra).toEqual(source.matricesIndicesExtra.slice(4));
        expect(result.matricesWeightsExtra).toEqual(source.matricesWeightsExtra.slice(4));
    });
});
