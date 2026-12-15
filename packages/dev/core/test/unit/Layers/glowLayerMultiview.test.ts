import { describe, expect, it, vi } from "vitest";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { WebGL2ShaderProcessor } from "core/Engines/WebGL/webGL2ShaderProcessors";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Color3 } from "core/Maths/math.color";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import "core/Engines/Extensions/engine.multiview";
import "core/Layers/effectLayerSceneComponent";
import "core/Materials/standardMaterial";

function createMultiviewRig(scene: Scene, width = 64, height = 64, freezeProjection = true) {
    const parent = new FreeCamera("rigParent", Vector3.Zero(), scene);
    parent.cameraRigMode = Camera.RIG_MODE_CUSTOM;
    const leftCam = new TargetCamera("left", new Vector3(-0.5, 0, 0), scene);
    const rightCam = new TargetCamera("right", new Vector3(0.5, 0, 0), scene);
    leftCam.isRigCamera = true;
    leftCam.rigParent = parent;
    rightCam.isRigCamera = true;
    rightCam.rigParent = parent;
    if (freezeProjection) {
        const proj = Matrix.PerspectiveFovLH(Math.PI / 2, width / height, 0.1, 100);
        parent.freezeProjectionMatrix(proj.clone());
        leftCam.freezeProjectionMatrix(proj.clone());
        rightCam.freezeProjectionMatrix(proj.clone());
    }
    parent._rigCameras.push(leftCam, rightCam);
    const output = new MultiviewRenderTarget(scene, { width, height });
    parent.outputRenderTarget = output;
    parent._renderingMultiview = true;
    return { parent, leftCam, rightCam, output };
}

describe("GlowLayer multiview support", () => {
    it("emits exact #define MULTIVIEW processed by WebGL2ShaderProcessor and cleans up right-eye blur targets", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        try {
            const { parent, leftCam, rightCam } = createMultiviewRig(scene);
            scene.activeCamera = parent;

            const layer = new GlowLayer("glow", scene);
            const renderedCameras: Array<unknown> = [];
            vi.spyOn(layer.mainTexture, "render").mockImplementation(() => {
                renderedCameras.push(layer.mainTexture.activeCamera);
            });

            layer._renderMultiviewMainTexture(parent);

            expect(renderedCameras).toEqual([leftCam, rightCam]);
            expect(layer.mainTexture.activeCamera).toBeNull();
            expect(scene.getTextureByName("GlowLayerBlurRTT_R")).not.toBeNull();
            expect(scene.getTextureByName("GlowLayerBlurRTT2_R")).not.toBeNull();

            const createEffectSpy = vi.spyOn(engine, "createEffect");
            (layer as any)._thinEffectLayer._internalIsLayerReady();

            const mvCall = createEffectSpy.mock.calls.find((call) => call[0] === "glowMapMerge");
            expect(mvCall).toBeDefined();
            expect(mvCall![3]).toEqual(["textureSampler", "textureSampler2", "textureSamplerR", "textureSampler2R"]);
            const definesLines = String(mvCall![4]).split("\n");
            expect(definesLines).toContain("#define MULTIVIEW");

            // Verify WebGL2ShaderProcessor recognizes the exact define without trailing spaces.
            const gl2Processor = new WebGL2ShaderProcessor();
            const processedVertex = gl2Processor.postProcessor("void main() {}", definesLines, false);
            expect(processedVertex).toContain("#extension GL_OVR_multiview2 : require");
            expect(processedVertex).toContain("layout (num_views = 2) in;");

            // Switching back to a mono camera uses the single-view merge effect.
            createEffectSpy.mockClear();
            parent.outputRenderTarget = null;
            (layer as any)._thinEffectLayer._internalIsLayerReady();

            const monoCall = createEffectSpy.mock.calls.find((call) => call[0] === "glowMapMerge");
            expect(monoCall).toBeDefined();
            expect(monoCall![3]).toEqual(["textureSampler", "textureSampler2"]);
            expect(String(monoCall![4]).split("\n")).not.toContain("#define MULTIVIEW");

            layer.dispose();
            expect(scene.getTextureByName("GlowLayerBlurRTT_R")).toBeNull();
            expect(scene.getTextureByName("GlowLayerBlurRTT2_R")).toBeNull();
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("does not activate HighlightLayer (capture, stencil, or compose) for a multiview rig parent", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        try {
            const { parent } = createMultiviewRig(scene);
            scene.activeCamera = parent;

            const box = MeshBuilder.CreateBox("box", {}, scene);
            const hlAttached = new HighlightLayer("hlAttached", scene, { camera: parent });
            hlAttached.addMesh(box, Color3.Red());
            const hlDefault = new HighlightLayer("hlDefault", scene);
            hlDefault.addMesh(box, Color3.Green());

            // HighlightLayer skipped in multiview must NOT block scene readiness (whenReadyAsync / isReady).
            await expect(scene.whenReadyAsync()).resolves.toBeUndefined();
            expect(scene.isReady()).toBe(true);

            const hlAttachedRenderSpy = vi.spyOn(hlAttached, "render");
            const hlDefaultRenderSpy = vi.spyOn(hlDefault, "render");
            const hlAttachedMainSpy = vi.spyOn(hlAttached.mainTexture, "render");
            const hlDefaultMainSpy = vi.spyOn(hlDefault.mainTexture, "render");
            const setStencilSpy = vi.spyOn(engine, "setStencilBuffer");

            scene.render();

            expect(hlAttachedMainSpy).not.toHaveBeenCalled();
            expect(hlDefaultMainSpy).not.toHaveBeenCalled();
            expect(hlAttachedRenderSpy).not.toHaveBeenCalled();
            expect(hlDefaultRenderSpy).not.toHaveBeenCalled();
            expect(setStencilSpy).not.toHaveBeenCalledWith(true);

            // Adding a GlowLayer in the same scene still captures and composes GlowLayer without enabling HighlightLayer.
            const glow = new GlowLayer("glow", scene, { camera: parent });
            const glowRenderSpy = vi.spyOn(glow, "render");
            setStencilSpy.mockClear();

            scene.render();

            expect(glowRenderSpy).toHaveBeenCalledTimes(1);
            expect(hlAttachedRenderSpy).not.toHaveBeenCalled();
            expect(hlDefaultRenderSpy).not.toHaveBeenCalled();
            expect(setStencilSpy).not.toHaveBeenCalledWith(true);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("refreshes throttled or render-once glow textures on camera/mode changes and never binds a single-view program on multiview", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        try {
            const desktopCam = new FreeCamera("desktop", new Vector3(0, 0, -5), scene);
            const { parent: xrRig, output } = createMultiviewRig(scene);
            const layer = new GlowLayer("glow", scene);
            layer.mainTexture.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;

            // Composing into a multiview target before multiview capture never falls back to a single-view shader.
            scene.activeCamera = xrRig;
            engine.bindMultiviewFramebuffer(output.renderTarget!);
            const enableEffectSpy = vi.spyOn(engine, "enableEffect");
            expect((layer as any)._thinEffectLayer.compose()).toBe(false);
            expect(enableEffectSpy).not.toHaveBeenCalled();
            engine.unBindFramebuffer(output.renderTarget!);

            // Capture once on desktop camera (mono).
            scene.activeCamera = desktopCam;
            const mvCaptureSpy = vi.spyOn(layer, "_renderMultiviewMainTexture");
            const mainRenderSpy = vi.spyOn(layer.mainTexture, "render");
            scene.render();
            expect(mainRenderSpy).toHaveBeenCalledTimes(1);
            expect(mvCaptureSpy).not.toHaveBeenCalled();

            // Subsequent desktop frame respects REFRESHRATE_RENDER_ONCE.
            scene.render();
            expect(mainRenderSpy).toHaveBeenCalledTimes(1);

            // Transitioning to XR multiview must refresh BOTH eyes even though refreshRate === 0.
            scene.activeCamera = xrRig;
            scene.render();
            expect(mvCaptureSpy).toHaveBeenCalledTimes(1);
            expect(mainRenderSpy).toHaveBeenCalledTimes(3); // +2 eye captures

            // Staying on XR multiview reuses cached stereo textures.
            scene.render();
            expect(mvCaptureSpy).toHaveBeenCalledTimes(1);

            // Alternating with a throttled mono camera invalidates stereo readiness and recaptures when returning to XR.
            layer.mainTexture.refreshRate = 4;
            scene.activeCamera = desktopCam;
            scene.render();
            expect((layer as any)._thinEffectLayer._multiviewTexturesAvailable).toBe(false);

            scene.activeCamera = xrRig;
            scene.render();
            expect(mvCaptureSpy).toHaveBeenCalledTimes(2);
            expect((layer as any)._thinEffectLayer._multiviewTexturesAvailable).toBe(true);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("preserves established eye projections across unbinds and defaults cameraForLOD to the rig parent", async () => {
        // Canvas is 2:1 (160x80), while the multiview target is 1:1 (64x64) with unfrozen eye projections.
        const engine = new NullEngine({ renderWidth: 160, renderHeight: 80, enableMultiview: true });
        const scene = new Scene(engine);
        try {
            const { parent, leftCam, rightCam, output } = createMultiviewRig(scene, 64, 64, false);
            scene.activeCamera = parent;

            // Bind the 1:1 multiview target and establish both eye projections for the scene pass.
            engine.bindMultiviewFramebuffer(output.renderTarget!);
            const expectedLeftProj = leftCam.getProjectionMatrix(true).clone();
            const expectedRightProj = rightCam.getProjectionMatrix(true).clone();
            // Sanity check: canvas aspect (2.0) differs from target aspect (1.0), so m[0] differs significantly.
            expect(expectedLeftProj.m[0]).toBeCloseTo(expectedRightProj.m[0], 5);

            const layer = new GlowLayer("glow", scene);
            const seenProjections: number[] = [];
            const seenLodCameras: Array<unknown> = [];
            layer.mainTexture.onBeforeRenderObservable.add(() => {
                seenProjections.push(scene.getProjectionMatrix().m[0]);
                seenLodCameras.push(layer.mainTexture.cameraForLOD);
            });

            layer._renderMultiviewMainTexture(parent);

            // Both eye captures must keep the 1:1 target projection (not recomputed against the 2:1 canvas after eye 0 unbinds).
            expect(seenProjections.length).toBe(2);
            expect(seenProjections[0]).toBeCloseTo(expectedLeftProj.m[0], 5);
            expect(seenProjections[1]).toBeCloseTo(expectedRightProj.m[0], 5);
            // Default cameraForLOD is the rig parent during capture, restored afterwards.
            expect(seenLodCameras).toEqual([parent, parent]);
            expect(layer.mainTexture.cameraForLOD).toBeUndefined();

            // Explicit application cameraForLOD override is preserved.
            const customLodCam = new FreeCamera("customLod", Vector3.Zero(), scene);
            layer.mainTexture.cameraForLOD = customLodCam;
            seenLodCameras.length = 0;
            engine.bindMultiviewFramebuffer(output.renderTarget!);
            layer._renderMultiviewMainTexture(parent);
            expect(seenLodCameras).toEqual([customLodCam, customLodCam]);
            expect(layer.mainTexture.cameraForLOD).toBe(customLodCam);

            // Second GlowLayer running after the default framebuffer was rebound (e.g. by an earlier RTT or GlowLayer)
            // must still snapshot the 1:1 multiview target projection rather than the 2:1 canvas aspect.
            engine.unBindFramebuffer(output.renderTarget!);
            expect(engine._currentRenderTarget).toBeNull();
            const secondLayer = new GlowLayer("glow2", scene);
            const secondLayerProjections: number[] = [];
            secondLayer.mainTexture.onBeforeRenderObservable.add(() => {
                secondLayerProjections.push(scene.getProjectionMatrix().m[0]);
            });
            const addObserverSpy = vi.spyOn((secondLayer as any)._thinEffectLayer.objectRenderer.onInitRenderingObservable, "add");
            const removeObserverSpy = vi.spyOn((secondLayer as any)._thinEffectLayer.objectRenderer.onInitRenderingObservable, "remove");

            secondLayer._renderMultiviewMainTexture(parent);
            secondLayer._renderMultiviewMainTexture(parent);

            expect(secondLayerProjections.length).toBe(4);
            for (const m0 of secondLayerProjections) {
                expect(m0).toBeCloseTo(expectedLeftProj.m[0], 5);
            }
            // Persistent observer is registered once across multiple stereo captures and removed only on dispose().
            expect(addObserverSpy).toHaveBeenCalledTimes(1);
            expect(removeObserverSpy).not.toHaveBeenCalled();

            secondLayer.dispose();
            expect(removeObserverSpy).toHaveBeenCalledTimes(1);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });
});
