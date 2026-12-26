import { VertexData } from "core/Meshes";

/**
 * Describes the test suite.
 */
describe("Babylon Mesh Vertex Data", () => {
    describe("#Mesh Vertex Data Merge", () => {
        it("should be able to merge data", () => {
            const foo = new VertexData();
            foo.positions = [0, 0, 0];
            foo.normals = [0, 0, 1];

            const bar = new VertexData();
            bar.positions = [0, 0, 1];
            bar.normals = [0, 1, 0];

            const merged = foo.merge(bar);
            expect(merged.positions).toStrictEqual([0, 0, 0, 0, 0, 1]);
            expect(merged.normals).toStrictEqual([0, 0, 1, 0, 1, 0]);
        });

        it("should not be able to merge data that are not valid", () => {
            const foo = new VertexData();
            foo.positions = [0, 0, 0];
            foo.normals = [0];

            const bar = new VertexData();
            bar.positions = [0, 0, 1];
            bar.normals = [0];

            expect(() => {
                foo.merge(bar);
            }).toThrow(Error);
        });

        it("should not be able to merge data with different attributes", () => {
            const foo = new VertexData();
            foo.positions = [0, 0, 0];
            foo.normals = [0, 0, 1];

            const bar = new VertexData();
            bar.positions = [0, 0, 1];

            expect(() => {
                foo.merge(bar);
            }).toThrow(Error);
        });
    });

    describe("#Mesh Vertex Data Serialization", () => {
        function CreateSkinnedVertexData() {
            const vertexData = new VertexData();
            vertexData.positions = [0, 0, 0, 1, 0, 0];
            vertexData.indices = [0, 1, 0];
            vertexData.matricesIndices = [0, 1, 2, 3, 4, 5, 6, 7];
            vertexData.matricesWeights = [0.2, 0.2, 0.1, 0.1, 0.2, 0.2, 0.1, 0.1];
            vertexData.matricesIndicesExtra = [8, 9, 10, 11, 12, 13, 14, 15];
            vertexData.matricesWeightsExtra = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1];
            return vertexData;
        }

        it("should keep the extra bone influences through serialize and Parse", () => {
            const parsed = VertexData.Parse(CreateSkinnedVertexData().serialize());

            expect(parsed.matricesIndices).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7]);
            expect(parsed.matricesWeights).toStrictEqual([0.2, 0.2, 0.1, 0.1, 0.2, 0.2, 0.1, 0.1]);
            expect(parsed.matricesIndicesExtra).toStrictEqual([8, 9, 10, 11, 12, 13, 14, 15]);
            expect(parsed.matricesWeightsExtra).toStrictEqual([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]);
        });

        it("should keep the extra bone influences when cloned", () => {
            const vertexData = CreateSkinnedVertexData();
            const clone = vertexData.clone();

            expect(clone.matricesIndicesExtra).toStrictEqual(vertexData.matricesIndicesExtra);
            expect(clone.matricesWeightsExtra).toStrictEqual(vertexData.matricesWeightsExtra);
            expect(clone.matricesIndicesExtra).not.toBe(vertexData.matricesIndicesExtra);
        });
    });
});
