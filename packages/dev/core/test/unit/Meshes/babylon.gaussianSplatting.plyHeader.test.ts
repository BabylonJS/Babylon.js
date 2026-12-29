import { GaussianSplattingMeshBase } from "core/Meshes/GaussianSplatting/gaussianSplattingMeshBase.pure";
import { describe, expect, it } from "vitest";
import { BuildSplatPly, LongComments, type IPlyOptions } from "./gaussianSplattingPly";

async function ConvertAsync(options: IPlyOptions = {}): Promise<Uint8Array> {
    return new Uint8Array(await GaussianSplattingMeshBase.ConvertPLYToSplatAsync(BuildSplatPly(options)));
}

describe("Gaussian Splatting PLY header", () => {
    it("reads a header longer than 10240 bytes", async () => {
        expect(await ConvertAsync({ comments: LongComments })).toEqual(await ConvertAsync());
    });

    it("finds the data after a comment with non-ASCII characters", async () => {
        expect(await ConvertAsync({ comments: ["créé par Éloïse, 日本語"] })).toEqual(await ConvertAsync());
    });

    it.each<[string, IPlyOptions]>([
        ["float32", { positionType: "float32", floatType: "float32" }],
        ["float64", { positionType: "float64", floatType: "float64" }],
        ["int32", { positionType: "int32" }],
        ["uint32", { positionType: "uint32" }],
        ["short", { positionType: "short" }],
        ["int16", { positionType: "int16" }],
        ["char", { positionType: "char" }],
        ["int8", { positionType: "int8" }],
        ["uint8", { colorType: "uint8" }],
    ])("reads the %s type name", async (_name, options) => {
        expect(await ConvertAsync(options)).toEqual(await ConvertAsync());
    });

    it("does not take a PLY file without end_header for raw splat data", () => {
        const ply = new TextEncoder().encode("ply\nformat binary_little_endian 1.0\nelement vertex 1\n").buffer;
        expect(() => GaussianSplattingMeshBase.ParseHeader(ply)).toThrow("end_header");
    });

    it.each([[["char", "short"]], [["int8"]], [["int16"]]])("skips properties of types %j", async (skippedTypes) => {
        expect(await ConvertAsync({ skippedTypes })).toEqual(await ConvertAsync());
    });
});
