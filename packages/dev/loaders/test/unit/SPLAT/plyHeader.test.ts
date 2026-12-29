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

    it("splits polygons into triangles and loads the faces after them", async () => {
        const mesh = await loadAsync({
            faces: [
                [0, 1, 2],
                [0, 1, 2, 3],
                [1, 2, 3],
            ],
        });

        expect(Array.from(mesh.getIndices()!)).toEqual([2, 1, 0, 2, 1, 0, 3, 2, 0, 3, 2, 1]);
    });

    it("skips the other properties of the faces", async () => {
        const mesh = await loadAsync({
            faces: [
                [0, 1, 2],
                [1, 2, 3],
            ],
            faceAttributes: true,
        });

        expect(Array.from(mesh.getIndices()!)).toEqual([2, 1, 0, 3, 2, 1]);
    });

    it("reads the camera limits stored after the splats", async () => {
        const mesh = (await loadAsync({
            elements: [
                { name: "safe_orbit_camera_elevation_min_max_radians", type: "float", values: [-0.5, 1.25] },
                { name: "safe_orbit_camera_radius_min", type: "float", values: [0.75] },
            ],
        })) as GaussianSplattingMesh;

        expect(mesh.safeOrbitCameraLimits).toEqual({ radiusMin: 0.75, elevationMinMax: [-0.5, 1.25] });
    });

    it("skips other elements, including those with lists", async () => {
        const mesh = (await loadAsync({
            elements: [
                { name: "edge", type: "int", values: [0, 1] },
                { name: "tristrips", type: "int", countType: "int", values: [0, 1, 2, -1] },
                { name: "safe_orbit_camera_radius_min", type: "float", values: [0.75] },
            ],
        })) as GaussianSplattingMesh;

        expect(mesh.safeOrbitCameraLimits).toEqual({ radiusMin: 0.75 });
    });

    it.each([
        ["X", 0, "left", 0, [0, 0, Math.PI / 2], -1],
        ["Y", 1, "right", 1, [0, 0, Math.PI], 1],
        ["Z", 2, "left", 0, [-Math.PI / 2, Math.PI, 0], -1],
    ])("orients the splats of a PLY with up axis %s (%i) and %s-handed chirality (%i)", async (_axis, upAxis, _hand, chirality, rotation, scalingY) => {
        const mesh = await loadAsync({
            elements: [
                { name: "up_axis", type: "uchar", values: [upAxis] },
                { name: "chirality", type: "uchar", values: [chirality] },
            ],
        });

        expect(mesh.rotation.asArray()).toEqual(rotation);
        expect(mesh.scaling.y).toBe(scalingY);
    });

    it.each(["ascii", "binary_big_endian"])("does not load a PLY with the format %s", async (format) => {
        await expect(loadAsync({ format })).rejects.toThrow("Only binary little endian PLY files are supported.");
    });

    it("does not load a PLY without end_header as raw splat data", async () => {
        const ply = new TextEncoder().encode("ply\nformat binary_little_endian 1.0\nelement vertex 1\n").buffer;

        await expect(new SPLATFileLoader().importMeshAsync(null, scene, ply, "")).rejects.toThrow("end_header");
    });
});
