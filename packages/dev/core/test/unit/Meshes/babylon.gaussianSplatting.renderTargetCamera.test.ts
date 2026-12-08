import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Mesh } from "core/Meshes/mesh";
import { GaussianSplattingGpuSorter } from "core/Meshes/GaussianSplatting/gaussianSplattingGpuSorter";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { GaussianSplattingMeshBase } from "core/Meshes/GaussianSplatting/gaussianSplattingMeshBase";
import { GaussianSplattingSortWorkerCommand } from "core/Meshes/GaussianSplatting/gaussianSplattingSortWorker";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface ICameraViewInfo {
    splatIndexBufferSet: boolean;
    sortRequestId: number;
    sortAppliedId: number;
    frameIdLastUpdate: number;
}

const createSplatData = (count: number): ArrayBuffer => {
    const data = new ArrayBuffer(count * 32);
    const floats = new Float32Array(data);
    const bytes = new Uint8Array(data);
    for (let i = 0; i < count; i++) {
        floats[i * 8 + 0] = i;
        floats[i * 8 + 3] = 0.5;
        floats[i * 8 + 4] = 0.5;
        floats[i * 8 + 5] = 0.5;
        bytes.fill(255, i * 32 + 24, i * 32 + 28);
        bytes.fill(128, i * 32 + 29, i * 32 + 32);
    }
    return data;
};

describe("GaussianSplatting render target camera after the first render", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        scene = new Scene(engine);
        // The material compiles under NullEngine only in a real draw: report the base mesh ready, so only the splat's own check is tested.
        vi.spyOn(Mesh.prototype, "isReady").mockReturnValue(true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        scene.dispose();
        engine.dispose();
    });

    const sortedView = (camera: Camera) =>
        ({
            camera,
            cameraDirection: Vector3.Zero(),
            sortWorldMatrix: Matrix.Identity(),
            sortCameraForward: Vector3.Zero(),
            sortCameraPosition: Vector3.Zero(),
            sortRequestId: 1,
            sortAppliedId: 1,
            mesh: new Mesh(camera.name + "Mesh", scene),
            frameIdLastUpdate: scene.getFrameId(),
            splatIndexBufferSet: true,
        }) as ICameraViewInfo;

    // A splat sorted for, and rendered by, the given scene cameras, with a scripted sort worker.
    const renderedWorkerSplat = (cameras: Camera[]) => {
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        const cameraViewInfos = Reflect.get(mesh, "_cameraViewInfos") as Map<number, ICameraViewInfo>;
        for (const camera of cameras) {
            cameraViewInfos.set(camera.uniqueId, sortedView(camera));
        }
        mesh.setEnabled(true); // as once its data has loaded
        Reflect.set(mesh, "_readyToDisplay", true);
        Reflect.set(mesh, "_hasRenderedOnce", true);
        const depthMix = new BigInt64Array(16);
        Reflect.set(mesh, "_depthMix", depthMix);
        const postMessage = vi.fn();
        Reflect.set(mesh, "_worker", { postMessage, terminate: vi.fn() });
        return { mesh, cameraViewInfos, postMessage, depthMix };
    };

    const captureOf = (mesh: GaussianSplattingMesh, camera: Camera) => {
        const rtt = new RenderTargetTexture("rtt", 64, scene);
        rtt.activeCamera = camera;
        rtt.renderList = [mesh];
        return rtt;
    };

    it.each([
        { title: "a scene camera", viewports: 0 },
        { title: "scene active cameras that exclude it", viewports: 2 },
    ])("is not ready for a render target camera it has never sorted for, with $title", ({ viewports }) => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        const sceneCameras: Camera[] = [camera];
        if (viewports) {
            scene.activeCameras = Array.from({ length: viewports }, (_, i) => new FreeCamera("viewport" + i, new Vector3(i, 0, -10), scene));
            sceneCameras.push(...scene.activeCameras);
        }
        const captureCamera = new FreeCamera("captureCamera", new Vector3(0, 0, 10), scene);
        const { mesh, cameraViewInfos, postMessage, depthMix } = renderedWorkerSplat(sceneCameras);
        const rtt = captureOf(mesh, captureCamera);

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

    it.each([
        { title: "before", rendered: false },
        { title: "after", rendered: true },
    ])("ignores a scene camera parked outside the active cameras, but sorts a render target camera, $title the first render", ({ rendered }) => {
        const parked = new FreeCamera("parked", new Vector3(0, 0, -10), scene);
        scene.activeCamera = parked;
        const viewport = new FreeCamera("viewport", new Vector3(1, 0, -10), scene);
        scene.activeCameras = [viewport];
        const { mesh, cameraViewInfos, postMessage, depthMix } = renderedWorkerSplat([viewport]);
        Reflect.set(mesh, "_hasRenderedOnce", rendered);

        // The scene renders only its active cameras: the parked camera gets no view and holds nothing back.
        expect(mesh.isReady()).toBe(true);
        mesh._postToWorker(true);
        expect(cameraViewInfos.has(parked.uniqueId)).toBe(false);
        Reflect.set(mesh, "_canPostToWorker", true); // that sort lands

        // A render target's own camera is checked and sorted during its pass.
        const captureCamera = new FreeCamera("captureCamera", new Vector3(0, 0, 10), scene);
        const rtt = captureOf(mesh, captureCamera);
        expect(rtt.isReadyForRendering()).toBe(false);
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ cameraId: captureCamera.uniqueId }), [depthMix.buffer]);
        expect(cameraViewInfos.has(parked.uniqueId)).toBe(false);
    });

    it("ignores a parked scene camera when the splat is updated before the render targets select their cameras", () => {
        const parked = new FreeCamera("parked", new Vector3(0, 0, -10), scene);
        scene.activeCamera = parked;
        const viewport = new FreeCamera("viewport", new Vector3(1, 0, -10), scene);
        scene.activeCameras = [viewport];
        const { mesh, cameraViewInfos } = renderedWorkerSplat([viewport]);
        vi.spyOn(mesh as any, "_drawColorPass").mockImplementation((cameraMesh: any) => cameraMesh);
        // A synchronous update, as from new splat data.
        scene.onBeforeRenderTargetsRenderObservable.add(() => mesh._postToWorker(true));

        scene.render();

        expect(cameraViewInfos.has(parked.uniqueId)).toBe(false);
    });

    it("sorts a render target camera rendered after a moving viewport", () => {
        const moving = new FreeCamera("moving", new Vector3(0, 0, -10), scene);
        const viewport = new FreeCamera("viewport", new Vector3(1, 0, -10), scene);
        scene.activeCameras = [moving, viewport];
        const { mesh, cameraViewInfos, postMessage } = renderedWorkerSplat([moving, viewport]);
        const captureCamera = new FreeCamera("captureCamera", new Vector3(0, 0, 10), scene);
        viewport.customRenderTargets.push(captureOf(mesh, captureCamera));
        vi.spyOn(mesh as any, "_drawColorPass").mockImplementation((cameraMesh: any) => cameraMesh);

        const postedCameraIds: number[] = [];
        for (let frame = 0; frame < 3; frame++) {
            moving.position.x += 1;
            scene.render();
            // The worker's reply lands between frames.
            const posted = postMessage.mock.lastCall?.[0];
            if (posted) {
                postedCameraIds.push(posted.cameraId);
                const viewInfo = cameraViewInfos.get(posted.cameraId)!;
                viewInfo.splatIndexBufferSet = true;
                viewInfo.sortAppliedId = viewInfo.sortRequestId;
                Reflect.set(mesh, "_canPostToWorker", true);
                postMessage.mockClear();
            }
        }

        // The moving viewport takes the worker first, then the capture camera's waiting first sort is posted and applied.
        expect(postedCameraIds[0]).toBe(moving.uniqueId);
        expect(postedCameraIds).toContain(captureCamera.uniqueId);
        expect(cameraViewInfos.get(captureCamera.uniqueId)!.sortAppliedId).toBeGreaterThan(0);
    });

    it("keeps a render target camera's first sort pending while it polls on alternate frames", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        const { mesh, cameraViewInfos, postMessage } = renderedWorkerSplat([camera]);
        const captureCamera = new FreeCamera("captureCamera", new Vector3(0, 0, 10), scene);
        const rtt = captureOf(mesh, captureCamera);
        vi.spyOn(mesh as any, "_drawColorPass").mockImplementation((cameraMesh: any) => cameraMesh);

        camera.position.x += 1;
        scene.render();
        expect(postMessage.mock.lastCall?.[0].cameraId).toBe(camera.uniqueId);
        // The render target polls while the camera's sort holds the worker.
        expect(rtt.isReadyForRendering()).toBe(false);
        postMessage.mockClear();

        // A frame without polling, with the camera's sort still in flight.
        camera.position.x += 1;
        scene.render();
        expect(postMessage).not.toHaveBeenCalled();

        // The camera's sort lands.
        const viewInfo = cameraViewInfos.get(camera.uniqueId)!;
        viewInfo.sortAppliedId = viewInfo.sortRequestId;
        Reflect.set(mesh, "_canPostToWorker", true);

        // The moving camera's next sort waits for the render target's pending one.
        camera.position.x += 1;
        scene.render();
        expect(postMessage).toHaveBeenCalledOnce();
        expect(postMessage.mock.calls[0][0].cameraId).toBe(captureCamera.uniqueId);
    });

    // A splat with its own sort worker, whose replies the test delivers.
    const splatWithWorker = () => {
        const workers: { postMessage: ReturnType<typeof vi.fn>; onmessage: ((e: { data: unknown }) => void) | null }[] = [];
        vi.stubGlobal(
            "Worker",
            class {
                public postMessage = vi.fn();
                public terminate = vi.fn();
                public onmessage = null;
                public onerror = null;
                public constructor() {
                    workers.push(this);
                }
            }
        );
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
        const mesh = new GaussianSplattingMesh("splat", null, scene);
        mesh.updateData(createSplatData(16));
        const worker = workers[0];
        const lastSort = () => worker.postMessage.mock.calls.filter((call) => call[0].command === GaussianSplattingSortWorkerCommand.SORT).at(-1)![0];
        const reply = (sort: { cameraId: number; sortRequestId: number; rangeVersion: number }, rangeVersion = sort.rangeVersion) =>
            worker.onmessage!({ data: { depthMix: new BigInt64Array(16), cameraId: sort.cameraId, sortRequestId: sort.sortRequestId, rangeVersion } });
        return { mesh, lastSort, reply };
    };

    // A splat rendered by the scene camera, whose capture camera's first sort is in flight.
    const captureSortInFlight = (pollAgain: boolean) => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        const { mesh, lastSort, reply } = splatWithWorker();
        mesh._postToWorker(true);
        // Reply until the data is fully sorted: a reply can post a follow-up sort.
        for (let sort = lastSort(), replied = 0; sort.sortRequestId !== replied; sort = lastSort()) {
            replied = sort.sortRequestId;
            reply(sort);
        }
        Reflect.set(mesh, "_hasRenderedOnce", true);
        const captureCamera = new FreeCamera("captureCamera", new Vector3(0, 0, 10), scene);
        const rtt = captureOf(mesh, captureCamera);
        expect(rtt.isReadyForRendering()).toBe(false);
        const captureSort = lastSort();
        expect(captureSort.cameraId).toBe(captureCamera.uniqueId);
        if (pollAgain) {
            expect(rtt.isReadyForRendering()).toBe(false);
        }
        return { camera, captureCamera, mesh, rtt, lastSort, reply, captureSort };
    };

    it("forgets a render target camera's first sort once its result is applied, even if it polled again meanwhile", () => {
        const { camera, mesh, rtt, lastSort, reply, captureSort } = captureSortInFlight(true);
        reply(captureSort);
        expect(rtt.isReadyForRendering()).toBe(true);

        // The scene camera is sorted again in a later frame, then new data forces a sort: the render target, no longer
        // rendered, must not take the worker.
        Reflect.set(scene, "_frameId", scene.getFrameId() + 1);
        camera.position.x += 1;
        mesh._postToWorker();
        reply(lastSort());
        mesh._postToWorker(true);
        expect(lastSort().cameraId).toBe(camera.uniqueId);
    });

    it("keeps a render target camera's first sort pending when its result is rejected", () => {
        const { captureCamera, mesh, lastSort, reply, captureSort } = captureSortInFlight(false);
        // The active ranges changed while the sort was in flight: the result is discarded and a sort is posted again.
        reply(captureSort, captureSort.rangeVersion - 1);
        expect(lastSort().cameraId).toBe(captureCamera.uniqueId);
        expect(lastSort().sortRequestId).toBeGreaterThan(captureSort.sortRequestId);
        reply(lastSort());
        expect(captureOf(mesh, captureCamera).isReadyForRendering()).toBe(true);
    });

    it("checks a rig camera listed in the active cameras without its rig parent", () => {
        const parent = new FreeCamera("parent", new Vector3(0, 0, -10), scene);
        const eye = new FreeCamera("eye", new Vector3(0, 0, -10), scene);
        eye.rigParent = parent;
        scene.activeCameras = [eye];
        scene.activeCamera = eye;
        const { mesh, postMessage } = renderedWorkerSplat([]);

        expect(mesh.isReady()).toBe(false);
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ cameraId: eye.uniqueId }), expect.anything());
    });

    it("gives the worker to the visible camera, not to a render target view that is no longer rendered, after a sort mode switch", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
        const captureCamera = new FreeCamera("captureCamera", new Vector3(0, 0, 10), scene);
        const { mesh, cameraViewInfos, postMessage } = renderedWorkerSplat([captureCamera, camera]);
        // Leaving the GPU sort mode drops every view's sort; the capture view, rendered long ago, is still cached.
        for (const viewInfo of cameraViewInfos.values()) {
            viewInfo.splatIndexBufferSet = false;
            viewInfo.sortAppliedId = 0;
        }
        cameraViewInfos.get(captureCamera.uniqueId)!.frameIdLastUpdate = -10;

        mesh._postToWorker(true);

        expect(postMessage).toHaveBeenCalledOnce();
        expect(postMessage.mock.calls[0][0].cameraId).toBe(camera.uniqueId);
    });

    it("stays ready for the sorted viewports while a new viewport camera waits for its first sort", () => {
        const sorted = new FreeCamera("sorted", new Vector3(0, 0, -10), scene);
        const added = new FreeCamera("added", new Vector3(0, 0, 10), scene);
        const { mesh } = renderedWorkerSplat([sorted]);
        scene.activeCameras = [sorted, added];

        // The scene evaluates each viewport with its camera active.
        scene.activeCamera = sorted;
        expect(mesh.isReady()).toBe(true);
        scene.activeCamera = added;
        expect(mesh.isReady()).toBe(false);
    });

    it("sorts a render target camera on the GPU while readiness is polled without rendering the scene", () => {
        const originalUseGpuSort = GaussianSplattingMeshBase.UseGpuSort;
        GaussianSplattingMeshBase.UseGpuSort = true;
        try {
            vi.spyOn(GaussianSplattingGpuSorter, "IsSupported").mockReturnValue(true);
            vi.spyOn(GaussianSplattingGpuSorter, "GetMaxSupportedSplatCount").mockReturnValue(1000);
            const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
            scene.activeCamera = camera;
            const mesh = new GaussianSplattingMesh("splat", null, scene);
            mesh.updateData(createSplatData(40));
            const output = { buffersVersion: 1, vertexBuffers: [], paddedCount: 16, instanceCount: 1, dispose: vi.fn() };
            const sort = vi.fn((_output: unknown, _world: Matrix, _view: Matrix) => true);
            const sorter = { setSource: vi.fn(() => true), setIntervals: vi.fn(() => true), setPartMatrices: vi.fn(), createOutput: vi.fn(() => output), sort, dispose: vi.fn() };
            Reflect.set(mesh, "_gpuSorter", sorter);
            vi.spyOn(mesh as any, "_ensureGpuSorter").mockReturnValue(true);
            // Sorted for the scene camera, then rendered.
            mesh._postToWorker(true);
            expect(sort).toHaveBeenCalledOnce();
            Reflect.set(mesh, "_hasRenderedOnce", true);
            sort.mockClear();

            const captureCamera = new FreeCamera("captureCamera", new Vector3(0, 0, 10), scene);
            const rtt = captureOf(mesh, captureCamera);

            expect(rtt.isReadyForRendering()).toBe(false);
            // Only the capture camera's view is sorted: the scene camera's sort is still valid.
            expect(sort).toHaveBeenCalledOnce();
            expect(sort.mock.calls[0][2].m).toEqual(captureCamera.getViewMatrix().m);
            expect(rtt.isReadyForRendering()).toBe(true);
        } finally {
            GaussianSplattingMeshBase.UseGpuSort = originalUseGpuSort;
        }
    });
});
