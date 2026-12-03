import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/standardMaterial";
import "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import "core/Materials/imageProcessingConfiguration";
import "core/Materials/shaderMaterial";
import { GaussianSplattingCompoundMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingCompoundMesh";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { Matrix } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const V3Scale = (255 / 204) ** 2;

const createSplat = (x: number, alpha: number): ArrayBuffer => {
    const data = new ArrayBuffer(32);
    const floats = new Float32Array(data);
    const bytes = new Uint8Array(data);
    floats[0] = x;
    floats[3] = floats[4] = floats[5] = 0.5;
    bytes[24] = bytes[25] = bytes[26] = 255;
    bytes[27] = alpha;
    bytes[28] = 0;
    bytes[29] = bytes[30] = bytes[31] = 128;
    return data;
};

describe("GaussianSplatting per-part opacity scale", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const createMesh = (name: string, x: number, alpha: number, opacityScale: number) => {
        const mesh = new GaussianSplattingMesh(name, null, scene);
        mesh.disableDepthSort = true;
        mesh.updateData(createSplat(x, alpha), undefined, undefined, undefined, 1);
        mesh.opacityScale = opacityScale;
        return mesh;
    };

    it("keeps v2 bytes untouched and the v3 scale per part in a mixed compound", () => {
        const plain = createMesh("plain", 0, 200, 1);
        const v3 = createMesh("v3", 1, 255, V3Scale);
        const compound = new GaussianSplattingCompoundMesh("compound", null, scene, true);
        compound.disableDepthSort = true;

        const proxies = compound.addParts([plain, v3], false);

        expect(compound.opacityScale).toBe(1);
        expect(compound.getPartOpacityScale(proxies[0].partIndex)).toBe(1);
        expect(compound.getPartOpacityScale(proxies[1].partIndex)).toBeCloseTo(V3Scale, 6);
        const retainedPlain = (compound as any)._createRetainedPartSource(proxies[0]);
        const retainedV3 = (compound as any)._createRetainedPartSource(proxies[1]);
        expect(retainedPlain._splatsData[27]).toBe(200);
        expect(retainedPlain.opacityScale).toBe(1);
        expect(retainedV3._splatsData[27]).toBe(255);
        expect(retainedV3.opacityScale).toBeCloseTo(V3Scale, 6);
    });

    it("preserves part scales when parts are removed and rebuilt", () => {
        const a = createMesh("a", 0, 200, 1);
        const b = createMesh("b", 1, 255, V3Scale);
        const c = createMesh("c", 2, 100, 1);
        const compound = new GaussianSplattingCompoundMesh("compound", null, scene, true);
        compound.disableDepthSort = true;
        const proxies = compound.addParts([a, b, c], false);

        compound.removePart(proxies[0].partIndex);

        const scales = proxies
            .filter((p) => p.compoundSplatMesh === compound && !p.isDisposed())
            .map((p) => compound.getPartOpacityScale(p.partIndex))
            .sort();
        expect(scales).toHaveLength(2);
        expect(scales[0]).toBe(1);
        expect(scales[1]).toBeCloseTo(V3Scale, 6);
    });
    it("resets the scale when a mesh is reused for new data, unless explicitly provided", () => {
        const mesh = createMesh("reused", 0, 255, V3Scale);
        mesh.updateData(createSplat(0, 200), undefined, undefined, undefined, 1);
        expect(mesh.opacityScale).toBe(1);

        mesh.updateData(createSplat(0, 255), undefined, { opacityScale: V3Scale }, undefined, 1);
        expect(mesh.opacityScale).toBeCloseTo(V3Scale, 6);
    });

    it("round-trips the scale through serialize and parse", () => {
        const mesh = createMesh("single", 0, 255, V3Scale);
        const parsed = GaussianSplattingMesh.Parse(JSON.parse(JSON.stringify(mesh.serialize())), scene, "") as GaussianSplattingMesh;
        expect(parsed.opacityScale).toBeCloseTo(V3Scale, 6);
    });

    it("round-trips per-part scales of a compound", () => {
        const plain = createMesh("plain", 0, 200, 1);
        const v3 = createMesh("v3", 1, 255, V3Scale);
        const compound = new GaussianSplattingCompoundMesh("compound", null, scene, true);
        compound.disableDepthSort = true;
        const proxies = compound.addParts([plain, v3], false);

        const parsed = GaussianSplattingMesh.Parse(JSON.parse(JSON.stringify(compound.serialize())), scene, "") as GaussianSplattingCompoundMesh;

        expect(parsed.opacityScale).toBe(1);
        expect(parsed.getPartOpacityScale(proxies[0].partIndex)).toBe(1);
        expect(parsed.getPartOpacityScale(proxies[1].partIndex)).toBeCloseTo(V3Scale, 6);
    });

    it("keeps the scale when existing data is re-uploaded internally", () => {
        const mesh = createMesh("reupload", 0, 255, V3Scale);
        (mesh as any)._covariancesATexture ??= {};
        mesh.needsRotationScaleTextures = true;
        expect(mesh.opacityScale).toBeCloseTo(V3Scale, 6);

        const baked = createMesh("baked", 0, 255, V3Scale);
        baked.bakeTransformIntoVertices(Matrix.Translation(1, 0, 0));
        expect(baked.opacityScale).toBeCloseTo(V3Scale, 6);
    });

    it("round-trips the part 0 scale of a plain v3 mesh that received addPart", () => {
        const v3 = createMesh("v3first", 0, 255, V3Scale);
        const other = createMesh("other", 1, 200, 1);
        const proxy = v3.addPart(other, false);

        const parsed = GaussianSplattingMesh.Parse(JSON.parse(JSON.stringify(v3.serialize())), scene, "") as GaussianSplattingMesh;

        expect(parsed.getPartOpacityScale(0)).toBeCloseTo(V3Scale, 6);
        expect(parsed.getPartOpacityScale(proxy.partIndex)).toBe(1);
    });

    it("tracks the antialiased flag per part through add, remove and serialize", () => {
        const aa = createMesh("aa", 0, 200, 1);
        (aa.material as any).compensation = true;
        const plain = createMesh("plain", 1, 200, 1);
        (plain.material as any).compensation = false;
        const aa2 = createMesh("aa2", 2, 200, 1);
        (aa2.material as any).compensation = true;
        const compound = new GaussianSplattingCompoundMesh("compound", null, scene, true);
        compound.disableDepthSort = true;
        const proxies = compound.addParts([aa, plain, aa2], false);

        expect(proxies.map((p) => compound.getPartAntialiased(p.partIndex))).toEqual([true, false, true]);
        expect(compound.getPartAntialiased(99)).toBe(false);

        const parsed = GaussianSplattingMesh.Parse(JSON.parse(JSON.stringify(compound.serialize())), scene, "") as GaussianSplattingCompoundMesh;
        expect(proxies.map((p) => parsed.getPartAntialiased(p.partIndex))).toEqual([true, false, true]);

        compound.removePart(proxies[0].partIndex);
        const survivors = proxies.filter((p) => !p.isDisposed()).map((p) => compound.getPartAntialiased(p.partIndex));
        expect(survivors).toEqual([false, true]);
    });

    it("ignores tombstoned parts when deciding whether point splatting must fall back", () => {
        const plain = createMesh("plain", 0, 200, 1);
        const v3 = createMesh("v3", 1, 255, V3Scale);
        const compound = new GaussianSplattingCompoundMesh("compound", null, scene, true);
        compound.disableDepthSort = true;
        const proxies = compound.addParts([plain, v3], false);
        expect(compound._pointOpacityUnsupported).toBe(true);

        (compound as any)._tombstonedPartIndices.add(proxies[1].partIndex);

        expect(compound._pointOpacityUnsupported).toBe(false);
    });
});
