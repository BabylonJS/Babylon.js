import { AssetContainer } from "core/assetContainer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { ImageProcessingMixin } from "core/Materials/imageProcessing";
import { Material } from "core/Materials/material";
import { type MaterialDefines } from "core/Materials/materialDefines";
import { BeginMaterialDirtyBatch, EndMaterialDirtyBatch } from "core/Materials/materialDirtyBatch.functions";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { type InstancedMesh } from "core/Meshes/instancedMesh";
import { Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { CreateBoxVertexData } from "core/Meshes/Builders/boxBuilder";
import { SubMesh } from "core/Meshes/subMesh";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Engines/AbstractEngine/abstractEngine.renderPass";
import "core/Meshes/instancedMesh";
import "core/Meshes/thinInstanceMesh";

/** A mesh that keeps its material in its own field, without the mesh map (as GaussianSplattingMeshBase does) */
class OwnMaterialMesh extends Mesh {
    private _ownMaterial: Nullable<Material> = null;
    public override get material(): Nullable<Material> {
        return this._ownMaterial;
    }
    public override set material(value: Nullable<Material>) {
        this._ownMaterial = value;
    }
}

/** A mesh that resolves its render passes in an overridden getMaterialForRenderPass, without the per-pass material array */
class PassMaterialMesh extends Mesh {
    public passMaterials: { [renderPassId: number]: Material } = {};
    public override getMaterialForRenderPass(renderPassId: number): Material | undefined {
        return this.passMaterials?.[renderPassId];
    }
}

/** A submesh that resolves its material in an overridden getMaterial, whatever its rendering mesh holds */
class ResolverSubMesh extends SubMesh {
    public resolved: Nullable<Material> = null;
    public override getMaterial(): Nullable<Material> {
        return this.resolved;
    }
}

/**
 * Marking a material dirty must reach exactly the draw wrappers that resolve to it (SubMesh.getMaterial for their render
 * pass) among the scene's meshes, whatever the order of the material assignments that led there.
 */
describe("Material._markAllSubMeshesAsDirty", function () {
    let engine: Engine;
    let scene: Scene;
    let main: number;
    let passes: { [label: string]: number };

    beforeEach(function () {
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -20), scene);
        new HemisphericLight("light", Vector3.Up(), scene);
        main = engine.currentRenderPassId;
        passes = { p1: engine.createRenderPassId("p1"), p2: engine.createRenderPassId("p2") };
    });

    afterEach(async function () {
        await scene.whenReadyAsync(); // no shader left loading once the test ends
        engine.dispose();
    });

    const box = (name: string, material: Nullable<Material> = null) => {
        const mesh = MeshBuilder.CreateBox(name, {}, scene);
        mesh.material = material;
        return mesh;
    };

    /** Prepares the draw wrapper of every submesh of the mesh for the render pass, with the material it resolves to */
    const prepare = (mesh: AbstractMesh, renderPassId = main) => {
        const previous = engine.currentRenderPassId;
        engine.currentRenderPassId = renderPassId;
        for (const subMesh of mesh.subMeshes) {
            subMesh.getMaterial(true, renderPassId)?.isReadyForSubMesh(mesh, subMesh, false);
        }
        engine.currentRenderPassId = previous;
    };

    /** The draw wrappers left dirty by marking the material's textures dirty, as "mesh.subMeshIndex[@pass]" */
    const marked = (material: Material) => {
        const label = (passId: number) => (passId === main ? "" : "@" + Object.keys(passes).find((k) => passes[k] === passId));
        const wrappers: { id: string; defines: MaterialDefines }[] = [];
        for (const mesh of scene.meshes) {
            mesh.subMeshes?.forEach((subMesh, index) =>
                subMesh._drawWrappers.forEach((drawWrapper, passId) => {
                    const defines = drawWrapper?.defines as MaterialDefines;
                    if (defines?.markAllAsDirty) {
                        wrappers.push({ id: `${mesh.name}.${index}${label(passId)}`, defines });
                    }
                })
            );
        }
        wrappers.forEach((w) => w.defines.markAsProcessed());
        material.markAsDirty(Material.TextureDirtyFlag);
        return wrappers
            .filter((w) => w.defines.isDirty)
            .map((w) => w.id)
            .sort();
    };

    it("follows a render pass material that is set and then removed (the pass falls back to the mesh material)", () => {
        const a = new StandardMaterial("a", scene);
        const mesh = box("mesh", a);
        mesh.setMaterialForRenderPass(passes.p1, a);
        mesh.setMaterialForRenderPass(passes.p1, undefined);
        prepare(mesh);
        prepare(mesh, passes.p1);
        expect(marked(a)).toEqual(["mesh.0", "mesh.0@p1"]);
    });

    it("follows a material used by two render passes when one of them is removed", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const mesh = box("mesh", b);
        mesh.setMaterialForRenderPass(passes.p1, a);
        mesh.setMaterialForRenderPass(passes.p2, a);
        mesh.setMaterialForRenderPass(passes.p1, undefined);
        prepare(mesh);
        prepare(mesh, passes.p1);
        prepare(mesh, passes.p2);
        expect(marked(a)).toEqual(["mesh.0@p2"]);
        expect(marked(b)).toEqual(["mesh.0", "mesh.0@p1"]);
    });

    it("follows a render pass material that is replaced", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const c = new StandardMaterial("c", scene);
        const mesh = box("mesh", b);
        mesh.setMaterialForRenderPass(passes.p1, a);
        mesh.setMaterialForRenderPass(passes.p1, c);
        prepare(mesh, passes.p1);
        expect(marked(a)).toEqual([]);
        expect(marked(c)).toEqual(["mesh.0@p1"]);
    });

    it("follows the mesh material changing while a render pass still uses the old one", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const mesh = box("mesh", a);
        mesh.setMaterialForRenderPass(passes.p1, a);
        mesh.material = b;
        prepare(mesh);
        prepare(mesh, passes.p1);
        expect(marked(a)).toEqual(["mesh.0@p1"]);
        expect(marked(b)).toEqual(["mesh.0"]);
    });

    it("marks the submeshes of a multi-material that resolve to the material, in the mesh material or a render pass", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const multi = new MultiMaterial("multi", scene);
        multi.subMaterials.push(b, a);
        const withMulti = (name: string) => {
            const mesh = box(name);
            const vertexCount = mesh.getTotalVertices();
            mesh.subMeshes = [];
            new SubMesh(0, 0, vertexCount, 0, 18, mesh);
            new SubMesh(1, 0, vertexCount, 18, 18, mesh);
            return mesh;
        };
        const multiMesh = withMulti("multiMesh");
        multiMesh.material = multi;
        const passMulti = withMulti("passMulti");
        passMulti.material = b;
        passMulti.setMaterialForRenderPass(passes.p1, multi);
        for (const mesh of [multiMesh, passMulti]) {
            prepare(mesh);
            prepare(mesh, passes.p1);
        }
        expect(marked(a)).toEqual(["multiMesh.1", "multiMesh.1@p1", "passMulti.1@p1"]);
        expect(marked(b)).toEqual(["multiMesh.0", "multiMesh.0@p1", "passMulti.0", "passMulti.0@p1", "passMulti.1"]);
        expect(marked(multi)).toEqual([]);
    });

    it("marks the instances that render with their own submeshes", () => {
        const a = new StandardMaterial("a", scene);
        const source = box("source", a);
        const instance = source.createInstance("instance");
        (instance as InstancedMesh)._internalAbstractMeshDataInfo._actAsRegularMesh = true;
        prepare(source);
        prepare(instance);
        expect(marked(a)).toEqual(["instance.0", "source.0"]);
    });

    it("marks the meshes without material through the scene's default material", () => {
        const a = new StandardMaterial("a", scene);
        const noMaterial = box("noMaterial");
        const withA = box("withA", a);
        prepare(noMaterial);
        prepare(withA);
        expect(marked(scene.defaultMaterial)).toEqual(["noMaterial.0"]);
        expect(marked(a)).toEqual(["withA.0"]);
    });

    it("marks a mesh that keeps its material outside the mesh map", () => {
        const a = new StandardMaterial("a", scene);
        const own = new OwnMaterialMesh("own", scene);
        CreateBoxVertexData({}).applyToMesh(own);
        own.material = a;
        prepare(own);
        expect(a.getBindedMeshes()).toEqual([]);
        expect(marked(a)).toEqual(["own.0"]);
    });

    it("marks only the meshes in the scene, across removal and asset container cycles", () => {
        const a = new StandardMaterial("a", scene);
        const kept = box("kept", a);
        const removed = box("removed", a);
        const contained = box("contained", a);
        for (const mesh of [kept, removed, contained]) {
            prepare(mesh);
        }
        const container = new AssetContainer(scene);
        container.meshes.push(contained);

        scene.removeMesh(removed);
        container.removeAllFromScene();
        const detached = [removed, contained].map((mesh) => mesh.subMeshes[0]._drawWrappers[main]!.defines as MaterialDefines);
        detached.forEach((defines) => defines.markAsProcessed());
        expect(marked(a)).toEqual(["kept.0"]);
        expect(detached.map((defines) => defines.isDirty)).toEqual([false, false]);

        scene.addMesh(removed);
        container.addAllToScene();
        expect(marked(a)).toEqual(["contained.0", "kept.0", "removed.0"]);
    });

    it("marks a mesh that resolves a render pass in an overridden getMaterialForRenderPass", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const custom = new PassMaterialMesh("custom", scene);
        CreateBoxVertexData({}).applyToMesh(custom);
        custom.material = b;
        custom.passMaterials[passes.p1] = a;
        prepare(custom);
        prepare(custom, passes.p1);
        expect(custom._internalAbstractMeshDataInfo._materialForRenderPass).toBeUndefined();
        expect(marked(a)).toEqual(["custom.0@p1"]);
        expect(marked(b)).toEqual(["custom.0"]);
    });

    it("marks a submesh that resolves its material in an overridden getMaterial", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const mesh = box("custom", b);
        const source = mesh.subMeshes[0];
        mesh.subMeshes = [];
        const subMesh = new ResolverSubMesh(0, source.verticesStart, source.verticesCount, source.indexStart, source.indexCount, mesh);
        subMesh.resolved = a;
        prepare(mesh);
        expect(mesh.material).toBe(b);
        expect(marked(a)).toEqual(["custom.0"]);
        expect(marked(b)).toEqual([]);
    });

    it("reads only the render passes with a draw wrapper once a high render pass override is removed and the material reassigned", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const c = new StandardMaterial("c", scene);
        const mesh = box("mesh", a);
        const high = passes.p2 + 100000; // render pass ids only grow
        mesh.setMaterialForRenderPass(high, c);
        mesh.setMaterialForRenderPass(high, undefined);
        mesh.material = b; // resets the draw cache
        prepare(mesh);
        const info = mesh._internalAbstractMeshDataInfo;
        expect(info._materialForRenderPass.length).toBe(high + 1);
        expect(mesh.subMeshes[0]._drawWrappers.length).toBe(main + 1);

        let reads = 0;
        info._materialForRenderPass = new Proxy(info._materialForRenderPass, {
            get(target, key, receiver) {
                if (typeof key === "string" && /^\d+$/.test(key)) {
                    reads++;
                }
                return Reflect.get(target, key, receiver);
            },
        });
        expect(marked(a)).toEqual([]);
        expect(reads).toBeLessThanOrEqual(main + 1);
        expect(marked(b)).toEqual(["mesh.0"]);
        expect(marked(c)).toEqual([]);
    });

    it("bounds dirty-filter scans by the override table when a high draw-wrapper pass exists without a prepass renderer", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const c = new StandardMaterial("c", scene);
        const mesh = box("mesh", a);
        mesh.setMaterialForRenderPass(passes.p1, b);
        const high = passes.p2 + 100000;
        prepare(mesh);
        prepare(mesh, high);
        const subMesh = mesh.subMeshes[0];
        expect(subMesh._drawWrappers.length).toBe(high + 1);
        const info = mesh._internalAbstractMeshDataInfo;
        expect(info._materialForRenderPass.length).toBe(passes.p1 + 1);

        let wrapperReads = 0;
        subMesh._drawWrappers = new Proxy(subMesh._drawWrappers, {
            get(target, key, receiver) {
                if (typeof key === "string" && /^\d+$/.test(key)) {
                    wrapperReads++;
                }
                return Reflect.get(target, key, receiver);
            },
        });
        expect(marked(c)).toEqual([]);
        expect(wrapperReads).toBeLessThanOrEqual(passes.p1 + 1);
    });

    it("does not resolve the passes of submeshes whose rendering mesh cannot use the material", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const meshes = [box("withA", a), box("withB1", b), box("withB2", b)];
        for (const mesh of meshes) {
            prepare(mesh);
            prepare(mesh, passes.p1);
        }
        const getMaterial = vi.spyOn(SubMesh.prototype, "getMaterial");
        expect(marked(a)).toEqual(["withA.0", "withA.0@p1"]);
        expect(getMaterial.mock.contexts.map((subMesh) => (subMesh as SubMesh).getMesh().name)).toEqual(["withA", "withA"]);
        getMaterial.mockRestore();
    });

    /**
     * The draw wrappers that the walk of the scene marks for the material: those of the scene's submeshes whose render pass resolves to it,
     * with defines it can mark and its material context. Resolving the passes first applies the draw cache resets of SubMesh.getMaterial
     * (a multi-material whose sub-material changed), so that the marking that follows finds the same draw wrappers whichever path it takes.
     */
    const expected = (material: Material) => {
        const label = (passId: number) => (passId === main ? "" : "@" + Object.keys(passes).find((k) => passes[k] === passId));
        const ids: string[] = [];
        for (const mesh of scene.meshes) {
            mesh.subMeshes?.forEach((subMesh, index) => {
                for (let passId = 0; passId < subMesh._drawWrappers.length; passId++) {
                    if (!subMesh._drawWrappers[passId] || subMesh.getMaterial(true, passId) !== material) {
                        continue;
                    }
                    const drawWrapper = subMesh._drawWrappers[passId]; // read again: resolving the pass can reset it
                    if ((drawWrapper?.defines as MaterialDefines)?.markAllAsDirty && drawWrapper.materialContext === material._materialContext) {
                        ids.push(`${mesh.name}.${index}${label(passId)}`);
                    }
                }
            });
        }
        return [...new Set(ids)].sort();
    };

    /** The defines of the draw wrappers of the scene's submeshes that can be marked, by "mesh.subMeshIndex[@pass]" */
    const liveDefines = () => {
        const label = (passId: number) => (passId === main ? "" : "@" + Object.keys(passes).find((k) => passes[k] === passId));
        const defines = new Map<string, MaterialDefines>();
        for (const mesh of scene.meshes) {
            mesh.subMeshes?.forEach((subMesh, index) =>
                subMesh._drawWrappers.forEach((drawWrapper, passId) => {
                    if ((drawWrapper?.defines as MaterialDefines)?.markAllAsDirty) {
                        defines.set(`${mesh.name}.${index}${label(passId)}`, drawWrapper.defines as MaterialDefines);
                    }
                })
            );
        }
        return defines;
    };

    const flagNames = ["_areTexturesDirty", "_areLightsDirty", "_areFresnelDirty", "_areMiscDirty", "_areAttributesDirty", "_arePrePassDirty"] as const;
    const flagValues = [
        Material.TextureDirtyFlag,
        Material.LightDirtyFlag,
        Material.FresnelDirtyFlag,
        Material.MiscDirtyFlag,
        Material.AttributesDirtyFlag,
        Material.PrePassDirtyFlag,
    ];
    /** The flags of the material at this index: a different combination for each index (bit i of index + 1 selects flag i) */
    const flagBits = (index: number) => (index + 1) & 63;
    const flagsOf = (bits: number) => flagValues.reduce((flags, value, i) => ((bits >> i) & 1 ? flags | value : flags), 0);
    const bitsOf = (defines: MaterialDefines) => flagNames.reduce((bits, name, i) => (defines[name] ? bits | (1 << i) : bits), 0);

    /** Makes the markings in one batch, applied when it ends */
    const inBatch = (mark: () => void) => {
        BeginMaterialDirtyBatch();
        try {
            mark();
        } finally {
            EndMaterialDirtyBatch();
        }
    };

    /**
     * Marks each material with its own dirty flags in one batch, as the observers of the materials mark them on an image processing change.
     * Returns the flags each draw wrapper got, as "id: bits"
     */
    const markedTogether = (materials: Material[], defines = liveDefines()) => {
        defines.forEach((d) => d.markAsProcessed());
        inBatch(() => materials.forEach((m, i) => m.markAsDirty(flagsOf(flagBits(i)))));
        return [...defines]
            .filter(([, d]) => bitsOf(d))
            .map(([id, d]) => `${id}: ${bitsOf(d)}`)
            .sort();
    };

    /**
     * Checks the markings of every material of the scene, made together during an image processing change and then one after the other,
     * against the walk of the scene for each material
     */
    const expectSameAsWalk = (step: string) => {
        const materials = [...scene.materials];
        for (let round = 0; round < 2; round++) {
            const bits = new Map<string, number>();
            materials.forEach((material, i) => expected(material).forEach((id) => bits.set(id, (bits.get(id) ?? 0) | flagBits(i))));
            const walk = [...bits].map(([id, b]) => `${id}: ${b}`).sort();
            expect(markedTogether(materials), `${step}: together, round ${round}`).toEqual(walk);
        }
        for (const material of materials) {
            const walk = expected(material);
            expect(marked(material), `${step}: ${material.name}`).toEqual(walk);
        }
    };

    describe("marks the same draw wrappers as the walk of the scene, over a sequence of changes", () => {
        it("as materials are assigned, reassigned and removed, in the mesh and in render passes, and meshes are disposed", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const c = new StandardMaterial("c", scene);
            const m1 = box("m1", a);
            const m2 = box("m2", b);
            const m3 = box("m3");
            for (const mesh of [m1, m2, m3]) {
                prepare(mesh);
            }
            expect(scene.materials).toContain(scene.defaultMaterial);
            expectSameAsWalk("prepared");
            expect(marked(a)).toEqual(["m1.0"]); // positive control

            m1.material = b;
            expectSameAsWalk("m1 reassigned");
            prepare(m1);
            expectSameAsWalk("m1 prepared with b");
            expect(marked(b)).toEqual(["m1.0", "m2.0"]);

            m1.material = null;
            prepare(m1);
            expectSameAsWalk("m1 without material");
            expect(marked(scene.defaultMaterial)).toEqual(["m1.0", "m3.0"]);

            m2.setMaterialForRenderPass(passes.p1, a);
            prepare(m2, passes.p1);
            expectSameAsWalk("render pass material set");
            m2.setMaterialForRenderPass(passes.p1, c);
            expectSameAsWalk("render pass material replaced");
            prepare(m2, passes.p1);
            expectSameAsWalk("replaced render pass material prepared");
            expect(marked(c)).toEqual(["m2.0@p1"]);
            m2.setMaterialForRenderPass(passes.p1, undefined);
            prepare(m2, passes.p1);
            expectSameAsWalk("render pass material removed");
            expect(marked(b)).toEqual(["m2.0", "m2.0@p1"]);

            const oldDefault = scene.defaultMaterial;
            scene.defaultMaterial = new StandardMaterial("newDefault", scene);
            // m1 and m3 keep the draw wrappers prepared by the old default material, and resolve to the new one
            expectSameAsWalk("default material replaced");
            expect(marked(scene.defaultMaterial)).toEqual(["m1.0", "m3.0"]);
            expect(marked(oldDefault)).toEqual([]);

            m1.dispose();
            expectSameAsWalk("m1 disposed");
            b.dispose();
            expectSameAsWalk("b disposed");
        });

        it("as a multi-material changes", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const c = new StandardMaterial("c", scene);
            const multi = new MultiMaterial("multi", scene);
            multi.subMaterials.push(b, a);
            const mesh = box("mesh");
            const vertexCount = mesh.getTotalVertices();
            mesh.subMeshes = [];
            new SubMesh(0, 0, vertexCount, 0, 18, mesh);
            new SubMesh(1, 0, vertexCount, 18, 18, mesh);
            mesh.material = multi;
            const plain = box("plain", c);
            const passOnly = box("passOnly", new StandardMaterial("d", scene)); // the multi-material only in a render pass
            passOnly.setMaterialForRenderPass(passes.p1, multi);
            const all = () => {
                for (const m of [mesh, plain, passOnly]) {
                    prepare(m);
                    prepare(m, passes.p1);
                }
            };
            all();
            expectSameAsWalk("prepared");
            expect(marked(a)).toEqual(["mesh.1", "mesh.1@p1"]);

            plain.setMaterialForRenderPass(passes.p1, multi);
            all();
            expectSameAsWalk("multi-material in a render pass");

            // In place: the multi-material is not told. Marking c resolves the passes of the submeshes using the multi-material, which drops
            // the draw wrappers prepared by the replaced sub-material (SubMesh.getMaterial), after marking them
            multi.subMaterials[0] = c;
            multi.subMaterials[1] = c;
            expect(marked(c)).toEqual(["mesh.0", "mesh.0@p1", "mesh.1", "mesh.1@p1", "passOnly.0@p1", "plain.0", "plain.0@p1"]);
            expect(mesh.subMeshes[1]._drawWrappers[main]).toBeUndefined();
            expect(passOnly.subMeshes[0]._drawWrappers[passes.p1]).toBeUndefined();
            multi.subMaterials[0] = b;
            expectSameAsWalk("sub-material replaced in place");
            all();
            expectSameAsWalk("replaced sub-material prepared");
            expect(marked(c)).toEqual(["mesh.1", "mesh.1@p1", "plain.0"]);

            // In place again, then every material marked together. One after the other, the first marking (a, flags 1) resolves the passes
            // of the multi-material and drops their draw wrappers: it marks those that resolve to a, and the later markings find none (mesh.1
            // now resolves to b). plain.0 (c, flags 3) and passOnly.0 (d, flags 5) are live
            multi.subMaterials[0] = a;
            multi.subMaterials[1] = b;
            expect(markedTogether([a, b, c, multi, scene.getMaterialByName("d")!])).toEqual([
                "mesh.0: 1",
                "mesh.0@p1: 1",
                "passOnly.0: 5",
                "passOnly.0@p1: 1",
                "plain.0: 3",
                "plain.0@p1: 1",
            ]);
            expect(mesh.subMeshes[1]._drawWrappers[main]).toBeUndefined();
            expect(mesh.subMeshes[1]._drawWrappers[passes.p1]).toBeUndefined();
            multi.subMaterials[0] = b;
            multi.subMaterials[1] = c;
            all();
            expectSameAsWalk("sub-materials restored");

            multi.subMaterials.push(a);
            mesh.subMeshes[0].materialIndex = 2;
            expectSameAsWalk("material index changed");
            all();
            expectSameAsWalk("material index prepared");
            expect(marked(a)).toEqual(["mesh.0", "mesh.0@p1"]);

            mesh.material = b;
            plain.setMaterialForRenderPass(passes.p1, undefined);
            all();
            expectSameAsWalk("multi-material replaced by a material");
            mesh.material = multi;
            plain.setMaterialForRenderPass(passes.p1, multi);
            all();
            expectSameAsWalk("multi-material assigned again, and to a render pass");
            expect(marked(a)).toEqual(["mesh.0", "mesh.0@p1"]);
            expect(marked(b)).toEqual(["passOnly.0@p1", "plain.0@p1"]);
        });

        it("as instances and thin instances render with the source mesh's material", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const source = box("source", a);
            const instance = source.createInstance("instance");
            instance._internalAbstractMeshDataInfo._actAsRegularMesh = true;
            const thin = box("thin", a);
            engine.getCaps().instancedArrays = true; // NullEngine does not report it, and thin instances need it
            thin.thinInstanceAdd(Matrix.Identity());
            thin.thinInstanceAdd(Matrix.Translation(2, 0, 0));
            expect(thin.thinInstanceCount).toBe(2);
            for (const mesh of [source, instance, thin]) {
                prepare(mesh);
            }
            prepare(instance, passes.p1);
            expectSameAsWalk("prepared");
            expect(marked(a)).toEqual(["instance.0", "instance.0@p1", "source.0", "thin.0"]);

            source.material = b;
            // the source's submeshes lose their draw wrappers and the instance unbinds its effect in the current pass, but the instance keeps
            // the draw wrapper prepared by a in the other pass, which now resolves to b
            expectSameAsWalk("source material replaced");
            expect(marked(b)).toEqual(["instance.0@p1"]);
            prepare(source);
            prepare(instance);
            expectSameAsWalk("source and instance prepared with b");
            expect(marked(b)).toEqual(["instance.0", "instance.0@p1", "source.0"]);

            source.setMaterialForRenderPass(passes.p1, a);
            // only the source's draw wrapper of the pass is reset: the instance's resolves to a
            expectSameAsWalk("render pass material of the source set");
            expect(marked(a)).toEqual(["instance.0@p1", "thin.0"]);

            instance.dispose();
            expectSameAsWalk("instance disposed");
            expect(marked(b)).toEqual(["source.0"]);
        });

        it("as meshes are added to and removed from the scene, also by changing scene.meshes or mesh.subMeshes directly", () => {
            const a = new StandardMaterial("a", scene);
            const kept = box("kept", a);
            const removed = box("removed", a);
            const contained = box("contained", a);
            const late = box("late");
            scene.removeMesh(late);
            late.material = a;
            for (const mesh of [kept, removed, contained, late]) {
                prepare(mesh);
            }
            expectSameAsWalk("prepared, one mesh not yet in the scene");
            expect(marked(a)).toEqual(["contained.0", "kept.0", "removed.0"]);

            scene.addMesh(late);
            expectSameAsWalk("mesh added");
            expect(marked(a)).toEqual(["contained.0", "kept.0", "late.0", "removed.0"]);

            scene.removeMesh(removed);
            const container = new AssetContainer(scene);
            container.meshes.push(contained);
            container.removeAllFromScene();
            expectSameAsWalk("meshes removed");
            expect(marked(a)).toEqual(["kept.0", "late.0"]);
            scene.addMesh(removed);
            container.addAllToScene();
            expectSameAsWalk("meshes added back");

            scene.meshes.splice(scene.meshes.indexOf(kept), 1); // as LightingVolume does
            expectSameAsWalk("mesh spliced out of scene.meshes");
            expect(marked(a)).toEqual(["contained.0", "late.0", "removed.0"]);
            scene.meshes.push(kept);
            expectSameAsWalk("mesh pushed back into scene.meshes");
            const meshes = scene.meshes;
            scene.meshes = [kept]; // as screenshot tools do with a render list
            expectSameAsWalk("scene.meshes replaced");
            expect(marked(a)).toEqual(["kept.0"]);
            scene.meshes = meshes;
            expectSameAsWalk("scene.meshes restored");

            const reordered = [...scene.meshes].reverse();
            scene.meshes.length = 0;
            scene.meshes.push(...reordered);
            expectSameAsWalk("scene.meshes reordered in place");

            // one mesh leaves the scene and another one, prepared while it was out, takes its place at the end of scene.meshes
            const b = new StandardMaterial("b", scene);
            const last = box("last", b);
            prepare(last);
            scene.removeMesh(contained);
            expectSameAsWalk("before the swap");
            expect(scene.meshes[scene.meshes.length - 1]).toBe(last);
            scene.removeMesh(last);
            scene.addMesh(contained);
            expectSameAsWalk("mesh removed and another added");
            expect(marked(a)).toEqual(["contained.0", "kept.0", "late.0", "removed.0"]);

            const lateDefines = late.subMeshes[0]._drawWrappers[main]!.defines as MaterialDefines;
            late.subMeshes = [];
            lateDefines.markAsProcessed();
            expectSameAsWalk("submeshes dropped from mesh.subMeshes");
            expect(marked(a)).toEqual(["contained.0", "kept.0", "removed.0"]);
            expect(lateDefines.isDirty).toBe(false);
        });

        it("as meshes and submeshes that resolve their material themselves change it", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const c = new StandardMaterial("c", scene);
            const custom = new PassMaterialMesh("custom", scene);
            CreateBoxVertexData({}).applyToMesh(custom);
            custom.material = b;
            custom.passMaterials[passes.p1] = a;
            const resolverMesh = box("resolver", b);
            const source = resolverMesh.subMeshes[0];
            resolverMesh.subMeshes = [];
            const resolver = new ResolverSubMesh(0, source.verticesStart, source.verticesCount, source.indexStart, source.indexCount, resolverMesh);
            resolver.resolved = a;
            const own = new OwnMaterialMesh("own", scene);
            CreateBoxVertexData({}).applyToMesh(own);
            own.material = a;
            for (const mesh of [custom, resolverMesh, own]) {
                prepare(mesh);
                prepare(mesh, passes.p1);
            }
            expectSameAsWalk("prepared");
            expect(marked(a)).toEqual(["custom.0@p1", "own.0", "own.0@p1", "resolver.0", "resolver.0@p1"]);

            // none of these tells the scene: the draw wrappers keep the defines prepared by a, and resolve to c
            custom.passMaterials[passes.p1] = c;
            resolver.resolved = c;
            own.material = c;
            expectSameAsWalk("resolved materials changed");
            expect(marked(c)).toEqual(["custom.0@p1", "own.0", "own.0@p1", "resolver.0", "resolver.0@p1"]);
            expect(marked(a)).toEqual([]);
        });
    });

    it("marks the image processing defines of every prepared submesh on an exposure change", () => {
        const materials = [0, 1, 2].map((i) => new StandardMaterial("m" + i, scene));
        const meshes = [0, 1, 2, 3, 4, 5].map((i) => box("b" + i, materials[i % 3]));
        for (const mesh of meshes) {
            prepare(mesh);
        }
        const defines = meshes.map((mesh) => mesh.subMeshes[0]._drawWrappers[main]!.defines as MaterialDefines);
        for (let exposure = 2; exposure < 5; exposure++) {
            defines.forEach((d) => d.markAsProcessed());
            scene.imageProcessingConfiguration.exposure = exposure;
            expect(defines.map((d) => d._areImageProcessingDirty)).toEqual(meshes.map(() => true));
        }
    });

    describe("marks the same draw wrappers as the walk of the scene when the scene changes behind its back", () => {
        it("when a mesh gets back the submesh array it had", () => {
            const a = new StandardMaterial("a", scene);
            const mesh = box("mesh", a);
            const other = box("other", a);
            prepare(mesh);
            prepare(other);
            expectSameAsWalk("prepared");
            const saved = mesh.subMeshes; // as a renderer swapping the submeshes of a mesh for a pass does
            mesh.subMeshes = [];
            expectSameAsWalk("submeshes swapped out");
            mesh.subMeshes = saved;
            expectSameAsWalk("submeshes restored");
            expect(markedTogether([a])).toEqual(["mesh.0: 1", "other.0: 1"]);
        });

        it("when an element of scene.meshes is replaced", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const kept = box("kept", a);
            const replaced = box("replaced", b);
            const outside = box("outside", a);
            [kept, replaced, outside].forEach((mesh) => prepare(mesh));
            scene.removeMesh(outside);
            expectSameAsWalk("one mesh out of the scene");
            scene.meshes[scene.meshes.indexOf(replaced)] = outside;
            expectSameAsWalk("element replaced");
            expect(markedTogether([a, b])).toEqual(["kept.0: 1", "outside.0: 1"]);
        });

        it("when a mesh that keeps its material itself is given one after rendering without", () => {
            const a = new StandardMaterial("a", scene);
            const own = new OwnMaterialMesh("own", scene);
            CreateBoxVertexData({}).applyToMesh(own);
            prepare(own); // with the default material
            expectSameAsWalk("prepared without material");
            own.material = a; // the draw wrapper keeps the defines of the default material, and resolves to a
            expectSameAsWalk("material set");
            expect(markedTogether([a])).toEqual(["own.0: 1"]);
        });

        it("when the submeshes of a mesh are released", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const mesh = box("mesh", a);
            const other = box("other", b);
            prepare(mesh);
            prepare(other);
            const released = liveDefines().get("mesh.0")!;
            mesh.releaseSubMeshes();
            released.markAsProcessed();
            expectSameAsWalk("submeshes released");
            expect(markedTogether([a, b])).toEqual(["other.0: 2"]);
            expect(released.isDirty).toBe(false);
        });

        it("reads only the render passes with a draw wrapper of a sparse render pass table", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const c = new StandardMaterial("c", scene);
            const mesh = box("mesh", a);
            const high = passes.p2 + 100000; // render pass ids only grow
            mesh.setMaterialForRenderPass(high, c);
            mesh.setMaterialForRenderPass(high, undefined);
            prepare(mesh);
            const info = mesh._internalAbstractMeshDataInfo;
            expect(info._materialForRenderPass.length).toBe(high + 1);

            let reads = 0;
            info._materialForRenderPass = new Proxy(info._materialForRenderPass, {
                get(target, key, receiver) {
                    if (typeof key === "string" && /^\d+$/.test(key)) {
                        reads++;
                    }
                    return Reflect.get(target, key, receiver);
                },
            });
            expect(markedTogether([a, b, c])).toEqual(["mesh.0: 1"]);
            // a few reads per marking for the one pass with a draw wrapper, whatever the length of the table
            expect(reads).toBeLessThan(100);
        });
    });

    it("walks the scene once for an image processing change, not once per material", () => {
        const materials: StandardMaterial[] = [];
        const meshes: Mesh[] = [];
        for (let i = 0; i < 40; i++) {
            if (i % 2 === 0) {
                materials.push(new StandardMaterial("m" + i, scene));
            }
            meshes.push(box("b" + i, materials[materials.length - 1]));
            prepare(meshes[i]);
        }
        const defines = [...liveDefines().values()];
        expect(defines.length).toBe(40);
        defines.forEach((d) => d.markAsProcessed());
        const versions = materials.map((m) => m._drawCacheVersion);

        const filter = vi.spyOn(SubMesh.prototype, "_mayRenderWithMaterial");
        const resolve = vi.spyOn(SubMesh.prototype, "getMaterial");
        scene.imageProcessingConfiguration.exposure = 2; // the 20 materials mark their submeshes
        const visits = filter.mock.calls.length + resolve.mock.calls.length;
        filter.mockRestore();
        resolve.mockRestore();

        // One walk checks and resolves the 40 submeshes once (80); one walk per material checks the 40 submeshes for each of the 20 materials (800)
        expect(visits).toBe(80);
        expect(defines.map((d) => d._areImageProcessingDirty)).toEqual(defines.map(() => true));
        // the bookkeeping of each marking is done when it is made, as without the batch
        expect(materials.map((m) => m._drawCacheVersion)).toEqual(versions.map((v) => v + 1));
        const filterAll = vi.spyOn(SubMesh.prototype, "_mayRenderWithMaterial");
        const resolveAll = vi.spyOn(SubMesh.prototype, "getMaterial");
        scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag);
        const visitsAll = filterAll.mock.calls.length + resolveAll.mock.calls.length;
        filterAll.mockRestore();
        resolveAll.mockRestore();
        expect(visitsAll).toBe(80);
        expect(materials.map((m) => m._drawCacheVersion)).toEqual(versions.map((v) => v + 2));
        expect(defines.map((d) => d._areTexturesDirty)).toEqual(defines.map(() => true));
    });

    it("marks the materials of an image processing change even when an observer of the change throws", () => {
        const materials = [0, 1].map((i) => new StandardMaterial("m" + i, scene));
        const meshes = [0, 1].map((i) => box("b" + i, materials[i]));
        meshes.forEach((mesh) => prepare(mesh));
        const defines = [...liveDefines().values()];
        defines.forEach((d) => d.markAsProcessed());

        const throwing = scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            throw new Error("observer");
        });
        expect(() => (scene.imageProcessingConfiguration.exposure = 3)).toThrow("observer");
        scene.imageProcessingConfiguration.onUpdateParameters.remove(throwing);
        expect(defines.map((d) => d._areImageProcessingDirty)).toEqual([true, true]);

        // and marking is immediate again afterwards
        materials[0].markAsDirty(Material.TextureDirtyFlag);
        expect(defines.map((d) => d._areTexturesDirty)).toEqual([true, false]);
    });

    it("does not resolve the passes of the other materials' submeshes when a batch marks one material", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const meshes = [box("withA", a), box("withB1", b), box("withB2", b)];
        for (const mesh of meshes) {
            prepare(mesh);
        }
        const defines = liveDefines();
        defines.forEach((d) => d.markAsProcessed());
        const getMaterial = vi.spyOn(SubMesh.prototype, "getMaterial");
        inBatch(() => a.markAsDirty(Material.TextureDirtyFlag));
        expect(getMaterial.mock.contexts.map((subMesh) => (subMesh as SubMesh).getMesh().name)).toEqual(["withA"]);
        getMaterial.mockRestore();
        expect([...defines].filter(([, d]) => d._areTexturesDirty).map(([id]) => id)).toEqual(["withA.0"]);
    });

    describe("never leaves markings pending while other code runs", () => {
        it("marks a material before an observer of the image processing change registered after it removes its mesh", () => {
            const a = new StandardMaterial("a", scene);
            const mesh = box("mesh", a);
            prepare(mesh);
            const defines = liveDefines().get("mesh.0")!;
            defines.markAsProcessed();
            const observer = scene.imageProcessingConfiguration.onUpdateParameters.add(() => scene.removeMesh(mesh));
            scene.imageProcessingConfiguration.exposure = 2;
            scene.imageProcessingConfiguration.onUpdateParameters.remove(observer);
            scene.addMesh(mesh);
            expect(defines._areImageProcessingDirty).toBe(true);
        });

        it("lets an observer of the image processing change registered after the materials see them marked", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = [...liveDefines().values()];
            defines.forEach((d) => d.markAsProcessed());
            let seen: boolean[] = [];
            // an observer that renders at once needs the defines marked
            const observer = scene.imageProcessingConfiguration.onUpdateParameters.add(() => (seen = defines.map((d) => d._areImageProcessingDirty)));
            scene.imageProcessingConfiguration.exposure = 2;
            scene.imageProcessingConfiguration.onUpdateParameters.remove(observer);
            expect(seen).toEqual([true, true]);
        });

        it("marks at once what an observer of the image processing change marks", () => {
            const a = new StandardMaterial("a", scene);
            const mesh = box("mesh", a);
            prepare(mesh);
            const defines = liveDefines().get("mesh.0")!;
            defines.markAsProcessed();
            let seen = false;
            const observer = scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
                a.markAsDirty(Material.TextureDirtyFlag);
                seen = defines._areTexturesDirty;
            });
            scene.imageProcessingConfiguration.exposure = 2;
            scene.imageProcessingConfiguration.onUpdateParameters.remove(observer);
            expect(seen).toBe(true);
        });
    });

    it("does not read the draw wrapper table of submeshes that cannot resolve to the marked materials", () => {
        const a = new StandardMaterial("a", scene);
        const b = new StandardMaterial("b", scene);
        const c = new StandardMaterial("c", scene);
        const meshes = [box("withA", a), box("withB", b), box("unrelated", c)];
        meshes.forEach((mesh) => prepare(mesh));
        // every submesh's draw wrapper table gets as many entries as after drawing in a pass with a high id
        meshes.forEach((mesh) => mesh.subMeshes.forEach((sub) => (sub._drawWrappers.length = passes.p2 + 100001)));
        const subMesh = meshes[2].subMeshes[0];
        expect(subMesh._drawWrappers.length).toBe(passes.p2 + 100001);

        let reads = 0;
        subMesh._drawWrappers = new Proxy(subMesh._drawWrappers, {
            get(target, key, receiver) {
                if (typeof key === "string" && /^\d+$/.test(key)) {
                    reads++;
                }
                return Reflect.get(target, key, receiver);
            },
        });
        const defines = liveDefines();
        defines.forEach((d) => d.markAsProcessed());
        reads = 0;
        inBatch(() => [a, b].forEach((material) => material.markAsDirty(Material.TextureDirtyFlag)));
        expect(reads).toBe(0);
        expect([...defines].filter(([, d]) => d._areTexturesDirty).map(([id]) => id)).toEqual(["withA.0", "withB.0"]);
    });

    it("allocates nothing to mark a material outside a batch", () => {
        const a = new StandardMaterial("a", scene);
        const mesh = box("mesh", a);
        prepare(mesh);
        const callbacks = (Material as unknown as { _DirtyCallbackArray: unknown[] })._DirtyCallbackArray;
        const slice = vi.spyOn(callbacks, "slice");
        a.markAsDirty(Material.TextureDirtyFlag);
        expect(slice).not.toHaveBeenCalled();
        slice.mockRestore();
        expect(liveDefines().get("mesh.0")!._areTexturesDirty).toBe(true);
    });

    describe("never defers a marking across code that is not Material's own", () => {
        it("marks the materials of a nested notification before the observer that made it goes on", () => {
            const a = new StandardMaterial("a", scene);
            const mesh = box("mesh", a);
            prepare(mesh);
            const defines = liveDefines().get("mesh.0")!;
            const configuration = scene.imageProcessingConfiguration;
            let nested = false;
            // registered before the material, with a mask that the nested notification leaves out
            const observer = configuration.onUpdateParameters.add(
                () => {
                    defines.markAsProcessed();
                    configuration.onUpdateParameters.notifyObservers(configuration, 2); // the material's observer has the default mask
                    nested = defines._areImageProcessingDirty;
                    scene.removeMesh(mesh);
                },
                1,
                true
            );
            configuration.exposure = 2;
            configuration.onUpdateParameters.remove(observer);
            scene.addMesh(mesh);
            expect(nested).toBe(true);
            expect(defines._areImageProcessingDirty).toBe(true);
        });

        it("marks at once a material that overrides how it marks its image processing defines", () => {
            let seen = false;
            let onMarked = () => {};
            class OverridingMaterial extends StandardMaterial {
                protected override _markAllSubMeshesAsImageProcessingDirty() {
                    super._markAllSubMeshesAsImageProcessingDirty();
                    onMarked();
                }
            }
            const a = new OverridingMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines();
            defines.forEach((d) => d.markAsProcessed());
            onMarked = () => {
                seen = defines.get("withA.0")!._areImageProcessingDirty;
                scene.removeMesh(meshes[0]);
            };
            scene.imageProcessingConfiguration.exposure = 2;
            scene.addMesh(meshes[0]);
            expect(seen).toBe(true);
            expect([...defines.values()].map((d) => d._areImageProcessingDirty)).toEqual([true, true]);
        });

        it("marks at once a material that overrides markAsDirty, in markAllMaterialsAsDirty", () => {
            let seen: boolean[] = [];
            let onMarked = () => {};
            class OverridingMaterial extends StandardMaterial {
                public override markAsDirty(flag: number) {
                    super.markAsDirty(flag);
                    onMarked();
                }
            }
            const a = new StandardMaterial("a", scene);
            const b = new OverridingMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines();
            defines.forEach((d) => d.markAsProcessed());
            onMarked = () => {
                // a, marked before b, is marked too
                seen = [...defines.values()].map((d) => d._areTexturesDirty);
                scene.removeMesh(meshes[1]);
            };
            scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag);
            scene.addMesh(meshes[1]);
            expect(seen).toEqual([true, true]);
            expect([...defines.values()].map((d) => d._areTexturesDirty)).toEqual([true, true]);
        });

        it("marks each material selected by the predicate of markAllMaterialsAsDirty before it is called for the next one", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines();
            defines.forEach((d) => d.markAsProcessed());
            scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag, (material) => {
                if (material === b) {
                    scene.removeMesh(meshes[0]);
                }
                return true;
            });
            scene.addMesh(meshes[0]);
            expect([...defines.values()].map((d) => d._areTexturesDirty)).toEqual([true, true]);
        });

        it("marks the materials selected before a predicate of markAllMaterialsAsDirty throws", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines();
            defines.forEach((d) => d.markAsProcessed());
            expect(() =>
                scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag, (material) => {
                    if (material === b) {
                        throw new Error("predicate");
                    }
                    return true;
                })
            ).toThrow("predicate");
            expect([...defines.values()].map((d) => d._areTexturesDirty)).toEqual([true, false]);
        });
    });

    it("does not batch the observer of an image processing mixin over a class that is no material", () => {
        class Plain {}
        const owner = new (ImageProcessingMixin(Plain))();
        owner._attachImageProcessingConfiguration(scene.imageProcessingConfiguration);
        let later = false;
        const observer = scene.imageProcessingConfiguration.onUpdateParameters.add(() => (later = true));
        expect(() => (scene.imageProcessingConfiguration.exposure = 2)).not.toThrow();
        scene.imageProcessingConfiguration.onUpdateParameters.remove(observer);
        expect(later).toBe(true);
    });

    describe("never defers a marking across getScene or scene code that is not Babylon's own", () => {
        /** A material whose getScene runs code of its own, armed by the test */
        class SceneHookMaterial extends StandardMaterial {
            public onGetScene: Nullable<() => void> = null;
            public override getScene() {
                this.onGetScene?.();
                return super.getScene();
            }
        }

        it("marks a material whose getScene removes its mesh after its marking, in markAllMaterialsAsDirty", () => {
            const a = new SceneHookMaterial("a", scene);
            const mesh = box("mesh", a);
            prepare(mesh);
            const defines = liveDefines().get("mesh.0")!;
            defines.markAsProcessed();
            let calls = 0;
            // markAsDirty calls getScene three times: to check the dirty mechanism, to mark the submeshes, and to reset the cached material
            a.onGetScene = () => {
                if (++calls === 3) {
                    scene.removeMesh(mesh);
                }
            };
            scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag);
            a.onGetScene = null;
            scene.addMesh(mesh);
            expect(calls).toBe(3);
            expect(defines._areTexturesDirty).toBe(true);
        });

        it("marks a material before the getScene of the next material removes its mesh, on an image processing change", () => {
            const a = new StandardMaterial("a", scene);
            const b = new SceneHookMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines().get("withA.0")!;
            defines.markAsProcessed();
            b.onGetScene = () => {
                b.onGetScene = null;
                scene.removeMesh(meshes[0]);
            };
            scene.imageProcessingConfiguration.exposure = 2;
            b.onGetScene = null;
            scene.addMesh(meshes[0]);
            expect(defines._areImageProcessingDirty).toBe(true);
        });

        it("marks a material before a resetCachedMaterial of the scene's own removes its mesh, in markAllMaterialsAsDirty", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines().get("withA.0")!;
            defines.markAsProcessed();
            const resetCachedMaterial = scene.resetCachedMaterial;
            scene.resetCachedMaterial = () => {
                scene.resetCachedMaterial = resetCachedMaterial; // once, after a has been marked
                scene.removeMesh(meshes[0]);
            };
            scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag);
            scene.addMesh(meshes[0]);
            expect(defines._areTexturesDirty).toBe(true);
        });

        it("marks a material before a scene subclass's resetCachedMaterial removes its mesh, in markAllMaterialsAsDirty", () => {
            let onReset: Nullable<() => void> = null;
            class HookScene extends Scene {
                public override resetCachedMaterial() {
                    onReset?.();
                    super.resetCachedMaterial();
                }
            }
            const hookScene = new HookScene(engine);
            new FreeCamera("camera", new Vector3(0, 0, -20), hookScene);
            const a = new StandardMaterial("a", hookScene);
            const b = new StandardMaterial("b", hookScene);
            const meshes = [a, b].map((material, i) => {
                const mesh = MeshBuilder.CreateBox("b" + i, {}, hookScene);
                mesh.material = material;
                material.isReadyForSubMesh(mesh, mesh.subMeshes[0], false);
                return mesh;
            });
            const defines = meshes[0].subMeshes[0]._drawWrappers[main]!.defines as MaterialDefines;
            defines.markAsProcessed();
            onReset = () => {
                onReset = null; // once, after a has been marked
                hookScene.removeMesh(meshes[0]);
            };
            hookScene.markAllMaterialsAsDirty(Material.TextureDirtyFlag);
            hookScene.addMesh(meshes[0]);
            expect(defines._areTexturesDirty).toBe(true);
        });

        it("still walks the scene once for stock materials", () => {
            const materials = [0, 1, 2].map((i) => new StandardMaterial("m" + i, scene));
            materials.forEach((material, i) => prepare(box("b" + i, material)));
            expect(materials.map((material) => material._canDeferImageProcessingDirty() && material._canDeferMarkAsDirty())).toEqual([true, true, true]);
            const hooked = new SceneHookMaterial("hooked", scene);
            expect(hooked._canDeferImageProcessingDirty() || hooked._canDeferMarkAsDirty()).toBe(false);
        });
    });

    describe("runs no accessor to check whether a marking can be deferred", () => {
        it("marks a material before the getScene accessor of the next one throws, in markAllMaterialsAsDirty", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines();
            defines.forEach((d) => d.markAsProcessed());
            Object.defineProperty(b, "getScene", {
                configurable: true,
                get: () => {
                    throw new Error("getScene");
                },
            });
            try {
                expect(() => scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag)).toThrow("getScene");
            } finally {
                delete (b as unknown as { getScene?: unknown }).getScene;
            }
            expect([...defines].filter(([, d]) => d._areTexturesDirty).map(([id]) => id)).toEqual(["withA.0"]);
        });

        it("marks a material before an accessor of the next one runs, on an image processing change", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines().get("withA.0")!;
            defines.markAsProcessed();
            const seen: boolean[] = [];
            const method = Material.prototype["_markAllSubMeshesAsImageProcessingDirty" as keyof Material];
            Object.defineProperty(b, "_markAllSubMeshesAsImageProcessingDirty", {
                configurable: true,
                get: () => {
                    seen.push(defines._areImageProcessingDirty);
                    return method;
                },
            });
            scene.imageProcessingConfiguration.exposure = 2;
            delete (b as unknown as { _markAllSubMeshesAsImageProcessingDirty?: unknown })._markAllSubMeshesAsImageProcessingDirty;
            // read by b's own observer only, after a was marked
            expect(seen.length).toBeGreaterThan(0);
            expect(seen.every((dirty) => dirty)).toBe(true);
        });

        it("marks a material before a field accessor of the next one runs, in markAllMaterialsAsDirty", () => {
            const a = new StandardMaterial("a", scene);
            const b = new StandardMaterial("b", scene);
            const meshes = [box("withA", a), box("withB", b)];
            meshes.forEach((mesh) => prepare(mesh));
            const defines = liveDefines().get("withA.0")!;
            defines.markAsProcessed();
            const seen: boolean[] = [];
            Object.defineProperty(b, "_blockDirtyMechanism", {
                configurable: true,
                get: () => {
                    seen.push(defines._areTexturesDirty);
                    return false;
                },
            });
            scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag);
            Object.defineProperty(b, "_blockDirtyMechanism", { configurable: true, writable: true, value: false });
            // read by b's own marking only, after a was marked
            expect(seen.length).toBeGreaterThan(0);
            expect(seen.every((dirty) => dirty)).toBe(true);
        });
    });
});
