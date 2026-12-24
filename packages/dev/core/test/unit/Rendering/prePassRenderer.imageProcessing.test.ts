import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { Material } from "core/Materials/material";
import { type MaterialDefines } from "core/Materials/materialDefines";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { MirrorTexture } from "core/Materials/Textures/mirrorTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { ImageProcessingPostProcess } from "core/PostProcesses/imageProcessingPostProcess";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { ReflectionProbe } from "core/Probes/reflectionProbe";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "core/Rendering/prePassRendererSceneComponent";
import "core/Engines/Extensions/engine.multiRender";
import "core/Shaders/pass.fragment";
import "core/Shaders/imageProcessing.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/default.fragment";

// The prepass sets imageProcessingConfiguration.applyByPostProcess for the pass it sets up, through the setter, which marks all the materials
// as dirty. A render target drawn without image processing (disableImageProcessing) has its object renderer force the setting for its own
// pass, without the setter (the materials keep their defines per render pass), and restore it after the pass. The prepass must neither take
// that forced setting for the setting of the scene, nor change the setting during that pass.
describe("PrePassRenderer and render targets drawn without image processing", () => {
    let engine: NullEngine;
    let scene: Scene;
    let box: Mesh;
    let notifications: number;
    let materialsMarkedDirty: number;
    let cameraReadsDepth: PassPostProcess;

    beforeEach(() => {
        engine = new NullEngine();
        // multiple render targets, which the prepass needs (WebGL2)
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().maxDrawBuffers = 8;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from({ length: options.textureCount! + (options.generateDepthTexture ? 1 : 0) }, () => {
                    const texture = new InternalTexture(engine, InternalTextureSource.MultiRenderTarget);
                    texture.width = target.width;
                    texture.height = target.height;
                    return texture;
                })
            );
            return target;
        });
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation((target, isCube, onBeforeUnbind) => engine.unBindFramebuffer(target, isCube, onBeforeUnbind));
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});

        scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        camera.setTarget(Vector3.Zero());
        scene.activeCamera = camera;
        // a post-process reading the depth of the prepass, as SSAO2 does: the scene draws through the prepass
        cameraReadsDepth = createReadsDepth();
        camera.attachPostProcess(cameraReadsDepth);
        box = CreateBox("box", { size: 1 }, scene);
        box.material = new StandardMaterial("material", scene);
        scene.enablePrePassRenderer();

        notifications = 0;
        materialsMarkedDirty = 0;
        scene.imageProcessingConfiguration.onUpdateParameters.add(() => notifications++);
        // (protected)
        const materialPrototype = Material.prototype as unknown as { _markAllSubMeshesAsImageProcessingDirty: () => void };
        const markDirty = materialPrototype._markAllSubMeshesAsImageProcessingDirty;
        vi.spyOn(materialPrototype, "_markAllSubMeshesAsImageProcessingDirty").mockImplementation(function (this: Material) {
            materialsMarkedDirty++;
            markDirty.call(this);
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    function createReadsDepth() {
        const postProcess = new PassPostProcess("readsDepth", 1, null, undefined, engine);
        postProcess._prePassEffectConfiguration = { name: "readsDepth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
        return postProcess;
    }

    const render = (frames: number) => {
        for (let i = 0; i < frames; i++) {
            scene.render();
        }
    };

    const createTarget = (useCameraPostProcesses: boolean) => {
        const target = new RenderTargetTexture("withoutImageProcessing", 64, scene);
        target.renderList = [box];
        target.useCameraPostProcesses = useCameraPostProcesses;
        target.disableImageProcessing = true;
        scene.customRenderTargets.push(target);
        return target;
    };

    // the defines the box was last drawn with in a render pass
    const definesOf = (renderPassId: number) => box.subMeshes[0]._getDrawWrapper(renderPassId)?.defines as Record<string, unknown> & MaterialDefines;

    it("draws a render target created once the prepass is enabled without image processing, without marking the materials as dirty", () => {
        render(2);
        expect(scene.prePassRenderer!.enabled).toBe(true);
        expect(definesOf(scene._getCameraRenderPassId(scene.activeCamera!)).IMAGEPROCESSINGPOSTPROCESS).toBe(false);
        // (setting disableImageProcessing marks the materials as dirty)
        const target = createTarget(false);
        notifications = 0;
        materialsMarkedDirty = 0;

        // Its first render creates its prepass target, which updates the prepass during that render.
        render(5);

        expect(target._prePassRenderTarget).toBeTruthy();
        expect(definesOf(target.renderPassIds[0]).IMAGEPROCESSINGPOSTPROCESS).toBe(true);
        expect(definesOf(scene._getCameraRenderPassId(scene.activeCamera!)).IMAGEPROCESSINGPOSTPROCESS).toBe(false);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
        expect(notifications).toBe(0);
        expect(materialsMarkedDirty).toBe(0);
    });

    // A render target drawing the camera post-processes, which read its prepass, sets up a pass of the prepass, which sets the setting for that
    // pass: the setting of the scene, which its object renderer restores after the pass.
    it("does not change the setting in each frame for a render target drawn through its prepass without image processing", () => {
        const target = createTarget(true);
        render(2);
        expect(target._prePassRenderTarget?.enabled).toBe(true);
        notifications = 0;
        materialsMarkedDirty = 0;

        render(5);

        expect(definesOf(target.renderPassIds[0]).IMAGEPROCESSINGPOSTPROCESS).toBe(true);
        expect(definesOf(scene._getCameraRenderPassId(scene.activeCamera!)).IMAGEPROCESSINGPOSTPROCESS).toBe(false);
        expect(notifications).toBe(0);
        expect(materialsMarkedDirty).toBe(0);
    });

    it("applies image processing by post-process after an update that requires it during the render of a target drawn without image processing", () => {
        // Only the target draws through the prepass, with image processing among its post-processes.
        scene.activeCamera!.detachPostProcess(cameraReadsDepth);
        render(2);
        expect(scene.prePassRenderer!.enabled).toBe(false);
        const target = createTarget(false);
        target.addPostProcess(createReadsDepth());
        target.addPostProcess(new ImageProcessingPostProcess("targetImageProcessing", 1, null, undefined, engine));
        notifications = 0;

        render(1);

        // Its first render creates its prepass target, which updates the prepass: the update applies image processing by post-process, which
        // the setting of the scene differs from, so the observers are notified as on master.
        expect(scene.prePassRenderer!.enabled).toBe(true);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        expect(notifications).toBeGreaterThan(0);
        expect(definesOf(target.renderPassIds[0]).IMAGEPROCESSINGPOSTPROCESS).toBe(true);
    });

    it("builds the image processing post-process of a new target drawn without image processing when the camera applies image processing by post-process", () => {
        new ImageProcessingPostProcess("cameraImageProcessing", 1, scene.activeCamera);
        scene.imageProcessingConfiguration.exposure = 2;
        render(2);
        const target = createTarget(false);
        target.addPostProcess(createReadsDepth());
        const imageProcessing = new ImageProcessingPostProcess("targetImageProcessing", 1, null, undefined, engine);
        target.addPostProcess(imageProcessing);

        render(1);

        expect(imageProcessing.getEffect()?.defines).toContain("#define EXPOSURE");
    });

    it("draws a render target that an effect renders while a target drawn without image processing creates its prepass target with the scene's setting", () => {
        render(2);
        const helper = new RenderTargetTexture("helper", 32, scene);
        helper.renderList = [box];
        // An effect whose post-process is created once the prepass is configured, drawing a render target of its own meanwhile
        let helperDrawnDuringTarget = false;
        const postProcess = createReadsDepth();
        postProcess._prePassEffectConfiguration = {
            name: "drawsHelper",
            texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE],
            enabled: true,
            createPostProcess: () => {
                helperDrawnDuringTarget = target._applyByPostProcessOutsidePass !== null;
                helper.render();
                return createReadsDepth();
            },
        };
        const target = createTarget(false);
        target.addPostProcess(postProcess);

        render(2);

        // (the target's own pass is then drawn with the setting the helper's update set, as on master)
        expect(helperDrawnDuringTarget).toBe(true);
        expect(definesOf(helper.renderPassIds[0]).IMAGEPROCESSINGPOSTPROCESS).toBe(false);
        expect(target._prePassRenderTarget).toBeTruthy();
        helper.dispose();
    });

    // The object renderer of a texture drawn without image processing forces the setting for its pass, and restores the setting of the scene
    // after it: what reads the setting outside the pass, or caches it when notified, sees the setting of the scene.
    it("leaves a mirror's gamma space as the scene's setting after a render target created once the prepass is enabled", () => {
        const mirror = new MirrorTexture("mirror", 64, scene);
        mirror.renderList = [];
        render(2);
        expect(mirror.gammaSpace).toBe(true);
        createTarget(false);

        render(3);

        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
        expect(mirror.gammaSpace).toBe(true);
        mirror.dispose();
    });

    it("leaves the scene's setting unchanged when the readiness of a reflection probe drawn without image processing is checked", () => {
        const probe = new ReflectionProbe("probe", 16, scene);
        probe.renderList!.push(box);
        probe.cubeTexture.disableImageProcessing = true;
        render(2);
        notifications = 0;

        probe.cubeTexture.isReadyForRendering();
        render(2);

        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
        expect(notifications).toBe(0);
        probe.dispose();
    });

    it("restores the scene's setting when disableImageProcessing is turned off during the render of the target", () => {
        const target = createTarget(false);
        render(2);
        target.onAfterUnbindObservable.addOnce(() => {
            target.disableImageProcessing = false;
        });
        let afterTargets: boolean | undefined;
        scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
            afterTargets = scene.imageProcessingConfiguration.applyByPostProcess;
        });

        render(1);

        expect(afterTargets).toBe(false);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
    });

    it("recovers the scene's setting and the target's defines after a render of the target that threw", () => {
        const target = createTarget(false);
        render(2);
        target.onBeforeBindObservable.addOnce(() => {
            throw new Error("aborted render");
        });
        expect(() => scene.render()).toThrow("aborted render");

        render(2);
        notifications = 0;
        materialsMarkedDirty = 0;
        render(3);

        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
        expect(target._applyByPostProcessOutsidePass).toBeNull();
        expect(definesOf(target.renderPassIds[0]).IMAGEPROCESSINGPOSTPROCESS).toBe(true);
        expect(definesOf(scene._getCameraRenderPassId(scene.activeCamera!)).IMAGEPROCESSINGPOSTPROCESS).toBe(false);
        expect(notifications).toBe(0);
        expect(materialsMarkedDirty).toBe(0);
    });
});
