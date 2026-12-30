import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { Observable } from "core/Misc/observable";
import { Matrix } from "core/Maths/math.vector";
import { GaussianSplattingMaterial } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { Logger } from "core/Misc/logger";
import { GaussianSplattingStream, type IGaussianSplattingStreamOptions, type ISOGLODMetadata } from "loaders/SPLAT/gaussianSplattingStream";
import { GaussianSplattingResidencyController } from "loaders/SPLAT/gaussianSplattingResidencyController";
import * as Sog from "loaders/SPLAT/sog.pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/SPLAT/gaussianSplattingWorkBuffer", () => ({
    GaussianSplattingWorkBuffer: class {
        public readonly supportsAsyncCentersReadback = false;
        public readonly textures = [{}, {}, {}, {}];
        public readonly shTextures: unknown[] = [];
        public readonly rotationTextures: unknown[] = [];
        public async decodeAsync(): Promise<void> {}
        public dispose(): void {}
    },
}));

const makeMetadata = (fineFileCount = 1): ISOGLODMetadata => {
    const leaves = Array.from({ length: fineFileCount }, (_, file) => ({
        bound: { min: [file, 0, 0], max: [file + 0.5, 0.5, 0.5] },
        lods: {
            "0": { file, offset: 0, count: 80 },
            "1": { file: fineFileCount, offset: file * 10, count: 10 },
        },
    }));
    return {
        lodLevels: 2,
        filenames: [...Array.from({ length: fineFileCount }, (_, file) => `fine-${file}/meta.json`), "base/meta.json"],
        tree: { bound: { min: [0, 0, 0], max: [fineFileCount + 1, 1, 1] }, children: leaves },
    };
};

const makePack = (): any => ({
    positions: new Float32Array(4),
    meansTextureL: { dispose: vi.fn() },
    meansTextureU: { dispose: vi.fn() },
    scalesTexture: { dispose: vi.fn() },
    quatsTexture: { dispose: vi.fn() },
    sh0Texture: { dispose: vi.fn() },
});

describe("GaussianSplattingStream coarse-first startup", () => {
    let engine: NullEngine;
    let scene: Scene;
    let startupSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        engine = new NullEngine({ textureSize: 2048 });
        (engine.getCaps() as any).maxTextureSize = 2048;
        scene = new Scene(engine);
        startupSpy = vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
    });

    afterEach(() => {
        startupSpy.mockRestore();
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const makeDormantStream = (metadata = makeMetadata(), options: IGaussianSplattingStreamOptions = {}): any => {
        const stream = new GaussianSplattingStream("stream", metadata, "", scene, options);
        startupSpy.mockRestore();
        return stream;
    };

    it("computes the minimum from unique whole coarse files, padding, and environment, then clamps both initial limits", () => {
        const metadata: ISOGLODMetadata = {
            lodLevels: 2,
            filenames: ["fine/meta.json", "base-a/meta.json", "base-b/meta.json"],
            tree: {
                bound: { min: [0, 0, 0], max: [2, 1, 1] },
                children: [
                    { bound: { min: [0, 0, 0], max: [1, 1, 1] }, lods: { "0": { file: 0, offset: 0, count: 80 }, "1": { file: 1, offset: 0, count: 10 } } },
                    { bound: { min: [1, 0, 0], max: [2, 1, 1] }, lods: { "0": { file: 0, offset: 80, count: 80 }, "1": { file: 1, offset: 10, count: 10 } } },
                    { bound: { min: [2, 0, 0], max: [3, 1, 1] }, lods: { "0": { file: 0, offset: 160, count: 80 }, "1": { file: 2, offset: 0, count: 15 } } },
                ],
            },
        };
        const stream = makeDormantStream(metadata, { maxResidentSplats: 5, memoryBudgetMb: 0.001 });
        stream._fileCounts.set(1, 100);
        stream._fileCounts.set(2, 200);

        const baseFiles = stream._collectBaseFileIds();
        stream._resolveMinimumResidentSplats(baseFiles, 50);
        const capacity = stream._resolveResidentBudget(10_000, 200);

        expect(baseFiles).toEqual([1, 2]);
        expect(stream.minimumResidentSplats).toBe(351);
        expect(stream.residentSplatBudget).toBe(351);
        expect(capacity).toBe(351);
    });

    it("keeps a huge progressive default allocation bounded while reserving one coarse-file-sized refinement slot", () => {
        const stream = makeDormantStream(makeMetadata());
        stream._fileCounts.set(1, 535_548);
        stream._resolveMinimumResidentSplats([1], 0);
        stream._shTextureCount = 5;

        const capacity = stream._resolveResidentBudget(null, 535_548);

        expect(capacity).toBeGreaterThanOrEqual(1_071_097);
        expect(capacity).toBeLessThan(10_000_000);
        expect(stream.residentSplatBudget).toBe(capacity);
    });

    it.each([
        [true, false, 84],
        [false, true, 96],
        [false, false, 84],
    ])("sizes the resident pool from the allocated formats (half float: %s, float: %s)", (half, float, expectedBytes) => {
        const stream = makeDormantStream(makeMetadata(), { memoryBudgetMb: 1 });
        const caps = engine.getCaps() as any;
        caps.textureHalfFloatRender = half;
        caps.textureFloatRender = float;
        stream._fileCounts.set(1, 10);
        stream._resolveMinimumResidentSplats([1], 0);

        expect(stream._bytesPerResidentSplat()).toBe(expectedBytes);
        expect(stream._resolveResidentBudget(null, 10)).toBe(Math.floor((1024 * 1024) / expectedBytes));

        stream._shTextureCount = 2;
        stream._needsRotationScale = true;
        expect(stream._bytesPerResidentSplat()).toBe(expectedBytes + 32 + (half ? 24 : 48));
    });

    it("preserves complete known source residency when no limit is requested", () => {
        const stream = makeDormantStream(makeMetadata());
        engine.getCaps().maxTextureSize = 4096;
        stream._fileCounts.set(1, 100);
        stream._resolveMinimumResidentSplats([1], 0);
        stream._shTextureCount = 5;

        expect(stream._resolveResidentBudget(4_000_000, 100)).toBe(4_000_000);
    });

    it.each([false, true])("uses the device memory tier when fine source counts are not yet known (mobile: %s)", (isMobile) => {
        const stream = makeDormantStream();
        engine.getCaps().maxTextureSize = 4096;
        engine.hostInformation.isMobile = isMobile;
        stream._fileCounts.set(1, 100);
        stream._resolveMinimumResidentSplats([1], 0);
        stream._shTextureCount = 5;

        const capacity = stream._resolveResidentBudget(null, 100);
        const expectedCapacity = Math.floor(((isMobile ? 256 : 512) * 1024 * 1024) / (84 + 5 * 16));
        const residency = new GaussianSplattingResidencyController(capacity, 0, vi.fn());
        residency.pin(-2, 1);
        residency.pin(1, 100);

        expect(capacity).toBe(expectedCapacity);
        expect(residency.allocate(0, 800)).not.toBeNull();
    });

    it.each([NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid residency %s without registering an incomplete mesh", (value) => {
        const originalMeshes = scene.meshes.slice();

        expect(() => new GaussianSplattingStream("invalid", makeMetadata(), "", scene, { maxResidentSplats: value })).toThrow(RangeError);
        expect(scene.meshes).toEqual(originalMeshes);
    });

    it.each([0, -1])("preserves the automatic-budget sentinel %s", (value) => {
        const stream = makeDormantStream(makeMetadata(), { maxResidentSplats: value, memoryBudgetMb: value });
        stream._fileCounts.set(1, 100);
        stream._resolveMinimumResidentSplats([1], 0);

        expect(stream._resolveResidentBudget(901, 100)).toBe(901);
    });

    it("rejects a coarse minimum that exceeds the device texture address space before allocation", () => {
        const stream = makeDormantStream(makeMetadata());
        engine.getCaps().maxTextureSize = 16;
        stream._fileCounts.set(1, 300);
        stream._resolveMinimumResidentSplats([1], 0);

        expect(() => stream._resolveResidentBudget(1_000, 300)).toThrow(/minimum resident.*device.*capacity/i);
    });

    it("publishes and pins a coarse file only after decoded positions are successfully applied", async () => {
        const stream = makeDormantStream(makeMetadata());
        const residency = new GaussianSplattingResidencyController(100, 0, vi.fn());
        const pinSpy = vi.spyOn(residency, "pin");
        stream._residency = residency;
        stream._workBuffer = { decodeAsync: vi.fn().mockResolvedValue(undefined), dispose: vi.fn() };
        stream._splatPositions = new Float32Array(400);
        stream._fileCounts.set(1, 10);
        stream._fileMeta.set(1, { sogData: { count: 10 }, subRootUrl: "" });
        stream._baseFileIds.add(1);
        vi.spyOn(Sog, "ParseSogMetaAsTextures").mockResolvedValue({ sogTextures: makePack() } as any);
        vi.spyOn(stream, "_applyDecodedPositionsAsync").mockResolvedValue(true);
        const rangesSpy = vi.spyOn(stream, "_sinkSetActiveRanges");

        await expect(stream._decodeFileAsync(1)).resolves.toBe(true);

        expect(stream._decodedFiles.has(1)).toBe(true);
        expect(pinSpy).toHaveBeenCalledWith(1, 10);
        expect(rangesSpy).toHaveBeenCalledWith([{ offset: 0, count: 10 }]);
        residency.scheduleEviction(1);
        residency.tick();
        expect(residency.has(1)).toBe(true);

        stream._fileCounts.set(0, 80);
        stream._fileMeta.set(0, { sogData: { count: 80 }, subRootUrl: "" });
        vi.mocked(Sog.ParseSogMetaAsTextures).mockRejectedValueOnce(new Error("fine download failed"));
        await expect(stream._decodeFileAsync(0)).rejects.toThrow("fine download failed");
        expect(stream._leafNodes[0].activeLod).toBe(1);
        expect(residency.has(1)).toBe(true);
        expect(rangesSpy).toHaveBeenCalledTimes(1);
    });

    describe("antialiased SOG models", () => {
        const setupDecode = (stream: any, model?: "antialiased" | "2dgs") => {
            stream._residency = new GaussianSplattingResidencyController(100, 0, vi.fn());
            stream._workBuffer = { decodeAsync: vi.fn().mockResolvedValue(undefined), dispose: vi.fn() };
            stream._splatPositions = new Float32Array(400);
            stream._fileCounts.set(1, 10);
            stream._fileMeta.set(1, { sogData: { count: 10, model }, subRootUrl: "" });
            vi.spyOn(Sog, "ParseSogMetaAsTextures").mockResolvedValue({ sogTextures: makePack() } as any);
            vi.spyOn(stream, "_applyDecodedPositionsAsync").mockResolvedValue(true);
            // Activate the finest level of every node whose file is decoded, as the LOD selection would.
            vi.spyOn(stream, "_applyDesiredLods").mockImplementation(() => {
                for (const node of stream._leafNodes) {
                    const level = node.availableLevels.find((l: number) => stream._decodedFiles.has(node.lods[String(l)].file));
                    node.activeLod = level;
                }
                return true;
            });
        };

        it("applies kernel size and compensation to the stream material, and restores them on dispose", async () => {
            const stream = makeDormantStream();
            const material = stream.material;
            const { kernelSize, compensation } = material;
            setupDecode(stream, "antialiased");

            await expect(stream._decodeFileAsync(1)).resolves.toBe(true);

            expect(material.kernelSize).toBe(0.1);
            expect(material.compensation).toBe(true);
            stream.dispose();
            expect(material.kernelSize).toBe(kernelSize);
            expect(material.compensation).toBe(compensation);
        });

        it("leaves the material untouched for files not marked antialiased", async () => {
            const stream = makeDormantStream();
            const material = stream.material;
            const { kernelSize, compensation } = material;
            setupDecode(stream, "2dgs");

            await expect(stream._decodeFileAsync(1)).resolves.toBe(true);

            expect(material.kernelSize).toBe(kernelSize);
            expect(material.compensation).toBe(compensation);
        });

        it("uses the split pack's own metadata rather than its source's", async () => {
            const aa = makeDormantStream();
            const aaMaterial = aa.material;
            setupDecode(aa, "2dgs");
            aa._splitPacks.set(1, { sogData: { count: 10, model: "antialiased" }, subRootUrl: "" });
            vi.spyOn(aa, "_loadPrefetchedPackAsync").mockResolvedValue(makePack());
            await expect(aa._decodeFileAsync(1)).resolves.toBe(true);
            expect(aaMaterial.kernelSize).toBe(0.1);
            expect(aaMaterial.compensation).toBe(true);

            startupSpy = vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
            const plain = makeDormantStream();
            const plainMaterial = plain.material;
            const { kernelSize } = plainMaterial;
            setupDecode(plain, "antialiased");
            plain._splitPacks.set(1, { sogData: { count: 10, model: "2dgs" }, subRootUrl: "" });
            vi.spyOn(plain, "_loadPrefetchedPackAsync").mockResolvedValue(makePack());
            await expect(plain._decodeFileAsync(1)).resolves.toBe(true);
            expect(plainMaterial.kernelSize).toBe(kernelSize);
        });

        it("does not apply it when positions cannot be applied", async () => {
            const stream = makeDormantStream();
            const material = stream.material;
            const { kernelSize, compensation } = material;
            setupDecode(stream, "antialiased");
            vi.spyOn(stream, "_applyDecodedPositionsAsync").mockResolvedValue(false);

            await expect(stream._decodeFileAsync(1)).resolves.toBe(false);

            expect(material.kernelSize).toBe(kernelSize);
            expect(material.compensation).toBe(compensation);
        });

        it("does not apply it when the decode is cancelled", async () => {
            const stream = makeDormantStream();
            const material = stream.material;
            const { kernelSize, compensation } = material;
            setupDecode(stream, "antialiased");
            vi.spyOn(stream, "_applyDecodedPositionsAsync").mockImplementation(async () => {
                stream._cancelledDecodes.add(1);
                return true;
            });

            await expect(stream._decodeFileAsync(1)).resolves.toBe(false);

            expect(material.kernelSize).toBe(kernelSize);
            expect(material.compensation).toBe(compensation);
        });

        it("does not overwrite user changes made while the stream lived", async () => {
            const stream = makeDormantStream();
            const material = stream.material;
            setupDecode(stream, "antialiased");
            await stream._decodeFileAsync(1);

            material.kernelSize = 0.5;
            stream.dispose();

            expect(material.kernelSize).toBe(0.5);
        });
        it("applies it to the environment bundle", async () => {
            const stream = makeDormantStream();
            const material = stream.material;
            stream._environmentRange = { offset: 1, count: 4 };
            stream._environmentFiles = new Map();
            stream._residency = new GaussianSplattingResidencyController(100, 0, vi.fn());
            vi.spyOn(stream._residency, "pin").mockReturnValue(1);
            stream._workBuffer = { decodeAsync: vi.fn().mockResolvedValue(undefined), dispose: vi.fn() };
            vi.spyOn(Sog, "ParseSogMetaAsTextures").mockResolvedValue({ sogTextures: makePack(), trainedWithAntialiasing: true } as any);
            vi.spyOn(stream, "_applyDecodedPositionsAsync").mockResolvedValue(true);

            await stream._decodeEnvironmentAsync();

            expect(material.kernelSize).toBe(0.1);
            expect(material.compensation).toBe(true);
        });

        it("does not apply it for an environment that could not be pinned", async () => {
            const stream = makeDormantStream();
            const material = stream.material;
            const { kernelSize } = material;
            stream._environmentRange = { offset: 1, count: 4 };
            stream._environmentFiles = new Map();
            stream._residency = new GaussianSplattingResidencyController(100, 0, vi.fn());
            vi.spyOn(stream._residency, "pin").mockReturnValue(null);
            stream._workBuffer = { decodeAsync: vi.fn().mockResolvedValue(undefined), dispose: vi.fn() };
            vi.spyOn(Sog, "ParseSogMetaAsTextures").mockResolvedValue({ sogTextures: makePack(), trainedWithAntialiasing: true } as any);
            vi.spyOn(stream, "_applyDecodedPositionsAsync").mockResolvedValue(true);

            await stream._decodeEnvironmentAsync();

            expect(material.kernelSize).toBe(kernelSize);
        });

        it("applies it to the host compound's material and keeps it until the last hosted stream is disposed", async () => {
            const hostMaterial = { kernelSize: 0.3, compensation: false };
            const makeHosted = () => {
                startupSpy = vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
                const stream = makeDormantStream();
                stream._partReadySettled = true;
                stream._hostCompound = { material: hostMaterial, isDisposed: () => true };
                setupDecode(stream, "antialiased");
                return stream;
            };
            const a = makeHosted();
            const b = makeHosted();

            await a._decodeFileAsync(1);
            await b._decodeFileAsync(1);
            expect(hostMaterial).toEqual({ kernelSize: 0.1, compensation: true });

            a.dispose();
            expect(hostMaterial).toEqual({ kernelSize: 0.1, compensation: true });
            b.dispose();
            expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });
        });
        it("moves antialiasing to the current material when the stream's material is swapped, and cleans up on dispose", async () => {
            const stream = makeDormantStream();
            const first = stream.material;
            const { kernelSize, compensation } = first;
            setupDecode(stream, "antialiased");
            await stream._decodeFileAsync(1);
            expect(first.kernelSize).toBe(0.1);

            const second = new GaussianSplattingMaterial("second", scene);
            const secondKernel = second.kernelSize;
            stream.material = second;

            expect(first.kernelSize).toBe(kernelSize);
            expect(first.compensation).toBe(compensation);
            expect(second.kernelSize).toBe(0.1);
            expect(second.compensation).toBe(true);

            stream.dispose();
            expect(second.kernelSize).toBe(secondKernel);
            expect(stream.onMaterialChangedObservable.hasObservers()).toBe(false);
        });

        it("tolerates a swap to a null or incompatible material and re-acquires a later compatible one", async () => {
            const stream = makeDormantStream();
            const first = stream.material;
            setupDecode(stream, "antialiased");
            await stream._decodeFileAsync(1);

            expect(() => (stream.material = null)).not.toThrow();
            const replacement = new GaussianSplattingMaterial("replacement", scene);
            stream.material = replacement;
            expect(replacement.kernelSize).toBe(0.1);
            expect(first.kernelSize).not.toBe(0.1);
        });

        it("swaps the host's shared material and removes its observer", async () => {
            const onMaterialChangedObservable = new Observable<any>();
            const host: any = { material: { kernelSize: 0.3, compensation: false }, isDisposed: () => true, onMaterialChangedObservable };
            const original = host.material;
            const stream = makeDormantStream();
            stream._partReadySettled = true;
            stream._hostCompound = host;
            setupDecode(stream, "antialiased");
            await stream._decodeFileAsync(1);
            expect(original.kernelSize).toBe(0.1);

            const swapped = { kernelSize: 0.7, compensation: false };
            host.material = swapped;
            onMaterialChangedObservable.notifyObservers(host);
            expect(original).toEqual({ kernelSize: 0.3, compensation: false });
            expect(swapped).toEqual({ kernelSize: 0.1, compensation: true });

            stream.dispose();
            expect(swapped).toEqual({ kernelSize: 0.7, compensation: false });
            expect(onMaterialChangedObservable.hasObservers()).toBe(false);
        });

        it("follows the active draw, not residency: an inactive resident antialiased page does not alter the plain coarse draw", async () => {
            const stream = makeDormantStream();
            const material = stream.material;
            const { kernelSize, compensation } = material;
            setupDecode(stream, "2dgs");
            stream._residency = new GaussianSplattingResidencyController(300, 0, vi.fn());
            stream._fileCounts.set(0, 80);
            stream._fileMeta.set(0, { sogData: { count: 80, model: "antialiased" }, subRootUrl: "" });
            await stream._decodeFileAsync(1);
            expect(material.kernelSize).toBe(kernelSize);

            await stream._decodeFileAsync(0);
            expect(material.kernelSize).toBe(0.1);
            expect(material.compensation).toBe(true);

            const node = stream._leafNodes[0];
            node.activeLod = 1;
            stream._refreshActiveRanges();
            expect(stream._residency.has(0)).toBe(true);
            expect(material.kernelSize).toBe(kernelSize);
            expect(material.compensation).toBe(compensation);

            node.activeLod = 0;
            stream._refreshActiveRanges();
            expect(material.kernelSize).toBe(0.1);
        });

        describe("mixed active draws", () => {
            const setupMixed = async (options?: IGaussianSplattingStreamOptions) => {
                const stream = makeDormantStream(makeMetadata(2), options);
                setupDecode(stream, "2dgs");
                stream._residency = new GaussianSplattingResidencyController(300, 0, vi.fn());
                stream._fileCounts.set(0, 80);
                stream._fileMeta.set(0, { sogData: { count: 80, model: "antialiased" }, subRootUrl: "" });
                stream._fileCounts.set(2, 10);
                stream._fileMeta.set(2, { sogData: { count: 10 }, subRootUrl: "" });
                await stream._decodeFileAsync(0);
                await stream._decodeFileAsync(2);
                // Decoding activated nodes through the spy; deactivate so the tests start from an untouched material.
                stream._leafNodes[0].activeLod = undefined;
                stream._leafNodes[1].activeLod = undefined;
                stream._refreshActiveRanges();
                stream._leafNodes[0].activeLod = 0;
                stream._leafNodes[1].activeLod = 1;
                return stream;
            };

            it("keeps antialiasing off by default when active files are mixed, and follows the draw as it becomes uniform", async () => {
                const stream = await setupMixed();
                const material = stream.material;
                const { kernelSize } = material;
                stream._refreshActiveRanges();
                expect(material.kernelSize).toBe(kernelSize);

                stream._leafNodes[1].activeLod = 0;
                stream._fileCounts.set(1, 80);
                stream._fileMeta.set(1, { sogData: { count: 80, model: "antialiased" }, subRootUrl: "" });
                await stream._decodeFileAsync(1);
                stream._leafNodes[0].activeLod = 0;
                stream._leafNodes[1].activeLod = 0;
                stream._refreshActiveRanges();
                expect(material.kernelSize).toBe(0.1);
            });

            it("enables antialiasing for the whole mixed draw with mixedAntialiasing: 'antialiased'", async () => {
                const stream = await setupMixed({ mixedAntialiasing: "antialiased" });
                const material = stream.material;
                const { kernelSize, compensation } = material;
                stream._refreshActiveRanges();
                expect(material.kernelSize).toBe(0.1);
                expect(material.compensation).toBe(true);

                stream._leafNodes[0].activeLod = 1;
                stream._refreshActiveRanges();
                expect(material.kernelSize).toBe(kernelSize);
                expect(material.compensation).toBe(compensation);
            });

            it("pools the active files of streams sharing a host material", async () => {
                const hostMaterial = { kernelSize: 0.3, compensation: false };
                const host: any = { material: hostMaterial, isDisposed: () => true };
                const aa = await setupMixed();
                aa._partReadySettled = true;
                aa._hostCompound = host;
                aa._leafNodes[1].activeLod = undefined;
                aa._refreshActiveRanges();
                expect(hostMaterial.kernelSize).toBe(0.1);

                startupSpy = vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
                const plain = makeDormantStream();
                plain._partReadySettled = true;
                plain._hostCompound = host;
                setupDecode(plain, "2dgs");
                await plain._decodeFileAsync(1);
                expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                plain.dispose();
                expect(hostMaterial.kernelSize).toBe(0.1);
                aa.dispose();
                expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });
            });

            describe("hosted compound with ordinary parts", () => {
                const makeHost = (material: object, visibilities: number[], antialiasedParts: boolean[] = []) => {
                    const onPartCountChangedObservable = new Observable<number>();
                    const host: any = {
                        material,
                        isDisposed: () => true,
                        onPartCountChangedObservable,
                        partVisibility: visibilities,
                        get partCount() {
                            return visibilities.length;
                        },
                        getPartVisibility: (i: number) => visibilities[i],
                        getPartAntialiased: (i: number) => antialiasedParts[i] === true,
                        setPartVisibility: (i: number, value: number) => {
                            visibilities[i] = Math.max(0, Math.min(1, value));
                        },
                    };
                    return host;
                };
                const hostStream = async (host: any, partIndex: number, options?: IGaussianSplattingStreamOptions) => {
                    const stream = await setupMixed(options);
                    stream._partReadySettled = true;
                    stream._hostCompound = host;
                    stream._host = { partIndex, setActiveRanges: vi.fn() };
                    stream._registerHostedPart();
                    stream._leafNodes[1].activeLod = undefined;
                    stream._refreshActiveRanges();
                    return stream;
                };

                it("does not auto-enable antialiasing while a visible plain ordinary part shares the material", async () => {
                    const hostMaterial = { kernelSize: 0.3, compensation: false };
                    const host = makeHost(hostMaterial, [1, 1]);
                    const stream = await hostStream(host, 1);
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    // Hiding the ordinary part through the public setter raises no event: the next LOD frame must pick it up.
                    host.setPartVisibility(0, 0);
                    stream._baseLayerReady = true;
                    stream._onLodFrame();
                    expect(hostMaterial.kernelSize).toBe(0.1);

                    host.setPartVisibility(0, 0.5);
                    stream._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    host.setPartVisibility(0, 0);
                    stream._onLodFrame();
                    expect(hostMaterial.kernelSize).toBe(0.1);

                    // An ordinary part is added again: back to plain without any LOD change.
                    host.partVisibility.push(1);
                    host.onPartCountChangedObservable.notifyObservers(3);
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });
                });

                it("keeps antialiasing for an all-antialiased host, and reverts when a plain ordinary part appears", async () => {
                    const hostMaterial = { kernelSize: 0.3, compensation: false };
                    const antialiasedParts = [true, false];
                    const host = makeHost(hostMaterial, [1, 1], antialiasedParts);
                    const stream = await hostStream(host, 1);
                    expect(hostMaterial.kernelSize).toBe(0.1);
                    expect(hostMaterial.compensation).toBe(true);

                    host.setPartVisibility(0, 0);
                    stream._baseLayerReady = true;
                    stream._onLodFrame();
                    expect(hostMaterial.kernelSize).toBe(0.1);

                    host.setPartVisibility(0, 1);
                    host.partVisibility.push(1);
                    host.onPartCountChangedObservable.notifyObservers(3);
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });
                });

                it("resolves mixed ordinary parts through mixedAntialiasing and follows the visible set", async () => {
                    const plainMaterial = { kernelSize: 0.3, compensation: false };
                    const plainHost = makeHost(plainMaterial, [1, 1, 1], [true, false, false]);
                    const plainStream = await hostStream(plainHost, 2);
                    expect(plainMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    // Hiding the plain ordinary part makes the draw uniformly antialiased.
                    plainHost.setPartVisibility(1, 0);
                    plainStream._baseLayerReady = true;
                    plainStream._onLodFrame();
                    expect(plainMaterial.kernelSize).toBe(0.1);

                    const aaMaterial = { kernelSize: 0.3, compensation: false };
                    const aaHost = makeHost(aaMaterial, [1, 1, 1], [true, false, false]);
                    const stream = await hostStream(aaHost, 2, { mixedAntialiasing: "antialiased" });
                    expect(aaMaterial.kernelSize).toBe(0.1);

                    // Hiding the antialiased part leaves only plain draws.
                    aaHost.setPartVisibility(0, 0);
                    stream._baseLayerReady = true;
                    stream._onLodFrame();
                    expect(aaMaterial.kernelSize).toBe(0.1);
                });

                it("does not transiently drop antialiasing while a second hosted stream reserves its part", async () => {
                    const hostMaterial = { kernelSize: 0.3, compensation: false };
                    const visibilities = [1, 1];
                    const host = makeHost(hostMaterial, visibilities, [true, false]);
                    await hostStream(host, 1);
                    expect(hostMaterial.compensation).toBe(true);

                    const seen: boolean[] = [];
                    host.reserveStreamingPart = () => {
                        visibilities.push(1);
                        host.onPartCountChangedObservable.notifyObservers(visibilities.length);
                        seen.push(hostMaterial.compensation);
                        return { partIndex: visibilities.length - 1, base: 0 };
                    };
                    const second = makeDormantStream();
                    second._hostCompound = host;
                    const reserved = second._reserveHostedPart(1, Matrix.Identity());
                    second._host = reserved;
                    second._registerHostedPart();

                    expect(seen).toEqual([true]);
                    expect(hostMaterial).toEqual({ kernelSize: 0.1, compensation: true });
                });

                it("excludes a hidden hosted stream from the vote and refreshes it without any LOD change", async () => {
                    const hostMaterial = { kernelSize: 0.3, compensation: false };
                    const host = makeHost(hostMaterial, [1, 1]);
                    const aa = await hostStream(host, 0);
                    aa._baseLayerReady = true;
                    // The not-yet-hosted part 1 is an ordinary plain part: mixed draw.
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    startupSpy = vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
                    const plain = makeDormantStream();
                    plain._partReadySettled = true;
                    plain._hostCompound = host;
                    plain._host = { partIndex: 1, setActiveRanges: vi.fn() };
                    plain._registerHostedPart();
                    setupDecode(plain, "2dgs");
                    await plain._decodeFileAsync(1);
                    plain._baseLayerReady = true;
                    // The aa stream no longer sees part 1 as an ordinary part.
                    aa._onLodFrame();
                    // Mixed draw: plain wins by default.
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    host.setPartVisibility(1, 0);
                    plain._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.1, compensation: true });

                    host.setPartVisibility(1, 1);
                    plain._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    // Hiding the antialiased stream instead leaves a plain-only draw.
                    host.setPartVisibility(0, 0);
                    aa._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });
                });

                it("enforces the mixed policy over a material that already enables compensation, and restores it afterwards", async () => {
                    const hostMaterial = { kernelSize: 0.3, compensation: true };
                    const host = makeHost(hostMaterial, [1, 1]);
                    const aa = await hostStream(host, 0);
                    aa._baseLayerReady = true;
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    startupSpy = vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
                    const plain = makeDormantStream();
                    plain._partReadySettled = true;
                    plain._hostCompound = host;
                    plain._host = { partIndex: 1, setActiveRanges: vi.fn() };
                    plain._registerHostedPart();
                    setupDecode(plain, "2dgs");
                    await plain._decodeFileAsync(1);
                    plain._baseLayerReady = true;
                    // The aa stream no longer sees part 1 as an ordinary part.
                    aa._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    // A user edit made during the mixed draw is not overwritten on exit.
                    host.setPartVisibility(1, 0);
                    plain._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.1, compensation: true });

                    host.setPartVisibility(1, 1);
                    plain._onLodFrame();
                    expect(hostMaterial.compensation).toBe(false);
                    plain.dispose();
                    aa.dispose();
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: true });
                });

                it("resolves a mixed draw on an antialiased-looking material to the normal kernel and restores it, keeping user edits", async () => {
                    const hostMaterial = { kernelSize: 0.1, compensation: true };
                    const host = makeHost(hostMaterial, [1, 1]);
                    const aa = await hostStream(host, 0);
                    aa._baseLayerReady = true;
                    // Ordinary plain part 1: mixed draw resolves to plain with the default kernel.
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    startupSpy = vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
                    const plain = makeDormantStream();
                    plain._partReadySettled = true;
                    plain._hostCompound = host;
                    plain._host = { partIndex: 1, setActiveRanges: vi.fn() };
                    plain._registerHostedPart();
                    setupDecode(plain, "2dgs");
                    await plain._decodeFileAsync(1);
                    plain._baseLayerReady = true;
                    aa._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    host.setPartVisibility(1, 0);
                    plain._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.1, compensation: true });

                    host.setPartVisibility(1, 1);
                    plain._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.3, compensation: false });

                    // A user edit made during the mixed draw is not reverted over; antialiased draws re-apply their kernel and later restore the edit.
                    hostMaterial.kernelSize = 0.5;
                    host.setPartVisibility(1, 0);
                    plain._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.1, compensation: true });

                    plain.dispose();
                    aa.dispose();
                    expect(hostMaterial).toEqual({ kernelSize: 0.5, compensation: true });
                });

                it("restores a caller custom kernel when an antialiased-only draw becomes mixed", async () => {
                    const hostMaterial = { kernelSize: 0.5, compensation: false };
                    const host = makeHost(hostMaterial, [1, 1]);
                    const aa = await hostStream(host, 0);
                    aa._baseLayerReady = true;
                    // Ordinary plain part 1 is not registered yet, so the draw is still antialiased-only.
                    host.setPartVisibility(1, 0);
                    aa._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.1, compensation: true });

                    startupSpy = vi.spyOn(GaussianSplattingStream.prototype as any, "_streamAllAsync").mockResolvedValue(undefined);
                    const plain = makeDormantStream();
                    plain._partReadySettled = true;
                    plain._hostCompound = host;
                    plain._host = { partIndex: 1, setActiveRanges: vi.fn() };
                    plain._registerHostedPart();
                    setupDecode(plain, "2dgs");
                    await plain._decodeFileAsync(1);
                    plain._baseLayerReady = true;
                    host.setPartVisibility(1, 1);
                    plain._onLodFrame();
                    expect(hostMaterial).toEqual({ kernelSize: 0.5, compensation: false });

                    plain.dispose();
                    aa.dispose();
                    expect(hostMaterial).toEqual({ kernelSize: 0.5, compensation: false });
                });

                it("follows mixedAntialiasing for ordinary parts", async () => {
                    const hostMaterial = { kernelSize: 0.3, compensation: false };
                    const host = makeHost(hostMaterial, [1, 1]);
                    await hostStream(host, 1, { mixedAntialiasing: "antialiased" });
                    expect(hostMaterial.kernelSize).toBe(0.1);
                    expect(hostMaterial.compensation).toBe(true);
                });
            });
        });
    });

    describe("SOG version admission", () => {
        const loadMetadata = (stream: any, metas: Record<string, unknown>) => {
            vi.spyOn(stream._downloadManager, "loadFileAsync").mockImplementation(async (url: string) => {
                const key = Object.keys(metas).find((name) => url.endsWith(name))!;
                return new TextEncoder().encode(JSON.stringify(metas[key])).buffer;
            });
        };
        const codebook = new Array(256).fill(0.5);
        const sog = (count: number, version?: number, codebooks = true) => ({
            version,
            count,
            means: { shape: [count, 3] },
            ...(codebooks && version !== undefined && version >= 2 ? { scales: { codebook }, sh0: { codebook } } : {}),
        });

        it.each([undefined, 1, 2, 3])("admits version %s (legacy omitted version is 1)", async (version) => {
            const stream = makeDormantStream();
            loadMetadata(stream, { "fine-0/meta.json": sog(80, version), "base/meta.json": sog(10, version) });

            await stream._gatherCountsAsync([0, 1]);

            expect(stream._fileCounts.get(1)).toBe(10);
            expect(stream._fileMeta.has(1)).toBe(true);
        });

        it.each([4, 0, 1.5, "3"])("rejects unsupported version %j before recording counts", async (version) => {
            const stream = makeDormantStream();
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            loadMetadata(stream, { "fine-0/meta.json": sog(80, version as number), "base/meta.json": sog(10) });

            await stream._gatherCountsAsync([0, 1]);

            expect(stream._fileCounts.has(0)).toBe(false);
            expect(stream._fileMeta.has(0)).toBe(false);
            expect(stream._fileCounts.get(1)).toBe(10);
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("Unsupported SOG version"));
        });

        it.each([
            ["missing", undefined],
            ["short", { codebook: new Array(10).fill(0) }],
            ["non-finite", { codebook: new Array(256).fill(Number.NaN) }],
        ])("rejects v3 metadata with a %s codebook before recording counts", async (_name, scales) => {
            const stream = makeDormantStream();
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const bad = { ...sog(80, 3), scales };
            loadMetadata(stream, { "fine-0/meta.json": bad, "base/meta.json": sog(10, 3) });

            await stream._gatherCountsAsync([0, 1]);

            expect(stream._fileCounts.has(0)).toBe(false);
            expect(stream._fileMeta.has(0)).toBe(false);
            expect(stream._fileCounts.get(1)).toBe(10);
            expect(warn).toHaveBeenCalledWith(expect.stringMatching(/codebook/));
        });

        it("fails startup for a required coarse v3 source with bad codebooks before sizing", async () => {
            const stream = makeDormantStream();
            vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            loadMetadata(stream, { "fine-0/meta.json": sog(80), "base/meta.json": sog(10, 3, false) });
            const sizing = vi.spyOn(stream, "_resolveMinimumResidentSplats");

            await expect(GaussianSplattingStream.prototype["_streamAllAsync" as keyof GaussianSplattingStream].call(stream)).rejects.toThrow(/required coarse metadata/);
            expect(sizing).not.toHaveBeenCalled();
        });

        it("rejects a v3 split pack with bad codebooks and falls back to the source interval", () => {
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const rangePack = vi.fn().mockReturnValue({ sogData: sog(10, 3, false), subRootUrl: "" });
            const stream = makeDormantStream(makeMetadata(), { rangePack, rangeResidency: true });

            expect(stream._resolveSplitPack(5, { file: 1, offset: 0, count: 10 }, sog(100))).toBeNull();
            expect(warn).toHaveBeenCalledWith(expect.stringMatching(/unusable.*codebook/));
        });

        it("fails startup for an unsupported required coarse source before sizing", async () => {
            const stream = makeDormantStream();
            vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            loadMetadata(stream, { "fine-0/meta.json": sog(80), "base/meta.json": sog(10, 99) });
            const sizing = vi.spyOn(stream, "_resolveMinimumResidentSplats");

            await expect(GaussianSplattingStream.prototype["_streamAllAsync" as keyof GaussianSplattingStream].call(stream)).rejects.toThrow(/required coarse metadata/);
            expect(sizing).not.toHaveBeenCalled();
        });

        it("rejects a split pack with an unsupported version and falls back to the source interval", () => {
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const rangePack = vi.fn().mockReturnValue({ sogData: sog(10, 99), subRootUrl: "" });
            const stream = makeDormantStream(makeMetadata(), { rangePack, rangeResidency: true });

            expect(stream._resolveSplitPack(5, { file: 1, offset: 0, count: 10 }, sog(100))).toBeNull();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("Unsupported SOG version"));

            rangePack.mockReturnValue({ sogData: sog(10), subRootUrl: "" });
            expect(stream._resolveSplitPack(5, { file: 1, offset: 0, count: 10 }, sog(100))).not.toBeNull();
        });
    });

    it("does not publish a file whose decoded positions could not be applied", async () => {
        const stream = makeDormantStream(makeMetadata());
        const residency = new GaussianSplattingResidencyController(100, 0, vi.fn());
        stream._residency = residency;
        stream._workBuffer = { decodeAsync: vi.fn().mockResolvedValue(undefined), dispose: vi.fn() };
        stream._splatPositions = new Float32Array(400);
        stream._fileCounts.set(1, 10);
        stream._fileMeta.set(1, { sogData: { count: 10 }, subRootUrl: "" });
        stream._baseFileIds.add(1);
        vi.spyOn(Sog, "ParseSogMetaAsTextures").mockResolvedValue({ sogTextures: makePack() } as any);
        vi.spyOn(stream, "_applyDecodedPositionsAsync").mockResolvedValue(false);
        const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

        await expect(stream._decodeFileAsync(1)).resolves.toBe(false);

        expect(stream._decodedFiles.has(1)).toBe(false);
        expect(residency.has(1)).toBe(false);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/positions.*file 1/i));
    });

    it("completes decode cleanup when disposal clears residency during an in-flight decode", async () => {
        const stream = makeDormantStream(makeMetadata());
        let releaseDecode!: () => void;
        const decodePending = new Promise<void>((resolve) => {
            releaseDecode = resolve;
        });
        stream._residency = new GaussianSplattingResidencyController(100, 0, vi.fn());
        const workBuffer = { decodeAsync: vi.fn(() => decodePending), dispose: vi.fn() };
        stream._workBuffer = workBuffer;
        stream._splatPositions = new Float32Array(400);
        stream._fileCounts.set(1, 10);
        stream._fileMeta.set(1, { sogData: { count: 10 }, subRootUrl: "" });
        vi.spyOn(Sog, "ParseSogMetaAsTextures").mockResolvedValue({ sogTextures: makePack() } as any);

        const decoding = stream._decodeFileAsync(1);
        await vi.waitFor(() => expect(stream._workBuffer.decodeAsync).toHaveBeenCalled());
        stream.dispose();
        releaseDecode();

        await expect(decoding).resolves.toBe(false);
        expect(workBuffer.dispose).toHaveBeenCalledOnce();
    });

    it("decodes and exposes the full coarse layer before requesting fine metadata", async () => {
        const metadata = makeMetadata(40);
        Object.assign(metadata, { count: 1 });
        const stream = makeDormantStream(metadata, { decodeSh: true, maxResidentSplats: 1000 });
        vi.spyOn(stream, "_setExternalWorkBuffer").mockImplementation(() => {});
        const events: string[] = [];
        let releaseFineMetadata!: () => void;
        const fineMetadataPending = new Promise<void>((resolve) => {
            releaseFineMetadata = resolve;
        });
        vi.spyOn(stream, "_gatherCountsAsync").mockImplementation(async (fileIds: number[]) => {
            if (fileIds.length === 1 && fileIds[0] === 40) {
                events.push("coarse-metadata");
                stream._fileCounts.set(40, 400);
                stream._fileMeta.set(40, { sogData: { count: 400 }, subRootUrl: "" });
                return 0;
            }
            events.push("fine-metadata");
            await fineMetadataPending;
            return 0;
        });
        vi.spyOn(stream, "_decodeFileAsync").mockImplementation(async (fileId: number) => {
            events.push(`decode-${fileId}`);
            stream._decodedFiles.add(fileId);
            for (const node of stream._leafNodes) {
                if (node.lods[String(node.baseLod)].file === fileId) {
                    node.activeLod = node.baseLod;
                    node.activeFile = fileId;
                }
            }
            return true;
        });

        const streaming = stream._streamAllAsync();
        await vi.waitFor(() => expect(events).toContain("fine-metadata"));

        expect(events).toEqual(["coarse-metadata", "decode-40", "fine-metadata"]);
        expect(stream._baseLayerReady).toBe(true);
        expect(stream._leafNodes.every((node: any) => node.activeLod === node.baseLod)).toBe(true);
        expect(stream._streamShDegree).toBe(4);
        expect(stream._shTextureCount).toBe(5);
        expect(stream._isLoadingIdle()).toBe(false);

        releaseFineMetadata();
        await streaming;
        expect(stream._isLoadingIdle()).toBe(true);
    });

    // The atlas is reserved before the palette texture gives the exact degree
    it.each([
        ["bands", { bands: 2 }, 2, 2],
        ["a shape of one channel, degree 1", { shape: [10, 3] }, 1, 1],
        ["a shape of one channel, degree 2", { shape: [10, 8] }, 2, 2],
        ["a shape of one channel, degree 3", { shape: [10, 15] }, 3, 3],
        ["a shape of all channels, degree 1", { shape: [10, 9] }, 1, 1],
        ["a shape of all channels, degree 2", { shape: [10, 24] }, 2, 2],
        ["a shape of all channels, degree 3", { shape: [10, 45] }, 3, 3],
        ["neither bands nor shape", {}, 4, 5],
        ["an invalid shape", { shape: [10, -1] }, 0, 0],
        ["too many bands", { bands: 100 }, 4, 5],
    ])("reserves the SH storage of a file with %s", async (_description, shN, shDegree, shTextureCount) => {
        const stream = makeDormantStream(makeMetadata(), { decodeSh: true });
        const meta = { count: 10, shN: { files: ["centroids.webp", "labels.webp"], ...shN } };
        vi.spyOn(stream._downloadManager, "loadFileAsync").mockResolvedValue(new TextEncoder().encode(JSON.stringify(meta)).buffer);

        await stream._gatherCountsAsync([0, 1]);

        expect(stream._streamShDegree).toBe(shDegree);
        expect(stream._shTextureCount).toBe(shTextureCount);
    });

    it("does not signal coarse readiness when required source metadata is missing", async () => {
        const stream = makeDormantStream();
        vi.spyOn(stream, "_gatherCountsAsync").mockResolvedValue(0);
        const allocateSpy = vi.spyOn(stream, "_setExternalWorkBuffer");

        await expect(stream._streamAllAsync()).rejects.toThrow(/required coarse metadata/);

        expect(stream._baseLayerReady).toBe(false);
        expect(allocateSpy).not.toHaveBeenCalled();
    });

    it("reports failed environment position application without publishing its range", async () => {
        const stream = makeDormantStream();
        stream._environmentRange = { offset: 1, count: 10 };
        stream._environmentFiles = new Map();
        stream._workBuffer = { decodeAsync: vi.fn().mockResolvedValue(undefined), dispose: vi.fn() };
        const pack = makePack();
        vi.spyOn(Sog, "ParseSogMetaAsTextures").mockResolvedValue({ sogTextures: pack } as any);
        vi.spyOn(stream, "_applyDecodedPositionsAsync").mockResolvedValue(false);
        const rangesSpy = vi.spyOn(stream, "_sinkSetActiveRanges");
        const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

        await stream._decodeEnvironmentAsync();

        expect(stream._environmentRange).toBeNull();
        expect(rangesSpy).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/positions.*environment/i));
        expect(pack.meansTextureL.dispose).toHaveBeenCalledOnce();
    });

    it.each(["positions", "parse", "decode", "success"])("reclaims unsuccessful environment allocations and pins only usable data (%s)", async (outcome) => {
        const stream = makeDormantStream(makeMetadata(), { maxResidentSplats: 91 });
        vi.spyOn(stream, "_setExternalWorkBuffer").mockImplementation(() => {});
        vi.spyOn(stream, "_gatherCountsAsync").mockImplementation(async () => {
            stream._fileCounts.set(0, 80);
            stream._fileCounts.set(1, 40);
            stream._fileMeta.set(0, { sogData: { count: 80 }, subRootUrl: "" });
            stream._fileMeta.set(1, { sogData: { count: 40 }, subRootUrl: "" });
            stream._environmentFiles = new Map();
            return 50;
        });
        vi.spyOn(Sog, "ParseSogMetaAsTextures").mockImplementation(async () => {
            if (outcome === "parse") {
                throw new Error("environment parsing failed");
            }
            if (outcome === "decode") {
                vi.spyOn(stream._workBuffer, "decodeAsync").mockRejectedValueOnce(new Error("environment decoding failed"));
            }
            return { sogTextures: makePack() } as any;
        });
        vi.spyOn(stream, "_applyDecodedPositionsAsync").mockResolvedValue(outcome === "success");
        vi.spyOn(stream, "_decodeFileAsync").mockImplementation(async (fileId: number) => {
            stream._residency.pin(fileId, stream._fileCounts.get(fileId));
            stream._decodedFiles.add(fileId);
            stream._applyDesiredLods();
            return true;
        });
        vi.spyOn(Logger, "Warn").mockImplementation(() => {});

        await stream._streamAllAsync();

        const residency: GaussianSplattingResidencyController = stream._residency;
        expect(stream._baseLayerReady).toBe(true);
        if (outcome === "success") {
            residency.free(-1);
            expect(residency.has(-1)).toBe(true);
            expect(residency.freeSize).toBe(0);
        } else {
            expect(stream._environmentRange).toBeNull();
            expect(residency.has(-1)).toBe(false);
            expect(residency.freeSize).toBe(50);
            expect(residency.allocate(0, 50)).not.toBeNull();
        }
    });

    it.each(["metadata", "decode"])("disposes standalone streams when required coarse %s fails", async (failure) => {
        startupSpy.mockRestore();
        vi.spyOn(GaussianSplattingStream.prototype as any, "_gatherCountsAsync").mockImplementation(async function (this: any, fileIds: number[]) {
            if (failure === "decode") {
                for (const fileId of fileIds) {
                    this._fileCounts.set(fileId, 100);
                    this._fileMeta.set(fileId, { sogData: { count: 100 }, subRootUrl: "" });
                }
            }
            return 0;
        });
        vi.spyOn(GaussianSplattingStream.prototype as any, "_setExternalWorkBuffer").mockImplementation(() => {});
        vi.spyOn(GaussianSplattingStream.prototype as any, "_decodeFileAsync").mockResolvedValue(false);
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
        const stream = new GaussianSplattingStream("failed", makeMetadata(), "", scene) as any;
        const disposeSpy = vi.spyOn(stream, "dispose");

        await vi.waitFor(() => expect(stream.isDisposed()).toBe(true));

        expect(disposeSpy).toHaveBeenCalledOnce();
        expect(scene.meshes).not.toContain(stream);
        expect(stream._workBuffer).toBeNull();
        expect(stream._residency).toBeNull();
    });

    it("disposes a standalone stream when its tree contains no renderable splats", async () => {
        startupSpy.mockRestore();
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
        const metadata: ISOGLODMetadata = {
            lodLevels: 1,
            filenames: [],
            tree: { bound: { min: [0, 0, 0], max: [1, 1, 1] }, children: [] },
        };
        const stream = new GaussianSplattingStream("empty", metadata, "", scene) as any;

        await vi.waitFor(() => expect(stream.isDisposed()).toBe(true));

        expect(scene.meshes).not.toContain(stream);
        expect(stream._baseLayerReady).toBe(false);
        expect(stream._workBuffer).toBeNull();
        expect(stream._residency).toBeNull();
    });

    it("caps an all-coarse stream at its complete source size even above the progressive metadata threshold", async () => {
        const metadata: ISOGLODMetadata = {
            lodLevels: 1,
            filenames: Array.from({ length: 40 }, (_, file) => `${file}/meta.json`),
            tree: {
                bound: { min: [0, 0, 0], max: [40, 1, 1] },
                children: Array.from({ length: 40 }, (_, file) => ({
                    bound: { min: [file, 0, 0], max: [file + 1, 1, 1] },
                    lods: { "0": { file, offset: 0, count: 10 } },
                })),
            },
        };
        const stream = makeDormantStream(metadata);
        vi.spyOn(stream, "_setExternalWorkBuffer").mockImplementation(() => {});
        vi.spyOn(stream, "_gatherCountsAsync").mockImplementation(async (fileIds: number[]) => {
            for (const fileId of fileIds) {
                stream._fileCounts.set(fileId, 10);
                stream._fileMeta.set(fileId, { sogData: { count: 10 }, subRootUrl: "" });
            }
            return 0;
        });
        vi.spyOn(stream, "_decodeFileAsync").mockImplementation(async (fileId: number) => {
            stream._decodedFiles.add(fileId);
            stream._applyDesiredLods();
            return true;
        });

        await stream._streamAllAsync();

        expect(stream.minimumResidentSplats).toBe(401);
        expect(stream.residentSplatBudget).toBe(401);
    });

    it("keeps the minimum pending until the coarse metadata promise resolves", async () => {
        const stream = makeDormantStream();
        let releaseMetadata!: () => void;
        const metadataPending = new Promise<void>((resolve) => {
            releaseMetadata = resolve;
        });
        vi.spyOn(stream, "_setExternalWorkBuffer").mockImplementation(() => {});
        vi.spyOn(stream, "_gatherCountsAsync").mockImplementation(async () => {
            await metadataPending;
            stream._fileCounts.set(1, 100);
            stream._fileMeta.set(1, { sogData: { count: 100 }, subRootUrl: "" });
            return 0;
        });
        vi.spyOn(stream, "_decodeFileAsync").mockImplementation(async (fileId: number) => {
            stream._decodedFiles.add(fileId);
            stream._applyDesiredLods();
            return true;
        });

        expect(stream.minimumResidentSplats).toBe(0);
        const streaming = stream._streamAllAsync();
        await Promise.resolve();
        expect(stream.minimumResidentSplats).toBe(0);
        releaseMetadata();
        await streaming;
        expect(stream.minimumResidentSplats).toBe(101);
    });

    it("clamps a large finite MB request to device capacity when finer source counts are unknown", () => {
        const stream = makeDormantStream(makeMetadata(), { memoryBudgetMb: Number.MAX_SAFE_INTEGER });
        stream._fileCounts.set(1, 100);
        stream._resolveMinimumResidentSplats([1], 0);

        expect(stream._resolveResidentBudget(null, 100)).toBe(2048 * 2048);
    });

    it.each([0.5, Number.MIN_VALUE])("raises a positive fractional residency request %s to the coarse minimum", (maxResidentSplats) => {
        const stream = makeDormantStream(makeMetadata(), { maxResidentSplats });
        stream._fileCounts.set(1, 100);
        stream._resolveMinimumResidentSplats([1], 0);

        expect(stream._resolveResidentBudget(901, 100)).toBe(101);
    });
});
