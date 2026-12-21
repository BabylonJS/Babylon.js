import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { PointLight } from "core/Lights/pointLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { BackgroundMaterial } from "core/Materials/Background/backgroundMaterial";
import { type Effect } from "core/Materials/effect";
import { type Material } from "core/Materials/material";
import { MaterialPluginBase } from "core/Materials/materialPluginBase";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { type PushMaterial } from "core/Materials/pushMaterial";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { ShadowDepthWrapper } from "core/Materials/shadowDepthWrapper";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { BaseTexture } from "core/Materials/Textures/baseTexture";
import { DrawWrapper } from "core/Materials/drawWrapper";
import { WebGPUDrawContext } from "core/Engines/WebGPU/webgpuDrawContext";
import { WebGLPipelineContext } from "core/Engines/WebGL/webGLPipelineContext";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { Vector3 } from "core/Maths/math.vector";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { CreateSphere } from "core/Meshes/Builders/sphereBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Logger } from "core/Misc/logger";
import { Scene } from "core/scene";

import "core/Lights/Shadows/shadowGeneratorSceneComponent";

// Pre-load shader modules that ShadowGenerator dynamically imports during construction.
// Without these, the fire-and-forget import() in _initShaderSourceAsync may still be
// resolving when the test environment tears down, causing EnvironmentTeardownError.
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";

class TintPlugin extends MaterialPluginBase {
    constructor(material: Material) {
        super(material, "Tint", 200, { TINT: false });
        this._enable(true);
    }

    public override prepareDefines(defines: any): void {
        defines.TINT = true;
    }

    public override getClassName(): string {
        return "ShadowDepthWrapperTestTintPlugin";
    }

    public override getUniforms() {
        return { ubo: [{ name: "tintColor", size: 3, type: "vec3" }], fragment: "#ifdef TINT\nuniform vec3 tintColor;\n#endif" };
    }

    public override bindForSubMesh(uniformBuffer: UniformBuffer): void {
        uniformBuffer.updateFloat3("tintColor", 0.2, 0.6, 1.0);
    }
}

// A plugin whose uniform buffer value moves the vertices, so the shadow map depends on it
class DisplacePlugin extends MaterialPluginBase {
    constructor(material: Material) {
        super(material, "Displace", 300, { DISPLACE: false });
        this._enable(true);
    }

    public override prepareDefines(defines: any): void {
        defines.DISPLACE = true;
    }

    public override getClassName(): string {
        return "ShadowDepthWrapperTestDisplacePlugin";
    }

    public override getUniforms() {
        return { ubo: [{ name: "displacement", size: 3, type: "vec3" }], vertex: "#ifdef DISPLACE\nuniform vec3 displacement;\n#endif" };
    }

    public override bindForSubMesh(uniformBuffer: UniformBuffer): void {
        uniformBuffer.updateFloat3("displacement", 0, 1, 0);
    }

    public override getCustomCode(shaderType: string) {
        return shaderType === "vertex" ? { CUSTOM_VERTEX_UPDATE_POSITION: "#ifdef DISPLACE\npositionUpdated += displacement;\n#endif" } : null;
    }
}

// A plugin that sorts ahead of DisplacePlugin: adding it shifts the offset of "displacement" in the uniform buffer
class ShiftPlugin extends MaterialPluginBase {
    constructor(material: Material) {
        super(material, "Shift", 100, { SHIFT: false });
        this._enable(true);
    }

    public override prepareDefines(defines: any): void {
        defines.SHIFT = true;
    }

    public override getClassName(): string {
        return "ShadowDepthWrapperTestShiftPlugin";
    }

    public override getUniforms() {
        return { ubo: [{ name: "shiftColor", size: 4, type: "vec4" }], fragment: "#ifdef SHIFT\nuniform vec4 shiftColor;\n#endif" };
    }

    public override bindForSubMesh(uniformBuffer: UniformBuffer): void {
        uniformBuffer.updateFloat4("shiftColor", 1, 1, 1, 1);
    }
}

// A plugin whose define depends on the render pass the material is made ready in: the source material has a different variant in
// each shadow map pass
class SecondMapPlugin extends MaterialPluginBase {
    public static RenderPassId = -1;

    constructor(material: Material) {
        super(material, "SecondMap", 400, { SECONDMAP: false });
        this._enable(true);
    }

    public override prepareDefines(defines: any): void {
        defines.SECONDMAP = this._material.getScene().getEngine().currentRenderPassId === SecondMapPlugin.RenderPassId;
    }

    public override getClassName(): string {
        return "ShadowDepthWrapperTestSecondMapPlugin";
    }
}

// A plugin that keeps the material from being ready until it is opened
class GatePlugin extends MaterialPluginBase {
    public static Open = true;

    constructor(material: Material) {
        super(material, "Gate", 500, {});
        this._enable(true);
    }

    public override isReadyForSubMesh(): boolean {
        return GatePlugin.Open;
    }

    public override getClassName(): string {
        return "ShadowDepthWrapperTestGatePlugin";
    }
}

// A ShaderMaterial source whose vertex shader scales the positions, the scale showing in the code of the depth effect built from it
const scaledVertexSource = (scale: string) => `precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 viewProjection;
void main(void) {
    vec4 worldPos = world * vec4(position * ${scale}, 1.0);
    gl_Position = viewProjection * worldPos;
}
`;
const plainFragmentSource = `precision highp float;
void main(void) {
    gl_FragColor = vec4(1.0);
}
`;
const createScaledShaderMaterial = (scene: Scene, scale: string, storeEffectOnSubMeshes = true) =>
    new ShaderMaterial(
        "source",
        scene,
        { vertexSource: scaledVertexSource(scale), fragmentSource: plainFragmentSource },
        { attributes: ["position"], uniforms: ["world", "viewProjection"] },
        storeEffectOnSubMeshes
    );

/**
 * Adding a plugin to a material that has already been rendered recreates its uniform buffer, whose layout is rebuilt
 * by the material's next isReadyForSubMesh. With a non-standalone ShadowDepthWrapper, the shadow map (rendered before
 * the main pass) binds the material itself: it must not do so before the layout has been rebuilt, or the first uniform
 * update creates an undersized buffer that the later layout build cannot resize.
 */
describe("ShadowDepthWrapper (non-standalone)", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderHeight: 64, renderWidth: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
        // Act as a WebGL2 engine so that materials use uniform buffers.
        (engine as unknown as { _webGLVersion: number })._webGLVersion = 2;
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 5, -10), scene).setTarget(Vector3.Zero());
    });

    afterEach(() => {
        engine.dispose();
        vi.restoreAllMocks();
    });

    const uniformOffset = (material: Material, name: string) => (material._uniformBuffer as unknown as { _uniformLocations: Record<string, number> })._uniformLocations[name];

    it.each([false, true])("does not render the shadow map with an effect that reads the previous uniform buffer layout (render once: %s)", async (renderOnce) => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        const material = new StandardMaterial("mat", scene);
        sphere.material = material;
        new DisplacePlugin(material);
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        if (renderOnce) {
            generator.getShadowMap()!.refreshRate = 0;
        }

        // the source of the depth effect of each shadow draw of the sphere
        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        const offsetBefore = uniformOffset(material, "displacement");
        expect(drawnSources.every((source) => !source.includes("shiftColor"))).toBe(true);

        drawnSources.length = 0;
        new ShiftPlugin(material);
        if (renderOnce) {
            // the user refreshes the shadow map after changing the material
            generator.getShadowMap()!.resetRefreshCounter();
        }

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        // the plugin moved "displacement" in the uniform buffer...
        expect(uniformOffset(material, "displacement")).toBeGreaterThan(offsetBefore);
        // ...and no shadow draw used a depth effect compiled for the previous layout
        expect(drawnSources.filter((source) => !source.includes("shiftColor"))).toEqual([]);
    });

    it("recovers when the caster stays in the shadow map but is no longer drawn by the camera", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        const material = new StandardMaterial("mat", scene);
        sphere.material = material;
        new DisplacePlugin(material);
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });

        // the caster is masked out of the camera, but stays in the render list of the shadow generator
        sphere.layerMask = 0x10000000;
        const cameraDraws = vi.spyOn(sphere, "render");
        drawnSources.length = 0;
        new ShiftPlugin(material);

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        expect(cameraDraws).not.toHaveBeenCalled();
        expect(drawnSources.filter((source) => !source.includes("shiftColor"))).toEqual([]);
    });

    it("does not make the source material ready in the render pass of a disposed camera when its layout changes", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        const material = new StandardMaterial("mat", scene);
        sphere.material = material;
        new DisplacePlugin(material);
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });

        // another camera replaces the first one: it draws the caster with the same effect and the same uniform buffer
        const disposedCamera = scene.activeCamera!;
        const releasedPassId = disposedCamera.renderPassId;
        disposedCamera.dispose();
        new FreeCamera("camera2", new Vector3(0, 5, -10), scene).setTarget(Vector3.Zero());
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        drawnSources.length = 0;
        new ShiftPlugin(material);
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        expect(drawnSources.filter((source) => !source.includes("shiftColor"))).toEqual([]);
        // nothing renders in the pass of the disposed camera again, nor releases what would be made in it
        expect(sphere.subMeshes[0]._getDrawWrapper(releasedPassId)).toBeUndefined();
    });

    it("keeps drawing a source that keeps its effect itself once the camera that made it ready is disposed and replaced", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        // the camera draws the source: its effect is notified once, in the pass of the first camera, and kept by the material
        const material = createScaledShaderMaterial(scene, "1.0", false);
        sphere.material = material;
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);

        let shadowDraws = 0;
        generator.onBeforeShadowMapRenderObservable.add(() => shadowDraws++);
        await vi.waitFor(() => {
            scene.render();
            expect(shadowDraws).toBeGreaterThan(0);
        });
        const sourceEffect = material.getEffect();
        const created = vi.fn();
        material.onEffectCreatedObservable.add(created);

        // another camera replaces the first one: the material keeps its effect and its defines, and notifies nothing
        scene.activeCamera!.dispose();
        new FreeCamera("camera2", new Vector3(0, 5, -10), scene).setTarget(Vector3.Zero());
        shadowDraws = 0;
        for (let i = 0; i < 4; ++i) {
            scene.render();
        }

        expect(created).not.toHaveBeenCalled();
        expect(material.getEffect()).toBe(sourceEffect);
        expect(shadowDraws).toBe(4);
        // the shadow map is still ready for the caster
        await expect(generator.forceCompilationAsync()).resolves.toBeUndefined();
    });

    it("draws every caster sharing a source that keeps its effect itself, notified for the first caster made ready only", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const spheres = [0, 1].map((i) => {
            const sphere: Mesh = CreateSphere(`sphere${i}`, { diameter: 2, segments: 4 }, scene);
            sphere.position.x = i * 3;
            return sphere;
        });

        // the material creates one effect for both spheres, and notifies it for the first one only
        const material = createScaledShaderMaterial(scene, "1.0", false);
        const created = vi.fn();
        material.onEffectCreatedObservable.add(created);
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);
        const generator = new ShadowGenerator(64, light);
        for (const sphere of spheres) {
            sphere.material = material;
            generator.addShadowCaster(sphere);
        }

        const drawn = new Set<Mesh>();
        generator.onBeforeShadowMapRenderMeshObservable.add((mesh) => drawn.add(mesh));
        await vi.waitFor(() => {
            scene.render();
            expect(drawn.size).toBe(2);
        });
        expect(created).toHaveBeenCalledTimes(1);

        // the first caster gone, the other one keeps the effect of the material
        spheres[0].dispose();
        drawn.clear();
        scene.render();
        expect([...drawn]).toEqual([spheres[1]]);
    });

    it.each([false, true])(
        "builds the depth effect of each caster sharing a source that keeps its effect itself from the variant of its own mesh, releasing none (standalone: %s)",
        async (standalone) => {
            const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
            light.position = new Vector3(5, 10, 5);
            const source = createScaledShaderMaterial(scene, "1.0", false);
            const wrapper = new ShadowDepthWrapper(source, scene, { standalone });
            // standalone, the casters are drawn with another material and the source shades the shadow map only
            const material = standalone ? new StandardMaterial("mat", scene) : source;
            material.shadowDepthWrapper = wrapper;
            const generator = new ShadowGenerator(64, light);

            // the colored sphere needs another variant of the source (VERTEXCOLOR): the source switches its effect from one sphere to the
            // other, and notifies each switch
            const plain: Mesh = CreateSphere("plain", { diameter: 2, segments: 4 }, scene);
            const colored: Mesh = CreateSphere("colored", { diameter: 2, segments: 4 }, scene);
            colored.position.x = 3;
            colored.setVerticesData("color", new Array(colored.getTotalVertices() * 4).fill(1));
            for (const sphere of [plain, colored]) {
                sphere.material = material;
                generator.addShadowCaster(sphere);
            }

            const drawn = new Set<Mesh>();
            generator.onBeforeShadowMapRenderMeshObservable.add((mesh) => drawn.add(mesh));
            await vi.waitFor(() => {
                scene.render();
                expect(drawn.size).toBe(2);
            });

            const released = vi.spyOn(engine as unknown as { _releaseEffect: (effect: Effect) => void }, "_releaseEffect");
            const variants = new Set<string>();
            generator.onAfterShadowMapRenderMeshObservable.add((mesh) => {
                const effect = wrapper.getEffect(mesh.subMeshes[0], generator, engine.currentRenderPassId)?.effect;
                variants.add(`${mesh.name}:${effect ? (effect.defines.includes("VERTEXCOLOR") ? "color" : "plain") : "none"}`);
            });
            for (let i = 0; i < 3; ++i) {
                scene.render();
            }

            // each depth effect comes from the variant of its own mesh, and none is released (and compiled again) on each switch
            expect([...variants].sort()).toEqual(["colored:color", "plain:plain"]);
            expect(released).not.toHaveBeenCalled();
        }
    );

    it.each([false, true])(
        "keeps one reference to each variant of a source that keeps its effect itself while it switches between its casters, released with the material (standalone: %s)",
        async (standalone) => {
            const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
            light.position = new Vector3(5, 10, 5);
            const source = createScaledShaderMaterial(scene, "1.0", false);
            const wrapper = new ShadowDepthWrapper(source, scene, { standalone });
            const material = standalone ? new StandardMaterial("mat", scene) : source;
            material.shadowDepthWrapper = wrapper;
            const generator = new ShadowGenerator(64, light);

            const plain: Mesh = CreateSphere("plain", { diameter: 2, segments: 4 }, scene);
            const colored: Mesh = CreateSphere("colored", { diameter: 2, segments: 4 }, scene);
            colored.position.x = 3;
            colored.setVerticesData("color", new Array(colored.getTotalVertices() * 4).fill(1));
            for (const sphere of [plain, colored]) {
                sphere.material = material;
                generator.addShadowCaster(sphere);
            }

            const drawn = new Set<Mesh>();
            generator.onBeforeShadowMapRenderMeshObservable.add((mesh) => drawn.add(mesh));
            // a frame as the render loop runs it: the engine releases what it disposes at the end of a frame
            const frame = () => {
                engine.beginFrame();
                scene.render();
                engine.endFrame();
            };
            await vi.waitFor(() => {
                frame();
                expect(drawn.size).toBe(2);
            });

            const variantOf = (mesh: Mesh) => {
                expect(source.isReadyForSubMesh(mesh, mesh.subMeshes[0])).toBe(true);
                return source.getEffect()!;
            };
            const variants = [variantOf(plain), variantOf(colored)];
            expect(variants[0]).not.toBe(variants[1]);
            const references = () => variants.map((effect) => effect._refCount);
            let switches = 0;
            source.onEffectCreatedObservable.add(() => ++switches);
            for (let i = 0; i < 5; ++i) {
                frame();
            }
            expect(switches).toBeGreaterThanOrEqual(5);

            // the shadow map (and, non-standalone, the camera) switches the source from one variant to the other on each frame: the
            // material holds one reference to each, and takes no other from the cache of the engine
            expect(references()).toEqual([1, 1]);

            generator.dispose();
            for (const sphere of [plain, colored]) {
                sphere.dispose();
            }
            material.dispose();
            source.dispose();
            frame();
            expect(variants.map((effect) => effect.isDisposed)).toEqual([true, true]);
        }
    );

    it("leaves the effect of a draw wrapper lent to a ShaderMaterial to the renderer that lent it", async () => {
        // EdgesRenderer on WebGPU: the renderers of a scene share one ShaderMaterial, each one lends it its own draw wrapper while it
        // draws, and disposes that draw wrapper with its reference to the effect
        const material = createScaledShaderMaterial(scene, "1.0", false);
        const mesh = CreateSphere("sphere", { diameter: 1, segments: 4 }, scene);
        const own = material._getDrawWrapper();
        // the material compiled the effect on its own draw wrapper first
        await vi.waitFor(() => expect(material.isReady(mesh)).toBe(true));
        const effect = own.effect!;
        const lent = [new DrawWrapper(engine), new DrawWrapper(engine)];
        for (const drawWrapper of lent) {
            material._setDrawWrapper(drawWrapper);
            await vi.waitFor(() => expect(material.isReady(mesh)).toBe(true));
        }
        expect(lent.map((drawWrapper) => drawWrapper.effect)).toEqual([effect, effect]);
        expect(effect._refCount).toBe(3);

        // disposed while the second renderer lends it its draw wrapper (from an observer of the effect it creates, say): the material
        // releases the reference of its own draw wrapper, not the one of the renderer
        material.dispose();
        material._setDrawWrapper(own);
        expect([lent[1].effect, effect._refCount]).toEqual([effect, 2]);

        lent[0].dispose(true);
        // the second renderer still draws with it
        expect([effect.isDisposed, effect._refCount]).toEqual([false, 1]);
        lent[1].dispose(true);
        expect(effect.isDisposed).toBe(true);
    });

    it("holds one reference to each variant of a ShaderMaterial it switches between, which the engine can still release with its effect cache", async () => {
        const material = createScaledShaderMaterial(scene, "1.0", false);
        const plain: Mesh = CreateSphere("plain", { diameter: 1, segments: 4 }, scene);
        const colored: Mesh = CreateSphere("colored", { diameter: 1, segments: 4 }, scene);
        colored.setVerticesData("color", new Array(colored.getTotalVertices() * 4).fill(1));
        const variantOf = async (mesh: Mesh) => {
            await vi.waitFor(() => expect(material.isReady(mesh)).toBe(true));
            return material.getEffect()!;
        };
        const variants = [await variantOf(plain), await variantOf(colored)];
        expect(variants[0]).not.toBe(variants[1]);
        // switched back: the reference the cache added is given back
        expect(await variantOf(plain)).toBe(variants[0]);
        expect(variants.map((effect) => effect._refCount)).toEqual([1, 1]);
        // the draw wrapper of the material holds one reference to each variant, the most recently used last
        const drawWrapper = material._getDrawWrapper();
        expect(drawWrapper._heldEffects).toEqual([variants[1], variants[0]]);

        // the NullEngine releases nothing: flush the cache as ThinEngine.releaseEffects does, the effects disposing themselves
        (engine as unknown as { _compiledEffects: object })._compiledEffects = {};
        engine.onReleaseEffectsObservable.notifyObservers(engine);
        expect(variants.map((effect) => effect.isDisposed)).toEqual([true, true]);
        const disposals = variants.map((effect) => vi.spyOn(effect, "dispose"));
        material.dispose();
        // the material does not release again the effects the engine released
        expect(disposals.map((spy) => spy.mock.calls.length)).toEqual([0, 0]);
        expect(variants.map((effect) => effect._refCount)).toEqual([0, 0]);
        expect(drawWrapper._heldEffects).toBe(null);
    });

    it("holds the variants a ShaderMaterial compiles again after the engine released its effect cache, released with the material", async () => {
        const material = createScaledShaderMaterial(scene, "1.0", false);
        const plain: Mesh = CreateSphere("plain", { diameter: 1, segments: 4 }, scene);
        await vi.waitFor(() => expect(material.isReady(plain)).toBe(true));
        const flushed = material.getEffect()!;
        (engine as unknown as { _compiledEffects: object })._compiledEffects = {};
        engine.onReleaseEffectsObservable.notifyObservers(engine);
        expect(flushed.isDisposed).toBe(true);

        // made ready for a mesh of another variant: the material compiles it into the emptied cache, and holds it
        const colored: Mesh = CreateSphere("colored", { diameter: 1, segments: 4 }, scene);
        colored.setVerticesData("color", new Array(colored.getTotalVertices() * 4).fill(1));
        await vi.waitFor(() => expect(material.isReady(colored)).toBe(true));
        const compiled = material.getEffect()!;
        expect(compiled).not.toBe(flushed);
        await vi.waitFor(() => expect(material.isReady(colored)).toBe(true));
        expect(compiled._refCount).toBe(1);
        material.dispose();
        expect(compiled.isDisposed).toBe(true);
    });

    it("does not build the depth effect of a caster from the variant of another mesh while a source that keeps its effect itself is not ready", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const source = createScaledShaderMaterial(scene, "1.0", false);
        // a texture of the source that can be loading again: the material is not ready, and does not switch to the variant of a mesh
        let textureReady = true;
        const texture = new BaseTexture(scene);
        vi.spyOn(texture, "isReady").mockImplementation(() => textureReady);
        source.setTexture("tex", texture);
        const wrapper = new ShadowDepthWrapper(source, scene);
        source.shadowDepthWrapper = wrapper;
        const generator = new ShadowGenerator(64, light);
        const plain: Mesh = CreateSphere("plain", { diameter: 2, segments: 4 }, scene);
        const colored: Mesh = CreateSphere("colored", { diameter: 2, segments: 4 }, scene);
        colored.position.x = 3;
        colored.setVerticesData("color", new Array(colored.getTotalVertices() * 4).fill(1));
        for (const sphere of [plain, colored]) {
            sphere.material = source;
            generator.addShadowCaster(sphere);
        }

        const variants: string[] = [];
        generator.onAfterShadowMapRenderMeshObservable.add((mesh) => {
            const effect = wrapper.getEffect(mesh.subMeshes[0], generator, engine.currentRenderPassId)?.effect;
            variants.push(`${mesh.name}:${effect ? (effect.defines.includes("VERTEXCOLOR") ? "color" : "plain") : "none"}`);
        });
        await vi.waitFor(() => {
            scene.render();
            expect(new Set(variants).size).toBe(2);
        });

        const released = vi.spyOn(engine as unknown as { _releaseEffect: (effect: Effect) => void }, "_releaseEffect");
        variants.length = 0;
        textureReady = false;
        scene.render();
        scene.render();
        textureReady = true;
        await vi.waitFor(() => {
            scene.render();
            expect(variants).toEqual(expect.arrayContaining(["plain:plain", "colored:color"]));
        });

        // no caster is drawn with the variant of the other one, and no depth effect is released (and compiled again) meanwhile
        expect([...new Set(variants)].sort()).toEqual(["colored:color", "plain:plain"]);
        expect(released).not.toHaveBeenCalled();
    });

    it("does not build a depth effect from an effect recorded for the pass of a camera disposed before the shadow map is checked", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const material = new StandardMaterial("mat", scene);
        sphere.material = material;
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);

        // the camera draws the source, then is replaced by one that does not draw it, before any shadow generator
        scene.render();
        const releasedPassId = scene.activeCamera!.renderPassId;
        scene.activeCamera!.dispose();
        new FreeCamera("camera2", new Vector3(0, 5, -10), scene).layerMask = 0;

        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        let shadowDraws = 0;
        generator.onBeforeShadowMapRenderObservable.add(() => shadowDraws++);
        await vi.waitFor(() => {
            scene.render();
            expect(shadowDraws).toBeGreaterThan(0);
        });

        // the depth effect binds the source with defines of a live pass, and nothing is created in the released one
        const subMesh = sphere.subMeshes[0];
        expect(material.shadowDepthWrapper.getEffect(subMesh, generator, generator.getShadowMap()!.renderPassId)?.defines).toBeTruthy();
        expect((subMesh as unknown as { _drawWrappers: unknown[] })._drawWrappers[releasedPassId]).toBeUndefined();
    });

    it("does not bind the uniform buffer of a render pass material whose layout differs from the material the depth effect is built from", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        // the depth effect comes from the material of the camera pass...
        const sourceMaterial = new StandardMaterial("source", scene);
        sphere.material = sourceMaterial;
        new DisplacePlugin(sourceMaterial);
        const wrapper = new ShadowDepthWrapper(sourceMaterial, scene);
        sourceMaterial.shadowDepthWrapper = wrapper;

        // ...and the shadow map binds another material, set for its render pass
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        const boundMaterial = new StandardMaterial("bound", scene);
        new DisplacePlugin(boundMaterial);
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(generator.getShadowMap()!.renderPassId, boundMaterial);

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });

        const errors = vi.spyOn(Logger, "Error");
        const warnings = vi.spyOn(Logger, "Warn");
        const uboErrors = () => errors.mock.calls.filter(([message]) => String(message).includes("Cannot add an uniform after UBO has been created"));

        // the bound material gets a plugin that shifts "displacement": its buffer no longer matches the depth effect
        drawnSources.length = 0;
        new ShiftPlugin(boundMaterial);
        for (let i = 0; i < 5; ++i) {
            scene.render();
        }

        expect(uboErrors()).toEqual([]);
        expect(uniformOffset(boundMaterial, "displacement")).toBeGreaterThan(uniformOffset(sourceMaterial, "displacement"));
        expect(drawnSources).toEqual([]);
        expect(warnings).toHaveBeenCalledTimes(1);

        // the source material gets the same plugin: both layouts match again
        new ShiftPlugin(sourceMaterial);
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });

        expect(uboErrors()).toEqual([]);
        expect(uniformOffset(boundMaterial, "displacement")).toBe(uniformOffset(sourceMaterial, "displacement"));
        expect(drawnSources.filter((source) => !source.includes("shiftColor"))).toEqual([]);
    });

    it("does not create the effect of the source material in the draw slot of a camera pass that now draws another material", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        const sourceMaterial = new StandardMaterial("source", scene);
        sphere.material = sourceMaterial;
        new DisplacePlugin(sourceMaterial);
        sourceMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene);
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });

        // the camera now draws another (frozen) material, while the shadow map keeps the source material and its wrapper
        sphere.setMaterialForRenderPass(generator.getShadowMap()!.renderPassId, sourceMaterial);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        await vi.waitFor(() => {
            scene.render();
            expect(sphere.isReady(true)).toBe(true);
        });
        cameraMaterial.freeze();
        scene.render();

        // the effects the camera material binds from now on
        const cameraSources: string[] = [];
        const bindForSubMesh = cameraMaterial.bindForSubMesh;
        vi.spyOn(cameraMaterial, "bindForSubMesh").mockImplementation((world, mesh, subMesh) => {
            cameraSources.push(subMesh.effect!.vertexSourceCodeBeforeMigration);
            bindForSubMesh.apply(cameraMaterial, [world, mesh, subMesh]);
        });

        drawnSources.length = 0;
        new ShiftPlugin(sourceMaterial);
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        // the shadow map recovered with the new layout of the source material...
        expect(drawnSources.filter((source) => !source.includes("shiftColor"))).toEqual([]);
        // ...and the camera still draws its own material with its own effect
        expect(cameraSources.length).toBeGreaterThan(0);
        expect(cameraSources.filter((source) => source.includes("displacement") || source.includes("shiftColor"))).toEqual([]);

        // a second plugin, sorted between the two others, once the source material is frozen: the slot the source effect was
        // created in after the first plugin holds the previous layout, and must not make the frozen source return ready from it
        sourceMaterial.freeze();
        drawnSources.length = 0;
        cameraSources.length = 0;
        new TintPlugin(sourceMaterial);
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        expect(drawnSources.filter((source) => !source.includes("tintColor") || !source.includes("shiftColor"))).toEqual([]);
        expect(cameraSources.length).toBeGreaterThan(0);
        expect(cameraSources.filter((source) => source.includes("displacement") || source.includes("tintColor"))).toEqual([]);
    });

    it("binds a render pass material whose explicit Material uniform buffer matches the layout of the source material", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        const sourceMaterial = new StandardMaterial("source", scene);
        sphere.material = sourceMaterial;
        new DisplacePlugin(sourceMaterial);
        const wrapper = new ShadowDepthWrapper(sourceMaterial, scene);
        sourceMaterial.shadowDepthWrapper = wrapper;

        // a buffer with the layout of the source material, owned by another material
        const layoutMaterial = new StandardMaterial("layout", scene);
        new DisplacePlugin(layoutMaterial);
        layoutMaterial.buildUniformLayout();

        // the shadow map binds a ShaderMaterial that sets this buffer for the Material block
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        const boundMaterial = new ShaderMaterial("bound", scene, { vertexSource: "", fragmentSource: "" }, { attributes: ["position"], uniforms: ["world"] });
        boundMaterial.setUniformBuffer("Material", layoutMaterial._uniformBuffer);
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(generator.getShadowMap()!.renderPassId, boundMaterial);

        const warnings = vi.spyOn(Logger, "Warn");
        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });

        expect(warnings.mock.calls.filter(([message]) => String(message).includes("ShadowDepthWrapper"))).toEqual([]);
        expect(drawnSources.every((source) => source.includes("displacement"))).toBe(true);
    });

    // a sphere drawn with a StandardMaterial that displaces its vertices (Displace plugin), with a non-standalone wrapper, rendered
    // until the shadow map has drawn it
    const createDisplacedCaster = async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const sourceMaterial = new StandardMaterial("source", scene);
        sphere.material = sourceMaterial;
        new DisplacePlugin(sourceMaterial);
        const wrapper = new ShadowDepthWrapper(sourceMaterial, scene);
        sourceMaterial.shadowDepthWrapper = wrapper;
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        const shadowMap = generator.getShadowMap()!;

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        drawnSources.length = 0;

        return { sphere, sourceMaterial, wrapper, generator, shadowMap, drawnSources };
    };

    it.each([
        ["named", "active"],
        ["observer", "active"],
        ["none", "active"],
        ["none", "inactive"],
        ["none", "unlisted"],
    ])(
        "draws a render pass ShaderMaterial with the displacement shader only if a buffer is bound to its Material block when the depth program reads it (binding: %s, block: %s)",
        async (binding, block) => {
            const { sphere, wrapper, generator, shadowMap } = await createDisplacedCaster();
            shadowMap.refreshRate = 0;
            // the null engine links no program: stand in for a WebGL2 depth program whose variant compiles out the Material block
            const blockQueries = vi.spyOn(WebGLPipelineContext.prototype, "_isUniformBlockActive").mockImplementation((name) => block !== "inactive" || name !== "Material");
            if (block === "unlisted") {
                // the list of the depth effect is binding metadata, not the blocks of the linked program: a ShaderMaterial can register its
                // Material buffer after its effect is compiled, and the depth effect then lacks the block its program has
                const startCheck = ShadowDepthWrapper.prototype._startMaterialBlockCheck;
                vi.spyOn(ShadowDepthWrapper.prototype, "_startMaterialBlockCheck").mockImplementation(function (this: ShadowDepthWrapper, subMesh, effect) {
                    delete effect._uniformBuffersNames["Material"];
                    return startCheck.call(this, subMesh, effect);
                });
            }

            // the depth effect is built from the shaders of the source material, which read its Material block
            const layoutMaterial = new StandardMaterial("layout", scene);
            new DisplacePlugin(layoutMaterial);
            layoutMaterial.buildUniformLayout();
            const boundMaterial = new ShaderMaterial("bound", scene, { vertexSource: "", fragmentSource: "" }, { attributes: ["position"], uniforms: ["world"] });
            if (binding === "named") {
                boundMaterial.setUniformBuffer("Material", layoutMaterial._uniformBuffer);
            } else if (binding === "observer") {
                // the buffer is bound on the effect supplied to the observers, after the material is bound
                generator.onBeforeShadowMapRenderObservable.add((effect) => effect.bindUniformBuffer(layoutMaterial._uniformBuffer.getBuffer()!, "Material"));
            }
            boundMaterial.shadowDepthWrapper = wrapper;
            sphere.setMaterialForRenderPass(shadowMap.renderPassId, boundMaterial);

            const warnings = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const errors = vi.spyOn(Logger, "Error");
            let shadowMapRenders = 0;
            let inShadowMap = false;
            shadowMap.onBeforeRenderObservable.add(() => {
                shadowMapRenders++;
                inShadowMap = true;
            });
            shadowMap.onAfterRenderObservable.add(() => (inShadowMap = false));
            // the observers of the draw are notified even when it is skipped: count the draws submitted in the shadow map
            let draws = 0;
            const processRendering = sphere._processRendering;
            vi.spyOn(sphere, "_processRendering").mockImplementation((...args) => {
                draws += inShadowMap ? 1 : 0;
                return processRendering.apply(sphere, args);
            });
            shadowMap.resetRefreshCounter();
            for (let i = 0; i < 5; ++i) {
                scene.render();
            }
            await generator.forceCompilationAsync();

            // without a buffer, the draw is skipped only when the linked depth program reads the block, listed by the depth effect or not
            const skipped = binding === "none" && block !== "inactive";
            expect(shadowMapRenders).toBe(1);
            expect(draws > 0).toBe(!skipped);
            expect(warnings.mock.calls.filter(([message]) => String(message).includes("ShadowDepthWrapper")).length).toBe(skipped ? 1 : 0);
            expect(errors).not.toHaveBeenCalled();
            // a material that binds no buffer of its own has its binding checked, after asking whether the depth program has the block
            expect(blockQueries.mock.calls.some(([name]) => name === "Material")).toBe(binding !== "named");
        }
    );

    it("checks the binding of the material selected for the draw when an observer clears its MultiMaterial slot without binding a buffer", async () => {
        const { sphere, wrapper, generator, shadowMap } = await createDisplacedCaster();
        shadowMap.refreshRate = 0;

        // a ShaderMaterial without a Material buffer, in a MultiMaterial slot of the shadow map pass
        const boundMaterial = new ShaderMaterial("bound", scene, { vertexSource: "", fragmentSource: "" }, { attributes: ["position"], uniforms: ["world"] });
        boundMaterial.shadowDepthWrapper = wrapper;
        const multiMaterial = new MultiMaterial("multi", scene);
        multiMaterial.subMaterials.push(boundMaterial);
        sphere.setMaterialForRenderPass(shadowMap.renderPassId, multiMaterial);
        // the observer of the draw clears the slot and binds no buffer: the sub mesh then has no material in the shadow map pass
        let cleared = 0;
        generator.onBeforeShadowMapRenderObservable.add(() => {
            if (multiMaterial.subMaterials[0]) {
                multiMaterial.subMaterials[0] = null;
                cleared++;
            }
        });

        const warnings = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const errors = vi.spyOn(Logger, "Error");
        let inShadowMap = false;
        shadowMap.onBeforeRenderObservable.add(() => (inShadowMap = true));
        shadowMap.onAfterRenderObservable.add(() => (inShadowMap = false));
        let draws = 0;
        const processRendering = sphere._processRendering;
        vi.spyOn(sphere, "_processRendering").mockImplementation((...args) => {
            draws += inShadowMap ? 1 : 0;
            return processRendering.apply(sphere, args);
        });
        shadowMap.resetRefreshCounter();
        for (let i = 0; i < 5; ++i) {
            scene.render();
        }

        expect(cleared).toBe(1);
        expect(draws).toBe(0);
        const wrapperWarnings = warnings.mock.calls.map(([message]) => String(message)).filter((message) => message.includes("ShadowDepthWrapper"));
        expect(wrapperWarnings).toHaveLength(1);
        expect(wrapperWarnings[0]).toContain(`"${boundMaterial.name}"`);
        expect(errors).not.toHaveBeenCalled();
    });

    it("draws a render pass material once the explicit Material uniform buffer it binds is completed after the first check", async () => {
        const { sphere, wrapper, shadowMap, drawnSources } = await createDisplacedCaster();

        // the buffer gets its layout (and is created) only after the shadow map has checked it
        const layoutMaterial = new StandardMaterial("layout", scene);
        new DisplacePlugin(layoutMaterial);
        const boundMaterial = new ShaderMaterial("bound", scene, { vertexSource: "", fragmentSource: "" }, { attributes: ["position"], uniforms: ["world"] });
        boundMaterial.setUniformBuffer("Material", layoutMaterial._uniformBuffer);
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(shadowMap.renderPassId, boundMaterial);

        const warnings = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }
        expect(drawnSources).toEqual([]);

        layoutMaterial.buildUniformLayout();
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        expect(warnings.mock.calls.filter(([message]) => String(message).includes("ShadowDepthWrapper"))).toEqual([]);
    });

    it("leaves out a render pass BackgroundMaterial whose layout differs, building it once and rendering a render-once shadow map once", async () => {
        const { sphere, wrapper, generator, shadowMap, drawnSources } = await createDisplacedCaster();
        shadowMap.refreshRate = 0;

        // BackgroundMaterial creates its buffer without the base buildUniformLayout, so _uniformBufferLayoutBuilt stays false
        const boundMaterial = new BackgroundMaterial("background", scene);
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(shadowMap.renderPassId, boundMaterial);

        const buildUniformLayout = vi.spyOn(boundMaterial, "buildUniformLayout");
        const warnings = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const errors = vi.spyOn(Logger, "Error");
        let shadowMapRenders = 0;
        shadowMap.onBeforeRenderObservable.add(() => shadowMapRenders++);
        shadowMap.resetRefreshCounter();
        for (let i = 0; i < 5; ++i) {
            scene.render();
        }
        await generator.forceCompilationAsync();

        expect(shadowMapRenders).toBe(1);
        expect(drawnSources).toEqual([]);
        expect(buildUniformLayout).toHaveBeenCalledTimes(1);
        expect(warnings.mock.calls.filter(([message]) => String(message).includes("ShadowDepthWrapper")).length).toBe(1);
        expect(errors).not.toHaveBeenCalled();
    });

    it.each([true, false])("draws a render pass material bound to a uniform buffer created from packed data only if it covers the Material block (covers: %s)", async (covers) => {
        const { sphere, sourceMaterial, wrapper, drawnSources, shadowMap } = await createDisplacedCaster();

        // packed data has no named uniforms: only the size of the buffer tells whether it can stand for the block
        const sourceData = Array.from((sourceMaterial._uniformBuffer as unknown as { _bufferData: Float32Array })._bufferData);
        const packedBuffer = new UniformBuffer(engine, covers ? sourceData : sourceData.slice(0, 4), false, "packed");
        packedBuffer.create();
        const boundMaterial = new ShaderMaterial("bound", scene, { vertexSource: "", fragmentSource: "" }, { attributes: ["position"], uniforms: ["world"] });
        boundMaterial.setUniformBuffer("Material", packedBuffer);
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(shadowMap.renderPassId, boundMaterial);

        const warnings = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        for (let i = 0; i < 10; ++i) {
            scene.render();
        }

        expect(drawnSources.length > 0).toBe(covers);
        expect(warnings.mock.calls.filter(([message]) => String(message).includes("ShadowDepthWrapper")).length).toBe(covers ? 0 : 1);
    });

    it.each([true, false])("rebuilds the depth effect of a standalone wrapper after a plugin is added to its source material (frozen: %s)", async (frozen) => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        // the camera draws another material: the source material only creates its effect in the draw slot of the shadow map pass
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        const sourceMaterial = new StandardMaterial("source", scene);
        new DisplacePlugin(sourceMaterial);
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        expect(drawnSources.every((source) => source.includes("displacement") && !source.includes("shiftColor"))).toBe(true);

        if (frozen) {
            sourceMaterial.freeze();
        }
        new ShiftPlugin(sourceMaterial);
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.at(-1)).toContain("shiftColor");
        });
        drawnSources.length = 0;
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        expect(drawnSources.length).toBeGreaterThan(0);
        expect(drawnSources.filter((source) => !source.includes("shiftColor"))).toEqual([]);
    });

    it.each([true, false])("rebuilds the depth effect of a standalone wrapper in every shadow map casting a mesh after a plugin is added (frozen: %s)", async (frozen) => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        const sourceMaterial = new StandardMaterial("source", scene);
        new DisplacePlugin(sourceMaterial);
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });

        // two shadow maps draw the same caster: each one has its own draw slot, both must leave the effect of the previous layout
        const drawnSources = [0, 1].map((index) => {
            const light = new DirectionalLight(`light${index}`, new Vector3(-1, -2, index - 1), scene);
            light.position = new Vector3(5, 10, 5);
            const generator = new ShadowGenerator(64, light);
            generator.addShadowCaster(sphere);
            const sources: string[] = [];
            generator.onBeforeShadowMapRenderObservable.add((effect) => sources.push(effect.vertexSourceCodeBeforeMigration));
            return sources;
        });
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.map((sources) => sources.length > 0)).toEqual([true, true]);
        });

        if (frozen) {
            sourceMaterial.freeze();
        }
        new ShiftPlugin(sourceMaterial);
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.map((sources) => sources.at(-1)?.includes("shiftColor"))).toEqual([true, true]);
        });
        for (const sources of drawnSources) {
            sources.length = 0;
        }
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        expect(drawnSources.map((sources) => [sources.length > 0, sources.filter((source) => !source.includes("shiftColor")).length])).toEqual([
            [true, 0],
            [true, 0],
        ]);
    });

    it.each([true, false])("builds the depth effect of each shadow map from the variant of the standalone source material made ready in its pass (frozen: %s)", async (frozen) => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        const sourceMaterial = new StandardMaterial("source", scene);
        new DisplacePlugin(sourceMaterial);
        new SecondMapPlugin(sourceMaterial);
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });

        // the source material has the SECONDMAP define in the pass of the second shadow map only
        const drawnDefines = [0, 1].map((index) => {
            const light = new DirectionalLight(`light${index}`, new Vector3(-1, -2, index - 1), scene);
            light.position = new Vector3(5, 10, 5);
            const generator = new ShadowGenerator(64, light);
            generator.addShadowCaster(sphere);
            if (index === 1) {
                SecondMapPlugin.RenderPassId = generator.getShadowMap()!.renderPassId;
            }
            const defines: string[] = [];
            generator.onBeforeShadowMapRenderObservable.add((effect) => defines.push(effect.defines));
            return defines;
        });
        const variants = () =>
            drawnDefines.map((defines) => [defines.length > 0, defines.filter((d) => d.includes("SECONDMAP")).length, defines.filter((d) => d.includes("SHIFT")).length]);
        await vi.waitFor(() => {
            scene.render();
            expect(drawnDefines.map((defines) => defines.length > 0)).toEqual([true, true]);
        });
        for (const defines of drawnDefines) {
            defines.length = 0;
        }
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }
        expect(variants()).toEqual([
            [true, 0, 0],
            [true, drawnDefines[1].length, 0],
        ]);

        if (frozen) {
            sourceMaterial.freeze();
        }
        new ShiftPlugin(sourceMaterial);
        await vi.waitFor(() => {
            scene.render();
            expect(drawnDefines.map((defines) => defines.at(-1)?.includes("SHIFT"))).toEqual([true, true]);
        });
        for (const defines of drawnDefines) {
            defines.length = 0;
        }
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }
        expect(variants()).toEqual([
            [true, 0, drawnDefines[0].length],
            [true, drawnDefines[1].length, drawnDefines[1].length],
        ]);
    });

    it("draws each face of a cube shadow map with the depth effect built from the variant of the standalone source made ready in its pass", async () => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        const sourceMaterial = new StandardMaterial("source", scene);
        new DisplacePlugin(sourceMaterial);
        new SecondMapPlugin(sourceMaterial);
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });

        // one render pass per face, each of which sees the caster around the light: the source material has the SECONDMAP define in the
        // pass of a face that is not the first one
        const generator = new ShadowGenerator(64, new PointLight("light", Vector3.Zero(), scene));
        generator.addShadowCaster(sphere);
        const shadowMap = generator.getShadowMap()!;
        const renderPassIds = shadowMap.renderPassIds;
        expect(renderPassIds.length).toBe(6);
        // the null engine does not give its cube render targets a cube texture: render the six faces as a cube texture would
        Object.defineProperty(shadowMap, "isCube", { get: () => true });
        SecondMapPlugin.RenderPassId = renderPassIds[3];
        const draws: [number, boolean][] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => draws.push([engine.currentRenderPassId, effect.defines.includes("SECONDMAP")]));

        await vi.waitFor(() => {
            scene.render();
            expect(new Set(draws.map(([renderPassId]) => renderPassId)).size).toBe(6);
        });
        draws.length = 0;
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }
        expect(draws.length).toBeGreaterThan(0);
        expect(draws.filter(([renderPassId, secondMap]) => secondMap !== (renderPassId === renderPassIds[3]))).toEqual([]);
    });

    it("rebuilds the depth effect of a frozen standalone source in a shadow map once the caster leaves the map that first tried to", async () => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        const sourceMaterial = new StandardMaterial("source", scene);
        new DisplacePlugin(sourceMaterial);
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });

        const maps = [0, 1].map((index) => {
            const light = new DirectionalLight(`light${index}`, new Vector3(-1, -2, index - 1), scene);
            light.position = new Vector3(5, 10, 5);
            const generator = new ShadowGenerator(64, light);
            generator.addShadowCaster(sphere);
            const sources: string[] = [];
            generator.onBeforeShadowMapRenderObservable.add((effect) => sources.push(effect.vertexSourceCodeBeforeMigration));
            return { generator, sources };
        });
        await vi.waitFor(() => {
            scene.render();
            expect(maps.map((map) => map.sources.length > 0)).toEqual([true, true]);
        });

        // the first map tries to create the effect of the new layout while a plugin is not ready, then no longer casts the sphere
        sourceMaterial.freeze();
        GatePlugin.Open = false;
        try {
            new ShiftPlugin(sourceMaterial);
            new GatePlugin(sourceMaterial);
            scene.render();
            scene.render();
            maps[0].generator.removeShadowCaster(sphere);
        } finally {
            GatePlugin.Open = true;
        }

        maps[1].sources.length = 0;
        for (let i = 0; i < 10; ++i) {
            scene.render();
        }
        expect(maps[1].sources.length).toBeGreaterThan(0);
        expect(maps[1].sources.filter((source) => !source.includes("shiftColor"))).toEqual([]);
    });

    it.each(["camera material", "shadow pass material only"])("resolves forceCompilationAsync before the first frame for a non-standalone wrapper on the %s", async (where) => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const sourceMaterial = new StandardMaterial("source", scene);
        new DisplacePlugin(sourceMaterial);
        const wrapper = new ShadowDepthWrapper(sourceMaterial, scene);
        sourceMaterial.shadowDepthWrapper = wrapper;
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        const shadowMap = generator.getShadowMap()!;
        if (where === "camera material") {
            sphere.material = sourceMaterial;
        } else {
            // the camera draws a material without wrapper: only the shadow map draws the source material
            sphere.material = new StandardMaterial("camera", scene);
            sphere.setMaterialForRenderPass(shadowMap.renderPassId, sourceMaterial);
        }
        const errors = vi.spyOn(Logger, "Error");

        let timer: ReturnType<typeof setTimeout> | undefined;
        const compiled = await Promise.race([
            generator.forceCompilationAsync().then(() => true),
            new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), 2000))),
        ]);
        clearTimeout(timer);
        expect(compiled).toBe(true);
        const depthEffect = wrapper.getEffect(sphere.subMeshes[0], generator, shadowMap.renderPassId)?.effect;
        expect(depthEffect ? [depthEffect.isReady(), depthEffect.vertexSourceCodeBeforeMigration.includes("displacement")] : null).toEqual([true, true]);

        // the first frame draws the caster with that effect
        const drawnSources: string[] = [];
        generator.onAfterShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));
        scene.render();
        expect(drawnSources.length).toBeGreaterThan(0);
        expect(drawnSources.filter((source) => !source.includes("displacement"))).toEqual([]);
        expect(errors).not.toHaveBeenCalled();
    });

    it.each([
        ["compiles the depth effect for a compatible shadow pass material while the camera material does not match", ["Shift"], ["Displace", "Shift"], true],
        ["skips an incompatible shadow pass material while the camera material matches", ["Displace", "Shift"], ["Displace"], false],
    ])("forceCompilation %s", async (_, cameraPlugins, shadowPlugins, compiled) => {
        const { sphere, sourceMaterial, wrapper, generator, shadowMap } = await createDisplacedCaster();
        const createMaterial = (name: string, plugins: string[]) => {
            const material = new StandardMaterial(name, scene);
            for (const plugin of plugins) {
                if (plugin === "Displace") {
                    new DisplacePlugin(material);
                } else {
                    new ShiftPlugin(material);
                }
            }
            material.shadowDepthWrapper = wrapper;
            return material;
        };

        // the camera and the shadow map draw different materials sharing the wrapper of the source material, whose layout changes:
        // the depth effect must be built again before the shadow map can draw the caster
        sphere.material = createMaterial("camera", cameraPlugins);
        sphere.setMaterialForRenderPass(shadowMap.renderPassId, createMaterial("shadow", shadowPlugins));
        new ShiftPlugin(sourceMaterial);
        vi.spyOn(Logger, "Warn").mockImplementation(() => {});

        await generator.forceCompilationAsync();

        const depthEffect = wrapper.getEffect(sphere.subMeshes[0], generator, shadowMap.renderPassId)?.effect;
        expect(depthEffect ? [depthEffect.isReady(), depthEffect.vertexSourceCodeBeforeMigration.includes("shiftColor")] : null).toEqual(compiled ? [true, true] : null);
    });

    it("does not render a shadow map refreshed once again for a caster whose bound material does not match the source material", async () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);

        const sourceMaterial = new StandardMaterial("source", scene);
        sphere.material = sourceMaterial;
        new DisplacePlugin(sourceMaterial);
        const wrapper = new ShadowDepthWrapper(sourceMaterial, scene);
        sourceMaterial.shadowDepthWrapper = wrapper;

        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        const shadowMap = generator.getShadowMap()!;
        shadowMap.refreshRate = 0;
        const boundMaterial = new StandardMaterial("bound", scene);
        new DisplacePlugin(boundMaterial);
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(shadowMap.renderPassId, boundMaterial);

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));
        let shadowMapRenders = 0;
        shadowMap.onBeforeRenderObservable.add(() => shadowMapRenders++);

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });

        vi.spyOn(Logger, "Warn");
        new ShiftPlugin(boundMaterial);
        // the user refreshes the shadow map once after changing the material, then renders unchanged frames
        drawnSources.length = 0;
        shadowMapRenders = 0;
        shadowMap.resetRefreshCounter();
        for (let i = 0; i < 5; ++i) {
            scene.render();
        }

        expect(drawnSources).toEqual([]);
        expect(shadowMapRenders).toBe(1);
        // the caster is not waited for either
        await generator.forceCompilationAsync();

        // the source material gets the same plugin and the user refreshes the shadow map: the caster is drawn again
        new ShiftPlugin(sourceMaterial);
        shadowMap.resetRefreshCounter();
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        expect(drawnSources.filter((source) => !source.includes("shiftColor"))).toEqual([]);
    });

    it.each([
        ["StandardMaterial", (s: Scene): PushMaterial => new StandardMaterial("mat", s)],
        ["PBRMaterial", (s: Scene): PushMaterial => new PBRMaterial("mat", s)],
    ])("keeps a valid uniform buffer when a plugin is added to a %s that has already been rendered", async (_, createMaterial) => {
        expect(engine.supportsUniformBuffers).toBe(true);

        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        CreateGround("ground", { width: 8, height: 8 }, scene).receiveShadows = true;
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        sphere.position.y = 1.2;

        const material = createMaterial(scene);
        sphere.material = material;
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);

        // Render until both the main pass and the shadow map have used the material.
        await vi.waitFor(() => {
            scene.render();
            expect(sphere.isReady(true)).toBe(true);
            expect(generator.isReady(sphere.subMeshes[0], false, false)).toBe(true);
        });
        scene.render();

        const errors = vi.spyOn(Logger, "Error");
        new TintPlugin(material);

        // The shadow map is rendered before the main pass in each frame.
        await vi.waitFor(() => {
            scene.render();
            expect(sphere.isReady(true)).toBe(true);
            expect(generator.isReady(sphere.subMeshes[0], false, false)).toBe(true);
        });
        scene.render();

        expect(errors.mock.calls.filter(([message]) => String(message).includes("Cannot add an uniform after UBO has been created"))).toEqual([]);
        const ubo = (material as unknown as { _uniformBuffer: UniformBuffer })._uniformBuffer;
        // The buffer must hold every uniform of the layout, the plugin's included, and not just the first update.
        expect(ubo.getData().length).toBeGreaterThan(4);
        expect((ubo as unknown as { _uniformLocations: Record<string, number> })._uniformLocations["tintColor"]).toBeDefined();
    });
    it("draws a standalone ShaderMaterial source that keeps its effect itself in every shadow map and every face of a cube shadow map", async () => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        // the material keeps its effect in its own draw wrapper, created once for every pass with the same defines
        const sourceMaterial = createScaledShaderMaterial(scene, "1.0", false);
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });

        const generators = [0, 1].map((index) => {
            const light = new DirectionalLight(`light${index}`, new Vector3(-1, -2, index - 1), scene);
            light.position = new Vector3(5, 10, 5);
            return new ShadowGenerator(64, light);
        });
        const cubeGenerator = new ShadowGenerator(64, new PointLight("point", Vector3.Zero(), scene));
        // the null engine does not give its cube render targets a cube texture: render the six faces as a cube texture would
        Object.defineProperty(cubeGenerator.getShadowMap()!, "isCube", { get: () => true });
        generators.push(cubeGenerator);
        const drawnPasses = new Set<number>();
        for (const generator of generators) {
            generator.addShadowCaster(sphere);
            generator.onBeforeShadowMapRenderObservable.add(() => drawnPasses.add(engine.currentRenderPassId));
        }

        // every pass of every shadow map compiles its depth effect before the first frame...
        const compiled = await Promise.race([
            Promise.all(generators.map(async (generator) => await generator.forceCompilationAsync())).then(() => true),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
        ]);
        expect(compiled).toBe(true);

        // ...and draws the caster
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }
        const renderPassIds = generators.flatMap((generator) => [...generator.getShadowMap()!.renderPassIds]);
        expect(renderPassIds.length).toBe(8);
        expect(renderPassIds.filter((renderPassId) => !drawnPasses.has(renderPassId))).toEqual([]);
    });

    it("builds the depth effect from the new code of a standalone source whose effect changes with the same defines", async () => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        const sourceMaterial = createScaledShaderMaterial(scene, "1.0");
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });

        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        const generator = new ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));

        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        expect(drawnSources.filter((source) => !source.includes("position * 1.0"))).toEqual([]);

        // new code, same defines: the source material creates a new effect in the shadow map pass
        sourceMaterial.shaderPath = { vertexSource: scaledVertexSource("0.5"), fragmentSource: plainFragmentSource };
        sphere.resetDrawCache(generator.getShadowMap()!.renderPassId);

        drawnSources.length = 0;
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.at(-1)).toContain("position * 0.5");
        });
        drawnSources.length = 0;
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }
        expect(drawnSources.length).toBeGreaterThan(0);
        expect(drawnSources.filter((source) => !source.includes("position * 0.5"))).toEqual([]);
    });

    it("keeps the depth effect of each face of a cube shadow map whose standalone source differs from a face to another", async () => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        const sourceMaterial = new StandardMaterial("source", scene);
        new DisplacePlugin(sourceMaterial);
        new SecondMapPlugin(sourceMaterial);
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });

        const generator = new ShadowGenerator(64, new PointLight("light", Vector3.Zero(), scene));
        generator.addShadowCaster(sphere);
        const shadowMap = generator.getShadowMap()!;
        Object.defineProperty(shadowMap, "isCube", { get: () => true });
        // the source material has the SECONDMAP define in the pass of one face only
        SecondMapPlugin.RenderPassId = shadowMap.renderPassIds[3];
        const drawnEffects = new Set<Effect>();
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnEffects.add(effect));

        await vi.waitFor(() => {
            scene.render();
            expect(drawnEffects.size).toBe(2);
        });
        scene.render();
        const refCounts = [...drawnEffects].map((effect) => effect._refCount);

        // the faces keep their depth effect from one frame to the next: nothing is built again...
        const createEffect = vi.spyOn(engine, "createEffect");
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }
        expect(createEffect).not.toHaveBeenCalled();
        expect(drawnEffects.size).toBe(2);
        // ...and each face holds one reference to its depth effect: five faces share one, the sixth has its own
        expect([...drawnEffects].map((effect) => effect._refCount)).toEqual(refCounts);
        expect(refCounts.slice().sort()).toEqual([1, 5]);
    });
});

// Instances of one plugin class: same defines, a uniform of their own, declared in priority order
class SlotPlugin extends MaterialPluginBase {
    private _uniformName: string;

    constructor(material: Material, name: string, priority: number, uniformName: string) {
        super(material, name, priority, { SLOT: false });
        this._uniformName = uniformName;
        this._enable(true);
    }

    public override prepareDefines(defines: any): void {
        defines.SLOT = true;
    }

    public override getClassName(): string {
        return "ShadowDepthWrapperTestSlotPlugin";
    }

    public override getUniforms() {
        return { ubo: [{ name: this._uniformName, size: 4, type: "vec4" }], fragment: `#ifdef SLOT\nuniform vec4 ${this._uniformName};\n#endif` };
    }

    public override bindForSubMesh(uniformBuffer: UniformBuffer): void {
        uniformBuffer.updateFloat4(this._uniformName, 1, 1, 1, 1);
    }
}

// A plugin adding the same uniform to the buffer whatever its instance, and the declarations it is given outside the buffer
class DeclarationPlugin extends MaterialPluginBase {
    private _declarations: { vertex?: string; fragment?: string };

    constructor(material: Material, declarations: { vertex?: string; fragment?: string }) {
        super(material, "Declaration", 300, { DECLARATION: false });
        this._declarations = declarations;
        this._enable(true);
    }

    public override prepareDefines(defines: any): void {
        defines.DECLARATION = true;
    }

    public override getClassName(): string {
        return "ShadowDepthWrapperTestDeclarationPlugin";
    }

    public override getUniforms() {
        return { ubo: [{ name: "declared", size: 4, type: "vec4" }], ...this._declarations };
    }
}

type UniformShape = { size: number; type: string; arraySize?: number };

// A plugin declaring one uniform "pair" of a given shape
class PairPlugin extends MaterialPluginBase {
    private _shape: UniformShape;

    constructor(material: Material, shape: UniformShape) {
        super(material, "Pair", 600, { PAIR: false });
        this._shape = shape;
        this._enable(true);
    }

    public override prepareDefines(defines: any): void {
        defines.PAIR = true;
    }

    public override getClassName(): string {
        return "ShadowDepthWrapperTestPairPlugin";
    }

    public override getUniforms() {
        const { type, arraySize } = this._shape;
        return { ubo: [{ name: "pair", ...this._shape }], fragment: `#ifdef PAIR\nuniform ${type} pair${arraySize ? `[${arraySize}]` : ""};\n#endif` };
    }
}

describe("ShadowDepthWrapper (lifetime of the depth effects, layout identity)", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderHeight: 64, renderWidth: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
        // Act as a WebGL2 engine so that materials use uniform buffers.
        (engine as unknown as { _webGLVersion: number })._webGLVersion = 2;
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 5, -10), scene).setTarget(Vector3.Zero());
    });

    afterEach(() => {
        engine.dispose();
        vi.restoreAllMocks();
    });

    const createGenerator = () => {
        const light = new DirectionalLight("light", new Vector3(-1, -2, -1), scene);
        light.position = new Vector3(5, 10, 5);
        return new ShadowGenerator(64, light);
    };
    // the sub meshes the wrapper keeps depth effects for
    const depthEntries = (wrapper: ShadowDepthWrapper) => (wrapper as unknown as { _subMeshToDepthWrapper: { mm: Map<unknown, Map<unknown, unknown>> } })._subMeshToDepthWrapper.mm;
    const uniformBuffer = (material: Material) =>
        material._uniformBuffer as unknown as {
            _uniformLocations: Record<string, number>;
            _uniformSizes: Record<string, number>;
        };
    // a frame as the render loop runs it: the engine releases what it disposes at the end of a frame
    const frame = () => {
        engine.beginFrame();
        scene.render();
        engine.endFrame();
    };

    it("releases the depth effect a pass got from another pass once it builds its own and is disposed", async () => {
        const material = new StandardMaterial("caster", scene);
        const wrapper = new ShadowDepthWrapper(material, scene);
        material.shadowDepthWrapper = wrapper;
        const generator = createGenerator();
        const renderPassId = generator.getShadowMap()!.renderPassId;
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        sphere.material = material;
        generator.addShadowCaster(sphere);
        const subMesh = sphere.subMeshes[0];
        // the defines the shadow generator checks the wrapper with
        let defines: string[] = [];
        const isReadyForSubMesh = wrapper.isReadyForSubMesh.bind(wrapper);
        vi.spyOn(wrapper, "isReadyForSubMesh").mockImplementation((...args) => {
            defines = args[1];
            return isReadyForSubMesh(...args);
        });
        await vi.waitFor(() => {
            frame();
            expect(wrapper.getEffect(subMesh, generator, renderPassId)?.effect?.isReady()).toBe(true);
        });
        const lent = wrapper.getEffect(subMesh, generator, renderPassId)!.effect!;
        const references = lent._refCount;

        // another pass of the generator, not made ready yet, draws with the depth effect of the first one
        const otherPassId = engine.createRenderPassId("other pass");
        expect(wrapper.getEffect(subMesh, generator, otherPassId)!.effect).toBe(lent);
        expect(lent._refCount).toBe(references + 1);
        // then builds its own: another normal bias changes the depth defines
        generator.normalBias = 0.5;
        await vi.waitFor(() => {
            frame();
            expect(isReadyForSubMesh(subMesh, defines, generator, false, otherPassId)).toBe(true);
        });
        const own = wrapper.getEffect(subMesh, generator, otherPassId)!.effect!;
        expect(own).not.toBe(lent);

        sphere.dispose();
        generator.dispose();
        material.dispose();
        frame();
        // both references of the other pass are released: the one it got on the effect of the first pass, and the one of its own
        expect([lent.isDisposed, own.isDisposed]).toEqual([true, true]);
    });

    it("releases the depth effects of a standalone source changed again and again in a shadow map, but the last ones", async () => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const cameraMaterial = new StandardMaterial("camera", scene);
        sphere.material = cameraMaterial;
        const sourceMaterial = createScaledShaderMaterial(scene, "1.0");
        cameraMaterial.shadowDepthWrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });
        const generator = createGenerator();
        generator.addShadowCaster(sphere);
        let drawn: Effect | null = null;
        generator.onBeforeShadowMapRenderObservable.add((effect) => (drawn = effect));

        const depthEffects: Effect[] = [];
        for (const scale of ["1.0", "0.5", "0.25", "2.0", "3.0"]) {
            sourceMaterial.shaderPath = { vertexSource: scaledVertexSource(scale), fragmentSource: plainFragmentSource };
            sphere.resetDrawCache(generator.getShadowMap()!.renderPassId);
            await vi.waitFor(() => {
                frame();
                expect(drawn?.vertexSourceCodeBeforeMigration).toContain(`position * ${scale}`);
            });
            depthEffects.push(drawn!);
        }
        expect(new Set(depthEffects).size).toBe(5);
        // released at the end of the frame that follows
        await new Promise((resolve) => setTimeout(resolve, 5));
        frame();
        expect(depthEffects.map((effect) => effect.isDisposed)).toEqual([true, true, false, false, false]);

        sphere.dispose();
        generator.dispose();
        cameraMaterial.dispose();
        sourceMaterial.dispose();
        await new Promise((resolve) => setTimeout(resolve, 5));
        frame();
        expect(depthEffects.every((effect) => effect.isDisposed)).toBe(true);
    });

    it("releases the depth effects of each caster sharing a standalone source that keeps its effect itself when the caster is disposed", async () => {
        // the draw contexts alive (WebGPU: each one holds uniform buffer slots), the NullEngine creating none
        const liveDrawContexts = new Set<object>();
        let drawContextId = 0;
        vi.spyOn(engine, "createDrawContext").mockImplementation(() => {
            const context = {
                uniqueId: drawContextId++,
                useInstancing: false,
                enableIndirectDraw: false,
                setIndirectData: () => {},
                reset: () => {},
                dispose: () => liveDrawContexts.delete(context),
            };
            liveDrawContexts.add(context);
            return context;
        });
        const cameraMaterial = new StandardMaterial("camera", scene);
        // the source creates its effect once for all the casters: only the first one is notified
        const sourceMaterial = createScaledShaderMaterial(scene, "1.0", false);
        const wrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });
        cameraMaterial.shadowDepthWrapper = wrapper;
        const generator = createGenerator();
        const renderPassId = generator.getShadowMap()!.renderPassId;

        const first: Mesh = CreateSphere("first", { diameter: 2, segments: 4 }, scene);
        first.material = cameraMaterial;
        generator.addShadowCaster(first);
        await vi.waitFor(() => {
            scene.render();
            expect(wrapper.getEffect(first.subMeshes[0], generator, renderPassId)?.effect?.isReady()).toBe(true);
        });
        const depthEffect = wrapper.getEffect(first.subMeshes[0], generator, renderPassId)!.effect!;
        const refCount = depthEffect._refCount;
        const drawContexts = liveDrawContexts.size;

        // casters spawned and disposed one after the other
        for (let i = 0; i < 3; ++i) {
            const caster: Mesh = CreateSphere(`caster${i}`, { diameter: 1, segments: 4 }, scene);
            caster.position.x = 2;
            caster.material = cameraMaterial;
            generator.addShadowCaster(caster);
            await vi.waitFor(() => {
                scene.render();
                expect(wrapper.getEffect(caster.subMeshes[0], generator, renderPassId)?.effect).toBe(depthEffect);
            });
            // the second caster draws with the depth effect of the first one (same source effect, same defines) and holds a reference to it...
            expect(depthEffect._refCount).toBe(refCount + 1);

            caster.dispose();

            // ...released with its entry when it is disposed, as the draw context of the entry
            expect([...depthEntries(wrapper).keys()]).toEqual([first.subMeshes[0]]);
            expect(depthEffect._refCount).toBe(refCount);
            expect(liveDrawContexts.size).toBe(drawContexts);
        }

        wrapper.dispose();
        expect(depthEntries(wrapper).size).toBe(0);
        expect(depthEffect._refCount).toBe(refCount - 1);
    });

    it("gives the uniform buffer slot of a removed caster's draw context to the caster that replaces it", async () => {
        // WebGPU: the draw contexts of the depth effects take owner-keyed slots of the left-over uniform buffer of the pipeline, as
        // WebGPUEngine._draw does (_updateOwnerKeyed) when a caster is drawn; a disposed context gives its slot back
        vi.spyOn(engine, "createDrawContext").mockImplementation(() => new WebGPUDrawContext({ releaseBuffer: () => true } as never, null as never) as never);
        const leftOver = new UniformBuffer(engine, undefined, true, "leftOver", false, true);
        leftOver.addUniform("value", 4);
        const slots = leftOver as unknown as { _buffers: unknown[]; _ownerCount: number; _slotByOwner: WeakMap<object, number> };
        const cameraMaterial = new StandardMaterial("camera", scene);
        const sourceMaterial = createScaledShaderMaterial(scene, "1.0", false);
        const wrapper = new ShadowDepthWrapper(sourceMaterial, scene, { standalone: true });
        cameraMaterial.shadowDepthWrapper = wrapper;
        const generator = createGenerator();
        const renderPassId = generator.getShadowMap()!.renderPassId;
        const contextOf = (mesh: Mesh) => wrapper.getEffect(mesh.subMeshes[0], generator, renderPassId)?.drawContext as unknown as WebGPUDrawContext | undefined;
        const drawn = new Set<Mesh>();
        generator.onBeforeShadowMapRenderMeshObservable.add((mesh) => {
            const context = contextOf(mesh as Mesh);
            if (context) {
                leftOver._updateOwnerKeyed(context);
                drawn.add(mesh as Mesh);
            }
        });

        const first: Mesh = CreateSphere("first", { diameter: 2, segments: 4 }, scene);
        first.material = cameraMaterial;
        generator.addShadowCaster(first);
        await vi.waitFor(() => {
            frame();
            expect(drawn.has(first)).toBe(true);
        });
        const firstSlot = slots._slotByOwner.get(contextOf(first)!);

        const taken: (number | undefined)[] = [];
        const sizes: number[] = [];
        for (let i = 0; i < 3; ++i) {
            const caster: Mesh = CreateSphere(`caster${i}`, { diameter: 1, segments: 4 }, scene);
            caster.position.x = 2;
            caster.material = cameraMaterial;
            generator.addShadowCaster(caster);
            await vi.waitFor(() => {
                frame();
                expect(drawn.has(caster)).toBe(true);
            });
            const context = contextOf(caster)!;
            const slot = slots._slotByOwner.get(context);
            // the casters share one depth effect, hence one left-over buffer of the pipeline on WebGPU
            expect(wrapper.getEffect(caster.subMeshes[0], generator, renderPassId)?.effect).toBe(wrapper.getEffect(first.subMeshes[0], generator, renderPassId)?.effect);
            expect(slot).toBeTypeOf("number");
            expect(slot).not.toBe(firstSlot);
            taken.push(slot);
            sizes.push(slots._buffers.length);
            expect(slots._ownerCount).toBe(2);

            caster.dispose();
            // the entry of the caster is removed with its draw context, which gives its slot back at once
            expect(slots._slotByOwner.has(context)).toBe(false);
            expect(slots._ownerCount).toBe(1);
            frame();
        }
        // each replacement reuses the slot the previous caster gave back, and the buffer grows no further
        expect(taken).toEqual([taken[0], taken[0], taken[0]]);
        expect(sizes).toEqual([sizes[0], sizes[0], sizes[0]]);
        expect(slots._slotByOwner.get(contextOf(first)!)).toBe(firstSlot);
        wrapper.dispose();
        expect(slots._ownerCount).toBe(0);
        leftOver.dispose();
    });

    it("stops watching the release of render passes once the meshes holding depth effects are disposed", async () => {
        const material = new StandardMaterial("mat", scene);
        const wrapper = new ShadowDepthWrapper(material, scene);
        material.shadowDepthWrapper = wrapper;
        const generator = createGenerator();
        const releaseObservers = () => (engine as unknown as { _onReleaseRenderPassObservable?: { observers: unknown[] } })._onReleaseRenderPassObservable?.observers.length ?? 0;
        const before = releaseObservers();

        for (let i = 0; i < 2; ++i) {
            const sphere: Mesh = CreateSphere(`sphere${i}`, { diameter: 2, segments: 4 }, scene);
            sphere.material = material;
            generator.addShadowCaster(sphere);
            await vi.waitFor(() => {
                scene.render();
                expect(depthEntries(wrapper).size).toBe(1);
            });
            expect(releaseObservers()).toBe(before + 1);

            // the engine outlives the wrapper: it does not keep the wrapper of meshes that are all gone
            sphere.dispose();
            expect(depthEntries(wrapper).size).toBe(0);
            // the observable unregisters an observer at the next tick
            await vi.waitFor(() => expect(releaseObservers()).toBe(before));
        }
    });

    it("stops watching the release of render passes once its meshes are disposed after a compilation that notifies no sub mesh", async () => {
        const material = new PBRMaterial("pbr", scene);
        const wrapper = new ShadowDepthWrapper(material, scene);
        material.shadowDepthWrapper = wrapper;
        const generator = createGenerator();
        const releaseObservers = () => (engine as unknown as { _onReleaseRenderPassObservable?: { observers: unknown[] } })._onReleaseRenderPassObservable?.observers.length ?? 0;
        const before = releaseObservers();

        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        sphere.material = material;
        generator.addShadowCaster(sphere);
        // PBRMaterial.forceCompilation notifies its effect without a sub mesh
        const created = vi.fn();
        material.onEffectCreatedObservable.add((params) => created(params.subMesh));
        await material.forceCompilationAsync(sphere);
        expect(created).toHaveBeenCalledWith(null);
        await vi.waitFor(() => {
            scene.render();
            expect(depthEntries(wrapper).size).toBe(1);
        });

        sphere.dispose();
        // the observable unregisters an observer at the next tick
        await vi.waitFor(() => expect(releaseObservers()).toBe(before));
    });

    it("releases the depth effects of the passes of a shadow map that is recreated or disposed, taking the compiled effect again", async () => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const material = new StandardMaterial("mat", scene);
        sphere.material = material;
        new DisplacePlugin(material);
        const wrapper = new ShadowDepthWrapper(material, scene);
        material.shadowDepthWrapper = wrapper;
        const generator = createGenerator();
        generator.addShadowCaster(sphere);
        const drawnEffect = () => wrapper.getEffect(sphere.subMeshes[0], generator, generator.getShadowMap()!.renderPassId)?.effect;

        await vi.waitFor(() => {
            frame();
            expect(drawnEffect()?.isReady()).toBe(true);
        });
        const depthEffect = drawnEffect()!;
        const refCount = depthEffect._refCount;
        expect(refCount).toBe(1);

        for (const size of [128, 32, 64]) {
            // a new size recreates the shadow map, with new render passes
            const renderPassId = generator.getShadowMap()!.renderPassId;
            generator.getShadowMap()!.resize(size);
            expect(generator.getShadowMap()!.renderPassId).not.toBe(renderPassId);

            // the new pass takes the compiled depth effect again...
            await vi.waitFor(() => {
                frame();
                expect(drawnEffect()).toBe(depthEffect);
            });
            // ...and the retired pass releases its reference at the end of the next frame
            await vi.waitFor(() => {
                frame();
                expect(depthEffect._refCount).toBe(refCount);
            });
            for (let i = 0; i < 3; ++i) {
                frame();
            }
            expect(depthEffect._refCount).toBe(refCount);
            expect([...depthEntries(wrapper).values()].map((entries) => entries.size)).toEqual([1]);
        }

        generator.dispose();
        expect(depthEntries(wrapper).size).toBe(0);
        await vi.waitFor(() => {
            frame();
            expect(depthEffect._refCount).toBe(0);
        });
    });

    it.each([
        ["float[2] in place of vec4[2]", { size: 4, type: "vec4", arraySize: 2 }, { size: 1, type: "float", arraySize: 2 }],
        ["vec4[4] in place of mat4", { size: 16, type: "mat4" }, { size: 4, type: "vec4", arraySize: 4 }],
    ])("does not bind a render pass material whose uniform has the offset and padded size of the source one but another shape (%s)", async (_, sourceShape, boundShape) => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        // the depth effect comes from the material of the camera pass...
        const sourceMaterial = new StandardMaterial("source", scene);
        sphere.material = sourceMaterial;
        new PairPlugin(sourceMaterial, sourceShape);
        const wrapper = new ShadowDepthWrapper(sourceMaterial, scene);
        sourceMaterial.shadowDepthWrapper = wrapper;

        // ...and the shadow map binds another material, whose "pair" uniform has another shape
        const generator = createGenerator();
        generator.addShadowCaster(sphere);
        const boundMaterial = new StandardMaterial("bound", scene);
        new PairPlugin(boundMaterial, boundShape);
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(generator.getShadowMap()!.renderPassId, boundMaterial);

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));
        const warnings = vi.spyOn(Logger, "Warn");

        await vi.waitFor(() => {
            scene.render();
            expect(sourceMaterial.isReadyForSubMesh(sphere, sphere.subMeshes[0])).toBe(true);
            expect(uniformBuffer(boundMaterial)._uniformLocations["pair"]).toBeDefined();
        });
        for (let i = 0; i < 5; ++i) {
            scene.render();
        }

        // same offset and same padded size...
        expect(uniformBuffer(boundMaterial)._uniformLocations["pair"]).toBe(uniformBuffer(sourceMaterial)._uniformLocations["pair"]);
        expect(uniformBuffer(boundMaterial)._uniformSizes["pair"]).toBe(uniformBuffer(sourceMaterial)._uniformSizes["pair"]);
        // ...but not the same shape: the caster is left out of the shadow map, with one warning
        expect(drawnSources).toEqual([]);
        expect(warnings.mock.calls.filter(([message]) => String(message).includes("does not match"))).toHaveLength(1);
    });

    it("draws the shadow map with a source effect compiled for the new layout when an instance of the same plugin class is inserted ahead", async () => {
        const sphere: Mesh = CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const material = new StandardMaterial("mat", scene);
        sphere.material = material;
        new SlotPlugin(material, "SlotA", 200, "slotA");
        material.shadowDepthWrapper = new ShadowDepthWrapper(material, scene);
        const generator = createGenerator();
        generator.addShadowCaster(sphere);

        const drawnSources: string[] = [];
        generator.onBeforeShadowMapRenderObservable.add((effect) => drawnSources.push(effect.vertexSourceCodeBeforeMigration));
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        const offsetBefore = uniformBuffer(material)._uniformLocations["slotA"];
        expect(drawnSources.filter((source) => !source.includes("slotA") || source.includes("slotB"))).toEqual([]);

        // a second instance of the class, with the same defines, sorts ahead of the first one and shifts its uniform; it stays behind
        // the plugins of the material (DetailMap, 140), so the defines keep their order
        drawnSources.length = 0;
        new SlotPlugin(material, "SlotB", 150, "slotB");
        await vi.waitFor(() => {
            scene.render();
            expect(drawnSources.length).toBeGreaterThan(0);
        });
        for (let i = 0; i < 3; ++i) {
            scene.render();
        }

        expect(uniformBuffer(material)._uniformLocations["slotA"]).toBeGreaterThan(offsetBefore);
        // every shadow draw used a shader that declares slotB ahead of slotA, as the new uniform buffer lays them out
        const declaresNewLayout = (source: string) => source.includes("slotB") && source.indexOf("slotB") < source.indexOf("slotA");
        expect(drawnSources.filter((source) => !declaresNewLayout(source))).toEqual([]);
        expect(declaresNewLayout(material.getEffect()!.vertexSourceCodeBeforeMigration)).toBe(true);
    });

    it("keeps one effect for the materials whose plugins declare the same uniforms in the same order", async () => {
        const createCaster = (name: string, x: number, slots: Array<[string, number]>) => {
            const mesh = CreateSphere(name, { diameter: 1, segments: 4 }, scene);
            mesh.position.x = x;
            const material = new StandardMaterial(name, scene);
            for (const [uniformName, priority] of slots) {
                new SlotPlugin(material, uniformName, priority, uniformName);
            }
            mesh.material = material;
            return mesh;
        };
        const meshes = [
            createCaster("a", -2, [["slotA", 200]]),
            createCaster("b", 0, [["slotA", 200]]),
            createCaster("c", 2, [
                ["slotB", 150],
                ["slotA", 200],
            ]),
            createCaster("d", 4, [
                ["slotA", 150],
                ["slotB", 200],
            ]),
        ];
        await vi.waitFor(() => {
            scene.render();
            expect(meshes.every((mesh) => mesh.subMeshes[0].effect?.isReady())).toBe(true);
        });

        // the defines are the same for c and d: only the uniforms tell their layouts apart
        const [a, b, c, d] = meshes.map((mesh) => mesh.subMeshes[0].effect);
        expect(b).toBe(a);
        expect(new Set([a, c, d]).size).toBe(3);

        // the layout is part of the key of the effect in the cache of the engine, and leaves it with the effects compiled for it
        const compiledKeys = () => Object.keys((engine as unknown as { _compiledEffects: Record<string, unknown> })._compiledEffects);
        const layoutOfD = ",slotA:vec4:4,slotB:vec4:4;";
        expect(compiledKeys().filter((key) => key.includes(layoutOfD))).toHaveLength(1);
        meshes[3].dispose(false, true);
        // the engine releases the effects of a disposed material at the end of a frame
        await vi.waitFor(() => {
            frame();
            expect(compiledKeys().filter((key) => key.includes(layoutOfD))).toHaveLength(0);
        });
    });

    it("does not share the effect of materials whose plugins lay out the buffer alike but declare other uniforms outside it", async () => {
        // the shaders read the declarations of the plugins outside the buffer where uniform buffers are not supported
        (engine as unknown as { _webGLVersion: number })._webGLVersion = 1;
        const createCaster = (name: string, x: number, declarations: { vertex?: string; fragment?: string }) => {
            const mesh = CreateSphere(name, { diameter: 1, segments: 4 }, scene);
            mesh.position.x = x;
            const material = new StandardMaterial(name, scene);
            new DeclarationPlugin(material, declarations);
            mesh.material = material;
            return mesh;
        };
        // same class, same defines and same uniform in the buffer: only the declarations outside the buffer differ
        const meshes = [
            createCaster("a", -2, { fragment: "uniform float extraA;" }),
            createCaster("b", 0, { fragment: "uniform float extraA;" }),
            createCaster("c", 2, { fragment: "uniform float extraB;" }),
            createCaster("d", 4, { vertex: "uniform float extraB;" }),
            // longer than the longest token the GLSL preprocessor accepts (256 characters in WebGL1), once encoded
            createCaster("e", -4, { fragment: Array.from({ length: 40 }, (_, i) => `uniform float extraLong${i};`).join("\n") }),
        ];
        await vi.waitFor(() => {
            scene.render();
            expect(meshes.every((mesh) => mesh.subMeshes[0].effect?.isReady())).toBe(true);
        });

        const [a, b, c, d, e] = meshes.map((mesh) => mesh.subMeshes[0].effect!);
        expect(b).toBe(a);
        expect(new Set([a, c, d, e]).size).toBe(4);
        // the value is made of short tokens
        const value = /MATERIALPLUGIN_UNIFORMLAYOUT (.*)/.exec(e.defines)![1];
        expect(value.length).toBeGreaterThan(1000);
        expect(Math.max(...value.split(/[^A-Za-z0-9_]/).map((token) => token.length))).toBeLessThanOrEqual(65);
        expect(e.fragmentSourceCodeBeforeMigration).toContain("extraLong39");
        // each effect was compiled with the declarations of its own material
        expect(
            [a, c, d].map((effect) => [effect.vertexSourceCodeBeforeMigration.includes("extraB"), effect.fragmentSourceCodeBeforeMigration.match(/extra[AB]/)?.[0] ?? null])
        ).toEqual([
            [false, "extraA"],
            [false, "extraB"],
            [true, null],
        ]);
    });
});
