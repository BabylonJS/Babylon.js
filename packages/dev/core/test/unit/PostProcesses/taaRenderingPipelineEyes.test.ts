import { Camera } from "core/Cameras/camera";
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

        // the TAA of the view of an eye rendering at its own size, and the history weight it binds (1 drops the accumulated color)
        const resolveAtSize = (pipeline: TAARenderingPipeline, camera: Camera, width: number, height: number) => {
            const { taa } = postProcessesOf(pipeline);
            taa.width = width;
            taa.height = height;
            scene.activeCamera = camera;
            // (the TAA texture of the camera is bound when the post-process activates: the engine renders at its size)
            const renderWidth = vi.spyOn(engine, "getRenderWidth").mockReturnValue(width);
            const renderHeight = vi.spyOn(engine, "getRenderHeight").mockReturnValue(height);
            taa.onActivateObservable.notifyObservers(camera);
            renderWidth.mockRestore();
            renderHeight.mockRestore();
            const thin = (pipeline as unknown as { _taaThinPostProcess: ThinTAAPostProcess })._taaThinPostProcess;
            const effect = thin.drawWrapper.effect!;
            const setFloat = vi.spyOn(effect, "setFloat").mockImplementation(() => effect);
            thin.bind(true);
            const factor = setFloat.mock.calls.find((call) => call[0] === "factor")![1];
            setFloat.mockRestore();
            return factor;
        };

        it("jitters each camera over its own pixels when cameras of different sizes alternate, without dropping their histories", () => {
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const unjittered = [left, right].map((eye) => eye.getProjectionMatrix().clone());
            const pipeline = new TAARenderingPipeline("taa", scene, [camera]);
            const thin = (pipeline as unknown as { _taaThinPostProcess: ThinTAAPostProcess })._taaThinPostProcess;
            thin.disableOnCameraMove = false;
            const sizes = [
                [64, 64],
                [32, 16],
            ];

            const samples = new Set<string>();
            for (let frame = 0; frame < thin.samples; frame++) {
                // (still eyes: the TAA jitters them in every frame)
                (left as unknown as { _hasMoved: boolean })._hasMoved = (right as unknown as { _hasMoved: boolean })._hasMoved = false;
                const factors = [left, right].map((eye, index) => resolveAtSize(pipeline, eye, sizes[index][0], sizes[index][1]));
                // both eyes take the same sample of the sequence in a frame: the jitter of each eye is that sample over its own pixels
                const jitters = [left, right].map((eye, index) => {
                    const m = eye.getProjectionMatrix().m;
                    return [m[8] - unjittered[index].m[8], m[9] - unjittered[index].m[9]];
                });
                expect(jitters[1][0]).toBeCloseTo((jitters[0][0] * 64) / 32, 5);
                expect(jitters[1][1]).toBeCloseTo((jitters[0][1] * 64) / 16, 5);
                samples.add(jitters[0].map((value) => value.toFixed(5)).join());
                // each eye drops its history once, when it is created, not when the other eye's size is used
                expect(factors).toEqual(frame === 0 ? [1, 1] : [thin.factor, thin.factor]);
                engine.endFrame();
            }
            // (the eyes go through the whole sequence)
            expect(samples.size).toBe(thin.samples);

            // the history of an eye created again at another size is dropped, the other one is kept
            expect([resolveAtSize(pipeline, left, 48, 48), resolveAtSize(pipeline, right, 32, 16)]).toEqual([1, thin.factor]);

            pipeline.dispose();
        });

        it("gives the frozen projections of the eyes their terms without the jitter back when it stops jittering them", () => {
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const original = [left, right].map((eye) => eye.getProjectionMatrix().clone());
            const expectOriginal = () => [left, right].forEach((eye, index) => expect(eye.getProjectionMatrix().asArray()).toEqual(original[index].asArray()));
            const expectJittered = () => expect([left, right].some((eye, index) => !eye.getProjectionMatrix().equals(original[index]))).toBe(true);
            const pipeline = new TAARenderingPipeline("taa", scene, [camera]);
            const jitter = () => {
                for (let frame = 0; frame < 3; frame++) {
                    // the eyes do not move (the camera updates its state at the start of each frame)
                    left.update();
                    right.update();
                    resolve(pipeline, left);
                    resolve(pipeline, right);
                    engine.endFrame();
                }
            };

            jitter();
            expectJittered();
            pipeline.isEnabled = false;
            expectOriginal();

            pipeline.isEnabled = true;
            jitter();
            expectJittered();
            // removing the camera rebuilds the pipeline
            pipeline.removeCamera(camera);
            expectOriginal();

            scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline("taa", camera);
            jitter();
            expectJittered();
            // removing a camera attached by the pipeline manager only detaches it
            pipeline.removeCamera(camera);
            expectOriginal();

            pipeline.addCamera(camera);
            jitter();
            expectJittered();
            pipeline.dispose();
            expectOriginal();
        });

        it("leaves the projection of a camera without frozen projection as before when it stops jittering it", () => {
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            const original = camera.getProjectionMatrix(true).clone();
            const pipeline = new TAARenderingPipeline("taa", scene, [camera]);
            for (let frame = 0; frame < 3; frame++) {
                resolve(pipeline, camera);
                engine.endFrame();
            }
            expect(camera.getProjectionMatrix().equals(original)).toBe(false);

            pipeline.dispose();
            expect(camera.getProjectionMatrix().asArray()).toEqual(original.asArray());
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

        // The pipeline owns its ThinTAAPostProcess, which listens to the context restorations of the engine (they drop the histories). A
        // rebuild disposes the post-processes of the pipeline and creates them again around the same thin post-process, which keeps
        // listening; the thin post-process is disposed with the pipeline, so that the engine, which outlives it, does not hold it (and its
        // scene) through the observer.
        const Rebuilds: [string, (pipeline: TAARenderingPipeline, camera: Camera, other: Camera) => void][] = [
            ["no rebuild", () => {}],
            ["a camera is added", (pipeline, _camera, other) => pipeline.addCamera(other)],
            ["a camera is removed", (pipeline, camera) => pipeline.removeCamera(camera)],
            ["the multisampling changes", (pipeline) => (pipeline.msaaSamples = 4)],
            [
                "it is disabled, changed, and enabled again",
                (pipeline, _camera, other) => {
                    pipeline.isEnabled = false;
                    pipeline.addCamera(other);
                    pipeline.isEnabled = true;
                },
            ],
        ];
        const Disposals: [string, (pipeline: TAARenderingPipeline, pipelineScene: Scene) => void][] = [
            ["the pipeline is disposed", (pipeline) => pipeline.dispose()],
            ["its scene is disposed", (_pipeline, pipelineScene) => pipelineScene.dispose()],
        ];

        for (const [rebuildName, rebuild] of Rebuilds) {
            for (const [disposalName, dispose] of Disposals) {
                it(`drops its histories when the context is restored after ${rebuildName}, until ${disposalName}: the engine no longer holds it`, () => {
                    const restoreObservers = () => engine.onContextRestoredObservable.observers.filter((observer) => !observer._willBeUnregistered).length;
                    // (a scene of its own: the engine is retained, with the scene of the other tests)
                    const pipelineScene = new Scene(engine);
                    const camera = new FreeCamera("camera", new Vector3(0, 1, -5), pipelineScene);
                    const other = new FreeCamera("other", new Vector3(0, 1, -5), pipelineScene);
                    const observersBefore = restoreObservers();
                    const pipeline = new TAARenderingPipeline("taa", pipelineScene, [camera]);
                    const thin = (pipeline as unknown as { _taaThinPostProcess: ThinTAAPostProcess })._taaThinPostProcess;
                    const restartAll = vi.spyOn(thin, "_reset");
                    const disposeThin = vi.spyOn(thin, "dispose");

                    rebuild(pipeline, camera, other);

                    // the rebuilt pipeline uses the same thin post-process, still listening
                    expect((pipeline as unknown as { _taaThinPostProcess: ThinTAAPostProcess })._taaThinPostProcess).toBe(thin);
                    expect(disposeThin).not.toHaveBeenCalled();
                    expect(restoreObservers()).toBe(observersBefore + 1);
                    // (a rebuild restarts the accumulation too: only the calls made for the restoration are counted)
                    const callsBefore = restartAll.mock.calls.length;
                    engine.onContextRestoredObservable.notifyObservers(engine);
                    expect(restartAll).toHaveBeenCalledTimes(callsBefore + 1);

                    dispose(pipeline, pipelineScene);

                    expect(disposeThin).toHaveBeenCalledTimes(1);
                    expect(restoreObservers()).toBe(observersBefore);
                    const callsAfterDispose = restartAll.mock.calls.length;
                    engine.onContextRestoredObservable.notifyObservers(engine);
                    expect(restartAll).toHaveBeenCalledTimes(callsAfterDispose);

                    pipelineScene.dispose();
                });
            }
        }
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

            // a new size of the texture of an eye drops the history of that eye only (the eyes can render at different sizes)
            taa.camera = left;
            taa.textureWidth = 128;
            expect(factorFor(taa, left)).toBe(1);
            expect(factorFor(taa, right)).toBe(taa.factor);

            // a reset (the textures holding the histories were created again) drops the history of every eye
            taa._reset();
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

            // the Halton sequence (bases 2 and 3), centered on the pixel
            const radicalInverse = (index: number, base: number) => {
                let fraction = 1;
                let result = 0;
                while (index > 0) {
                    fraction /= base;
                    result += fraction * (index % base);
                    index = Math.floor(index / base);
                }
                return result - 0.5;
            };

            taa.camera = camera;
            for (let frame = 0; frame < 10; frame++) {
                // (the TAA took a sample when it was created, and one for each dimension of its texture.) The sample is scaled to the 64x64
                // texture of the camera: a pixel spans 2 / 64 in normalized device coordinates (the projection stores 32 bit floats)
                const index = ((frame + 2) % taa.samples) + 1;
                const sample = [Math.fround(radicalInverse(index, 2) / 32), Math.fround(radicalInverse(index, 3) / 32)];
                taa._updateJitter();
                const m = camera.getProjectionMatrix().m;
                expect([m[8], m[9]]).toEqual(sample);
                engine.endFrame();
            }

            taa.dispose();
        });

        it("jitters a frozen orthographic projection without accumulating the jitter, and gives its terms back once disabled", () => {
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
            camera.orthoLeft = -2;
            camera.orthoRight = 2;
            camera.orthoBottom = -1;
            camera.orthoTop = 1;
            camera.freezeProjectionMatrix(camera.getProjectionMatrix(true).clone());
            const original = camera.getProjectionMatrix().clone();
            const taa = createTAA();
            const halfPixel = 1 / 64;

            for (let frame = 0; frame < 10; frame++) {
                taa.camera = camera;
                taa._updateJitter();
                const m = camera.getProjectionMatrix().m;
                expect(Math.abs(m[12] - original.m[12])).toBeLessThanOrEqual(halfPixel + 1e-6);
                expect(Math.abs(m[13] - original.m[13])).toBeLessThanOrEqual(halfPixel + 1e-6);
                engine.endFrame();
            }

            taa.disabled = true;
            taa._updateJitter();
            expect(camera.getProjectionMatrix().asArray()).toEqual(original.asArray());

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
            const samples = new Set<string>();

            for (let frame = 0; frame < taa.samples; frame++) {
                taa.camera = left;
                taa._updateJitter();
                const leftJitter = [jitter.x, jitter.y];
                taa.camera = right;
                taa._updateJitter();
                expect([jitter.x, jitter.y]).toEqual(leftJitter);
                samples.add(leftJitter.map((value) => value.toFixed(5)).join());
                engine.endFrame();
            }

            expect(samples.size).toBe(taa.samples);

            taa.dispose();
        });

        // an eye whose viewport rounds to no pixel (its texture has no width, no height, or neither) has no pixel to jitter over
        const emptySizes: Array<[string, number, number]> = [
            ["no width", 0, 64],
            ["no height", 64, 0],
            ["no pixel", 0, 0],
        ];
        const eyeOrders: Array<[string, boolean]> = [
            ["first", true],
            ["second", false],
        ];
        const emptyEyeCases = emptySizes.flatMap(([sizeName, width, height]) =>
            eyeOrders.map(([orderName, emptyFirst]) => [`the ${orderName} eye has ${sizeName}`, width, height, emptyFirst] as [string, number, number, boolean])
        );

        it.each(emptyEyeCases)("keeps the projection of the visible eye finite and jittered, and does not jitter the empty eye, when %s", (_name, width, height, emptyFirst) => {
            const { left, right } = CreateOffAxisStereoCamera(scene);
            const [empty, visible] = emptyFirst ? [left, right] : [right, left];
            const original = new Map([left, right].map((eye) => [eye, eye.getProjectionMatrix().clone()]));
            const taa = createTAA();
            const halfPixel = 1 / 64;
            const sizeOf = (eye: Camera) => (eye === empty ? [width, height] : [64, 64]);
            const samples = new Set<string>();

            const frame = () => {
                const jitters = new Map<Camera, number[]>();
                for (const eye of [left, right]) {
                    taa.camera = eye;
                    const [eyeWidth, eyeHeight] = sizeOf(eye);
                    taa._setCameraTextureSize(eyeWidth, eyeHeight);
                    taa._updateJitter();
                    const m = eye.getProjectionMatrix().m;
                    expect(Array.from(m).every((value) => Number.isFinite(value))).toBe(true);
                    jitters.set(eye, [m[8] - original.get(eye)!.m[8], m[9] - original.get(eye)!.m[9]]);
                }
                engine.endFrame();
                return jitters;
            };

            for (let index = 0; index < taa.samples; index++) {
                const jitters = frame();
                expect(jitters.get(empty)).toEqual([0, 0]);
                const [x, y] = jitters.get(visible)!;
                expect(Math.abs(x)).toBeLessThanOrEqual(halfPixel + 1e-6);
                expect(Math.abs(y)).toBeLessThanOrEqual(halfPixel + 1e-6);
                samples.add([x, y].map((value) => value.toFixed(5)).join());
            }
            // the visible eye goes through the whole sequence
            expect(samples.size).toBe(taa.samples);

            // the empty eye gets pixels: both eyes take the same sample again, over their own pixels
            width = 32;
            height = 64;
            for (let index = 0; index < 3; index++) {
                const jitters = frame();
                const [x, y] = jitters.get(visible)!;
                expect(jitters.get(empty)![0]).toBeCloseTo(x * 2, 6);
                expect(jitters.get(empty)![1]).toBeCloseTo(y, 6);
            }

            taa.dispose();
        });

        it.each(emptySizes)("gives a reprojecting TAA a finite jitter: none over a texture with %s", (_name, width, height) => {
            const { left } = CreateOffAxisStereoCamera(scene);
            const taa = createTAA();
            taa.reprojectHistory = true;
            const jitter = (taa as unknown as { _taaMaterialManager: { jitter: { x: number; y: number } } })._taaMaterialManager.jitter;

            taa.camera = left;
            for (let frame = 0; frame < taa.samples; frame++) {
                taa._setCameraTextureSize(width, height);
                taa._updateJitter();
                expect([jitter.x, jitter.y]).toEqual([0, 0]);
                engine.endFrame();
            }
            taa._setCameraTextureSize(64, 64);
            taa._updateJitter();
            expect(Number.isFinite(jitter.x) && Number.isFinite(jitter.y)).toBe(true);
            expect(Math.abs(jitter.x) + Math.abs(jitter.y)).toBeGreaterThan(0);

            taa.dispose();
        });

        it("jitters a camera without rig over an empty texture by nothing, and over its pixels once it has some", () => {
            const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
            const taa = new ThinTAAPostProcess("taa", scene);

            taa.camera = camera;
            taa.textureWidth = 0;
            taa.textureHeight = 0;
            taa._updateJitter();
            const m = camera.getProjectionMatrix().m;
            expect([m[8], m[9]]).toEqual([0, 0]);

            taa.textureWidth = 64;
            taa.textureHeight = 64;
            for (let frame = 0; frame < 10; frame++) {
                taa._updateJitter();
                const jittered = camera.getProjectionMatrix().m;
                expect(Number.isFinite(jittered[8]) && Number.isFinite(jittered[9])).toBe(true);
                expect(Math.abs(jittered[8]) + Math.abs(jittered[9])).toBeGreaterThan(0);
                expect(Math.abs(jittered[8])).toBeLessThanOrEqual(1 / 64 + 1e-6);
                expect(Math.abs(jittered[9])).toBeLessThanOrEqual(1 / 64 + 1e-6);
                engine.endFrame();
            }

            taa.dispose();
        });

        it("allocates nothing to jitter the eyes on a steady frame, with an empty eye too", () => {
            const { left, right } = CreateOffAxisStereoCamera(scene);
            const taa = createTAA();
            const frame = () => {
                taa.camera = left;
                taa._setCameraTextureSize(0, 64);
                taa._updateJitter();
                taa.camera = right;
                taa._setCameraTextureSize(64, 64);
                taa._updateJitter();
                engine.endFrame();
            };
            frame();
            frame();

            const restore = vi.spyOn(taa, "_restoreProjection");
            const weakMapSet = vi.spyOn(WeakMap.prototype, "set");
            restore.mockClear();
            weakMapSet.mockClear();
            for (let index = 0; index < 5; index++) {
                frame();
            }
            expect(weakMapSet).not.toHaveBeenCalled();
            // (the empty eye holds no jitter to give back: one lookup per frame)
            expect(restore).toHaveBeenCalledTimes(5);
            weakMapSet.mockRestore();

            taa.dispose();
        });
    });
});
