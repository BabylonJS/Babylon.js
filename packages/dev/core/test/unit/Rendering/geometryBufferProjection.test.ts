import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { type Engine } from "core/Engines/engine";
import "core/Engines/Extensions/engine.multiRender";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { ShaderStore } from "core/Engines/shaderStore";
import { BackgroundMaterial } from "core/Materials/Background/backgroundMaterial";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { FreeCamera } from "core/Cameras/freeCamera";
import "core/Culling/ray";
import { HighlightLayer } from "core/Layers/highlightLayer";
import "core/Layers/effectLayerSceneComponent";
import { LensFlare } from "core/LensFlares/lensFlare";
import { LensFlareSystem } from "core/LensFlares/lensFlareSystem";
import { Color3, Color4 } from "core/Maths/math.color";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { AbstractMesh } from "core/Meshes/abstractMesh";
import { Mesh } from "core/Meshes/mesh";
import { SubMesh } from "core/Meshes/subMesh";
import { VertexData } from "core/Meshes/mesh.vertexData";
import { InstancedMesh } from "core/Meshes/instancedMesh";
import { TransformNode } from "core/Meshes/transformNode";
import { SnapshotRenderingHelper } from "core/Misc/snapshotRenderingHelper";
import { ParticleSystem } from "core/Particles/particleSystem";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import "core/Rendering/boundingBoxRenderer";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer";
import "core/Rendering/geometryBufferRendererSceneComponent";
import "core/Rendering/prePassRendererSceneComponent";
import { Scene, ScenePerformancePriority } from "core/scene";
import { Sprite } from "core/Sprites/sprite";
import { SpriteManager } from "core/Sprites/spriteManager";
import "core/Sprites/spriteSceneComponent";

// Side-effect imports register the vertex shaders and their includes into ShaderStore.
import "core/Shaders/background.vertex";
import "core/Shaders/boundingBoxRenderer.fragment";
import "core/Shaders/boundingBoxRenderer.vertex";
import "core/Shaders/default.vertex";
import "core/Shaders/depth.vertex";
import "core/Shaders/geometry.fragment";
import "core/Shaders/geometry.vertex";
import "core/Shaders/openpbr.vertex";
import "core/Shaders/pass.fragment";
import "core/Shaders/pbr.vertex";
import "core/Shaders/postprocess.vertex";
import "core/ShadersWGSL/background.vertex";
import "core/ShadersWGSL/default.vertex";
import "core/ShadersWGSL/depth.vertex";
import "core/ShadersWGSL/geometry.vertex";
import "core/ShadersWGSL/openpbr.vertex";
import "core/ShadersWGSL/pbr.vertex";

// The GeometryBufferRenderer draws every mesh with its own "geometry" vertex shader, and depth-based effects compare what it
// rasterized with what the mesh's material rasterized. GPUs evaluate each program's floating-point expressions separately, so
// both programs must reach the clip-space position (and the clip distances) through the same operations: at large world
// coordinates `viewProjection * finalWorld * p` and `viewProjection * (finalWorld * p)` can fall on different sides of a pixel
// center. These tests compare, statement by statement, everything each output depends on.

const Languages = [
    ["GLSL", () => ShaderStore.ShadersStore, () => ShaderStore.IncludesShadersStore, "WEBGL2", /gl_ViewID_OVR/],
    ["WGSL", () => ShaderStore.ShadersStoreWGSL, () => ShaderStore.IncludesShadersStoreWGSL, "WEBGPU", /vertexInputs\.viewIndex/],
] as const;

const Bones = ["NUM_BONE_INFLUENCERS 4", "BonesPerMesh 2"];
const Variants: [string, string[]][] = [
    ["a plain mesh", []],
    ["instances", ["INSTANCES"]],
    ["thin instances", ["INSTANCES", "THIN_INSTANCES"]],
    ["bones", Bones],
    ["bones with extra influences", ["NUM_BONE_INFLUENCERS 8", "BonesPerMesh 2"]],
    ["baked vertex animation", [...Bones, "BAKED_VERTEX_ANIMATION_TEXTURE"]],
    ["instanced baked vertex animation", [...Bones, "BAKED_VERTEX_ANIMATION_TEXTURE", "INSTANCES"]],
    ["morph targets", ["MORPHTARGETS", "MORPHTARGETS_POSITION", "NUM_MORPH_INFLUENCERS 1"]],
    ["texture morph targets", ["MORPHTARGETS", "MORPHTARGETS_TEXTURE", "MORPHTARGETS_POSITION", "MORPHTARGETTEXTURE_HASPOSITIONS", "NUM_MORPH_INFLUENCERS 1"]],
    ["clip planes", ["CLIPPLANE", "CLIPPLANE2", "CLIPPLANE3", "CLIPPLANE4", "CLIPPLANE5", "CLIPPLANE6"]],
];

// The passes the geometry buffer must agree with, whether their shader supports morph targets,
// and any extra defines the geometry pass selects for that material's projection order.
const Passes: [string, string, boolean, string[]][] = [
    ["StandardMaterial", "defaultVertexShader", true, []],
    ["PBRMaterial", "pbrVertexShader", true, []],
    ["OpenPBRMaterial", "openpbrVertexShader", true, []],
    ["BackgroundMaterial", "backgroundVertexShader", false, ["PROJECT_WORLD_VIEW_PROJECTION"]],
    ["DepthRenderer", "depthVertexShader", true, []],
];

const ProjectionTarget = "OUT_POSITION";

describe("GeometryBufferRenderer rasterizes the same coverage as the color pass", () => {
    let engine: Engine;

    beforeAll(() => {
        engine = new NullEngine();
    });

    afterAll(() => {
        engine.dispose();
    });

    function preprocessRaw(source: string, defines: string[], includesShadersStore: Record<string, string>, platformName: string): string {
        const options = {
            defines: defines.map((define) => `#define ${define}`),
            indexParameters: { maxSimultaneousMorphTargets: 1, maxSimultaneousLights: 1, buffersCount: 1 },
            isFragment: false,
            shouldUseHighPrecisionShader: true,
            supportsUniformBuffers: true,
            shadersRepository: "",
            includesShadersStore,
            processor: null,
            version: "300",
            platformName,
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        } as unknown as _IProcessingOptions;
        let code = "";
        PreProcess(source, options, (processed) => (code = processed), engine);
        expect(code).not.toBe("");
        return code.slice(code.indexOf("main("));
    }

    function toStatements(code: string): string[] {
        return code
            .split(/[;{}\n]/)
            .map(normalize)
            .filter((statement) => statement.length > 0 && !statement.startsWith("#"));
    }

    function preprocess(source: string, defines: string[], includesShadersStore: Record<string, string>, platformName: string): string[] {
        return toStatements(preprocessRaw(source, defines, includesShadersStore, platformName));
    }

    // Normalizes one statement without changing its value: declarations become plain assignments, the clip-space output of both
    // languages becomes OUT_POSITION, uniform and attribute structure prefixes and whitespace are dropped, and an identity vec4 constructor around a vec4
    // expression (the geometry shader writes `vec4 worldPos = vec4(finalWorld * vec4(p, 1.0))`) is removed.
    function normalize(statement: string): string {
        let s = statement
            .trim()
            .replace(/^(?:var|let)\s+(\w+)\s*(?::\s*[\w<>,]+)?\s*=/, "$1=")
            .replace(/^(?:(?:highp|mediump|lowp)\s+)?(?:float|int|vec[234]|mat[234])\s+(\w+)\s*=/, "$1=")
            .replace(/^(?:gl_Position|vertexOutputs\.position)\s*=/, `${ProjectionTarget}=`)
            .replace(/\s+/g, "")
            .replace(/\b(?:vertexInputs|vertexOutputs|uniforms|scene|mesh)\./g, "");
        const identity = /^(worldPos=)vec4f?\((.*)\)$/.exec(s);
        if (identity && IsBalanced(identity[2]) && !HasTopLevelComma(identity[2])) {
            s = identity[1] + identity[2];
        }
        return s;
    }

    // The statements an output depends on, in program order, with plain copies (`positionUpdated = position`) propagated.
    function dependencies(statements: string[], target: number): string[] {
        const assignment = /^(\w+)(\+)?=(.*)$/;
        const identifiers = (expression: string) => expression.match(/[A-Za-z_]\w*/g) ?? [];
        const needed = new Set(identifiers(statements[target].slice(statements[target].indexOf("=") + 1)));
        const slice = [statements[target]];
        for (let i = target - 1; i >= 0; i--) {
            const match = assignment.exec(statements[i]);
            if (!match || !needed.has(match[1])) {
                continue;
            }
            slice.unshift(statements[i]);
            if (!match[2]) {
                needed.delete(match[1]);
            }
            for (const id of identifiers(match[3])) {
                needed.add(id);
            }
        }
        for (let i = 0; i < slice.length - 1; i++) {
            const copy = /^(\w+)=(\w+)$/.exec(slice[i]);
            if (copy && slice.every((statement, j) => j === i || (!statement.startsWith(`${copy[1]}=`) && !statement.startsWith(`${copy[1]}+=`)))) {
                const use = new RegExp(`\\b${copy[1]}\\b`, "g");
                slice.splice(i--, 1);
                for (let j = i + 1; j < slice.length; j++) {
                    slice[j] = slice[j].replace(use, copy[2]);
                }
            }
        }
        return slice;
    }

    function outputs(statements: string[], target: RegExp): string[][] {
        const found: string[][] = [];
        statements.forEach((statement, index) => {
            if (target.test(statement)) {
                found.push(dependencies(statements, index));
            }
        });
        return found;
    }

    describe.each(Languages)("%s", (_language, getShaders, getIncludes, platformName, viewIdPattern) => {
        const run = (shader: string, defines: string[]) => preprocess(getShaders()[shader], defines, getIncludes(), platformName);
        const runRaw = (shader: string, defines: string[]) => preprocessRaw(getShaders()[shader], defines, getIncludes(), platformName);
        const projection = new RegExp(`^${ProjectionTarget}=`);
        const clipDistances = /^fClipDistance\d?=/;

        describe.each(Passes)("%s", (_pass, shader, supportsMorphTargets, geometryDefines) => {
            it.each(Variants.filter(([name]) => supportsMorphTargets || !name.includes("morph")))(
                "computes the clip-space position and clip distances like the geometry pass for %s",
                (_variant, defines) => {
                    const geometry = run("geometryVertexShader", [...defines, ...geometryDefines]);
                    const color = run(shader, defines);

                    const geometryProjection = outputs(geometry, projection);
                    expect(geometryProjection).toHaveLength(1);
                    expect(outputs(color, projection)).toEqual(geometryProjection);
                    expect(outputs(color, clipDistances)).toEqual(outputs(geometry, clipDistances));
                }
            );
        });

        // A multiview color pass draws both eyes at once; check the actual eye predicate so reversing the branch fails.
        describe.each(Passes.filter(([pass]) => pass !== "DepthRenderer"))("%s with MULTIVIEW", (_pass, shader, _supportsMorphTargets, geometryDefines) => {
            it.each(Variants.filter(([name]) => !name.includes("morph")))("projects each eye under the matching ViewID branch for %s", (_variant, defines) => {
                const geometry = outputs(run("geometryVertexShader", [...defines, ...geometryDefines]), projection);
                const rawColor = runRaw(shader, [...defines, "MULTIVIEW"]);

                const multiviewBlock = new RegExp(`if\\s*\\(\\s*${viewIdPattern.source}\\s*==\\s*0u\\s*\\)\\s*\\{([^{}]*)\\}\\s*else\\s*\\{([^{}]*)\\}`).exec(rawColor);
                expect(multiviewBlock).not.toBeNull();

                const prefix = toStatements(rawColor.slice(0, multiviewBlock!.index));
                const eye0 = outputs([...prefix, ...toStatements(multiviewBlock![1])], projection);
                const eye1 = outputs([...prefix, ...toStatements(multiviewBlock![2])], projection);

                expect(geometry).toHaveLength(1);
                expect(eye0).toEqual([geometry[0]]);
                expect(eye1).toEqual([geometry[0].map((statement) => statement.replace(/\bviewProjection\b/g, "viewProjectionR"))]);
            });
        });

        // The geometry pass's velocity is unchanged and still matches the color pass's prepass velocity.
        it.each(Variants.filter(([name]) => !name.includes("bones") && !name.includes("baked")))("computes velocity like the PBR prepass for %s", (_variant, defines) => {
            const velocity = /^v(?:Current|Previous)Position=/;
            const geometry = outputs(run("geometryVertexShader", [...defines, "VELOCITY"]), velocity);
            const color = outputs(run("pbrVertexShader", [...defines, "PREPASS", "PREPASS_VELOCITY"]), velocity);

            expect(geometry).toHaveLength(2);
            expect(color).toEqual(geometry);
        });
    });

    it("selects PROJECT_WORLD_VIEW_PROJECTION in GeometryBufferRenderer according to the material's color projection", async () => {
        const gbrEngine = new NullEngine();
        gbrEngine.getCaps().maxDrawBuffers = 8;
        gbrEngine.getCaps().drawBuffersExtension = true;
        gbrEngine.getCaps().instancedArrays = true;
        vi.spyOn(gbrEngine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(gbrEngine, "clearAttachments").mockImplementation(() => {});
        vi.spyOn(gbrEngine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(gbrEngine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, gbrEngine);
            const textureCount = options.textureCount ?? 1;
            target._attachments = Array.from({ length: textureCount }, (_, index) => index + 1);
            target.setTextures(
                Array.from({ length: textureCount + (options.generateDepthTexture ? 1 : 0) }, () => new InternalTexture(gbrEngine, InternalTextureSource.MultiRenderTarget))
            );
            return target;
        });

        const scene = new Scene(gbrEngine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        const renderer = new GeometryBufferRenderer(scene);
        const mesh = CreatePlane("plane", { size: 1 }, scene);
        const subMesh = mesh.subMeshes[0];
        const gbrPassId = renderer.getGBuffer().renderPassId;

        const waitForReady = async () => {
            const prevPassId = gbrEngine.currentRenderPassId;
            try {
                gbrEngine.currentRenderPassId = gbrPassId;
                await vi.waitFor(() => expect(renderer.isReady(subMesh, false)).toBe(true));
                return subMesh._getDrawWrapper(gbrPassId)?.defines ?? "";
            } finally {
                gbrEngine.currentRenderPassId = prevPassId;
            }
        };

        try {
            mesh.material = new StandardMaterial("std", scene);
            expect(await waitForReady()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            mesh.material = new PBRMaterial("pbr", scene);
            expect(await waitForReady()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            mesh.material = new OpenPBRMaterial("openpbr", scene);
            expect(await waitForReady()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            mesh.material = new BackgroundMaterial("bg", scene);
            expect(await waitForReady()).toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            // Switching back to a worldPos-projected material clears the define.
            const std2 = new StandardMaterial("std2", scene);
            mesh.material = std2;
            expect(await waitForReady()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            // A camera-only BackgroundMaterial override selects PROJECT_WORLD_VIEW_PROJECTION for the G-buffer
            // even while the G-buffer pass itself resolves mesh.material (StandardMaterial) for other defines.
            camera.renderPassId = gbrEngine.createRenderPassId("cameraColorPass");
            const bgOverride = new BackgroundMaterial("bgOverride", scene);
            mesh.setMaterialForRenderPass(camera.renderPassId, bgOverride);
            expect(await waitForReady()).toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            // Removing the camera-only override restores StandardMaterial's worldPos-first projection.
            mesh.setMaterialForRenderPass(camera.renderPassId, undefined);
            expect(await waitForReady()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

            // When camera.outputRenderTarget has its own renderPassId and resolves a different material from
            // camera.renderPassId, both the color pass and PrePassRenderer use outputTarget.renderPassId.
            const outputTarget = new RenderTargetTexture("cameraOutput", 64, scene);
            try {
                camera.outputRenderTarget = outputTarget;
                const bgBase = new BackgroundMaterial("bgBase", scene);
                const stdOutputOverride = new StandardMaterial("stdOutputOverride", scene);
                mesh.material = bgBase;
                mesh.setMaterialForRenderPass(outputTarget.renderPassId, stdOutputOverride);

                // Without PrePassRenderer, the color draw uses outputTarget.renderPassId (StandardMaterial).
                expect(scene._getColorRenderPassId(camera)).toBe(outputTarget.renderPassId);
                expect(await waitForReady()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

                // With PrePassRenderer enabled, the color draw still uses outputTarget.renderPassId (StandardMaterial).
                const prePass = scene.enablePrePassRenderer();
                expect(prePass).not.toBeNull();
                expect(scene._getColorRenderPassId(camera)).toBe(outputTarget.renderPassId);
                expect(await waitForReady()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

                // Reversing the two materials confirms the opposite direction: outputTarget has BackgroundMaterial,
                // camera.renderPassId has StandardMaterial.
                mesh.material = stdOutputOverride;
                mesh.setMaterialForRenderPass(outputTarget.renderPassId, bgBase);
                expect(await waitForReady()).toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

                // Clearing camera.outputRenderTarget returns the color draw to camera.renderPassId (StandardMaterial).
                camera.outputRenderTarget = null;
                expect(scene._getColorRenderPassId(camera)).toBe(camera.renderPassId);
                expect(await waitForReady()).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

                // Disabling PrePassRenderer keeps camera.renderPassId when outputRenderTarget is null, and
                // returns to outputTarget.renderPassId when outputRenderTarget is restored.
                scene.disablePrePassRenderer();
                camera.outputRenderTarget = outputTarget;
                expect(scene._getColorRenderPassId(camera)).toBe(outputTarget.renderPassId);
                expect(await waitForReady()).toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

                // Switching camera.outputRenderTarget inside the per-camera onBeforeRenderTargetsRenderObservable callback
                // (armed from onBeforeCameraRenderObservable so the scene-level render-targets notification does not
                // consume it early) must keep mesh/instance preparation, G-buffer projection, and color draw on
                // outputTarget.renderPassId, including WebGPU per-pass instanced meshes.
                camera.outputRenderTarget = null;
                mesh.material = stdOutputOverride;
                mesh.setMaterialForRenderPass(outputTarget.renderPassId, bgBase);
                const instance = mesh.createInstance("planeInstance");
                instance.position.x = 0.25;
                // Simulate WebGPU per-render-pass instance data storage
                (mesh as unknown as { _instanceDataStorage: { useMonoDataStorageRenderPass: boolean } })._instanceDataStorage.useMonoDataStorageRenderPass = false;
                // Attach the geometry buffer renderer to the scene so scene.render() renders it during the render-targets phase.
                scene.geometryBufferRenderer = renderer;
                // Ensure both materials are ready before capturing the transition frame.
                const prevPass = gbrEngine.currentRenderPassId;
                try {
                    gbrEngine.currentRenderPassId = camera.renderPassId;
                    await vi.waitFor(() => expect(mesh.isReady(true)).toBe(true));
                    gbrEngine.currentRenderPassId = outputTarget.renderPassId;
                    await vi.waitFor(() => expect(mesh.isReady(true)).toBe(true));
                } finally {
                    gbrEngine.currentRenderPassId = prevPass;
                }
                let passAtSwitch: number | undefined;
                let drawnPassId: number | undefined;
                let drawnMaterial: unknown;
                let drawnInstances: unknown[] | undefined;
                let evalBeforeCount = 0;
                const particles = new ParticleSystem("transitionParticles", 8, scene);
                particles.emitter = mesh;
                vi.spyOn(particles, "isReady").mockReturnValue(true);
                particles.start();
                const animateSpy = vi.spyOn(particles, "animate").mockImplementation(() => {});
                const evalCountObserver = scene.onBeforeActiveMeshesEvaluationObservable.add(() => {
                    evalBeforeCount++;
                });
                const drawObserver = mesh.onBeforeRenderObservable.add(() => {
                    if (gbrEngine.currentRenderPassId !== gbrPassId) {
                        drawnPassId = gbrEngine.currentRenderPassId;
                        drawnMaterial = subMesh.getMaterial();
                        const batch = mesh._getInstancesRenderList(subMesh._id);
                        drawnInstances = batch.visibleInstances[subMesh._id]?.slice() ?? [];
                    }
                });
                const armSwitchObserver = scene.onBeforeCameraRenderObservable.addOnce(() => {
                    scene.onBeforeRenderTargetsRenderObservable.addOnce(() => {
                        passAtSwitch = gbrEngine.currentRenderPassId;
                        camera.outputRenderTarget = outputTarget;
                    });
                });
                try {
                    scene.render();
                    expect(passAtSwitch).toBe(camera.renderPassId);
                    expect(drawnPassId).toBe(outputTarget.renderPassId);
                    expect(drawnMaterial).toBe(bgBase);
                    expect(drawnInstances).toEqual([instance]);
                    // Rebuilding for the new pass must not replay full active-mesh evaluation or advance particles twice.
                    expect(evalBeforeCount).toBe(1);
                    expect(animateSpy).toHaveBeenCalledTimes(1);
                    expect(subMesh._getDrawWrapper(gbrPassId)?.defines ?? "").toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

                    // Same pass transition with freezeActiveMeshes() enabled must still populate WebGPU
                    // per-pass instanced meshes on the new pass instead of dropping them.
                    camera.outputRenderTarget = null;
                    scene.render();
                    scene.freezeActiveMeshes();
                    await vi.waitFor(() => expect((scene as unknown as { _activeMeshesFrozen: boolean })._activeMeshesFrozen).toBe(true));
                    drawnPassId = undefined;
                    drawnMaterial = undefined;
                    drawnInstances = undefined;
                    animateSpy.mockClear();
                    scene.onBeforeCameraRenderObservable.addOnce(() => {
                        scene.onBeforeRenderTargetsRenderObservable.addOnce(() => {
                            camera.outputRenderTarget = outputTarget;
                        });
                    });
                    scene.render();
                    expect(drawnPassId).toBe(outputTarget.renderPassId);
                    expect(drawnMaterial).toBe(bgBase);
                    expect(drawnInstances).toEqual([instance]);
                    expect(animateSpy).toHaveBeenCalledTimes(1);
                    expect(subMesh._getDrawWrapper(gbrPassId)?.defines ?? "").toContain("#define PROJECT_WORLD_VIEW_PROJECTION");
                } finally {
                    scene.unfreezeActiveMeshes();
                    mesh.onBeforeRenderObservable.remove(drawObserver);
                    scene.onBeforeCameraRenderObservable.remove(armSwitchObserver);
                    scene.onBeforeActiveMeshesEvaluationObservable.remove(evalCountObserver);
                    animateSpy.mockRestore();
                    particles.dispose();
                    instance.dispose();
                    (mesh as unknown as { _instanceDataStorage: { useMonoDataStorageRenderPass: boolean } })._instanceDataStorage.useMonoDataStorageRenderPass = true;
                }

                // Swapping camera.outputRenderTarget from A to B inside onBeforeRenderTargetsRenderObservable must
                // bind AND clear the newly selected target B before drawing to it.
                const outputTargetB = new RenderTargetTexture("cameraOutputB", 64, scene);
                try {
                    camera.outputRenderTarget = outputTarget;
                    mesh.material = stdOutputOverride;
                    mesh.setMaterialForRenderPass(outputTarget.renderPassId, stdOutputOverride);
                    mesh.setMaterialForRenderPass(outputTargetB.renderPassId, bgBase);
                    const prevPassSwap = gbrEngine.currentRenderPassId;
                    try {
                        gbrEngine.currentRenderPassId = outputTarget.renderPassId;
                        await vi.waitFor(() => expect(mesh.isReady(true)).toBe(true));
                        gbrEngine.currentRenderPassId = outputTargetB.renderPassId;
                        await vi.waitFor(() => expect(mesh.isReady(true)).toBe(true));
                    } finally {
                        gbrEngine.currentRenderPassId = prevPassSwap;
                    }

                    const clearedTargets: unknown[] = [];
                    const origClear = gbrEngine.clear.bind(gbrEngine);
                    const clearSpy = vi.spyOn(gbrEngine, "clear").mockImplementation((...args) => {
                        clearedTargets.push(gbrEngine._currentRenderTarget);
                        return origClear(...args);
                    });
                    let beforeSwapDrawnTarget: unknown;
                    let beforeSwapDrawnPass: number | undefined;
                    let beforeSwapDrawnMaterial: unknown;
                    const beforeSwapDrawObs = mesh.onBeforeRenderObservable.add(() => {
                        if (gbrEngine.currentRenderPassId !== gbrPassId) {
                            beforeSwapDrawnTarget = gbrEngine._currentRenderTarget;
                            beforeSwapDrawnPass = gbrEngine.currentRenderPassId;
                            beforeSwapDrawnMaterial = subMesh.getMaterial();
                        }
                    });
                    scene.onBeforeCameraRenderObservable.addOnce(() => {
                        scene.onBeforeRenderTargetsRenderObservable.addOnce(() => {
                            camera.outputRenderTarget = outputTargetB;
                        });
                    });
                    try {
                        scene.render();
                        expect(clearedTargets).toContain(outputTargetB.renderTarget);
                        expect(beforeSwapDrawnTarget).toBe(outputTargetB.renderTarget);
                        expect(beforeSwapDrawnPass).toBe(outputTargetB.renderPassId);
                        expect(beforeSwapDrawnMaterial).toBe(bgBase);
                        expect(subMesh._getDrawWrapper(gbrPassId)?.defines ?? "").toContain("#define PROJECT_WORLD_VIEW_PROJECTION");
                    } finally {
                        mesh.onBeforeRenderObservable.remove(beforeSwapDrawObs);
                        clearSpy.mockRestore();
                    }

                    // Swapping camera.outputRenderTarget from A to B inside a custom RTT's onAfterRenderObservable
                    // (after pass ID is settled, before framebuffer rebind) must keep BOTH the bound framebuffer and
                    // material/pass/G-buffer on A for this frame, and apply B on the next frame.
                    const customRtt = new RenderTargetTexture("customSwapRtt", 32, scene);
                    customRtt.renderList = [];
                    camera.outputRenderTarget = outputTarget;
                    camera.customRenderTargets.push(customRtt);
                    let rttSwapFrame1Target: unknown;
                    let rttSwapFrame1Pass: number | undefined;
                    let rttSwapFrame1Material: unknown;
                    let rttSwapFrame2Target: unknown;
                    let rttSwapFrame2Pass: number | undefined;
                    let rttSwapFrame2Material: unknown;
                    let rttSwapIsFrame2 = false;
                    const rttSwapDrawObserver = mesh.onBeforeRenderObservable.add(() => {
                        if (gbrEngine.currentRenderPassId !== gbrPassId) {
                            if (!rttSwapIsFrame2) {
                                rttSwapFrame1Target = gbrEngine._currentRenderTarget;
                                rttSwapFrame1Pass = gbrEngine.currentRenderPassId;
                                rttSwapFrame1Material = subMesh.getMaterial();
                            } else {
                                rttSwapFrame2Target = gbrEngine._currentRenderTarget;
                                rttSwapFrame2Pass = gbrEngine.currentRenderPassId;
                                rttSwapFrame2Material = subMesh.getMaterial();
                            }
                        }
                    });
                    customRtt.onAfterRenderObservable.addOnce(() => {
                        camera.outputRenderTarget = outputTargetB;
                    });
                    try {
                        scene.render();
                        expect(rttSwapFrame1Target).toBe(outputTarget.renderTarget);
                        expect(rttSwapFrame1Pass).toBe(outputTarget.renderPassId);
                        expect(rttSwapFrame1Material).toBe(stdOutputOverride);
                        expect(subMesh._getDrawWrapper(gbrPassId)?.defines ?? "").not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

                        rttSwapIsFrame2 = true;
                        scene.render();
                        expect(rttSwapFrame2Target).toBe(outputTargetB.renderTarget);
                        expect(rttSwapFrame2Pass).toBe(outputTargetB.renderPassId);
                        expect(rttSwapFrame2Material).toBe(bgBase);
                        expect(subMesh._getDrawWrapper(gbrPassId)?.defines ?? "").toContain("#define PROJECT_WORLD_VIEW_PROJECTION");
                    } finally {
                        mesh.onBeforeRenderObservable.remove(rttSwapDrawObserver);
                        camera.customRenderTargets = camera.customRenderTargets.filter((rt) => rt !== customRtt);
                        customRtt.dispose();
                    }

                    // Swapping camera.outputRenderTarget from A to B inside onAfterRenderTargetsRenderObservable
                    // (including with a camera PassPostProcess) must keep color draw AND post-process presentation on A
                    // for the swap frame, and present to B on the next frame.
                    camera.outputRenderTarget = outputTarget;
                    const passPostProcess = new PassPostProcess("cameraPassPP", 1, camera);
                    await vi.waitFor(() => expect(passPostProcess.isReady()).toBe(true));
                    let frame1Pass: number | undefined;
                    let frame1Material: unknown;
                    let frame2Pass: number | undefined;
                    let frame2Material: unknown;
                    const presentedTargets: unknown[] = [];
                    let isFrame2 = false;
                    const swapDrawObserver = mesh.onBeforeRenderObservable.add(() => {
                        if (gbrEngine.currentRenderPassId !== gbrPassId) {
                            if (!isFrame2) {
                                frame1Pass = gbrEngine.currentRenderPassId;
                                frame1Material = subMesh.getMaterial();
                            } else {
                                frame2Pass = gbrEngine.currentRenderPassId;
                                frame2Material = subMesh.getMaterial();
                            }
                        }
                    });
                    const prepareFrameSpy = vi.spyOn(scene.postProcessManager, "_prepareFrame");
                    const ppPresentObserver = passPostProcess.onBeforeRenderObservable.add(() => {
                        presentedTargets.push(gbrEngine._currentRenderTarget);
                    });
                    const armSwapObserver = scene.onBeforeCameraRenderObservable.addOnce(() => {
                        scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
                            camera.outputRenderTarget = outputTargetB;
                        });
                    });
                    try {
                        scene.render();
                        expect(frame1Pass).toBe(outputTarget.renderPassId);
                        expect(frame1Material).toBe(stdOutputOverride);
                        expect(prepareFrameSpy).toHaveBeenLastCalledWith(outputTarget.getInternalTexture());
                        expect(presentedTargets).toEqual([outputTarget.renderTarget]);
                        expect(subMesh._getDrawWrapper(gbrPassId)?.defines ?? "").not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");

                        isFrame2 = true;
                        scene.render();
                        expect(frame2Pass).toBe(outputTargetB.renderPassId);
                        expect(frame2Material).toBe(bgBase);
                        expect(prepareFrameSpy).toHaveBeenLastCalledWith(outputTargetB.getInternalTexture());
                        expect(presentedTargets).toEqual([outputTarget.renderTarget, outputTargetB.renderTarget]);
                        expect(subMesh._getDrawWrapper(gbrPassId)?.defines ?? "").toContain("#define PROJECT_WORLD_VIEW_PROJECTION");
                    } finally {
                        prepareFrameSpy.mockRestore();
                        passPostProcess.onBeforeRenderObservable.remove(ppPresentObserver);
                        passPostProcess.dispose(camera);
                        mesh.onBeforeRenderObservable.remove(swapDrawObserver);
                        scene.onBeforeCameraRenderObservable.remove(armSwapObserver);
                        mesh.setMaterialForRenderPass(outputTargetB.renderPassId, undefined);
                    }
                } finally {
                    outputTargetB.dispose();
                }
            } finally {
                camera.outputRenderTarget = null;
                scene.disablePrePassRenderer();
                outputTarget.dispose();
            }
        } finally {
            vi.restoreAllMocks();
            renderer.dispose();
            scene.dispose();
            gbrEngine.dispose();
        }
    });

    it("preserves frozen multi-submesh selection when the camera moves during a color render-pass switch", async () => {
        const engine = new NullEngine();
        engine.getCaps().maxDrawBuffers = 8;
        engine.getCaps().drawBuffersExtension = true;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "restoreSingleAttachment").mockImplementation(() => {});
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation(() => {});
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from(
                    { length: (options.textureCount ?? 1) + (options.generateDepthTexture ? 1 : 0) },
                    () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)
                )
            );
            return target;
        });

        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            camera.setTarget(new Vector3(0, 0, 2));
            scene.activeCamera = camera;
            const passA = camera.renderPassId;
            const outputTarget = new RenderTargetTexture("passB", 64, scene);
            expect(outputTarget.renderPassId).not.toBe(passA);

            const mesh = new Mesh("multiSubMesh", scene);
            const vertexData = new VertexData();
            // Submesh 0 & 1 sit at z = 2 (in front of camera); submesh 2 sits at z = -20 (behind camera).
            vertexData.positions = [-1, -1, 2, 0, -1, 2, -0.5, 1, 2, 0, -1, 2, 1, -1, 2, 0.5, 1, 2, -1, -1, -20, 1, -1, -20, 0, 1, -20];
            vertexData.indices = [0, 1, 2, 3, 4, 5, 6, 7, 8];
            vertexData.normals = [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
            vertexData.applyToMesh(mesh);

            mesh.subMeshes = [];
            const subFrontA = new SubMesh(0, 0, 3, 0, 3, mesh);
            const subFrontB = new SubMesh(1, 3, 3, 3, 3, mesh);
            const subBack = new SubMesh(0, 6, 3, 6, 3, mesh);
            const mat = new StandardMaterial("mat", scene);
            const fullMulti = new MultiMaterial("fullMulti", scene);
            fullMulti.subMaterials = [mat, mat];
            const nullSecondMulti = new MultiMaterial("nullSecondMulti", scene);
            nullSecondMulti.subMaterials = [mat, null];
            mesh.material = fullMulti;
            mesh.setMaterialForRenderPass(outputTarget.renderPassId, nullSecondMulti);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            const drawnSubMeshes: SubMesh[] = [];
            const drawnPasses: number[] = [];
            const renderSpy = vi.spyOn(mesh, "render").mockImplementation(function (this: Mesh, subMesh: SubMesh) {
                drawnSubMeshes.push(subMesh);
                drawnPasses.push(engine.currentRenderPassId);
                return this;
            });

            let frozen = false;
            scene.freezeActiveMeshes(false, () => {
                frozen = true;
            });
            expect(frozen).toBe(true);

            // Calling freezeActiveMeshes() a second time while already frozen must preserve the captured submesh selection.
            let frozenAgain = false;
            scene.freezeActiveMeshes(false, () => {
                frozenAgain = true;
            });
            expect(frozenAgain).toBe(true);

            // Pass A (canvas): both front submeshes draw; clipped subBack does not.
            drawnSubMeshes.length = 0;
            drawnPasses.length = 0;
            scene.render();
            expect(drawnSubMeshes).toEqual([subFrontA, subFrontB]);
            expect(drawnPasses).toEqual([passA, passA]);

            // Turn the camera away so subFrontA/B are temporarily outside the frustum and subBack is inside,
            // then switch to a genuinely distinct pass ID (outputTarget) whose MultiMaterial has a null entry for subFrontB.
            camera.setTarget(new Vector3(0, 0, -20));
            camera.outputRenderTarget = outputTarget;
            drawnSubMeshes.length = 0;
            drawnPasses.length = 0;
            scene.render();
            expect(drawnSubMeshes).toEqual([subFrontA]);
            expect(drawnPasses).toEqual([outputTarget.renderPassId]);

            // Returning to Pass A must derive queues from the original frozen selection: subFrontB is restored,
            // subFrontA is still present, and subBack is never resurrected.
            camera.setTarget(new Vector3(0, 0, 2));
            camera.outputRenderTarget = null;
            drawnSubMeshes.length = 0;
            drawnPasses.length = 0;
            scene.render();
            expect(drawnSubMeshes).toEqual([subFrontA, subFrontB]);
            expect(drawnPasses).toEqual([passA, passA]);

            expect(subBack).not.toBe(subFrontA);
            renderSpy.mockRestore();
            outputTarget.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            scene.disablePrePassRenderer();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("refreshes a previously used output pass's frozen instance buffer once when its visible instance changes without a buffer resize", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -20), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const outputTarget = new RenderTargetTexture("outputA", 64, scene);
            const sourceMesh = CreatePlane("source", { size: 1 }, scene);
            sourceMesh.material = new StandardMaterial("instMat", scene);
            // Enable per-pass instance storage (as in WebGPU) so canvas and outputTarget own separate GPU instance buffers.
            (sourceMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;

            const instA = sourceMesh.createInstance("instA");
            instA.position.x = 1;
            const instB = sourceMesh.createInstance("instB");
            instB.position.x = 5;
            const instCulled = sourceMesh.createInstance("instCulled");
            instCulled.position.x = 9;
            instCulled.setEnabled(false);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1 on outputTarget with only instA enabled: allocates outputTarget's instance buffer with instA (tx = 1).
            instA.setEnabled(true);
            instB.setEnabled(false);
            camera.outputRenderTarget = outputTarget;
            scene.render();

            const outputPassStorage = (sourceMesh as any)._instanceDataStorage.renderPasses[outputTarget.renderPassId];
            expect(outputPassStorage?.instancesBuffer).toBeTruthy();
            expect(outputPassStorage.instancesData[16 + 12]).toBeCloseTo(1);

            // Switch to canvas, swap visible instance to instB (same count -> no buffer resize), and freeze active meshes + meshes.
            camera.outputRenderTarget = null;
            instA.setEnabled(false);
            instB.setEnabled(true);
            scene.render();

            let frozen = false;
            scene.freezeActiveMeshes(
                false,
                () => {
                    frozen = true;
                },
                undefined,
                true
            );
            expect(frozen).toBe(true);
            expect((sourceMesh as any)._instanceDataStorage.isFrozen).toBe(true);

            const mainPassStorage = (sourceMesh as any)._instanceDataStorage.renderPasses[camera.renderPassId];
            expect(mainPassStorage?.instancesBuffer).toBeTruthy();

            // Switch back to the previously used outputTarget pass while frozen: must repack and upload instB (tx = 5) once.
            const outputUpdateSpy = vi.spyOn(outputPassStorage.instancesBuffer, "updateDirectly");
            const mainUpdateSpy = vi.spyOn(mainPassStorage.instancesBuffer, "updateDirectly");
            camera.outputRenderTarget = outputTarget;
            scene.render();
            expect(outputUpdateSpy).toHaveBeenCalledTimes(1);
            expect(outputPassStorage.instancesData[16 + 12]).toBeCloseTo(5);

            // Alternating between two warmed passes with the same inputs while frozen must NOT re-upload either pass.
            const camera2 = new FreeCamera("camera2", new Vector3(0, 0, -20), scene);
            camera2.setTarget(Vector3.Zero());
            camera2.outputRenderTarget = outputTarget;
            camera.outputRenderTarget = null;
            scene.activeCameras = [camera, camera2];

            for (let f = 0; f < 3; f++) {
                scene.render();
            }
            expect(mainUpdateSpy).toHaveBeenCalledTimes(0);
            expect(outputUpdateSpy).toHaveBeenCalledTimes(1);

            // Disposing an unrepresented (culled/disabled) instance must not invalidate warmed passes that never referenced it.
            mainUpdateSpy.mockClear();
            outputUpdateSpy.mockClear();
            instCulled.dispose();
            scene.render();
            expect(mainUpdateSpy).toHaveBeenCalledTimes(0);
            expect(outputUpdateSpy).toHaveBeenCalledTimes(0);

            // Changing the visible instance set on one pass (same buffer size) and re-freezing must refresh the other pass once.
            scene.unfreezeActiveMeshes();
            scene.activeCameras = [camera];
            instA.setEnabled(true);
            instB.setEnabled(false);
            scene.render();
            frozen = false;
            scene.freezeActiveMeshes(
                false,
                () => {
                    frozen = true;
                },
                undefined,
                true
            );
            expect(frozen).toBe(true);

            mainUpdateSpy.mockClear();
            outputUpdateSpy.mockClear();
            scene.activeCameras = [camera2, camera];
            scene.render();
            expect(outputUpdateSpy).toHaveBeenCalledTimes(1);
            expect(outputPassStorage.instancesData[16 + 12]).toBeCloseTo(1);
            expect(mainUpdateSpy).toHaveBeenCalledTimes(0);

            // Subsequent alternating frames with the updated inputs must not upload again.
            scene.render();
            expect(outputUpdateSpy).toHaveBeenCalledTimes(1);
            expect(mainUpdateSpy).toHaveBeenCalledTimes(0);

            // Enabling forceWorldMatrixInstancedBufferUpdate must still repack a warmed same-capacity frozen pass on A -> B,
            // while preserving manualUpdateOfWorldMatrixInstancedBuffer when manual mode is enabled.
            scene.unfreezeActiveMeshes();
            scene.activeCameras = [camera];
            instA.setEnabled(false);
            instB.setEnabled(true);
            scene.render();
            frozen = false;
            scene.freezeActiveMeshes(
                false,
                () => {
                    frozen = true;
                },
                undefined,
                true
            );
            expect(frozen).toBe(true);

            sourceMesh.forceWorldMatrixInstancedBufferUpdate = true;
            scene.activeCameras = [camera2];
            scene.render();
            expect(outputPassStorage.instancesData[16 + 12]).toBeCloseTo(5);

            // Manual-buffer mode must NOT be overwritten by automatic repacking even with forceWorldMatrixInstancedBufferUpdate.
            sourceMesh.manualUpdateOfWorldMatrixInstancedBuffer = true;
            outputPassStorage.instancesData[16 + 12] = 42;
            scene.render();
            expect(outputPassStorage.instancesData[16 + 12]).toBeCloseTo(42);
            sourceMesh.manualUpdateOfWorldMatrixInstancedBuffer = false;
            sourceMesh.forceWorldMatrixInstancedBufferUpdate = false;

            outputUpdateSpy.mockRestore();
            mainUpdateSpy.mockRestore();
            outputTarget.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("preserves back-to-front transparent instance sorting on a warmed frozen pass with mixed opaque and transparent submeshes", async () => {
        const prevSortTransparent = Mesh.INSTANCEDMESH_SORT_TRANSPARENT;
        Mesh.INSTANCEDMESH_SORT_TRANSPARENT = true;
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camera1 = new FreeCamera("camera1", new Vector3(0, 0, -20), scene);
            const camera2 = new FreeCamera("camera2", new Vector3(0, 0, -20), scene);
            camera1.setTarget(Vector3.Zero());
            camera2.setTarget(Vector3.Zero());
            scene.activeCamera = camera1;

            const outputTarget = new RenderTargetTexture("outputSort", 64, scene);
            const sourceMesh = CreatePlane("mixedSource", { size: 1 }, scene);
            const opaqueMat = new StandardMaterial("opaqueMat", scene);
            const transparentMat = new StandardMaterial("transparentMat", scene);
            transparentMat.alpha = 0.5;
            const multiMat = new MultiMaterial("mixedMulti", scene);
            multiMat.subMaterials = [opaqueMat, transparentMat];
            sourceMesh.material = multiMat;
            sourceMesh.subMeshes = [];
            const totalVertices = sourceMesh.getTotalVertices();
            const totalIndices = sourceMesh.getTotalIndices();
            new SubMesh(0, 0, totalVertices, 0, totalIndices, sourceMesh);
            new SubMesh(1, 0, totalVertices, 0, totalIndices, sourceMesh);
            (sourceMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;

            // Registration order is [instNear (z=1), instFar (z=5)]; camera at z=-20 requires back-to-front [instFar (z=5), instNear (z=1)].
            const instNear = sourceMesh.createInstance("instNear");
            instNear.position.z = 1;
            const instFar = sourceMesh.createInstance("instFar");
            instFar.position.z = 5;
            const instAlt1 = sourceMesh.createInstance("instAlt1");
            instAlt1.position.z = 2;
            const instAlt2 = sourceMesh.createInstance("instAlt2");
            instAlt2.position.z = 3;

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Warm outputTarget pass with [instAlt1, instAlt2] (same count as [instNear, instFar]).
            // Rendering two unfrozen frames on a mixed opaque+transparent mesh must reuse the sort scratch array without reallocating.
            instNear.setEnabled(false);
            instFar.setEnabled(false);
            instAlt1.setEnabled(true);
            instAlt2.setEnabled(true);
            camera1.outputRenderTarget = outputTarget;
            scene.render();

            const outputPassStorage = (sourceMesh as any)._instanceDataStorage.renderPasses[outputTarget.renderPassId];
            expect(outputPassStorage?.instancesBuffer).toBeTruthy();
            const firstUnsortedScratch = outputPassStorage._packedUnsortedInstances;
            expect(firstUnsortedScratch).toBeTruthy();

            scene.render();
            expect(outputPassStorage._packedUnsortedInstances).toBe(firstUnsortedScratch);
            expect(outputPassStorage._packedUnsortedInstancesValid).toBe(true);

            // Switch to canvas, enable [instNear, instFar], and freeze active meshes + meshes.
            camera1.outputRenderTarget = null;
            instAlt1.setEnabled(false);
            instAlt2.setEnabled(false);
            instNear.setEnabled(true);
            instFar.setEnabled(true);
            scene.render();

            let frozen = false;
            scene.freezeActiveMeshes(
                false,
                () => {
                    frozen = true;
                },
                undefined,
                true
            );
            expect(frozen).toBe(true);

            const mainPassStorage = (sourceMesh as any)._instanceDataStorage.renderPasses[camera1.renderPassId];
            const transparentDrawZs: Array<[number, number]> = [];
            const origDraw = sourceMesh._draw;
            vi.spyOn(sourceMesh, "_draw").mockImplementation(function (this: Mesh, subMesh: SubMesh, fillMode: number, instancesCount?: number) {
                if (subMesh.materialIndex === 1) {
                    const storage = (sourceMesh as any)._getInstanceDataStorage();
                    transparentDrawZs.push([storage.instancesData[16 + 14], storage.instancesData[32 + 14]]);
                }
                return origDraw.call(this, subMesh, fillMode, instancesCount);
            });

            // Render on warmed outputTarget pass while frozen: opaque submesh 0 draws first, then transparent submesh 1 must
            // still sort and upload back-to-front [z=5, z=1].
            camera2.outputRenderTarget = outputTarget;
            scene.activeCameras = [camera2];
            scene.render();
            expect(transparentDrawZs).toEqual([[5, 1]]);

            // Alternating both warmed passes while frozen must keep back-to-front order with zero further uploads.
            const mainUpdateSpy = vi.spyOn(mainPassStorage.instancesBuffer, "updateDirectly");
            const outputUpdateSpy = vi.spyOn(outputPassStorage.instancesBuffer, "updateDirectly");
            transparentDrawZs.length = 0;
            scene.activeCameras = [camera1, camera2];
            scene.render();
            scene.render();
            expect(transparentDrawZs).toEqual([
                [5, 1],
                [5, 1],
                [5, 1],
                [5, 1],
            ]);
            expect(mainUpdateSpy).toHaveBeenCalledTimes(0);
            expect(outputUpdateSpy).toHaveBeenCalledTimes(0);

            mainUpdateSpy.mockRestore();
            outputUpdateSpy.mockRestore();
            outputTarget.dispose();
        } finally {
            Mesh.INSTANCEDMESH_SORT_TRANSPARENT = prevSortTransparent;
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("uses the settled output render target in PrePassRenderer clear, shared-output detection, and composition paths on a post-settle swap", async () => {
        const engine = new NullEngine();
        engine.getCaps().maxDrawBuffers = 8;
        engine.getCaps().drawBuffersExtension = true;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "restoreSingleAttachment").mockImplementation(() => {});
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation(() => {});
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from(
                    { length: (options.textureCount ?? 1) + (options.generateDepthTexture ? 1 : 0) },
                    () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)
                )
            );
            return target;
        });

        const scene = new Scene(engine);
        try {
            const camera1 = new FreeCamera("camera1", new Vector3(0, 0, -5), scene);
            const camera2 = new FreeCamera("camera2", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("outputA", 64, scene);
            const outputB = new RenderTargetTexture("outputB", 64, scene);
            outputA.clearColor = new Color4(0.1, 0.2, 0.3, 1);
            outputB.clearColor = new Color4(0.9, 0.8, 0.7, 1);

            camera1.outputRenderTarget = outputA;
            camera2.outputRenderTarget = outputA;
            scene.activeCameras = [camera1, camera2];

            const prePass = scene.enablePrePassRenderer()!;
            expect(prePass).toBeTruthy();
            const composePP = new PassPostProcess("prePassCompose", 1.0, null, undefined, engine, false);
            const effectConfig = prePass.addEffectConfiguration({
                name: "testPrePass",
                enabled: false,
                texturesRequired: [Constants.PREPASS_COLOR_TEXTURE_TYPE],
                postProcess: composePP,
            });
            prePass.disableGammaTransform = true;
            prePass.markAsDirty();

            const mesh = CreatePlane("plane", { size: 1 }, scene);
            const mat = new StandardMaterial("std", scene);
            mat.setPrePassRenderer = () => {
                effectConfig.enabled = true;
                return true;
            };
            mesh.material = mat;
            await vi.waitFor(() => expect(scene.isReady() && composePP.isReady()).toBe(true));

            const clearColors: Array<Color4 | undefined> = [];
            const clearSpy = vi.spyOn(scene, "_clear").mockImplementation((color?: Color4) => {
                clearColors.push(color);
            });
            const composedTargets: Array<RenderTargetWrapper | null> = [];
            composePP.onBeforeRenderObservable.add(() => {
                composedTargets.push(engine._currentRenderTarget);
            });

            // Swap camera1.outputRenderTarget from outputA -> outputB in onAfterRenderTargetsRenderObservable (after settle).
            scene.onBeforeCameraRenderObservable.addOnce(() => {
                scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
                    camera1.outputRenderTarget = outputB;
                });
            });

            // Frame 1 (swap frame): camera1 settles on outputA, clears with outputA.clearColor, composes directly to outputA,
            // and records outputA.uniqueId so overlay camera2 (also on outputA) shares the target without re-clearing.
            scene.render();
            expect(prePass.defaultRT._beforeCompositionPostProcesses).toContain(composePP);
            expect(clearColors).toEqual([outputA.clearColor]);
            expect(composedTargets).toEqual([outputA.renderTarget, outputA.renderTarget]);

            // Frame 2: camera1 now settles on outputB (distinct from camera2's outputA), so camera1 clears with
            // outputB.clearColor and composes directly to outputB, and camera2 clears with outputA.clearColor and composes to outputA.
            clearColors.length = 0;
            composedTargets.length = 0;
            scene.render();
            expect(clearColors).toEqual([outputB.clearColor, outputA.clearColor]);
            expect(composedTargets).toEqual([outputB.renderTarget, outputA.renderTarget]);

            clearSpy.mockRestore();
            composePP.dispose();
            outputA.dispose();
            outputB.dispose();
        } finally {
            scene.disablePrePassRenderer();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("does not compose a prepass-only camera onto the default framebuffer when its settled output target is replaced and disposed mid-frame", async () => {
        const engine = new NullEngine();
        engine.getCaps().maxDrawBuffers = 8;
        engine.getCaps().drawBuffersExtension = true;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "restoreSingleAttachment").mockImplementation(() => {});
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation(() => {});
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from(
                    { length: (options.textureCount ?? 1) + (options.generateDepthTexture ? 1 : 0) },
                    () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)
                )
            );
            return target;
        });

        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("outputA", 64, scene);
            const outputB = new RenderTargetTexture("outputB", 64, scene);
            const outputC = new RenderTargetTexture("outputC", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            // PrePass-only composition effect with NO camera post-processes.
            const prePass = scene.enablePrePassRenderer()!;
            const composePP = new PassPostProcess("prePassOnlyCompose", 1.0, null, undefined, engine, false);
            const effectConfig = prePass.addEffectConfiguration({
                name: "prePassOnlyEffect",
                enabled: false,
                texturesRequired: [Constants.PREPASS_COLOR_TEXTURE_TYPE],
                postProcess: composePP,
            });
            prePass.disableGammaTransform = true;
            prePass.markAsDirty();

            const mesh = CreatePlane("plane", { size: 1 }, scene);
            const mat = new StandardMaterial("std", scene);
            mat.setPrePassRenderer = () => {
                effectConfig.enabled = true;
                return true;
            };
            mesh.material = mat;
            await vi.waitFor(() => expect(scene.isReady() && composePP.isReady()).toBe(true));

            expect(camera._postProcesses).toHaveLength(0);
            const composedTargets: Array<RenderTargetWrapper | null> = [];
            composePP.onBeforeRenderObservable.add(() => {
                composedTargets.push(engine._currentRenderTarget);
            });
            const defaultFramebufferDraws: number[] = [];
            const origDrawElements = engine.drawElementsType;
            vi.spyOn(engine, "drawElementsType").mockImplementation(function (this: NullEngine, ...args) {
                if (engine._currentRenderTarget === null) {
                    defaultFramebufferDraws.push(args[2]);
                }
                return origDrawElements.apply(this, args);
            });

            // Case 1: replace A -> B and dispose A in onAfterRenderTargetsRenderObservable (after settle, before draw).
            scene.onBeforeCameraRenderObservable.addOnce(() => {
                scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
                    camera.outputRenderTarget = outputB;
                    outputA.dispose();
                });
            });
            scene.render();
            expect(composedTargets).toEqual([]);
            expect(defaultFramebufferDraws).toEqual([]);

            // Case 2: replace B -> C and dispose B in onAfterDrawPhaseObservable (after prepass draw, right before _afterDraw/_directRender).
            scene.onBeforeCameraRenderObservable.addOnce(() => {
                scene.onAfterDrawPhaseObservable.addOnce(() => {
                    camera.outputRenderTarget = outputC;
                    outputB.dispose();
                });
            });
            scene.render();
            expect(composedTargets).toEqual([]);
            expect(defaultFramebufferDraws).toEqual([]);

            // Frame 3: settles cleanly on outputC and composes directly to outputC.renderTarget (never default framebuffer).
            scene.render();
            expect(composedTargets).toEqual([outputC.renderTarget]);
            expect(defaultFramebufferDraws).toEqual([]);

            composePP.dispose();
            outputC.dispose();
        } finally {
            scene.disablePrePassRenderer();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps G-buffer and color draw on the same settled pass when a custom render target re-enables PrePassRenderer mid-frame", async () => {
        const engine = new NullEngine();
        engine.getCaps().maxDrawBuffers = 8;
        engine.getCaps().drawBuffersExtension = true;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "restoreSingleAttachment").mockImplementation(() => {});
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation(() => {});
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from(
                    { length: (options.textureCount ?? 1) + (options.generateDepthTexture ? 1 : 0) },
                    () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)
                )
            );
            return target;
        });

        const scene = new Scene(engine);
        const renderer = scene.enableGeometryBufferRenderer()!;
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            camera.renderPassId = engine.createRenderPassId("cameraPass");
            const outputTarget = new RenderTargetTexture("outputTarget", 64, scene);
            camera.outputRenderTarget = outputTarget;
            scene.activeCamera = camera;

            // Pre-register PrePassRendererComponent then disable PrePassRenderer before the frame settles.
            scene.enablePrePassRenderer();
            scene.disablePrePassRenderer();

            const mesh = CreatePlane("plane", { size: 1 }, scene);
            const subMesh = mesh.subMeshes[0];
            const stdMat = new StandardMaterial("std", scene);
            const bgMat = new BackgroundMaterial("bg", scene);
            mesh.material = stdMat;
            mesh.setMaterialForRenderPass(outputTarget.renderPassId, stdMat);
            mesh.setMaterialForRenderPass(camera.renderPassId, bgMat);

            const customTrigger = new RenderTargetTexture("trigger", 32, scene);
            customTrigger.renderList = [];
            const renderOrder: string[] = [];
            customTrigger.onBeforeRenderObservable.addOnce(() => {
                renderOrder.push("trigger");
                camera.outputRenderTarget = null;
                scene.enablePrePassRenderer();
            });
            // Queue customTrigger ahead of GeometryBufferRenderer (which registers at step 5) so customTrigger runs
            // after pass settlement in _renderForCamera and BEFORE the G-buffer renders.
            scene._gatherRenderTargetsStage.registerStep(0, customTrigger as any, (renderTargets) => {
                renderTargets.push(customTrigger);
            });

            await vi.waitFor(() => expect(scene.isReady() && bgMat.isReadyForSubMesh(mesh, subMesh, false) && renderer.isReady(subMesh, false)).toBe(true));

            const gbrPassId = renderer.getGBuffer().renderPassId;
            let prePassAttachedAtGBufferDraw = false;
            let gbrDefinesAtDraw = "";
            let colorDrawPass = -1;
            let colorDrawMaterial: unknown = null;
            const origDraw = mesh._draw;
            vi.spyOn(mesh, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                if (sm === subMesh) {
                    if (engine.currentRenderPassId === gbrPassId) {
                        renderOrder.push("gbuffer");
                        prePassAttachedAtGBufferDraw = Boolean(scene.prePassRenderer);
                        gbrDefinesAtDraw = String(sm._getDrawWrapper(gbrPassId)?.defines ?? "");
                    } else {
                        renderOrder.push("color");
                        colorDrawPass = engine.currentRenderPassId;
                        colorDrawMaterial = sm.getMaterial();
                    }
                }
                return origDraw.call(this, sm, fillMode, instancesCount);
            });

            // Frame 1: settles on outputTarget.renderPassId (StandardMaterial); customTrigger runs after settle and BEFORE
            // G-buffer to re-enable PrePassRenderer. At the G-buffer draw, prePassRenderer is already attached, yet both
            // G-buffer and color draw stay on the settled outputTarget.renderPassId (StandardMaterial).
            scene.render();
            expect(renderOrder).toEqual(["trigger", "gbuffer", "color"]);
            expect(prePassAttachedAtGBufferDraw).toBe(true);
            expect(gbrDefinesAtDraw).toContain("#define SCENE_MRT_COUNT");
            expect(gbrDefinesAtDraw).not.toContain("#define PROJECT_WORLD_VIEW_PROJECTION");
            expect(colorDrawPass).toBe(outputTarget.renderPassId);
            expect(colorDrawMaterial).toBe(stdMat);

            // Frame 2: PrePassRenderer is active before settle, so both G-buffer and color draw switch together to camera.renderPassId (BackgroundMaterial).
            renderOrder.length = 0;
            prePassAttachedAtGBufferDraw = false;
            gbrDefinesAtDraw = "";
            colorDrawPass = -1;
            colorDrawMaterial = null;
            scene.render();
            expect(renderOrder).toEqual(["gbuffer", "color"]);
            expect(prePassAttachedAtGBufferDraw).toBe(true);
            expect(gbrDefinesAtDraw).toContain("#define PROJECT_WORLD_VIEW_PROJECTION");
            expect(colorDrawPass).toBe(camera.renderPassId);
            expect(colorDrawMaterial).toBe(bgMat);

            customTrigger.dispose();
            outputTarget.dispose();
        } finally {
            scene.disablePrePassRenderer();
            renderer.dispose();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("does not fall back to the default framebuffer when a post-settle swap replaces and disposes the settled output target", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("outputA", 64, scene);
            const outputB = new RenderTargetTexture("outputB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const mesh = CreatePlane("plane", { size: 1 }, scene);
            mesh.material = new StandardMaterial("std", scene);
            const passPostProcess = new PassPostProcess("pass", 1.0, camera);
            await vi.waitFor(() => expect(scene.isReady() && passPostProcess.isReady()).toBe(true));

            const drawTargets: Array<RenderTargetWrapper | null> = [];
            const origDrawElements = engine.drawElementsType;
            const origDrawArrays = engine.drawArraysType;
            vi.spyOn(engine, "drawElementsType").mockImplementation(function (this: NullEngine, ...args) {
                drawTargets.push(engine._currentRenderTarget);
                return origDrawElements.apply(this, args);
            });
            vi.spyOn(engine, "drawArraysType").mockImplementation(function (this: NullEngine, ...args) {
                drawTargets.push(engine._currentRenderTarget);
                return origDrawArrays.apply(this, args);
            });

            const presentedTargets: Array<RenderTargetWrapper | null> = [];
            passPostProcess.onBeforeRenderObservable.add(() => {
                presentedTargets.push(engine._currentRenderTarget);
            });
            const drawnToBackbuffer: boolean[] = [];
            mesh.onBeforeRenderObservable.add(() => {
                drawnToBackbuffer.push(engine._currentRenderTarget === null);
            });

            scene.onBeforeCameraRenderObservable.addOnce(() => {
                scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
                    camera.outputRenderTarget = outputB;
                    outputA.dispose();
                });
            });

            // Frame 1: outputA was replaced with outputB and disposed mid-frame -> must NOT draw or present to the backbuffer (null).
            drawTargets.length = 0;
            scene.render();
            expect(presentedTargets).toEqual([]);
            expect(drawnToBackbuffer).toEqual([]);
            expect(drawTargets.filter((target) => target === null)).toEqual([]);

            // Frame 2: settles cleanly on outputB and presents to outputB.renderTarget without drawing to the backbuffer.
            drawTargets.length = 0;
            scene.render();
            expect(presentedTargets).toEqual([outputB.renderTarget]);
            expect(drawnToBackbuffer).toEqual([false]);
            expect(drawTargets.filter((target) => target === null)).toEqual([]);

            // Without any camera post-process, swapping and disposing the settled output target in onBeforeDrawPhaseObservable
            // must skip mesh submission AND _afterCameraDrawStage drawing steps (such as lens flares and effect layers)
            // rather than drawing onto the default framebuffer, while still running stencil-state cleanup.
            passPostProcess.dispose(camera);
            expect(camera._postProcesses.filter(Boolean)).toHaveLength(0);
            const highlightLayer = new HighlightLayer("hl", scene);
            highlightLayer.addMesh(mesh, Color3.Green());
            const lensFlareSystem = new LensFlareSystem("lensFlare", mesh, scene);
            const lensFlare = new LensFlare(0.2, 0, Color3.White(), "", lensFlareSystem);
            await vi.waitFor(() => expect(scene.isReady() && lensFlare._drawWrapper?.effect?.isReady() && highlightLayer.isReady(mesh.subMeshes[0], false)).toBe(true));

            const outputC = new RenderTargetTexture("outputC", 64, scene);
            const lensFlareRenderSpy = vi.spyOn(lensFlareSystem, "render");
            const highlightLayerRenderSpy = vi.spyOn(highlightLayer, "render");
            let stencilEnabledBeforeDraw = false;
            expect(engine.getStencilBuffer()).toBe(false);

            scene.onBeforeCameraRenderObservable.addOnce(() => {
                scene.onBeforeDrawPhaseObservable.addOnce(() => {
                    stencilEnabledBeforeDraw = engine.getStencilBuffer();
                    camera.outputRenderTarget = outputC;
                    outputB.dispose();
                });
            });

            // Frame 3: outputB was replaced with outputC and disposed in onBeforeDrawPhaseObservable -> zero draws may
            // target the default framebuffer (null), lens flares and highlight layer must not compose, and stencil state must be restored.
            drawTargets.length = 0;
            lensFlareRenderSpy.mockClear();
            highlightLayerRenderSpy.mockClear();
            scene.render();
            expect(stencilEnabledBeforeDraw).toBe(true);
            expect(engine.getStencilBuffer()).toBe(false);
            expect(drawTargets.filter((target) => target === null)).toEqual([]);
            expect(lensFlareRenderSpy).not.toHaveBeenCalled();
            expect(highlightLayerRenderSpy).not.toHaveBeenCalled();

            // Frame 4: settles cleanly on outputC and draws mesh, highlight layer, and lens flare into outputC.renderTarget.
            drawTargets.length = 0;
            lensFlareRenderSpy.mockClear();
            highlightLayerRenderSpy.mockClear();
            scene.render();
            expect(engine.getStencilBuffer()).toBe(false);
            expect(drawTargets.filter((target) => target === null)).toEqual([]);
            expect(lensFlareRenderSpy).toHaveBeenCalledTimes(1);
            expect(lensFlareRenderSpy).toHaveReturnedWith(true);
            expect(highlightLayerRenderSpy).toHaveBeenCalledTimes(1);
            expect(drawTargets.filter((target) => target === outputC.renderTarget).length).toBeGreaterThanOrEqual(3);

            lensFlareSystem.dispose();
            highlightLayer.dispose();
            outputC.dispose();
            await vi.dynamicImportSettled();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps BoundingBoxRenderer.renderList bounded across repeated render-pass switches under frozen active meshes", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera1 = new FreeCamera("camera1", new Vector3(0, 0, -5), scene);
            const camera2 = new FreeCamera("camera2", new Vector3(0, 0, -5), scene);
            const outputTarget = new RenderTargetTexture("outputTarget", 64, scene);
            camera2.outputRenderTarget = outputTarget;
            scene.activeCameras = [camera1, camera2];
            scene.activeCamera = camera1;

            const mesh = CreatePlane("plane", { size: 1 }, scene);
            mesh.material = new StandardMaterial("std", scene);
            mesh.showSubMeshesBoundingBox = true;
            const bbRenderer = scene.getBoundingBoxRenderer();
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            let frozen = false;
            scene.freezeActiveMeshes(false, () => {
                frozen = true;
            });
            expect(frozen).toBe(true);

            // Calling freezeActiveMeshes() a second time while already frozen must preserve the captured submesh selection.
            let frozenAgain = false;
            scene.freezeActiveMeshes(false, () => {
                frozenAgain = true;
            });
            expect(frozenAgain).toBe(true);

            const initialCount = bbRenderer.renderList.length;
            expect(initialCount).toBe(1);

            // Render multiple frames alternating two cameras with distinct pass IDs: the pass rebuilds every camera
            // render without replaying _evaluateSubMeshStage, so renderList.length must stay bounded at 1.
            for (let f = 0; f < 4; f++) {
                scene.render();
                expect(bbRenderer.renderList.length).toBe(initialCount);
            }

            outputTarget.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps frozen submesh replacements drawable after switching camera output render passes without dropping pass-skipped submeshes", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("frozenReplaceA", 64, scene);
            const outputB = new RenderTargetTexture("frozenReplaceB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const meshA = CreatePlane("replacedMesh", { size: 1 }, scene);
            const matA = new StandardMaterial("matA", scene);
            meshA.material = matA;

            const meshB = CreatePlane("overrideMesh", { size: 1 }, scene);
            meshB.position.x = 1.5;
            const matB = new StandardMaterial("matB", scene);
            meshB.material = matB;
            // Skip meshB only on pass A via a MultiMaterial override with a null submaterial; pass B restores matB.
            const skipMultiMat = new MultiMaterial("skipPassAMulti", scene);
            skipMultiMat.subMaterials = [null];
            meshB.setMaterialForRenderPass(outputA.renderPassId, skipMultiMat);
            meshB.setMaterialForRenderPass(outputB.renderPassId, matB);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Freeze on pass A (meshB is skipped by pass A's null MultiMaterial submaterial, yet remains in _frozenSubMeshes).
            scene.freezeActiveMeshes();

            const drawnSubMeshes: SubMesh[] = [];
            const origDrawA = meshA._draw;
            const origDrawB = meshB._draw;
            vi.spyOn(meshA, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawnSubMeshes.push(sm);
                return origDrawA.call(this, sm, fillMode, instancesCount);
            });
            vi.spyOn(meshB, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawnSubMeshes.push(sm);
                return origDrawB.call(this, sm, fillMode, instancesCount);
            });

            // Replace meshA's submeshes while frozen via setIndices() and render on pass A first.
            const oldSubMesh = meshA.subMeshes[0];
            meshA.setIndices([0, 1, 2, 0, 2, 3]);
            const replacementSubMesh = meshA.subMeshes[0];
            expect(replacementSubMesh).not.toBe(oldSubMesh);

            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(replacementSubMesh);
            expect(drawnSubMeshes).not.toContain(oldSubMesh);
            expect(drawnSubMeshes).not.toContain(meshB.subMeshes[0]);

            // Switch to pass B: both the replacement submesh on meshA and the previously pass-A-skipped meshB must draw.
            camera.outputRenderTarget = outputB;
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(replacementSubMesh);
            expect(drawnSubMeshes).toContain(meshB.subMeshes[0]);

            // Replace again via subdivide(2) on pass B and immediately switch back to pass A before another pass-B render.
            meshA.subdivide(2);
            const subdividedSubMeshes = meshA.subMeshes.slice();
            expect(subdividedSubMeshes.length).toBeGreaterThan(1);
            camera.outputRenderTarget = outputA;
            drawnSubMeshes.length = 0;
            scene.render();
            for (const sub of subdividedSubMeshes) {
                expect(drawnSubMeshes).toContain(sub);
            }
            expect(drawnSubMeshes).not.toContain(meshB.subMeshes[0]);

            // Replace pass-A-skipped meshB while on pass A (where meshB is not queued): it still skips pass A,
            // and its replacement submesh must draw after switching back to pass B.
            const oldSubMeshB = meshB.subMeshes[0];
            meshB.setIndices([0, 1, 2, 0, 2, 3]);
            const replacementSubMeshB = meshB.subMeshes[0];
            expect(replacementSubMeshB).not.toBe(oldSubMeshB);
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).not.toContain(replacementSubMeshB);

            camera.outputRenderTarget = outputB;
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(replacementSubMeshB);
            expect(drawnSubMeshes).not.toContain(oldSubMeshB);

            outputA.dispose();
            outputB.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("clears retained sort-scratch instance references when a mesh switches from transparent back to opaque while reusing the array", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        const previousSortTransparent = Mesh.INSTANCEDMESH_SORT_TRANSPARENT;
        Mesh.INSTANCEDMESH_SORT_TRANSPARENT = true;
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            scene.activeCamera = camera;

            const mesh = CreatePlane("sortedInstanced", { size: 1 }, scene);
            const mat = new StandardMaterial("transMat", scene);
            mat.alpha = 0.5;
            mesh.material = mat;

            const inst1 = mesh.createInstance("inst1");
            const inst2 = mesh.createInstance("inst2");
            inst1.position.z = 1;
            inst2.position.z = 3;

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1 (transparent): populates the reusable _packedUnsortedInstances scratch array.
            scene.render();
            const ds = (mesh as any)._instanceDataStorage;
            const storage = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];
            const scratchArray = storage._packedUnsortedInstances;
            expect(Array.isArray(scratchArray)).toBe(true);
            expect(storage._packedUnsortedInstancesValid).toBe(true);
            expect(scratchArray.length).toBe(2);

            // Switch to opaque and dispose inst2: the next opaque pack must clear the scratch entries while reusing the same array object.
            mat.alpha = 1;
            inst2.dispose();
            scene.render();
            expect(storage._packedUnsortedInstancesValid).toBe(false);
            expect(storage._packedUnsortedInstances).toBe(scratchArray);
            expect(scratchArray.length).toBe(0);
        } finally {
            Mesh.INSTANCEDMESH_SORT_TRANSPARENT = previousSortTransparent;
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps unready and throwing frozen replacements pending across render-pass switches until accepted", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("pendingReplaceA", 64, scene);
            const outputB = new RenderTargetTexture("pendingReplaceB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const meshA = CreatePlane("unreadyQueuedMesh", { size: 1 }, scene);
            meshA.material = new StandardMaterial("unreadyMatA", scene);

            const meshB = CreatePlane("passSkippedMesh", { size: 1 }, scene);
            meshB.position.x = 1.5;
            const matB = new StandardMaterial("unreadyMatB", scene);
            meshB.material = matB;
            const skipMultiMat = new MultiMaterial("pendingSkipMulti", scene);
            skipMultiMat.subMaterials = [null];
            meshB.setMaterialForRenderPass(outputA.renderPassId, skipMultiMat);
            meshB.setMaterialForRenderPass(outputB.renderPassId, matB);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));
            scene.freezeActiveMeshes();

            const drawnSubMeshes: SubMesh[] = [];
            const origDrawA = meshA._draw;
            const origDrawB = meshB._draw;
            vi.spyOn(meshA, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawnSubMeshes.push(sm);
                return origDrawA.call(this, sm, fillMode, instancesCount);
            });
            vi.spyOn(meshB, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawnSubMeshes.push(sm);
                return origDrawB.call(this, sm, fillMode, instancesCount);
            });

            // Render pass A first so the active queues are on pass A and meshB is genuinely pass-skipped (not queued)
            // before testing unready replacement of both queued meshA and selection-only meshB.
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(meshA.subMeshes[0]);
            expect(drawnSubMeshes).not.toContain(meshB.subMeshes[0]);
            const queuedSubMeshesOnPassA = (
                scene as unknown as { _renderingManager: { renderingGroups: Array<{ _queues: Array<{ data: SubMesh[]; length: number }> }> } }
            )._renderingManager.renderingGroups.flatMap((group) => (group ? group._queues.flatMap((queue) => queue.data.slice(0, queue.length)) : []));
            expect(queuedSubMeshesOnPassA).toContain(meshA.subMeshes[0]);
            expect(queuedSubMeshesOnPassA).not.toContain(meshB.subMeshes[0]);

            // 1. Unready replacements (both queued meshA and pass-skipped meshB) must stay unqueued across a pass switch.
            let ready = false;
            const origReadyA = meshA.isReady;
            const origReadyB = meshB.isReady;
            vi.spyOn(meshA, "isReady").mockImplementation((completeCheck?: boolean) => ready && origReadyA.call(meshA, completeCheck));
            vi.spyOn(meshB, "isReady").mockImplementation((completeCheck?: boolean) => ready && origReadyB.call(meshB, completeCheck));

            meshA.setIndices([0, 1, 2, 0, 2, 3]);
            meshB.setIndices([0, 1, 2, 0, 2, 3]);
            const unreadySubA = meshA.subMeshes[0];
            const unreadySubB = meshB.subMeshes[0];

            // Rejected on pass A: neither draws.
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).not.toContain(unreadySubA);
            expect(drawnSubMeshes).not.toContain(unreadySubB);

            // Switch to pass B while still unready: pass rebuild must not requeue rejected replacements.
            camera.outputRenderTarget = outputB;
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).not.toContain(unreadySubA);
            expect(drawnSubMeshes).not.toContain(unreadySubB);

            // Once ready on pass B, both replacements are accepted and draw.
            ready = true;
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(unreadySubA);
            expect(drawnSubMeshes).toContain(unreadySubB);

            // 2. A one-time exception in getActiveSubMeshCandidates for a pass-skipped mesh must preserve its replacement marker.
            camera.outputRenderTarget = outputA;
            scene.render();

            meshB.setIndices([0, 1, 2, 0, 2, 3]);
            const retriedSubB = meshB.subMeshes[0];
            expect(retriedSubB).not.toBe(unreadySubB);

            const origGetCandidates = scene.getActiveSubMeshCandidates;
            let throwOnce = true;
            scene.getActiveSubMeshCandidates = (mesh) => {
                if (mesh === meshB && throwOnce) {
                    throwOnce = false;
                    throw new Error("one-time candidate selector failure");
                }
                return origGetCandidates(mesh);
            };

            try {
                expect(() => scene.render()).toThrow("one-time candidate selector failure");
                expect(throwOnce).toBe(false);

                // Switching to pass B retries the pending replacement and draws the new submesh.
                camera.outputRenderTarget = outputB;
                drawnSubMeshes.length = 0;
                scene.render();
                expect(drawnSubMeshes).toContain(retriedSubB);
            } finally {
                scene.getActiveSubMeshCandidates = origGetCandidates;
            }

            outputA.dispose();
            outputB.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("captures a fresh frozen submesh selection on an empty-to-populated re-freeze across render-pass switches", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("emptyRefreezeA", 64, scene);
            const outputB = new RenderTargetTexture("emptyRefreezeB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const mesh = CreatePlane("delayedMesh", { size: 1 }, scene);
            mesh.material = new StandardMaterial("delayedMat", scene);
            mesh.setEnabled(false);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // First freeze sees no active meshes.
            scene.freezeActiveMeshes();
            expect(scene.getActiveMeshes().length).toBe(0);

            // Enable the mesh and explicitly re-freeze: full evaluation runs and must capture the new selection.
            mesh.setEnabled(true);
            scene.freezeActiveMeshes();
            expect(scene.getActiveMeshes().length).toBe(1);

            const drawnSubMeshes: SubMesh[] = [];
            const origDraw = mesh._draw;
            vi.spyOn(mesh, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawnSubMeshes.push(sm);
                return origDraw.call(this, sm, fillMode, instancesCount);
            });

            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(mesh.subMeshes[0]);

            // Switching output passes must draw the newly frozen mesh rather than retaining the initial empty set.
            camera.outputRenderTarget = outputB;
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(mesh.subMeshes[0]);

            // A subsequent re-freeze that takes the early return must keep the populated selection intact.
            scene.freezeActiveMeshes();
            camera.outputRenderTarget = outputA;
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(mesh.subMeshes[0]);

            outputA.dispose();
            outputB.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it.each([
        { label: "BackwardCompatible", priority: ScenePerformancePriority.BackwardCompatible },
        { label: "Aggressive", priority: ScenePerformancePriority.Aggressive },
    ])("avoids frozen-selection scans and unrelated scene submesh updates on steady multi-camera pass switches ($label)", async ({ priority }) => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            scene.performancePriority = priority;
            const camera1 = new FreeCamera("steadyCam1", new Vector3(0, 0, -5), scene);
            const camera2 = new FreeCamera("steadyCam2", new Vector3(0, 0, -5), scene);
            const outputTarget = new RenderTargetTexture("steadyPassTarget", 64, scene);
            camera2.outputRenderTarget = outputTarget;
            scene.activeCameras = [camera1, camera2];
            scene.activeCamera = camera1;

            const activeMesh = CreatePlane("activeSteadyMesh", { size: 1 }, scene);
            activeMesh.material = new StandardMaterial("activeSteadyMat", scene);

            const passBOnlyMesh = CreatePlane("passBOnlySteadyMesh", { size: 1 }, scene);
            passBOnlyMesh.position.x = 1.5;
            const passBMat = new StandardMaterial("passBSteadyMat", scene);
            passBOnlyMesh.material = passBMat;
            const skipCam1Mat = new MultiMaterial("skipCam1Multi", scene);
            skipCam1Mat.subMaterials = [null];
            passBOnlyMesh.setMaterialForRenderPass(camera1.renderPassId, skipCam1Mat);
            passBOnlyMesh.setMaterialForRenderPass(outputTarget.renderPassId, passBMat);

            const unrelatedMesh = CreatePlane("unrelatedSteadyMesh", { size: 1 }, scene);
            unrelatedMesh.material = new StandardMaterial("unrelatedSteadyMat", scene);
            unrelatedMesh.setEnabled(false);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));
            scene.freezeActiveMeshes();

            const frozenSelection = (scene as unknown as { _frozenSubMeshes: Set<SubMesh> })._frozenSubMeshes;
            expect(frozenSelection).toBeInstanceOf(Set);
            let selectionIterations = 0;
            const origIterator = frozenSelection[Symbol.iterator];
            frozenSelection[Symbol.iterator] = function (this: Set<SubMesh>) {
                selectionIterations++;
                return origIterator.call(this);
            };

            const unrelatedSubMesh = unrelatedMesh.subMeshes[0];
            let unrelatedMaskValue = unrelatedSubMesh._queuedMask;
            let unrelatedMaskWrites = 0;
            Object.defineProperty(unrelatedSubMesh, "_queuedMask", {
                configurable: true,
                get: () => unrelatedMaskValue,
                set: (value: number) => {
                    unrelatedMaskWrites++;
                    unrelatedMaskValue = value;
                },
            });
            let unrelatedDispatchedValue = unrelatedSubMesh._wasDispatched;
            let unrelatedDispatchedWrites = 0;
            Object.defineProperty(unrelatedSubMesh, "_wasDispatched", {
                configurable: true,
                get: () => unrelatedDispatchedValue,
                set: (value: boolean) => {
                    unrelatedDispatchedWrites++;
                    unrelatedDispatchedValue = value;
                },
            });

            const renderingManager = (scene as unknown as { _renderingManager: { maintainStateBetweenFrames: boolean } })._renderingManager;
            const maintainStateSetterSpy = vi.spyOn(renderingManager, "maintainStateBetweenFrames", "set");

            const drawPasses: number[] = [];
            const passBOnlyDrawPasses: number[] = [];
            const origDraw = activeMesh._draw;
            const origDrawPassB = passBOnlyMesh._draw;
            vi.spyOn(activeMesh, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawPasses.push(engine.currentRenderPassId);
                return origDraw.call(this, sm, fillMode, instancesCount);
            });
            vi.spyOn(passBOnlyMesh, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                passBOnlyDrawPasses.push(engine.currentRenderPassId);
                return origDrawPassB.call(this, sm, fillMode, instancesCount);
            });

            for (let frame = 0; frame < 3; frame++) {
                scene.render();
            }

            expect(maintainStateSetterSpy).not.toHaveBeenCalled();
            expect(selectionIterations).toBe(0);
            expect(unrelatedMaskWrites).toBe(0);
            expect(unrelatedDispatchedWrites).toBe(0);
            expect(drawPasses).toEqual([
                camera1.renderPassId,
                outputTarget.renderPassId,
                camera1.renderPassId,
                outputTarget.renderPassId,
                camera1.renderPassId,
                outputTarget.renderPassId,
            ]);
            expect(passBOnlyDrawPasses).toEqual([outputTarget.renderPassId, outputTarget.renderPassId, outputTarget.renderPassId]);

            outputTarget.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("retries a frozen selection-only replacement retired by a sibling material callback during the same refresh", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("midRefreshCam", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("midRefreshA", 64, scene);
            const outputB = new RenderTargetTexture("midRefreshB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const mesh = CreatePlane("midRefreshMesh", { size: 1 }, scene);
            mesh.subdivide(2);
            expect(mesh.subMeshes.length).toBe(2);
            mesh.subMeshes[0].materialIndex = 0;
            mesh.subMeshes[1].materialIndex = 1;

            const mat0 = new StandardMaterial("midRefreshMat0", scene);
            const siblingMat = new StandardMaterial("midRefreshSiblingMat", scene);
            const passAMulti = new MultiMaterial("midRefreshPassAMulti", scene);
            passAMulti.subMaterials = [null, siblingMat];
            const passBMulti = new MultiMaterial("midRefreshPassBMulti", scene);
            passBMulti.subMaterials = [mat0, siblingMat];
            mesh.material = passBMulti;
            mesh.setMaterialForRenderPass(outputA.renderPassId, passAMulti);
            mesh.setMaterialForRenderPass(outputB.renderPassId, passBMulti);
            mesh.computeWorldMatrix(true);
            mesh.refreshBoundingInfo();

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));
            scene.freezeActiveMeshes();

            const drawnSubMeshes: SubMesh[] = [];
            const origDraw = mesh._draw;
            vi.spyOn(mesh, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawnSubMeshes.push(sm);
                return origDraw.call(this, sm, fillMode, instancesCount);
            });

            // Render pass A first so subMeshes[0] is selection-only (skipped by null slot) and subMeshes[1] is queued.
            const initialSub0 = mesh.subMeshes[0];
            const siblingSub1 = mesh.subMeshes[1];
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).not.toContain(initialSub0);
            expect(drawnSubMeshes).toContain(siblingSub1);

            // Replace selection-only sub0 with sub0Mid; during the same refresh, siblingMat's getRenderTargetTextures
            // callback disposes sub0Mid (before its release bit is claimed) and installs live successor sub0Live.
            const { verticesStart, verticesCount, indexStart, indexCount } = initialSub0;
            initialSub0.dispose();
            const sub0Mid = new SubMesh(0, verticesStart, verticesCount, indexStart, indexCount, mesh, mesh, false);
            mesh.subMeshes.splice(mesh.subMeshes.indexOf(sub0Mid), 1);
            mesh.subMeshes.unshift(sub0Mid);

            let sub0Live: SubMesh | null = null;
            let retiredOnce = false;
            vi.spyOn(siblingMat, "hasRenderTargetTextures", "get").mockReturnValue(true);
            const origGetRtts = siblingMat.getRenderTargetTextures;
            siblingMat.getRenderTargetTextures = () => {
                if (!retiredOnce && sub0Mid._queuedMask === 0) {
                    retiredOnce = true;
                    sub0Mid.dispose();
                    sub0Live = new SubMesh(0, verticesStart, verticesCount, indexStart, indexCount, mesh, mesh, false);
                    mesh.subMeshes.splice(mesh.subMeshes.indexOf(sub0Live), 1);
                    mesh.subMeshes.unshift(sub0Live);
                }
                return origGetRtts ? origGetRtts.call(siblingMat) : ({ length: 0, data: [] } as any);
            };

            // Refresh on pass A: sub0Mid is captured then retired mid-refresh, keeping mesh pending for retry.
            drawnSubMeshes.length = 0;
            scene.render();
            expect(retiredOnce).toBe(true);
            expect(sub0Live).not.toBeNull();
            expect(drawnSubMeshes).toContain(siblingSub1);
            expect(drawnSubMeshes).not.toContain(sub0Mid);

            // Switch to pass B: the pending retry captures and draws live successor sub0Live alongside siblingSub1.
            camera.outputRenderTarget = outputB;
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(sub0Live);
            expect(drawnSubMeshes).toContain(siblingSub1);
            expect(drawnSubMeshes).not.toContain(sub0Mid);

            outputA.dispose();
            outputB.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("preserves an unchanged attached sibling in the frozen selection when getActiveSubMeshCandidates temporarily omits it during a partial replacement", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("partialReplaceCam", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("partialReplaceA", 64, scene);
            const outputB = new RenderTargetTexture("partialReplaceB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const mesh = CreatePlane("partialReplaceMesh", { size: 1 }, scene);
            mesh.subdivide(2);
            expect(mesh.subMeshes.length).toBe(2);
            mesh.subMeshes[0].materialIndex = 0;
            mesh.subMeshes[1].materialIndex = 1;
            const multiMat = new MultiMaterial("partialReplaceMulti", scene);
            multiMat.subMaterials = [new StandardMaterial("partialReplaceMat0", scene), new StandardMaterial("partialReplaceMat1", scene)];
            mesh.material = multiMat;
            mesh.computeWorldMatrix(true);
            mesh.refreshBoundingInfo();

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));
            scene.freezeActiveMeshes();

            const drawnSubMeshes: SubMesh[] = [];
            const origDraw = mesh._draw;
            vi.spyOn(mesh, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawnSubMeshes.push(sm);
                return origDraw.call(this, sm, fillMode, instancesCount);
            });

            const oldSub0 = mesh.subMeshes[0];
            const unchangedSub1 = mesh.subMeshes[1];
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(oldSub0);
            expect(drawnSubMeshes).toContain(unchangedSub1);

            // Replace only oldSub0 while temporarily omitting unchangedSub1 from getActiveSubMeshCandidates during the refresh.
            const { verticesStart, verticesCount, indexStart, indexCount } = oldSub0;
            oldSub0.dispose();
            const newSub0 = new SubMesh(0, verticesStart, verticesCount, indexStart, indexCount, mesh, mesh, false);
            const origGetCandidates = scene.getActiveSubMeshCandidates;
            scene.getActiveSubMeshCandidates = (candidateMesh) => {
                if (candidateMesh === mesh) {
                    return { data: [newSub0], length: 1 };
                }
                return origGetCandidates(candidateMesh);
            };
            try {
                drawnSubMeshes.length = 0;
                scene.render();
                expect(drawnSubMeshes).toContain(newSub0);
            } finally {
                scene.getActiveSubMeshCandidates = origGetCandidates;
            }

            // Switching to pass B must still draw both newSub0 and the unchanged attached sibling unchangedSub1.
            camera.outputRenderTarget = outputB;
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(newSub0);
            expect(drawnSubMeshes).toContain(unchangedSub1);
            expect(drawnSubMeshes).not.toContain(oldSub0);

            outputA.dispose();
            outputB.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("draws a newly added sprite manager in the camera pass on an Aggressive pass switch even after a sprite-enabled RTT renders it first", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            scene.performancePriority = ScenePerformancePriority.Aggressive;
            const camera = new FreeCamera("spriteAggressiveCam", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("spriteAggressiveA", 64, scene);
            const outputB = new RenderTargetTexture("spriteAggressiveB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const mesh = CreatePlane("spriteAggressiveMesh", { size: 1 }, scene);
            mesh.material = new StandardMaterial("spriteAggressiveMat", scene);

            const spriteRtt = new RenderTargetTexture("spriteEnabledRtt", 64, scene);
            spriteRtt.renderSprites = true;
            spriteRtt.renderList = [mesh];
            camera.customRenderTargets.push(spriteRtt);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));
            scene.freezeActiveMeshes();

            // Frame 1 on pass A before the sprite manager exists so it is absent from scene._renderingManager's old queues.
            scene.render();

            // Add a new sprite manager after Frame 1, then switch to pass B in Aggressive mode.
            const spriteManager = new SpriteManager("lateSpriteMgr", "", 1, 16, scene);
            new Sprite("lateSprite", spriteManager);
            const spriteRenderPassIds: number[] = [];
            vi.spyOn(spriteManager, "render").mockImplementation(() => {
                spriteRenderPassIds.push(engine.currentRenderPassId);
            });
            const beginRebuildSpy = vi.spyOn((scene as unknown as { _renderingManager: { _beginPassRebuild: () => void } })._renderingManager, "_beginPassRebuild");

            // Frame 2 on pass B: _rebuildActiveMeshesForRenderPass runs first, then camera.customRenderTargets renders
            // spriteRtt first (setting the sprite manager's shared _wasDispatched flag), and the camera pass on outputB
            // must still dispatch and draw it in scene._renderingManager's own queue.
            camera.outputRenderTarget = outputB;
            spriteRenderPassIds.length = 0;
            scene.render();
            expect(beginRebuildSpy).toHaveBeenCalledTimes(1);
            expect(spriteRenderPassIds).toEqual([spriteRtt.renderPassId, outputB.renderPassId]);

            // Frame 3 (steady Aggressive state on outputB): must still draw once in spriteRtt and once in outputB (no duplicates).
            spriteRenderPassIds.length = 0;
            scene.render();
            expect(spriteRenderPassIds).toEqual([spriteRtt.renderPassId, outputB.renderPassId]);

            spriteManager.dispose();
            spriteRtt.dispose();
            outputA.dispose();
            outputB.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("does not leave a submesh marked dispatched when an Aggressive pass rebuild throws during queue insertion", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            scene.performancePriority = ScenePerformancePriority.Aggressive;
            const camera = new FreeCamera("throwRebuildCam", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("throwRebuildA", 64, scene);
            const outputB = new RenderTargetTexture("throwRebuildB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const mesh = CreatePlane("throwRebuildMesh", { size: 1 }, scene);
            const matA = new StandardMaterial("throwRebuildMatA", scene);
            const matB = new StandardMaterial("throwRebuildMatB", scene);
            mesh.material = matA;
            mesh.setMaterialForRenderPass(outputA.renderPassId, matA);
            mesh.setMaterialForRenderPass(outputB.renderPassId, matB);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            const drawnSubMeshes: SubMesh[] = [];
            const origDraw = mesh._draw;
            vi.spyOn(mesh, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawnSubMeshes.push(sm);
                return origDraw.call(this, sm, fillMode, instancesCount);
            });

            // Frame 1 on pass A: submesh is queued and drawn.
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(mesh.subMeshes[0]);

            // Frame 2: swap to outputB inside _renderForCamera's onBeforeRenderTargetsRenderObservable so
            // _rebuildActiveMeshesForRenderPass runs in Aggressive mode while matB.needAlphaBlendingForMesh throws once.
            const beginRebuildSpy = vi.spyOn((scene as unknown as { _renderingManager: { _beginPassRebuild: () => void } })._renderingManager, "_beginPassRebuild");
            let throwOnce = true;
            const origNeedAlpha = matB.needAlphaBlendingForMesh;
            vi.spyOn(matB, "needAlphaBlendingForMesh").mockImplementation((m) => {
                if (throwOnce) {
                    throwOnce = false;
                    throw new Error("one-shot pass material failure");
                }
                return origNeedAlpha.call(matB, m);
            });
            let inCameraRender = false;
            const beforeCamObs = scene.onBeforeCameraRenderObservable.add(() => {
                inCameraRender = true;
            });
            let switchToB = true;
            const switchObs = scene.onBeforeRenderTargetsRenderObservable.add(() => {
                if (inCameraRender && switchToB) {
                    switchToB = false;
                    camera.outputRenderTarget = outputB;
                }
            });

            drawnSubMeshes.length = 0;
            expect(() => scene.render()).toThrow("one-shot pass material failure");
            scene.onBeforeCameraRenderObservable.remove(beforeCamObs);
            scene.onBeforeRenderTargetsRenderObservable.remove(switchObs);
            expect(beginRebuildSpy).toHaveBeenCalledTimes(1);
            expect(throwOnce).toBe(false);
            expect(mesh.subMeshes[0]._wasDispatched).toBe(false);

            // Frame 3 on the same pass B (with Aggressive queue retention still enabled): submesh must dispatch and draw.
            drawnSubMeshes.length = 0;
            scene.render();
            expect(drawnSubMeshes).toContain(mesh.subMeshes[0]);
            expect(mesh.subMeshes[0]._wasDispatched).toBe(true);

            outputA.dispose();
            outputB.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps one retained queue entry per sprite manager and particle system when renderingGroupId changes on the same Aggressive pass", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            scene.performancePriority = ScenePerformancePriority.Aggressive;
            const camera = new FreeCamera("groupChangeCam", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("groupChangeA", 64, scene);
            const outputB = new RenderTargetTexture("groupChangeB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const mesh = CreatePlane("groupChangeMesh", { size: 1 }, scene);
            mesh.material = new StandardMaterial("groupChangeMat", scene);

            const spriteManager = new SpriteManager("groupChangeSpriteMgr", "", 1, 16, scene);
            new Sprite("groupChangeSprite", spriteManager);
            spriteManager.renderingGroupId = 0;
            let spriteDraws = 0;
            vi.spyOn(spriteManager, "render").mockImplementation(() => {
                spriteDraws++;
            });

            const particleSystem = new ParticleSystem("groupChangePS", 4, scene);
            particleSystem.emitter = Vector3.Zero();
            particleSystem.renderingGroupId = 0;
            vi.spyOn(particleSystem, "isReady").mockReturnValue(true);
            vi.spyOn(particleSystem, "animate").mockImplementation(() => {});
            let particleDraws = 0;
            vi.spyOn(particleSystem, "render").mockImplementation(() => {
                particleDraws++;
                return 0;
            });
            particleSystem.start();

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1 on pass A: both draw once in group 0.
            spriteDraws = 0;
            particleDraws = 0;
            scene.render();
            expect(spriteDraws).toBe(1);
            expect(particleDraws).toBe(1);

            // Change renderingGroupId from 0 to 1 on the same Aggressive pass: retained membership must prevent
            // duplicating them into group 1 while group 0 still holds them (exactly 1 draw each).
            spriteManager.renderingGroupId = 1;
            particleSystem.renderingGroupId = 1;
            spriteDraws = 0;
            particleDraws = 0;
            scene.render();
            expect(spriteDraws).toBe(1);
            expect(particleDraws).toBe(1);

            particleSystem.dispose();
            spriteManager.dispose();
            outputA.dispose();
            outputB.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("always runs _endPassRebuild even if refreezing a mesh throws during a pass rebuild so subsequent Aggressive draws are not duplicated", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            scene.performancePriority = ScenePerformancePriority.Aggressive;
            const camera = new FreeCamera("refreezeThrowCam", new Vector3(0, 0, -5), scene);
            const outputA = new RenderTargetTexture("refreezeThrowA", 64, scene);
            const outputB = new RenderTargetTexture("refreezeThrowB", 64, scene);
            camera.outputRenderTarget = outputA;
            scene.activeCamera = camera;

            const mesh = CreatePlane("refreezeThrowMesh", { size: 1 }, scene);
            mesh.material = new StandardMaterial("refreezeThrowMat", scene);
            mesh.createInstance("refreezeThrowInst");

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));
            scene.freezeActiveMeshes(true);

            // Frame 1 on pass A establishes frozen queues and frozen instance storage.
            scene.render();
            expect((mesh as unknown as { _instanceDataStorage: { isFrozen: boolean } })._instanceDataStorage.isFrozen).toBe(true);

            // Force _freeze() to throw once (e.g. via an overridden isEnabled() called while preparing frozen batches).
            let throwOnRefreeze = true;
            const origFreeze = mesh._freeze;
            vi.spyOn(mesh, "_freeze").mockImplementation(function (this: Mesh) {
                if (throwOnRefreeze) {
                    throwOnRefreeze = false;
                    throw new Error("refreeze failure");
                }
                return origFreeze.call(this);
            });

            // Frame 2 switches to pass B and throws inside _freeze(); outer finally must still end pass rebuild.
            camera.outputRenderTarget = outputB;
            expect(() => scene.render()).toThrow("refreeze failure");
            expect(throwOnRefreeze).toBe(false);

            // Unfreeze active meshes while staying in Aggressive mode: subsequent frames must draw once, not duplicate.
            scene.unfreezeActiveMeshes();
            let drawCount = 0;
            const origDraw = mesh._draw;
            vi.spyOn(mesh, "_draw").mockImplementation(function (this: Mesh, sm: SubMesh, fillMode: number, instancesCount?: number) {
                drawCount++;
                return origDraw.call(this, sm, fillMode, instancesCount);
            });

            drawCount = 0;
            scene.render();
            expect(drawCount).toBe(1);

            drawCount = 0;
            scene.render();
            expect(drawCount).toBe(1);

            outputA.dispose();
            outputB.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("records retained sprite and particle membership only after group insertion succeeds and allocates no membership sets on the default path", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("throwMembershipCam", new Vector3(0, 0, -5), scene);
            scene.activeCamera = camera;

            const mesh = CreatePlane("throwMembershipMesh", { size: 1 }, scene);
            mesh.material = new StandardMaterial("throwMembershipMat", scene);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Default (non-retained) render path must not allocate retained membership sets.
            scene.render();
            const renderingManager = (scene as unknown as { _renderingManager: { _dispatchedSprites: unknown; _dispatchedParticles: unknown } })._renderingManager;
            expect(renderingManager._dispatchedSprites).toBeNull();
            expect(renderingManager._dispatchedParticles).toBeNull();

            // Enable Aggressive retention and test one-shot renderingGroupId getter throws for both particles and sprites.
            scene.performancePriority = ScenePerformancePriority.Aggressive;

            const particleSystem = new ParticleSystem("throwGroupPS", 4, scene);
            particleSystem.emitter = Vector3.Zero();
            vi.spyOn(particleSystem, "isReady").mockReturnValue(true);
            vi.spyOn(particleSystem, "animate").mockImplementation(() => {});
            let particleDraws = 0;
            vi.spyOn(particleSystem, "render").mockImplementation(() => {
                particleDraws++;
                return 0;
            });
            let throwParticleGroupOnce = true;
            Object.defineProperty(particleSystem, "renderingGroupId", {
                configurable: true,
                get: () => {
                    if (throwParticleGroupOnce) {
                        throwParticleGroupOnce = false;
                        throw new Error("one-shot particle renderingGroupId failure");
                    }
                    return 0;
                },
            });
            particleSystem.start();

            const spriteManager = new SpriteManager("throwGroupSpriteMgr", "", 1, 16, scene);
            new Sprite("throwGroupSprite", spriteManager);
            let spriteDraws = 0;
            vi.spyOn(spriteManager, "render").mockImplementation(() => {
                spriteDraws++;
            });
            let throwSpriteGroupOnce = true;
            Object.defineProperty(spriteManager, "renderingGroupId", {
                configurable: true,
                get: () => {
                    if (throwSpriteGroupOnce) {
                        throwSpriteGroupOnce = false;
                        throw new Error("one-shot sprite renderingGroupId failure");
                    }
                    return 0;
                },
            });

            // First Aggressive render throws while dispatching the particle system; membership must not be recorded.
            expect(() => scene.render()).toThrow("one-shot particle renderingGroupId failure");
            expect(throwParticleGroupOnce).toBe(false);
            expect(particleDraws).toBe(0);

            // Second Aggressive render dispatches the particle system cleanly, then throws on the sprite manager.
            expect(() => scene.render()).toThrow("one-shot sprite renderingGroupId failure");
            expect(throwSpriteGroupOnce).toBe(false);
            expect(spriteDraws).toBe(0);

            // Third Aggressive render on the same pass must draw both the particle system and the sprite manager once.
            particleDraws = 0;
            spriteDraws = 0;
            scene.render();
            expect(particleDraws).toBe(1);
            expect(spriteDraws).toBe(1);

            particleSystem.dispose();
            spriteManager.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("reuses the freeze-time rendered LOD mesh during a pass rebuild for a second camera with no cached LOD entry", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera1 = new FreeCamera("lodCam1", new Vector3(0, 0, -20), scene);
            const camera2 = new FreeCamera("lodCam2", new Vector3(0, 0, -5), scene);
            scene.activeCamera = camera1;

            const sourceMesh = CreatePlane("lodSource", { size: 1 }, scene);
            const lodMesh = CreatePlane("lodFar", { size: 1 }, scene);
            sourceMesh.material = new StandardMaterial("lodSourceMat", scene);
            lodMesh.material = new StandardMaterial("lodFarMat", scene);
            sourceMesh.addLODLevel(10, lodMesh);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            scene.freezeActiveMeshes();
            expect(sourceMesh._internalAbstractMeshDataInfo._currentLOD.get(camera1)?.[0]).toBe(lodMesh);
            expect(sourceMesh._internalAbstractMeshDataInfo._currentLOD.get(camera2)).toBeUndefined();

            const secondPassTarget = new RenderTargetTexture("lodCam2Pass", 64, scene);
            camera2.outputRenderTarget = secondPassTarget;
            scene.activeCamera = camera2;

            let lodDraws = 0;
            const originalLodRender = lodMesh.render;
            vi.spyOn(lodMesh, "render").mockImplementation((...args) => {
                lodDraws++;
                return originalLodRender.apply(lodMesh, args);
            });

            scene.render();
            expect(lodDraws).toBe(1);

            camera2.outputRenderTarget = null;
            secondPassTarget.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("clears packed instance cache references when instances are disposed so source-only draws do not retain disposed InstancedMeshes", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("packedClearCam", new Vector3(0, 0, -5), scene);
            scene.activeCamera = camera;

            const mesh = CreatePlane("packedClearMesh", { size: 1 }, scene);
            mesh.material = new StandardMaterial("packedClearMat", scene);
            const inst1 = mesh.createInstance("packedInst1");
            const inst2 = mesh.createInstance("packedInst2");

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            scene.render();
            const storage = mesh._getInstanceDataStorage();
            expect(storage._packedInstances).toEqual([inst1, inst2]);
            expect(storage._packedValidatedArray).not.toBeNull();

            inst1.dispose();
            inst2.dispose();
            expect(mesh.instances.length).toBe(0);

            expect(storage._packedInstances?.length ?? 0).toBe(0);
            expect(storage._packedValidatedArray).toBeNull();
            expect(storage._packedUnsortedInstances?.length ?? 0).toBe(0);

            // Source-only renders after all instances are disposed must draw cleanly, retain nothing,
            // and avoid re-running _clearPackedInstancesState when scratch arrays are already empty.
            let drawCalls = 0;
            const origDraw = engine.drawElementsType;
            vi.spyOn(engine, "drawElementsType").mockImplementation((...args) => {
                drawCalls++;
                return origDraw.apply(engine, args);
            });
            const clearSpy = vi.spyOn(mesh as any, "_clearPackedInstancesState");
            scene.render();
            scene.render();
            expect(drawCalls).toBe(2);
            expect(clearSpy).toHaveBeenCalledTimes(0);
            expect(storage._packedInstances?.length ?? 0).toBe(0);
            expect(storage._packedValidatedArray).toBeNull();

            // When a mesh with instances.length === 0 still holds packed entries (e.g. an LOD mesh that rendered another
            // mesh's instances and later draws source-only), cleanup must run as a one-time transition.
            const lodSource = CreatePlane("packedLodSource", { size: 1 }, scene);
            lodSource.material = mesh.material;
            lodSource.isVisible = false;
            const lodMesh = CreatePlane("packedLodMesh", { size: 1 }, scene);
            lodMesh.material = mesh.material;
            lodSource.addLODLevel(0, lodMesh);
            const lodInst = lodSource.createInstance("packedLodInst");
            lodInst.position.set(0, 0, 5);
            scene.render();

            const lodStorage = lodMesh._getInstanceDataStorage();
            expect(lodMesh.instances.length).toBe(0);
            expect(lodStorage._packedInstances).toEqual([lodInst]);
            expect(lodStorage._packedValidatedArray).not.toBeNull();

            // Disable the instance (without disposing it) and detach the LOD so lodMesh still holds packed entries when it next
            // renders source-only; cleanup in _getInstancesRenderList must run as a one-time transition.
            lodInst.setEnabled(false);
            lodSource.removeLODLevel(lodMesh);
            const lodClearSpy = vi.spyOn(lodMesh as any, "_clearPackedInstancesState");
            scene.render();
            expect(lodClearSpy).toHaveBeenCalledTimes(1);
            expect(lodStorage._packedInstances?.length ?? 0).toBe(0);
            expect(lodStorage._packedValidatedArray).toBeNull();

            scene.render();
            expect(lodClearSpy).toHaveBeenCalledTimes(1);
            lodInst.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps freeze-time LOD for InstancedMesh registration and submitted transform across a two-camera RTT pass rebuild", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camera1 = new FreeCamera("lodFreezeCam1", new Vector3(0, 0, -25), scene);
            camera1.setTarget(Vector3.Zero());
            // Place camera2 along +X (distance 3 < 10 -> near sourceMesh) so a billboard far LOD rotates ~90 deg around Y
            // compared to non-billboard sourceMesh's identity orientation.
            const camera2 = new FreeCamera("lodFreezeCam2", new Vector3(8, 0, 0), scene);
            camera2.setTarget(new Vector3(5, 0, 0));

            const outputTarget = new RenderTargetTexture("lodFreezeOutput", 64, scene);
            camera2.outputRenderTarget = outputTarget;

            const sourceMesh = CreatePlane("lodFreezeSource", { size: 1 }, scene);
            sourceMesh.material = new StandardMaterial("lodFreezeSourceMat", scene);
            sourceMesh.isVisible = false;
            (sourceMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;

            const lodMesh = CreatePlane("lodFreezeFar", { size: 1 }, scene);
            lodMesh.material = new StandardMaterial("lodFreezeFarMat", scene);
            lodMesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
            (lodMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;
            sourceMesh.addLODLevel(10, lodMesh);

            const inst = sourceMesh.createInstance("lodFreezeInst");
            inst.position.set(5, 0, 0);

            // rtt1 (on camera1) uses near camera2, populating camera2's same-frame LOD cache with sourceMesh.
            // rtt2 (on camera2) runs AFTER camera2's frozen color pass rebuild and hits camera2's cached LOD entry.
            const rtt = new RenderTargetTexture("lodFreezeRtt", 64, scene);
            rtt.activeCamera = camera2;
            rtt.renderList = [inst];

            const rtt2 = new RenderTargetTexture("lodFreezeRtt2", 64, scene);
            rtt2.activeCamera = camera2;
            rtt2.renderList = [inst];

            scene.activeCamera = camera1;
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Warm up and freeze on camera1 (distance > 10 -> lodMesh selected for inst).
            scene.render();
            let frozen = false;
            scene.freezeActiveMeshes(
                false,
                () => {
                    frozen = true;
                },
                undefined,
                true
            );
            expect(frozen).toBe(true);

            camera1.customRenderTargets.push(rtt);
            camera2.customRenderTargets.push(rtt2);

            let lodAfterRtt: unknown = null;
            rtt.onAfterRenderObservable.add(() => {
                lodAfterRtt = (inst as any)._currentLOD;
            });

            let camera2GetLodCalls = 0;
            const origGetLOD = inst.getLOD;
            vi.spyOn(inst, "getLOD").mockImplementation((cam) => {
                if (cam === camera2) {
                    camera2GetLodCalls++;
                }
                return origGetLOD.call(inst, cam);
            });

            const camera2LodBatches: Array<{ hardwareInstanced: boolean; renderSelf: boolean; instanceCount: number }> = [];
            const origLodGetInstancesRenderList = lodMesh._getInstancesRenderList;
            vi.spyOn(lodMesh, "_getInstancesRenderList").mockImplementation((subMeshId, isReplacementMode) => {
                const batch = origLodGetInstancesRenderList.call(lodMesh, subMeshId, isReplacementMode);
                if (engine.currentRenderPassId === outputTarget.renderPassId) {
                    camera2LodBatches.push({
                        hardwareInstanced: !!batch.hardwareInstancedRendering[subMeshId],
                        renderSelf: !!batch.renderSelf[subMeshId],
                        instanceCount: batch.visibleInstances[subMeshId]?.length ?? 0,
                    });
                }
                return batch;
            });

            const rtt2SourceBatches: Array<{ hardwareInstanced: boolean; renderSelf: boolean; instanceCount: number }> = [];
            const origSourceGetInstancesRenderList = sourceMesh._getInstancesRenderList;
            vi.spyOn(sourceMesh, "_getInstancesRenderList").mockImplementation((subMeshId, isReplacementMode) => {
                const batch = origSourceGetInstancesRenderList.call(sourceMesh, subMeshId, isReplacementMode);
                if (engine.currentRenderPassId === rtt2.renderPassId) {
                    rtt2SourceBatches.push({
                        hardwareInstanced: !!batch.hardwareInstancedRendering[subMeshId],
                        renderSelf: !!batch.renderSelf[subMeshId],
                        instanceCount: batch.visibleInstances[subMeshId]?.length ?? 0,
                    });
                }
                return batch;
            });

            scene.activeCameras = [camera1, camera2];
            scene.render();
            expect(lodAfterRtt).toBe(sourceMesh);
            expect(camera2GetLodCalls).toBe(1);

            const outputPassStorage = (lodMesh as any)._instanceDataStorage.renderPasses[outputTarget.renderPassId];
            expect(camera2LodBatches.length).toBeGreaterThan(0);
            expect(camera2LodBatches[0]).toEqual({
                hardwareInstanced: true,
                renderSelf: false,
                instanceCount: 1,
            });
            expect(outputPassStorage?.instancesBuffer).toBeTruthy();
            // Frozen billboard far LOD must face camera2 along +X (~90 deg Y rotation, not sourceMesh identity).
            expect(Math.abs(outputPassStorage.instancesData[0])).toBeLessThan(0.01);
            expect(Math.abs(outputPassStorage.instancesData[2])).toBeGreaterThan(0.99);
            expect(outputPassStorage.instancesData[12]).toBeCloseTo(5);
            expect(outputPassStorage.instancesData[13]).toBeCloseTo(0);
            expect(outputPassStorage.instancesData[14]).toBeCloseTo(0);

            const rtt2PassStorage = (sourceMesh as any)._instanceDataStorage.renderPasses[rtt2.renderPassId];
            expect(rtt2SourceBatches.length).toBeGreaterThan(0);
            expect(rtt2SourceBatches[0]).toEqual({
                hardwareInstanced: true,
                renderSelf: false,
                instanceCount: 1,
            });
            expect(rtt2PassStorage?.instancesBuffer).toBeTruthy();
            // Non-billboard near sourceMesh in rtt2 must retain identity orientation.
            expect(rtt2PassStorage.instancesData[0]).toBeCloseTo(1);
            expect(rtt2PassStorage.instancesData[2]).toBeCloseTo(0);
            expect(rtt2PassStorage.instancesData[12]).toBeCloseTo(5);
            expect(rtt2PassStorage.instancesData[13]).toBeCloseTo(0);
            expect(rtt2PassStorage.instancesData[14]).toBeCloseTo(0);

            // Second frame must stay consistent across repeated camera1 (+ rtt1) -> camera2 (color rebuild + rtt2) switches.
            camera2GetLodCalls = 0;
            camera2LodBatches.length = 0;
            rtt2SourceBatches.length = 0;
            scene.render();
            expect(lodAfterRtt).toBe(sourceMesh);
            expect(camera2GetLodCalls).toBe(1);
            expect(camera2LodBatches[0]).toEqual({
                hardwareInstanced: true,
                renderSelf: false,
                instanceCount: 1,
            });
            expect(Math.abs(outputPassStorage.instancesData[0])).toBeLessThan(0.01);
            expect(Math.abs(outputPassStorage.instancesData[2])).toBeGreaterThan(0.99);
            expect(outputPassStorage.instancesData[12]).toBeCloseTo(5);
            expect(rtt2SourceBatches[0]).toEqual({
                hardwareInstanced: true,
                renderSelf: false,
                instanceCount: 1,
            });
            expect(rtt2PassStorage.instancesData[0]).toBeCloseTo(1);
            expect(rtt2PassStorage.instancesData[2]).toBeCloseTo(0);
            expect(rtt2PassStorage.instancesData[12]).toBeCloseTo(5);

            outputTarget.dispose();
            rtt.dispose();
            rtt2.dispose();
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("uses O(1) epoch checks and lazy lookup sets when disposing unrendered or multi-pass instances", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camA = new FreeCamera("epochCamA", new Vector3(0, 0, -20), scene);
            camA.setTarget(Vector3.Zero());
            const camB = new FreeCamera("epochCamB", new Vector3(0, 0, -20), scene);
            camB.setTarget(Vector3.Zero());
            const outputB = new RenderTargetTexture("epochOutputB", 64, scene);
            camB.outputRenderTarget = outputB;

            const source = CreatePlane("epochSource", { size: 1 }, scene);
            source.material = new StandardMaterial("epochMat", scene);
            (source as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;

            const instNever = source.createInstance("instNever");
            instNever.setEnabled(false);
            const instStale = source.createInstance("instStale");
            const instPassA = source.createInstance("instPassA");
            const instShared = source.createInstance("instShared");
            const instPassB1 = source.createInstance("instPassB1");
            const instPassB2 = source.createInstance("instPassB2");

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // 1. Pack instStale on pass A (older epoch), then repack pass A without instStale (newer epoch).
            instStale.setEnabled(true);
            instPassA.setEnabled(false);
            instShared.setEnabled(false);
            instPassB1.setEnabled(false);
            instPassB2.setEnabled(false);
            scene.activeCamera = camA;
            scene.render();
            expect(instStale._packedInstancesEpoch).toBeGreaterThan(0);

            instStale.setEnabled(false);
            instPassA.setEnabled(true);
            instShared.setEnabled(true);
            scene.render();
            const passAStorage = (source as any)._instanceDataStorage.renderPasses[camA.renderPassId];
            expect(passAStorage._packedEpoch).toBeGreaterThan(instStale._packedInstancesEpoch);
            expect(passAStorage._packedInstanceLookup).toBeNull();

            // 2. Pack pass B with [instShared, instPassB1, instPassB2] at a strictly newer epoch than pass A.
            instPassA.setEnabled(false);
            instShared.setEnabled(true);
            instPassB1.setEnabled(true);
            instPassB2.setEnabled(true);
            scene.activeCamera = camB;
            scene.render();
            const passBStorage = (source as any)._instanceDataStorage.renderPasses[outputB.renderPassId];
            expect(passBStorage._packedEpoch).toBeGreaterThan(passAStorage._packedEpoch);
            expect(passBStorage._packedInstanceLookup).toBeNull();

            // 3. Disposing a never-packed instance skips _clearPackedInstancesReferencing completely.
            const clearRefSpy = vi.spyOn(source as any, "_clearPackedInstancesReferencing");
            expect(instNever._packedInstancesEpoch).toBe(0);
            instNever.dispose();
            expect(clearRefSpy).toHaveBeenCalledTimes(0);

            // 4. Disposing instStale (epoch < passA._packedEpoch and < passB._packedEpoch) does not build any lookup Set or clear either pass.
            instStale.dispose();
            expect(passAStorage._packedInstanceLookup).toBeNull();
            expect(passBStorage._packedInstanceLookup).toBeNull();
            expect(passAStorage._packedInstances).toEqual([instPassA, instShared]);
            expect(passBStorage._packedInstances).toEqual([instShared, instPassB1, instPassB2]);

            // 5. Disposing instPassB1 (epoch === passB._packedEpoch > passA._packedEpoch) clears pass B, builds pass A's lazy lookup once,
            //    and preserves pass A. Disposing instPassB2 reuses the same lookup Set instance and still preserves pass A.
            instPassB1.dispose();
            expect(passBStorage._packedEpoch).toBe(0);
            expect(passBStorage._packedInstances?.length ?? 0).toBe(0);
            const passALookup = passAStorage._packedInstanceLookup;
            expect(passALookup).toBeInstanceOf(Set);
            expect(passAStorage._packedInstances).toEqual([instPassA, instShared]);

            instPassB2.dispose();
            expect(passAStorage._packedInstanceLookup).toBe(passALookup);
            expect(passAStorage._packedInstances).toEqual([instPassA, instShared]);

            // 6. Disposing instShared (epoch > passA._packedEpoch, present in pass A) must still clear pass A and release its lookup Set.
            instShared.dispose();
            expect(passAStorage._packedEpoch).toBe(0);
            expect(passAStorage._packedInstanceLookup).toBeNull();
            expect(passAStorage._packedInstances?.length ?? 0).toBe(0);
            expect(passAStorage._packedValidatedArray).toBeNull();

            outputB.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("registers an InstancedMesh on the mesh returned by scene.customLODSelector without requiring getLOD", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("customLodCam", new Vector3(5, 0, -3), scene);
            camera.setTarget(new Vector3(5, 0, 0));
            scene.activeCamera = camera;

            const sourceMesh = CreatePlane("customLodSource", { size: 1 }, scene);
            sourceMesh.material = new StandardMaterial("customLodSourceMat", scene);
            sourceMesh.isVisible = false;
            (sourceMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;

            const altLodMesh = CreatePlane("customLodAlt", { size: 1 }, scene);
            altLodMesh.material = new StandardMaterial("customLodAltMat", scene);
            altLodMesh.isVisible = false;
            (altLodMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;

            const inst = sourceMesh.createInstance("customLodInst");
            inst.position.set(5, 0, 0);

            const rtt = new RenderTargetTexture("customLodRtt", 64, scene);
            rtt.activeCamera = camera;
            rtt.renderList = [inst];
            camera.customRenderTargets.push(rtt);

            const getLodSpy = vi.spyOn(inst, "getLOD");
            // Return an unattached Mesh (never added via addLODLevel).
            scene.customLODSelector = (mesh) => (mesh === inst ? altLodMesh : mesh);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            const batchesByPass = new Map<number, { hardwareInstanced: boolean; renderSelf: boolean; instanceCount: number }>();
            const origGetInstancesRenderList = altLodMesh._getInstancesRenderList;
            vi.spyOn(altLodMesh, "_getInstancesRenderList").mockImplementation((subMeshId, isReplacementMode) => {
                const batch = origGetInstancesRenderList.call(altLodMesh, subMeshId, isReplacementMode);
                batchesByPass.set(engine.currentRenderPassId, {
                    hardwareInstanced: !!batch.hardwareInstancedRendering[subMeshId],
                    renderSelf: !!batch.renderSelf[subMeshId],
                    instanceCount: batch.visibleInstances[subMeshId]?.length ?? 0,
                });
                return batch;
            });

            scene.render();
            expect(getLodSpy).toHaveBeenCalledTimes(0);

            for (const passId of [camera.renderPassId, rtt.renderPassId]) {
                expect(batchesByPass.get(passId)).toEqual({
                    hardwareInstanced: true,
                    renderSelf: false,
                    instanceCount: 1,
                });
                const storage = (altLodMesh as any)._instanceDataStorage.renderPasses[passId];
                expect(storage?.instancesBuffer).toBeTruthy();
                expect(storage.instancesData[12]).toBeCloseTo(5);
                expect(storage.instancesData[13]).toBeCloseTo(0);
                expect(storage.instancesData[14]).toBeCloseTo(0);
            }

            // Disposing inst must release its packed references on the unattached selector target even if the RTT never draws again.
            const rttPassId = rtt.renderPassId;
            camera.customRenderTargets.length = 0;
            inst.dispose();
            for (const passId of [camera.renderPassId, rttPassId]) {
                const storage = (altLodMesh as any)._instanceDataStorage.renderPasses[passId];
                expect(storage._packedInstances?.length ?? 0).toBe(0);
                expect(storage._packedValidatedArray).toBeNull();
                expect(storage._packedEpoch).toBe(0);
            }

            // Returning a non-Mesh AbstractMesh from customLODSelector must not throw or register on a non-Mesh target.
            class NonMeshAbstractTarget extends AbstractMesh {
                public get _positions() {
                    return null;
                }
                public get geometry() {
                    return null;
                }
                public copyVerticesData(): void {}
                public getVertexBuffer() {
                    return null;
                }
                public refreshBoundingInfo(): AbstractMesh {
                    return this;
                }
            }
            const inst2 = sourceMesh.createInstance("customLodInst2");
            inst2.position.set(5, 0, 0);
            const nonMeshTarget = new NonMeshAbstractTarget("customNonMeshTarget", scene);
            rtt.renderList = [inst2];
            camera.customRenderTargets.push(rtt);
            scene.customLODSelector = (mesh) => (mesh === inst2 ? nonMeshTarget : mesh);
            const activateResults: Array<{ passId: number; intermediate: boolean; lod: AbstractMesh | null; result: boolean }> = [];
            const origActivate = inst2._activate;
            vi.spyOn(inst2, "_activate").mockImplementation((renderId, intermediateRendering, lodMesh) => {
                const result = origActivate.call(inst2, renderId, intermediateRendering, lodMesh);
                activateResults.push({ passId: engine.currentRenderPassId, intermediate: intermediateRendering, lod: lodMesh ?? null, result });
                return result;
            });
            expect(() => scene.render()).not.toThrow();
            expect(activateResults).toEqual([
                { passId: camera.renderPassId, intermediate: false, lod: nonMeshTarget, result: false },
                { passId: rtt.renderPassId, intermediate: true, lod: nonMeshTarget, result: false },
            ]);
            expect(inst2._internalAbstractMeshDataInfo._actAsRegularMesh).toBe(false);

            nonMeshTarget.dispose();
            inst2.dispose();
            rtt.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("untracks alternate LOD meshes when cleared to zero instances or disposed without breaking multi-pass tracking", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("altTrackCam", new Vector3(0, 0, -3), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const sourceMesh = CreatePlane("altTrackSource", { size: 1 }, scene);
            sourceMesh.material = new StandardMaterial("altTrackSourceMat", scene);
            sourceMesh.isVisible = false;
            (sourceMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;

            const makeAltLod = (name: string) => {
                const m = CreatePlane(name, { size: 1 }, scene);
                m.material = new StandardMaterial(`${name}Mat`, scene);
                m.isVisible = false;
                (m as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;
                return m;
            };

            const isTracking = (inst: any, mesh: Mesh): boolean => inst._packedAlternateMesh === mesh || !!inst._packedAlternateMeshes?.has(mesh);

            // Case 1: Alternate LOD mesh has a frame with 0 visible instances (emptying _packedInstances), then is disposed.
            const alt1 = makeAltLod("altTrack1");
            const inst1 = sourceMesh.createInstance("altTrackInst1");
            let useAlt1 = true;
            scene.customLODSelector = (mesh) => (mesh === inst1 && useAlt1 ? alt1 : mesh);
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            scene.render();
            expect(isTracking(inst1, alt1)).toBe(true);

            // Frame with 0 visible instances on alt1 (alt1 renders self so _getInstancesRenderList clears packed state).
            useAlt1 = false;
            alt1.isVisible = true;
            scene.render();
            expect(isTracking(inst1, alt1)).toBe(false);
            alt1.dispose();
            expect(isTracking(inst1, alt1)).toBe(false);

            // Case 2 & 3: Direct disposal of an alternate LOD mesh untracks both currently packed instances (inst2b)
            // and instances that were packed on an earlier frame before switching back to sourceMesh (inst2a).
            const alt2 = makeAltLod("altTrack2");
            const inst2a = sourceMesh.createInstance("altTrackInst2a");
            const inst2b = sourceMesh.createInstance("altTrackInst2b");
            let inst2aOnAlt2 = true;
            scene.customLODSelector = (mesh) => {
                if (mesh === inst2b || (mesh === inst2a && inst2aOnAlt2)) {
                    return alt2;
                }
                return mesh;
            };
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            scene.render();
            expect(isTracking(inst2a, alt2)).toBe(true);
            expect(isTracking(inst2b, alt2)).toBe(true);

            // inst2a switches back to sourceMesh while inst2b stays packed on alt2.
            // inst2a must be unlinked immediately before alt2 is disposed, while inst2b stays tracked.
            inst2aOnAlt2 = false;
            scene.render();
            expect(isTracking(inst2a, alt2)).toBe(false);
            expect((alt2 as any)._instanceDataStorage._trackedAlternateInstances?.has(inst2a) ?? false).toBe(false);
            expect(isTracking(inst2b, alt2)).toBe(true);

            // Disposing alt2 must untrack alt2 from remaining tracked instance inst2b.
            scene.customLODSelector = null as any;
            alt2.dispose();
            expect(isTracking(inst2a, alt2)).toBe(false);
            expect(isTracking(inst2b, alt2)).toBe(false);

            // Case 4: Multi-pass (color + RTT) — releasing one render pass (disposing RTT) must NOT untrack alt3
            // while color pass still has inst3 packed on alt3, so a subsequent inst3.dispose() clears color pass.
            const alt3 = makeAltLod("altTrack3");
            const inst3 = sourceMesh.createInstance("altTrackInst3");
            const rtt = new RenderTargetTexture("altTrackRtt", 64, scene);
            rtt.activeCamera = camera;
            rtt.renderList = [inst3];
            camera.customRenderTargets.push(rtt);
            scene.customLODSelector = (mesh) => (mesh === inst3 ? alt3 : mesh);
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            scene.render();
            expect(isTracking(inst3, alt3)).toBe(true);
            expect((alt3 as any)._instanceDataStorage.renderPasses[camera.renderPassId]._packedInstances).toEqual([inst3]);
            expect((alt3 as any)._instanceDataStorage.renderPasses[rtt.renderPassId]._packedInstances).toEqual([inst3]);

            // Dispose RTT (calls alt3._releaseRenderPassId(rtt.renderPassId)). Color pass still holds inst3.
            camera.customRenderTargets.length = 0;
            rtt.dispose();
            expect(isTracking(inst3, alt3)).toBe(true);

            // Disposing inst3 must still clear alt3's color-pass packed cache.
            inst3.dispose();
            const colorStorage = (alt3 as any)._instanceDataStorage.renderPasses[camera.renderPassId];
            expect(colorStorage._packedInstances?.length ?? 0).toBe(0);
            expect(colorStorage._packedEpoch).toBe(0);

            inst1.dispose();
            inst2a.dispose();
            inst2b.dispose();
            alt3.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("computes billboard LOD instance transforms without clobbering a visible multi-submesh target's cached world matrix", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("bbTargetCam", new Vector3(0, 0, -10), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const sourceMesh = CreatePlane("bbTargetSource", { size: 1 }, scene);
            sourceMesh.material = new StandardMaterial("bbTargetSourceMat", scene);
            sourceMesh.isVisible = false;

            const targetMesh = CreatePlane("bbTargetVisible", { size: 1 }, scene);
            const multiMat = new MultiMaterial("bbTargetMultiMat", scene);
            multiMat.subMaterials.push(new StandardMaterial("bbSubMat0", scene), new StandardMaterial("bbSubMat1", scene));
            targetMesh.material = multiMat;
            targetMesh.subMeshes = [];
            const totalVertices = targetMesh.getTotalVertices();
            new SubMesh(0, 0, totalVertices, 0, 3, targetMesh);
            new SubMesh(1, 0, totalVertices, 3, 3, targetMesh);
            targetMesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
            targetMesh.position.set(-4, 2, 0);
            targetMesh.isVisible = true;

            const inst = sourceMesh.createInstance("bbTargetInst");
            inst.position.set(7, -3, 1);

            scene.customLODSelector = (mesh) => (mesh === inst ? targetMesh : mesh);
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            const packedBySubMesh: Array<{ subMeshId: number; slot0Tx: number; slot0Ty: number; slot1Tx: number; slot1Ty: number }> = [];
            const origUpdate = (targetMesh as any)._updateInstancedBuffers;
            vi.spyOn(targetMesh as any, "_updateInstancedBuffers").mockImplementation((...args: any[]) => {
                const subMesh = args[0] as SubMesh;
                const batch = args[1];
                origUpdate.apply(targetMesh, args);
                const data: Float32Array = batch.parent.instancesData;
                packedBySubMesh.push({
                    subMeshId: subMesh._id,
                    slot0Tx: data[12],
                    slot0Ty: data[13],
                    slot1Tx: data[16 + 12],
                    slot1Ty: data[16 + 13],
                });
            });

            scene.render();

            expect(packedBySubMesh).toHaveLength(2);
            for (const entry of packedBySubMesh) {
                expect(entry.slot0Tx).toBeCloseTo(-4);
                expect(entry.slot0Ty).toBeCloseTo(2);
                expect(entry.slot1Tx).toBeCloseTo(7);
                expect(entry.slot1Ty).toBeCloseTo(-3);
            }
            const targetWorldM = targetMesh.getWorldMatrix().m;
            expect(targetWorldM[12]).toBeCloseTo(-4);
            expect(targetWorldM[13]).toBeCloseTo(2);
            expect(targetWorldM[14]).toBeCloseTo(0);

            // An in-place position edit during onBeforeDrawPhaseObservable (same renderId, dirtying only the vector)
            // must be reflected in the billboard LOD's submitted transform without clobbering targetMesh.
            packedBySubMesh.length = 0;
            scene.onBeforeDrawPhaseObservable.addOnce(() => {
                inst.position.x = 12;
            });
            scene.render();
            expect(packedBySubMesh).toHaveLength(2);
            for (const entry of packedBySubMesh) {
                expect(entry.slot0Tx).toBeCloseTo(-4);
                expect(entry.slot0Ty).toBeCloseTo(2);
                expect(entry.slot1Tx).toBeCloseTo(12);
                expect(entry.slot1Ty).toBeCloseTo(-3);
            }
            expect(targetMesh.getWorldMatrix().m[12]).toBeCloseTo(-4);

            // Reentrant inst.getWorldMatrix() read inside onAfterWorldMatrixUpdateObservable with a billboard parent
            // (whose isSynchronized() always returns false) must not infinitely recurse.
            const bbParent = new TransformNode("bbParentNode", scene);
            bbParent.billboardMode = Mesh.BILLBOARDMODE_ALL;
            bbParent.position.set(1, 0, 0);
            inst.parent = bbParent;
            (inst as any)._currentLOD = targetMesh;
            let observerCalls = 0;
            const obs = inst.onAfterWorldMatrixUpdateObservable.add(() => {
                observerCalls++;
                if (observerCalls > 4) {
                    throw new Error("reentrant billboard refresh loop");
                }
                inst.getWorldMatrix();
            });
            expect(() => scene.render()).not.toThrow();
            expect(observerCalls).toBeLessThanOrEqual(2);
            inst.onAfterWorldMatrixUpdateObservable.remove(obs);
            inst.parent = null;
            bbParent.dispose();

            inst.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("preserves InstancedMesh.getWorldMatrix overrides on hardware and fallback draw paths", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("overrideCam", new Vector3(0, 0, -5), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const sourceMesh = CreatePlane("overrideSource", { size: 1 }, scene);
            sourceMesh.material = new StandardMaterial("overrideSourceMat", scene);
            sourceMesh.isVisible = true;

            class CustomWorldInstancedMesh extends InstancedMesh {
                public customWorldMatrix = Matrix.Translation(11, -6, 3);
                public callSuper = false;

                public override getWorldMatrix(): Matrix {
                    if (this.callSuper) {
                        super.getWorldMatrix();
                    }
                    return this.customWorldMatrix;
                }
            }

            const instDirect = new CustomWorldInstancedMesh("overrideDirect", sourceMesh);
            instDirect.position.set(1, 2, 3);
            const instWithSuper = new CustomWorldInstancedMesh("overrideSuper", sourceMesh);
            instWithSuper.position.set(2, 3, 4);
            instWithSuper.callSuper = true;
            instWithSuper.customWorldMatrix = Matrix.Translation(-9, 4, 2);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Hardware-instanced draw path: packed buffer must receive the overridden world matrices (slot 0 is sourceMesh).
            scene.render();
            const storage = (sourceMesh as any)._instanceDataStorage.dataStorageRenderPass;
            expect(storage.instancesData[16 + 12]).toBeCloseTo(11);
            expect(storage.instancesData[16 + 13]).toBeCloseTo(-6);
            expect(storage.instancesData[16 + 14]).toBeCloseTo(3);
            expect(storage.instancesData[32 + 12]).toBeCloseTo(-9);
            expect(storage.instancesData[32 + 13]).toBeCloseTo(4);
            expect(storage.instancesData[32 + 14]).toBeCloseTo(2);

            // Updating the custom matrix before freezing active meshes must be picked up on the frozen batch's first draw.
            instDirect.customWorldMatrix = Matrix.Translation(15, 0, 0);
            scene.freezeActiveMeshes();
            await vi.waitFor(() => expect((sourceMesh as any)._instanceDataStorage.isFrozen).toBe(true));
            scene.render();
            expect(storage._packedInFrozenMode).toBe(true);
            expect(storage.instancesData[16 + 12]).toBeCloseTo(15);
            scene.unfreezeActiveMeshes();

            // An override that uses super.getWorldMatrix() must resolve against the explicit draw mesh (sourceMesh)
            // rather than a stale billboard _currentLOD left behind by another camera.
            const sideCam = new FreeCamera("overrideSideCam", new Vector3(10, 0, 0), scene);
            sideCam.setTarget(Vector3.Zero());
            const billboardLod = CreatePlane("overrideBillboardLod", { size: 1 }, scene);
            billboardLod.material = sourceMesh.material;
            billboardLod.billboardMode = Mesh.BILLBOARDMODE_ALL;
            billboardLod.isVisible = false;
            const superSource = CreatePlane("overrideSuperSource", { size: 1 }, scene);
            superSource.material = sourceMesh.material;
            superSource.isVisible = false;

            class SuperUsingInstancedMesh extends InstancedMesh {
                private _offsetWorld = new Matrix();

                public override getWorldMatrix(): Matrix {
                    const base = super.getWorldMatrix();
                    this._offsetWorld.copyFrom(base);
                    this._offsetWorld.setTranslationFromFloats(base.m[12] + 10, base.m[13], base.m[14]);
                    return this._offsetWorld;
                }
            }

            const superInst = new SuperUsingInstancedMesh("overrideSuperLodInst", superSource);
            superInst.position.set(3, 0, 0);
            // Simulate a stale billboard _currentLOD cached by another camera while drawing on superSource.
            (superInst as any)._currentLOD = billboardLod;
            scene.activeCamera = sideCam;
            scene.customLODSelector = (mesh) => (mesh === superInst ? superSource : mesh);
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            scene.render();
            const superData: Float32Array = (superSource as any)._instanceDataStorage.dataStorageRenderPass.instancesData;
            // Non-billboard identity rotation from superSource + custom +10 X offset (tx = 13).
            expect(Math.abs(superData[0])).toBeGreaterThan(0.99);
            expect(Math.abs(superData[2])).toBeLessThan(0.01);
            expect(superData[12]).toBeCloseTo(13);

            scene.customLODSelector = null as any;
            scene.activeCamera = camera;
            superInst.dispose();
            superSource.dispose();
            billboardLod.dispose();
            sideCam.dispose();

            // Fallback (non-hardware-instanced) draw path must also submit the overridden matrices.
            engine.getCaps().instancedArrays = false;
            const fallbackSource = CreatePlane("overrideFallbackSource", { size: 1 }, scene);
            fallbackSource.material = new StandardMaterial("overrideFallbackMat", scene);
            fallbackSource.isVisible = false;
            const fallbackDirect = new CustomWorldInstancedMesh("overrideFallbackDirect", fallbackSource);
            fallbackDirect.position.set(1, 2, 3);
            fallbackDirect.customWorldMatrix = Matrix.Translation(15, 0, 0);
            const fallbackSuper = new CustomWorldInstancedMesh("overrideFallbackSuper", fallbackSource);
            fallbackSuper.position.set(2, 3, 4);
            fallbackSuper.callSuper = true;
            fallbackSuper.customWorldMatrix = Matrix.Translation(-9, 4, 2);
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            const boundTx: number[] = [];
            const origTransfer = fallbackSource.transferToEffect;
            vi.spyOn(fallbackSource, "transferToEffect").mockImplementation((world: Matrix) => {
                boundTx.push(world.m[12]);
                return origTransfer.call(fallbackSource, world);
            });
            scene.render();
            // First transferToEffect is bindForSubMesh(sourceMesh), followed by the two per-instance fallback draws.
            expect(boundTx.slice(-2)).toEqual([15, -9]);

            fallbackDirect.dispose();
            fallbackSuper.dispose();
            instDirect.dispose();
            instWithSuper.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps alternate-LOD packed-instance unlinking safe across nested scene repacks and throwing world-matrix getters", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene1 = new Scene(engine);
        const scene2 = new Scene(engine);
        try {
            const cam1 = new FreeCamera("nestedCam1", new Vector3(0, 0, -5), scene1);
            cam1.setTarget(Vector3.Zero());
            scene1.activeCamera = cam1;

            const cam2 = new FreeCamera("nestedCam2", new Vector3(0, 0, -5), scene2);
            cam2.setTarget(Vector3.Zero());
            scene2.activeCamera = cam2;

            const isTracking = (inst: any, mesh: Mesh): boolean => inst._packedAlternateMesh === mesh || !!inst._packedAlternateMeshes?.has(mesh);

            const makePair = (scene: Scene, prefix: string) => {
                const src = CreatePlane(`${prefix}Src`, { size: 1 }, scene);
                src.material = new StandardMaterial(`${prefix}SrcMat`, scene);
                src.isVisible = false;
                const alt = CreatePlane(`${prefix}Alt`, { size: 1 }, scene);
                alt.material = new StandardMaterial(`${prefix}AltMat`, scene);
                alt.isVisible = false;
                return { src, alt };
            };

            const { src: src1, alt: alt1 } = makePair(scene1, "outer");
            const { src: src2, alt: alt2 } = makePair(scene2, "inner");

            let triggerNestedRender = false;
            let throwOnGetWorld = false;
            class ReentrantInstancedMesh extends InstancedMesh {
                public override getWorldMatrix(): Matrix {
                    if (throwOnGetWorld) {
                        throw new Error("boom in getWorldMatrix");
                    }
                    if (triggerNestedRender) {
                        triggerNestedRender = false;
                        scene2.render();
                    }
                    return super.getWorldMatrix();
                }
            }

            const outerA = src1.createInstance("outerA");
            const outerB = new ReentrantInstancedMesh("outerB", src1);
            const innerA = src2.createInstance("innerA");
            const innerB = src2.createInstance("innerB");

            let outerAOnAlt = true;
            let innerAOnAlt = true;
            scene1.customLODSelector = (mesh) => (mesh === outerB || (mesh === outerA && outerAOnAlt) ? alt1 : mesh);
            scene2.customLODSelector = (mesh) => (mesh === innerB || (mesh === innerA && innerAOnAlt) ? alt2 : mesh);

            await vi.waitFor(() => expect(scene1.isReady() && scene2.isReady()).toBe(true));

            // Frame 1: warm both alternate LOD meshes with A and B.
            scene1.render();
            scene2.render();
            expect(isTracking(outerA, alt1)).toBe(true);
            expect(isTracking(outerB, alt1)).toBe(true);
            expect(isTracking(innerA, alt2)).toBe(true);
            expect(isTracking(innerB, alt2)).toBe(true);

            // Frame 2: drop A from both alternate LODs, and render scene2 from inside outerB.getWorldMatrix() during alt1's repack.
            outerAOnAlt = false;
            innerAOnAlt = false;
            triggerNestedRender = true;
            expect(() => scene1.render()).not.toThrow();
            expect(isTracking(outerA, alt1)).toBe(false);
            expect(isTracking(outerB, alt1)).toBe(true);
            expect(isTracking(innerA, alt2)).toBe(false);
            expect(isTracking(innerB, alt2)).toBe(true);

            // Frame 3: throwing getter during repack must leave packed state cleanly cleared and unlink outerB.
            throwOnGetWorld = true;
            expect(() => scene1.render()).toThrow("boom in getWorldMatrix");
            const alt1Storage = (alt1 as any)._instanceDataStorage.dataStorageRenderPass;
            expect(alt1Storage._packedInstances?.length ?? 0).toBe(0);
            expect(alt1Storage._packedEpoch).toBe(0);
            expect(alt1Storage._packedCommitted).toBe(false);
            expect(isTracking(outerB, alt1)).toBe(false);

            // Frame 4: the next draw must repack and restore alternate LOD tracking.
            throwOnGetWorld = false;
            scene1.render();
            expect(alt1Storage._packedInstances).toEqual([outerB]);
            expect(isTracking(outerB, alt1)).toBe(true);

            // Frame 5: throwing getter on a transparent RTT pass that never renders again must also clear _packedUnsortedInstances.
            const prevSortTransparent = Mesh.INSTANCEDMESH_SORT_TRANSPARENT;
            Mesh.INSTANCEDMESH_SORT_TRANSPARENT = true;
            try {
                (alt1.material as StandardMaterial).alpha = 0.5;
                (alt1 as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;
                const transparentRtt = new RenderTargetTexture("throwTransparentRtt", 64, scene1);
                transparentRtt.activeCamera = cam1;
                transparentRtt.renderList = [outerA, outerB];
                cam1.customRenderTargets.push(transparentRtt);
                outerAOnAlt = true;
                throwOnGetWorld = true;
                expect(() => scene1.render()).toThrow("boom in getWorldMatrix");
                cam1.customRenderTargets.length = 0;
                const rttStorage = (alt1 as any)._instanceDataStorage.renderPasses[transparentRtt.renderPassId];
                expect(rttStorage._packedUnsortedInstancesValid).toBe(false);
                expect(rttStorage._packedUnsortedInstances?.length ?? 0).toBe(0);
                transparentRtt.dispose();
            } finally {
                Mesh.INSTANCEDMESH_SORT_TRANSPARENT = prevSortTransparent;
            }

            outerA.dispose();
            outerB.dispose();
            innerA.dispose();
            innerB.dispose();
        } finally {
            vi.restoreAllMocks();
            scene1.dispose();
            scene2.dispose();
            engine.dispose();
        }
    });

    it("preserves infinite-distance billboard LOD scale when camera.getWorldMatrix recomputes a scaled parent node", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camParent = new TransformNode("scaledCamParent", scene);
            camParent.scaling.set(3, 3, 3);
            camParent.position.set(2, 0, 0);
            const camera = new FreeCamera("scaledParentCam", new Vector3(0, 0, -5), scene);
            camera.parent = camParent;
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const lodMesh = CreatePlane("infiniteBillboardLod", { size: 1 }, scene);
            lodMesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
            lodMesh.infiniteDistance = true;
            lodMesh.scaling.set(2, 2, 2);

            // Force camParent to be dirty so camera.getWorldMatrix() runs TransformNode.computeWorldMatrix()
            // and writes camParent's scale (3,3,3) into TransformNode._TmpScaling.
            camParent.position.x = 4;
            camParent.markAsDirty();
            camera.markAsDirty();

            const result = new Matrix();
            lodMesh._computeBillboardWorldMatrixWithParent(Matrix.Identity(), result, camera);

            // Second call with camParent already synced gives the uncontaminated reference matrix.
            const reference = new Matrix();
            lodMesh._computeBillboardWorldMatrixWithParent(Matrix.Identity(), reference, camera);
            const extractedScale = new Vector3();
            const referenceScale = new Vector3();
            result.decompose(extractedScale);
            reference.decompose(referenceScale);
            expect(extractedScale.x).toBeCloseTo(referenceScale.x);
            expect(extractedScale.y).toBeCloseTo(referenceScale.y);
            expect(extractedScale.z).toBeCloseTo(referenceScale.z);
            expect(result.equalsWithEpsilon(reference, 1e-5)).toBe(true);
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("restarts packing cleanly without sparse holes, preserves motion history and custom attributes, skips empty draws, and reuses pass scratch", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        scene.needsPreviousWorldMatrices = true;
        try {
            const camera = new FreeCamera("midDisposeCam", new Vector3(0, 0, -5), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const sourceMesh = CreatePlane("midDisposeSrc", { size: 1 }, scene);
            sourceMesh.material = new StandardMaterial("midDisposeSrcMat", scene);
            sourceMesh.isVisible = false;
            (sourceMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;
            sourceMesh.registerInstancedBuffer("color", 4);
            sourceMesh.instancedBuffers.color = new Color4(1, 1, 1, 1);

            const altMesh = CreatePlane("midDisposeAlt", { size: 1 }, scene);
            altMesh.material = new StandardMaterial("midDisposeAltMat", scene);
            altMesh.isVisible = false;
            (altMesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;
            altMesh.registerInstancedBuffer("color", 4);
            altMesh.instancedBuffers.color = new Color4(1, 1, 1, 1);

            const isTracking = (inst: any, mesh: Mesh): boolean => inst._packedAlternateMesh === mesh || !!inst._packedAlternateMeshes?.has(mesh);

            const instA = sourceMesh.createInstance("midDisposeA");
            instA.position.set(1, 0, 0);
            instA.instancedBuffers.color = new Color4(1, 0, 0, 1);

            const instB = sourceMesh.createInstance("midDisposeB");
            instB.position.set(2, 0, 0);
            instB.instancedBuffers.color = new Color4(0, 1, 0, 1);

            let onGetWorldC: (() => void) | null = null;
            class DisposingGetterInstancedMesh extends InstancedMesh {
                public override getWorldMatrix(): Matrix {
                    onGetWorldC?.();
                    return super.getWorldMatrix();
                }
            }

            const instC = new DisposingGetterInstancedMesh("midDisposeC", sourceMesh);
            instC.position.set(3, 0, 0);
            instC.instancedBuffers = { color: new Color4(0, 0, 1, 1) };

            const rtt = new RenderTargetTexture("midDisposeRtt", 64, scene);
            rtt.activeCamera = camera;
            rtt.renderList = [instA, instC];
            camera.customRenderTargets.push(rtt);

            scene.customLODSelector = (mesh) => (mesh === instA || mesh === instB || mesh === instC ? altMesh : mesh);
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1: warm both colorPass ([instA, instB, instC]) and rttPass ([instA, instC]).
            scene.render();
            const colorStorage = (altMesh as any)._instanceDataStorage.renderPasses[camera.renderPassId];
            expect(colorStorage._packedInstances).toEqual([instA, instB, instC]);

            // Warm unfrozen steady draw must reuse pass-owned _packedPreviousScratch without calling Array.prototype.slice.
            camera.customRenderTargets.length = 0;
            const sliceSpy = vi.spyOn(colorStorage._packedInstances, "slice");
            scene.render();
            expect(sliceSpy).toHaveBeenCalledTimes(0);
            expect(colorStorage._packedPreviousScratch).toBeInstanceOf(Array);
            expect(colorStorage._packedPreviousScratch.length).toBe(0);
            sliceSpy.mockRestore();

            // Frame 2: instA moves from x=1 -> x=1.5 (staying in frustum), while instC's getter disposes already-packed instB mid-loop.
            // Restart must produce dense [instA, instC], keep instA's previous x=1 (not 1.5), and align custom color attributes.
            instA.position.x = 1.5;
            onGetWorldC = () => {
                onGetWorldC = null;
                instB.dispose();
            };
            expect(() => scene.render()).not.toThrow();
            expect(colorStorage._packedInstances).toEqual([instA, instC]);
            expect(colorStorage.instancesData[12]).toBeCloseTo(1.5);
            expect(colorStorage.instancesData[16 + 12]).toBeCloseTo(3);
            expect(colorStorage.instancesPreviousData[12]).toBeCloseTo(1);
            expect(colorStorage.instancesPreviousData[16 + 12]).toBeCloseTo(3);
            const colorData: Float32Array = (altMesh as any)._userInstancedBuffersStorage.data["color"];
            // Slot 0 = instA (red), Slot 1 = instC (blue).
            expect(Array.from(colorData.slice(0, 4))).toEqual([1, 0, 0, 1]);
            expect(Array.from(colorData.slice(4, 8))).toEqual([0, 0, 1, 1]);
            expect(isTracking(instB, altMesh)).toBe(false);
            expect(isTracking(instA, altMesh)).toBe(true);
            expect(isTracking(instC, altMesh)).toBe(true);

            // Frame 3: retry exhaustion (getter keeps invalidating _packedEpoch) must skip drawing completely.
            let drawCount = 0;
            const origDraw = engine.drawElementsType;
            vi.spyOn(engine, "drawElementsType").mockImplementation((...args) => {
                drawCount++;
                return origDraw.apply(engine, args);
            });
            onGetWorldC = () => {
                colorStorage._packedEpoch = 0;
            };
            scene.render();
            expect(drawCount).toBe(0);
            expect(colorStorage._packedInstances?.length ?? 0).toBe(0);
            onGetWorldC = null;

            // Frame 4: when the last surviving instance is disposed mid-pack with renderSelf=false, draw must be skipped (0 draws).
            instA.dispose();
            drawCount = 0;
            onGetWorldC = () => {
                onGetWorldC = null;
                instC.dispose();
            };
            scene.render();
            expect(drawCount).toBe(0);
            expect(colorStorage._packedInstances?.length ?? 0).toBe(0);
            expect(isTracking(instC, altMesh)).toBe(false);

            rtt.dispose();
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("recreates grown world and previous-world GPU buffers on the next successful draw after a skipped pack", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        scene.needsPreviousWorldMatrices = true;
        try {
            const camera = new FreeCamera("growSkipCam", new Vector3(0, 0, -20), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const mesh = CreatePlane("growSkipMesh", { size: 1 }, scene);
            mesh.material = new StandardMaterial("growSkipMat", scene);
            mesh.alwaysSelectAsActiveMesh = true;

            const origCreateDynamic = engine.createDynamicVertexBuffer;
            vi.spyOn(engine, "createDynamicVertexBuffer").mockImplementation((data: any) => {
                const buf = origCreateDynamic.call(engine, data);
                buf.capacity = ArrayBuffer.isView(data) ? data.byteLength : typeof data === "number" ? data : data.length * 4;
                return buf;
            });

            const updateCalls: Array<{ capacity: number; byteLength: number }> = [];
            const origUpdateDynamic = engine.updateDynamicVertexBuffer;
            vi.spyOn(engine, "updateDynamicVertexBuffer").mockImplementation((vb, data: any, byteOffset?: number, byteLength?: number) => {
                const capacity = (vb as unknown as { capacity: number }).capacity;
                const writeBytes = byteLength ?? (ArrayBuffer.isView(data) ? data.byteLength : data.length * 4);
                updateCalls.push({ capacity, byteLength: writeBytes });
                if (writeBytes > capacity) {
                    throw new Error(`GPU write overflow: ${writeBytes} > ${capacity}`);
                }
                return origUpdateDynamic.call(engine, vb, data, byteOffset, byteLength);
            });

            let exhaustPack = false;
            class ExhaustableInstancedMesh extends InstancedMesh {
                public override getWorldMatrix(): Matrix {
                    if (exhaustPack) {
                        const ds = (mesh as any)._instanceDataStorage;
                        const st = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];
                        if (st) {
                            st._packedEpoch = 0;
                        }
                    }
                    return super.getWorldMatrix();
                }
            }

            const inst0 = new ExhaustableInstancedMesh("growSkip0", mesh);
            inst0.alwaysSelectAsActiveMesh = true;
            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1: initial draw creates 32-instance (2048 B) world and previous-world GPU buffers.
            scene.render();
            const ds = (mesh as any)._instanceDataStorage;
            const storage = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];
            const initialMainBuf = storage.instancesBuffer;
            const initialPrevBuf = storage.instancesPreviousBuffer;
            expect(initialMainBuf.getBuffer().capacity).toBe(32 * 16 * 4);
            expect(initialPrevBuf.getBuffer().capacity).toBe(32 * 16 * 4);

            // Add 35 more instances so total matricesCount (37) exceeds 32 and grows CPU instancesBufferSize to 64*64=4096 B.
            for (let i = 1; i <= 35; i++) {
                const extra = mesh.createInstance(`growSkip${i}`);
                extra.alwaysSelectAsActiveMesh = true;
            }

            // Frame 2: pack exhausts retries and returns early after CPU arrays grew to 4096 B.
            exhaustPack = true;
            scene.render();
            expect(storage.instancesBufferSize).toBe(64 * 16 * 4);
            expect(storage.instancesBuffer).toBe(initialMainBuf);
            expect(storage.instancesPreviousBuffer).toBe(initialPrevBuf);

            // Frame 3: next successful draw must recreate BOTH GPU buffers at 4096 B instead of writing into the old 2048 B VBOs.
            exhaustPack = false;
            updateCalls.length = 0;
            expect(() => scene.render()).not.toThrow();
            expect(storage.instancesBuffer).not.toBe(initialMainBuf);
            expect(storage.instancesPreviousBuffer).not.toBe(initialPrevBuf);
            expect(storage.instancesBuffer.getBuffer().capacity).toBe(64 * 16 * 4);
            expect(storage.instancesPreviousBuffer.getBuffer().capacity).toBe(64 * 16 * 4);
            for (const call of updateCalls) {
                expect(call.byteLength).toBeLessThanOrEqual(call.capacity);
            }
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("aborts submission safely when a custom instanced-buffer serializer disposes a later instance", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        scene.needsPreviousWorldMatrices = true;
        try {
            const camera = new FreeCamera("customAttrDisposeCam", new Vector3(0, 0, -5), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const mesh = CreatePlane("customAttrDisposeMesh", { size: 1 }, scene);
            mesh.material = new StandardMaterial("customAttrDisposeMat", scene);
            mesh.isVisible = false;
            mesh.registerInstancedBuffer("customTint", 4);
            mesh.instancedBuffers.customTint = new Color4(1, 1, 1, 1);

            const instA = mesh.createInstance("customAttrA");
            instA.position.set(-1, 0, 0);
            const instB = mesh.createInstance("customAttrB");
            instB.position.set(1, 0, 0);
            instB.instancedBuffers.customTint = new Color4(0, 1, 0, 1);

            let disposeBOnSerialize = false;
            instA.instancedBuffers.customTint = {
                toArray: (array: Float32Array, index: number) => {
                    array[index] = 1;
                    array[index + 1] = 0;
                    array[index + 2] = 0;
                    array[index + 3] = 1;
                    if (disposeBOnSerialize) {
                        disposeBOnSerialize = false;
                        instB.dispose();
                    }
                },
            };

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1: normal baseline draw succeeds with both instances.
            scene.render();
            expect(instA._previousWorldMatrix!.m[12]).toBeCloseTo(-1);

            // Frame 2: instA moves to -0.5, and its custom attribute serializer disposes instB mid-serialization.
            // Must not throw TypeError, must skip drawing the invalidated batch, and must not advance motion history.
            let drawCount = 0;
            const origDraw = engine.drawElementsType;
            vi.spyOn(engine, "drawElementsType").mockImplementation((...args) => {
                drawCount++;
                return origDraw.apply(engine, args);
            });
            instA.position.x = -0.5;
            disposeBOnSerialize = true;
            expect(() => scene.render()).not.toThrow();
            expect(instB.isDisposed()).toBe(true);
            expect(drawCount).toBe(0);
            expect(instA._previousWorldMatrix!.m[12]).toBeCloseTo(-1);

            // Frame 3: subsequent draw with surviving instA succeeds cleanly.
            drawCount = 0;
            scene.render();
            expect(drawCount).toBe(1);
            expect(instA._previousWorldMatrix!.m[12]).toBeCloseTo(-0.5);
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("commits motion history from sampled CPU matrices at full precision under floating origin and mid-pack source mutation", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        scene.needsPreviousWorldMatrices = true;
        vi.spyOn(scene, "floatingOriginOffset", "get").mockReturnValue(new Vector3(10_000_000, 0, 0));
        try {
            const camera = new FreeCamera("motionOriginCam", new Vector3(0, 0, -5), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const mesh = CreatePlane("motionOriginSrc", { size: 1 }, scene);
            mesh.material = new StandardMaterial("motionOriginMat", scene);
            mesh.alwaysSelectAsActiveMesh = true;
            mesh.position.set(10_000_000, 0, 0);

            // Instance A supplies a Float64 world matrix at X = 10,000,000.50000001:
            // subtracting origin 10,000,000 packs Float32 0.5, which if added back to 10,000,000 rounds to 10,000,000
            // instead of the original 10,000,001 from direct CPU precision.
            const float64Matrix = Matrix.Identity();
            (float64Matrix as unknown as { _m: Float64Array })._m = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10_000_000.50000001, 0, 0, 1]);
            class HighPrecisionInstancedMesh extends InstancedMesh {
                public override getWorldMatrix(): Matrix {
                    return float64Matrix;
                }
            }
            const instA = new HighPrecisionInstancedMesh("motionOriginA", mesh);
            instA.alwaysSelectAsActiveMesh = true;

            // Instance B mutates the source mesh's live world matrix after slot 0 has already been packed.
            let mutateSourceDuringPack = true;
            class MutatingSourceInstancedMesh extends InstancedMesh {
                public override getWorldMatrix(): Matrix {
                    if (mutateSourceDuringPack) {
                        mutateSourceDuringPack = false;
                        mesh.position.x = 10_000_050;
                        mesh.computeWorldMatrix(true);
                    }
                    return super.getWorldMatrix();
                }
            }
            const instB = new MutatingSourceInstancedMesh("motionOriginB", mesh);
            instB.alwaysSelectAsActiveMesh = true;
            instB.position.set(10_000_002, 0, 0);

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1: source packed at 10,000,000 (then mutated to 10,000,050 by instB); instA packed at 10,000,000.50000001.
            scene.render();
            const ds = (mesh as any)._instanceDataStorage;
            const storage = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];

            // Upload buffer holds relative Float32 positions: source=0, instA=0.5, instB=2.
            expect(storage.instancesData[12]).toBe(0);
            expect(storage.instancesData[16 + 12]).toBe(0.5);
            expect(storage.instancesData[32 + 12]).toBe(2);

            // Committed previous matrices must reflect the sampled CPU matrices, NOT the mutated live source or Float32-reconstructed tie.
            expect(ds.masterMeshPreviousWorldMatrix.m[12]).toBe(10_000_000);
            expect(instA._previousWorldMatrix!.m[12]).toBe(Math.fround(10_000_000.50000001));
            expect(instA._previousWorldMatrix!.m[12]).toBe(10_000_001);

            // Frame 2: previous-world upload carries the exact committed history (10,000,000 for source, 10,000,001 for instA).
            scene.render();
            expect(storage.instancesPreviousData[12]).toBe(10_000_000);
            expect(storage.instancesPreviousData[16 + 12]).toBe(10_000_001);
            expect(storage.instancesData[12]).toBe(50);
        } finally {
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps SnapshotRenderingHelper.updateMesh safe on empty batches before the first instanced draw and preserves packed-state cleanup", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        vi.spyOn(engine, "isWebGPU", "get").mockReturnValue(true);
        const scene = new Scene(engine);
        scene.needsPreviousWorldMatrices = true;
        try {
            const camera = new FreeCamera("snapEmptyCam", new Vector3(0, 0, -5), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const mesh = CreatePlane("snapEmptySrc", { size: 1 }, scene);
            mesh.material = new StandardMaterial("snapEmptyMat", scene);
            mesh.isVisible = false;

            const inst = mesh.createInstance("snapEmptyInst");
            inst.isVisible = false;

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            const helper = new SnapshotRenderingHelper(scene);
            let snapshotEnabled = true;
            vi.spyOn(engine, "snapshotRendering", "get").mockImplementation(() => snapshotEnabled);
            vi.spyOn(engine, "snapshotRenderingMode", "get").mockReturnValue(Constants.SNAPSHOTRENDERING_FAST);

            // Before any instanced draw, instancesData is unallocated and the current pass has no visible batch.
            const ds = (mesh as any)._instanceDataStorage;
            const storage = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];
            expect(storage?.instancesData).toBeUndefined();
            expect(() => helper.updateMesh(mesh)).not.toThrow();

            // After a visible instanced draw populates _packedInstances, a subsequent empty snapshot update must still clear packed state.
            snapshotEnabled = false;
            inst.isVisible = true;
            scene.render();
            const activeStorage = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];
            expect(activeStorage._packedInstances.length).toBe(1);

            inst.isVisible = false;
            scene.render();
            snapshotEnabled = true;
            expect(() => helper.updateMesh(mesh)).not.toThrow();
            expect(activeStorage._packedInstances.length).toBe(0);

            helper.dispose();
        } finally {
            scene.dispose();
            engine.dispose();
            vi.restoreAllMocks();
        }
    });

    it("invalidates vertex bindings when an earlier custom instanced attribute grows and a later attribute aborts via disposal", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        engine.getCaps().vertexArrayObject = true;
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("attrAbortVaoCam", new Vector3(0, 0, -20), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const mesh = CreatePlane("attrAbortVaoSrc", { size: 1 }, scene);
            mesh.material = new StandardMaterial("attrAbortVaoMat", scene);
            mesh.isVisible = false;
            mesh.registerInstancedBuffer("attrA", 4);
            mesh.registerInstancedBuffer("attrB", 4);
            mesh.instancedBuffers.attrA = new Color4(1, 0, 0, 1);
            mesh.instancedBuffers.attrB = new Color4(0, 1, 0, 1);

            const instances: InstancedMesh[] = [];
            for (let i = 0; i < 35; i++) {
                const inst = mesh.createInstance(`attrAbortInst${i}`);
                inst.alwaysSelectAsActiveMesh = true;
                inst.instancedBuffers.attrA = new Color4(1, 0, 0, 1);
                inst.instancedBuffers.attrB = new Color4(0, 1, 0, 1);
                instances.push(inst);
            }

            const releasedVaos: unknown[] = [];
            let nextVaoId = 1;
            const recordedVaoInputs: Array<{ id: number; attrAVbo: unknown }> = [];
            vi.spyOn(engine, "recordVertexArrayObject").mockImplementation((_vertexBuffers: any, _indexBuffer: any, _effect: any, overrideVertexBuffers?: any) => {
                const vao = { id: nextVaoId++ } as unknown as WebGLVertexArrayObject;
                recordedVaoInputs.push({ id: (vao as unknown as { id: number }).id, attrAVbo: overrideVertexBuffers?.attrA });
                return vao;
            });
            vi.spyOn(engine, "releaseVertexArrayObject").mockImplementation((vao: WebGLVertexArrayObject) => {
                releasedVaos.push(vao);
            });
            vi.spyOn(engine, "bindVertexArrayObject").mockImplementation(() => {});

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1: grow matrix buffers and attrB to 64 slots with 35 instances.
            scene.render();

            // Re-register attrA so it stays first in instancedBuffers order with a fresh 32-slot VBO while
            // matrix buffers and attrB already hold 64-slot capacity.
            mesh.registerInstancedBuffer("attrA", 4);
            mesh.instancedBuffers.attrA = new Color4(1, 0, 0, 1);
            for (const inst of instances) {
                inst.instancedBuffers.attrA = new Color4(1, 0, 0, 1);
            }

            // Frame 2: render with 10 visible instances to cache a VAO pointing at the 32-slot attrA VBO.
            for (let i = 10; i < instances.length; i++) {
                instances[i].isVisible = false;
            }
            scene.render();
            const userStorage = (mesh as any)._userInstancedBuffersStorage;
            const oldAttrAVbo = userStorage.vertexBuffers.attrA;
            expect(oldAttrAVbo).toBeTruthy();
            expect(Object.keys(userStorage.vertexArrayObjects).length).toBeGreaterThan(0);

            // Frame 3: unhide all 35 instances so attrA grows 32 -> 64 (replacing its VBO) while matrix buffers and
            // attrB keep their 64-slot VBOs; last instance disposes itself while serializing attrB.
            for (let i = 10; i < instances.length; i++) {
                instances[i].isVisible = true;
            }
            const lastInst = instances[instances.length - 1];
            let disposeSelfOnAttrB = true;
            lastInst.instancedBuffers.attrB = {
                toArray: (array: Float32Array, index: number) => {
                    array[index] = 0;
                    array[index + 1] = 1;
                    array[index + 2] = 0;
                    array[index + 3] = 1;
                    if (disposeSelfOnAttrB) {
                        disposeSelfOnAttrB = false;
                        lastInst.dispose();
                    }
                },
            };

            const invalidateVaoSpy = vi.spyOn(mesh, "_invalidateInstanceVertexArrayObject");
            const invalidateBindingsSpy = vi.spyOn(mesh, "_invalidateVertexBufferBindings");
            releasedVaos.length = 0;
            recordedVaoInputs.length = 0;

            expect(() => scene.render()).not.toThrow();
            expect(lastInst.isDisposed()).toBe(true);
            const grownAttrAVbo = userStorage.vertexBuffers.attrA;
            expect(grownAttrAVbo).toBeTruthy();
            expect(grownAttrAVbo).not.toBe(oldAttrAVbo);
            expect(invalidateVaoSpy).toHaveBeenCalledTimes(1);
            expect(invalidateBindingsSpy).toHaveBeenCalledTimes(1);
            expect(releasedVaos.length).toBeGreaterThan(0);
            expect(Object.keys(userStorage.vertexArrayObjects).length).toBe(0);

            // Frame 4: recovered draw with 34 surviving instances needs no buffer growth and must record a fresh VAO using the grown attrA VBO.
            scene.render();
            expect(userStorage.vertexBuffers.attrA).toBe(grownAttrAVbo);
            expect(recordedVaoInputs.length).toBeGreaterThan(0);
            expect(recordedVaoInputs[recordedVaoInputs.length - 1].attrAVbo).toBe(grownAttrAVbo);
        } finally {
            scene.dispose();
            engine.dispose();
            vi.restoreAllMocks();
        }
    });

    it("retries frozen motion-history commit after a one-shot custom attribute serializer throws", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        scene.needsPreviousWorldMatrices = true;
        try {
            const camera = new FreeCamera("frozenThrowCam", new Vector3(0, 0, -5), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const mesh = CreatePlane("frozenThrowSrc", { size: 1 }, scene);
            mesh.material = new StandardMaterial("frozenThrowMat", scene);
            mesh.alwaysSelectAsActiveMesh = true;
            mesh.position.set(0, 0, 0);
            mesh.registerInstancedBuffer("customData", 4);
            mesh.instancedBuffers.customData = new Color4(1, 1, 1, 1);

            const inst = mesh.createInstance("frozenThrowInst");
            inst.alwaysSelectAsActiveMesh = true;
            inst.position.set(1, 0, 0);

            let throwOnce = false;
            inst.instancedBuffers.customData = {
                toArray: (array: Float32Array, index: number) => {
                    if (throwOnce) {
                        throwOnce = false;
                        throw new Error("one-shot serializer failure");
                    }
                    array[index] = 1;
                    array[index + 1] = 0;
                    array[index + 2] = 0;
                    array[index + 3] = 1;
                },
            };

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            // Frame 1 (unfrozen): baseline draw commits source X = 0 and inst X = 1 into previous world matrices.
            scene.render();
            const ds = (mesh as any)._instanceDataStorage;
            expect(ds.masterMeshPreviousWorldMatrix.m[12]).toBeCloseTo(0);
            expect(inst._previousWorldMatrix!.m[12]).toBeCloseTo(1);

            // Move source to X = 2 and instance to X = 5, freeze active meshes, and trigger a one-shot serializer throw on the frozen pack.
            mesh.position.set(2, 0, 0);
            mesh.computeWorldMatrix(true);
            inst.position.set(5, 0, 0);
            inst.computeWorldMatrix(true);
            scene.freezeActiveMeshes();
            expect(ds.isFrozen).toBe(true);
            throwOnce = true;
            expect(() => scene.render()).toThrow("one-shot serializer failure");
            expect(ds.masterMeshPreviousWorldMatrix.m[12]).toBeCloseTo(0);
            expect(inst._previousWorldMatrix!.m[12]).toBeCloseTo(1);

            // Frame 2 (frozen retry): serializer succeeds and draws at source X = 2, inst X = 5; history must now commit both.
            expect(() => scene.render()).not.toThrow();
            expect(ds.masterMeshPreviousWorldMatrix.m[12]).toBeCloseTo(2);
            expect(inst._previousWorldMatrix!.m[12]).toBeCloseTo(5);

            // Frame 3 (unfrozen moving draw to source X = 4, inst X = 9): previous-world upload must carry X = 2 and X = 5 from the drawn frozen frame.
            scene.unfreezeActiveMeshes();
            mesh.position.set(4, 0, 0);
            inst.position.set(9, 0, 0);
            scene.render();
            const storage = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];
            expect(storage.instancesPreviousData[12]).toBeCloseTo(2);
            expect(storage.instancesPreviousData[16 + 12]).toBeCloseTo(5);
            expect(storage.instancesData[12]).toBeCloseTo(4);
            expect(storage.instancesData[16 + 12]).toBeCloseTo(9);
            expect(ds.masterMeshPreviousWorldMatrix.m[12]).toBeCloseTo(4);
            expect(inst._previousWorldMatrix!.m[12]).toBeCloseTo(9);
        } finally {
            scene.unfreezeActiveMeshes();
            vi.restoreAllMocks();
            scene.dispose();
            engine.dispose();
        }
    });

    it("repacks a frozen batch on the next draw when a custom attribute serializer mutates floatingOriginOffset in place", async () => {
        const engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        const scene = new Scene(engine);
        const mutableOrigin = new Vector3(100, 0, 0);
        vi.spyOn(scene, "floatingOriginOffset", "get").mockReturnValue(mutableOrigin);
        try {
            const camera = new FreeCamera("frozenOriginCam", new Vector3(0, 0, -5), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;

            const mesh = CreatePlane("frozenOriginSrc", { size: 1 }, scene);
            mesh.material = new StandardMaterial("frozenOriginMat", scene);
            mesh.alwaysSelectAsActiveMesh = true;
            mesh.position.set(110, 0, 0);
            mesh.registerInstancedBuffer("customData", 4);
            mesh.instancedBuffers.customData = new Color4(1, 1, 1, 1);

            const inst = mesh.createInstance("frozenOriginInst");
            inst.alwaysSelectAsActiveMesh = true;
            inst.position.set(125, 0, 0);

            let shiftOriginOnce = false;
            inst.instancedBuffers.customData = {
                toArray: (array: Float32Array, index: number) => {
                    array[index] = 1;
                    array[index + 1] = 0;
                    array[index + 2] = 0;
                    array[index + 3] = 1;
                    if (shiftOriginOnce) {
                        shiftOriginOnce = false;
                        mutableOrigin.set(105, 0, 0);
                    }
                },
            };

            await vi.waitFor(() => expect(scene.isReady()).toBe(true));

            const uploadedWorldX: Array<{ srcX: number; instX: number }> = [];
            const origUpdateDynamic = engine.updateDynamicVertexBuffer;
            const ds = (mesh as any)._instanceDataStorage;
            vi.spyOn(engine, "updateDynamicVertexBuffer").mockImplementation((vb, data: any, byteOffset?: number, byteLength?: number) => {
                const storage = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];
                if (storage?.instancesBuffer && vb === storage.instancesBuffer.getBuffer()) {
                    uploadedWorldX.push({ srcX: data[12], instX: data[16 + 12] });
                }
                return origUpdateDynamic.call(engine, vb, data, byteOffset, byteLength);
            });

            // Freeze before Frame 1 so Frame 1 packs against origin 100 and mutates the live origin vector to 105 inside the serializer.
            scene.freezeActiveMeshes();
            expect(ds.isFrozen).toBe(true);
            shiftOriginOnce = true;
            scene.render();
            const storage = ds.useMonoDataStorageRenderPass ? ds.dataStorageRenderPass : ds.renderPasses[engine.currentRenderPassId];
            expect(storage.instancesData[12]).toBeCloseTo(10);
            expect(storage.instancesData[16 + 12]).toBeCloseTo(25);
            expect(storage._packedFloatingOriginX).toBe(100);

            // Frame 2 (frozen): must detect origin changed (100 -> 105), repack, and upload matrices rebased to origin 105.
            uploadedWorldX.length = 0;
            scene.render();
            expect(uploadedWorldX).toEqual([{ srcX: 5, instX: 20 }]);
            expect(storage.instancesData[12]).toBeCloseTo(5);
            expect(storage.instancesData[16 + 12]).toBeCloseTo(20);
            expect(storage._packedFloatingOriginX).toBe(105);

            // Frame 3 (frozen, steady state): origin matches 105, so no matrix upload occurs.
            uploadedWorldX.length = 0;
            scene.render();
            expect(uploadedWorldX).toEqual([]);
        } finally {
            scene.unfreezeActiveMeshes();
            scene.dispose();
            engine.dispose();
            vi.restoreAllMocks();
        }
    });
});

function IsBalanced(expression: string): boolean {
    let depth = 0;
    for (const c of expression) {
        depth += c === "(" ? 1 : c === ")" ? -1 : 0;
        if (depth < 0) {
            return false;
        }
    }
    return depth === 0;
}

function HasTopLevelComma(expression: string): boolean {
    let depth = 0;
    for (const c of expression) {
        depth += c === "(" ? 1 : c === ")" ? -1 : 0;
        if (c === "," && depth === 0) {
            return true;
        }
    }
    return false;
}
