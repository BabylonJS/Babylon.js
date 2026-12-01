import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { Vector3 } from "core/Maths/math.vector";
import { TAARenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { ThinTAAPostProcess } from "core/PostProcesses/thinTAAPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateOffAxisStereoCamera } from "./helpers/stereoCameras";

describe("TAA of the eyes of a stereo camera", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
        engine = new NullEngine();
        engine.getCaps().texelFetch = true;
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    describe("TAARenderingPipeline", () => {
        const postProcessesOf = (pipeline: TAARenderingPipeline) => {
            const internals = pipeline as unknown as { _taaPostProcess: PostProcess; _passPostProcess: PostProcess & { _forcedOutputTexture: { texture: InternalTexture } } };
            // (the size of the post-process, as activated for the render target of the engine)
            internals._taaPostProcess.width = engine.getRenderWidth();
            internals._taaPostProcess.height = engine.getRenderHeight();
            return { taa: internals._taaPostProcess, pass: internals._passPostProcess };
        };

        // the TAA of the view of the camera: the history it reads, and the history it writes (the input of the pass that follows it)
        const resolve = (pipeline: TAARenderingPipeline, camera: Camera) => {
            const { taa, pass } = postProcessesOf(pipeline);
            scene.activeCamera = camera;
            taa.onActivateObservable.notifyObservers(camera);
            const effect = { _bindTexture: vi.fn(), setTexture: vi.fn() };
            taa.onApplyObservable.notifyObservers(effect as any);
            const read = effect._bindTexture.mock.calls.find((call) => call[0] === "historySampler")![1] as InternalTexture;
            return { read, written: pass._forcedOutputTexture.texture };
        };

        it("gives each eye the history it wrote in the previous frame", () => {
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const pipeline = new TAARenderingPipeline("taa", scene, [camera]);

            let previous = { left: resolve(pipeline, left), right: resolve(pipeline, right) };
            engine.endFrame();
            expect(previous.left.written).not.toBe(previous.right.written);
            for (let frame = 0; frame < 3; frame++) {
                const current = { left: resolve(pipeline, left), right: resolve(pipeline, right) };
                engine.endFrame();
                expect(current.left.read).toBe(previous.left.written);
                expect(current.right.read).toBe(previous.right.written);
                expect(current.left.written).not.toBe(current.left.read);
                previous = current;
            }

            pipeline.dispose();
        });

        it("gives a camera the history it wrote in the previous frame", () => {
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            const pipeline = new TAARenderingPipeline("taa", scene, [camera]);

            let previous = resolve(pipeline, camera);
            for (let frame = 0; frame < 3; frame++) {
                const current = resolve(pipeline, camera);
                expect(current.read).toBe(previous.written);
                expect(current.written).not.toBe(current.read);
                previous = current;
            }

            pipeline.dispose();
        });

        it("releases the history of an eye with the eye, and all the histories with the pipeline", () => {
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const pipeline = new TAARenderingPipeline("taa", scene, [camera]);
            const leftHistory = resolve(pipeline, left);
            const rightHistory = resolve(pipeline, right);
            const disposed = new Set<InternalTexture>();
            const releaseTexture = vi.spyOn(engine, "_releaseTexture").mockImplementation((texture) => void disposed.add(texture));

            right.dispose();

            expect(disposed.has(rightHistory.read)).toBe(true);
            expect(disposed.has(rightHistory.written)).toBe(true);
            expect(disposed.has(leftHistory.read)).toBe(false);

            pipeline.dispose();

            expect(disposed.has(leftHistory.read)).toBe(true);
            expect(disposed.has(leftHistory.written)).toBe(true);
            releaseTexture.mockRestore();
        });
    });

    describe("ThinTAAPostProcess", () => {
        // the history weight the TAA binds for its resolve: 1 drops the accumulated color
        const factorFor = (taa: ThinTAAPostProcess, camera: Camera) => {
            taa.camera = camera;
            const effect = taa.drawWrapper.effect!;
            const setFloat = vi.spyOn(effect, "setFloat").mockImplementation(() => effect);
            taa.bind(true);
            const factor = setFloat.mock.calls.find((call) => call[0] === "factor")![1];
            setFloat.mockRestore();
            return factor;
        };

        // the jitter of the projection of the camera, applied by the TAA in this frame, from the projection of the camera without jitter
        const jitterIn = (taa: ThinTAAPostProcess, camera: Camera, unjittered: { m8: number; m9: number }) => {
            taa.camera = camera;
            taa._updateJitter();
            const m = camera.getProjectionMatrix().m;
            return [m[8] - unjittered.m8, m[9] - unjittered.m9];
        };

        const createTAA = () => {
            const taa = new ThinTAAPostProcess("taa", scene);
            taa.textureWidth = 64;
            taa.textureHeight = 64;
            return taa;
        };

        it("drops the history of each eye at its first update", () => {
            const { left, right } = CreateOffAxisStereoCamera(scene);
            const taa = createTAA();
            taa.disableOnCameraMove = false;

            expect(factorFor(taa, left)).toBe(1);
            expect(factorFor(taa, right)).toBe(1);
            expect(factorFor(taa, left)).toBe(taa.factor);
            expect(factorFor(taa, right)).toBe(taa.factor);

            // a reset (new size of the textures) drops the history of every eye
            taa.textureWidth = 128;
            expect(factorFor(taa, left)).toBe(1);
            expect(factorFor(taa, right)).toBe(1);

            taa.dispose();
        });

        it("adds the jitter to the off-axis projection of each eye, without accumulating it over the frames", () => {
            const { left, right } = CreateOffAxisStereoCamera(scene);
            const unjittered = new Map(
                [left, right].map((eye) => {
                    const m = eye.getProjectionMatrix().m;
                    return [eye, { m8: m[8], m9: m[9] }];
                })
            );
            expect(unjittered.get(left)!.m8).not.toBe(0);
            const taa = createTAA();
            // a pixel of the 64x64 textures spans 2 / 64 in normalized device coordinates
            const halfPixel = 1 / 64;

            for (let frame = 0; frame < 10; frame++) {
                for (const eye of [left, right]) {
                    const [x, y] = jitterIn(taa, eye, unjittered.get(eye)!);
                    expect(Math.abs(x)).toBeLessThanOrEqual(halfPixel + 1e-6);
                    expect(Math.abs(y)).toBeLessThanOrEqual(halfPixel + 1e-6);
                }
                engine.endFrame();
            }

            taa.dispose();
        });

        it("jitters the projection of a camera by the samples of the sequence", () => {
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            const taa = createTAA();
            const hs = (taa as unknown as { _hs: { x: number; y: number } })._hs;

            taa.camera = camera;
            for (let frame = 0; frame < 10; frame++) {
                // (the projection stores 32 bit floats)
                const sample = [Math.fround(hs.x), Math.fround(hs.y)];
                taa._updateJitter();
                const m = camera.getProjectionMatrix().m;
                expect([m[8], m[9]]).toEqual(sample);
                engine.endFrame();
            }

            taa.dispose();
        });

        it("gives both eyes the same sample of the sequence in a frame, so that each eye goes through the whole sequence", () => {
            const { left, right } = CreateOffAxisStereoCamera(scene);
            const unjittered = new Map(
                [left, right].map((eye) => {
                    const m = eye.getProjectionMatrix().m;
                    return [eye, { m8: m[8], m9: m[9] }];
                })
            );
            const taa = createTAA();
            const samples = new Set<string>();

            for (let frame = 0; frame < taa.samples; frame++) {
                const leftJitter = jitterIn(taa, left, unjittered.get(left)!);
                const rightJitter = jitterIn(taa, right, unjittered.get(right)!);
                expect(rightJitter[0]).toBeCloseTo(leftJitter[0], 6);
                expect(rightJitter[1]).toBeCloseTo(leftJitter[1], 6);
                samples.add(leftJitter.map((value) => value.toFixed(5)).join());
                engine.endFrame();
            }

            expect(samples.size).toBe(taa.samples);

            taa.dispose();
        });

        it("gives each eye of a reprojecting TAA the same sample of the sequence in a frame", () => {
            const { left, right } = CreateOffAxisStereoCamera(scene);
            const taa = createTAA();
            taa.reprojectHistory = true;
            const jitter = (taa as unknown as { _taaMaterialManager: { jitter: { x: number; y: number } } })._taaMaterialManager.jitter;

            for (let frame = 0; frame < 4; frame++) {
                taa.camera = left;
                taa._updateJitter();
                const leftJitter = [jitter.x, jitter.y];
                taa.camera = right;
                taa._updateJitter();
                expect([jitter.x, jitter.y]).toEqual(leftJitter);
                engine.endFrame();
            }

            taa.dispose();
        });
    });
});
