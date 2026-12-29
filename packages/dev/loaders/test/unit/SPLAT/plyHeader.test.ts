import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { type GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh.pure";
import { VertexBuffer } from "core/Buffers/buffer";
import { Scene } from "core/scene";
import { SPLATFileLoader } from "loaders/SPLAT/splatFileLoader.pure";
import { BuildSplatPly, LongComments, PlyPositions, type IPlyOptions } from "../../../../core/test/unit/Meshes/gaussianSplattingPly";

describe("SPLAT loader PLY header", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        // Node has no Worker for the depth sort of the splats
        vi.stubGlobal(
            "Worker",
            class {
                public postMessage() {}
                public terminate() {}
            }
        );
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.unstubAllGlobals();
    });

    async function loadAsync(options: IPlyOptions) {
        const result = await new SPLATFileLoader({ keepInRam: true }).importMeshAsync(null, scene, BuildSplatPly(options), "");
        return result.meshes[0];
    }

    async function loadSplatsAsync(options: IPlyOptions) {
        const mesh = (await loadAsync(options)) as GaussianSplattingMesh;
        expect(mesh.getClassName()).toBe("GaussianSplattingMesh");
        return new Uint8Array(mesh.splatsData as ArrayBuffer);
    }

    it.each<[string, IPlyOptions]>([
        ["a header longer than 10240 bytes", { comments: LongComments }],
        ["a comment with non-ASCII characters", { comments: ["créé par Éloïse, 日本語"] }],
        ["float32 and uint8 type names", { positionType: "float32", floatType: "float32", colorType: "uint8" }],
        ["char and short properties to skip", { skippedTypes: ["char", "short"] }],
    ])("loads the splats of a PLY with %s", async (_name, options) => {
        const expected = await loadSplatsAsync({});

        expect(await loadSplatsAsync(options)).toEqual(expected);
    });

    it.each<[string, IPlyOptions]>([
        ["a header longer than 10240 bytes", { comments: LongComments }],
        ["a comment with non-ASCII characters", { comments: ["créé par Éloïse, 日本語"] }],
        ["int8 and int16 properties to skip", { skippedTypes: ["int8", "int16"] }],
    ])("loads the triangles of a PLY with %s", async (_name, options) => {
        const mesh = await loadAsync({ ...options, faces: [[0, 1, 2]] });

        expect(mesh.getClassName()).toBe("Mesh");
        expect(Array.from(mesh.getIndices()!)).toEqual([2, 1, 0]);
        expect(Array.from(mesh.getVerticesData(VertexBuffer.PositionKind)!)).toEqual(PlyPositions.flat());
    });

    it("does not load a PLY without end_header as raw splat data", async () => {
        const ply = new TextEncoder().encode("ply\nformat binary_little_endian 1.0\nelement vertex 1\n").buffer;

        await expect(new SPLATFileLoader().importMeshAsync(null, scene, ply, "")).rejects.toThrow("end_header");
    });
});
