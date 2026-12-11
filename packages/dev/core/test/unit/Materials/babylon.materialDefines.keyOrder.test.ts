import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { Vector3 } from "core/Maths/math.vector";
import { MaterialDefines } from "core/Materials/materialDefines";
import { MaterialPluginBase } from "core/Materials/materialPluginBase";
import { NodeMaterialDefines } from "core/Materials/Node/nodeMaterial";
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

    it("keeps what a plugin adds in its order", () => {
        const defines = new MaterialDefines({
            Z_PLUGIN_ENABLED: { type: "boolean", default: true },
            A_PLUGIN_CONFIG: { type: "string", default: "1\n#ifdef Z_PLUGIN_ENABLED\n#define PLUGIN_HELPER\n#endif" },
            LIGHT9: { type: "boolean", default: true },
        });
        defines.LIGHT0 = true;
        defines.rebuild();
        const text = defines.toString();
        expect(text.indexOf("#define Z_PLUGIN_ENABLED")).toBeLessThan(text.indexOf("#define A_PLUGIN_CONFIG"));
        expect(text.indexOf("#define A_PLUGIN_CONFIG")).toBeLessThan(text.indexOf("#define LIGHT9"));
    });

    it("never moves a light's define across text of its own that reads it", () => {
        const defines = new MaterialDefines();
        defines.LIGHT1 = true;
        defines.PLUGIN_TEXT = "1\n#ifndef LIGHT0\n#define PLUGIN_HELPER\n#endif";
        defines.SHADOWS = true;
        defines.SPOTLIGHT2 = true;
        defines.LIGHT0 = true;
        defines.rebuild();
        // LIGHT0 stays after the text; there the lights' defines still go first, in one order
        expect(defines.toString()).toBe(
            "#define LIGHT1\n#define PLUGIN_TEXT 1\n#ifndef LIGHT0\n#define PLUGIN_HELPER\n#endif\n#define LIGHT0\n#define SPOTLIGHT2\n#define SHADOWS\n"
        );
    });

    it("gives a node material the same text when a light came after what its blocks added", () => {
        const late = new NodeMaterialDefines();
        (late as any).LIGHT0 = true;
        late.rebuild();
        late.setValue("CONVERTTOGAMMA0", true);
        (late as any).LIGHT1 = true;
        late.rebuild();

        const fresh = new NodeMaterialDefines();
        (fresh as any).LIGHT0 = true;
        (fresh as any).LIGHT1 = true;
        fresh.rebuild();
        fresh.setValue("CONVERTTOGAMMA0", true);

        expect(late.toString()).toBe(fresh.toString());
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

        it("keeps two materials with the same plugins in a different order, and so another uniform buffer layout, apart", async () => {
            const uniforms: { [name: string]: { name: string; size: number; type: string } } = {
                PluginA: { name: "pluginA", size: 1, type: "float" },
                PluginB: { name: "pluginB", size: 4, type: "vec4" },
            };
            const createPlugins = (box: Mesh, names: string[]) =>
                names.forEach((name) => {
                    const plugin = new MaterialPluginBase(box.material!, name, 200, { [name.toUpperCase()]: true }, true, true);
                    plugin.getUniforms = () => ({ ubo: [uniforms[name]] });
                });
            const first = createBox("first");
            createPlugins(first, ["PluginA", "PluginB"]);
            const second = createBox("second");
            createPlugins(second, ["PluginB", "PluginA"]);
            expect(await compile(first)).toBe(true);
            expect(await compile(second)).toBe(true);

            const layout = (box: Mesh) => box.material!._uniformBuffer.getUniformNames().filter((name) => name.startsWith("plugin"));
            expect(layout(first)).toEqual(["pluginA", "pluginB"]);
            expect(layout(second)).toEqual(["pluginB", "pluginA"]);
            const text = first.subMeshes[0].materialDefines!.toString();
            expect(text).toContain("#define PLUGINA");
            expect(text).not.toBe(second.subMeshes[0].materialDefines!.toString());
            expect(first.subMeshes[0].effect).not.toBe(second.subMeshes[0].effect);
        });

        it("keeps a plugin's text before the light's define it reads, and still reuses one effect for a light gained later", async () => {
            const helper = "1\n#ifndef LIGHT0\n#define PLUGIN_HELPER\n#endif";
            const createLit = (name: string) => {
                const box = createBox(name);
                new MaterialPluginBase(box.material!, "Helper", 200, { PLUGIN_CONFIG: helper }, true, true);
                return box;
            };
            const early = createLit("early");
            expect(await compile(early)).toBe(true);
            const text = early.subMeshes[0].materialDefines!.toString();
            expect(text).toContain("#define LIGHT0");
            expect(text.indexOf("#ifndef LIGHT0")).toBeLessThan(text.indexOf("#define LIGHT0"));

            new DirectionalLight("moon", new Vector3(0, -1, -1), scene);
            expect(await compile(early)).toBe(true);
            const late = createLit("late");
            expect(await compile(late)).toBe(true);

            const earlyText = early.subMeshes[0].materialDefines!.toString();
            expect(earlyText).toContain("#define LIGHT2");
            expect(earlyText.indexOf("#ifndef LIGHT0")).toBeLessThan(earlyText.indexOf("#define LIGHT0"));
            expect(earlyText).toBe(late.subMeshes[0].materialDefines!.toString());
            expect(early.subMeshes[0].effect).toBe(late.subMeshes[0].effect);
        });
    });
});
