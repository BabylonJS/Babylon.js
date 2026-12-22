import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { SubSurfaceScatteringPostProcess } from "core/PostProcesses/subSurfaceScatteringPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateOffAxisStereoCamera } from "./helpers/stereoCameras";

describe("SubSurfaceScatteringPostProcess", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function viewportSizeFor(camera: Camera): number[] {
        scene.activeCamera = camera;
        const postProcess = new SubSurfaceScatteringPostProcess("sss", scene, 1, null, undefined, engine);
        (scene as unknown as { prePassRenderer: unknown }).prePassRenderer = {
            getRenderTarget: () => ({ textures: [] }),
            getIndex: () => 0,
            markAsDirty: vi.fn(),
        };
        (scene as unknown as { subSurfaceConfiguration: unknown }).subSurfaceConfiguration = {
            metersPerUnit: 1,
            ssDiffusionS: [],
            ssDiffusionD: [],
            ssFilterRadii: [],
        };
        const setFloat2 = vi.fn();
        const effect = { setFloat: vi.fn(), setFloat2, setTexture: vi.fn(), setArray3: vi.fn(), setArray: vi.fn() };
        postProcess.onApplyObservable.notifyObservers(effect as never);
        postProcess.dispose(camera);
        const call = setFloat2.mock.calls.find((args) => args[0] === "viewportSize")!;
        return [call[1], call[2]];
    }

    it("sizes the view of a symmetric camera as before", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        camera.fov = 0.9;
        const [x, y] = viewportSizeFor(camera);

        expect(x).toBeCloseTo(Math.tan(camera.fov / 2) * engine.getAspectRatio(camera, true), 5);
        expect(y).toBeCloseTo(Math.tan(camera.fov / 2), 5);
    });

    it("sizes the view of an off-axis eye from its projection, not from the fov of the camera", () => {
        const { left } = CreateOffAxisStereoCamera(scene);
        const [x, y] = viewportSizeFor(left);

        // the frustum of the eye spans [-1.2, 0.8] x [-1.1, 0.9] at the distance 1: half sizes of 1 and 1
        expect(x).toBeCloseTo(1, 5);
        expect(y).toBeCloseTo(1, 5);
        expect(Math.tan(left.fov / 2)).not.toBeCloseTo(1, 2);
    });
});
