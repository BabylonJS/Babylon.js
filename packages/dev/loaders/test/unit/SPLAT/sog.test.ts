import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { type ICanvas } from "core/Engines/ICanvas";
import { GetSogVersion, ParseSogMeta, ParseSogMetaAsTextures, ValidateSogCodebooks, type SOGDataFile, type SOGRootData } from "loaders/SPLAT/sog.pure";
import { SPLATFileLoader } from "loaders/SPLAT/splatFileLoader.pure";
import { describe, expect, it, vi } from "vitest";

// Each image is 1 pixel wide with one RGBA texel per splat (row).
function CreateScene(images: Record<string, number[]>): Scene {
    const scene = new Scene(new NullEngine());
    const engine = scene.getEngine();

    vi.spyOn(engine, "createCanvasImage").mockImplementation(() => {
        let source = "";
        const image = {
            width: 1,
            onload: () => {},
            get src() {
                return source;
            },
            set src(value: string) {
                source = value;
                queueMicrotask(() => image.onload());
            },
        };
        return image as unknown as HTMLImageElement;
    });

    vi.spyOn(engine, "createCanvas").mockImplementation(() => {
        let current: number[] = [];
        const context = {
            drawImage: (image: HTMLImageElement) => {
                current = images[image.src];
            },
            getImageData: () => ({ data: new Uint8ClampedArray(current), width: 1, height: current.length / 4 }),
        };
        return { width: 1, height: 1, getContext: () => context } as unknown as ICanvas;
    });

    return scene;
}

function CreateDataFile(shape: number[], files: string[], extra: Partial<SOGDataFile> = {}): SOGDataFile {
    return { shape, dtype: "uint8", files, ...extra };
}

function CreateMeta(version: number, count = 2): SOGRootData {
    return {
        version,
        count,
        means: CreateDataFile([count, 3], ["means_l.webp", "means_u.webp"], { mins: [0, 0, 0], maxs: [0, 0, 0] }),
        scales: CreateDataFile([count, 3], ["scales.webp"], { codebook: new Array<number>(256).fill(0) }),
        quats: CreateDataFile([count, 4], ["quats.webp"]),
        sh0: CreateDataFile([count, 4], ["sh0.webp"], { codebook: new Array<number>(256).fill(0) }),
    };
}
describe("SOG format versions", () => {
    it("rejects versions above the maximum supported one", async () => {
        await expect(ParseSogMeta(CreateMeta(4), "", CreateScene({}))).rejects.toThrow(/Unsupported SOG version 4/);
    });

    it.each(["means_l.webp", "means_u.webp"])("rejects a splat count greater than the decoded texel count of %s", async (fileName) => {
        const texel = [0, 0, 0, 255];
        const scene = CreateScene({
            "means_l.webp": [...texel, ...texel],
            "means_u.webp": [...texel, ...texel],
            "scales.webp": [...texel, ...texel],
            "quats.webp": [...texel, ...texel],
            "sh0.webp": [...texel, ...texel],
            [fileName]: texel,
        });

        await expect(new SPLATFileLoader().importMeshAsync(null, scene, JSON.stringify(CreateMeta(3)), "")).rejects.toThrow(
            "SOG texture contains 1 texels, but metadata references 2 splats."
        );
    });

    it("decodes version 3 exponential-map quaternions and squared opacity", async () => {
        const images = {
            "means_l.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "means_u.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "scales.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            // splat 0: zero rotation vector (identity), splat 1: x = 1 (180 degrees around X)
            "quats.webp": [128, 128, 128, 255, 255, 128, 128, 255],
            // splat 0: opacity 204 -> 1, splat 1: opacity 102 -> 0.25
            "sh0.webp": [0, 0, 0, 204, 0, 0, 0, 102],
        };
        const scene = CreateScene(images);
        const result = await ParseSogMeta(CreateMeta(3), "", scene);
        const bytes = new Uint8Array(result.data);

        expect(Array.from(bytes.slice(28, 32))).toEqual([255, 128, 128, 128]);
        expect(Array.from(bytes.slice(32 + 28, 32 + 32))).toEqual([128, 255, 128, 128]);
        // opacity bytes are stored relative to the maximum opacity: 1 -> 163/255 * 1.5625, 0.25 -> 41/255 * 1.5625
        expect(result.opacityScale).toBeCloseTo(1.5625, 6);
        expect(bytes[24 + 3]).toBe(163);
        expect(bytes[32 + 24 + 3]).toBe(41);
    });

    it("preserves version 3 opacity above one", async () => {
        const images = {
            "means_l.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "means_u.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "scales.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "quats.webp": [128, 128, 128, 255, 128, 128, 128, 255],
            // opacity 255 -> 1.5625 (full range), opacity 204 -> 1
            "sh0.webp": [0, 0, 0, 255, 0, 0, 0, 204],
        };
        const result = await ParseSogMeta(CreateMeta(3), "", CreateScene(images));
        const bytes = new Uint8Array(result.data);
        const scale = result.opacityScale!;
        expect(bytes[24 + 3]).toBe(255);
        expect(bytes[32 + 24 + 3]).toBeLessThan(bytes[24 + 3]);
        expect((bytes[24 + 3] / 255) * scale).toBeCloseTo(1.5625, 6);
        expect((bytes[32 + 24 + 3] / 255) * scale).toBeCloseTo(1, 2);
        // Gaussian falloff at r = 0.5 is exp(-0.25 * ...) = 0.7788: only the unclamped 1.5625 coefficient exceeds 1 after falloff
        const falloff = Math.exp(-0.25);
        expect(Math.min(1, 1.5625 * falloff)).toBeCloseTo(1, 6);
        expect(Math.min(1, 1.0 * falloff)).toBeCloseTo(0.7788, 4);
    });

    it("quantizes faint version 3 opacity to the 8-bit CPU channel", async () => {
        const source = [0, 1, 10, 11, 12, 204, 255];
        const images = {
            "means_l.webp": source.flatMap(() => [0, 0, 0, 255]),
            "means_u.webp": source.flatMap(() => [0, 0, 0, 255]),
            "scales.webp": source.flatMap(() => [0, 0, 0, 255]),
            "quats.webp": source.flatMap(() => [128, 128, 128, 255]),
            "sh0.webp": source.flatMap((b) => [0, 0, 0, b]),
        };
        const result = await ParseSogMeta(CreateMeta(3, source.length), "", CreateScene(images));
        const bytes = new Uint8Array(result.data);
        // stored = round(b^2 / 255): bytes 0, 1, 10 and 11 become 0, 12 is the first nonzero value
        expect(source.map((_, i) => bytes[32 * i + 24 + 3])).toEqual([0, 0, 0, 0, 1, 163, 255]);
    });

    it("does not set an opacity scale for versions 1 and 2", async () => {
        const images = {
            "means_l.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "means_u.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "scales.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "quats.webp": [255, 128, 128, 252, 255, 128, 128, 252],
            "sh0.webp": [0, 0, 0, 200, 0, 0, 0, 100],
        };
        const result = await ParseSogMeta(CreateMeta(2), "", CreateScene(images));
        expect(result.opacityScale).toBeUndefined();
        expect(new Uint8Array(result.data)[24 + 3]).toBe(200);
    });
});

describe("SOG metadata validation", () => {
    it("normalizes the version", () => {
        expect(GetSogVersion({ ...CreateMeta(1), version: undefined })).toBe(1);
        expect(GetSogVersion(CreateMeta(3))).toBe(3);
        for (const bad of [1.5, -1, 0, 4, "2", Number.NaN]) {
            expect(() => GetSogVersion({ ...CreateMeta(1), version: bad as unknown as number })).toThrow(/Unsupported SOG version/);
        }
    });

    it("rejects invalid versions before loading any image", async () => {
        const meta = { ...CreateMeta(1), version: 1.5 };
        await expect(ParseSogMeta(meta, "", CreateScene({}))).rejects.toThrow(/Unsupported SOG version/);
        await expect(ParseSogMetaAsTextures(meta, "", CreateScene({}))).rejects.toThrow(/Unsupported SOG version/);
    });

    it("requires 256 finite codebook entries for version 3 and a codebook for version 2 and above", async () => {
        const meta = CreateMeta(3);
        meta.sh0.codebook = new Array<number>(255).fill(0);
        expect(() => ValidateSogCodebooks(meta)).toThrow(/sh0 codebook/);
        meta.sh0.codebook = new Array<number>(256).fill(0);
        meta.scales.codebook = undefined;
        expect(() => ValidateSogCodebooks(meta)).toThrow(/Missing codebook/);
        meta.scales.codebook = new Array<number>(256).fill(0);
        meta.shN = CreateDataFile([2, 3], ["shN.webp"], { codebook: new Array<number>(10).fill(0) });
        await expect(ParseSogMetaAsTextures(meta, "", CreateScene({}))).rejects.toThrow(/shN codebook/);
        expect(() => ValidateSogCodebooks(CreateMeta(1))).not.toThrow();
    });

    it("rejects an shN entry without a codebook", () => {
        for (const version of [2, 3]) {
            const meta = CreateMeta(version);
            meta.shN = CreateDataFile([2, 3], ["shN.webp"], {});
            expect(() => ValidateSogCodebooks(meta)).toThrow(/Missing codebook in SOG version \d shN/);
        }
    });

    it("keeps the historical lenient codebook length for version 2", () => {
        const meta = CreateMeta(2);
        meta.scales.codebook = new Array<number>(10).fill(0);
        expect(() => ValidateSogCodebooks(meta)).not.toThrow();
    });
});
