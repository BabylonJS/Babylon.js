import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { Vector3 } from "core/Maths/math.vector";
import { MaterialDefines } from "core/Materials/materialDefines";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// Pre-load the shader modules that StandardMaterial imports during effect creation.
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";

describe("MaterialDefines key order", () => {
    it("gives the same text for the same defines added in a different order", () => {
        const first = new MaterialDefines();
        first.LIGHT0 = true;
        first.SHADOWS = true;
        first.LIGHTCOUNT = 1;
        first.rebuild();
        first.LIGHT1 = true;
        first.DIRLIGHT1 = true;
        first.LIGHTCOUNT = 2;
        first.rebuild();

        const second = new MaterialDefines();
        second.LIGHT0 = true;
        second.LIGHT1 = true;
        second.DIRLIGHT1 = true;
        second.SHADOWS = true;
        second.LIGHTCOUNT = 2;
        second.rebuild();

        expect(first.toString()).toBe(second.toString());
        expect(first.isEqual(second)).toBe(true);
    });

    describe("with a light added after a material compiled", () => {
        let engine: Engine;
        let scene: Scene;

        beforeEach(() => {
            engine = new NullEngine();
            scene = new Scene(engine);
            new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            new DirectionalLight("sun", new Vector3(0, -1, 1), scene);
            new HemisphericLight("hemi", new Vector3(0, 1, 0), scene);
        });

        afterEach(() => {
            scene.dispose();
            engine.dispose();
        });

        const createBox = (name: string): Mesh => {
            const box = MeshBuilder.CreateBox(name, {}, scene);
            box.material = new StandardMaterial(name, scene);
            return box;
        };

        // Prepares the box's material, one render id at a time, until the effect of its current defines is set and ready: while a new
        // effect compiles, the material keeps the previous one and leaves its defines dirty
        const compile = async (box: Mesh) => {
            const subMesh = box.subMeshes[0];
            for (let tries = 0; tries < 20; tries++) {
                scene.incrementRenderId();
                if (box.material!.isReadyForSubMesh(box, subMesh, false) && !subMesh.materialDefines!.isDirty) {
                    return true;
                }
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
            return false;
        };

        it("reuses one effect for the material that gained the light and one created with it", async () => {
            const early = createBox("early");
            expect(await compile(early)).toBe(true);

            new DirectionalLight("moon", new Vector3(0, -1, -1), scene);
            expect(await compile(early)).toBe(true);

            const late = createBox("late");
            expect(await compile(late)).toBe(true);

            const earlyText = early.subMeshes[0].materialDefines!.toString();
            expect(earlyText).toContain("#define LIGHT2");
            expect(earlyText).toBe(late.subMeshes[0].materialDefines!.toString());
            expect(early.subMeshes[0].effect).toBe(late.subMeshes[0].effect);
        });
    });
});
