import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { type Material } from "core/Materials/material";
import { MaterialPluginBase } from "core/Materials/materialPluginBase";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { type PushMaterial } from "core/Materials/pushMaterial";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { ShadowDepthWrapper } from "core/Materials/shadowDepthWrapper";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type UniformBuffer } from "core/Materials/uniformBuffer";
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
        const bind = cameraMaterial.bindForSubMesh.bind(cameraMaterial);
        vi.spyOn(cameraMaterial, "bindForSubMesh").mockImplementation((world, mesh, subMesh) => {
            cameraSources.push(subMesh.effect!.vertexSourceCodeBeforeMigration);
            bind(world, mesh, subMesh);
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
});
