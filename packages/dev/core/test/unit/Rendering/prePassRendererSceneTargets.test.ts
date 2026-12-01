import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import "core/Engines/Extensions/engine.multiRender";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { Constants } from "core/Engines/constants";
import { Effect } from "core/Materials/effect";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { type PrePassRenderTarget } from "core/Materials/Textures/prePassRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { type ThinTexture } from "core/Materials/Textures/thinTexture";
import { Vector3 } from "core/Maths/math.vector";
import { SSAO2RenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline";
import { type PrePassRenderer } from "core/Rendering/prePassRenderer";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Size = [width: number, height: number];

const CanvasSize: Size = [640, 360];
// the renders of the scene during which a target that no camera renders through is kept (PrePassRenderer._UnusedSceneTargetRenders)
const UnusedRenders = 100;

// The scene keeps one prepass target per size of camera output: cameras rendering to outputs of different sizes each find their
// target again in the next frame, instead of resizing (reallocating) a shared one at each camera.
describe("PrePassRenderer targets of the scene", () => {
    let engine: NullEngine;
    let scene: Scene;
    // the multi render targets created and disposed since the last call of take()
    let created: Size[];
    let disposed: Size[];
    // the multi render targets alive
    let alive: Set<RenderTargetWrapper>;
    // per camera rendered in the last frame: the framebuffer its meshes were drawn into, and the prepass target then current
    let passes: { camera: string; bound: RenderTargetWrapper; target: PrePassRenderTarget; isSceneRT: boolean }[];
    // the prepass textures that the post-processes of each camera sampled in the last frame
    let sampled: { camera: string; sampler: string; texture: InternalTexture }[];

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: CanvasSize[0], renderHeight: CanvasSize[1], textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine.getCaps().drawBuffersExtension = true;
        engine.getCaps().maxDrawBuffers = 8;
        engine._features.supportSSAO2 = true;
        created = [];
        disposed = [];
        alive = new Set();
        passes = [];
        sampled = [];

        // the null engine has no multi render target
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size: any, options: any) => {
            const wrapper = new RenderTargetWrapper(true, false, size, engine);
            wrapper.setTextures(
                Array.from({ length: options.textureCount ?? 0 }, () => {
                    const texture = new InternalTexture(engine, InternalTextureSource.MultiRenderTarget);
                    texture.width = wrapper.width;
                    texture.height = wrapper.height;
                    return texture;
                })
            );
            created.push([wrapper.width, wrapper.height]);
            alive.add(wrapper);
            const dispose = wrapper.dispose.bind(wrapper);
            wrapper.dispose = (disposeOnlyFramebuffers?: boolean) => {
                if (alive.delete(wrapper)) {
                    disposed.push([wrapper.width, wrapper.height]);
                }
                dispose(disposeOnlyFramebuffers);
            };
            return wrapper;
        });
        vi.spyOn(engine, "updateMultipleRenderTargetTextureSampleCount").mockImplementation((_wrapper, samples) => samples);
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((status) => status.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "restoreSingleAttachment").mockImplementation(() => {});
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation(() => {});

        scene = new Scene(engine);
        scene.onBeforeDrawPhaseObservable.add(() => {
            const prePass = scene.prePassRenderer!;
            passes.push({
                camera: scene.activeCamera!.name,
                bound: engine._currentRenderTarget!,
                target: prePass.getRenderTarget(),
                isSceneRT: prePass.currentRTisSceneRT,
            });
        });
        const setTexture = Effect.prototype.setTexture;
        vi.spyOn(Effect.prototype, "setTexture").mockImplementation(function (this: Effect, name: string, texture: ThinTexture | null) {
            const internal = texture?.getInternalTexture();
            if (internal && (name === "depthSampler" || name === "normalSampler")) {
                sampled.push({ camera: scene.activeCamera!.name, sampler: name, texture: internal });
            }
            setTexture.call(this, name, texture);
        });
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    const take = (list: Size[]) => list.splice(0).map((size) => size.join("x"));

    const camera = (name: string, output?: Size) => {
        const result = new FreeCamera(name, new Vector3(0, 0, -10), scene);
        if (output) {
            result.outputRenderTarget = new RenderTargetTexture(name + " output", { width: output[0], height: output[1] }, scene);
        }
        return result;
    };

    const rig = (name: string, outputs?: Size[]) => {
        const result = camera(name);
        result.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
        if (outputs) {
            result._rigCameras.forEach(
                (eye, i) => (eye.outputRenderTarget = new RenderTargetTexture(eye.name + " output", { width: outputs[i][0], height: outputs[i][1] }, scene))
            );
        }
        return result;
    };

    const frame = () => {
        passes.length = 0;
        sampled.length = 0;
        scene.render();
        engine.endFrame();
    };

    // a prepass consumer (SSAO2 samples the depth and the normals of the prepass) on every camera
    const setup = async (cameras: Camera[], options?: { linkGeometryBuffer?: boolean; rendered?: Camera[] }) => {
        scene.activeCameras = options?.rendered ?? cameras;
        const pipeline = new SSAO2RenderingPipeline("ssao", scene, 1, cameras);
        const prePass = scene.prePassRenderer!;
        if (options?.linkGeometryBuffer) {
            prePass.doNotUseGeometryRendererFallback = false;
        }
        // the effects compile asynchronously on the null engine
        frame();
        await new Promise((resolve) => setTimeout(resolve, 50));
        frame();
        frame();
        return { pipeline, prePass };
    };

    const sizesOf = (targets: Iterable<RenderTargetWrapper>) =>
        Array.from(targets, (target) => `${target.width}x${target.height}`)
            .sort()
            .join(" ");

    const sceneTargets = (prePass: PrePassRenderer) => prePass.renderTargets.filter((target) => !target.renderTargetTexture);

    const scenarios: [name: string, build: () => { cameras: Camera[]; sizes: Record<string, Size> }][] = [
        ["a camera rendering to the canvas", () => ({ cameras: [camera("canvas")], sizes: { canvas: CanvasSize } })],
        ["a camera rendering to a render target", () => ({ cameras: [camera("target", [64, 32])], sizes: { target: [64, 32] } })],
        [
            "a canvas camera alternating with a smaller render target camera",
            () => ({ cameras: [camera("canvas"), camera("target", [64, 32])], sizes: { canvas: CanvasSize, target: [64, 32] } }),
        ],
        ["two render target cameras of different sizes", () => ({ cameras: [camera("wide", [128, 96]), camera("tall", [48, 80])], sizes: { wide: [128, 96], tall: [48, 80] } })],
        ["the eyes of a rig, side by side on the canvas", () => ({ cameras: [rig("rig")], sizes: { rig_L: CanvasSize, rig_R: CanvasSize } })],
        [
            "the eyes of a rig rendering to their own targets (like an XR camera), and a spectator camera on the canvas",
            () => ({
                cameras: [
                    rig("xr", [
                        [96, 64],
                        [96, 64],
                    ]),
                    camera("spectator"),
                ],
                sizes: { xr_L: [96, 64], xr_R: [96, 64], spectator: CanvasSize },
            }),
        ],
    ];

    describe.each(scenarios)("%s", (_name, build) => {
        it("renders each camera in a target of the size of its output, kept from frame to frame, that its post-processes sample", async () => {
            const { cameras, sizes } = build();
            const { prePass } = await setup(cameras);
            const depthIndex = prePass.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE);
            const normalIndex = prePass.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE);
            const distinctSizes = new Set(Object.values(sizes).map((size) => size.join("x")));

            // one target per size, and nothing else
            expect(sizesOf(alive)).toBe(Array.from(distinctSizes).sort().join(" "));
            expect(sceneTargets(prePass).length).toBe(distinctSizes.size);
            expect(sceneTargets(prePass)).toContain(prePass.defaultRT);
            take(created);
            take(disposed);
            const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");

            const bound: RenderTargetWrapper[][] = [];
            for (let i = 0; i < 6; i++) {
                frame();
                expect(passes.map((pass) => pass.camera)).toEqual(Object.keys(sizes));
                for (const pass of passes) {
                    // the meshes of the camera are drawn into the attachments of its target, which have the size of its output
                    expect([pass.camera, pass.bound.width, pass.bound.height]).toEqual([pass.camera, ...sizes[pass.camera]]);
                    expect(pass.bound).toBe(pass.target.renderTarget);
                    expect(pass.bound.textures!.every((texture) => texture.width === pass.bound.width && texture.height === pass.bound.height)).toBe(true);
                    expect(pass.isSceneRT).toBe(true);
                    // the post-processes of the camera sample the prepass textures of that target
                    const samples = sampled.filter((sample) => sample.camera === pass.camera);
                    expect(samples.map((sample) => sample.sampler)).toEqual(expect.arrayContaining(["depthSampler", "normalSampler"]));
                    for (const sample of samples) {
                        expect(sample.texture).toBe(pass.bound.textures![sample.sampler === "depthSampler" ? depthIndex : normalIndex]);
                    }
                }
                bound.push(passes.map((pass) => pass.bound));
            }
            // steady state: each camera finds its target again, and nothing is created nor disposed, the post-process textures included
            for (const frameBound of bound) {
                expect(frameBound.every((wrapper, i) => wrapper === bound[0][i])).toBe(true);
            }
            expect(take(created)).toEqual([]);
            expect(take(disposed)).toEqual([]);
            expect(createRenderTargetTexture).not.toHaveBeenCalled();
        });

        it("keeps a single target at the size of the canvas when the geometry buffer renderer is linked", async () => {
            const { cameras, sizes } = build();
            const { prePass } = await setup(cameras, { linkGeometryBuffer: true });
            const geometryBuffer = scene.geometryBufferRenderer!.getGBuffer();

            expect(sceneTargets(prePass)).toEqual([prePass.defaultRT]);
            expect([prePass.defaultRT.getRenderWidth(), prePass.defaultRT.getRenderHeight()]).toEqual(CanvasSize);
            take(created);
            take(disposed);
            const link = vi.spyOn(geometryBuffer, "setInternalTexture");

            for (let i = 0; i < 6; i++) {
                frame();
                expect(passes.map((pass) => pass.camera)).toEqual(Object.keys(sizes));
                for (const pass of passes) {
                    expect(pass.target).toBe(prePass.defaultRT);
                    expect(pass.bound).toBe(prePass.defaultRT.renderTarget);
                }
                // the geometry buffer shares the first texture of that target
                expect(geometryBuffer.getInternalTexture()).toBe(prePass.defaultRT.getInternalTexture());
            }
            expect(take(created)).toEqual([]);
            expect(take(disposed)).toEqual([]);
            expect(link).not.toHaveBeenCalled();
        });
    });

    const frames = (count: number) => {
        for (let i = 0; i < count; i++) {
            frame();
        }
    };

    const setCanvasSize = (width: number, height: number) => {
        const options = (engine as unknown as { _options: { renderWidth: number; renderHeight: number } })._options;
        options.renderWidth = width;
        options.renderHeight = height;
    };

    it("keeps the target of a camera that is not rendered in every frame, and releases it when the camera is no longer rendered", async () => {
        const canvas = camera("canvas");
        const target = camera("target", [64, 32]);
        const { prePass } = await setup([canvas, target]);
        take(created);

        // rendered every other frame
        for (let i = 0; i < 10; i++) {
            scene.activeCameras = i % 2 ? [canvas, target] : [canvas];
            frame();
        }
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);

        // no longer rendered (removed from the active cameras, disposed, its XR session ended...): its target is kept for a while
        scene.activeCameras = [canvas];
        frames(UnusedRenders);
        expect(take(disposed)).toEqual([]);
        expect(sizesOf(alive)).toBe("640x360 64x32");
        // then released, alone
        frame();
        expect(take(disposed)).toEqual(["64x32"]);
        expect(take(created)).toEqual([]);
        expect(sceneTargets(prePass)).toEqual([prePass.defaultRT]);
        expect(passes[0].target).toBe(prePass.defaultRT);

        // rendered again
        scene.activeCameras = [canvas, target];
        frames(3);
        expect(take(created)).toEqual(["64x32"]);
        expect(take(disposed)).toEqual([]);
    });

    it("resizes in place the target of an output that is resized, like the target of the canvas", async () => {
        const canvas = camera("canvas");
        const target = camera("target", [64, 32]);
        await setup([canvas, target]);
        const targets = passes.map((pass) => pass.target);
        take(created);

        target.outputRenderTarget!.resize({ width: 80, height: 40 });
        frames(3);
        expect(take(created)).toEqual(["80x40"]);
        expect(take(disposed)).toEqual(["64x32"]);
        expect(passes.map((pass) => pass.target)).toEqual(targets);

        setCanvasSize(800, 600);
        frames(3);
        expect(take(created)).toEqual(["800x600"]);
        expect(take(disposed)).toEqual(["640x360"]);
        expect(passes.map((pass) => pass.target)).toEqual(targets);
        expect(passes.map((pass) => [pass.bound.width, pass.bound.height])).toEqual([
            [800, 600],
            [80, 40],
        ]);
    });

    it("gives the output of a camera that had none yet its own target, and releases it when the output is removed", async () => {
        const canvas = camera("canvas");
        const other = camera("other");
        const { prePass } = await setup([canvas, other]);
        expect(sizesOf(alive)).toBe("640x360");
        take(created);

        const output = new RenderTargetTexture("output", { width: 64, height: 32 }, scene);
        other.outputRenderTarget = output;
        frames(3);
        expect(take(created)).toEqual(["64x32"]);
        expect(take(disposed)).toEqual([]);
        expect(passes.map((pass) => [pass.bound.width, pass.bound.height])).toEqual([CanvasSize, [64, 32]]);

        other.outputRenderTarget = null;
        output.dispose();
        frames(UnusedRenders + 1);
        expect(take(disposed)).toEqual(["64x32"]);
        expect(take(created)).toEqual([]);
        expect(passes.map((pass) => pass.target)).toEqual([prePass.defaultRT, prePass.defaultRT]);
    });

    it("keeps the default target where the scene is rendered when no camera renders at its size anymore", async () => {
        const canvas = camera("canvas");
        const target = camera("target", [64, 32]);
        const { prePass } = await setup([canvas, target]);
        const defaultRT = prePass.defaultRT;
        expect([defaultRT.getRenderWidth(), defaultRT.getRenderHeight()]).toEqual(CanvasSize);
        take(created);

        // only the render target camera is rendered from now on: its target is not the default one
        scene.activeCameras = [target];
        frames(UnusedRenders);
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
        expect(passes[0].target).not.toBe(defaultRT);

        // the default target takes its place, and the canvas-sized textures are released
        frames(3);
        expect(take(disposed).sort()).toEqual(["640x360", "64x32"]);
        expect(take(created)).toEqual(["64x32"]);
        expect(prePass.defaultRT).toBe(defaultRT);
        expect(sceneTargets(prePass)).toEqual([defaultRT]);
        expect(passes[0].target).toBe(defaultRT);
        expect([passes[0].bound.width, passes[0].bound.height]).toEqual([64, 32]);
        expect(sampled.length).toBeGreaterThan(0);
        for (const sample of sampled) {
            expect(passes[0].bound.textures).toContain(sample.texture);
        }

        // and back to the canvas
        scene.activeCameras = [canvas];
        frames(UnusedRenders + 3);
        expect(take(created)).toEqual(["640x360", "640x360"]);
        expect(take(disposed)).toEqual(["640x360", "64x32"]);
        expect(sceneTargets(prePass)).toEqual([defaultRT]);
        expect([passes[0].bound.width, passes[0].bound.height]).toEqual(CanvasSize);
        expect(sizesOf(alive)).toBe("640x360");
    });

    it("gives the default target the size cameras last rendered at when several targets outlive it", async () => {
        const canvas = camera("canvas");
        const wide = camera("wide", [128, 96]);
        const tall = camera("tall", [48, 80]);
        const { prePass } = await setup([canvas, wide, tall]);
        expect(sizesOf(alive)).toBe("128x96 48x80 640x360");

        // the canvas camera stops first, then the first render target camera
        scene.activeCameras = [wide, tall];
        frames(UnusedRenders - 10);
        scene.activeCameras = [tall];
        frames(10);
        take(created);
        expect(take(disposed)).toEqual([]);

        frames(3);
        expect([prePass.defaultRT.getRenderWidth(), prePass.defaultRT.getRenderHeight()]).toEqual([48, 80]);
        expect(passes[0].target).toBe(prePass.defaultRT);
        expect(take(created)).toEqual(["48x80"]);
        expect(take(disposed).sort()).toEqual(["48x80", "640x360"]);

        frames(UnusedRenders);
        expect(sizesOf(alive)).toBe("48x80");
        expect(take(created)).toEqual([]);
    });

    it("reuses its targets across XR-like sessions, whose outputs are created again by each session", async () => {
        const spectator = camera("spectator");
        const xr = rig("xr");
        await setup([xr, spectator], { rendered: [spectator] });
        expect(sizesOf(alive)).toBe("640x360");
        take(created);

        const session = (size: Size) => {
            const outputs = xr._rigCameras.map((eye) => (eye.outputRenderTarget = new RenderTargetTexture(eye.name + " output", { width: size[0], height: size[1] }, scene)));
            scene.activeCameras = [xr, spectator];
            frames(4);
            expect(passes.map((pass) => [pass.camera, pass.bound.width, pass.bound.height])).toEqual([
                ["xr_L", ...size],
                ["xr_R", ...size],
                ["spectator", ...CanvasSize],
            ]);
            scene.activeCameras = [spectator];
            for (const eye of xr._rigCameras) {
                eye.outputRenderTarget = null;
            }
            for (const output of outputs) {
                output.dispose();
            }
            frames(4);
        };

        session([96, 64]);
        expect(take(created)).toEqual(["96x64"]);
        for (let i = 0; i < 5; i++) {
            session([96, 64]);
        }
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);

        // sessions of other sizes: the targets of the sizes no longer rendered are released
        session([128, 96]);
        session([48, 80]);
        expect(sizesOf(alive)).toBe("128x96 48x80 640x360 96x64");
        frames(UnusedRenders);
        expect(sizesOf(alive)).toBe("640x360");
        expect(take(created)).toEqual(["128x96", "48x80"]);
        expect(take(disposed).sort()).toEqual(["128x96", "48x80", "96x64"]);
    });

    it("releases the other targets as soon as the scene no longer renders a prepass, and all of them with the renderer", async () => {
        const cameras = [camera("canvas"), camera("target", [64, 32])];
        const { pipeline, prePass } = await setup(cameras);
        take(created);

        pipeline.dispose();
        frame();
        expect(prePass.enabled).toBe(false);
        expect(take(disposed)).toEqual(["64x32"]);
        expect(sceneTargets(prePass)).toEqual([prePass.defaultRT]);

        // enabled again
        const again = new SSAO2RenderingPipeline("ssao again", scene, 1, cameras);
        frames(4);
        expect(take(created)).toContain("64x32");
        expect(sizesOf(alive)).toBe("640x360 64x32");
        take(created);
        take(disposed);
        frames(4);
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);

        again.dispose();
        scene.disablePrePassRenderer();
        expect(alive.size).toBe(0);
    });

    it("gives every target of the scene the samples of the prepass", async () => {
        const cameras = [camera("canvas"), camera("target", [64, 32]), camera("other")];
        const { prePass } = await setup(cameras);

        prePass.samples = 4;
        expect(sceneTargets(prePass).map((target) => target.samples)).toEqual([4, 4]);
        expect(prePass.samples).toBe(4);

        cameras[2].outputRenderTarget = new RenderTargetTexture("output", { width: 48, height: 80 }, scene);
        frame();
        expect(sceneTargets(prePass).map((target) => target.samples)).toEqual([4, 4, 4]);
    });

    it("renders a camera drawing both eyes at once in the default target, whatever the size of its output", async () => {
        const canvas = camera("canvas");
        const multiview = camera("multiview", [96, 64]);
        const { prePass } = await setup([canvas, multiview], { rendered: [canvas] });
        take(created);

        vi.spyOn(multiview.outputRenderTarget!, "getViewCount").mockReturnValue(2);
        prePass._setRenderTarget(null, multiview);
        expect(prePass.getRenderTarget()).toBe(prePass.defaultRT);

        const single = camera("single");
        single._multiviewTexture = new RenderTargetTexture("multiview", { width: 96, height: 64 }, scene) as typeof single._multiviewTexture;
        prePass._setRenderTarget(null, single);
        expect(prePass.getRenderTarget()).toBe(prePass.defaultRT);

        frames(2);
        expect(take(created)).toEqual([]);
        expect([prePass.defaultRT.getRenderWidth(), prePass.defaultRT.getRenderHeight()]).toEqual(CanvasSize);
    });

    it("keeps the single target of the canvas with order independent transparency", async () => {
        const cameras = [camera("canvas"), camera("target", [64, 32])];
        const { prePass } = await setup(cameras);
        expect(sizesOf(alive)).toBe("640x360 64x32");

        // the depth peeling renderer shares the color and the depth of the default target with buffers of the size of the canvas
        scene._depthPeelingRenderer = { setPrePassRenderer: () => {}, dispose: () => {} } as unknown as typeof scene._depthPeelingRenderer;
        scene.useOrderIndependentTransparency = true;
        prePass.markAsDirty();
        frames(2);
        for (const pass of passes) {
            expect(pass.target).toBe(prePass.defaultRT);
            expect([pass.bound.width, pass.bound.height]).toEqual(CanvasSize);
        }
        frames(UnusedRenders);
        expect(sizesOf(alive)).toBe("640x360");

        scene.useOrderIndependentTransparency = false;
        scene._depthPeelingRenderer = null;
    });

    it("keeps the prepass of a render target texture apart from the targets of the scene", async () => {
        const canvas = camera("canvas");
        const { prePass } = await setup([canvas, camera("target", [64, 32])]);
        const texture = new RenderTargetTexture("texture", { width: 48, height: 24 }, scene);
        texture.renderList = [];
        texture.activeCamera = canvas;
        texture.useCameraPostProcesses = true;
        scene.customRenderTargets.push(texture);
        const during: { target: PrePassRenderTarget; sceneRT: PrePassRenderTarget; isSceneRT: boolean }[] = [];
        texture.onAfterRenderObservable.add(() => during.push({ target: prePass.getRenderTarget(), sceneRT: prePass._sceneRT, isSceneRT: prePass.currentRTisSceneRT }));
        frames(3);
        take(created);
        take(disposed);
        during.length = 0;

        frames(3);
        expect(during.length).toBe(3);
        for (const state of during) {
            // sized by the texture itself
            expect(state.target).toBe(texture._prePassRenderTarget);
            expect([state.target.getRenderWidth(), state.target.getRenderHeight()]).toEqual([48, 24]);
            expect(state.isSceneRT).toBe(false);
            expect(state.sceneRT).toBe(prePass.defaultRT);
        }
        expect(sceneTargets(prePass).length).toBe(2);
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);

        // while a camera renders the scene, the target of the scene is its own
        scene.onBeforeDrawPhaseObservable.add(() => expect(prePass._sceneRT).toBe(prePass.getRenderTarget()));
        frame();
        expect(passes.length).toBe(2);
    });

    it("renders a scene whose cameras all render to the canvas with the same engine calls as before", async () => {
        const { prePass } = await setup([camera("canvas"), camera("overlay")]);
        const defaultRT = prePass.defaultRT;
        take(created);

        // what the prepass does with its targets, in order
        const calls: string[] = [];
        const isTarget = (wrapper: unknown) => alive.has(wrapper as RenderTargetWrapper);
        const bindFramebuffer = engine.bindFramebuffer.bind(engine);
        vi.spyOn(engine, "bindFramebuffer").mockImplementation((wrapper, ...args) => {
            if (isTarget(wrapper)) {
                calls.push(`bind ${wrapper.width}x${wrapper.height}`);
            }
            bindFramebuffer(wrapper, ...args);
        });
        const clear = engine.clear.bind(engine);
        vi.spyOn(engine, "clear").mockImplementation((color, backBuffer, depth, stencil) => {
            if (isTarget(engine._currentRenderTarget)) {
                calls.push(`clear${color ? " color" : ""}${backBuffer ? " back" : ""}${depth ? " depth" : ""}${stencil ? " stencil" : ""}`);
            }
            clear(color, backBuffer, depth, stencil);
        });
        vi.mocked(engine.bindAttachments).mockImplementation((attachments) => void calls.push(`attachments ${attachments.join("")}`));
        vi.mocked(engine.restoreSingleAttachment).mockImplementation(() => void calls.push("single attachment"));
        const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");

        // each camera: the prepass is bound, its auxiliary attachments then its color and depth are cleared, the first attachment is bound
        // for the meshes, and the first post-process of the camera gets the prepass as its input (the second camera draws over the color
        // of the first one: its color is not cleared)
        const cameraCalls = (size: string, first: boolean) => [
            `bind ${size}`,
            "attachments 023",
            "clear color back",
            "attachments 100",
            first ? "clear color back depth stencil" : "clear depth stencil",
            `bind ${size}`,
        ];
        const frameCalls = (size: string) => [...cameraCalls(size, true), ...cameraCalls(size, false)];

        frames(2);
        expect(calls.splice(0)).toEqual([...frameCalls("640x360"), ...frameCalls("640x360")]);
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
        expect(createRenderTargetTexture).not.toHaveBeenCalled();

        setCanvasSize(800, 600);
        frames(2);
        expect(calls.splice(0)).toEqual([...frameCalls("800x600"), ...frameCalls("800x600")]);
        expect(take(created)).toEqual(["800x600"]);
        expect(take(disposed)).toEqual(["640x360"]);

        expect(prePass.defaultRT).toBe(defaultRT);
        expect(prePass.renderTargets).toEqual([defaultRT]);
        expect(passes.map((pass) => pass.target)).toEqual([defaultRT, defaultRT]);
    });
});
