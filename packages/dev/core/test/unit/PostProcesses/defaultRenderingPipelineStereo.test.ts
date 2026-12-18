import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { DefaultRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CreateOffAxisStereoCamera, OffAxisProjection } from "./helpers/stereoCameras";

import "core/Shaders/depth.vertex";
import "core/Shaders/depth.fragment";
import "core/Shaders/kernelBlur.vertex";
import "core/Shaders/kernelBlur.fragment";

function depthMapOf(scene: Scene, camera: Camera): RenderTargetTexture | undefined {
    return scene._depthRenderer?.[camera.uniqueId]?.getDepthMap();
}

function dofDepthTexture(pipeline: DefaultRenderingPipeline): RenderTargetTexture {
    return (pipeline.depthOfField as unknown as { _circleOfConfusion: { _depthTexture: RenderTargetTexture } })._circleOfConfusion._depthTexture;
}

describe("DefaultRenderingPipeline depth of field", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // the depth texture the depth of field reads while each camera renders (its post-processes run after its render targets)
    function recordDepthTextures(pipeline: DefaultRenderingPipeline): Map<Camera, RenderTargetTexture> {
        const used = new Map<Camera, RenderTargetTexture>();
        scene.onAfterRenderTargetsRenderObservable.add(() => {
            used.set(scene.activeCamera!, dofDepthTexture(pipeline));
        });
        return used;
    }

    it("keeps the depth renderer of a single camera without eyes as before", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        const pipeline = new DefaultRenderingPipeline("pipeline", false, scene, [camera]);
        pipeline.depthOfFieldEnabled = true;
        const used = recordDepthTextures(pipeline);

        scene.render();

        const depthRenderer = scene._depthRenderer[camera.uniqueId];
        expect(Object.keys(scene._depthRenderer)).toEqual([`${camera.uniqueId}`]);
        expect(depthRenderer.useOnlyInActiveCamera).toBe(false);
        expect(dofDepthTexture(pipeline)).toBe(depthRenderer.getDepthMap());
        expect(used.get(camera)).toBe(depthRenderer.getDepthMap());

        pipeline.dispose();
    });

    it("gives each eye of a stereo camera the depth of its own view", () => {
        const { camera, left, right } = CreateOffAxisStereoCamera(scene);
        scene.activeCamera = camera;
        const pipeline = new DefaultRenderingPipeline("pipeline", false, scene, [camera]);
        pipeline.depthOfFieldEnabled = true;
        const used = recordDepthTextures(pipeline);

        scene.render();

        const leftMap = depthMapOf(scene, left)!;
        const rightMap = depthMapOf(scene, right)!;
        expect(leftMap).toBeDefined();
        expect(rightMap).toBeDefined();
        expect(leftMap.activeCamera).toBe(left);
        expect(rightMap.activeCamera).toBe(right);
        expect(used.get(left)).toBe(leftMap);
        expect(used.get(right)).toBe(rightMap);
        // the depth renderers of the eyes render with their eye only, and the head, which does not render, renders no depth in each frame
        expect(scene._depthRenderer[left.uniqueId].useOnlyInActiveCamera).toBe(true);
        expect(scene._depthRenderer[right.uniqueId].useOnlyInActiveCamera).toBe(true);
        expect(scene._depthRenderer[camera.uniqueId].useOnlyInActiveCamera).toBe(true);

        pipeline.dispose();
    });

    it("enables the depth of the eyes created after the pipeline, and releases them with their eye", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        const pipeline = new DefaultRenderingPipeline("pipeline", false, scene, [camera]);
        pipeline.depthOfFieldEnabled = true;
        const used = recordDepthTextures(pipeline);

        scene.render();
        expect(used.get(camera)).toBe(depthMapOf(scene, camera));

        const { left, right } = (() => {
            camera.setCameraRigMode(FreeCamera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
            const [left, right] = camera.rigCameras;
            left.freezeProjectionMatrix(OffAxisProjection(-1.2, 0.8, -1.1, 0.9));
            right.freezeProjectionMatrix(OffAxisProjection(-0.8, 1.2, -1.1, 0.9));
            return { left, right };
        })();

        scene.render();
        expect(used.get(left)).toBe(depthMapOf(scene, left));
        expect(used.get(right)).toBe(depthMapOf(scene, right));
        expect(depthMapOf(scene, left)!.activeCamera).toBe(left);

        // a rig change disposes the eyes
        const leftMap = depthMapOf(scene, left)!;
        camera.setCameraRigMode(FreeCamera.RIG_MODE_NONE, {});
        expect(scene._depthRenderer[left.uniqueId]).toBeUndefined();
        expect(scene._depthRenderer[right.uniqueId]).toBeUndefined();
        expect(leftMap.getInternalTexture()).toBeNull();

        // the camera renders itself again: the depth of field samples its live depth map, rendered in each frame as before the eyes
        used.clear();
        scene.render();
        const headDepthRenderer = scene._depthRenderer[camera.uniqueId];
        expect(used.get(camera)).toBe(headDepthRenderer.getDepthMap());
        expect(dofDepthTexture(pipeline)).toBe(headDepthRenderer.getDepthMap());
        expect(headDepthRenderer.useOnlyInActiveCamera).toBe(false);

        // and the eyes again
        camera.setCameraRigMode(FreeCamera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
        const [newLeft] = camera.rigCameras;
        used.clear();
        scene.render();
        expect(used.get(newLeft)).toBe(depthMapOf(scene, newLeft));
        expect(headDepthRenderer.useOnlyInActiveCamera).toBe(true);

        pipeline.dispose();
    });

    it("releases the depth of the eyes when the depth of field is disabled and when the pipeline is disposed", () => {
        const { camera, left, right } = CreateOffAxisStereoCamera(scene);
        scene.activeCamera = camera;
        const pipeline = new DefaultRenderingPipeline("pipeline", false, scene, [camera]);
        pipeline.depthOfFieldEnabled = true;

        scene.render();
        expect(scene._depthRenderer[left.uniqueId]).toBeDefined();

        pipeline.depthOfFieldEnabled = false;
        expect(scene._depthRenderer[left.uniqueId]).toBeUndefined();
        expect(scene._depthRenderer[right.uniqueId]).toBeUndefined();

        pipeline.depthOfFieldEnabled = true;
        scene.render();
        expect(scene._depthRenderer[left.uniqueId]).toBeDefined();

        pipeline.dispose();
        expect(scene._depthRenderer[left.uniqueId]).toBeUndefined();
        expect(scene._depthRenderer[right.uniqueId]).toBeUndefined();
        expect(scene.onBeforeCameraRenderObservable.hasObservers()).toBe(false);
    });

    it("does not change a depth renderer of the head enabled by the user", () => {
        const { camera, left } = CreateOffAxisStereoCamera(scene);
        scene.activeCamera = camera;
        const userDepthRenderer = scene.enableDepthRenderer(camera);
        const pipeline = new DefaultRenderingPipeline("pipeline", false, scene, [camera]);
        pipeline.depthOfFieldEnabled = true;

        scene.render();

        expect(userDepthRenderer.useOnlyInActiveCamera).toBe(false);
        expect(depthMapOf(scene, left)!.activeCamera).toBe(left);

        pipeline.dispose();
        expect(scene._depthRenderer[camera.uniqueId]).toBe(userDepthRenderer);
    });
});
