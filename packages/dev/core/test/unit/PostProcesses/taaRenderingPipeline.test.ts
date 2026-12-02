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

// the TAA effect compiles asynchronously: the tests wait for the effect itself, for at most this long. The bound is below the timeout of
// the tests, so that a slow worker can only fail on an effect that did not get ready
const ReadyTimeout = 15000;
const TestTimeout = 20000;

// one TAA pipeline shared by several cameras (or the eyes of a rig) that render to outputs of different sizes
describe("TAARenderingPipeline shared by several cameras", { timeout: TestTimeout }, () => {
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
        scene.render();
        await vi.waitFor(() => expect(thin.isReady()).toBe(true), { timeout: ReadyTimeout, interval: 5 });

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
        // the weight of each camera's current frame, in a frame: 1 starts its accumulation again
        const factors = () => frame().map((r) => [r.camera, r.factor]);
        return { pipeline, thin, frames, created, frame, factors };
    };

    const historyTextures = (pipeline: TAARenderingPipeline, camera: Camera) => {
        const history = (pipeline as any)._histories.get(camera);
        return [history.ping, history.pong] as RenderTargetWrapper[];
    };
    const hasHistory = (pipeline: TAARenderingPipeline, camera: Camera) => (pipeline as any)._histories.has(camera) as boolean;
    const isAllocated = (target: RenderTargetWrapper) => target.texture !== null;
    const manager = () => scene.postProcessRenderPipelineManager;
    const factors = (renderings: IRendered[]) => renderings.map((r) => [r.camera, r.factor]);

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
        const { pipeline, thin, frame, factors } = await setup([a], [a, b]);
        frame();
        expect(factors()).toEqual([["canvas", thin.factor]]);
        pipeline.addCamera(b);
        expect(factors()).toEqual([
            ["canvas", thin.factor],
            ["target", 1],
        ]);
        expect(factors()).toEqual([
            ["canvas", thin.factor],
            ["target", thin.factor],
        ]);
    });

    // new history textures hold no frame of the camera: its accumulation restarts with them, and only its own
    describe("starts the accumulation of a camera again with its new history", () => {
        // [name, cameras, what replaces the history of the second camera rendered, the size of its new history]
        const replacements: [string, () => Camera[], (cameras: Camera[]) => void, number[]][] = [
            [
                "when the output of one camera is resized",
                () => [camera("canvas"), camera("target", { width: 64, height: 32 })],
                ([, b]) => b.outputRenderTarget!.resize({ width: 40, height: 24 }),
                [40, 24],
            ],
            [
                "when the output of one eye of a rig is resized, the larger one",
                () => [
                    rigEyes([
                        { width: 80, height: 48 },
                        { width: 96, height: 64 },
                    ]),
                ],
                ([rig]) => rig._rigCameras[1].outputRenderTarget!.resize({ width: 120, height: 72 }),
                [120, 72],
            ],
            [
                "when the output of one eye of a rig is resized, the smaller one",
                () => [
                    rigEyes([
                        { width: 96, height: 64 },
                        { width: 80, height: 48 },
                    ]),
                ],
                ([rig]) => rig._rigCameras[1].outputRenderTarget!.resize({ width: 40, height: 24 }),
                [40, 24],
            ],
        ];
        for (const [name, build, replace, size] of replacements) {
            it(`${name}`, async () => {
                const cameras = build();
                const { thin, created, frame } = await setup(cameras, cameras);
                frame();
                const [kept, replaced] = frame().map((r) => r.camera);
                replace(cameras);
                created.length = 0;
                const resized = frame();
                expect(resized.map((r) => [r.camera, r.factor])).toEqual([
                    [kept, thin.factor],
                    [replaced, 1],
                ]);
                expect([resized[1].read!.width, resized[1].read!.height]).toEqual(size);
                // the TAA texture of the new size, and the new history pair
                const [width, height] = size;
                expect(created).toEqual([
                    { width, height },
                    { width, height },
                    { width, height },
                ]);
                const next = frame();
                expect(next.map((r) => r.factor)).toEqual([thin.factor, thin.factor]);
                expect(next[1].read).toBe(resized[1].written!.texture);
            });
        }

        // the history of a camera is released when it is detached: attached again, it gets new textures of the same size
        const cycles: [string, (pipeline: TAARenderingPipeline, b: Camera, frame: () => unknown) => void][] = [
            [
                "when it is removed from the pipeline, then added back after some frames",
                (pipeline, b, frame) => {
                    pipeline.removeCamera(b);
                    frame();
                    frame();
                    pipeline.addCamera(b);
                },
            ],
            [
                "when it is removed from the pipeline and added back before the next frame",
                (pipeline, b) => {
                    pipeline.removeCamera(b);
                    pipeline.addCamera(b);
                },
            ],
            [
                "when it is detached with the pipeline manager, then attached again",
                (_, b, frame) => {
                    manager().detachCamerasFromRenderPipeline("taa", b);
                    frame();
                    manager().attachCamerasToRenderPipeline("taa", b);
                },
            ],
            [
                "when it is removed from the disabled pipeline, and added back once the pipeline is enabled",
                (pipeline, b, frame) => {
                    pipeline.isEnabled = false;
                    pipeline.removeCamera(b);
                    pipeline.isEnabled = true;
                    // enabling the pipeline restarts every camera: the other one accumulates again before this one comes back
                    frame();
                    frame();
                    pipeline.addCamera(b);
                },
            ],
        ];
        for (const [name, cycle] of cycles) {
            it(`${name}`, async () => {
                const a = camera("canvas");
                const b = camera("target", { width: 64, height: 32 });
                const { pipeline, thin, frame, factors } = await setup([a, b], [a, b]);
                frame();
                expect(factors()).toEqual([
                    ["canvas", thin.factor],
                    ["target", thin.factor],
                ]);
                const before = historyTextures(pipeline, b);
                cycle(pipeline, b, frame);
                // the first frame of the camera attached again does not blend its new, unwritten history; the other camera goes on
                const first = frame();
                expect(first.map((r) => [r.camera, r.factor])).toEqual([
                    ["canvas", thin.factor],
                    ["target", 1],
                ]);
                const after = historyTextures(pipeline, b);
                expect(before.some(isAllocated)).toBe(false);
                expect(after.every(isAllocated)).toBe(true);
                expect([after[0].width, after[0].height]).toEqual([64, 32]);
                // then it reads back what it wrote
                const second = frame();
                expect(second.map((r) => [r.camera, r.factor])).toEqual([
                    ["canvas", thin.factor],
                    ["target", thin.factor],
                ]);
                expect(second[1].read).toBe(first[1].written!.texture);
            });
        }

        it("when a rig goes from a single view to two eyes, and back to a single view", async () => {
            const single = camera("single");
            const { pipeline, thin, frame, factors } = await setup([single], [single]);
            frame();
            expect(factors()).toEqual([["single", thin.factor]]);
            const ofSingle = historyTextures(pipeline, single);
            single.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
            expect(factors()).toEqual([
                ["single_L", 1],
                ["single_R", 1],
            ]);
            // the rig renders its eyes: its single-view history is released, instead of being blended, stale, when it comes back
            expect(ofSingle.some(isAllocated)).toBe(false);
            expect(hasHistory(pipeline, single)).toBe(false);
            expect(factors()).toEqual([
                ["single_L", thin.factor],
                ["single_R", thin.factor],
            ]);
            const [left, right] = single._rigCameras;
            const ofEyes = [...historyTextures(pipeline, left), ...historyTextures(pipeline, right)];
            single.setCameraRigMode(Camera.RIG_MODE_NONE, {});
            // no history is left: the single view starts a new one, and its accumulation with it
            expect(ofEyes.some(isAllocated)).toBe(false);
            expect(hasHistory(pipeline, left) || hasHistory(pipeline, right) || hasHistory(pipeline, single)).toBe(false);
            // (the eyes disposed with the rig disposed the post-processes they shared with it: the pipeline is rebuilt to render the single view)
            pipeline.removeCamera(single);
            pipeline.addCamera(single);
            const first = frame();
            expect(first.map((r) => [r.camera, r.factor])).toEqual([["single", 1]]);
            expect(historyTextures(pipeline, single).every(isAllocated)).toBe(true);
            // then it reads back what it wrote
            const second = frame();
            expect(second.map((r) => [r.camera, r.factor])).toEqual([["single", thin.factor]]);
            expect(second[0].read).toBe(first[0].written!.texture);
            expect((pipeline as any)._histories.size).toBe(1);
        });

        it("when the textures are created again with a restored context, for every camera", async () => {
            const a = camera("canvas");
            const b = camera("target", { width: 64, height: 32 });
            const { thin, frame, factors } = await setup([a, b], [a, b]);
            frame();
            expect(factors().map(([, factor]) => factor)).toEqual([thin.factor, thin.factor]);
            manager()._rebuild();
            expect(factors().map(([, factor]) => factor)).toEqual([1, 1]);
            expect(factors().map(([, factor]) => factor)).toEqual([thin.factor, thin.factor]);
        });
    });

    // a canvas camera, and the camera (or the rig) the pipeline stops rendering
    const subjects: [string, () => { other: Camera; subject: Camera; rendered: () => Camera[] }][] = [
        [
            "a camera",
            () => {
                const subject = camera("target", { width: 64, height: 32 });
                return { other: camera("canvas"), subject, rendered: () => [subject] };
            },
        ],
        [
            "the eyes of a rig",
            () => {
                const subject = rigEyes([
                    { width: 96, height: 64 },
                    { width: 80, height: 48 },
                ]);
                return { other: camera("canvas"), subject, rendered: () => subject._rigCameras.slice() };
            },
        ],
    ];

    describe("releases the history of a camera detached for good", () => {
        // [name, the detach, whether the other camera is still rendered by the enabled pipeline, whether every history is released]
        const detaches: [string, (pipeline: TAARenderingPipeline, subject: Camera) => void, boolean, boolean][] = [
            // (a disposed camera disposes the post-processes it shares with the other one: the pipeline has to be rebuilt to render it)
            ["when the camera is disposed", (_, subject) => subject.dispose(), false, false],
            ["when the camera is removed from the pipeline", (pipeline, subject) => pipeline.removeCamera(subject), true, false],
            [
                "when the camera is removed from the disabled pipeline",
                (pipeline, subject) => {
                    pipeline.isEnabled = false;
                    pipeline.removeCamera(subject);
                },
                false,
                false,
            ],
            ["when the camera is detached with the pipeline manager", (_, subject) => manager().detachCamerasFromRenderPipeline("taa", subject), true, false],
            ["when the camera is detached with the pipeline manager, in an array", (_, subject) => manager().detachCamerasFromRenderPipeline("taa", [subject]), true, false],
            [
                "when the camera is detached with the pipeline manager from the disabled pipeline",
                (pipeline, subject) => {
                    pipeline.isEnabled = false;
                    manager().detachCamerasFromRenderPipeline("taa", subject);
                },
                false,
                false,
            ],
            ["when the pipeline is disposed", (pipeline) => pipeline.dispose(), false, true],
            ["when the scene is disposed", () => scene.dispose(), false, true],
        ];
        for (const [subjectName, build] of subjects) {
            for (const [name, detach, otherGoesOn, releasesAll] of detaches) {
                it(`${subjectName}, ${name}`, async () => {
                    const { other, subject, rendered } = build();
                    const { pipeline, thin, frame, factors } = await setup([other, subject], [other, subject]);
                    frame();
                    frame();
                    const keys = rendered();
                    const ofOther = historyTextures(pipeline, other);
                    const ofSubject = keys.flatMap((key) => historyTextures(pipeline, key));
                    expect(ofSubject).toHaveLength(2 * keys.length);
                    expect([...ofOther, ...ofSubject].every(isAllocated)).toBe(true);
                    detach(pipeline, subject);
                    // released at the detach itself, not at a later rebuild of the pipeline
                    expect(ofSubject.some(isAllocated)).toBe(false);
                    expect(keys.some((key) => hasHistory(pipeline, key))).toBe(false);
                    expect(ofOther.every(isAllocated)).toBe(!releasesAll);
                    // the camera that stays attached keeps its history, and goes on accumulating in it
                    expect(otherGoesOn ? factors() : null).toEqual(otherGoesOn ? [["canvas", thin.factor]] : null);
                    expect(hasHistory(pipeline, other) ? historyTextures(pipeline, other) : null).toEqual(releasesAll ? null : ofOther);
                });
            }
        }
    });

    // a camera attached with scene.postProcessRenderPipelineManager only is not in the list the pipeline attaches again when it is enabled
    describe("releases the history of a camera attached with the pipeline manager only, when the pipeline is disabled", () => {
        // [name, what follows the disable, whether the pipeline renders again]
        const toggles: [string, (pipeline: TAARenderingPipeline) => void, boolean][] = [
            ["and stays disabled", () => {}, false],
            ["then enabled", (pipeline) => (pipeline.isEnabled = true), true],
            [
                "then rebuilt when it is enabled",
                (pipeline) => {
                    pipeline.addCamera(camera("added", { width: 32, height: 32 }));
                    pipeline.isEnabled = true;
                },
                true,
            ],
        ];
        for (const [subjectName, build] of subjects) {
            for (const [name, after, rendersAgain] of toggles) {
                it(`${subjectName}, ${name}`, async () => {
                    const { other, subject, rendered } = build();
                    const { pipeline, thin, frame } = await setup([other], [other, subject]);
                    manager().attachCamerasToRenderPipeline("taa", subject);
                    frame();
                    const keys = rendered();
                    const names = keys.map((key) => key.name);
                    expect(frame().map((r) => [r.camera, r.factor])).toEqual(["canvas", ...names].map((camera) => [camera, thin.factor]));
                    const ofOther = historyTextures(pipeline, other);
                    const ofSubject = keys.flatMap((key) => historyTextures(pipeline, key));
                    expect([...ofOther, ...ofSubject].every(isAllocated)).toBe(true);
                    pipeline.isEnabled = false;
                    // released at the disable itself; the camera the pipeline lists keeps its pair
                    expect(ofSubject.some(isAllocated)).toBe(false);
                    expect(keys.some((key) => hasHistory(pipeline, key))).toBe(false);
                    expect(ofOther.every(isAllocated)).toBe(true);
                    expect((pipeline as any)._histories.size).toBe(1);
                    after(pipeline);
                    // disabled, the pipeline renders no camera
                    expect(rendersAgain ? null : frame()).toEqual(rendersAgain ? null : []);
                    if (!rendersAgain) {
                        return;
                    }
                    // enabled, the pipeline renders the camera it lists only: in the same pair, from a restarted accumulation
                    const first = frame();
                    expect(first.map((r) => [r.camera, r.factor])).toEqual([["canvas", 1]]);
                    const second = frame();
                    expect(second.map((r) => [r.camera, r.factor])).toEqual([["canvas", thin.factor]]);
                    expect(second[0].read).toBe(first[0].written!.texture);
                    const reused = historyTextures(pipeline, other);
                    expect(reused[0]).toBe(ofOther[0]);
                    expect(reused[1]).toBe(ofOther[1]);
                    expect(ofOther.every(isAllocated)).toBe(true);
                    expect((pipeline as any)._histories.size).toBe(1);
                    // attached with the manager again, the camera starts a new history
                    manager().attachCamerasToRenderPipeline("taa", subject);
                    expect(factors(frame())).toEqual([["canvas", thin.factor], ...names.map((camera) => [camera, 1])]);
                    expect(factors(frame())).toEqual(["canvas", ...names].map((camera) => [camera, thin.factor]));
                    expect(keys.flatMap((key) => historyTextures(pipeline, key)).every(isAllocated)).toBe(true);
                });
            }
        }
    });

    it("releases the histories of several cameras detached together with the pipeline manager, and of their eyes", async () => {
        const a = camera("canvas");
        const b = camera("target", { width: 64, height: 32 });
        const rig = rigEyes([
            { width: 96, height: 64 },
            { width: 80, height: 48 },
        ]);
        const { pipeline, thin, frame } = await setup([a, b, rig], [a, b, rig]);
        frame();
        frame();
        const ofA = historyTextures(pipeline, a);
        const released = [b, ...rig._rigCameras].flatMap((key) => historyTextures(pipeline, key));
        expect(released).toHaveLength(6);
        manager().detachCamerasFromRenderPipeline("taa", [b, rig]);
        expect(released.some(isAllocated)).toBe(false);
        expect((pipeline as any)._histories.size).toBe(1);
        expect(factors(frame())).toEqual([["canvas", thin.factor]]);
        expect(historyTextures(pipeline, a)[0]).toBe(ofA[0]);
        expect(ofA.every(isAllocated)).toBe(true);
    });

    describe("keeps the histories of the cameras it detaches to attach them again", () => {
        // [name, what makes the pipeline detach and attach its cameras, whether the accumulations restart (as they did with a single history)]
        const rebuilds: [string, (pipeline: TAARenderingPipeline) => void, boolean][] = [
            ["to rebuild its effects for a camera added to it", (pipeline) => pipeline.addCamera(camera("added", { width: 32, height: 32 })), false],
            [
                "to rebuild its effects for a camera removed from it",
                (pipeline) => {
                    const removed = camera("removed", { width: 32, height: 32 });
                    pipeline.addCamera(removed);
                    pipeline.removeCamera(removed);
                },
                false,
            ],
            [
                "while it is disabled",
                (pipeline) => {
                    pipeline.isEnabled = false;
                    pipeline.isEnabled = true;
                },
                true,
            ],
            [
                "while it is disabled, and rebuilds when it is enabled",
                (pipeline) => {
                    pipeline.isEnabled = false;
                    pipeline.addCamera(camera("added", { width: 32, height: 32 }));
                    pipeline.isEnabled = true;
                },
                true,
            ],
        ];
        for (const [subjectName, build] of subjects) {
            for (const [name, rebuild, restarts] of rebuilds) {
                it(`${subjectName}, ${name}`, async () => {
                    const { other, subject, rendered } = build();
                    const { pipeline, thin, frame } = await setup([other, subject], [other, subject]);
                    frame();
                    const names = frame().map((r) => r.camera);
                    const keys = [other, ...rendered()];
                    const before = keys.map((key) => historyTextures(pipeline, key));
                    rebuild(pipeline);
                    const first = frame();
                    expect(first.map((r) => [r.camera, r.factor])).toEqual(names.map((camera) => [camera, restarts ? 1 : thin.factor]));
                    expect(frame().map((r) => [r.camera, r.factor])).toEqual(names.map((camera) => [camera, thin.factor]));
                    // the same textures, still allocated, and no other history
                    expect(keys.map((key) => historyTextures(pipeline, key))).toEqual(before);
                    expect(before.flat().every(isAllocated)).toBe(true);
                    expect((pipeline as any)._histories.size).toBe(keys.length);
                });
            }
        }
    });
});
