import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { TAARenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import { type ThinTAAPostProcess } from "core/PostProcesses/thinTAAPostProcess";
import { Scene } from "core/scene";
import { vi } from "vitest";

// one TAA pipeline shared by several cameras (or the eyes of a rig) that render to outputs of different sizes
describe("TAARenderingPipeline shared by several cameras", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 256, renderHeight: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine.getCaps().texelFetch = true;
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const camera = (name: string, output?: { width: number; height: number }) => {
        const result = new FreeCamera(name, new Vector3(0, 0, -10), scene);
        if (output) {
            result.outputRenderTarget = new RenderTargetTexture(name + " output", output, scene);
        }
        return result;
    };

    const rigEyes = (outputs: { width: number; height: number }[]) => {
        const rig = camera("rig");
        rig.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
        rig._rigCameras.forEach((eye, i) => (eye.outputRenderTarget = new RenderTargetTexture(eye.name + " output", outputs[i], scene)));
        return rig;
    };

    // per camera rendered, in each frame: the history the TAA reads, the one it writes, and the weight of the current frame
    interface IRendered {
        camera: string;
        read: Nullable<InternalTexture>;
        written: Nullable<RenderTargetWrapper>;
        factor: number;
    }
    type Nullable<T> = T | null;

    const setup = async (attached: Camera[], rendered: Camera[]) => {
        scene.activeCameras = rendered;
        const pipeline = new TAARenderingPipeline("taa", scene, attached);
        // the history weight must not depend on the cameras' motion
        pipeline.disableOnCameraMove = false;
        const thin = (pipeline as any)._taaThinPostProcess as ThinTAAPostProcess;
        // the effect compiles asynchronously on the null engine
        scene.render();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(thin.isReady()).toBe(true);

        const effect = thin.drawWrapper.effect!;
        const bindTexture = vi.spyOn(effect, "_bindTexture");
        const setFloat = vi.spyOn(effect, "setFloat");
        const frames: IRendered[][] = [];
        // before its draw, the TAA bound its history and its weight (the pipeline recreates its post-process when its cameras change)
        let hooked: Nullable<PostProcess> = null;
        const hook = () => {
            const taa = (pipeline as any)._taaPostProcess as PostProcess;
            if (taa === hooked) {
                return;
            }
            hooked = taa;
            taa.onBeforeRenderObservable.add(() => {
                const history = bindTexture.mock.calls.filter((call) => call[0] === "historySampler").pop();
                const factor = setFloat.mock.calls.filter((call) => call[0] === "factor").pop();
                frames[frames.length - 1].push({
                    camera: scene.activeCamera!.name,
                    read: (history?.[1] as InternalTexture) ?? null,
                    written: taa._outputTexture,
                    factor: factor![1] as number,
                });
                bindTexture.mockClear();
                setFloat.mockClear();
            });
        };
        const created: { width: number; height: number }[] = [];
        const createRenderTargetTexture = engine.createRenderTargetTexture.bind(engine);
        vi.spyOn(engine, "createRenderTargetTexture").mockImplementation((size: any, options: any) => {
            created.push({ width: size.width, height: size.height });
            return createRenderTargetTexture(size, options);
        });
        const frame = () => {
            hook();
            frames.push([]);
            scene.render();
            return frames[frames.length - 1];
        };
        return { pipeline, thin, frames, created, frame };
    };

    const cases: [string, () => { attached: Camera[]; rendered: Camera[]; sizes: Record<string, number[]> }][] = [
        [
            "a camera rendering to the canvas only (unchanged)",
            () => {
                const a = camera("canvas");
                return { attached: [a], rendered: [a], sizes: { canvas: [256, 256] } };
            },
        ],
        [
            "a camera rendering to the canvas and a smaller render-target camera",
            () => {
                const a = camera("canvas");
                const b = camera("target", { width: 64, height: 32 });
                return { attached: [a, b], rendered: [a, b], sizes: { canvas: [256, 256], target: [64, 32] } };
            },
        ],
        [
            "two render-target cameras of different sizes",
            () => {
                const a = camera("wide", { width: 128, height: 96 });
                const b = camera("tall", { width: 48, height: 80 });
                return { attached: [a, b], rendered: [a, b], sizes: { wide: [128, 96], tall: [48, 80] } };
            },
        ],
        [
            "the eyes of a rig, rendering to targets of the same size",
            () => {
                const rig = rigEyes([
                    { width: 96, height: 64 },
                    { width: 96, height: 64 },
                ]);
                return { attached: [rig], rendered: [rig], sizes: { rig_L: [96, 64], rig_R: [96, 64] } };
            },
        ],
        [
            "the eyes of a rig, rendering to targets of different sizes",
            () => {
                const rig = rigEyes([
                    { width: 96, height: 64 },
                    { width: 80, height: 48 },
                ]);
                return { attached: [rig], rendered: [rig], sizes: { rig_L: [96, 64], rig_R: [80, 48] } };
            },
        ],
    ];

    for (const [name, build] of cases) {
        it(`keeps the history of each camera, without reallocating it: ${name}`, async () => {
            const { attached, rendered, sizes } = build();
            const { thin, created, frame } = await setup(attached, rendered);
            const names = Object.keys(sizes);
            const previous: Record<string, Nullable<RenderTargetWrapper>> = {};
            for (const rendering of frame()) {
                previous[rendering.camera] = rendering.written;
            }
            for (let i = 0; i < 6; i++) {
                const renderings = frame();
                expect(renderings.map((r) => r.camera)).toEqual(names);
                for (const rendering of renderings) {
                    // each camera reads back what it wrote in its previous frame, at the size of its output, and keeps accumulating
                    expect(rendering.read).toBe(previous[rendering.camera]!.texture);
                    expect([rendering.read!.width, rendering.read!.height]).toEqual(sizes[rendering.camera]);
                    expect(rendering.factor).toBe(thin.factor);
                    previous[rendering.camera] = rendering.written;
                }
            }
            // and the steady state allocates nothing
            expect(created).toEqual([]);
        });
    }

    it("starts the accumulation of a camera added to the shared pipeline without restarting the others", async () => {
        const a = camera("canvas");
        const b = camera("target", { width: 64, height: 32 });
        const { pipeline, thin, frame } = await setup([a], [a, b]);
        frame();
        expect(frame().map((r) => [r.camera, r.factor])).toEqual([["canvas", thin.factor]]);
        pipeline.addCamera(b);
        frame();
        expect(frame().map((r) => [r.camera, r.factor])).toEqual([
            ["canvas", thin.factor],
            ["target", thin.factor],
        ]);
    });

    it("starts the history of a camera again when its output is resized, and only that camera's", async () => {
        const a = camera("canvas");
        const b = camera("target", { width: 64, height: 32 });
        const { thin, created, frame } = await setup([a, b], [a, b]);
        frame();
        frame();
        b.outputRenderTarget!.resize({ width: 40, height: 24 });
        created.length = 0;
        const resized = frame();
        expect(resized.map((r) => [r.camera, r.factor])).toEqual([
            ["canvas", thin.factor],
            ["target", 1],
        ]);
        expect([resized[1].read!.width, resized[1].read!.height]).toEqual([40, 24]);
        // the TAA texture of the new size, and the new history pair
        expect(created).toEqual([
            { width: 40, height: 24 },
            { width: 40, height: 24 },
            { width: 40, height: 24 },
        ]);
        expect(frame().map((r) => r.factor)).toEqual([thin.factor, thin.factor]);
    });

    describe("releases the history of a camera", () => {
        const historyTextures = (pipeline: TAARenderingPipeline, camera: Camera) => {
            const history = (pipeline as any)._histories.get(camera);
            return [history.ping, history.pong] as RenderTargetWrapper[];
        };
        const isAllocated = (target: RenderTargetWrapper) => target.texture !== null;

        const lifecycles: [string, (pipeline: TAARenderingPipeline, cameras: Camera[]) => void, boolean][] = [
            ["when the camera is disposed", (_, [, b]) => b.dispose(), false],
            ["when the camera is removed from the pipeline", (pipeline, [, b]) => pipeline.removeCamera(b), false],
            ["when the pipeline is disposed", (pipeline) => pipeline.dispose(), true],
        ];
        for (const [name, release, releasesAll] of lifecycles) {
            it(`${name}`, async () => {
                const a = camera("canvas");
                const b = camera("target", { width: 64, height: 32 });
                const { pipeline, frame } = await setup([a, b], [a, b]);
                frame();
                const ofA = historyTextures(pipeline, a);
                const ofB = historyTextures(pipeline, b);
                expect([...ofA, ...ofB].every(isAllocated)).toBe(true);
                release(pipeline, [a, b]);
                expect(ofB.some(isAllocated)).toBe(false);
                expect(ofA.every(isAllocated)).toBe(!releasesAll);
                expect((pipeline as any)._histories.has(b)).toBe(false);
            });
        }

        it("of the eyes when the rig is torn down, and keeps the one of the camera that renders a single view again", async () => {
            // a single view, then two eyes (each starting its own history), then a single view again
            const single = camera("single");
            const { pipeline, thin, frame } = await setup([single], [single]);
            frame();
            const ofSingle = historyTextures(pipeline, single);
            single.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
            const eyes = frame();
            expect(eyes.map((r) => [r.camera, r.factor])).toEqual([
                ["single_L", 1],
                ["single_R", 1],
            ]);
            expect(frame().map((r) => [r.camera, r.factor])).toEqual([
                ["single_L", thin.factor],
                ["single_R", thin.factor],
            ]);
            const [left, right] = single._rigCameras;
            const ofEyes = [...historyTextures(pipeline, left), ...historyTextures(pipeline, right)];
            single.setCameraRigMode(Camera.RIG_MODE_NONE, {});
            expect(ofEyes.some(isAllocated)).toBe(false);
            expect((pipeline as any)._histories.has(left) || (pipeline as any)._histories.has(right)).toBe(false);
            // the camera itself is still attached: its single-view history is kept
            expect(ofSingle.every(isAllocated)).toBe(true);
        });
    });
});
