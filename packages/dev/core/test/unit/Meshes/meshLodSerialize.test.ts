import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import "core/Loading/Plugins/babylonFileLoader";
import { AppendSceneAsync, ImportAnimationsAsync, ImportMeshAsync, LoadAssetContainerAsync, LoadSceneAsync } from "core/Loading/sceneLoader";
import "core/Materials/colorCurves";
import { Vector3 } from "core/Maths/math.vector";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { CreateSphere } from "core/Meshes/Builders/sphereBuilder";
import { Mesh } from "core/Meshes/mesh";
import "core/Meshes/instancedMesh";
import { Logger } from "core/Misc/logger";
import { SceneSerializer } from "core/Misc/sceneSerializer";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";

describe("Mesh LOD serialization", () => {
    let engine: NullEngine;
    let scene: Scene;
    let high: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        high = CreateSphere("high", { segments: 8 }, scene);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        engine.dispose();
    });

    function Copy(serialized: any): any {
        return JSON.parse(JSON.stringify(serialized));
    }

    function ToUrl(serialized: any): string {
        return "data:" + JSON.stringify(serialized);
    }

    // Each path loads a file in a scene that is first filled by `prepare`, and returns the meshes added to the scene.
    type LoadPath = (serialized: any, prepare?: (target: Scene) => void) => Promise<AbstractMesh[]>;
    function LoadInScene(load: (url: string, target: Scene) => Promise<unknown>): LoadPath {
        return async (serialized, prepare) => {
            const target = new Scene(engine);
            prepare?.(target);
            const existing = target.meshes.slice();
            await load(ToUrl(serialized), target);
            return target.meshes.filter((mesh) => !existing.includes(mesh));
        };
    }
    const fullLoadPaths: Record<string, LoadPath> = {
        LoadScene: async (serialized, prepare) => {
            let existing: AbstractMesh[] = [];
            engine.onNewSceneAddedObservable.addOnce((target) => {
                prepare?.(target);
                existing = target.meshes.slice();
            });
            const loaded = await LoadSceneAsync(ToUrl(serialized), engine);
            return loaded.meshes.filter((mesh) => !existing.includes(mesh));
        },
        AppendScene: LoadInScene(async (url, target) => await AppendSceneAsync(url, target)),
        ImportMesh: LoadInScene(async (url, target) => await ImportMeshAsync(url, target)),
        LoadAssetContainer: LoadInScene(async (url, target) => (await LoadAssetContainerAsync(url, target)).addAllToScene()),
    };
    // This one disposes the meshes of the file after it copied the animations
    const loadPaths: Record<string, LoadPath> = { ...fullLoadPaths, ImportAnimations: LoadInScene(async (url, target) => await ImportAnimationsAsync(url, target)) };
    const fullPathNames = Object.keys(fullLoadPaths);
    const pathNames = Object.keys(loadPaths);

    const probedDistances = [1.5, 10, 50, 60, 80, 100, 200, 250, 500];

    // For each distance, the number of vertices of every mesh that is drawn. The LOD meshes are not drawn on their own.
    function DrawnVertices(meshes: AbstractMesh[]): number[][] {
        const camera = new FreeCamera("probe", Vector3.Zero(), meshes[0].getScene());
        const drawn = probedDistances.map((distance) => {
            camera.position.z = -distance;
            camera.computeWorldMatrix();
            const vertices = meshes.filter((mesh) => !mesh.isBlocked).map((mesh) => mesh.getLOD(camera)?.getTotalVertices() ?? 0);
            return vertices.filter((count) => count > 0).sort((a, b) => a - b);
        });
        camera.dispose();
        return drawn;
    }

    function DescribeLods(mesh: AbstractMesh) {
        const { useLODScreenCoverage } = mesh as Mesh;
        const levels = mesh.isAnInstance ? [] : (mesh as Mesh).getLODLevels().map((level) => [level.distanceOrScreenCoverage, level.mesh]);
        return { useLODScreenCoverage, master: mesh._masterMesh, levels };
    }

    async function ExpectSameLodsAsync(): Promise<Mesh> {
        const expected = DrawnVertices(scene.meshes);
        const serialized = SceneSerializer.Serialize(scene);

        let loaded: AbstractMesh[] = [];
        for (const path of fullPathNames) {
            loaded = await fullLoadPaths[path](serialized);
            expect(DrawnVertices(loaded), path).toEqual(expected);
        }
        return loaded.find((mesh) => mesh.name === "high") as Mesh;
    }

    it("keeps the LOD meshes and the culling distance", async () => {
        high.addLODLevel(50, CreateSphere("mid", { segments: 4 }, scene));
        high.addLODLevel(80, CreateSphere("low", { segments: 2 }, scene));
        high.addLODLevel(200, null);
        expect(new Set(DrawnVertices(scene.meshes).map(String)).size).toBe(4);

        await ExpectSameLodsAsync();
    });

    it("keeps a culling distance without LOD meshes", async () => {
        high.addLODLevel(200, null);

        await ExpectSameLodsAsync();
    });

    it("keeps a culled range that is closer than a LOD mesh", async () => {
        high.addLODLevel(50, null);
        high.addLODLevel(80, CreateSphere("low", { segments: 2 }, scene));

        await ExpectSameLodsAsync();
    });

    it("keeps the first of two levels at the same distance", async () => {
        high.addLODLevel(50, CreateSphere("mid", { segments: 4 }, scene));
        high.addLODLevel(50, CreateSphere("low", { segments: 2 }, scene));

        await ExpectSameLodsAsync();
    });

    it("keeps LOD meshes that share an id", async () => {
        high.addLODLevel(50, CreateSphere("low", { segments: 4 }, scene));
        high.addLODLevel(80, CreateSphere("low", { segments: 2 }, scene));

        await ExpectSameLodsAsync();
    });

    it("keeps the levels that use the screen coverage", async () => {
        high.useLODScreenCoverage = true;
        high.addLODLevel(0.5, CreateSphere("mid", { segments: 4 }, scene));
        high.addLODLevel(0.0001, CreateSphere("low", { segments: 2 }, scene));
        high.addLODLevel(0.00001, null);
        expect(new Set(DrawnVertices(scene.meshes).map(String)).size).toBe(4);

        const loaded = await ExpectSameLodsAsync();
        expect(loaded.useLODScreenCoverage).toBe(true);
    });

    it("keeps thresholds that are not finite and their order", async () => {
        const thresholds = [50, NaN, 80, Infinity, 200, -Infinity];
        thresholds.forEach((threshold, index) => high.addLODLevel(threshold, index % 2 ? null : CreateSphere("low" + index, { segments: 1 + index }, scene)));
        // Changing a threshold does not sort the levels again
        high.getLODLevels()[0].distanceOrScreenCoverage = 10;

        const loaded = await ExpectSameLodsAsync();
        const describe = (mesh: Mesh) => mesh.getLODLevels().map((level) => [level.distanceOrScreenCoverage, level.mesh?.name]);
        expect(describe(loaded)).toEqual(describe(high));
    });

    it("skips a LOD mesh that is not in the file", async () => {
        const low = CreateSphere("low", { segments: 2 }, scene);
        high.addLODLevel(50, low);
        high.addLODLevel(200, null);
        const serialized = SceneSerializer.SerializeMesh(high);
        expect(serialized.meshes).toHaveLength(1);

        // An unrelated mesh with the same id, or the original one, must not be used instead.
        high.removeLODLevel(low);
        const container = await LoadAssetContainerAsync(ToUrl(serialized), scene);

        expect((container.meshes[0] as Mesh).getLODLevels()).toEqual([{ distanceOrScreenCoverage: 200, mesh: null }]);
        expect(low._masterMesh).toBeNull();
    });

    it("does not use a unique id that several objects of the file have", async () => {
        const low = CreateSphere("low", { segments: 2 }, scene);
        high.addLODLevel(50, low);
        new FreeCamera("camera", Vector3.Zero(), scene);
        const serialized = Copy(SceneSerializer.Serialize(scene));

        // Only the meshes count
        serialized.cameras[0].uniqueId = low.uniqueId;
        for (const path of fullPathNames) {
            expect(DrawnVertices(await fullLoadPaths[path](serialized)), path).toEqual(DrawnVertices(scene.meshes));
        }

        // Such as in two files that were merged by hand
        serialized.meshes.push(...[4, 3].map((segments, index) => ({ ...serialized.meshes[index], id: "other", lodLevels: undefined })));
        for (const path of fullPathNames) {
            const loaded = await fullLoadPaths[path](serialized);
            expect(
                loaded.map((mesh) => (mesh as Mesh).getLODLevels().length + (mesh._masterMesh ? 1 : 0)),
                path
            ).toEqual([0, 0, 0, 0]);
        }
    });

    it("never makes a mesh its own LOD mesh", async () => {
        high.addLODLevel(50, high);
        const serialized = SceneSerializer.Serialize(scene);

        for (const path of fullPathNames) {
            const loaded = await fullLoadPaths[path](serialized);
            expect(DescribeLods(loaded[0]), path).toEqual({ useLODScreenCoverage: false, master: null, levels: [] });
        }
    });

    it("does not write anything for a mesh without LOD", () => {
        high.useLODScreenCoverage = true;

        expect(Object.keys(high.serialize()).filter((key) => /lod/i.test(key))).toEqual([]);
    });

    it("removes the levels from an object that is written again", async () => {
        const low = CreateSphere("low", { segments: 2 }, scene);
        const withoutLod = JSON.stringify(high.serialize());
        high.addLODLevel(50, low);
        const serialized = high.serialize();
        expect(JSON.stringify(serialized)).not.toBe(withoutLod);

        high.removeLODLevel(low);
        high.serialize(serialized);

        expect(JSON.stringify(serialized)).toBe(withoutLod);
        const file = SceneSerializer.Serialize(scene);
        file.meshes[0] = serialized;
        const addedLods = vi.spyOn(Mesh.prototype, "getLODLevels");
        for (const path of pathNames) {
            addedLods.mockClear();
            await loadPaths[path](file);
            expect(
                addedLods.mock.results.flatMap((result) => result.value),
                path
            ).toEqual([]);
        }
    });

    describe("files with lodMeshIds", () => {
        function WithoutLod(serializedMesh: any): any {
            return Object.fromEntries(Object.entries(serializedMesh).filter(([key]) => !/lod/i.test(key)));
        }

        // As written by exporters
        function OldFormat(mesh: Mesh, lodMeshIds: string[], lodDistances: number[]): any {
            return { ...WithoutLod(Copy(mesh.serialize())), lodMeshIds, lodDistances };
        }

        // Also sees the links to the meshes that ImportAnimations disposes
        function SpyLinks() {
            const links: { master: Mesh; distance: number; lod: Nullable<Mesh> }[] = [];
            const addLODLevel = Mesh.prototype.addLODLevel;
            vi.spyOn(Mesh.prototype, "addLODLevel").mockImplementation(function (this: Mesh, distance, lod) {
                links.push({ master: this, distance, lod });
                return addLODLevel.call(this, distance, lod);
            });
            return links;
        }

        it.each(pathNames)("uses the mesh that was already in the scene when it has the id of its main mesh (%s)", async (path) => {
            high.id = "low";
            const file = SceneSerializer.Serialize(scene);
            file.meshes[0] = OldFormat(high, ["low"], [50]);

            let existing!: Mesh;
            const links = SpyLinks();
            const loaded = await loadPaths[path](file, (target) => {
                existing = CreateSphere("low", { segments: 2 }, target);
            });

            expect(links).toHaveLength(1);
            expect(links[0].distance).toBe(50);
            expect(links[0].master).not.toBe(existing);
            expect(links[0].lod).toBe(existing);
            if (path in fullLoadPaths) {
                expect(DrawnVertices(loaded)[3]).toEqual([existing.getTotalVertices()]);
            }
        });

        it.each(pathNames)("uses the first mesh with the id, which can be an instance (%s)", async (path) => {
            CreateSphere("source", { segments: 3 }, scene).createInstance("low");
            CreateSphere("low", { segments: 2 }, scene);
            const file = SceneSerializer.Serialize(scene);
            file.meshes[0] = OldFormat(high, ["low"], [50]);

            const links = SpyLinks();
            await loadPaths[path](file);

            expect(links.map(({ master, distance, lod }) => [master.id, distance, lod?.id, lod?.isAnInstance])).toEqual([["high", 50, "low", true]]);
        });

        it.each(pathNames)("uses a mesh that is loaded after its main mesh was parsed (%s)", async (path) => {
            const file = SceneSerializer.SerializeMesh(CreateSphere("low", { segments: 2 }, scene));
            const serialized = OldFormat(high, ["low"], [50]);

            let parsed!: Mesh;
            const loaded = await loadPaths[path](file, (target) => {
                parsed = Mesh.Parse(serialized, target, "");
            });

            expect(parsed.getLODLevels()).toEqual([{ distanceOrScreenCoverage: 50, mesh: path in fullLoadPaths ? loaded[0] : expect.any(Mesh) }]);
        });

        it.each(fullPathNames)("keeps the LOD meshes of a new file when an older mesh waits for the same id (%s)", async (path) => {
            high.addLODLevel(50, CreateSphere("low", { segments: 2 }, scene));
            const waiting = OldFormat(high, ["low"], [50]);

            const loaded = await fullLoadPaths[path](SceneSerializer.Serialize(scene), (target) => {
                Mesh.Parse(waiting, target, "");
            });

            expect(DrawnVertices(loaded)).toEqual(DrawnVertices(scene.meshes));
        });

        it("loads the ids and distances", async () => {
            CreateSphere("mid", { segments: 4 }, scene);
            CreateSphere("low", { segments: 2 }, scene);
            const file = SceneSerializer.Serialize(scene);
            file.meshes[0] = { ...OldFormat(high, ["mid", "missing", "low"], [50, 60, 80, 200]), lodCoverages: [0.4, 0.3, 0.2, 0.1] };

            const loaded = (await fullLoadPaths.LoadScene(file))[0] as Mesh;

            expect(loaded.useLODScreenCoverage).toBe(false);
            expect(loaded.getLODLevels().map((level) => [level.distanceOrScreenCoverage, level.mesh?.name])).toEqual([
                [200, undefined],
                [80, "low"],
                [50, "mid"],
            ]);
        });

        it("keeps the rules of both formats for random sequences", async () => {
            let seed = 1;
            const random = (count: number) => {
                seed = (seed * 48271) % 2147483647;
                return seed % count;
            };
            // Importing a part of a file warns about the materials that are not in it.
            vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const thresholds = [NaN, Infinity, -Infinity, -5, 0, 0.00001, 0.0001, 0.5, 50, 80, 200];
            const ids = ["high", "low0", "low1"];

            // The meshes linked by an old file. A LOD mesh found by id is always the first one of the scene.
            const linked = new Set<Nullable<AbstractMesh>>();
            const addLODLevel = Mesh.prototype.addLODLevel;
            let history = "";
            let loading = false;
            vi.spyOn(Mesh.prototype, "addLODLevel").mockImplementation(function (this: Mesh, distance, lod) {
                if (loading) {
                    linked.add(this).add(lod);
                    expect(lod && lod.getScene().meshes.find((mesh) => mesh.id === lod.id), history).toBe(lod);
                }
                return addLODLevel.call(this, distance, lod);
            });

            const createFile = () => {
                const source = new Scene(engine);
                // Several meshes share an id, as the ones made by `simplify`.
                const mains = [5, 6].map((segments) => CreateSphere("high", { segments }, source));
                const lods = [2, 3, 4].map((segments) => CreateSphere("low" + (segments % 2), { segments }, source));
                if (random(2)) {
                    lods[0].createInstance(ids[random(3)]);
                }
                const reused = mains.map(() => ({}));
                for (let edit = 0; edit < 8; edit++) {
                    const index = random(mains.length);
                    const main = mains[index];
                    const threshold = thresholds[random(thresholds.length)];
                    const levels = main.getLODLevels();
                    switch (levels.length ? random(6) : 0) {
                        case 3:
                            main.removeLODLevel(levels[random(levels.length)].mesh);
                            break;
                        case 4:
                            main.useLODScreenCoverage = !main.useLODScreenCoverage;
                            break;
                        case 5:
                            levels[random(levels.length)].distanceOrScreenCoverage = threshold;
                            break;
                        default:
                            main.addLODLevel(threshold, lods.filter((mesh) => !mesh._masterMesh)[random(4)] ?? null);
                    }
                    expect(Copy(main.serialize(reused[index]))).toEqual(Copy(main.serialize()));
                }
                const serialized = Copy(SceneSerializer.Serialize(source));
                const old = Copy(serialized);
                old.meshes = old.meshes.map(WithoutLod);
                for (const mesh of old.meshes) {
                    if (mesh.id === "high" || !random(4)) {
                        mesh.lodMeshIds = [ids[random(3)], ids[random(3)]];
                        mesh.lodDistances = [50, 80, 200];
                    }
                }
                const file = { expected: DrawnVertices(source.meshes), serialized, old };
                source.dispose();
                return file;
            };

            for (let sequence = 0; sequence < 40; sequence++) {
                // Half of the sequences only use the new format
                const formats = sequence % 2 ? ["new"] : ["new", "old"];
                const files = [createFile(), createFile()];
                const target = new Scene(engine);
                const waiting = new Map<Mesh, string[]>();
                history = `sequence ${sequence}:`;
                linked.clear();

                for (let step = 0; step < 8; step++) {
                    const action = ["parse", "partial", ...pathNames][random(2 + pathNames.length)];
                    const format = formats[random(formats.length)];
                    const file = files[random(files.length)];
                    const serialized = format === "old" ? file.old : file.serialized;
                    history += ` ${action}(${format})`;

                    if (action === "parse") {
                        const mesh = serialized.meshes[random(5)];
                        const parsed = Mesh.Parse(mesh, target, "");
                        if (mesh.lodMeshIds) {
                            waiting.set(parsed, mesh.lodMeshIds);
                        }
                        continue;
                    }

                    const before = target.meshes.map((mesh) => ({ mesh, lods: DescribeLods(mesh) }));
                    const url = ToUrl(serialized);
                    loading = true;
                    if (action === "partial") {
                        await ImportMeshAsync(url, target, { meshNames: ids[random(3)] });
                    } else if (action === "LoadScene") {
                        const loaded = await fullLoadPaths.LoadScene(serialized);
                        if (format === "new") {
                            expect(DrawnVertices(loaded), history).toEqual(file.expected);
                        }
                    } else if (action === "AppendScene") {
                        await AppendSceneAsync(url, target);
                    } else if (action === "ImportMesh") {
                        await ImportMeshAsync(url, target);
                    } else if (action === "LoadAssetContainer") {
                        (await LoadAssetContainerAsync(url, target)).addAllToScene();
                    } else {
                        await ImportAnimationsAsync(url, target);
                    }
                    loading = false;

                    // Only the ids of an old file can change a mesh that was in the scene
                    for (const { mesh, lods } of before) {
                        if (!linked.has(mesh)) {
                            expect(DescribeLods(mesh), history).toEqual(lods);
                        }
                    }
                    if (action !== "LoadScene") {
                        for (const [mesh, waitingIds] of waiting) {
                            if (waitingIds.some((id) => target.getMeshById(id))) {
                                expect(linked.has(mesh), history).toBe(true);
                            }
                        }
                        waiting.clear();
                    }
                    const loaded = target.meshes.filter((mesh) => !before.some((entry) => entry.mesh === mesh));
                    if (format === "new" && fullPathNames.includes(action) && action !== "LoadScene" && !loaded.some((mesh) => linked.has(mesh))) {
                        expect(DrawnVertices(loaded), history).toEqual(file.expected);
                    }
                }
                target.dispose();
            }
        });
    });
});
