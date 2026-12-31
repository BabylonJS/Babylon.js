import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { type IPipelineContext } from "core/Engines/IPipelineContext";
import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { Vector3 } from "core/Maths/math.vector";
import { BackgroundMaterial } from "core/Materials/Background/backgroundMaterial";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { type PushMaterial } from "core/Materials/pushMaterial";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type Material } from "core/Materials/material";
import { MaterialPluginBase } from "core/Materials/materialPluginBase";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Texture } from "core/Materials/Textures/texture";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { serializeAsTexture } from "core/Misc/decorators";
import { RegisterClass } from "core/Misc/typeStore";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Describes the test suite.
 */
describe("Babylon Material", function () {
    let subject: Engine;

    /**
     * Create a new engine subject before each test.
     */
    beforeEach(function () {
        subject = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
    });

    describe("#FrozenMaterialLightBinding", () => {
        it.each([
            { materialName: "StandardMaterial", createMaterial: (scene: Scene) => new StandardMaterial("material", scene) },
            { materialName: "PBRMaterial", createMaterial: (scene: Scene) => new PBRMaterial("material", scene) },
            { materialName: "OpenPBRMaterial", createMaterial: (scene: Scene) => new OpenPBRMaterial("material", scene) },
            { materialName: "BackgroundMaterial", createMaterial: (scene: Scene) => new BackgroundMaterial("material", scene) },
        ])("binds lights for frozen $materialName when uniform buffers must be rebound every draw", async ({ createMaterial }) => {
            subject._features.needToAlwaysBindUniformBuffers = true;

            const scene = new Scene(subject);
            new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            scene.updateTransformMatrix(true);
            const mesh = MeshBuilder.CreateBox("mesh", { size: 1 }, scene);
            const material: PushMaterial = createMaterial(scene);
            const light = new HemisphericLight("light", Vector3.Up(), scene);
            const bindLight = vi.spyOn(light, "_bindLight");
            mesh.material = material;

            const subMesh = mesh.subMeshes[0];
            await material.forceCompilationAsync(mesh);
            expect(material.isReadyForSubMesh(mesh, subMesh, false)).toBe(true);

            material.freeze();
            material.bindForSubMesh(mesh.getWorldMatrix(), mesh, subMesh);
            bindLight.mockClear();

            material.bindForSubMesh(mesh.getWorldMatrix(), mesh, subMesh);

            expect(bindLight).toHaveBeenCalledTimes(1);

            scene.dispose();
        });
    });

    describe("#PBRMaterial", () => {
        it("forceCompilation of a single material", async () => {
            const scene = new Scene(subject);
            const mesh = MeshBuilder.CreateBox("mesh", { size: 1 }, scene);
            const material = new PBRMaterial("material", scene);
            expect(await material.forceCompilationAsync(mesh)).toBeUndefined();
        });
        it("forceCompilation of already compiled material", async () => {
            const scene = new Scene(subject);
            const mesh = MeshBuilder.CreateBox("mesh", { size: 1 }, scene);
            const material = new PBRMaterial("material", scene);
            material.albedoTexture = new Texture("/Playground/scenes/BoomBox/BoomBox_baseColor.png", scene);
            expect(
                await material.forceCompilationAsync(mesh).then(() => {
                    return material.forceCompilationAsync(mesh);
                })
            ).toBeUndefined();
        });
        it("forceCompilation of same material in parallel", async () => {
            const scene = new Scene(subject);
            const mesh = MeshBuilder.CreateBox("mesh", { size: 1 }, scene);
            const material = new PBRMaterial("material", scene);
            material.albedoTexture = new Texture("/Playground/scenes/BoomBox/BoomBox_baseColor.png", scene);
            expect(await Promise.all([material.forceCompilationAsync(mesh), material.forceCompilationAsync(mesh)])).toHaveLength(2);
        });
        it("Clone PBR material with and without cloning repeated textures", () => {
            const scene = new Scene(subject);
            const baseMaterial = new PBRMaterial("material", scene);
            const texture = new Texture("/Playground/scenes/BoomBox/BoomBox_baseColor.png", scene);
            baseMaterial.albedoTexture = texture;
            baseMaterial.opacityTexture = texture;
            const repeatCloneMaterial = baseMaterial.clone("repeatClonedMaterial", false);
            expect(Object.is(repeatCloneMaterial.albedoTexture, repeatCloneMaterial.opacityTexture)).toBe(false);

            const noRepeatCloneMaterial = baseMaterial.clone("noRepeatClonedMaterial", true);
            expect(Object.is(noRepeatCloneMaterial.albedoTexture, noRepeatCloneMaterial.opacityTexture)).toBe(true);
        });

        it("uses the surface index of refraction as the default volume index", () => {
            const scene = new Scene(subject);
            const material = new PBRMaterial("material", scene);

            expect(material.subSurface.volumeIndexOfRefraction).toBe(1.5);

            material.subSurface.indexOfRefraction = 1.3;
            expect(material.subSurface.volumeIndexOfRefraction).toBe(1.3);

            material.subSurface.volumeIndexOfRefraction = 1.1;
            expect(material.subSurface.volumeIndexOfRefraction).toBe(1.1);

            material.subSurface.volumeIndexOfRefraction = 0;
            expect(material.subSurface.volumeIndexOfRefraction).toBe(1.3);
        });

        it("Clone Standard material with and without cloning repeated textures", () => {
            const scene = new Scene(subject);
            const baseMaterial = new StandardMaterial("material", scene);
            const texture = new Texture("/Playground/scenes/BoomBox/BoomBox_baseColor.png", scene);
            baseMaterial.diffuseTexture = texture;
            baseMaterial.opacityTexture = texture;
            const repeatCloneMaterial = baseMaterial.clone("repeatClonedMaterial", false);
            expect(Object.is(repeatCloneMaterial.diffuseTexture, repeatCloneMaterial.opacityTexture)).toBe(false);

            const noRepeatCloneMaterial = baseMaterial.clone("noRepeatClonedMaterial", true);
            expect(Object.is(noRepeatCloneMaterial.diffuseTexture, noRepeatCloneMaterial.opacityTexture)).toBe(true);
        });

        describe("cloning the plugins", () => {
            it("creates only the textures that the clone uses", () => {
                const scene = new Scene(subject);
                const material = new PBRMaterial("material", scene);
                material.clearCoat.texture = new Texture("clearCoat.png", scene);
                material.clearCoat.texture.level = 0.5;
                material.sheen.texture = new Texture("sheen.png", scene);
                material.detailMap.texture = new Texture("detail.png", scene);
                material.subSurface.refractionTexture = new RenderTargetTexture("opaqueSceneTexture", 16, scene);
                const textures = scene.textures.slice();

                const clone = material.clone("clone");
                expect(scene.textures.slice(textures.length)).toEqual([clone.clearCoat.texture, clone.sheen.texture, clone.detailMap.texture]);
                expect(clone.clearCoat.texture!.name).toBe("clearCoat.png");
                expect(clone.clearCoat.texture!.level).toBe(0.5);
                expect(clone.subSurface.refractionTexture).toBe(material.subSurface.refractionTexture);

                clone.subSurface.refractionTexture = null;
                clone.dispose(false, true);
                expect(scene.textures).toEqual(textures);
            });

            it("creates the plugins the clone doesn't have, with the settings only their parse function restores", () => {
                class DirtPlugin extends MaterialPluginBase {
                    @serializeAsTexture()
                    public texture: Nullable<BaseTexture> = null;
                    public amount = 0;
                    constructor(material: Material) {
                        super(material, "Dirt", 200);
                    }
                    public override getClassName() {
                        return "DirtPlugin";
                    }
                    public override serialize() {
                        return { ...super.serialize(), amount: this.amount };
                    }
                    public override parse(source: any, scene: Scene, rootUrl: string) {
                        super.parse(source, scene, rootUrl);
                        this.amount = source.amount;
                    }
                }
                RegisterClass("BABYLON.DirtPlugin", DirtPlugin);

                const scene = new Scene(subject);
                const material = new StandardMaterial("material", scene);
                const plugin = new DirtPlugin(material);
                plugin.texture = new Texture("dirt.png", scene);
                plugin.amount = 0.7;

                const clone = material.clone("clone");
                const clonedPlugin = clone.pluginManager!.getPlugin<DirtPlugin>("Dirt")!;
                expect(clonedPlugin.amount).toBe(0.7);
                expect(clonedPlugin.texture!.name).toBe("dirt.png");
                expect(scene.textures).toEqual([plugin.texture, clonedPlugin.texture]);
            });
        });

        it("updates primary colors when changing background material highlight level", () => {
            const scene = new Scene(subject);
            const material = new BackgroundMaterial("material", scene);
            const computePrimaryColorsSpy = vi.spyOn(material as any, "_computePrimaryColors");

            expect(material.primaryColor.r).toBe(1);

            material.primaryColorHighlightLevel = 0.5;

            expect(computePrimaryColorsSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe("#forceCompilation", () => {
        it("calls the onCompiled of a material that stores its effects on the submeshes once when the compilation takes several polls", async () => {
            const scene = new Scene(subject);
            const mesh = MeshBuilder.CreateBox("mesh", { size: 1 }, scene);
            const material = new StandardMaterial("material", scene);
            const onCompiled = vi.fn();
            material.onCompiled = onCompiled;
            // Holds the compilation of the effect, so that forceCompilation polls the material several times before it is compiled
            const prepare = subject._preparePipelineContextAsync;
            let compile: (() => void) | undefined;
            vi.spyOn(subject, "_preparePipelineContextAsync").mockImplementationOnce((...args) => {
                compile = () => prepare.call(subject, ...args);
            });
            // The effect of the temporary submesh after each poll (forceCompilation then gives it to the material and clears the submesh)
            const isReadyForSubMeshOriginal = material.isReadyForSubMesh;
            const polledEffects: unknown[] = [];
            const isReadyForSubMesh = vi.spyOn(material, "isReadyForSubMesh").mockImplementation((polledMesh, subMesh, useInstances) => {
                const isReady = isReadyForSubMeshOriginal.call(material, polledMesh, subMesh, useInstances);
                polledEffects.push(subMesh.effect);
                return isReady;
            });

            const compiled = new Promise<void>((resolve) => material.forceCompilation(mesh, () => resolve()));
            await vi.waitFor(() => expect(compile).toBeDefined());
            const polls = isReadyForSubMesh.mock.calls.length;
            await vi.waitFor(() => expect(isReadyForSubMesh.mock.calls.length).toBeGreaterThan(polls + 2));
            compile!();
            await compiled;

            expect(polledEffects[0]).toBeTruthy();
            expect(new Set(polledEffects).size).toBe(1);
            expect(onCompiled).toHaveBeenCalledExactlyOnceWith(polledEffects[0]);

            scene.dispose();
        });

        it("waits for the new variant when diffuseTexture changes while the first compile is pending", async () => {
            const scene = new Scene(subject);
            const mesh = MeshBuilder.CreateBox("mesh", { size: 1 }, scene);
            const material = new StandardMaterial("material", scene);
            const onCompiled = vi.fn();

            // Prepare a ready texture before forceCompilation starts
            const texture = new Texture("/test.png", scene);
            await vi.waitFor(() => expect(texture.isReady()).toBe(true));

            // Hold the first compilation so that forceCompilation polls several times
            const prepare = subject._preparePipelineContextAsync;
            let firstCompile: (() => void) | undefined;
            vi.spyOn(subject, "_preparePipelineContextAsync").mockImplementationOnce((...args) => {
                firstCompile = () => prepare.call(subject, ...args);
            });
            const isReadyForSubMesh = vi.spyOn(material, "isReadyForSubMesh");

            material.forceCompilation(mesh, (mat) => onCompiled(mat));
            await vi.waitFor(() => expect(firstCompile).toBeDefined());

            // Change a shader-affecting property while the first compile is held
            material.diffuseTexture = texture;

            // Release the first compile — forceCompilation must not resolve with the untextured variant
            firstCompile!();
            // Give forceCompilation time to poll again and pick up the textured variant
            await vi.waitFor(() => expect(onCompiled).toHaveBeenCalledOnce());

            // The last isReadyForSubMesh call that resolved forceCompilation must have used the textured defines
            const lastCall = isReadyForSubMesh.mock.calls[isReadyForSubMesh.mock.calls.length - 1];
            const tempSubMesh = lastCall[1] as { materialDefines: { DIFFUSE: boolean } };
            expect(tempSubMesh.materialDefines.DIFFUSE).toBe(true);
            expect(onCompiled).toHaveBeenCalledExactlyOnceWith(material);

            scene.dispose();
        });

        it("completes for a ShaderMaterial when the engine compiles its programs asynchronously, like the native engine", async () => {
            // Like ThinNativeEngine with parallelShaderCompile: the pipeline context is asynchronous, the engine reports the preparation
            // before the program is compiled, _executeWhenRenderingStateIsCompiled only chains the action to onCompiled, and the
            // compilation calls onCompiled once, later
            type AsyncPipelineContext = IPipelineContext & { onCompiled?: () => void; complete: () => void };
            const createPipelineContext = subject.createPipelineContext;
            vi.spyOn(subject, "createPipelineContext").mockImplementation((shaderProcessingContext) => {
                const pipelineContext = createPipelineContext.call(subject, shaderProcessingContext) as AsyncPipelineContext;
                let isCompiled = false;
                Object.defineProperty(pipelineContext, "isAsync", { get: () => true });
                Object.defineProperty(pipelineContext, "isReady", { get: () => isCompiled });
                pipelineContext.complete = () => {
                    isCompiled = true;
                    pipelineContext.onCompiled?.();
                };
                return pipelineContext;
            });
            const prepare = subject._preparePipelineContextAsync;
            vi.spyOn(subject, "_preparePipelineContextAsync").mockImplementation((pipelineContext, ...args) => {
                setTimeout(() => (pipelineContext as AsyncPipelineContext).complete(), 50);
                prepare.call(subject, pipelineContext, ...args);
            });
            vi.spyOn(subject, "_executeWhenRenderingStateIsCompiled").mockImplementation((pipelineContext, action) => {
                const asyncPipelineContext = pipelineContext as AsyncPipelineContext;
                const previous = asyncPipelineContext.onCompiled;
                asyncPipelineContext.onCompiled = previous
                    ? () => {
                          previous();
                          action();
                      }
                    : action;
            });

            const scene = new Scene(subject);
            // The test drives the shader completion and the forceCompilation retries, so that a failure leaves no retry running
            vi.useFakeTimers();
            try {
                const mesh = MeshBuilder.CreateBox("mesh", { size: 1 }, scene);
                const material = new ShaderMaterial(
                    "material",
                    scene,
                    { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: "void main() { gl_FragColor = vec4(1.0); }" },
                    { attributes: ["position"], uniforms: [] }
                );
                mesh.material = material;
                const isReadyForSubMesh = vi.spyOn(material, "isReadyForSubMesh");

                let compiled = false;
                const compilation = material.forceCompilationAsync(mesh).then(() => {
                    compiled = true;
                });
                // The compilation completes after the first poll, which then finds the effect not ready
                await vi.advanceTimersByTimeAsync(50);
                expect(compiled).toBe(false);
                // The next poll (every 16 ms) must find the compiled effect
                await vi.advanceTimersByTimeAsync(16);
                expect(compiled).toBe(true);
                await compilation;

                expect(isReadyForSubMesh.mock.calls.length).toBeGreaterThan(1);
                expect(material.isReadyForSubMesh(mesh, mesh.subMeshes[0])).toBe(true);
            } finally {
                vi.clearAllTimers();
                vi.useRealTimers();
                scene.dispose();
            }
        });
    });
});
