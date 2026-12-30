import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Vector3 } from "core/Maths/math.vector";
import { TransformNode } from "core/Meshes/transformNode";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { Mesh } from "core/Meshes/mesh";
import { SubMesh } from "core/Meshes/subMesh";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { VertexBuffer } from "core/Buffers/buffer";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Material } from "core/Materials/material";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Logger } from "core/Misc/logger";
import { Tools } from "core/Misc/tools";
import { Constants } from "core/Engines/constants";
import { type IAccessor, type ICamera, type IKHRMaterialsSpecular, type IMaterial } from "babylonjs-gltf2interface";
import { GLTF2Export, type IExportOptions } from "serializers/glTF/2.0";
import { GLTFExporter } from "serializers/glTF/2.0/glTFExporter";
import { GLTFMaterialExporter } from "serializers/glTF/2.0/glTFMaterialExporter";
import { IndicesArrayToTypedSubarray } from "serializers/glTF/2.0/glTFUtilities";
import { BaseTexture } from "core/Materials/Textures/baseTexture";
import { Scene } from "core/scene";
import { KHR_interactivity } from "serializers/glTF/2.0/Extensions/KHR_interactivity.pure";
import { type IGLTFExporterExtensionV2 } from "serializers/glTF/2.0/glTFExporterExtension";
import {
    CreateTestScene,
    CreateTriangleGltf,
    ExportGltfAsync,
    ExportGltfWithBinaryAsync,
    GetBlobFile,
    type GltfJson,
    GetTextFile,
    ImportGltfAsync,
    ParseGltfJson,
    ReadAccessor,
    RoundTripGltfAsync,
    RoundTripGltfWithBinaryAsync,
    ToDataUri,
} from "./glTFTestUtils";

describe("glTF exporter", () => {
    let testScene: ReturnType<typeof CreateTestScene>;

    beforeEach(() => {
        testScene = CreateTestScene();
    });

    afterEach(() => {
        testScene.dispose();
    });

    describe("output containers", () => {
        it("writes a .gltf file that references a separate .bin file", async () => {
            CreateBox("box", {}, testScene.scene);

            const data = await GLTF2Export.GLTFAsync(testScene.scene, "model.gltf", { exportWithoutWaitingForScene: true });
            const gltf = ParseGltfJson(GetTextFile(data.files["model.gltf"]));

            expect(gltf.asset.version).toBe("2.0");
            expect(gltf.buffers).toHaveLength(1);
            expect(gltf.buffers[0].uri).toBe("model.bin");
            expect(GetBlobFile(data.files["model.bin"]).size).toBe(gltf.buffers[0].byteLength);
        });

        it("writes a binary glTF with a JSON chunk followed by a BIN chunk", async () => {
            CreateBox("box", {}, testScene.scene);

            const data = await GLTF2Export.GLBAsync(testScene.scene, "model", { exportWithoutWaitingForScene: true });
            expect(Object.keys(data.files)).toEqual(["model.glb"]);

            const glb = new DataView(await GetBlobFile(data.files["model.glb"]).arrayBuffer());
            expect(glb.getUint32(0, true)).toBe(0x46546c67); // "glTF"
            expect(glb.getUint32(4, true)).toBe(2);
            expect(glb.getUint32(8, true)).toBe(glb.byteLength);

            const jsonLength = glb.getUint32(12, true);
            expect(glb.getUint32(16, true)).toBe(0x4e4f534a); // "JSON"
            expect(jsonLength % 4).toBe(0);

            const binHeader = 20 + jsonLength;
            const binLength = glb.getUint32(binHeader, true);
            expect(glb.getUint32(binHeader + 4, true)).toBe(0x004e4942); // "BIN\0"
            expect(binLength % 4).toBe(0);
            expect(binHeader + 8 + binLength).toBe(glb.byteLength);

            const gltf = ParseGltfJson(new TextDecoder().decode(new Uint8Array(glb.buffer, 20, jsonLength)));
            expect(gltf.buffers[0].uri).toBeUndefined();
            expect(gltf.buffers[0].byteLength).toBeLessThanOrEqual(binLength);
        });
    });

    describe("scene graph", () => {
        it("preserves node hierarchy, names and transforms of an imported asset", async () => {
            const source = CreateTriangleGltf();
            source.nodes = [
                { name: "parent", translation: [1, 2, 3], rotation: [0, 0.38268343, 0, 0.92387953], scale: [2, 2, 2], children: [1, 2] },
                { name: "child", mesh: 0, translation: [0, 1, 0] },
                { name: "empty", scale: [1, 3, 1] },
            ];

            const gltf = await RoundTripGltfAsync(testScene.scene, source);

            const parent = gltf.nodes.find((n) => n.name === "parent");
            const child = gltf.nodes.find((n) => n.name === "child");
            const empty = gltf.nodes.find((n) => n.name === "empty");
            if (!parent || !child || !empty || !parent.children) {
                throw new Error("Expected the exported node hierarchy");
            }
            expect(gltf.scenes[0].nodes).toEqual([gltf.nodes.indexOf(parent)]);
            expect(parent.children.map((i) => gltf.nodes[i].name).sort()).toEqual(["child", "empty"]);
            expect(parent.translation).toEqual([1, 2, 3]);
            expect(parent.scale).toEqual([2, 2, 2]);
            if (!parent.rotation) {
                throw new Error("Expected the parent rotation");
            }
            expect(parent.rotation[1]).toBeCloseTo(0.38268343);
            expect(parent.rotation[3]).toBeCloseTo(0.92387953);
            expect(child.translation).toEqual([0, 1, 0]);
            expect(empty.scale).toEqual([1, 3, 1]);
            expect(child.mesh).toBe(0);
        });

        it("exports only the nodes accepted by shouldExportNode", async () => {
            const kept = new TransformNode("kept", testScene.scene);
            const skipped = new TransformNode("skipped", testScene.scene);
            skipped.position = new Vector3(1, 0, 0);

            const gltf = await ExportGltfAsync(testScene.scene, { shouldExportNode: (node) => node !== skipped });

            expect(gltf.nodes.map((n) => n.name)).toEqual([kept.name]);
        });
    });

    describe("meshes", () => {
        it("round trips vertex data and mode of a primitive", async () => {
            const source = CreateTriangleGltf();
            const sourceUvs = new Float32Array([0, 0, 1, 0, 0, 1]);
            const sourceColors = new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]);
            source.buffers[0].uri = ToDataUri(
                new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
                new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
                new Uint16Array([0, 1, 2, 0]),
                sourceUvs,
                sourceColors
            );
            source.buffers[0].byteLength = 80 + sourceUvs.byteLength + sourceColors.byteLength;
            source.bufferViews.push({ buffer: 0, byteOffset: 80, byteLength: 24 }, { buffer: 0, byteOffset: 104, byteLength: 48 });
            source.accessors.push(
                { bufferView: 3, componentType: 5126, count: 3, type: "VEC2" as IAccessor["type"] },
                { bufferView: 4, componentType: 5126, count: 3, type: "VEC4" as IAccessor["type"] }
            );
            source.meshes[0].primitives[0].attributes.TEXCOORD_0 = 3;
            source.meshes[0].primitives[0].attributes.COLOR_0 = 4;

            const { gltf, bin } = await RoundTripGltfWithBinaryAsync(testScene.scene, source, { exportUnusedUVs: true });

            const primitive = gltf.meshes[0].primitives[0];
            expect(primitive.mode ?? 4).toBe(4);
            expect(Object.keys(primitive.attributes).sort()).toEqual(["COLOR_0", "NORMAL", "POSITION", "TEXCOORD_0"]);
            const position = gltf.accessors[primitive.attributes.POSITION];
            expect(position).toMatchObject({ componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] });
            const positions = ReadAccessor(gltf, bin, primitive.attributes.POSITION);
            const uvs = ReadAccessor(gltf, bin, primitive.attributes.TEXCOORD_0);
            const colors = ReadAccessor(gltf, bin, primitive.attributes.COLOR_0);
            const indices = primitive.indices === undefined ? [0, 1, 2] : ReadAccessor(gltf, bin, primitive.indices);
            const corners = indices
                .map((index) => positions.slice(index * 3, index * 3 + 3))
                .map((position) => position.join(","))
                .sort();
            expect(corners).toEqual(["0,0,0", "0,1,0", "1,0,0"]);

            const rows = positions.reduce<number[][]>((result, _, index) => {
                if (index % 3 === 0) {
                    const vertex = index / 3;
                    result.push([...positions.slice(index, index + 3), ...uvs.slice(vertex * 2, vertex * 2 + 2), ...colors.slice(vertex * 4, vertex * 4 + 4)]);
                }
                return result;
            }, []);
            const expectedRows = [
                [0, 0, 0, 0, 0, 1, 0, 0, 1],
                [1, 0, 0, 1, 0, 0, 1, 0, 1],
                [0, 1, 0, 0, 1, 0, 0, 1, 1],
            ];
            const byPosition = (left: number[], right: number[]) => left.slice(0, 3).join(",").localeCompare(right.slice(0, 3).join(","));
            expect(rows.sort(byPosition)).toEqual(expectedRows.sort(byPosition));
        });

        describe("quantized attributes", () => {
            const formats = [
                { name: "SHORT normalized", componentType: 5122, normalized: true, createArray: (values: number[]) => new Int16Array(values), one: 32767 },
                { name: "UNSIGNED_SHORT normalized", componentType: 5123, normalized: true, createArray: (values: number[]) => new Uint16Array(values), one: 65535 },
                { name: "UNSIGNED_SHORT", componentType: 5123, normalized: false, createArray: (values: number[]) => new Uint16Array(values), one: 1000 },
                { name: "UNSIGNED_BYTE", componentType: 5121, normalized: false, createArray: (values: number[]) => new Uint8Array(values), one: 100 },
                { name: "SHORT", componentType: 5122, normalized: false, createArray: (values: number[]) => new Int16Array(values), one: 32767 },
                { name: "SHORT normalized with the minimum in", componentType: 5122, normalized: true, createArray: (values: number[]) => new Int16Array(values), one: -32768 },
                { name: "SHORT with the minimum in", componentType: 5122, normalized: false, createArray: (values: number[]) => new Int16Array(values), one: -32768 },
                { name: "BYTE with the minimum in", componentType: 5120, normalized: false, createArray: (values: number[]) => new Int8Array(values), one: -128 },
            ];

            const getBounds = (one: number) => ({ min: [Math.min(0, one), Math.min(0, one), 0], max: [Math.max(0, one), Math.max(0, one), 0] });

            /** A triangle whose positions, scaled by the node, have the given format. */
            const createQuantizedGltf = ({ componentType, normalized, createArray, one }: (typeof formats)[number]) => {
                const gltf = CreateTriangleGltf();
                const positions = createArray([0, 0, 0, 0, one, 0, 0, 0, 0, one, 0, 0]);
                gltf.buffers.push({ byteLength: positions.byteLength, uri: ToDataUri(positions) });
                gltf.bufferViews.push({ buffer: 1, byteOffset: 0, byteLength: positions.byteLength, byteStride: positions.byteLength / 3 });
                gltf.accessors.push({ bufferView: 3, componentType, normalized, count: 3, type: "VEC3" as IAccessor["type"], ...getBounds(one) });
                gltf.meshes[0].primitives[0].attributes.POSITION = 3;
                const scale = normalized ? 1 : 1 / Math.abs(one);
                gltf.nodes[0].scale = [scale, scale, scale];
                gltf.extensionsUsed = ["KHR_mesh_quantization"];
                gltf.extensionsRequired = ["KHR_mesh_quantization"];
                return gltf;
            };

            it.each(formats)("round trips $name positions with their bounds and KHR_mesh_quantization", async (format) => {
                const { gltf, bin } = await RoundTripGltfWithBinaryAsync(testScene.scene, createQuantizedGltf(format));

                const accessorIndex = gltf.meshes[0].primitives[0].attributes.POSITION;
                const { componentType, normalized, one } = format;
                expect(gltf.accessors[accessorIndex]).toMatchObject({ componentType, normalized, ...getBounds(one) });
                expect(ReadAccessor(gltf, bin, accessorIndex)).toEqual([0, 0, 0, one, 0, 0, 0, one, 0]);
                expect(gltf.extensionsUsed).toEqual(["KHR_mesh_quantization"]);
                expect(gltf.extensionsRequired).toEqual(["KHR_mesh_quantization"]);
            });

            it.each(formats)("keeps $name positions in place when the root of a left-handed scene is moved", async (format) => {
                const { scene } = testScene;
                await ImportGltfAsync(scene, createQuantizedGltf(format));
                // The root node is exported now, so the exporter mirrors the vertices.
                scene.getMeshByName("__root__")!.position.x = 5;

                const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);

                const imported = CreateTestScene();
                try {
                    gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
                    await ImportGltfAsync(imported.scene, gltf);
                    const getWorldGeometry = (mesh: AbstractMesh) => {
                        const world = mesh.computeWorldMatrix(true);
                        const { minimumWorld, maximumWorld } = mesh.getBoundingInfo().boundingBox;
                        const positions = mesh.getVerticesData(VertexBuffer.PositionKind)!;
                        const corners = [0, 3, 6].map((offset) => Vector3.TransformCoordinates(Vector3.FromArray(positions, offset), world));
                        return [minimumWorld, maximumWorld, ...corners].flatMap((vector) => vector.asArray());
                    };
                    const expected = getWorldGeometry(scene.getMeshByName("triangle")!);
                    const actual = getWorldGeometry(imported.scene.getMeshByName("triangle")!);
                    actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index], 4));
                } finally {
                    imported.dispose();
                }
            });

            it.each([
                { type: "SHORT", normalized: true, needsExtension: true },
                { type: "UNSIGNED_SHORT", normalized: false, needsExtension: true },
                { type: "UNSIGNED_SHORT", normalized: true, needsExtension: false },
            ] as const)("requires KHR_mesh_quantization for $type texture coordinates (normalized: $normalized): $needsExtension", async ({ type, normalized, needsExtension }) => {
                const { engine, scene } = testScene;
                const box = CreateBox("box", {}, scene);
                const uvs = new (type === "SHORT" ? Int16Array : Uint16Array)(48).fill(1);
                box.setVerticesBuffer(new VertexBuffer(engine, uvs, VertexBuffer.UVKind, { type: VertexBuffer[type], normalized, size: 2, updatable: false }));

                const gltf = await ExportGltfAsync(scene, { exportUnusedUVs: true });

                expect(gltf.extensionsRequired).toEqual(needsExtension ? ["KHR_mesh_quantization"] : undefined);
            });
        });

        it.each([false, true])("round trips 8-bit indices as 16-bit ones, useRightHandedSystem: %s", async (useRightHandedSystem) => {
            const { scene } = testScene;
            scene.useRightHandedSystem = useRightHandedSystem;
            const source = CreateTriangleGltf();
            const sourceIndices = new Uint8Array([1, 2, 0]);
            source.buffers.push({ byteLength: sourceIndices.byteLength, uri: ToDataUri(sourceIndices) });
            source.bufferViews.push({ buffer: 1, byteOffset: 0, byteLength: sourceIndices.byteLength });
            source.accessors[2] = { bufferView: 3, componentType: 5121, count: 3, type: "SCALAR" as IAccessor["type"] };

            const { gltf, bin } = await RoundTripGltfWithBinaryAsync(scene, source);

            const accessor = gltf.accessors[gltf.meshes[0].primitives[0].indices!];
            expect(accessor).toMatchObject({ componentType: 5123, count: 3 });
            expect(gltf.bufferViews[accessor.bufferView!].byteLength).toBe(6);

            const imported = CreateTestScene();
            try {
                gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
                await ImportGltfAsync(imported.scene, gltf);
                expect(Array.from(imported.scene.getMeshByName("triangle")!.getIndices()!)).toEqual([1, 2, 0]);
            } finally {
                imported.dispose();
            }
        });

        it.each([{ type: Uint16Array }, { type: Uint32Array }])("does not copy the indices of a $type.name", ({ type }) => {
            const indices = new type([0, 1, 2, 2, 1, 3]);
            const is32Bits = type === Uint32Array;

            expect(IndicesArrayToTypedSubarray(indices, 0, 6, is32Bits)).toBe(indices);
            const subarray = IndicesArrayToTypedSubarray(indices, 3, 3, is32Bits);
            expect(subarray).toEqual(new type([2, 1, 3]));
            expect(subarray.buffer).toBe(indices.buffer);
        });

        it("omits texture coordinates that no texture uses unless exportUnusedUVs is set", async () => {
            const box = CreateBox("box", {}, testScene.scene);
            expect(box.isVerticesDataPresent("uv")).toBe(true);

            const defaultExport = await ExportGltfAsync(testScene.scene);
            const withUVs = await ExportGltfAsync(testScene.scene, { exportUnusedUVs: true });

            expect(defaultExport.meshes[0].primitives[0].attributes.TEXCOORD_0).toBeUndefined();
            expect(withUVs.meshes[0].primitives[0].attributes.TEXCOORD_0).toBeDefined();
        });
    });

    // https://github.com/BabylonJS/Babylon.js/pull/4590
    it("exports unit-length normals", async () => {
        const source = CreateTriangleGltf();
        source.buffers[0].uri = ToDataUri(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), new Uint16Array([0, 1, 2, 0]));
        const { scene } = testScene;
        await ImportGltfAsync(scene, source);
        const mesh = scene.meshes.find((m) => m.getTotalVertices() > 0)!;
        mesh.setVerticesData("normal", [0, 0, 5, 0, 0, 5, 0, 0, 5], true);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);

        const normals = ReadAccessor(gltf, bin, gltf.meshes[0].primitives[0].attributes.NORMAL);
        for (let i = 0; i < normals.length; i += 3) {
            expect(Math.hypot(normals[i], normals[i + 1], normals[i + 2])).toBeCloseTo(1);
        }
    });

    describe("multi-material meshes", () => {
        // https://forum.babylonjs.com/t/multi-materials-cause-strange-glb-export-artifacts/60558
        // https://forum.babylonjs.com/t/exporting-to-gltf-in-new-version-causing-an-error-on-importing-from-blender/62030
        it("preserves geometry and material for sub meshes with offset vertex and index ranges", async () => {
            const { scene } = testScene;
            const mesh = new Mesh("mesh", scene);
            const sourcePositions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0];
            mesh.setVerticesData("position", sourcePositions);
            mesh.setIndices([0, 1, 2, 3, 4, 5]);
            mesh.subMeshes = [];
            const multiMaterial = new MultiMaterial("multi", scene);
            multiMaterial.subMaterials.push(new PBRMaterial("a", scene), new PBRMaterial("b", scene));
            mesh.material = multiMaterial;
            new SubMesh(0, 0, 3, 0, 3, mesh);
            new SubMesh(1, 3, 3, 3, 3, mesh);

            const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);

            const primitives = gltf.meshes[0].primitives;
            expect(primitives).toHaveLength(2);
            const actual = primitives.map((primitive) => {
                const positions = ReadAccessor(gltf, bin, primitive.attributes.POSITION);
                const indices = primitive.indices === undefined ? Array.from({ length: positions.length / 3 }, (_, index) => index) : ReadAccessor(gltf, bin, primitive.indices);
                const corners = indices.map((index) => positions.slice(index * 3, index * 3 + 3).join(",")).sort();
                const material = primitive.material === undefined ? undefined : gltf.materials[primitive.material];
                if (!material) {
                    throw new Error("Expected a material for every exported sub mesh");
                }
                return { material: material.name, corners };
            });
            expect(actual).toEqual([
                { material: "a", corners: ["0,0,0", "0,1,0", "-1,0,0"].sort() },
                { material: "b", corners: ["-2,0,0", "-2,1,0", "-3,0,0"].sort() },
            ]);
        });

        // https://github.com/BabylonJS/Babylon.js/pull/17244
        it.each([{ type: Uint8Array }, { type: Uint16Array }])("exports the requested typed index subarray for a sub mesh ($type.name)", async ({ type }) => {
            const { scene } = testScene;
            const mesh = new Mesh("mesh", scene);
            mesh.setVerticesData("position", [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]);
            mesh.setIndices(new type([0, 1, 2, 3, 4, 5]) as Uint16Array);
            mesh.subMeshes = [];
            const multiMaterial = new MultiMaterial("multi", scene);
            const firstMaterial = new PBRMaterial("a", scene);
            const secondMaterial = new PBRMaterial("b", scene);
            firstMaterial.sideOrientation = Material.CounterClockWiseSideOrientation;
            secondMaterial.sideOrientation = Material.CounterClockWiseSideOrientation;
            multiMaterial.subMaterials.push(firstMaterial, secondMaterial);
            mesh.material = multiMaterial;
            new SubMesh(0, 0, 6, 0, 3, mesh);
            new SubMesh(1, 0, 6, 3, 3, mesh);

            const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);

            const primitive = gltf.meshes[0].primitives[1];
            if (primitive.indices === undefined) {
                throw new Error("Expected exported indices");
            }
            const indices = ReadAccessor(gltf, bin, primitive.indices);
            const positions = ReadAccessor(gltf, bin, primitive.attributes.POSITION);
            const corners = indices.map((index) => positions.slice(index * 3, index * 3 + 3).join(",")).sort();
            expect(indices).toEqual([3, 4, 5]);
            expect(corners).toEqual(["-2,0,0", "-2,1,0", "-3,0,0"].sort());
        });
    });

    describe("cameras", () => {
        it("round trips perspective and orthographic cameras", async () => {
            const source = CreateTriangleGltf();
            source.nodes[0].children = [1, 2];
            source.nodes.push({ name: "persp", camera: 0 }, { name: "ortho", camera: 1 });
            source.cameras = [
                { name: "persp", type: "perspective" as ICamera["type"], perspective: { yfov: 0.8, znear: 0.1, zfar: 50 } },
                { name: "ortho", type: "orthographic" as ICamera["type"], orthographic: { xmag: 4, ymag: 2, znear: 0.5, zfar: 20 } },
            ];

            const gltf = await RoundTripGltfAsync(testScene.scene, source);

            const cameras = gltf.cameras;
            if (!cameras) {
                throw new Error("Expected exported cameras");
            }
            const persp = cameras.find((c) => c.type === "perspective");
            const ortho = cameras.find((c) => c.type === "orthographic");
            if (!persp || !ortho || persp.type !== "perspective" || ortho.type !== "orthographic" || !persp.perspective || !ortho.orthographic) {
                throw new Error("Expected perspective and orthographic cameras");
            }
            expect(persp.perspective.yfov).toBeCloseTo(0.8);
            expect(persp.perspective.znear).toBeCloseTo(0.1);
            expect(persp.perspective.zfar).toBeCloseTo(50);
            expect(ortho.orthographic).toMatchObject({ znear: 0.5, zfar: 20 });
            expect(ortho.orthographic.xmag / ortho.orthographic.ymag).toBeCloseTo(2);
        });

        it.each([
            { name: "a horizontal field of view", fov: 1.2, fovMode: Camera.FOVMODE_HORIZONTAL_FIXED, maxZ: 100 },
            { name: "a wide horizontal field of view", fov: 2.5, fovMode: Camera.FOVMODE_HORIZONTAL_FIXED, maxZ: 100 },
            { name: "a vertical field of view and no far plane", fov: 0.8, fovMode: Camera.FOVMODE_VERTICAL_FIXED, maxZ: 0 },
        ])("keeps the projection of a camera with $name", async ({ fov, fovMode, maxZ }) => {
            const { scene } = testScene;
            const camera = new FreeCamera("camera", Vector3.Zero(), scene);
            camera.fov = fov;
            camera.fovMode = fovMode;
            camera.maxZ = maxZ;

            const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);

            expect("zfar" in gltf.cameras![0].perspective!).toBe(maxZ !== 0);
            const imported = CreateTestScene();
            try {
                gltf.buffers = [{ byteLength: bin.byteLength, uri: ToDataUri(new Uint8Array(bin)) }];
                await ImportGltfAsync(imported.scene, gltf);
                const projection = imported.scene.cameras[0].getProjectionMatrix().asArray();
                camera
                    .getProjectionMatrix()
                    .asArray()
                    .forEach((value, index) => expect(projection[index]).toBeCloseTo(value, 5));
            } finally {
                imported.dispose();
            }
        });

        it.each([
            { left: 0, right: 10, bottom: 0, top: 4, xmag: 5, ymag: 2 },
            { left: -10, right: 0, bottom: -4, top: 0, xmag: 5, ymag: 2 },
            // Bounds that are not set are the ones of the 512x256 canvas.
            { left: null, right: null, bottom: null, top: null, xmag: 256, ymag: 128 },
            { left: null, right: 100, bottom: -64, top: null, xmag: 178, ymag: 96 },
        ])("exports the size of an orthographic camera from $left to $right and from $bottom to $top", async ({ left, right, bottom, top, xmag, ymag }) => {
            const camera = new FreeCamera("camera", Vector3.Zero(), testScene.scene);
            camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
            camera.orthoLeft = left;
            camera.orthoRight = right;
            camera.orthoBottom = bottom;
            camera.orthoTop = top;

            const gltf = await ExportGltfAsync(testScene.scene);

            expect(gltf.cameras![0].orthographic).toMatchObject({ xmag, ymag });
        });
    });

    describe("extension cleanup", () => {
        // An extension that fails the export, and fails to dispose, ahead of one that disposes normally.
        const disposed: string[] = [];
        // What the failing extension throws when it is disposed.
        let cleanupError: Error;
        const createExtension = (name: string, failing: boolean): IGLTFExporterExtensionV2 => ({
            name,
            enabled: true,
            required: false,
            wasUsed: false,
            preGenerateBinaryAsync: failing
                ? async () => {
                      throw new Error("Forced export failure");
                  }
                : undefined,
            dispose: () => {
                disposed.push(name);
                if (failing) {
                    throw cleanupError;
                }
            },
        });

        beforeEach(() => {
            disposed.length = 0;
            cleanupError = new Error("Forced cleanup failure");
            GLTFExporter.RegisterExtension("test_failing", () => createExtension("test_failing", true), 0);
            GLTFExporter.RegisterExtension("test_disposed", () => createExtension("test_disposed", false), 1000);
        });

        afterEach(() => {
            GLTFExporter.UnregisterExtension("test_failing");
            GLTFExporter.UnregisterExtension("test_disposed");
            vi.restoreAllMocks();
        });

        for (const format of ["gltf", "glb"] as const) {
            it(`rejects with the export error and disposes every extension when one also fails to dispose (${format})`, async () => {
                CreateBox("box", {}, testScene.scene);
                const loggedErrors: unknown[] = [];
                vi.spyOn(Logger, "Error").mockImplementation((message) => loggedErrors.push(message));

                const exportAsync = format === "gltf" ? GLTF2Export.GLTFAsync : GLTF2Export.GLBAsync;
                await expect(exportAsync(testScene.scene, "model", { exportWithoutWaitingForScene: true })).rejects.toThrow("Forced export failure");

                expect(disposed).toEqual(["test_failing", "test_disposed"]);
                expect(loggedErrors).toEqual([expect.stringContaining("Forced cleanup failure")]);
            });
        }

        for (const format of ["gltf", "glb"] as const) {
            it(`rejects with the cleanup failure once every extension is disposed when only cleanup fails (${format})`, async () => {
                GLTFExporter.UnregisterExtension("test_failing");
                GLTFExporter.RegisterExtension("test_failing", () => ({ ...createExtension("test_failing", true), preGenerateBinaryAsync: undefined }), 0);
                CreateBox("box", {}, testScene.scene);
                const loggedErrors: unknown[] = [];
                vi.spyOn(Logger, "Error").mockImplementation((message) => loggedErrors.push(message));

                const exportAsync = format === "gltf" ? GLTF2Export.GLTFAsync : GLTF2Export.GLBAsync;
                // The export rejects with what the extension threw, and logs which extension threw it.
                await expect(exportAsync(testScene.scene, "model", { exportWithoutWaitingForScene: true })).rejects.toBe(cleanupError);

                expect(disposed).toEqual(["test_failing", "test_disposed"]);
                expect(loggedErrors).toEqual(["glTF exporter: the test_failing extension failed to dispose: Forced cleanup failure"]);
            });
        }

        // An application log callback that throws, as for every entry logged while the extensions are disposed.
        for (const format of ["gltf", "glb"] as const) {
            for (const failure of ["export", "cleanup"] as const) {
                it(`rejects with the ${failure} failure when the log callback throws (${format})`, async () => {
                    if (failure === "cleanup") {
                        GLTFExporter.UnregisterExtension("test_failing");
                        GLTFExporter.RegisterExtension("test_failing", () => ({ ...createExtension("test_failing", true), preGenerateBinaryAsync: undefined }), 0);
                    }
                    CreateBox("box", {}, testScene.scene);
                    const loggedErrors: string[] = [];
                    vi.spyOn(console, "error").mockImplementation(() => {});
                    const onNewCacheEntry = Logger.OnNewCacheEntry;
                    Logger.OnNewCacheEntry = (entry) => {
                        loggedErrors.push(entry);
                        throw new Error("Forced log failure");
                    };
                    let rejection: unknown;
                    try {
                        const exportAsync = format === "gltf" ? GLTF2Export.GLTFAsync : GLTF2Export.GLBAsync;
                        await exportAsync(testScene.scene, "model", { exportWithoutWaitingForScene: true }).catch((error) => (rejection = error));
                    } finally {
                        Logger.OnNewCacheEntry = onNewCacheEntry;
                    }

                    // The export error, or the very value the extension threw when only cleanup fails.
                    expect((rejection as Error).message).toBe(failure === "export" ? "Forced export failure" : "Forced cleanup failure");
                    expect(rejection === cleanupError).toBe(failure === "cleanup");
                    expect(disposed).toEqual(["test_failing", "test_disposed"]);
                    expect(loggedErrors).toEqual([expect.stringContaining("glTF exporter: the test_failing extension failed to dispose: Forced cleanup failure")]);
                });
            }
        }
    });

    // A KHR_interactivity provider that resolves materials, as a graph that references them does, and can report them
    // before the export.
    const interactivityResolving = (materials: Material[], resolved: (number | undefined)[], reportsMaterials: boolean, reports = { count: 0 }): IExportOptions => ({
        khrInteractivity: {
            required: false,
            additionalExtensionsUsed: [],
            additionalExtensionsRequired: [],
            build: (context) => {
                resolved.push(...materials.map((material) => context.getMaterialIndex(material)));
                return { graphs: [{}] };
            },
            getReferencedMaterials: reportsMaterials
                ? () => {
                      reports.count++;
                      return materials;
                  }
                : undefined,
        },
    });
    const primitiveMaterials = (gltf: GltfJson) => (gltf.meshes as { primitives: { material: number }[] }[]).map((mesh) => mesh.primitives[0].material);

    describe("OpenPBR specular textures on primitives without their UV set", () => {
        // Writes a KHR_materials_specular texture on TEXCOORD_1, as the extension does for a specular map on that UV set.
        let material: Material;

        beforeEach(() => {
            GLTFExporter.RegisterExtension(
                "test_specular_texture",
                () => ({
                    name: "test_specular_texture",
                    enabled: true,
                    required: false,
                    wasUsed: false,
                    postExportMaterialAsync: async (_context: string, node: IMaterial) => {
                        node.extensions = { ...node.extensions, KHR_materials_specular: { specularFactor: 0.5, specularTexture: { index: 0, texCoord: 1 } } };
                        return node;
                    },
                    dispose: () => {},
                }),
                1000
            );
            material = new OpenPBRMaterial("shared", testScene.scene);
        });

        afterEach(() => {
            GLTFExporter.UnregisterExtension("test_specular_texture");
        });

        const createBox = (name: string, uv2: boolean) => {
            const box = CreateBox(name, {}, testScene.scene);
            if (uv2) {
                box.setVerticesData(VertexBuffer.UV2Kind, box.getVerticesData(VertexBuffer.UVKind)!);
            }
            box.material = material;
        };

        it("gives a primitive without the UV set a copy of the material without the texture, which leaves the material no single index", async () => {
            createBox("withUV2", true);
            createBox("withoutUV2", false);
            const resolved: (number | undefined)[] = [];

            const gltf = await ExportGltfAsync(testScene.scene, interactivityResolving([material], resolved, false));

            const materials = gltf.materials as IMaterial[];
            expect(materials).toHaveLength(2);
            expect(materials[0].extensions!.KHR_materials_specular).toEqual({ specularFactor: 0.5, specularTexture: { index: 0, texCoord: 1 } });
            expect(materials[1].extensions!.KHR_materials_specular).toEqual({ specularFactor: 0.5 });
            expect(primitiveMaterials(gltf)).toEqual([0, 1]);
            expect(resolved).toEqual([undefined]);
        });

        it("gives the material the index of its copy when no primitive has the UV set", async () => {
            createBox("first", false);
            createBox("second", false);
            const resolved: (number | undefined)[] = [];

            const gltf = await ExportGltfAsync(testScene.scene, interactivityResolving([material], resolved, false));

            expect(primitiveMaterials(gltf)).toEqual([1, 1]);
            expect((gltf.materials as IMaterial[])[1].extensions!.KHR_materials_specular).toEqual({ specularFactor: 0.5 });
            expect(resolved).toEqual([1]);
        });

        it("keeps one material, and its index, when every primitive has the UV set", async () => {
            createBox("first", true);
            createBox("second", true);
            const resolved: (number | undefined)[] = [];

            const gltf = await ExportGltfAsync(testScene.scene, interactivityResolving([material], resolved, false));

            expect(gltf.materials).toHaveLength(1);
            expect(resolved).toEqual([0]);
        });
    });

    describe("OpenPBR specular maps with a KHR_interactivity graph", () => {
        // A 1x1 red PNG, which the exporter writes as it is.
        const onePixelRedPng = new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00,
            0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0xf7, 0x03, 0x41,
            0x43, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ]);
        let material: OpenPBRMaterial;
        let map: Texture;
        let warnings: unknown[];

        beforeEach(() => {
            material = new OpenPBRMaterial("referenced", testScene.scene);
            material.specularWeight = 0.5;
            // A specular color map on TEXCOORD_1, in gamma space, which is exported as it is.
            map = new Texture("color.png", testScene.scene, { buffer: onePixelRedPng, mimeType: "image/png" });
            map.getInternalTexture()!._buffer = onePixelRedPng;
            map.name = "color";
            map.coordinatesIndex = 1;
            material.specularColorTexture = map;
            warnings = [];
            vi.spyOn(Logger, "Warn").mockImplementation((message) => warnings.push(message));
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        const createBox = (name: string, uv2: boolean) => {
            const box = CreateBox(name, {}, testScene.scene);
            if (uv2) {
                box.setVerticesData(VertexBuffer.UV2Kind, box.getVerticesData(VertexBuffer.UVKind)!);
            }
            box.material = material;
        };

        // A provider whose graph resolves the material and the map, and that reports the materials it references, cannot
        // tell (undefined), or does not implement the report.
        const graphOptions = (referenced: readonly Material[] | undefined | "unimplemented", resolved: unknown[], reports = { count: 0 }): IExportOptions => ({
            khrInteractivity: {
                required: false,
                additionalExtensionsUsed: [],
                additionalExtensionsRequired: [],
                build: (context) => {
                    resolved.push(context.getMaterialIndex(material), context.getRootIndex!("textures", map));
                    return { graphs: [{}] };
                },
                getReferencedMaterials:
                    referenced === "unimplemented"
                        ? undefined
                        : () => {
                              reports.count++;
                              return referenced;
                          },
            },
        });
        const specularColorTextures = (gltf: GltfJson) =>
            (gltf.materials as IMaterial[]).map((m) => (m.extensions!.KHR_materials_specular as IKHRMaterialsSpecular).specularColorTexture);
        const notBound =
            "KHR_materials_specular: the specular color texture color of referenced is not bound to the material, as KHR_interactivity references the material and some of its primitives lack the UV set of the texture.";

        for (const referenced of ["reported", "unknown", "unimplemented"] as const) {
            it(`exports a map only some primitives can sample without binding it to a material the graph references (${referenced})`, async () => {
                createBox("withUV2", true);
                createBox("withoutUV2", false);
                const resolved: unknown[] = [];

                const gltf = await ExportGltfAsync(
                    testScene.scene,
                    graphOptions(referenced === "reported" ? [material] : referenced === "unknown" ? undefined : "unimplemented", resolved)
                );

                // Every primitive uses the one material the graph references, which keeps the factor, and the map is
                // still exported, so the graph can reference it.
                expect(gltf.materials).toHaveLength(1);
                expect(specularColorTextures(gltf)).toEqual([undefined]);
                expect((gltf.materials as IMaterial[])[0].extensions!.KHR_materials_specular).toMatchObject({ specularFactor: 0.5 });
                expect(primitiveMaterials(gltf)).toEqual([0, 0]);
                expect(gltf.textures).toHaveLength(1);
                expect(resolved).toEqual([0, 0]);
                expect(warnings).toEqual([notBound]);
            });
        }

        it("binds a map only some primitives can sample to a material the graph does not reference, and copies it for the others", async () => {
            createBox("withUV2", true);
            createBox("withoutUV2", false);
            const resolved: unknown[] = [];

            const gltf = await ExportGltfAsync(testScene.scene, graphOptions([new OpenPBRMaterial("other", testScene.scene)], resolved));

            expect(specularColorTextures(gltf)).toMatchObject([{ index: 0, texCoord: 1 }, undefined]);
            expect(primitiveMaterials(gltf)).toEqual([0, 1]);
            expect(resolved).toEqual([undefined, 0]);
            expect(warnings).toEqual([]);
        });

        it("exports a map no primitive can sample, as the graph can reference it", async () => {
            createBox("first", false);
            createBox("second", false);
            const resolved: unknown[] = [];

            const gltf = await ExportGltfAsync(testScene.scene, graphOptions([material], resolved));

            expect(gltf.textures).toHaveLength(1);
            expect(specularColorTextures(gltf)).toEqual([undefined]);
            expect(primitiveMaterials(gltf)).toEqual([0, 0]);
            expect(resolved).toEqual([0, 0]);
        });

        // With the default specular factors, so that only the maps make the material use KHR_materials_specular.
        for (const graph of ["without", "with"] as const) {
            it(`keeps the specular model of a material whose map is left out or not bound (${graph} a graph)`, async () => {
                material.specularWeight = 1;
                createBox("withoutUV2", false);
                if (graph === "with") {
                    createBox("withUV2", true);
                }

                const gltf = await ExportGltfAsync(testScene.scene, graph === "with" ? graphOptions([material], []) : undefined);

                // Without a graph the map is left out, as no primitive can sample it; with one, it is not bound to the
                // material the graph references, which some primitives cannot sample it on.
                expect(gltf.materials).toHaveLength(1);
                expect((gltf.materials as IMaterial[])[0].extensions!.KHR_materials_specular).toEqual({
                    extensions: { EXT_materials_specular_edge_color: { specularEdgeColorEnabled: true } },
                });
                expect(gltf.extensionsUsed).toEqual(expect.arrayContaining(["KHR_materials_specular", "EXT_materials_specular_edge_color"]));
            });
        }

        it("does not collect UV sets for an export without OpenPBR specular maps", async () => {
            const collect = vi.spyOn(GLTFExporter.prototype as unknown as { _collectMaterialUVKinds: () => void }, "_collectMaterialUVKinds");
            CreateBox("box", {}, testScene.scene).material = new StandardMaterial("standard", testScene.scene);

            await ExportGltfAsync(testScene.scene);

            expect(collect).not.toHaveBeenCalled();
        });

        it("does not ask the provider for the materials it references when every primitive can sample the map", async () => {
            createBox("first", true);
            createBox("second", true);
            const reports = { count: 0 };
            const resolved: unknown[] = [];

            const gltf = await ExportGltfAsync(testScene.scene, graphOptions([material], resolved, reports));

            expect(reports.count).toBe(0);
            expect(specularColorTextures(gltf)).toMatchObject([{ index: 0, texCoord: 1 }]);
            expect(resolved).toEqual([0, 0]);
        });

        it("ignores the provider when KHR_interactivity is not registered", async () => {
            GLTFExporter.UnregisterExtension("KHR_interactivity");
            try {
                createBox("withUV2", true);
                createBox("withoutUV2", false);
                const reports = { count: 0 };

                const gltf = await ExportGltfAsync(testScene.scene, graphOptions([material], [], reports));

                // As without a graph: the map is bound for the primitive that can sample it, and copied for the other.
                expect(reports.count).toBe(0);
                expect(specularColorTextures(gltf)).toMatchObject([{ index: 0, texCoord: 1 }, undefined]);
                expect(primitiveMaterials(gltf)).toEqual([0, 1]);
                expect(gltf.extensions?.KHR_interactivity).toBeUndefined();
            } finally {
                GLTFExporter.RegisterExtension("KHR_interactivity", (exporter) => new KHR_interactivity(exporter), 200);
            }
        });
    });

    describe("OpenPBR specular maps on a NullEngine, which cannot render a bake or read a texture back", () => {
        // A 2x1 RGBA PNG, red with alpha 64 then green with alpha 192, which the exporter writes as it is.
        const twoPixelRgbaPng = new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0xf4, 0x22, 0x7f, 0x8a, 0x00, 0x00, 0x00, 0x11, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xf8, 0xcf, 0xc0, 0xe0, 0xc0, 0xf0, 0x9f, 0xe1, 0x00, 0x00, 0x0c, 0xfe,
            0x02, 0xff, 0x80, 0x81, 0x1d, 0x1f, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ]);
        const edgeColor = { EXT_materials_specular_edge_color: { specularEdgeColorEnabled: true } };
        let material: OpenPBRMaterial;
        let warnings: unknown[];

        beforeEach(() => {
            material = new OpenPBRMaterial("material", testScene.scene);
            material.specularWeight = 0.5;
            CreateBox("box", {}, testScene.scene).material = material;
            warnings = [];
            vi.spyOn(Logger, "Warn").mockImplementation((message) => warnings.push(message));
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        // A map with the image bytes it was loaded from, which the exporter can write as they are.
        const createMap = (name: string, mimeType = "image/png") => {
            const map = new Texture(`${name}.png`, testScene.scene, { buffer: twoPixelRgbaPng, mimeType });
            map.getInternalTexture()!._buffer = twoPixelRgbaPng;
            map.name = name;
            return map;
        };
        const exportGltfAsync = async () => {
            const data = await GLTF2Export.GLTFAsync(testScene.scene, "test", { exportWithoutWaitingForScene: true });
            const gltf = ParseGltfJson(GetTextFile(data.files["test.gltf"]));
            const images = (gltf.images ?? []) as { uri: string }[];
            const imageBytes = await Promise.all(images.map(async (image) => new Uint8Array(await GetBlobFile(data.files[image.uri]).arrayBuffer())));
            return { gltf, imageBytes };
        };
        const specular = (gltf: GltfJson) => (gltf.materials as IMaterial[])[0].extensions!.KHR_materials_specular as IKHRMaterialsSpecular;
        const linear = "stores linear RGB, which glTF reads as sRGB";
        const red = "stores the weight in red, which glTF reads from alpha";
        const leftOut = (slot: string, name: string, reason: string) =>
            `KHR_materials_specular: the specular ${slot} texture ${name} of material ${reason}; the export converts it from its texels, which a NullEngine cannot read back, so it is not exported.`;
        const noImageData = (slot: string, name: string) =>
            `KHR_materials_specular: the specular ${slot} texture ${name} of material has no image data the export can write as it is, and a NullEngine cannot read a texture back, so it is not exported.`;

        for (const format of ["glb", "gltf"] as const) {
            it(`exports without them the maps that need a bake (${format})`, async () => {
                const color = createMap("color");
                color.gammaSpace = false;
                material.specularColorTexture = color;
                material.specularWeightTexture = createMap("weight");

                const data = await (format === "glb" ? GLTF2Export.GLBAsync : GLTF2Export.GLTFAsync)(testScene.scene, "test", { exportWithoutWaitingForScene: true });
                let gltf: GltfJson;
                if (format === "glb") {
                    const glb = new DataView(await GetBlobFile(data.files["test.glb"]).arrayBuffer());
                    gltf = ParseGltfJson(new TextDecoder().decode(new Uint8Array(glb.buffer, 20, glb.getUint32(12, true))));
                } else {
                    gltf = ParseGltfJson(GetTextFile(data.files["test.gltf"]));
                }

                // The material keeps its specular factor and model, as it did before its maps were exported.
                expect(gltf.textures).toBeUndefined();
                expect(specular(gltf)).toEqual({ specularFactor: 0.5, extensions: edgeColor });
                expect(warnings).toEqual([leftOut("color", "color", linear), leftOut("weight", "weight", red)]);
            });
        }

        it("exports a linear specular color map that holds the weight in alpha as the specular texture", async () => {
            const color = createMap("color");
            color.gammaSpace = false;
            material.specularColorTexture = color;
            material._packSpecularWeightInSpecularColorTexture();

            const { gltf, imageBytes } = await exportGltfAsync();

            // glTF reads the weight from alpha, which the map stores as it is, so its image is written unchanged.
            expect(gltf.textures).toHaveLength(1);
            expect(specular(gltf)).toEqual({ specularFactor: 0.5, specularTexture: { index: 0 }, extensions: edgeColor });
            expect(imageBytes).toEqual([twoPixelRgbaPng]);
            expect(warnings).toEqual([leftOut("color", "color", linear)]);
        });

        // A map that gets another image once the export has exported it for the first time, through a texture hook, which
        // counts the calls for the map by the image the map then has. The other image has other bytes.
        const replaceOnFirstExport = (map: Texture) => {
            const otherPng = Uint8Array.from(twoPixelRgbaPng);
            otherPng[otherPng.length - 1] ^= 1;
            const replacement = new Texture("replacement.png", testScene.scene, { buffer: otherPng, mimeType: "image/png" });
            replacement.getInternalTexture()!._buffer = otherPng;
            const original = map.getInternalTexture()!;
            const state = { replaced: null as boolean | null, hookCalls: { original: 0, replacement: 0 }, otherPng };
            GLTFExporter.RegisterExtension("test_replacing_hook", () => ({
                name: "test_replacing_hook",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                postExportTexture: (_context, _info, texture) => {
                    if (texture !== map) {
                        return;
                    }
                    state.hookCalls[map.getInternalTexture() === original ? "original" : "replacement"]++;
                    if (state.replaced === null) {
                        state.replaced = map.replaceImage(replacement);
                    }
                },
            }));
            return state;
        };

        it("exports for a second material the image a first material checked and exported of a shared specular color map that gets another image in between", async () => {
            const color = createMap("color");
            material.specularColorTexture = color;
            const second = new OpenPBRMaterial("second", testScene.scene);
            second.specularWeight = 0.5;
            second.specularColorTexture = color;
            CreateBox("box2", {}, testScene.scene).material = second;
            const state = replaceOnFirstExport(color);

            try {
                const { gltf, imageBytes } = await exportGltfAsync();

                expect(state.replaced, "the map got another image after its first export").toBe(true);
                // The image the first material checked and exported is the one the second material checks and exports.
                const materials = gltf.materials as IMaterial[];
                const colorIndex = (index: number) => (materials[index].extensions!.KHR_materials_specular as IKHRMaterialsSpecular).specularColorTexture?.index;
                expect(colorIndex(0)).toBe(0);
                expect(colorIndex(1)).toBe(0);
                expect(gltf.textures).toHaveLength(1);
                expect(imageBytes).toEqual([twoPixelRgbaPng]);
            } finally {
                GLTFExporter.UnregisterExtension("test_replacing_hook");
            }
        });

        it("leaves out for a second material the linear image a first material approved as its weight map, once the map gets an sRGB image", async () => {
            // A linear map, whose image has not read the gamma space of the map, as the weight slot does not need it.
            const weight = new Texture("weight.png", testScene.scene, { buffer: twoPixelRgbaPng, mimeType: "image/png", gammaSpace: false });
            weight.getInternalTexture()!._buffer = twoPixelRgbaPng;
            weight.name = "weight";
            material._setSpecularWeightTextureFromAlpha(weight);
            const second = new OpenPBRMaterial("second", testScene.scene);
            second.specularWeight = 0.5;
            second.specularColorTexture = weight;
            CreateBox("box2", {}, testScene.scene).material = second;
            const state = replaceOnFirstExport(weight);

            try {
                const { gltf } = await exportGltfAsync();

                expect(state.replaced, "the map got another image after its first export").toBe(true);
                // The second material checks the image the first one approved, which is linear, so it cannot export it as its
                // specular color map, which glTF reads as sRGB.
                const materials = gltf.materials as IMaterial[];
                expect((materials[1].extensions!.KHR_materials_specular as IKHRMaterialsSpecular).specularColorTexture).toBeUndefined();
                expect(warnings).toContain(
                    "KHR_materials_specular: the specular color texture weight of second stores linear RGB, which glTF reads as sRGB; the export converts it from its texels, which a NullEngine cannot read back, so it is not exported."
                );
            } finally {
                GLTFExporter.UnregisterExtension("test_replacing_hook");
            }
        });

        it("exports with the UV transform each material sees the image two materials export of a specular color map that got it after another slot exported the map", async () => {
            const color = createMap("color");
            material.emissionColorTexture = color;
            const others = ["first", "second"].map((name) => {
                const other = new OpenPBRMaterial(name, testScene.scene);
                other.specularWeight = 0.5;
                other.specularColorTexture = color;
                CreateBox(name, {}, testScene.scene).material = other;
                return other;
            });
            const state = replaceOnFirstExport(color);
            // The map is offset once the first of the two materials is exported.
            GLTFExporter.RegisterExtension("test_offsetting_hook", () => ({
                name: "test_offsetting_hook",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                postExportMaterialAsync: async (_context, node, babylonMaterial) => {
                    if (babylonMaterial === others[0]) {
                        color.uOffset = 0.25;
                    }
                    return node;
                },
            }));

            try {
                const { gltf } = await exportGltfAsync();

                expect(state.replaced, "the map got another image after its first export").toBe(true);
                const materials = gltf.materials as IMaterial[];
                const colorInfo = (index: number) => (materials[index].extensions!.KHR_materials_specular as IKHRMaterialsSpecular).specularColorTexture!;
                // One glTF texture, which each material binds with the UV transform it had when it was exported.
                expect(colorInfo(1).index).toBe(colorInfo(2).index);
                expect(colorInfo(1).extensions?.KHR_texture_transform).toBeUndefined();
                expect(colorInfo(2).extensions?.KHR_texture_transform).toEqual({ offset: [0.25, 0] });
            } finally {
                GLTFExporter.UnregisterExtension("test_replacing_hook");
                GLTFExporter.UnregisterExtension("test_offsetting_hook");
            }
        });

        it("exports a specular color map with the wrapping and UV transform it has together, when both change while its image file is requested", async () => {
            // A map without the bytes of its image, which the export requests at its URL.
            const color = new Texture("held.png", testScene.scene, { mimeType: "image/png" });
            color.name = "color";
            material.specularColorTexture = color;
            let requested!: () => void;
            const isRequested = new Promise<void>((resolve) => (requested = resolve));
            let release!: () => void;
            const isReleased = new Promise<void>((resolve) => (release = resolve));
            vi.spyOn(Tools, "LoadFileAsync").mockImplementation((async () => {
                requested();
                await isReleased;
                return twoPixelRgbaPng.slice().buffer;
            }) as unknown as typeof Tools.LoadFileAsync);

            const exported = exportGltfAsync();
            await isRequested;
            color.wrapU = Texture.CLAMP_ADDRESSMODE;
            color.uOffset = 0.5;
            release();
            const { gltf } = await exported;

            const info = specular(gltf).specularColorTexture!;
            expect(gltf.samplers![gltf.textures![info.index].sampler!].wrapS).toBe(33071); // CLAMP_TO_EDGE
            expect(info.extensions?.KHR_texture_transform).toEqual({ offset: [0.5, 0] });
        });

        it("calls the texture hooks once for the image two materials export of a specular color map that got it after another slot exported the map", async () => {
            const color = createMap("color");
            // The emission map, exported first, with the image the map has then.
            material.emissionColorTexture = color;
            const others = ["first", "second"].map((name) => {
                const other = new OpenPBRMaterial(name, testScene.scene);
                other.specularWeight = 0.5;
                other.specularColorTexture = color;
                CreateBox(name, {}, testScene.scene).material = other;
                return other;
            });
            const state = replaceOnFirstExport(color);

            try {
                const { gltf, imageBytes } = await exportGltfAsync();

                expect(state.replaced, "the map got another image after its first export").toBe(true);
                const materials = gltf.materials as IMaterial[];
                const colorIndex = (index: number) => (materials[index].extensions!.KHR_materials_specular as IKHRMaterialsSpecular).specularColorTexture?.index;
                // The emission keeps the original image, and both materials bind one export of the replacement.
                expect(materials[0].emissiveTexture?.index).toBe(0);
                expect(others.map((_, i) => colorIndex(i + 1))).toEqual([1, 1]);
                expect(gltf.textures).toHaveLength(2);
                expect(imageBytes).toEqual([twoPixelRgbaPng, state.otherPng]);
                expect(state.hookCalls).toEqual({ original: 1, replacement: 1 });
            } finally {
                GLTFExporter.UnregisterExtension("test_replacing_hook");
            }
        });

        it("exports once a specular color map that stores sRGB, and calls the texture hooks once for it", async () => {
            const color = createMap("color");
            material.specularColorTexture = color;
            let hookCalls = 0;
            GLTFExporter.RegisterExtension("test_texture_hook", () => ({
                name: "test_texture_hook",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                postExportTexture: (_context, _info, texture) => {
                    if (texture === color) {
                        hookCalls++;
                    }
                },
            }));

            try {
                const { gltf, imageBytes } = await exportGltfAsync();

                expect(gltf.textures).toHaveLength(1);
                expect(specular(gltf)).toEqual({ specularFactor: 0.5, specularColorTexture: { index: 0 }, extensions: edgeColor });
                expect(imageBytes).toEqual([twoPixelRgbaPng]);
                expect(hookCalls).toBe(1);
            } finally {
                GLTFExporter.UnregisterExtension("test_texture_hook");
            }
        });

        it("exports the maps it can write as they are, and leaves out a map without image bytes glTF can store", async () => {
            material.specularColorTexture = createMap("color");
            // The exporter reads back a texture loaded from an image type glTF cannot store, to encode it as PNG.
            material._setSpecularWeightTextureFromAlpha(createMap("weight", "image/gif"));

            const { gltf, imageBytes } = await exportGltfAsync();

            expect(gltf.textures).toHaveLength(1);
            expect(specular(gltf)).toEqual({ specularFactor: 0.5, specularColorTexture: { index: 0 }, extensions: edgeColor });
            expect(imageBytes).toEqual([twoPixelRgbaPng]);
            expect(warnings).toEqual([noImageData("weight", "weight")]);
        });

        // A NullEngine never makes a raw texture ready, so the export must not wait for one.
        for (const slot of ["weight read from red", "weight read from alpha", "linear color", "sRGB color"] as const) {
            it(`leaves out a raw map without waiting for it (${slot})`, async () => {
                const raw = RawTexture.CreateRGBATexture(new Uint8Array([255, 0, 0, 64, 0, 255, 0, 192]), 2, 1, testScene.scene);
                raw.name = "raw";
                raw.gammaSpace = slot === "sRGB color";
                if (slot === "weight read from red") {
                    material.specularWeightTexture = raw;
                } else if (slot === "weight read from alpha") {
                    material._setSpecularWeightTextureFromAlpha(raw);
                } else {
                    material.specularColorTexture = raw;
                }

                const { gltf } = await exportGltfAsync();

                expect(gltf.textures).toBeUndefined();
                expect(specular(gltf)).toEqual({ specularFactor: 0.5, extensions: edgeColor });
                expect(warnings).toEqual([
                    slot === "weight read from red"
                        ? leftOut("weight", "raw", red)
                        : slot === "linear color"
                          ? leftOut("color", "raw", linear)
                          : noImageData(slot === "sRGB color" ? "color" : "weight", "raw"),
                ]);
            });
        }

        it("loads the image of a map loaded from a URL without keeping its bytes only once", async () => {
            const url = "https://example.invalid/color.png";
            // The mock is typed after the last overload of LoadFileAsync, which loads a string, so cast the one that loads bytes.
            const loadBytesAsync = async () => twoPixelRgbaPng.slice().buffer;
            const load = vi.spyOn(Tools, "LoadFileAsync").mockImplementation(loadBytesAsync as unknown as typeof Tools.LoadFileAsync);
            const color = new Texture(url, testScene.scene);
            color.name = "color";
            material.specularColorTexture = color;

            const { gltf, imageBytes } = await exportGltfAsync();

            // Once to check that the map can be written on a NullEngine, and the exporter writes those bytes.
            expect(load.mock.calls.filter(([loaded]) => loaded === url)).toHaveLength(1);
            expect(specular(gltf)).toEqual({ specularFactor: 0.5, specularColorTexture: { index: 0 }, extensions: edgeColor });
            expect(imageBytes).toEqual([twoPixelRgbaPng]);
            expect(warnings).toEqual([]);
        });

        it("keeps the image bytes it looks up only until it writes the image", async () => {
            const url = "https://example.invalid/color.png";
            const loadBytesAsync = async () => twoPixelRgbaPng.slice().buffer;
            const load = vi.spyOn(Tools, "LoadFileAsync").mockImplementation(loadBytesAsync as unknown as typeof Tools.LoadFileAsync);
            // A map loaded from a URL without keeping its bytes, shared by two materials, so that the second checks it
            // once the first has looked it up, and an ordinary texture, which no specular map check looks up.
            const color = new Texture(url, testScene.scene);
            color.name = "color";
            material.specularColorTexture = color;
            material.baseColorTexture = createMap("base");
            const other = new OpenPBRMaterial("other", testScene.scene);
            other.specularColorTexture = color;
            CreateBox("other", {}, testScene.scene).material = other;

            const exporter = new GLTFExporter(testScene.scene);
            try {
                await exporter.generateGLTFAsync("test");

                expect(load.mock.calls.filter(([loaded]) => loaded === url)).toHaveLength(1);
                expect(exporter._images).toHaveLength(2);
                const lookups = (exporter._materialExporter as unknown as { _cachedImageLookups: Map<string, unknown> })._cachedImageLookups;
                expect(lookups.size).toBe(0);
            } finally {
                exporter.dispose();
            }
        });

        // Holds the request for a URL until it is released, and loads every URL as the 2x1 PNG.
        const holdRequest = (heldUrl: string) => {
            let release!: () => void;
            const released = new Promise<void>((resolve) => (release = resolve));
            let requested!: () => void;
            const isRequested = new Promise<void>((resolve) => (requested = resolve));
            const loadBytesAsync = async (url: string) => {
                if (url === heldUrl) {
                    requested();
                    await released;
                }
                return twoPixelRgbaPng.slice().buffer;
            };
            vi.spyOn(Tools, "LoadFileAsync").mockImplementation(loadBytesAsync as unknown as typeof Tools.LoadFileAsync);
            return { isRequested, release };
        };
        const flushAsync = async () => await new Promise((resolve) => setTimeout(resolve, 0));

        it("writes the image it checked when the map is given another image while the check loads it", async () => {
            const url = "https://example.invalid/color.png";
            const { isRequested, release } = holdRequest(url);
            const color = new Texture(url, testScene.scene);
            color.name = "color";
            material.specularColorTexture = color;

            const exported = exportGltfAsync();
            await isRequested;
            // An image type glTF cannot store, which the exporter would read back, which a NullEngine cannot do.
            color.updateURL("https://example.invalid/color.gif");
            release();
            const { gltf, imageBytes } = await exported;

            expect(specular(gltf)).toEqual({ specularFactor: 0.5, specularColorTexture: { index: 0 }, extensions: edgeColor });
            expect(imageBytes).toEqual([twoPixelRgbaPng]);
            expect(warnings).toEqual([]);
        });

        it("stops checking a map, and keeps none of its image bytes, when another extension fails the export meanwhile", async () => {
            const url = "https://example.invalid/color.png";
            const { isRequested, release } = holdRequest(url);
            const color = new Texture(url, testScene.scene);
            color.name = "color";
            material.specularColorTexture = color;
            expect(color.onDisposeObservable.hasObservers()).toBe(false);
            GLTFExporter.RegisterExtension("test_failing_hook", () => ({
                name: "test_failing_hook",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                postExportMaterialAdditionalTexturesAsync: async () => {
                    await isRequested;
                    throw new Error("Forced sibling failure");
                },
            }));

            const exporter = new GLTFExporter(testScene.scene);
            try {
                await expect(exporter.generateGLTFAsync("test")).rejects.toThrow("Forced sibling failure");
                // As GLTFAsync does when the export fails.
                exporter.dispose();
                await flushAsync();

                // The check ended with the export, before the request settles, and removed its texture observers.
                expect(color.onDisposeObservable.hasObservers()).toBe(false);
                release();
                await flushAsync();
                const lookups = (exporter._materialExporter as unknown as { _cachedImageLookups: Map<string, unknown> })._cachedImageLookups;
                expect(lookups.size).toBe(0);
                expect(warnings).toEqual([]);
            } finally {
                release();
                GLTFExporter.UnregisterExtension("test_failing_hook");
                exporter.dispose();
            }
        });

        // A KHR_interactivity graph that resolves a map as a texture, an image and a sampler, by a provider that reports
        // the textures the graph references.
        const graphResolving = (map: Texture, referencedTextures: Texture[] | undefined, resolved: (number | undefined)[]): IExportOptions => ({
            exportWithoutWaitingForScene: true,
            khrInteractivity: {
                required: false,
                additionalExtensionsUsed: [],
                additionalExtensionsRequired: [],
                build: (context) => {
                    resolved.push(context.getRootIndex!("textures", map), context.getRootIndex!("images", map), context.getRootIndex!("samplers", map));
                    return { graphs: [{}] };
                },
                getReferencedMaterials: () => [material],
                getReferencedTextures: () => referencedTextures,
            },
        });
        const exportWithGraphAsync = async (options: IExportOptions) => {
            const data = await GLTF2Export.GLTFAsync(testScene.scene, "test", options);
            const gltf = ParseGltfJson(GetTextFile(data.files["test.gltf"]));
            const images = (gltf.images ?? []) as { uri: string }[];
            const imageBytes = await Promise.all(images.map(async (image) => new Uint8Array(await GetBlobFile(data.files[image.uri]).arrayBuffer())));
            return { gltf, imageBytes };
        };
        // A map sampled trilinearly without mipmaps, so linearly, and clamped in U.
        const createTrilinearMap = (name: string) => {
            const map = new Texture(`${name}.png`, testScene.scene, {
                buffer: twoPixelRgbaPng,
                mimeType: "image/png",
                noMipmap: true,
                samplingMode: Texture.TRILINEAR_SAMPLINGMODE,
            });
            map.getInternalTexture()!._buffer = twoPixelRgbaPng;
            map.name = name;
            map.wrapU = Texture.CLAMP_ADDRESSMODE;
            return map;
        };

        // A map that needs a bake, which a NullEngine leaves out of the material, can still be written as it is for the graph.
        for (const slot of ["weight read from red", "linear color"] as const) {
            it(`exports a map that needs a bake as it is for a KHR_interactivity graph that references it (${slot})`, async () => {
                const map = createTrilinearMap("map");
                if (slot === "linear color") {
                    map.gammaSpace = false;
                    material.specularColorTexture = map;
                } else {
                    material.specularWeightTexture = map;
                }
                const resolved: (number | undefined)[] = [];

                const { gltf, imageBytes } = await exportWithGraphAsync(graphResolving(map, [map], resolved));

                // The graph resolves the map to a texture with its own image, which has the bytes of the map, its
                // channels as stored, and its own sampler, which has the filtering the map is sampled with.
                const [texture, image, sampler] = resolved;
                expect(texture).toBeDefined();
                const textures = gltf.textures as { source: number; sampler: number }[];
                expect(textures[texture!]).toEqual({ source: image, sampler });
                expect(imageBytes[image!]).toEqual(twoPixelRgbaPng);
                expect((gltf.samplers as object[])[sampler!]).toEqual({ magFilter: 9729, minFilter: 9729, wrapS: 33071 });
                // The material still leaves the map out, as it cannot bake it.
                expect(specular(gltf)).toEqual({ specularFactor: 0.5, extensions: edgeColor });
                expect(warnings).toEqual([slot === "linear color" ? leftOut("color", "map", linear) : leftOut("weight", "map", red)]);
            });
        }

        it("does not export a map that needs a bake as it is when the KHR_interactivity graph does not reference it", async () => {
            const map = createTrilinearMap("map");
            material.specularWeightTexture = map;
            const resolved: (number | undefined)[] = [];

            const { gltf } = await exportWithGraphAsync(graphResolving(map, [], resolved));

            expect(gltf.textures).toBeUndefined();
            expect(resolved).toEqual([undefined, undefined, undefined]);
        });

        it("leaves out with a warning a map a KHR_interactivity graph references that has no image bytes to write as they are", async () => {
            const raw = RawTexture.CreateRGBATexture(new Uint8Array([255, 0, 0, 64, 0, 255, 0, 192]), 2, 1, testScene.scene);
            raw.name = "raw";
            material.specularWeightTexture = raw;
            const resolved: (number | undefined)[] = [];

            const { gltf } = await exportWithGraphAsync(graphResolving(raw, [raw], resolved));

            expect(gltf.textures).toBeUndefined();
            expect(resolved).toEqual([undefined, undefined, undefined]);
            expect(warnings).toEqual([
                leftOut("weight", "raw", red),
                "KHR_materials_specular: the specular weight texture raw of material, which KHR_interactivity may reference, has no image data the export can write as it is, and a NullEngine cannot read a texture back, so it is not exported for the graph.",
            ]);
        });

        // The textures of the exported glTF, the sampler a texture info refers to, and the base color texture info.
        const gltfTextures = (gltf: GltfJson) => gltf.textures as { source: number; sampler: number }[];
        const baseColorTextureIndex = (gltf: GltfJson) => (gltf.materials as IMaterial[])[0].pbrMetallicRoughness!.baseColorTexture!.index;

        it("resolves a graph reference to a map with the sampler it is sampled with when another slot exports the map", async () => {
            const map = createTrilinearMap("map");
            material.specularWeightTexture = map;
            material.baseColorTexture = map;
            const resolved: (number | undefined)[] = [];

            const { gltf, imageBytes } = await exportWithGraphAsync(graphResolving(map, [map], resolved));

            // The graph resolves the map to the filtering it is sampled with, as it has no mipmaps, and the base color
            // texture keeps the sampler of the map, with its mipmap filter. Both share the one image of the map.
            const [texture, image, sampler] = resolved;
            expect(gltfTextures(gltf)[texture!]).toEqual({ source: image, sampler });
            expect((gltf.samplers as object[])[sampler!]).toEqual({ magFilter: 9729, minFilter: 9729, wrapS: 33071 });
            const baseColor = gltfTextures(gltf)[baseColorTextureIndex(gltf)];
            expect((gltf.samplers as object[])[baseColor.sampler]).toEqual({ magFilter: 9729, minFilter: 9987, wrapS: 33071 });
            expect(baseColor.source).toBe(image);
            expect(imageBytes).toEqual([twoPixelRgbaPng]);
        });

        it("writes one image for a map a graph references and another texture with the same image", async () => {
            const map = createMap("map");
            material.specularWeightTexture = map;
            const clone = map.clone();
            expect(clone.getInternalTexture()).toBe(map.getInternalTexture());
            material.baseColorTexture = clone;
            const resolved: (number | undefined)[] = [];

            const { gltf, imageBytes } = await exportWithGraphAsync(graphResolving(map, [map], resolved));

            expect(imageBytes).toEqual([twoPixelRgbaPng]);
            expect(resolved[1]).toBe(0);
            expect(gltfTextures(gltf)[baseColorTextureIndex(gltf)].source).toBe(0);
        });

        // The glTF loader loads an image once, and gives its bytes and URL to the internal texture it makes for each
        // sampler the image is sampled with, so a base color map and a weight map a graph references can hold one image
        // in separate internal textures. Another image keeps its own index even with the same bytes, as a graph can
        // tell two images apart: one with another URL, which the loader gives each image, whether its bytes are another
        // buffer or the same one, as for two images of one buffer view.
        for (const source of ["same image", "other image with the same bytes", "other image with the same buffer"] as const) {
            it(`writes one image for internal textures loaded from one image, each with its own sampler (${source})`, async () => {
                const bytes = twoPixelRgbaPng.slice();
                const base = new Texture("shared.png", testScene.scene, { buffer: bytes, mimeType: "image/png" });
                base.name = "base";
                const weight = new Texture(source === "same image" ? "shared.png" : "other.png", testScene.scene, {
                    buffer: bytes,
                    mimeType: "image/png",
                    noMipmap: true,
                    samplingMode: Texture.TRILINEAR_SAMPLINGMODE,
                });
                weight.name = "weight";
                base.getInternalTexture()!._buffer = bytes;
                weight.getInternalTexture()!._buffer = source === "other image with the same bytes" ? bytes.slice() : bytes;
                expect(weight.getInternalTexture()).not.toBe(base.getInternalTexture());
                material.baseColorTexture = base;
                material.specularWeightTexture = weight;
                const resolved: (number | undefined)[] = [];

                const { gltf, imageBytes } = await exportWithGraphAsync(graphResolving(weight, [weight], resolved));

                // The graph resolves the weight map to a texture of its own, with the sampler it is sampled with, and to
                // the image of the base color map only when they were loaded from one image.
                const [texture, image, sampler] = resolved;
                const baseColor = gltfTextures(gltf)[baseColorTextureIndex(gltf)];
                expect(imageBytes).toEqual(source === "same image" ? [twoPixelRgbaPng] : [twoPixelRgbaPng, twoPixelRgbaPng]);
                expect(gltfTextures(gltf)).toHaveLength(2);
                expect(texture).not.toBe(baseColorTextureIndex(gltf));
                expect(gltfTextures(gltf)[texture!]).toEqual({ source: image, sampler });
                expect(sampler).not.toBe(baseColor.sampler);
                expect(image === baseColor.source).toBe(source === "same image");
            });
        }

        // Internal textures of one image that the export samples the same way, as the glTF loader makes when it loads
        // the image into an sRGB buffer for a base color texture and a linear one for another: the graph can reference
        // the two textures apart, so they share the image but not the glTF texture.
        it("keeps a glTF texture of its own for each internal texture loaded from one image that is sampled the same way", async () => {
            const bytes = twoPixelRgbaPng.slice();
            const base = new Texture("shared.png", testScene.scene, { buffer: bytes, mimeType: "image/png" });
            base.name = "base";
            const weight = new Texture("weight.png", testScene.scene, { buffer: bytes, mimeType: "image/png" });
            weight.name = "weight";
            for (const map of [base, weight]) {
                map.getInternalTexture()!._buffer = bytes;
                map.getInternalTexture()!.url = "shared.png";
            }
            expect(weight.getInternalTexture()).not.toBe(base.getInternalTexture());
            material.baseColorTexture = base;
            material.specularWeightTexture = weight;
            const resolved: (number | undefined)[] = [];
            const options: IExportOptions = {
                exportWithoutWaitingForScene: true,
                khrInteractivity: {
                    required: false,
                    additionalExtensionsUsed: [],
                    additionalExtensionsRequired: [],
                    build: (context) => {
                        resolved.push(context.getRootIndex!("textures", base), context.getRootIndex!("textures", weight));
                        resolved.push(context.getRootIndex!("images", base), context.getRootIndex!("images", weight));
                        return { graphs: [{}] };
                    },
                    getReferencedMaterials: () => [material],
                    getReferencedTextures: () => [base, weight],
                },
            };

            const { gltf, imageBytes } = await exportWithGraphAsync(options);

            const [baseTexture, weightTexture, baseImage, weightImage] = resolved;
            expect(imageBytes).toEqual([twoPixelRgbaPng]);
            expect(baseImage).toBe(0);
            expect(weightImage).toBe(0);
            expect(baseTexture).toBe(baseColorTextureIndex(gltf));
            expect(weightTexture).toBeDefined();
            expect(weightTexture).not.toBe(baseTexture);
            expect(gltfTextures(gltf)[weightTexture!].sampler).toBe(gltfTextures(gltf)[baseTexture!].sampler);
        });

        it("writes for the graph the sampler a map has when its image starts to be exported", async () => {
            const weight = createTrilinearMap("weight");
            material.specularWeightTexture = weight;
            type ExportImage = (...args: unknown[]) => Promise<number>;
            const prototype = GLTFMaterialExporter.prototype as unknown as Record<string, ExportImage>;
            const exportImageAsync = prototype._exportTextureImageAsync;
            vi.spyOn(prototype, "_exportTextureImageAsync").mockImplementation(async function (this: unknown, ...args: unknown[]) {
                // The application changes the wrapping of the map while its image is exported.
                weight.wrapU = Texture.WRAP_ADDRESSMODE;
                weight.wrapV = Texture.MIRROR_ADDRESSMODE;
                return await exportImageAsync.apply(this, args);
            });
            const resolved: (number | undefined)[] = [];

            const { gltf } = await exportWithGraphAsync(graphResolving(weight, [weight], resolved));

            expect((gltf.samplers as object[])[resolved[2]!]).toEqual({ magFilter: 9729, minFilter: 9729, wrapS: 33071 });
        });

        it("writes the image bytes a check approved for a map when another map of the same image source is written after they change", async () => {
            const bytes = twoPixelRgbaPng.slice();
            const checked = new Texture("shared.png", testScene.scene, { buffer: bytes, mimeType: "image/png" });
            const other = new Texture("other.png", testScene.scene, { buffer: bytes, mimeType: "image/png" });
            for (const map of [checked, other]) {
                map.getInternalTexture()!._buffer = bytes;
                map.getInternalTexture()!.url = "shared.png";
            }
            expect(other.getInternalTexture()).not.toBe(checked.getInternalTexture());
            const exporter = new GLTFExporter(testScene.scene);
            try {
                const materialExporter = exporter._materialExporter;
                expect(await materialExporter._canWriteImageWithoutReadbackAsync(checked, new AbortController().signal)).toBe(true);
                // The bytes change after the check, before either map is written.
                bytes.fill(0);
                await materialExporter.exportTextureAsync(other);
                await materialExporter.exportTextureAsync(checked);

                // Both maps are written as the image the check approved, which they share.
                expect(exporter._images).toHaveLength(1);
                const written = new Uint8Array(await exporter._imageData[exporter._images[0].uri!].arrayBuffer());
                expect(written).toEqual(twoPixelRgbaPng);
            } finally {
                exporter.dispose();
            }
        });

        // An imported OpenPBR material whose metallic-roughness map also holds occlusion, as the glTF loader makes of one
        // glTF texture used for both, with a texture for each slot that shares one internal texture.
        it("exports one glTF texture for a metallic-roughness map that holds occlusion, which a graph references", async () => {
            const packed = createMap("packed");
            const occlusion = packed.clone();
            occlusion.name = "occlusion";
            expect(occlusion.getInternalTexture()).toBe(packed.getInternalTexture());
            material.baseMetalnessTexture = packed;
            material.specularRoughnessTexture = packed;
            material._useMetallicFromMetallicTextureBlue = true;
            material._useRoughnessFromMetallicTextureGreen = true;
            material.ambientOcclusionTexture = occlusion;
            material._useAmbientOcclusionFromMetallicTextureRed = true;
            const resolved: (number | undefined)[] = [];
            const options: IExportOptions = {
                exportWithoutWaitingForScene: true,
                khrInteractivity: {
                    required: false,
                    additionalExtensionsUsed: [],
                    additionalExtensionsRequired: [],
                    build: (context) => {
                        resolved.push(context.getRootIndex!("textures", packed), context.getRootIndex!("textures", occlusion));
                        return { graphs: [{}] };
                    },
                    getReferencedMaterials: () => [material],
                    getReferencedTextures: () => [packed, occlusion],
                },
            };

            const { gltf } = await exportWithGraphAsync(options);

            const exported = (gltf.materials as IMaterial[])[0];
            expect(gltf.textures).toHaveLength(1);
            expect(exported.pbrMetallicRoughness!.metallicRoughnessTexture!.index).toBe(0);
            expect(exported.occlusionTexture!.index).toBe(0);
            expect(resolved).toEqual([0, 0]);
        });

        // Textures created with an engine have no uniqueId, by which the exporter otherwise keeps their texture info.
        it("exports each texture created with an engine as its own texture, and resolves a graph reference to it", async () => {
            const base = createEngineMap("base");
            const normal = createEngineMap("normal");
            const normalBytes = twoPixelRgbaPng.slice();
            normalBytes[normalBytes.length - 1] ^= 0xff;
            normal.getInternalTexture()!._buffer = normalBytes;
            material.baseColorTexture = base;
            material.geometryNormalTexture = normal;
            const resolved: (number | undefined)[] = [];
            const options: IExportOptions = {
                exportWithoutWaitingForScene: true,
                khrInteractivity: {
                    required: false,
                    additionalExtensionsUsed: [],
                    additionalExtensionsRequired: [],
                    build: (context) => {
                        resolved.push(context.getRootIndex!("textures", base), context.getRootIndex!("textures", normal));
                        return { graphs: [{}] };
                    },
                    getReferencedMaterials: () => [material],
                    getReferencedTextures: () => [base, normal],
                },
            };

            const { gltf, imageBytes } = await exportWithGraphAsync(options);

            const exported = (gltf.materials as IMaterial[])[0];
            const baseIndex = exported.pbrMetallicRoughness!.baseColorTexture!.index;
            const normalIndex = exported.normalTexture!.index;
            expect(normalIndex).not.toBe(baseIndex);
            expect(imageBytes[gltfTextures(gltf)[normalIndex].source]).toEqual(normalBytes);
            expect(resolved).toEqual([baseIndex, normalIndex]);
        });

        // An OpenPBR material whose metallic-roughness map is exported as it is, with an occlusion map of its own that has
        // another image and the same sampler: the metallic-roughness map does not hold that occlusion.
        it("exports the occlusion map of an OpenPBR material whose metallic-roughness map is exported as it is", async () => {
            const metallicRoughness = createMap("metallicRoughness");
            const occlusion = createMap("occlusion");
            const occlusionBytes = twoPixelRgbaPng.slice();
            // A byte of the CRC of the last chunk, which nothing here decodes.
            occlusionBytes[occlusionBytes.length - 1] ^= 0xff;
            occlusion.getInternalTexture()!._buffer = occlusionBytes;
            material.baseMetalnessTexture = metallicRoughness;
            material.specularRoughnessTexture = metallicRoughness;
            material._useMetallicFromMetallicTextureBlue = true;
            material._useRoughnessFromMetallicTextureGreen = true;
            material.ambientOcclusionTexture = occlusion;
            const resolved: (number | undefined)[] = [];
            const options: IExportOptions = {
                exportWithoutWaitingForScene: true,
                khrInteractivity: {
                    required: false,
                    additionalExtensionsUsed: [],
                    additionalExtensionsRequired: [],
                    build: (context) => {
                        resolved.push(context.getRootIndex!("textures", metallicRoughness), context.getRootIndex!("textures", occlusion));
                        return { graphs: [{}] };
                    },
                    getReferencedMaterials: () => [material],
                    getReferencedTextures: () => [metallicRoughness, occlusion],
                },
            };

            const { gltf, imageBytes } = await exportWithGraphAsync(options);

            const exported = (gltf.materials as IMaterial[])[0];
            const metallicRoughnessIndex = exported.pbrMetallicRoughness!.metallicRoughnessTexture!.index;
            const occlusionIndex = exported.occlusionTexture!.index;
            expect(occlusionIndex).not.toBe(metallicRoughnessIndex);
            expect(imageBytes[gltfTextures(gltf)[occlusionIndex].source]).toEqual(occlusionBytes);
            expect(imageBytes[gltfTextures(gltf)[metallicRoughnessIndex].source]).toEqual(twoPixelRgbaPng);
            expect(resolved).toEqual([metallicRoughnessIndex, occlusionIndex]);
        });

        it("fails the export, rather than leave it pending, when the occlusion map of an OpenPBR material fails to export", async () => {
            const metallicRoughness = createMap("metallicRoughness");
            material.baseMetalnessTexture = metallicRoughness;
            material.specularRoughnessTexture = metallicRoughness;
            material._useMetallicFromMetallicTextureBlue = true;
            material._useRoughnessFromMetallicTextureGreen = true;
            const occlusion = createMap("occlusion");
            material.ambientOcclusionTexture = occlusion;
            GLTFExporter.RegisterExtension("test_failing_texture_hook", () => ({
                name: "test_failing_texture_hook",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                postExportTexture: (_context, _info, texture) => {
                    if (texture === occlusion) {
                        throw new Error("Forced occlusion failure");
                    }
                },
            }));

            try {
                const exported = GLTF2Export.GLTFAsync(testScene.scene, "test", { exportWithoutWaitingForScene: true }).then(
                    () => "resolved",
                    (e: unknown) => String(e)
                );
                const pending = new Promise((resolve) => setTimeout(() => resolve("pending"), 2000));

                expect(await Promise.race([exported, pending])).toContain("Forced occlusion failure");
            } finally {
                GLTFExporter.UnregisterExtension("test_failing_texture_hook");
            }
        });

        it("leaves out with a warning an occlusion map that needs a readback, and still exports the material, when its metallic-roughness map is exported as it is", async () => {
            const metallicRoughness = createMap("metallicRoughness");
            material.baseMetalnessTexture = metallicRoughness;
            material.specularRoughnessTexture = metallicRoughness;
            material._useMetallicFromMetallicTextureBlue = true;
            material._useRoughnessFromMetallicTextureGreen = true;
            // An image type glTF cannot store, so the exporter would read the map back, which a NullEngine cannot do.
            material.ambientOcclusionTexture = createMap("occlusion", "image/gif");

            const { gltf, imageBytes } = await exportGltfAsync();

            const exported = (gltf.materials as IMaterial[])[0];
            expect(exported.occlusionTexture).toBeUndefined();
            expect(imageBytes[gltfTextures(gltf)[exported.pbrMetallicRoughness!.metallicRoughnessTexture!.index].source]).toEqual(twoPixelRgbaPng);
            expect(imageBytes).toHaveLength(1);
            expect(specular(gltf)).toEqual({ specularFactor: 0.5, extensions: edgeColor });
            expect(warnings).toContain(
                "material: the occlusion texture occlusion has no image data the export can write as it is, and a NullEngine cannot read a texture back, so it is not exported."
            );
        });

        it("exports for occlusion the metallic-roughness map it already wrote when an extension gives that map another image", async () => {
            const packed = createMap("packed");
            material.baseMetalnessTexture = packed;
            material.specularRoughnessTexture = packed;
            material._useMetallicFromMetallicTextureBlue = true;
            material._useRoughnessFromMetallicTextureGreen = true;
            material.ambientOcclusionTexture = packed;
            GLTFExporter.RegisterExtension("test_replacing_texture_hook", () => ({
                name: "test_replacing_texture_hook",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                postExportTexture: (_context, _info, texture) => {
                    if (texture === packed && packed.url === "packed.png") {
                        // An image with no bytes the export can write as they are, so it would have to be read back.
                        packed.updateURL("packed.gif");
                    }
                },
            }));

            try {
                const { gltf, imageBytes } = await exportGltfAsync();

                const exported = (gltf.materials as IMaterial[])[0];
                expect(packed.url).toBe("packed.gif");
                expect(exported.occlusionTexture?.index).toBe(exported.pbrMetallicRoughness!.metallicRoughnessTexture!.index);
                expect(imageBytes).toEqual([twoPixelRgbaPng]);
            } finally {
                GLTFExporter.UnregisterExtension("test_replacing_texture_hook");
            }
        });

        it("exports one glTF texture for a WEBP metallic-roughness map that holds occlusion", async () => {
            const packed = createMap("packed", "image/webp");
            const occlusion = packed.clone();
            material.baseMetalnessTexture = packed;
            material.specularRoughnessTexture = packed;
            material._useMetallicFromMetallicTextureBlue = true;
            material._useRoughnessFromMetallicTextureGreen = true;
            material.ambientOcclusionTexture = occlusion;
            material._useAmbientOcclusionFromMetallicTextureRed = true;

            const { gltf } = await exportGltfAsync();

            // One glTF texture, whose image EXT_texture_webp references.
            expect(gltf.textures).toHaveLength(1);
            expect((gltf.textures as { extensions?: object }[])[0].extensions).toEqual({ EXT_texture_webp: { source: 0 } });
            const exported = (gltf.materials as IMaterial[])[0];
            expect(exported.pbrMetallicRoughness!.metallicRoughnessTexture!.index).toBe(0);
            expect(exported.occlusionTexture!.index).toBe(0);
        });

        // Internal textures of one image source flipped as they load, which a NullEngine writes from the bytes they keep:
        // a texture created with an engine has no scene to tell the engine, which the check must not need.
        it("writes the bytes of one image source for a texture created with an engine and one created with a scene", async () => {
            const bytes = twoPixelRgbaPng.slice();
            const engineMap = new Texture("shared.png", testScene.scene.getEngine(), { buffer: bytes, mimeType: "image/png", invertY: true });
            const sceneMap = new Texture("other.png", testScene.scene, { buffer: bytes, mimeType: "image/png", invertY: true });
            for (const map of [engineMap, sceneMap]) {
                map.getInternalTexture()!._buffer = bytes;
                map.getInternalTexture()!.url = "shared.png";
                expect(map.getInternalTexture()!.invertY).toBe(true);
            }
            const exporter = new GLTFExporter(testScene.scene);
            try {
                const signal = new AbortController().signal;
                expect(await exporter._materialExporter._canWriteImageWithoutReadbackAsync(engineMap, signal)).toBe(true);
                expect(await exporter._materialExporter._canWriteImageWithoutReadbackAsync(sceneMap, signal)).toBe(true);
            } finally {
                exporter.dispose();
            }
        });

        it("exports a map for the graph once its image can be written after it was left out of the graph", async () => {
            const map = createTrilinearMap("map");
            const exporter = new GLTFExporter(testScene.scene);
            try {
                const materialExporter = exporter._materialExporter;
                // As when an earlier material found no image to write for the map.
                materialExporter._leaveTextureOutOfGraph(map);
                expect(materialExporter._getTextureInfoForGraph(map)).toBeNull();

                expect(await materialExporter._exportTextureForGraphAsync(map, Texture.BILINEAR_SAMPLINGMODE, testScene.scene)).toBeUndefined();

                expect(materialExporter._getTextureInfoForGraph(map)).toEqual({ index: 0 });
                expect(exporter._images).toHaveLength(1);
            } finally {
                exporter.dispose();
            }
        });

        it("writes the image bytes a map has when it is exported to a GLB, even if they change before the binary is written", async () => {
            const map = createMap("map");
            const buffer = twoPixelRgbaPng.slice().buffer;
            map.getInternalTexture()!._buffer = buffer;
            material.baseColorTexture = map;
            GLTFExporter.RegisterExtension("test_buffer_change", () => ({
                name: "test_buffer_change",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                preGenerateBinaryAsync: async () => {
                    new Uint8Array(buffer).fill(0);
                },
            }));
            let glb: DataView;
            try {
                const data = await GLTF2Export.GLBAsync(testScene.scene, "test", { exportWithoutWaitingForScene: true });
                glb = new DataView(await GetBlobFile(data.files["test.glb"]).arrayBuffer());
            } finally {
                GLTFExporter.UnregisterExtension("test_buffer_change");
            }

            const jsonLength = glb.getUint32(12, true);
            const gltf = ParseGltfJson(new TextDecoder().decode(new Uint8Array(glb.buffer, 20, jsonLength)));
            const bufferView = (gltf.bufferViews as { byteOffset?: number; byteLength: number }[])[(gltf.images as { bufferView: number }[])[0].bufferView];
            // The binary chunk follows the JSON chunk and its 8 byte header.
            expect(new Uint8Array(glb.buffer, 20 + jsonLength + 8 + (bufferView.byteOffset ?? 0), bufferView.byteLength)).toEqual(twoPixelRgbaPng);
        });

        // Textures created with an engine rather than a scene, which have no uniqueId.
        const createEngineMap = (name: string) => {
            const map = new Texture(`${name}.png`, testScene.scene.getEngine(), { buffer: twoPixelRgbaPng, mimeType: "image/png", invertY: false });
            map.getInternalTexture()!._buffer = twoPixelRgbaPng;
            map.name = name;
            return map;
        };

        // A weight map created with an engine whose image fails to be written for the graph, or which has no image bytes
        // a NullEngine can write, next to a base color map created with an engine, which the graph must not resolve it to.
        for (const failure of ["image fails", "no image bytes"] as const) {
            it(`leaves a map out of the graph, which resolves it to nothing, and still exports the material, when its image cannot be exported (${failure})`, async () => {
                const base = createEngineMap("base");
                material.baseColorTexture = base;
                let weight: Texture;
                if (failure === "image fails") {
                    weight = createEngineMap("weight");
                    const exportImageAsync = (GLTFMaterialExporter.prototype as unknown as Record<string, (...args: unknown[]) => Promise<number>>)._exportTextureImageAsync;
                    vi.spyOn(GLTFMaterialExporter.prototype as unknown as Record<string, (...args: unknown[]) => Promise<number>>, "_exportTextureImageAsync").mockImplementation(
                        async function (this: unknown, texture: unknown, preserveChannels: unknown, ...rest: unknown[]) {
                            if (preserveChannels) {
                                throw new Error("Forced readback failure");
                            }
                            return await exportImageAsync.call(this, texture, preserveChannels, ...rest);
                        }
                    );
                } else {
                    weight = RawTexture.CreateRGBATexture(new Uint8Array([255, 0, 0, 64, 0, 255, 0, 192]), 2, 1, testScene.scene.getEngine()) as unknown as Texture;
                    weight.name = "weight";
                }
                expect(weight.uniqueId).toBeUndefined();
                material.specularWeightTexture = weight;
                const resolved: (number | undefined)[] = [];

                const { gltf } = await exportWithGraphAsync(graphResolving(weight, [base, weight], resolved));

                expect(resolved).toEqual([undefined, undefined, undefined]);
                // Only the base color map is exported, with no sampler left behind by the weight map.
                expect(gltf.textures).toHaveLength(1);
                expect(gltf.samplers).toHaveLength(1);
                expect(specular(gltf)).toEqual({ specularFactor: 0.5, extensions: edgeColor });
                // The exporter also warns that the base color map has no scene.
                expect(warnings.filter((warning) => String(warning).startsWith("KHR_materials_specular"))).toEqual([
                    leftOut("weight", "weight", red),
                    failure === "image fails"
                        ? "KHR_materials_specular: the specular weight texture weight of material, which KHR_interactivity may reference, is not exported for the graph, as its image could not be exported: Forced readback failure"
                        : "KHR_materials_specular: the specular weight texture weight of material, which KHR_interactivity may reference, has no image data the export can write as it is, and a NullEngine cannot read a texture back, so it is not exported for the graph.",
                ]);
            });
        }

        it("fails the export when an extension fails on a map exported for the graph", async () => {
            const weight = createTrilinearMap("weight");
            material.specularWeightTexture = weight;
            GLTFExporter.RegisterExtension("test_failing_texture_hook", () => ({
                name: "test_failing_texture_hook",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                postExportTexture: (_context, _info, texture) => {
                    if (texture === weight) {
                        throw new Error("Forced texture hook failure");
                    }
                },
            }));
            try {
                await expect(exportWithGraphAsync(graphResolving(weight, [weight], []))).rejects.toThrow("Forced texture hook failure");
            } finally {
                GLTFExporter.UnregisterExtension("test_failing_texture_hook");
            }
        });

        it("keeps the internal texture of a map created with an engine when the scene it is read back in is disposed meanwhile", async () => {
            const map = createEngineMap("map");
            const internalTexture = map.getInternalTexture()!;
            // Read as a texture read back by rendering it, as a compressed one, which needs the given scene.
            vi.spyOn(GLTFMaterialExporter.prototype as unknown as Record<string, () => boolean>, "_mustRenderToRead").mockReturnValue(true);
            const references = internalTexture._references;
            const readbackScene = new Scene(testScene.scene.getEngine());
            vi.spyOn(BaseTexture.prototype, "readPixels").mockImplementation(function (this: BaseTexture, ...args: unknown[]) {
                expect(this).not.toBe(map);
                readbackScene.dispose();
                return Promise.resolve(new Uint8Array((args[7] as number) * (args[8] as number) * 4));
            });
            const exporter = new GLTFExporter(testScene.scene);
            try {
                const readTextureAsync = (exporter._materialExporter as unknown as Record<string, (...args: unknown[]) => Promise<Uint8Array>>)._readTextureAsync;
                await readTextureAsync.call(exporter._materialExporter, map, false, readbackScene);
            } finally {
                exporter.dispose();
            }

            expect(internalTexture._references).toBe(references);
            expect(map.getInternalTexture()).toBe(internalTexture);
        });

        it("reads a map created with an engine that is not compressed back for a graph through the map itself", async () => {
            // An image type glTF cannot store, so the exporter reads the map back.
            const weight = new Texture("weight.gif", testScene.scene.getEngine(), { buffer: twoPixelRgbaPng, mimeType: "image/gif", invertY: false });
            weight.getInternalTexture()!._buffer = twoPixelRgbaPng;
            weight.name = "weight";
            material.specularWeightTexture = weight;
            // Past the check that leaves out a map a NullEngine would have to read back.
            vi.spyOn(GLTFMaterialExporter.prototype, "_canWriteImageWithoutReadbackAsync").mockResolvedValue(true);
            const readers: BaseTexture[] = [];
            vi.spyOn(BaseTexture.prototype, "readPixels").mockImplementation(function (this: BaseTexture) {
                readers.push(this);
                return Promise.reject(new Error("Forced readback failure"));
            });

            await exportWithGraphAsync(graphResolving(weight, [weight], []));

            expect(readers).toEqual([weight]);
        });

        it("settles the export when a compressed map created with an engine is disposed as its read back for a graph begins", async () => {
            // A map with no image bytes, so the exporter reads it back.
            const weight = RawTexture.CreateRGBATexture(new Uint8Array([255, 0, 0, 64, 0, 255, 0, 192]), 2, 1, testScene.scene.getEngine()) as unknown as Texture;
            weight.name = "weight";
            // Loaded, and compressed, so the map is read back by rendering it in the scene of the material.
            weight.getInternalTexture()!.isReady = true;
            weight.getInternalTexture()!.format = Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5;
            material.specularWeightTexture = weight;
            // Past the check that leaves out a map a NullEngine would have to read back.
            vi.spyOn(GLTFMaterialExporter.prototype, "_canWriteImageWithoutReadbackAsync").mockResolvedValue(true);
            const prototype = GLTFMaterialExporter.prototype as unknown as Record<string, (...args: unknown[]) => Promise<Uint8Array>>;
            const readTextureAsync = prototype._readTextureAsync;
            vi.spyOn(prototype, "_readTextureAsync").mockImplementation(function (this: unknown, texture: unknown, ...rest: unknown[]) {
                // Disposed once the read has begun, before it resumes.
                if (texture === weight) {
                    queueMicrotask(() => weight.dispose());
                }
                return readTextureAsync.call(this, texture, ...rest);
            });

            const exported = exportWithGraphAsync(graphResolving(weight, [weight], [])).then(
                () => "settled",
                () => "settled"
            );
            const pending = new Promise((resolve) => setTimeout(() => resolve("pending"), 2000));

            expect(await Promise.race([exported, pending])).toBe("settled");
        });

        it("writes the image it checked when the map is given an image of another type while the check loads it", async () => {
            const url = "https://example.invalid/color.png";
            const { isRequested, release } = holdRequest(url);
            const color = new Texture(url, testScene.scene, { mimeType: "image/png" });
            color.name = "color";
            material.specularColorTexture = color;

            const exported = exportGltfAsync();
            await isRequested;
            const jpeg = new Texture("https://example.invalid/other.jpg", testScene.scene, { mimeType: "image/jpeg" });
            expect(color.replaceImage(jpeg)).toBe(true);
            expect(color.mimeType).toBe("image/jpeg");
            release();
            const { gltf, imageBytes } = await exported;

            expect(specular(gltf)).toEqual({ specularFactor: 0.5, specularColorTexture: { index: 0 }, extensions: edgeColor });
            expect(imageBytes).toEqual([twoPixelRgbaPng]);
            expect(warnings).toEqual([]);
        });

        it("exports for a graph a map that needs a bake whose loading is delayed", async () => {
            const url = "https://example.invalid/weight.png";
            holdRequest("https://example.invalid/unused.png");
            testScene.scene.useDelayedTextureLoading = true;
            const weight = new Texture(url, testScene.scene);
            weight.name = "weight";
            expect(weight.getInternalTexture()).toBeNull();
            material.specularWeightTexture = weight;
            const resolved: (number | undefined)[] = [];

            const { imageBytes } = await exportWithGraphAsync(graphResolving(weight, [weight], resolved));

            expect(resolved[0]).toBeDefined();
            expect(imageBytes[resolved[1]!]).toEqual(twoPixelRgbaPng);
            expect(warnings).toEqual([leftOut("weight", "weight", red)]);
        });

        it("loads the image of a map two materials share and a graph references only once", async () => {
            const url = "https://example.invalid/weight.png";
            const loadBytesAsync = async () => twoPixelRgbaPng.slice().buffer;
            const load = vi.spyOn(Tools, "LoadFileAsync").mockImplementation(loadBytesAsync as unknown as typeof Tools.LoadFileAsync);
            const weight = new Texture(url, testScene.scene);
            weight.name = "weight";
            material.specularWeightTexture = weight;
            const other = new OpenPBRMaterial("other", testScene.scene);
            other.specularWeightTexture = weight;
            CreateBox("other", {}, testScene.scene).material = other;
            const resolved: (number | undefined)[] = [];

            const exporter = new GLTFExporter(testScene.scene, graphResolving(weight, [weight], resolved));
            try {
                await exporter.generateGLTFAsync("test");

                expect(resolved[0]).toBeDefined();
                expect(load.mock.calls.filter(([loaded]) => loaded === url)).toHaveLength(1);
                expect(exporter._images).toHaveLength(1);
                const lookups = (exporter._materialExporter as unknown as { _cachedImageLookups: Map<string, unknown> })._cachedImageLookups;
                expect(lookups.size).toBe(0);
            } finally {
                exporter.dispose();
            }
        });

        it("exports for a graph a linear color map left out of the material when its gamma space changes during the export", async () => {
            const color = createMap("color");
            color.gammaSpace = false;
            material.specularColorTexture = color;
            const url = "https://example.invalid/weight.png";
            const { isRequested, release } = holdRequest(url);
            const weight = new Texture(url, testScene.scene);
            weight.name = "weight";
            material._setSpecularWeightTextureFromAlpha(weight);
            const resolved: (number | undefined)[] = [];

            const exported = exportWithGraphAsync(graphResolving(color, [color], resolved));
            // The color map was left out as linear; the export now waits for the image bytes of the weight map.
            await isRequested;
            color.gammaSpace = true;
            release();
            const { imageBytes } = await exported;

            expect(resolved[0]).toBeDefined();
            expect(imageBytes[resolved[1]!]).toEqual(twoPixelRgbaPng);
            expect(warnings).toEqual([leftOut("color", "color", linear)]);
        });

        it("resolves a graph reference to a texture without a scene to that texture, not to another one exported for the graph", async () => {
            const base = createEngineMap("base");
            const weight = createEngineMap("weight");
            expect(base.uniqueId).toBeUndefined();
            material.baseColorTexture = base;
            material.specularWeightTexture = weight;
            const resolved: (number | undefined)[] = [];

            const { gltf } = await exportWithGraphAsync(graphResolving(base, [base, weight], resolved));

            // The weight map is exported for the graph, but the graph resolves the base color map to its own texture.
            expect(gltf.textures).toHaveLength(2);
            expect(resolved[0]).toBe(baseColorTextureIndex(gltf));
        });

        it("resolves a graph reference to the texture a material uses when its image is written as WEBP with the same sampler", async () => {
            const map = createMap("map", "image/webp");
            map.updateSamplingMode(Texture.BILINEAR_SAMPLINGMODE);
            material.baseColorTexture = map;
            material.specularWeightTexture = map;
            const resolved: (number | undefined)[] = [];

            const { gltf } = await exportWithGraphAsync(graphResolving(map, [map], resolved));

            // One glTF texture, whose image EXT_texture_webp references, which the graph resolves too.
            expect(gltf.textures).toEqual([{ sampler: 0, extensions: { EXT_texture_webp: { source: 0 } } }]);
            expect(resolved).toEqual([0, 0, 0]);
            expect(baseColorTextureIndex(gltf)).toBe(0);
        });

        it("lets an extension look up the texture info it is told a texture was exported with, for a material and for a graph", async () => {
            const base = createMap("base");
            const weight = createMap("weight");
            material.baseColorTexture = base;
            material.specularWeightTexture = weight;
            // The texture info each export reports, and the one the exporter gives for the texture from inside the hook:
            // the material's for the base color map, and the graph's for the weight map, which only the graph exports.
            const reported: { texture: string; info: object; lookedUp: object | null }[] = [];
            GLTFExporter.RegisterExtension("test_texture_lookup", (exporter) => ({
                name: "test_texture_lookup",
                enabled: true,
                required: false,
                wasUsed: false,
                dispose: () => {},
                postExportTexture: (_context, info, texture) => {
                    const lookedUp = texture === base ? exporter._materialExporter.getTextureInfo(texture) : exporter._materialExporter._getTextureInfoForGraph(texture);
                    reported.push({ texture: texture.name, info, lookedUp });
                },
            }));
            try {
                await exportWithGraphAsync(graphResolving(weight, [weight], []));
            } finally {
                GLTFExporter.UnregisterExtension("test_texture_lookup");
            }

            expect(reported.map(({ texture }) => texture).sort()).toEqual(["base", "weight"]);
            for (const { texture, info, lookedUp } of reported) {
                expect(lookedUp, texture).toBe(info);
            }
        });
    });
});
