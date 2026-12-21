import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type Matrix, Vector3 } from "core/Maths/math.vector";
import { ThinMotionBlurPostProcess } from "core/PostProcesses/thinMotionBlurPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateOffAxisStereoCamera } from "./helpers/stereoCameras";

describe("ThinMotionBlurPostProcess (screen based)", () => {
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

    const createMotionBlur = () => {
        const motionBlur = new ThinMotionBlurPostProcess("motionBlur", scene);
        motionBlur.isObjectBased = false;
        return motionBlur;
    };

    // the view of the camera rendered, then post-processed: the view-projection of the camera, and the previous one bound for its motion blur
    const render = (motionBlur: ThinMotionBlurPostProcess, camera: Camera) => {
        scene.activeCamera = camera;
        scene.updateTransformMatrix(true);
        // (the values of the matrices when they are bound)
        const bound: Record<string, number[]> = {};
        const effect = {
            dispose: vi.fn(),
            setFloat: vi.fn(),
            setFloat2: vi.fn(),
            setMatrix: vi.fn((name: string, matrix: Matrix) => (bound[name] = Array.from(matrix.asArray()))),
        };
        motionBlur.drawWrapper.effect = effect as any;
        motionBlur.bind(true);
        const previous = bound["prevViewProjection"];
        return { viewProjection: Array.from(scene.getTransformMatrix().asArray()), previous };
    };

    it("gives each eye of a stereo camera its own view-projection of the previous frame", () => {
        const { camera, left, right } = CreateOffAxisStereoCamera(scene);
        const motionBlur = createMotionBlur();

        let previous = { left: render(motionBlur, left), right: render(motionBlur, right) };
        expect(previous.left.viewProjection).not.toEqual(previous.right.viewProjection);
        for (let frame = 0; frame < 3; frame++) {
            camera.position.x += 0.1;
            camera.update();
            const current = { left: render(motionBlur, left), right: render(motionBlur, right) };
            expect(current.left.viewProjection).not.toEqual(previous.left.viewProjection);
            expect(current.left.previous).toEqual(previous.left.viewProjection);
            expect(current.right.previous).toEqual(previous.right.viewProjection);
            previous = current;
        }

        motionBlur.dispose();
    });

    it("gives a camera its view-projection of the previous frame", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
        const motionBlur = createMotionBlur();
        const atModeChange = Array.from(scene.getTransformMatrix().asArray());

        let previous = render(motionBlur, camera);
        // the first frame of a camera starts from the view-projection at the last mode change
        expect(previous.previous).toEqual(atModeChange);
        for (let frame = 0; frame < 3; frame++) {
            camera.position.x += 0.1;
            const current = render(motionBlur, camera);
            expect(current.previous).toEqual(previous.viewProjection);
            previous = current;
        }

        motionBlur.dispose();
    });
});
