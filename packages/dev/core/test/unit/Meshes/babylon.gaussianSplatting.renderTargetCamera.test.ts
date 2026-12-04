import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Mesh } from "core/Meshes/mesh";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface ICameraViewInfo {
    splatIndexBufferSet: boolean;
    sortRequestId: number;
    sortAppliedId: number;
}

describe("GaussianSplatting render target camera after the first render", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("is not ready for a render target camera it has never sorted for", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        const captureCamera = new FreeCamera("captureCamera", new Vector3(0, 0, 10), scene);

        // The splat has been sorted for, and rendered by, the scene camera.
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const cameraViewInfos = Reflect.get(mesh, "_cameraViewInfos") as Map<number, ICameraViewInfo>;
        cameraViewInfos.set(camera.uniqueId, {
            camera,
            cameraDirection: Vector3.Zero(),
            sortWorldMatrix: Matrix.Identity(),
            sortCameraForward: Vector3.Zero(),
            sortCameraPosition: Vector3.Zero(),
            sortRequestId: 1,
            sortAppliedId: 1,
            mesh: new Mesh("cameraMesh", scene),
            frameIdLastUpdate: scene.getFrameId(),
            splatIndexBufferSet: true,
        } as ICameraViewInfo);
        mesh.setEnabled(true); // as once its data has loaded
        // The material compiles under NullEngine only in a real draw: report the base mesh ready, so only the splat's own check is tested.
        vi.spyOn(Mesh.prototype, "isReady").mockReturnValue(true);
        Reflect.set(mesh, "_readyToDisplay", true);
        Reflect.set(mesh, "_hasRenderedOnce", true);
        const depthMix = new BigInt64Array(16);
        Reflect.set(mesh, "_depthMix", depthMix);
        const postMessage = vi.fn();
        Reflect.set(mesh, "_worker", { postMessage, terminate: vi.fn() });

        const rtt = new RenderTargetTexture("rtt", 64, scene);
        rtt.activeCamera = captureCamera;
        rtt.renderList = [mesh];

        // render() draws nothing for a camera without its own index buffer, so the RTT must wait for its sort.
        expect(rtt.isReadyForRendering()).toBe(false);
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ cameraId: captureCamera.uniqueId }), [depthMix.buffer]);
        expect(scene.activeCamera).toBe(camera);

        // The worker's sort for the capture camera lands.
        const captureViewInfo = cameraViewInfos.get(captureCamera.uniqueId)!;
        captureViewInfo.splatIndexBufferSet = true;
        captureViewInfo.sortAppliedId = captureViewInfo.sortRequestId;

        expect(rtt.isReadyForRendering()).toBe(true);
    });
});
