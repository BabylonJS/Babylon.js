import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Texture } from "core/Materials/Textures/texture";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { Matrix, Quaternion, Vector3 } from "core/Maths/math.vector";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import "core/Meshes/instancedMesh";
import { TransformNode } from "core/Meshes/transformNode";
import { DumpTools } from "core/Misc/dumpTools";
import { Tools } from "core/Misc/tools";
import { Scene } from "core/scene";

import { USDZExportAsync } from "serializers/USDZ/usdzExporter";

// Minimal 1x1 red PNG - lets us assert exact bytes round-trip into the archive
// without needing any real image decoding at test time.
const OnePixelRedPng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00,
    0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0x99, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x00, 0x03, 0x00, 0x01, 0x5b, 0x82, 0x5c, 0x17, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/**
 * The USDZ exporter expects `fflate` to be available on the global scope — in
 * the browser it is loaded lazily via Tools.LoadScriptAsync. In Node.js there
 * is no script loader, so we install a minimal stub that is enough for
 * USDZExportAsync to finish and lets us observe the archive contents.
 */
function installFflateStub(): { capturedFiles: { value: { [key: string]: Uint8Array } | null } } {
    const state = { value: null as { [key: string]: Uint8Array } | null };
    (globalThis as any).fflate = {
        strToU8: (s: string) => new TextEncoder().encode(s),
        zipSync: (files: { [key: string]: Uint8Array }) => {
            state.value = files;
            return new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
        },
    };
    return { capturedFiles: state };
}

describe("USDZ Exporter - NullEngine / Node.js environment", () => {
    let engine: NullEngine;
    let scene: Scene;
    let captured: { value: { [key: string]: Uint8Array } | null };
    let dumpSpy: ReturnType<typeof vi.spyOn>;
    let loadScriptSpy: ReturnType<typeof vi.spyOn>;
    let previousFflate: unknown;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);

        previousFflate = (globalThis as any).fflate;
        ({ capturedFiles: captured } = installFflateStub());

        // If the exporter ever tries to network-load the fflate script we want
        // the test to fail loudly rather than hit unpkg.
        loadScriptSpy = vi.spyOn(Tools, "LoadScriptAsync").mockImplementation(async () => {
            throw new Error("Tools.LoadScriptAsync must not be called when fflate is already on globalThis.");
        });

        // The whole point of the new GetCachedImageAsync path is to avoid the
        // DumpTools route, which requires a WebGL / canvas context and is the
        // exact failure mode reported on the Babylon.js forum.
        dumpSpy = vi.spyOn(DumpTools, "DumpDataAsync").mockImplementation(async () => {
            throw new Error("DumpTools.DumpDataAsync must not be invoked when a cached image is available.");
        });
    });

    afterEach(() => {
        dumpSpy.mockRestore();
        loadScriptSpy.mockRestore();
        (globalThis as any).fflate = previousFflate;
        scene.dispose();
        engine.dispose();
    });

    function buildTexturedBox(): { texture: Texture } {
        const box = CreateBox("box", { size: 1 }, scene);
        const material = new PBRMaterial("mat", scene);
        const texture = new Texture("red.png", scene);
        material.albedoTexture = texture;
        box.material = material;
        return { texture };
    }

    // After the exporter's 64-byte-alignment pass, a file entry is either a
    // raw Uint8Array or the tuple `[Uint8Array, { extra: ... }]` that fflate
    // expects. Unwrap both shapes so we can assert on the actual bytes.
    function unwrapFileBytes(entry: unknown): Uint8Array {
        if (Array.isArray(entry)) {
            return entry[0] as Uint8Array;
        }
        return entry as Uint8Array;
    }

    it("exports a textured PBR mesh using a cached Uint8Array (ArrayBufferView) on the internal texture", async () => {
        const { texture } = buildTexturedBox();

        const internal = texture.getInternalTexture()!;
        // NullEngine marks createTexture output as InternalTextureSource.Url, which
        // is what GetCachedImageAsync requires before reading the cached buffer.
        expect(internal.source).toBe(InternalTextureSource.Url);
        internal.invertY = false;
        internal._buffer = OnePixelRedPng;
        (texture as any)._mimeType = "image/png";

        const result = await USDZExportAsync(scene, {});
        expect(result).toBeInstanceOf(Uint8Array);

        const pngEntries = Object.keys(captured.value!).filter((k) => k.startsWith("textures/Texture_") && k.endsWith(".png"));
        expect(pngEntries).toHaveLength(1);

        // Bytes land in the archive verbatim — no GPU round-trip, no re-encoding.
        const exported = unwrapFileBytes(captured.value![pngEntries[0]]);
        expect(exported).toBeInstanceOf(Uint8Array);
        expect(Array.from(exported)).toEqual(Array.from(OnePixelRedPng));

        expect(dumpSpy).not.toHaveBeenCalled();
    });

    it("accepts a Blob cached on the internal texture buffer", async () => {
        const { texture } = buildTexturedBox();

        const internal = texture.getInternalTexture()!;
        internal.invertY = false;
        internal._buffer = new Blob([OnePixelRedPng], { type: "image/png" });

        await USDZExportAsync(scene, {});

        const pngEntries = Object.keys(captured.value!).filter((k) => k.startsWith("textures/Texture_") && k.endsWith(".png"));
        expect(pngEntries).toHaveLength(1);
        expect(unwrapFileBytes(captured.value![pngEntries[0]]).byteLength).toBe(OnePixelRedPng.byteLength);
        expect(dumpSpy).not.toHaveBeenCalled();
    });

    it("falls back to Tools.LoadFileAsync(url) when no buffer is cached, still avoiding DumpTools", async () => {
        const loadFileSpy = vi.spyOn(Tools, "LoadFileAsync").mockImplementation(async () => OnePixelRedPng.buffer.slice(0) as ArrayBuffer);

        try {
            const { texture } = buildTexturedBox();
            const internal = texture.getInternalTexture()!;
            internal.invertY = false;
            internal._buffer = null;
            internal.url = "/assets/red.png";

            await USDZExportAsync(scene, {});

            expect(loadFileSpy).toHaveBeenCalledWith("/assets/red.png");
            expect(dumpSpy).not.toHaveBeenCalled();

            const pngEntries = Object.keys(captured.value!).filter((k) => k.startsWith("textures/Texture_") && k.endsWith(".png"));
            expect(pngEntries).toHaveLength(1);
            expect(unwrapFileBytes(captured.value![pngEntries[0]]).byteLength).toBe(OnePixelRedPng.byteLength);
        } finally {
            loadFileSpy.mockRestore();
        }
    });

    it.each([0.5, 0])("exports normal map shader with scale and bias for [-1, 1] decoding and raw color space (level = %s)", async (level) => {
        const box = CreateBox("box", { size: 1 }, scene);
        const material = new PBRMaterial("mat", scene);
        const normalTex = new Texture("normal.png", scene);
        normalTex.level = level;
        const internal = normalTex.getInternalTexture()!;
        internal.invertY = false;
        internal._buffer = OnePixelRedPng;
        (normalTex as any)._mimeType = "image/png";
        material.bumpTexture = normalTex;
        box.material = material;

        await USDZExportAsync(scene, {});
        const usda = new TextDecoder().decode(unwrapFileBytes(captured.value!["model.usda"]));
        const xyScale = 2 * level;
        const xyBias = -level === 0 ? 0 : -level;

        expect(usda).toContain("Texture_" + normalTex.uniqueId + "_normal");
        expect(usda).toContain(`float4 inputs:scale = (${xyScale}, ${xyScale}, 2, 1)`);
        expect(usda).toContain(`float4 inputs:bias = (${xyBias}, ${xyBias}, -1, 0)`);
        expect(usda).toContain('token inputs:sourceColorSpace = "raw"');
    });

    it("does not emit duplicate inputs:opacity when diffuse texture uses alpha blending", async () => {
        const box = CreateBox("box", { size: 1 }, scene);
        const material = new PBRMaterial("mat", scene);
        const texture = new Texture("albedo.png", scene);
        const internal = texture.getInternalTexture()!;
        internal.invertY = false;
        internal._buffer = OnePixelRedPng;
        (texture as any)._mimeType = "image/png";
        material.albedoTexture = texture;
        material.alpha = 0.7;
        material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
        box.material = material;

        await USDZExportAsync(scene, {});
        const usda = new TextDecoder().decode(unwrapFileBytes(captured.value!["model.usda"]));
        const opacityMatches = usda.match(/inputs:opacity\b/g) || [];
        expect(opacityMatches).toHaveLength(1);
        expect(usda).toContain("float inputs:opacity.connect");
        expect(usda).toContain("float4 inputs:scale = (1, 1, 1, 0.7)");
    });

    it("does not emit duplicate inputs:opacity and emits opacityThreshold when diffuse texture uses alpha testing", async () => {
        const box = CreateBox("box", { size: 1 }, scene);
        const material = new PBRMaterial("mat", scene);
        const texture = new Texture("albedo.png", scene);
        const internal = texture.getInternalTexture()!;
        internal.invertY = false;
        internal._buffer = OnePixelRedPng;
        (texture as any)._mimeType = "image/png";
        material.albedoTexture = texture;
        material.alphaCutOff = 0.4;
        material.alpha = 0.8;
        material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
        box.material = material;

        await USDZExportAsync(scene, {});
        const usda = new TextDecoder().decode(unwrapFileBytes(captured.value!["model.usda"]));
        const opacityMatches = usda.match(/inputs:opacity\b/g) || [];
        expect(opacityMatches).toHaveLength(1);
        expect(usda).toContain("float inputs:opacity.connect");
        expect(usda).toContain("float inputs:opacityThreshold = 0.4");
        expect(usda).toContain("float4 inputs:scale = (1, 1, 1, 0.8)");
    });

    it.each([null, Material.MATERIAL_ALPHATEST])("connects inputs:opacity only to the opacity texture when a diffuse texture is set too (transparencyMode = %s)", async (mode) => {
        const box = CreateBox("box", { size: 1 }, scene);
        const material = new StandardMaterial("mat", scene);
        const diffuseTexture = new Texture("diffuse.png", scene);
        const opacityTexture = new Texture("opacity.png", scene);
        for (const texture of [diffuseTexture, opacityTexture]) {
            const internal = texture.getInternalTexture()!;
            internal.invertY = false;
            internal._buffer = OnePixelRedPng;
        }
        material.diffuseTexture = diffuseTexture;
        material.opacityTexture = opacityTexture;
        material.transparencyMode = mode;
        box.material = material;

        await USDZExportAsync(scene, {});
        const usda = new TextDecoder().decode(unwrapFileBytes(captured.value!["model.usda"]));
        expect(usda.match(/inputs:opacity\b.*/g)).toEqual([expect.stringContaining(`Texture_${opacityTexture.uniqueId}_opacity.outputs:r`)]);
        expect(usda.match(/inputs:opacityThreshold\b/g)).toHaveLength(1);
    });

    it("emits scalar inputs:opacity when material is semi-transparent without texture alpha", async () => {
        const box = CreateBox("box", { size: 1 }, scene);
        const material = new PBRMaterial("mat", scene);
        material.alpha = 0.6;
        box.material = material;

        await USDZExportAsync(scene, {});
        const usda = new TextDecoder().decode(unwrapFileBytes(captured.value!["model.usda"]));
        expect(usda).toContain("float inputs:opacity = 0.6");
    });

    describe("handedness", () => {
        function parseVectors(text: string): number[][] {
            return Array.from(text.matchAll(/\(([^()]+)\)/g), (match) => match[1].split(",").map(Number));
        }

        function readFile(name: string): string {
            return new TextDecoder().decode(unwrapFileBytes(captured.value![name]));
        }

        /** Reads the points of a mesh and the volume it encloses back from the files, in the world space of USD. */
        async function exportMeshesAsync(meshes: AbstractMesh[]) {
            await USDZExportAsync(scene, {});
            const model = readFile("model.usda");
            return meshes.map((mesh) => {
                const [, file, transform] = model.match(new RegExp(`def Xform "Object_${mesh.uniqueId}"[^@]*@\\./([^@]+)@[^=]*=[^=]*xformOp:transform = \\( (.*) \\)\\n`))!;
                const matrix = Matrix.FromArray(parseVectors(transform).flat());
                const geometry = readFile(file);
                const points = parseVectors(geometry.match(/points = \[(.*)\]/)![1]).map((point) => Vector3.TransformCoordinates(Vector3.FromArray(point), matrix));
                const indices = geometry
                    .match(/faceVertexIndices = \[(.*)\]/)![1]
                    .split(",")
                    .map(Number);
                let volume = 0;
                for (let i = 0; i < indices.length; i += 3) {
                    volume += Vector3.Dot(points[indices[i]], Vector3.Cross(points[indices[i + 1]], points[indices[i + 2]])) / 6;
                }
                // The orientation is the one in the space of the mesh, a mirrored transform reverses it
                const sign = (geometry.includes('orientation = "rightHanded"') ? 1 : -1) * Math.sign(matrix.determinant());
                return { points, volume: volume * sign };
            });
        }

        function getScenePoints(mesh: AbstractMesh): Vector3[] {
            const positions = mesh.getVerticesData(VertexBuffer.PositionKind)!;
            const matrix = mesh.computeWorldMatrix(true);
            return Array.from({ length: positions.length / 3 }, (_, i) => Vector3.TransformCoordinates(Vector3.FromArray(positions, i * 3), matrix));
        }

        function expectSamePlace(points: Vector3[], mesh: AbstractMesh): void {
            // A left-handed scene is mirrored as a whole
            const sign = scene.useRightHandedSystem ? 1 : -1;
            const distances = getScenePoints(mesh).map(({ x, y, z }, i) => Vector3.Distance(new Vector3(x * sign, y, z), points[i]));
            expect(points).toHaveLength(distances.length);
            expect(Math.max(...distances)).toBeLessThan(1e-3);
        }

        function createMaterial(): StandardMaterial {
            return new StandardMaterial("material", scene);
        }

        it.each([false, true])("exports each mesh where it is relative to the others, useRightHandedSystem: %s", async (useRightHandedSystem) => {
            scene.useRightHandedSystem = useRightHandedSystem;
            const arm = CreateBox("arm", { width: 2 }, scene);
            arm.material = createMaterial();
            arm.position.set(3, 0, 1);
            arm.rotation.set(0.2, Math.PI / 6, 0);
            const hand = CreateBox("hand", { height: 0.5 }, scene);
            hand.material = arm.material;
            hand.parent = arm;
            hand.position.set(1, 0.5, 2);
            hand.rotation.z = 0.7;

            const [exportedArm, exportedHand] = await exportMeshesAsync([arm, hand]);

            expectSamePlace(exportedArm.points, arm);
            expect(exportedArm.volume).toBeCloseTo(2);
            expectSamePlace(exportedHand.points, hand);
            expect(exportedHand.volume).toBeCloseTo(0.5);
        });

        it("exports loaded meshes, their clones and their instances next to the ones created in a left-handed scene", async () => {
            // Like the glTF loader: right-handed vertices below a root that mirrors them
            const root = new TransformNode("__root__", scene);
            root.scaling.z = -1;
            root.rotationQuaternion = new Quaternion(0, 1, 0, 0);
            const loaded = CreateBox("loaded", { width: 3 }, scene);
            loaded.flipFaces();
            loaded.sideOrientation = Material.ClockWiseSideOrientation;
            loaded.material = createMaterial();
            loaded.parent = root;
            loaded.position.set(1, 2, 3);
            loaded.rotation.y = 0.4;
            const instance = loaded.createInstance("instance");
            instance.parent = root;
            instance.position.z = 9;
            const clone = loaded.clone("clone");
            clone.setParent(null);
            clone.position.x += 5;
            const created = CreateBox("created", { width: 3 }, scene);
            created.material = loaded.material;
            created.position.set(-4, 1, 0);
            created.rotation.x = 0.3;

            const meshes = [loaded, instance, clone, created];
            const exported = await exportMeshesAsync(meshes);

            meshes.forEach((mesh, i) => {
                expectSamePlace(exported[i].points, mesh);
                expect(exported[i].volume).toBeCloseTo(3);
            });
        });

        it.each([false, true])("exports the camera with the view it has, useRightHandedSystem: %s", async (useRightHandedSystem) => {
            scene.useRightHandedSystem = useRightHandedSystem;
            const camera = new FreeCamera("camera", new Vector3(1, 2, -10), scene);
            camera.setTarget(new Vector3(2, 0, 0));
            const box = CreateBox("box", {}, scene);
            box.material = createMaterial();
            box.position.set(4, 1, 1);

            await USDZExportAsync(scene, { exportCamera: true });

            const [boxMatrix, cameraMatrix] = Array.from(readFile("model.usda").matchAll(/xformOp:transform = \( (.*) \)\n/g), (match) =>
                Matrix.FromArray(parseVectors(match[1]).flat())
            );
            const position = Vector3.TransformCoordinates(boxMatrix.getTranslation(), cameraMatrix.clone().invert());
            const expected = Vector3.TransformCoordinates(box.position, camera.getViewMatrix());
            // A camera looks towards negative z in USD
            expect(position.x).toBeCloseTo(expected.x);
            expect(position.y).toBeCloseTo(expected.y);
            expect(position.z).toBeCloseTo(-Math.abs(expected.z));
            expect(position.z).toBeLessThan(-10);
        });
    });
});
