import { describe, expect, it } from "vitest";
import { CreateTiledPlaneVertexData } from "core/Meshes/Builders/tiledPlaneBuilder";
import { Mesh } from "core/Meshes/mesh";

describe("CreateTiledPlaneVertexData", () => {
    const width = 7;
    const height = 3.5;
    const tileWidth = 2;
    const tileHeight = 1;

    const identity = (u: number, v: number) => [u, v];
    const flip = (u: number, v: number) => [1 - u, v];
    const rotate = (u: number, v: number) => [1 - u, 1 - v];
    const flipAndRotate = (u: number, v: number) => [u, 1 - v];
    const alternatesTiles = (column: number, row: number) => (column + row) % 2 !== 0;
    const alternatesRows = (_column: number, row: number) => row % 2 !== 0;

    it.each([
        ["NO_FLIP", Mesh.NO_FLIP, identity, alternatesTiles],
        ["FLIP_TILE", Mesh.FLIP_TILE, flip, alternatesTiles],
        ["ROTATE_TILE", Mesh.ROTATE_TILE, rotate, alternatesTiles],
        ["FLIP_N_ROTATE_TILE", Mesh.FLIP_N_ROTATE_TILE, flipAndRotate, alternatesTiles],
        ["FLIP_ROW", Mesh.FLIP_ROW, flip, alternatesRows],
        ["ROTATE_ROW", Mesh.ROTATE_ROW, rotate, alternatesRows],
        ["FLIP_N_ROTATE_ROW", Mesh.FLIP_N_ROTATE_ROW, flipAndRotate, alternatesRows],
    ])("continues the pattern %s in the partial tiles at the edges", (_name, pattern, transform, isAlternate) => {
        for (const alignHorizontal of [Mesh.CENTER, Mesh.LEFT, Mesh.RIGHT]) {
            for (const alignVertical of [Mesh.CENTER, Mesh.TOP, Mesh.BOTTOM]) {
                const { positions, uvs } = CreateTiledPlaneVertexData({ width, height, tileWidth, tileHeight, pattern, alignHorizontal, alignVertical });

                // The first vertex is the bottom left corner of the first whole tile
                const [originX, originY] = positions!;
                for (let i = 0; i < positions!.length; i += 12) {
                    const xs = [0, 3, 6, 9].map((k) => (positions![i + k] - originX) / tileWidth);
                    const ys = [1, 4, 7, 10].map((k) => (positions![i + k] - originY) / tileHeight);
                    const column = Math.floor((xs[0] + xs[2]) / 2);
                    const row = Math.floor((ys[0] + ys[2]) / 2);
                    for (let k = 0; k < 4; k++) {
                        const [u, v] = [xs[k] - column, ys[k] - row];
                        const expected = isAlternate(column, row) ? transform(u, v) : [u, v];
                        expect(uvs![(i / 12) * 8 + 2 * k]).toBeCloseTo(expected[0]);
                        expect(uvs![(i / 12) * 8 + 2 * k + 1]).toBeCloseTo(expected[1]);
                    }
                }
            }
        }
    });
});
