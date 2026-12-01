import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { type ICanvas } from "core/Engines/ICanvas";
import { ParseSogMeta, type SOGDataFile, type SOGRootData } from "loaders/SPLAT/sog.pure";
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

function CreateMeta(version: number): SOGRootData {
    return {
        version,
        count: 2,
        means: CreateDataFile([2, 3], ["means_l.webp", "means_u.webp"], { mins: [0, 0, 0], maxs: [0, 0, 0] }),
        scales: CreateDataFile([2, 3], ["scales.webp"], { codebook: new Array<number>(256).fill(0) }),
        quats: CreateDataFile([2, 4], ["quats.webp"]),
        sh0: CreateDataFile([2, 4], ["sh0.webp"], { codebook: new Array<number>(256).fill(0) }),
    };
}
describe("SOG format versions", () => {
    it("rejects versions above the maximum supported one", async () => {
        await expect(ParseSogMeta(CreateMeta(4), "", CreateScene({}))).rejects.toThrow(/Unsupported SOG version 4/);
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
        expect(bytes[24 + 3]).toBe(255);
        expect(bytes[32 + 24 + 3]).toBe(64);
    });

    it("clamps version 3 opacity above one", async () => {
        const images = {
            "means_l.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "means_u.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "scales.webp": [0, 0, 0, 255, 0, 0, 0, 255],
            "quats.webp": [128, 128, 128, 255, 128, 128, 128, 255],
            "sh0.webp": [0, 0, 0, 255, 0, 0, 0, 0],
        };
        const result = await ParseSogMeta(CreateMeta(3), "", CreateScene(images));
        const bytes = new Uint8Array(result.data);
        expect(bytes[24 + 3]).toBe(255);
        expect(bytes[32 + 24 + 3]).toBe(0);
    });
});
