import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { Vector3 } from "core/Maths/math.vector";
import { type Material } from "core/Materials/material";
import { MaterialDefines } from "core/Materials/materialDefines";
import { MaterialPluginBase } from "core/Materials/materialPluginBase";
import { NodeMaterialDefines } from "core/Materials/Node/nodeMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

    it("orders the lights' keys once per key list: an effect-cache hit writes the text without sorting again, and a new key is placed", () => {
        const defines = new MaterialDefines();
        defines.SHADOWS = true;
        defines.LIGHT1 = true;
        defines.LIGHT0 = true;
        defines.DEPTHPREPASS = false;
        defines.rebuild();
        const sort = vi.spyOn(Array.prototype, "sort");
        const first = defines.toString();
        const sortsFirst = sort.mock.calls.length;
        // needDepthPrePass: the depth-only and the color draw both check the defines, with DEPTHPREPASS toggled in between
        defines.DEPTHPREPASS = true;
        const depth = defines.toString();
        defines.DEPTHPREPASS = false;
        const color = defines.toString();
        const sortsHits = sort.mock.calls.length;
        defines.HEMILIGHT2 = true;
        defines.rebuild();
        const placed = defines.toString();
        const sortsAfterNewKey = sort.mock.calls.length;
        sort.mockRestore();

        expect(first).toBe("#define LIGHT0\n#define LIGHT1\n#define SHADOWS\n");
        expect(depth).toBe("#define LIGHT0\n#define LIGHT1\n#define SHADOWS\n#define DEPTHPREPASS\n");
        expect(color).toBe(first);
        expect([sortsFirst, sortsHits]).toEqual([1, 1]);
        expect(placed).toBe("#define HEMILIGHT2\n#define LIGHT0\n#define LIGHT1\n#define SHADOWS\n");
        expect(sortsAfterNewKey).toBe(2);
    });

    it("takes the key list's order with it when defines are cloned into ones with another key list", () => {
        const source = new MaterialDefines();
        source.LIGHT1 = true;
        source.SHADOWS = true;
        source.LIGHT0 = true;
        source.rebuild();
        const target = new MaterialDefines();
        target.LIGHT1 = true;
        target.rebuild();
        expect(target.toString()).toBe("#define LIGHT1\n");
        source.cloneTo(target);
        expect(target.toString()).toBe(source.toString());
        expect(target.toString()).toBe("#define LIGHT0\n#define LIGHT1\n#define SHADOWS\n");
    });

    it("keeps a light's key that holds text of its own as the boundary it is, whatever the cached order says", () => {
        const defines = new MaterialDefines();
        defines.LIGHT1 = true;
        defines.LIGHT0 = true;
        defines.rebuild();
        expect(defines.toString()).toBe("#define LIGHT0\n#define LIGHT1\n");
        defines.LIGHT1 = "1\n#define AFTER_LIGHT1";
        expect(defines.toString()).toBe("#define LIGHT1 1\n#define AFTER_LIGHT1\n#define LIGHT0\n");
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

    it("places a light's key that a node material block adds after the text was written, without a rebuild", () => {
        const write = (warm: boolean, names: string[]) => {
            const defines = new NodeMaterialDefines();
            for (const name of names) {
                defines.setValue(name, true);
                if (warm) {
                    defines.toString();
                }
            }
            return defines.toString();
        };
        // the second list has no light's define until its last key
        for (const names of [
            ["LIGHT1", "CONVERTTOGAMMA0", "LIGHT0"],
            ["CONVERTTOGAMMA0", "LIGHT0"],
        ]) {
            const text = write(true, names);
            expect(text).toBe(write(false, names));
            expect(text.startsWith("#define LIGHT0\n")).toBe(true);
        }
    });

    it("reads the lights' order once for a text, however many texts of their own come before the lights", () => {
        const defines = new MaterialDefines();
        for (let plugin = 0; plugin < 4; plugin++) {
            defines["PLUGIN_TEXT" + plugin] = "1\n#define PLUGIN_HELPER" + plugin;
        }
        defines.LIGHT1 = true;
        defines.SHADOW0 = true;
        defines.LIGHT0 = true;
        defines.rebuild();
        const text = defines.toString();
        expect(text.endsWith("#define PLUGIN_HELPER3\n#define LIGHT0\n#define LIGHT1\n#define SHADOW0\n")).toBe(true);

        const lightKeys = (defines as any)._lightKeys;
        let reads = 0;
        lightKeys.order = new Proxy(lightKeys.order, {
            get: (order, key) => {
                reads += typeof key === "string" && /^\d+$/.test(key) ? 1 : 0;
                return Reflect.get(order, key);
            },
        });
        expect(defines.toString()).toBe(text);
        expect(reads).toBe(3);
    });

    it("keeps nothing of its own for a key list without lights, and sorts nothing", () => {
        const createUnlit = (name: string) => {
            const defines = new MaterialDefines();
            defines[name] = true;
            defines.PLUGIN_TEXT = "1\n#define PLUGIN_HELPER";
            defines.rebuild();
            return defines;
        };
        const first = createUnlit("DIFFUSE");
        const second = createUnlit("SPECULAR");
        const sort = vi.spyOn(Array.prototype, "sort");
        const texts = [first.toString(), second.toString()];
        const sorts = sort.mock.calls.length;
        sort.mockRestore();

        expect(texts).toEqual(["#define DIFFUSE\n#define PLUGIN_TEXT 1\n#define PLUGIN_HELPER\n", "#define SPECULAR\n#define PLUGIN_TEXT 1\n#define PLUGIN_HELPER\n"]);
        expect(sorts).toBe(0);
        expect((first as any)._lightKeys).not.toBeNull();
        expect((first as any)._lightKeys).toBe((second as any)._lightKeys);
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

        // Two plugin classes of the same priority: each has its own class marker and its own uniform, and no define of its own
        class UboPluginA extends MaterialPluginBase {
            constructor(material: Material) {
                super(material, "UboPluginA", 200, undefined, true, true);
            }
            public override getClassName() {
                return "UboPluginA";
            }
            public override getUniforms() {
                return { ubo: [{ name: "pluginA", size: 1, type: "float" }] };
            }
        }
        class UboPluginB extends MaterialPluginBase {
            constructor(material: Material) {
                super(material, "UboPluginB", 200, undefined, true, true);
            }
            public override getClassName() {
                return "UboPluginB";
            }
            public override getUniforms() {
                return { ubo: [{ name: "pluginB", size: 4, type: "vec4" }] };
            }
        }

        it("keeps two materials with the same plugin classes in a different order, and so another uniform buffer layout, apart", async () => {
            const first = createBox("first");
            new UboPluginA(first.material!);
            new UboPluginB(first.material!);
            const second = createBox("second");
            new UboPluginB(second.material!);
            new UboPluginA(second.material!);
            expect(await compile(first)).toBe(true);
            expect(await compile(second)).toBe(true);

            const layout = (box: Mesh) => box.material!._uniformBuffer.getUniformNames().filter((name) => name.startsWith("plugin"));
            expect(layout(first)).toEqual(["pluginA", "pluginB"]);
            expect(layout(second)).toEqual(["pluginB", "pluginA"]);
            // the class markers and the layout of the uniforms they add are all that tells the two texts apart
            const text = first.subMeshes[0].materialDefines!.toString();
            const secondText = second.subMeshes[0].materialDefines!.toString();
            const markers = (defines: string) => defines.match(/MATERIALPLUGIN_\d+/g) ?? [];
            const withoutMarkers = (defines: string) => defines.replace(/#define MATERIALPLUGIN_(\d+|UNIFORMLAYOUT .*)\n/g, "");
            expect(withoutMarkers(text)).toBe(withoutMarkers(secondText));
            expect(markers(secondText).slice().sort()).toEqual(markers(text).slice().sort());
            expect(markers(secondText)).not.toEqual(markers(text));
            expect(first.subMeshes[0].effect).not.toBe(second.subMeshes[0].effect);
        });

        // A plugin's text that reads a light's define: given in its constructor, or first "1" and written by its prepareDefines hook
        const helper = "1\n#ifndef LIGHT0\n#define PLUGIN_HELPER\n#endif";
        class HelperPlugin extends MaterialPluginBase {
            constructor(
                material: Material,
                private _inHook: boolean
            ) {
                super(material, "Helper", 200, { PLUGIN_CONFIG: _inHook ? "1" : helper }, true, true);
            }
            public override getClassName() {
                return "HelperPlugin";
            }
            public override prepareDefines(defines: MaterialDefines) {
                if (this._inHook) {
                    defines.PLUGIN_CONFIG = helper;
                }
            }
        }

        for (const inHook of [false, true]) {
            it(`keeps a plugin's text before the light's define it reads, ${inHook ? "written in its hook" : "given in its constructor"}, and still reuses one effect for a light gained later`, async () => {
                const createLit = (name: string) => {
                    const box = createBox(name);
                    new HelperPlugin(box.material!, inHook);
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
        }
    });
});
