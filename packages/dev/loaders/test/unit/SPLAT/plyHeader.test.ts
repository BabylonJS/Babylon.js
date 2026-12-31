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

    // A fan of triangles around the first corner would overlap and leave this polygon
    it.each([
        ["a concave polygon", [0, 1, 2, 3, 4], -2.5],
        ["a concave polygon in the other direction", [4, 3, 2, 1, 0], 2.5],
        ["a concave polygon that starts at another corner", [1, 2, 3, 4, 0], -2.5],
    ])("covers %s exactly once", async (_name, face, expectedArea) => {
        const positions = [
            [0, 0, 1],
            [2, 0, 1],
            [2, 2, 1],
            [1, 0.5, 1],
            [0, 2, 1],
        ];
        const indices = (await loadAsync({ positions, faces: [face] })).getIndices()!;

        const areas: number[] = [];
        for (let i = 0; i < indices.length; i += 3) {
            const [a, b, c] = [positions[indices[i]], positions[indices[i + 1]], positions[indices[i + 2]]];
            areas.push(((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2);
        }
        expect(areas.map(Math.sign)).toEqual(new Array(3).fill(Math.sign(expectedArea)));
        expect(areas.reduce((sum, area) => sum + area, 0)).toBeCloseTo(expectedArea);
    });

    it("does not load a PLY with a concave face that takes too long to split", async () => {
        const star = Array.from({ length: 2000 }, (_, i) => {
            const radius = i % 2 ? 1 : 2;
            return [radius * Math.cos((i * Math.PI) / 1000), radius * Math.sin((i * Math.PI) / 1000), 0];
        });

        await expect(loadAsync({ positions: star, faces: [star.map((_, i) => i)], faceLengthType: "int" })).rejects.toThrow(
            "A concave PLY face has 2000 corners, but at most 1024 are supported."
        );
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

    it("ignores a camera elevation that has only one value", async () => {
        const mesh = (await loadAsync({
            elements: [
                { name: "safe_orbit_camera_elevation_min_max_radians", type: "float", values: [-0.5] },
                { name: "safe_orbit_camera_radius_min", type: "float", values: [0.75] },
            ],
        })) as GaussianSplattingMesh;

        expect(mesh.safeOrbitCameraLimits).toEqual({ radiusMin: 0.75 });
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

    it("reads the metadata stored after compressed splats", async () => {
        const header = new TextEncoder().encode(
            [
                "ply",
                "format binary_little_endian 1.0",
                "element chunk 1",
                "property float min_x",
                "element vertex 1",
                "property uint packed_position",
                "element safe_orbit_camera_radius_min 1",
                "property float safe_orbit_camera_radius_min",
                "element up_axis 1",
                "property uchar up_axis",
                "end_header\n",
            ].join("\n")
        );
        const ply = new Uint8Array(header.length + 13);
        ply.set(header);
        new DataView(ply.buffer).setFloat32(header.length + 8, 0.75, true);
        ply[header.length + 12] = 1;

        const mesh = (await new SPLATFileLoader().importMeshAsync(null, scene, ply.buffer, "")).meshes[0] as GaussianSplattingMesh;

        expect(mesh.safeOrbitCameraLimits).toEqual({ radiusMin: 0.75 });
        expect(mesh.rotation.asArray()).toEqual([0, 0, Math.PI]);
    });

    it.each<[string, NonNullable<IPlyOptions["elements"]>[number], string]>([
        ["more rows than data", { name: "edge", type: "int", values: [0, 1], count: 3 }, "PLY edge count is 3, but only 2 fit in the data."],
        ["more lists than data", { name: "strip", type: "int", countType: "int", values: [0], count: 3 }, "PLY strip count is 3, but only 2 fit in the data."],
        ["a negative element count", { name: "edge", type: "int", values: [0, 1], count: -1 }, "Invalid count in the PLY header: element edge -1"],
        ["an element count that is not a number", { name: "edge", type: "int", values: [0, 1], count: NaN }, "Invalid count in the PLY header: element edge NaN"],
        ["an unknown type", { name: "edge", type: "half", values: [], count: 1 }, "Unsupported type in the PLY header: property half edge"],
        ["a list length without a size", { name: "strip", type: "list list int", values: [], count: 1 }, "Unsupported type in the PLY header: property list list int strip"],
        ["list values without a size", { name: "strip", type: "list int list", values: [], count: 1 }, "Unsupported type in the PLY header: property list int list strip"],
        // A length of 255 reads as -1
        ["a negative list length", { name: "strip", type: "int", countType: "char", values: new Array(255).fill(0) }, "PLY strip 0 has a list of -1 values"],
    ])("does not load a PLY with %s", async (_name, element, message) => {
        await expect(loadAsync({ elements: [element] })).rejects.toThrow(message);
    });

    it.each([
        ["a triangle that uses a missing vertex", [0, 1, 4], 4],
        ["a triangle that uses a negative vertex", [0, -1, 2], -1],
        ["a polygon that uses a missing vertex", [0, 1, 2, 4], 4],
    ])("does not load a PLY with %s", async (_name, face, vertex) => {
        await expect(loadAsync({ faces: [[0, 1, 2], face] })).rejects.toThrow(`PLY face 1 uses vertex ${vertex}, but there are only 4 vertices.`);
    });

    it("does not load a PLY that ends inside a face", async () => {
        const ply = BuildSplatPly({ faces: [[0, 1, 2]] }).slice(0, -1);

        await expect(new SPLATFileLoader().importMeshAsync(null, scene, ply, "")).rejects.toThrow("PLY face 0 has a list of 3 values, which does not fit in the data.");
    });

    it.each(["ascii", "binary_big_endian"])("does not load a PLY with the format %s", async (format) => {
        await expect(loadAsync({ format })).rejects.toThrow("Only binary little endian PLY files are supported.");
    });

    it("does not load a PLY without end_header as raw splat data", async () => {
        const ply = new TextEncoder().encode("ply\nformat binary_little_endian 1.0\nelement vertex 1\n").buffer;

        await expect(new SPLATFileLoader().importMeshAsync(null, scene, ply, "")).rejects.toThrow("end_header");
    });
});
