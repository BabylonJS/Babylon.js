import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import "core/Engines/Extensions/engine.multiRender";
import { AbstractEngine } from "core/Engines/abstractEngine";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { Constants } from "core/Engines/constants";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { Effect } from "core/Materials/effect";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { MirrorTexture } from "core/Materials/Textures/mirrorTexture";
import { type PrePassRenderTarget } from "core/Materials/Textures/prePassRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { ThinTexture } from "core/Materials/Textures/thinTexture";
import { PrePassTextureBlock } from "core/Materials/Node/Blocks/Input/prePassTextureBlock";
import { type NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { ImageProcessingPostProcess } from "core/PostProcesses/imageProcessingPostProcess";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { PostProcess } from "core/PostProcesses/postProcess";
import { type PostProcessRenderPipeline } from "core/PostProcesses/RenderPipeline/postProcessRenderPipeline";
import { SSAO2RenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline";
import { SSRRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline";
import { TAARenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import "core/Rendering/depthPeelingSceneComponent";
import "core/Rendering/prePassRendererSceneComponent";
import "core/Rendering/subSurfaceSceneComponent";
import { DepthPeelingRenderer } from "core/Rendering/depthPeelingRenderer";
// the final effect of the depth peeling renderer (it loads the shader of its thin base class)
import "core/Shaders/oitFinal.fragment";
import { PrePassRenderer } from "core/Rendering/prePassRenderer";
import { type PrePassEffectConfiguration } from "core/Rendering/prePassEffectConfiguration";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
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
        // TAA and SSR
        engine.getCaps().texelFetch = true;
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
            const dispose = wrapper.dispose;
            wrapper.dispose = (disposeOnlyFramebuffers?: boolean) => {
                if (alive.delete(wrapper)) {
                    disposed.push([wrapper.width, wrapper.height]);
                }
                dispose.call(wrapper, disposeOnlyFramebuffers);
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

    // the effects compile asynchronously on the null engine: render until the post-processes of the rendered cameras (bounded wait)
    // and the materials of the scene are ready, then render the frames in which they are first applied
    const settle = async () => {
        const postProcesses = () =>
            (scene.activeCameras ?? [])
                .flatMap((camera) => [camera, ...camera._rigCameras])
                .flatMap((camera) => camera._postProcesses)
                .filter((postProcess): postProcess is PostProcess => !!postProcess);
        await vi.waitFor(
            () => {
                frame();
                expect(postProcesses().every((postProcess) => postProcess.isReady())).toBe(true);
                expect(scene.isReady()).toBe(true);
            },
            { timeout: 5000, interval: 5 }
        );
        frame();
        frame();
    };

    // a prepass consumer (SSAO2 samples the depth and the normals of the prepass, by default) on every camera
    const setup = async (cameras: Camera[], options?: { linkGeometryBuffer?: boolean; rendered?: Camera[]; pipeline?: (cameras: Camera[]) => PostProcessRenderPipeline }) => {
        scene.activeCameras = options?.rendered ?? cameras;
        const pipeline = options?.pipeline ? options.pipeline(cameras) : new SSAO2RenderingPipeline("ssao", scene, 1, cameras);
        const prePass = scene.prePassRenderer!;
        if (options?.linkGeometryBuffer) {
            prePass.doNotUseGeometryRendererFallback = false;
        }
        await settle();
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

    // From now on, each with the camera rendered: the history textures that the TAA resolves bind, and the weight of the new frame they
    // blend with (1 ignores the history)
    const watchTaa = () => {
        const histories: { camera: string; texture: Nullable<InternalTexture> }[] = [];
        const factors: { camera: string; factor: number }[] = [];
        const bindTexture = Effect.prototype._bindTexture;
        const setFloat = Effect.prototype.setFloat;
        const spies = [
            vi.spyOn(Effect.prototype, "_bindTexture").mockImplementation(function (this: Effect, name: string, texture: Nullable<InternalTexture>) {
                if (name === "historySampler") {
                    histories.push({ camera: scene.activeCamera!.name, texture });
                }
                bindTexture.call(this, name, texture);
            }),
            vi.spyOn(Effect.prototype, "setFloat").mockImplementation(function (this: Effect, name: string, value: number) {
                if (name === "factor") {
                    factors.push({ camera: scene.activeCamera!.name, factor: value });
                }
                return setFloat.call(this, name, value);
            }),
        ];
        return {
            histories,
            factors,
            textures: () => histories.map((history) => history.texture),
            weights: () => factors.map((factor) => factor.factor),
            restore: () => spies.forEach((spy) => spy.mockRestore()),
        };
    };

    const frames = (count: number) => {
        for (let i = 0; i < count; i++) {
            frame();
        }
    };

    // the paths from the prepass renderer and its targets to a camera (not through the scene, the engine, textures, post-processes or
    // cameras, which hold cameras of their own)
    const heldReferences = (prePass: PrePassRenderer, held: Camera) => {
        const found: string[] = [];
        const visit = (value: unknown, path: string, depth: number) => {
            if (value === held) {
                found.push(path);
                return;
            }
            if (!value || typeof value !== "object" || depth === 0) {
                return;
            }
            if (value instanceof Scene || value instanceof AbstractEngine || value instanceof Camera || value instanceof ThinTexture || value instanceof PostProcess) {
                return;
            }
            for (const key of Object.keys(value)) {
                visit((value as Record<string, unknown>)[key], `${path}.${key}`, depth - 1);
            }
        };
        const visitTarget = (target: PrePassRenderTarget, path: string) => {
            for (const key of Object.keys(target)) {
                if (key !== "_scene" && key !== "_engine") {
                    visit((target as unknown as Record<string, unknown>)[key], `${path}.${key}`, 2);
                }
            }
        };
        for (const key of Object.keys(prePass)) {
            if (key !== "_scene" && key !== "_engine") {
                visit((prePass as unknown as Record<string, unknown>)[key], `prePass.${key}`, 3);
            }
        }
        prePass.renderTargets.forEach((target, i) => visitTarget(target, `renderTargets[${i}]`));
        return found;
    };

    // the paths to a camera that were not there before (heldReferences of the same camera, taken in a frame before the texture of the
    // test existed): what the prepass renderer holds of a camera for a texture, apart from what it holds of the cameras of the frame
    const heldBeyond = (prePass: PrePassRenderer, held: Camera, before: Map<Camera, string[]>) => heldReferences(prePass, held).filter((path) => !before.get(held)!.includes(path));
    const heldBefore = (prePass: PrePassRenderer, cameras: Camera[]) => new Map(cameras.map((held) => [held, heldReferences(prePass, held)]));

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
        const box = CreateBox("poolBox", { size: 1 }, scene);
        const mat = new StandardMaterial("poolMat", scene);
        box.material = mat;
        const { prePass } = await setup([canvas, target]);
        const defaultRT = prePass.defaultRT;
        expect([defaultRT.getRenderWidth(), defaultRT.getRenderHeight()]).toEqual(CanvasSize);
        take(created);

        const markDirtySpy = vi.spyOn(mat, "markAsDirty");
        const registerSpy = vi.spyOn(PostProcess.prototype, "setPrePassRenderer");

        // only the render target camera is rendered from now on: its target is not the default one
        scene.activeCameras = [target];
        frames(1);
        // Switching to a camera with matching requirements checks them once without dirtying materials;
        // subsequent steady frames and defaultRT promotion must neither rerun registration nor dirty materials.
        registerSpy.mockClear();
        frames(UnusedRenders - 1);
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
        // Pool bookkeeping and defaultRT promotion must not invalidate requirements or dirty scene materials.
        expect(markDirtySpy).not.toHaveBeenCalled();
        expect(registerSpy).not.toHaveBeenCalled();

        // and back to the canvas
        scene.activeCameras = [canvas];
        frames(2);
        registerSpy.mockClear();
        frames(UnusedRenders + 1);
        expect(take(created)).toEqual(["640x360", "640x360"]);
        expect(take(disposed)).toEqual(["640x360", "64x32"]);
        expect(sceneTargets(prePass)).toEqual([defaultRT]);
        expect([passes[0].bound.width, passes[0].bound.height]).toEqual(CanvasSize);
        expect(sizesOf(alive)).toBe("640x360");
        expect(markDirtySpy).not.toHaveBeenCalled();
        expect(registerSpy).not.toHaveBeenCalled();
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
        const { prePass } = await setup([xr, spectator], { rendered: [spectator] });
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
        // the outputs of the ended sessions are not held
        expect(sceneTargets(prePass).every((target) => target._outputs.length <= 2)).toBe(true);
        // nor are those of sessions at the size of the canvas
        for (let i = 0; i < 3; i++) {
            session(CanvasSize);
        }
        expect(prePass.defaultRT._outputs.length).toBeLessThanOrEqual(3);
        take(created);
        take(disposed);

        // sessions of other sizes: a target that no camera renders through takes the new size (resized), instead of being kept unused
        session([128, 96]);
        session([48, 80]);
        expect(sizesOf(alive)).toBe("48x80 640x360");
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

    // An update of the prepass (markAsDirty) keeps the attachments of the targets that already have the textures of the layout: the
    // same purposes, types and formats, in the same order. TextureFormats can be changed between two updates.
    describe.each([
        ["nothing", (_entry: { type: number; format: number }) => ({}), false],
        [
            "the type of a texture",
            (entry: { type: number }) => ({ type: entry.type === Constants.TEXTURETYPE_UNSIGNED_BYTE ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE }),
            true,
        ],
        [
            "the format of a texture",
            (entry: { format: number }) => ({ format: entry.format === Constants.TEXTUREFORMAT_RG ? Constants.TEXTUREFORMAT_R : Constants.TEXTUREFORMAT_RG }),
            true,
        ],
    ])("an update of the prepass that changes %s", (_name, change, rebuilt) => {
        const entry = PrePassRenderer.TextureFormats[Constants.PREPASS_DEPTH_TEXTURE_TYPE];
        const saved = { ...entry };
        afterEach(() => {
            Object.assign(entry, saved);
        });

        const descriptors = (index: number) =>
            vi
                .mocked(engine.createMultipleRenderTarget)
                .mock.calls.map(([size, options]) => [
                    (size as { width: number }).width,
                    (options as { types: number[] }).types[index],
                    (options as { formats: number[] }).formats[index],
                ]);

        it(`${rebuilt ? "rebuilds every target with the new textures" : "keeps the attachments of every target"}, also when the prepass was disabled in between`, async () => {
            const cameras = [camera("canvas"), camera("target", [64, 32])];
            const { prePass } = await setup(cameras);
            // a texture with its own prepass
            const texture = auxiliary(cameras[0]);
            scene.customRenderTargets.push(texture);
            frames(3);
            expect(texture._prePassRenderTarget!.enabled).toBe(true);
            const index = prePass.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE);
            expect(index).toBeGreaterThan(0);
            expect(alive.size).toBe(3);

            for (const disableInBetween of [false, true]) {
                const before = new Set(alive);
                const sizes = sizesOf(alive);
                const previous = { ...entry };
                if (disableInBetween) {
                    // the prepass is disabled (its targets keep their textures), then enabled again with the same purposes
                    scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline("ssao", cameras);
                    frames(2);
                    expect(prePass.enabled).toBe(false);
                    expect(alive.has(prePass.defaultRT.renderTarget!)).toBe(true);
                }
                Object.assign(entry, change(previous));
                vi.mocked(engine.createMultipleRenderTarget).mockClear();
                take(created);
                take(disposed);
                if (disableInBetween) {
                    scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline("ssao", cameras);
                    await settle();
                    expect(prePass.enabled).toBe(true);
                } else {
                    prePass.markAsDirty();
                    frame();
                }
                expect(prePass.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).toBe(index);
                if (!rebuilt) {
                    // (the other target of the scene was released with the prepass)
                    const kept = [...before].filter((wrapper) => !disableInBetween || wrapper.width !== 64);
                    expect(kept.every((wrapper) => alive.has(wrapper))).toBe(true);
                    expect(take(created)).toEqual(disableInBetween ? ["64x32"] : []);
                    expect(descriptors(index).every(([, type, format]) => type === previous.type && format === previous.format)).toBe(true);
                } else {
                    // no target is left with the previous storage
                    expect([...before].some((wrapper) => alive.has(wrapper))).toBe(false);
                    expect(sizesOf(alive)).toBe(sizes);
                    expect(descriptors(index).length).toBe(3);
                    expect(descriptors(index).every(([, type, format]) => type === entry.type && format === entry.format)).toBe(true);
                }

                // a target created afterwards for another size has the textures of the others
                vi.mocked(engine.createMultipleRenderTarget).mockClear();
                cameras[1].outputRenderTarget!.resize({ width: 48, height: 80 });
                frame();
                expect(descriptors(index)).toEqual([[48, entry.type, entry.format]]);
                cameras[1].outputRenderTarget!.resize({ width: 64, height: 32 });
                frame();

                // and an update that changes nothing keeps them all
                const rebuiltTargets = new Set(alive);
                take(created);
                take(disposed);
                prePass.markAsDirty();
                frame();
                expect(take(created)).toEqual([]);
                expect(take(disposed)).toEqual([]);
                expect([...rebuiltTargets].every((wrapper) => alive.has(wrapper))).toBe(true);
            }
        });
    });

    it("gives a target created for a new size the textures of the other targets, when TextureFormats changed without an update of the prepass", async () => {
        const entry = PrePassRenderer.TextureFormats[Constants.PREPASS_DEPTH_TEXTURE_TYPE];
        const saved = { ...entry };
        const cameras = [camera("canvas"), camera("target", [64, 32])];
        const { prePass } = await setup(cameras);
        const index = prePass.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE);
        try {
            entry.format = Constants.TEXTUREFORMAT_RG;
            const create = vi.mocked(engine.createMultipleRenderTarget);
            create.mockClear();
            cameras[1].outputRenderTarget!.resize({ width: 48, height: 80 });
            frame();
            expect(create.mock.calls.map(([, options]) => (options as { formats: number[] }).formats[index])).toEqual([saved.format]);
        } finally {
            Object.assign(entry, saved);
        }
    });

    it("applies a change of samples to the attachments that an update of the prepass keeps, and rebuilds a resized target at its new size with them", async () => {
        const cameras = [camera("canvas"), camera("target", [64, 32])];
        const { prePass } = await setup(cameras);
        const setSamples = vi.mocked(engine.updateMultipleRenderTargetTextureSampleCount);
        const withSamples = (wrapper: RenderTargetWrapper, samples: number) => setSamples.mock.calls.some((call) => call[0] === wrapper && call[1] === samples);
        const before = new Set(alive);
        take(created);
        take(disposed);

        prePass.samples = 4;
        prePass.markAsDirty();
        frame();
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
        expect(sceneTargets(prePass).map((target) => target.samples)).toEqual([4, 4]);
        expect([...before].every((wrapper) => alive.has(wrapper) && withSamples(wrapper, 4))).toBe(true);

        // the output of a camera is resized in the frame of an update that keeps the layout
        setSamples.mockClear();
        cameras[1].outputRenderTarget!.resize({ width: 80, height: 48 });
        prePass.markAsDirty();
        frame();
        expect(take(created)).toEqual(["80x48"]);
        expect(take(disposed)).toEqual(["64x32"]);
        expect([passes[1].bound.width, passes[1].bound.height]).toEqual([80, 48]);
        expect(withSamples(passes[1].bound, 4)).toBe(true);

        // and the canvas
        setSamples.mockClear();
        setCanvasSize(320, 180);
        prePass.markAsDirty();
        frame();
        expect(take(created)).toEqual(["320x180"]);
        expect(take(disposed)).toEqual(["640x360"]);
        expect([passes[0].bound.width, passes[0].bound.height]).toEqual([320, 180]);
        expect(withSamples(passes[0].bound, 4)).toBe(true);
        expect(sceneTargets(prePass).map((target) => target.samples)).toEqual([4, 4]);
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
        // the texture is rendered at the start of the frame: the target of the scene is that of the camera rendered last
        const lastTarget = passes[1].target;
        expect(lastTarget).not.toBe(prePass.defaultRT);
        for (const state of during) {
            // sized by the texture itself
            expect(state.target).toBe(texture._prePassRenderTarget);
            expect([state.target.getRenderWidth(), state.target.getRenderHeight()]).toEqual([48, 24]);
            expect(state.isSceneRT).toBe(false);
            expect(state.sceneRT).toBe(lastTarget);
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
        const bindFramebuffer = engine.bindFramebuffer;
        vi.spyOn(engine, "bindFramebuffer").mockImplementation((wrapper, ...args) => {
            if (isTarget(wrapper)) {
                calls.push(`bind ${wrapper.width}x${wrapper.height}`);
            }
            bindFramebuffer.call(engine, wrapper, ...args);
        });
        const clear = engine.clear;
        vi.spyOn(engine, "clear").mockImplementation((color, backBuffer, depth, stencil) => {
            if (isTarget(engine._currentRenderTarget)) {
                calls.push(`clear${color ? " color" : ""}${backBuffer ? " back" : ""}${depth ? " depth" : ""}${stencil ? " stencil" : ""}`);
            }
            clear.call(engine, color, backBuffer, depth, stencil);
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

    // Some consumers keep, across the cameras that share them, state sized from the prepass of the camera they process (a back depth):
    // the cameras they process keep the single target of the size of the canvas, as before. TAA keeps a history per camera: each camera
    // renders at the size of its output, with its own history. The other cameras and consumers are unaffected.
    const statefulConsumers: [name: string, pipeline: (cameras: Camera[]) => PostProcessRenderPipeline, targetSize: Size, state: { history: boolean; backDepth: boolean }][] = [
        [
            "TAA with reprojection",
            (cameras) => {
                const taa = new TAARenderingPipeline("taa", scene, cameras);
                taa.reprojectHistory = true;
                return taa;
            },
            [64, 32],
            { history: true, backDepth: false },
        ],
        [
            "TAA without reprojection, before SSAO2",
            (cameras) => {
                new TAARenderingPipeline("taa", scene, cameras);
                return new SSAO2RenderingPipeline("ssao", scene, 1, cameras);
            },
            [64, 32],
            { history: true, backDepth: false },
        ],
        [
            "SSR with automatic thickness",
            (cameras) => {
                const ssr = new SSRRenderingPipeline("ssr", scene, cameras);
                ssr.enableAutomaticThicknessComputation = true;
                return ssr;
            },
            CanvasSize,
            { history: false, backDepth: true },
        ],
        ["SSR without automatic thickness", (cameras) => new SSRRenderingPipeline("ssr", scene, cameras), [64, 32], { history: false, backDepth: false }],
    ];

    describe.each(statefulConsumers)("%s shared by a canvas camera and a smaller render target camera", (_name, pipeline, targetSize, state) => {
        it("renders the render target camera at the expected size, and reallocates nothing after warm-up", async () => {
            const cameras = [camera("canvas"), camera("target", [64, 32])];
            const { pipeline: built } = await setup(cameras, { pipeline });
            const { histories, factors } = watchTaa();
            const backDepth = built instanceof SSRRenderingPipeline ? built.backfaceDepthRenderer?.getDepthMap() : undefined;
            expect(!!backDepth).toBe(state.backDepth);
            const resizeBackDepth = vi.spyOn(backDepth ?? new RenderTargetTexture("none", 1, scene), "resize");
            const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
            take(created);
            take(disposed);

            frames(6);
            expect(passes.map((pass) => [pass.camera, pass.bound.width, pass.bound.height])).toEqual([
                ["canvas", ...CanvasSize],
                ["target", ...targetSize],
            ]);
            // nothing is reallocated: neither the prepass, nor the textures of the post-processes, nor the history or the back depth
            expect(take(created)).toEqual([]);
            expect(take(disposed)).toEqual([]);
            expect(createRenderTargetTexture).not.toHaveBeenCalled();
            expect(resizeBackDepth).not.toHaveBeenCalled();
            // the history accumulates on both cameras: each frame of each camera samples the other of its two history textures, and
            // blends it with the configured factor (the static cameras do not drop their history)
            const historyFrames = state.history ? 12 : 0;
            expect(histories.map((history) => history.camera)).toEqual(Array.from({ length: historyFrames }, (_, i) => (i % 2 ? "target" : "canvas")));
            expect(new Set(histories.map((history) => history.texture)).size).toBe(state.history ? 4 : 0);
            for (const name of ["canvas", "target"]) {
                const own = histories.filter((history) => history.camera === name).map((history) => history.texture);
                expect(new Set(own).size).toBe(state.history ? 2 : 0);
                expect(own.filter((texture, i) => i > 0 && texture === own[i - 1])).toEqual([]);
            }
            const taa = scene.postProcessRenderPipelineManager.supportedPipelines.find((supported) => supported instanceof TAARenderingPipeline);
            const factor = (taa as TAARenderingPipeline | undefined)?.factor;
            expect(factors).toEqual(histories.map((history) => ({ camera: history.camera, factor })));
        });
    });

    // The cameras drawing to the same output overlay their images there (the output is not cleared between them): they render through
    // the same target, the one the previous cameras drew into, at the size of the canvas if one of them needs it.
    const overlays: [name: string, consumers: [first: string, second: string], size: Size][] = [
        ["neither keeps shared state", ["ssao", "ssao"], [64, 32]],
        ["only the second keeps shared state (a back depth)", ["ssao", "ssr"], CanvasSize],
        ["only the first keeps shared state (a back depth)", ["ssr", "ssao"], CanvasSize],
        ["both keep shared state (a back depth)", ["ssr", "ssr"], CanvasSize],
        ["only the second keeps state per camera (a TAA history)", ["ssao", "taa"], [64, 32]],
    ];
    describe.each(overlays)("two cameras drawing to the same smaller output, when %s", (_name, consumers, size) => {
        it("renders both cameras through one target", async () => {
            const output = new RenderTargetTexture("shared output", { width: 64, height: 32 }, scene);
            const cameras = [camera("first"), camera("second")];
            cameras.forEach((overlay) => (overlay.outputRenderTarget = output));
            scene.activeCameras = cameras;
            cameras.forEach((overlay, i) => {
                switch (consumers[i]) {
                    case "ssao":
                        new SSAO2RenderingPipeline("ssao" + i, scene, 1, [overlay]);
                        break;
                    case "ssr": {
                        const ssr = new SSRRenderingPipeline("ssr" + i, scene, [overlay]);
                        ssr.enableAutomaticThicknessComputation = true;
                        break;
                    }
                    case "taa":
                        new TAARenderingPipeline("taa" + i, scene, [overlay]);
                        break;
                }
            });
            await settle();
            take(created);
            take(disposed);

            frames(3);
            expect(passes.map((pass) => [pass.camera, pass.bound.width, pass.bound.height])).toEqual([
                ["first", ...size],
                ["second", ...size],
            ]);
            expect(passes[1].target).toBe(passes[0].target);
            expect(take(created)).toEqual([]);
            expect(take(disposed)).toEqual([]);
        });
    });

    it("keeps the target of each of three cameras of different sizes rendered in turn, one per frame, from a cold start", async () => {
        const cameras = [camera("wide", [64, 32]), camera("square", [48, 48]), camera("small", [32, 16])];
        new SSAO2RenderingPipeline("ssao", scene, 1, cameras);
        let next = 0;
        const roundRobin = () => {
            scene.activeCameras = [cameras[next]];
            next = (next + 1) % cameras.length;
            frame();
        };
        // (the effects compile while the cameras are rendered in turn)
        await vi.waitFor(
            () => {
                roundRobin();
                expect(cameras.every((rendered) => rendered._postProcesses.every((postProcess) => !postProcess || postProcess.isReady()))).toBe(true);
                expect(scene.isReady()).toBe(true);
            },
            { timeout: 5000, interval: 5 }
        );
        for (let i = 0; i < cameras.length; i++) {
            roundRobin();
        }
        take(created);
        take(disposed);
        const targets = new Map<string, PrePassRenderTarget>();

        for (let i = 0; i < 4 * cameras.length; i++) {
            roundRobin();
            const [pass] = passes;
            const output = cameras.find((rendered) => rendered.name === pass.camera)!.outputRenderTarget!.renderTarget!;
            expect([pass.camera, pass.bound.width, pass.bound.height]).toEqual([pass.camera, output.width, output.height]);
            // each camera finds its target again
            if (targets.has(pass.camera)) {
                expect(pass.target).toBe(targets.get(pass.camera));
            }
            targets.set(pass.camera, pass.target);
        }
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
        expect(new Set(targets.values()).size).toBe(3);
    });

    it("forgets the outputs disposed while the other outputs of their target keep rendering through it", async () => {
        const spectator = camera("spectator");
        const transient = [camera("kept", [64, 32]), camera("transient1", [64, 32]), camera("transient2", [64, 32])];
        const { prePass } = await setup([spectator, ...transient]);
        const target = passes.find((pass) => pass.camera === "kept")!.target;
        expect(target._outputs).toEqual(transient.map((rendered) => rendered.outputRenderTarget));

        // the transient outputs go, without an output replacing them: the cameras still rendered find their targets again
        scene.activeCameras = [spectator, transient[0]];
        transient[1].outputRenderTarget!.dispose();
        transient[2].outputRenderTarget!.dispose();
        take(created);
        frame();

        expect(passes.map((pass) => pass.target)).toEqual([prePass.defaultRT, target]);
        expect(target._outputs).toEqual([transient[0].outputRenderTarget]);
        expect(take(created)).toEqual([]);
    });

    // A render target texture rendering the post-processes of a camera feeds the TAA of that camera (its history is kept per camera) from
    // a prepass of the size of the canvas, and activates it first with the input the TAA was last given. A camera rendering the scene
    // through the same TAA must feed it at the size of the canvas too, whatever the size of its output: at two sizes, the history would
    // be created again at every pass, and never blended. A texture rendering through another TAA leaves the camera at the size of its output.
    // Each case renders the camera and another offscreen camera (48x80), which the texture renders with in the last two.
    type TextureCamera = "its camera" | "no camera" | "another camera of the pipeline" | "a camera with its own pipeline";
    const sharedTaa: [name: string, output: Size | undefined, textureCamera: TextureCamera, sceneSize: Size][] = [
        ["a canvas camera, and a texture rendering with its camera", undefined, "its camera", CanvasSize],
        ["an offscreen camera, and a texture rendering with its camera", [64, 32], "its camera", CanvasSize],
        ["an offscreen camera, and a texture rendering with the camera being rendered", [64, 32], "no camera", CanvasSize],
        ["an offscreen camera, and a texture rendering with another camera of the pipeline", [64, 32], "another camera of the pipeline", CanvasSize],
        ["an offscreen camera, and a texture rendering with a camera that has its own pipeline", [64, 32], "a camera with its own pipeline", [64, 32]],
    ];

    describe.each(sharedTaa)("TAA with reprojection on %s", (_name, output, textureCamera, sceneSize) => {
        it("keeps the prepass of the texture at the size of the canvas, feeds each history at one size, and blends it after warm-up", async () => {
            const main = camera("main", output);
            const other = camera("other", [48, 80]);
            let taa!: TAARenderingPipeline;
            await setup([main, other], {
                pipeline: (cameras) => {
                    const own = textureCamera === "a camera with its own pipeline";
                    taa = new TAARenderingPipeline("taa", scene, own ? [main] : cameras);
                    taa.reprojectHistory = true;
                    if (own) {
                        new TAARenderingPipeline("other taa", scene, [other]).reprojectHistory = true;
                    }
                    return taa;
                },
            });
            const texture = new RenderTargetTexture("texture", { width: 40, height: 24 }, scene);
            texture.renderList = [];
            if (textureCamera !== "no camera") {
                texture.activeCamera = textureCamera === "its camera" ? main : other;
            }
            texture.useCameraPostProcesses = true;
            scene.customRenderTargets.push(texture);
            await settle();
            frames(4);
            const { histories, weights } = watchTaa();
            const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
            take(created);
            take(disposed);

            frames(6);
            expect(texture._prePassRenderTarget!.enabled).toBe(true);
            expect([texture._prePassRenderTarget!.getRenderWidth(), texture._prePassRenderTarget!.getRenderHeight()]).toEqual(CanvasSize);
            // the other camera renders through the TAA that the texture renders through, in every case
            expect(passes.map((pass) => [pass.camera, pass.bound.width, pass.bound.height])).toEqual([
                ["main", ...sceneSize],
                ["other", ...CanvasSize],
            ]);
            // nothing is reallocated: neither a prepass, nor the textures of the post-processes, nor a history
            expect(createRenderTargetTexture).not.toHaveBeenCalled();
            expect(take(created)).toEqual([]);
            expect(take(disposed)).toEqual([]);
            // each camera keeps its two history textures, at one size, and blends them with the configured factor
            expect(histories.length).toBe(18);
            for (const name of new Set(histories.map((history) => history.camera))) {
                const own = histories.filter((history) => history.camera === name).map((history) => history.texture);
                expect(new Set(own).size).toBeLessThanOrEqual(2);
                expect(new Set(own.map((bound) => `${bound!.width}x${bound!.height}`)).size).toBe(1);
            }
            expect(weights()).toEqual(histories.map(() => taa.factor));
        });
    });

    // The ways a render target texture gets rendered in a frame, and stops being rendered without being disposed
    type Schedule = (texture: RenderTargetTexture, owner: Camera) => () => void;
    const fromList = (list: (owner: Camera) => RenderTargetTexture[]): Schedule => {
        return (texture, owner) => {
            list(owner).push(texture);
            return () => {
                list(owner).splice(list(owner).indexOf(texture), 1);
            };
        };
    };
    // A texture that the scene schedules through a material (getRenderTargetTextures) of a mesh the cameras see, until the mesh is disabled
    const throughMaterial = (texture: RenderTargetTexture) => {
        const material = new StandardMaterial("mirror", scene);
        material.reflectionTexture = texture;
        const mesh = CreateBox("mirror", {}, scene);
        mesh.material = material;
        return () => {
            mesh.setEnabled(false);
        };
    };
    // (listed: the prepass renderer finds the texture in what the scene schedules before the cameras draw, and no longer does once it is
    // taken out)
    const schedules: [name: string, schedule: Schedule, listed: boolean][] = [
        ["the render targets of the scene", fromList(() => scene.customRenderTargets), true],
        ["the render targets of its camera", fromList((owner) => owner.customRenderTargets), true],
        [
            "the render targets of its camera added in onAfterRenderTargetsRenderObservable",
            (texture, owner) => {
                const observer = scene.onAfterRenderTargetsRenderObservable.add(() => {
                    if (owner.customRenderTargets.indexOf(texture) === -1) {
                        owner.customRenderTargets.push(texture);
                    }
                });
                return () => {
                    scene.onAfterRenderTargetsRenderObservable.remove(observer);
                    const index = owner.customRenderTargets.indexOf(texture);
                    if (index !== -1) {
                        owner.customRenderTargets.splice(index, 1);
                    }
                };
            },
            true,
        ],
        ["a material of a mesh the cameras see", throughMaterial, true],
        [
            "a render from an observer of its camera",
            (texture, owner) => {
                const observer = scene.onBeforeCameraRenderObservable.add((rendered) => {
                    if (rendered === owner) {
                        texture.render();
                    }
                });
                return () => {
                    scene.onBeforeCameraRenderObservable.remove(observer);
                };
            },
            false,
        ],
    ];

    const taaOnEach = (cameras: Camera[]) => () => {
        const pipelines = cameras.map((taaCamera, i) => new TAARenderingPipeline(`taa ${i}`, scene, [taaCamera]));
        pipelines.forEach((pipeline) => (pipeline.reprojectHistory = true));
        return pipelines[0];
    };

    // a texture rendering the post-processes of the camera drawing it
    const cameraless = () => {
        const texture = new RenderTargetTexture("texture", { width: 40, height: 24 }, scene);
        texture.renderList = [];
        texture.useCameraPostProcesses = true;
        return texture;
    };

    const auxiliary = (owner: Camera) => {
        const texture = cameraless();
        texture.activeCamera = owner;
        return texture;
    };

    const boundSizes = () => passes.map((pass) => [pass.camera, pass.bound.width, pass.bound.height]);

    // Two cameras overlaid on one output render through one target: the second does not clear the color the first drew. A texture that
    // renders with the TAA of the second camera makes both render at the size of the canvas.
    // - A texture listed in the render targets of the scene or of the second camera is known before the first camera draws: its prepass
    //   exists from then on (with the velocity texture that the reprojection of the TAA adds to the layout of every prepass target), and
    //   both cameras render at the size of the canvas from the first frame it is listed in.
    // - A texture rendered from an observer is first heard of after the first camera drew. The cameras keep, for that frame, the target
    //   the first one selected, and its attachments if the layout is unchanged. If the texture changes the layout (reprojection), every
    //   target is rebuilt, as before: the second camera then does not overlay a color that no longer exists, it clears like a first camera.
    describe.each(schedules.flatMap((schedule) => [[...schedule, false] as const, [...schedule, true] as const]))(
        "TAA on the second of two cameras drawing to one smaller output, and a texture first rendered through %s",
        (_name, schedule, listed, reprojectHistory) => {
            it(`keeps in that frame what the first camera drew for the second, and in every frame after it (reprojection: ${reprojectHistory})`, async () => {
                const output = new RenderTargetTexture("shared output", { width: 64, height: 32 }, scene);
                const cameras = [camera("first"), camera("second")];
                cameras.forEach((overlay) => (overlay.outputRenderTarget = output));
                scene.activeCameras = cameras;
                new SSAO2RenderingPipeline("ssao", scene, 1, [cameras[0]]);
                new TAARenderingPipeline("taa", scene, [cameras[1]]).reprojectHistory = reprojectHistory;
                await settle();
                expect(boundSizes()).toEqual([
                    ["first", 64, 32],
                    ["second", 64, 32],
                ]);
                const prePass = scene.prePassRenderer!;
                const clearColor = vi.spyOn(scene, "_clear");
                // per camera: the color texture its meshes are drawn into, whether it is still allocated, and the layout of the prepass
                const drawn: { color: Nullable<InternalTexture>; allocated: boolean; mrtCount: number; clears: number }[] = [];
                const observer = scene.onBeforeDrawPhaseObservable.add(() => {
                    const bound = engine._currentRenderTarget!;
                    drawn.push({ color: bound.texture, allocated: alive.has(bound), mrtCount: prePass.mrtCount, clears: clearColor.mock.calls.length });
                });

                const texture = auxiliary(cameras[1]);
                schedule(texture, cameras[1]);
                frame();
                scene.onBeforeDrawPhaseObservable.remove(observer);
                expect(texture._prePassRenderTarget).toBeTruthy();
                const lost = !listed && reprojectHistory;
                if (!lost) {
                    // the second camera draws over the color of the first: the same attachment, still allocated, not cleared in between
                    expect(passes[1].target).toBe(passes[0].target);
                    expect(passes[1].bound).toBe(passes[0].bound);
                    expect(drawn[1].color).toBe(drawn[0].color);
                    expect(drawn[1].color).toBeTruthy();
                    expect(drawn.map((draw) => draw.allocated)).toEqual([true, true]);
                    expect(drawn.map((draw) => draw.clears)).toEqual([1, 1]);
                    // the layout of the prepass was established before the first camera drew
                    expect(drawn[1].mrtCount).toBe(drawn[0].mrtCount);
                    expect(alive.has(passes[0].bound)).toBe(true);
                } else {
                    // the texture added the velocity to the layout after the first camera drew: its color is gone with the attachments
                    expect(drawn[1].mrtCount).toBe(drawn[0].mrtCount + 1);
                    expect(alive.has(passes[0].bound)).toBe(false);
                    // the second camera clears the color of its target, as a first camera does
                    expect(drawn.map((draw) => draw.clears)).toEqual([1, 2]);
                }
                // a listed texture is taken into account in the first frame it is listed in
                const first: Size = listed ? CanvasSize : [64, 32];
                expect(boundSizes()).toEqual([
                    ["first", ...first],
                    ["second", ...(lost ? CanvasSize : first)],
                ]);
                expect(clearColor).toHaveBeenCalledTimes(lost ? 2 : 1);

                if (!listed) {
                    // both cameras take the size of the canvas in the frame after the first render of the texture
                    frame();
                }
                take(created);
                take(disposed);
                // in steady frames the size is decided once per output, by the first camera drawing to it, and no prepass target is created
                const decisions = vi.spyOn(prePass as unknown as { _outputRequiresCanvasSize: () => boolean }, "_outputRequiresCanvasSize");
                const createRenderTarget = vi.spyOn(prePass, "_createRenderTarget");
                for (let i = 0; i < 6; i++) {
                    clearColor.mockClear();
                    frame();
                    expect(decisions).toHaveBeenCalledTimes(i + 1);
                    expect(passes[1].target).toBe(passes[0].target);
                    expect(passes[1].bound).toBe(passes[0].bound);
                    expect(clearColor).toHaveBeenCalledTimes(1);
                    expect(boundSizes()).toEqual([
                        ["first", ...CanvasSize],
                        ["second", ...CanvasSize],
                    ]);
                }
                expect(createRenderTarget).not.toHaveBeenCalled();
                expect(take(created)).toEqual([]);
                expect(take(disposed)).toEqual([]);
            });
        }
    );

    // A texture that is no longer rendered no longer feeds the TAA of the camera: the camera renders at the size of its output again, with
    // a stable history. A listed texture counts in exactly the frames it is listed in: taken out of the list (not disposed), it keeps its
    // prepass. A texture rendered from an observer counts from its first render until it is disposed, however long it goes without
    // rendering: nothing else tells that its renders stopped, rather than became sparse.
    describe.each(schedules)("TAA with reprojection on an offscreen camera, and a texture rendered through %s", (_name, schedule, listed) => {
        it("returns to the size of the output once the texture is no longer rendered, and to the size of the canvas when it is again", async () => {
            const main = camera("main", [64, 32]);
            const other = camera("other", [48, 80]);
            let taa!: TAARenderingPipeline;
            const { prePass } = await setup([main, other], {
                pipeline: (cameras) => {
                    taa = new TAARenderingPipeline("taa", scene, [cameras[0]]);
                    taa.reprojectHistory = true;
                    return taa;
                },
            });
            let texture = auxiliary(main);
            let unschedule = schedule(texture, main);
            await settle();
            frames(4);
            expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);

            for (let round = 0; round < 2; round++) {
                unschedule();
                if (!listed) {
                    // no longer rendered, but not disposed: it still counts, longer than an unused target of the scene is kept
                    for (let i = 0; i < UnusedRenders + 10; i++) {
                        frame();
                        expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
                    }
                    const target = texture._prePassRenderTarget;
                    texture.dispose();
                    expect(prePass.renderTargets).not.toContain(target);
                }
                frame();
                if (schedule === throughMaterial) {
                    // the other camera saw the mesh too, in the previous frame: for the camera drawn before it, the texture counts for
                    // one more frame (only the other camera tells, when it is rendered, that it no longer schedules it)
                    expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
                    frame();
                }
                if (listed) {
                    expect(prePass.renderTargets).toContain(texture._prePassRenderTarget);
                }
                expect(boundSizes()[0]).toEqual(["main", 64, 32]);
                frames(3);
                const watched = watchTaa();
                const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
                take(created);
                take(disposed);
                for (let i = 0; i < 6; i++) {
                    frame();
                    expect(boundSizes()[0]).toEqual(["main", 64, 32]);
                }
                // nothing is reallocated, and the history of the camera is blended at one size
                expect(createRenderTargetTexture).not.toHaveBeenCalled();
                expect(take(created)).toEqual([]);
                expect(take(disposed)).toEqual([]);
                expect(watched.textures().length).toBe(6);
                expect(new Set(watched.textures()).size).toBe(2);
                expect(new Set(watched.textures().map((bound) => `${bound!.width}x${bound!.height}`))).toEqual(new Set(["64x32"]));
                expect(watched.weights()).toEqual(watched.textures().map(() => taa.factor));
                watched.restore();
                createRenderTargetTexture.mockRestore();

                // from the first frame the texture (another one, after a disposal) is rendered in again
                if (!listed) {
                    texture = auxiliary(main);
                }
                unschedule = schedule(texture, main);
                for (let i = 0; i < 6; i++) {
                    frame();
                    expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
                }
            }
        });
    });

    // A texture rendered by hand, less often than every frame and with the default refresh rate: the camera whose TAA it renders keeps
    // the size of the canvas between its renders, and one history.
    it.each([
        ["every third frame", 3, 4],
        ["every fortieth frame", 40, 2],
        // (longer than the renders during which an unused target of the scene is kept)
        ["every hundred and fiftieth frame", 150, 2],
    ])("keeps the size and the TAA history of a camera whose TAA a texture renders from an observer %s", async (_name, period, cycles) => {
        const main = camera("main", [64, 32]);
        let taa!: TAARenderingPipeline;
        await setup([main, camera("other", [48, 80])], {
            pipeline: (cameras) => {
                taa = new TAARenderingPipeline("taa", scene, [cameras[0]]);
                taa.reprojectHistory = true;
                return taa;
            },
        });
        const texture = auxiliary(main);
        expect(texture.refreshRate).toBe(1);
        let frameIndex = 0;
        const rendered = vi.fn();
        texture.onAfterRenderObservable.add(rendered);
        scene.onBeforeCameraRenderObservable.add((camera) => {
            if (camera === main && frameIndex++ % period === 0) {
                texture.render();
            }
        });
        await settle();
        // (the target of the size of the output of the camera, which it no longer renders through, is released; the next frame renders the texture)
        frames(UnusedRenders + 2);
        while (frameIndex % period !== 0) {
            frame();
        }
        rendered.mockClear();
        const watched = watchTaa();
        const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
        take(created);
        take(disposed);

        for (let i = 0; i < period * cycles; i++) {
            frame();
            expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
        }
        expect(rendered).toHaveBeenCalledTimes(cycles);
        // the camera and the texture feed one history, at one size, blended with the configured factor in every pass
        expect(watched.textures().length).toBe(period * cycles + cycles);
        expect(new Set(watched.textures()).size).toBe(2);
        expect(new Set(watched.textures().map((bound) => `${bound!.width}x${bound!.height}`))).toEqual(new Set([CanvasSize.join("x")]));
        expect(watched.weights()).toEqual(watched.textures().map(() => taa.factor));
        expect(createRenderTargetTexture).not.toHaveBeenCalled();
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
    });

    it.each([
        ["listed in the render targets of the scene", (texture: RenderTargetTexture) => scene.customRenderTargets.push(texture)],
        ["scheduled through a material", throughMaterial],
        ["listed in the render targets of the camera", (texture: RenderTargetTexture) => scene.activeCameras![0].customRenderTargets.push(texture)],
    ])("keeps at the size of the canvas a camera whose TAA a texture %s renders too, every third frame", async (_name, schedule) => {
        const main = camera("main", [64, 32]);
        await setup([main, camera("other", [48, 80])], {
            pipeline: (cameras) => {
                const taa = new TAARenderingPipeline("taa", scene, [cameras[0]]);
                taa.reprojectHistory = true;
                return taa;
            },
        });
        const texture = auxiliary(main);
        texture.refreshRate = 3;
        const rendered = vi.fn();
        texture.onAfterRenderObservable.add(rendered);
        // (only the camera whose TAA it renders sees the mesh of the material)
        scene.activeCameras![1].layerMask = 0x10000000;
        schedule(texture);
        await settle();
        frames(3);
        rendered.mockClear();
        take(created);
        take(disposed);

        for (let i = 0; i < 9; i++) {
            frame();
            expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
        }
        expect(rendered).toHaveBeenCalledTimes(3);
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
    });

    // A texture rendered once (REFRESHRATE_RENDER_ONCE) can stay listed to keep its result: once it has rendered, it no longer feeds the
    // TAA of the camera, which renders at the size of its output again. Resetting its refresh counter makes it render, and count, again.
    describe.each([
        ["the render targets of the scene", () => scene.customRenderTargets],
        ["the render targets of its camera", (owner: Camera) => owner.customRenderTargets],
    ])("TAA with reprojection on an offscreen camera, and a texture rendered once through %s", (_name, list) => {
        it("returns to the size of the output after its render while it stays listed, and counts again when its refresh counter is reset", async () => {
            const main = camera("main", [64, 32]);
            let taa!: TAARenderingPipeline;
            const { prePass } = await setup([main, camera("other", [48, 80])], {
                pipeline: (cameras) => {
                    taa = new TAARenderingPipeline("taa", scene, [cameras[0]]);
                    taa.reprojectHistory = true;
                    return taa;
                },
            });
            const texture = auxiliary(main);
            texture.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            const rendered = vi.fn();
            texture.onAfterRenderObservable.add(rendered);
            list(main).push(texture);

            for (let round = 0; round < 2; round++) {
                rendered.mockClear();
                // the frame of its render: the texture and the camera feed the TAA at the size of the canvas
                frame();
                expect(rendered).toHaveBeenCalledTimes(1);
                expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
                frames(3);
                expect(list(main)).toContain(texture);
                expect(prePass.renderTargets).toContain(texture._prePassRenderTarget);
                expect(boundSizes()[0]).toEqual(["main", 64, 32]);

                const watched = watchTaa();
                take(created);
                take(disposed);
                for (let i = 0; i < 6; i++) {
                    frame();
                    expect(boundSizes()[0]).toEqual(["main", 64, 32]);
                }
                expect(rendered).toHaveBeenCalledTimes(1);
                expect(new Set(watched.textures()).size).toBe(2);
                expect(new Set(watched.textures().map((bound) => `${bound!.width}x${bound!.height}`))).toEqual(new Set(["64x32"]));
                expect(take(created)).toEqual([]);
                expect(take(disposed)).toEqual([]);
                watched.restore();

                texture.resetRefreshCounter();
            }
        });
    });

    // A texture in the render targets of a camera, without a camera of its own, renders with that camera. Its prepass, created before the
    // cameras draw, takes its layout from the post-processes of that camera, not from those of the first camera of the scene.
    it("gives the prepass of a texture listed by the second camera, without a camera of its own, the layout of the TAA of that camera from its first frame", async () => {
        const first = camera("first", [64, 32]);
        const second = camera("second", [48, 80]);
        scene.activeCameras = [first, second];
        new SSAO2RenderingPipeline("ssao", scene, 1, [first]);
        new TAARenderingPipeline("taa", scene, [second]).reprojectHistory = true;
        const prePass = scene.prePassRenderer!;
        await settle();
        // the layout of the targets of the scene comes from the first camera: no velocity until the texture renders the TAA
        expect(prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE)).toBe(-1);

        const texture = cameraless();
        expect(texture.activeCamera).toBeFalsy();
        const velocities: { camera: string; texture: Nullable<ThinTexture> | undefined }[] = [];
        // (setTexture is already spied on, see beforeEach)
        const setTexture = vi.mocked(Effect.prototype.setTexture);
        const sample = setTexture.getMockImplementation()!;
        setTexture.mockImplementation(function (this: Effect, name: string, bound: Nullable<ThinTexture>) {
            if (name === "velocitySampler") {
                velocities.push({ camera: scene.activeCamera!.name, texture: bound });
            }
            sample.call(this, name, bound);
        });
        const layouts: number[] = [];
        texture.onBeforeRenderObservable.add(() => layouts.push(prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE)));
        second.customRenderTargets.push(texture);

        for (let i = 0; i < 3; i++) {
            velocities.length = 0;
            frame();
            // from the first frame the texture is listed in, before any camera draws, the prepass has the velocity that the TAA samples
            const velocityIndex = prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE);
            expect(velocityIndex).not.toBe(-1);
            expect(layouts[i]).toBe(velocityIndex);
            expect(velocities.length).toBeGreaterThan(0);
            expect(velocities.every((velocity) => velocity.camera === "second" && !!velocity.texture)).toBe(true);
            expect(velocities.map((velocity) => velocity.texture)).toContain(texture._prePassRenderTarget!.textures[velocityIndex]);
        }
    });

    // A texture without a camera of its own takes the layout of the post-processes of every camera scheduling it: when a second camera
    // starts scheduling it (listing it, or seeing the mesh of its material), its prepass gets the velocity of the TAA of that camera from
    // that frame. In steady frames, the layout is not updated.
    describe.each([
        ["listed in the render targets of", "list"],
        ["scheduled through a material of a mesh seen by", "material"],
    ])("a texture %s the first camera, then also the second camera", (_name, route) => {
        it("gives its prepass the layout of the TAA of the second camera from the frame it starts scheduling it", async () => {
            const first = camera("first", [64, 32]);
            const second = camera("second", [48, 80]);
            scene.activeCameras = [first, second];
            new SSAO2RenderingPipeline("ssao", scene, 1, [first]);
            new TAARenderingPipeline("taa", scene, [second]).reprojectHistory = true;
            const prePass = scene.prePassRenderer!;
            await settle();
            const texture = cameraless();
            const seenBySecond = second.layerMask;
            if (route === "list") {
                first.customRenderTargets.push(texture);
            } else {
                second.layerMask = 0x10000000;
                throughMaterial(texture);
            }
            frames(3);
            // the layout comes from the first camera, which has no TAA
            expect(prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE)).toBe(-1);
            const update = vi.spyOn(prePass as unknown as { _update: () => void }, "_update");
            frames(3);
            expect(update).not.toHaveBeenCalled();

            const velocities: { camera: string; texture: Nullable<ThinTexture> | undefined }[] = [];
            // (setTexture is already spied on, see beforeEach)
            const setTexture = vi.mocked(Effect.prototype.setTexture);
            const sample = setTexture.getMockImplementation()!;
            setTexture.mockImplementation(function (this: Effect, name: string, bound: Nullable<ThinTexture>) {
                if (name === "velocitySampler") {
                    velocities.push({ camera: scene.activeCamera!.name, texture: bound });
                }
                sample.call(this, name, bound);
            });
            const rendered: { camera: string; velocityIndex: number }[] = [];
            texture.onBeforeRenderObservable.add(() =>
                rendered.push({ camera: scene.activeCamera!.name, velocityIndex: prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE) })
            );
            if (route === "list") {
                second.customRenderTargets.push(texture);
            } else {
                second.layerMask = seenBySecond;
            }
            for (let i = 0; i < 3; i++) {
                velocities.length = 0;
                rendered.length = 0;
                frame();
                // from that frame, before the texture renders in the pass of the second camera, its prepass has the velocity of the TAA
                // (a material schedules it for the second camera when that camera is rendered: in that frame, after the first camera
                // rendered it)
                const velocityIndex = prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE);
                expect(velocityIndex).not.toBe(-1);
                expect(rendered).toEqual([
                    { camera: "first", velocityIndex: route === "material" && i === 0 ? -1 : velocityIndex },
                    { camera: "second", velocityIndex },
                ]);
                expect(velocities.map((velocity) => velocity.texture)).toContain(texture._prePassRenderTarget!.textures[velocityIndex]);
                expect(velocities.every((velocity) => velocity.camera === "second" && !!velocity.texture)).toBe(true);
            }
            update.mockClear();
            frames(3);
            expect(update).not.toHaveBeenCalled();
        });
    });

    // The same texture, with a TAA on each camera: only the camera it renders with keeps the size of the canvas.
    it.each([
        ["the first", 0],
        ["the second", 1],
    ])("keeps at the size of the canvas only the camera whose render targets list a texture without a camera of its own: %s", async (_name, owner) => {
        const cameras = [camera("first", [64, 32]), camera("second", [48, 80])];
        await setup(cameras, {
            pipeline: () => {
                new TAARenderingPipeline("first taa", scene, [cameras[0]]).reprojectHistory = true;
                const taa = new TAARenderingPipeline("second taa", scene, [cameras[1]]);
                taa.reprojectHistory = true;
                return taa;
            },
        });
        const texture = cameraless();
        cameras[owner].customRenderTargets.push(texture);
        await settle();
        for (let i = 0; i < 3; i++) {
            frame();
            expect(boundSizes()).toEqual([
                ["first", ...(owner === 0 ? CanvasSize : [64, 32])],
                ["second", ...(owner === 1 ? CanvasSize : [48, 80])],
            ]);
        }
    });

    // The render targets of a rig camera are rendered with each of its eyes, with the TAA of that eye
    // (only the eye whose render targets list it, or that sees the mesh of a material scheduling it, renders it: the other eye keeps the
    // size of the canvas too, as the eyes share the post-process of the TAA, whose textures follow the size of its input)
    it.each([
        ["the rig camera lists it", "rig", ["xr_L", "xr_R"]],
        ["its right eye lists it", "eye", ["xr_R"]],
        ["a material of a mesh only its right eye sees schedules it", "material", ["xr_R"]],
        ["its right eye renders it by hand", "hand", ["xr_R"]],
    ])(
        "keeps at the size of the canvas the eyes of a rig camera that render a texture without a camera of its own, not another camera: %s",
        async (_name, route, renderingEyes) => {
            const xr = rig("xr", [
                [96, 64],
                [96, 64],
            ]);
            const spectator = camera("spectator", [48, 80]);
            await setup([xr, spectator], {
                pipeline: () => {
                    new TAARenderingPipeline("spectator taa", scene, [spectator]).reprojectHistory = true;
                    const taa = new TAARenderingPipeline("xr taa", scene, [xr]);
                    taa.reprojectHistory = true;
                    return taa;
                },
            });
            const texture = cameraless();
            if (route === "rig") {
                xr.customRenderTargets.push(texture);
            } else if (route === "eye") {
                xr._rigCameras[1].customRenderTargets.push(texture);
            } else if (route === "hand") {
                scene.onBeforeCameraRenderObservable.add((rendered) => rendered === xr._rigCameras[1] && texture.render());
            } else {
                xr._rigCameras[0].layerMask = 0x10000000;
                spectator.layerMask = 0x10000000;
                throughMaterial(texture);
            }
            await settle();
            const rendered: string[] = [];
            texture.onAfterRenderObservable.add(() => rendered.push(scene.activeCamera!.name));
            for (let i = 0; i < 3; i++) {
                rendered.length = 0;
                frame();
                expect(rendered).toEqual(renderingEyes);
                expect(boundSizes()).toEqual([
                    ["xr_L", ...CanvasSize],
                    ["xr_R", ...CanvasSize],
                    ["spectator", 48, 80],
                ]);
            }
        }
    );

    // A texture without a camera of its own that two cameras render (both list it, or both see a mesh whose material schedules it) renders
    // once per camera, with the post-processes of the camera drawing it, whichever camera found it first. Every camera whose TAA it renders
    // keeps the size of the canvas, and its prepass keeps one size in both passes: the canvas, as one of the cameras rendering it has TAA.
    // When both cameras list it, a camera without a post-process using the prepass draws it as without a prepass.
    const sharedRoutes: [name: string, share: (texture: RenderTargetTexture, cameras: Camera[]) => void][] = [
        ["the render targets of both cameras", (texture, cameras) => cameras.forEach((shared) => shared.customRenderTargets.push(texture))],
        ["a material of a mesh both cameras see", (texture) => throughMaterial(texture)],
    ];
    const taaOn: [name: string, cameras: number[]][] = [
        ["both cameras", [0, 1]],
        ["the first camera", [0]],
        ["the second camera", [1]],
    ];
    describe.each(sharedRoutes.flatMap(([route, share]) => taaOn.map(([taa, withTaa]) => [route, taa, share, withTaa] as const)))(
        "a texture that two cameras render through %s, with TAA on %s",
        (route, _taa, share, withTaa) => {
            it("renders it with the post-processes of the camera drawing it, and sizes the cameras and its prepass with every camera rendering it", async () => {
                const cameras = [camera("first", [64, 32]), camera("second", [48, 80])];
                await setup(cameras, {
                    pipeline: () => {
                        if (!withTaa.includes(0)) {
                            // (the prepass of the scene is set up with the post-processes of the first camera)
                            new SSAO2RenderingPipeline("ssao", scene, 1, [cameras[0]]);
                        }
                        const pipelines = withTaa.map((index) => new TAARenderingPipeline(`taa ${index}`, scene, [cameras[index]]));
                        pipelines.forEach((pipeline) => (pipeline.reprojectHistory = true));
                        return pipelines[0];
                    },
                });
                const prePass = scene.prePassRenderer!;
                const texture = new RenderTargetTexture("shared", { width: 40, height: 24 }, scene);
                texture.renderList = [];
                texture.useCameraPostProcesses = true;
                share(texture, cameras);
                await settle();
                frames(4);
                // per render of the texture: the camera drawing it, whether it draws with its prepass, the post-processes set up for its
                // prepass, the one given its prepass as input, and the size of its prepass
                const renders: { camera: string; prePass: boolean; chain: PostProcess[]; input: Nullable<PostProcess>; size: string }[] = [];
                texture.onAfterRenderObservable.add(() => {
                    const target = texture._prePassRenderTarget!;
                    renders.push({
                        camera: scene.activeCamera!.name,
                        prePass: target.enabled,
                        chain: (prePass as unknown as { _postProcessesSourceForThisPass: PostProcess[] })._postProcessesSourceForThisPass.slice(),
                        input: target._outputPostProcess,
                        size: `${target.getRenderWidth()}x${target.getRenderHeight()}`,
                    });
                });
                const { histories } = watchTaa();
                const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
                take(created);
                take(disposed);

                for (let i = 0; i < 6; i++) {
                    frame();
                    expect(boundSizes()).toEqual([
                        ["first", ...(withTaa.includes(0) ? CanvasSize : [64, 32])],
                        ["second", ...(withTaa.includes(1) ? CanvasSize : [48, 80])],
                    ]);
                }
                expect(renders.map((render) => render.camera)).toEqual(Array.from({ length: 6 }, () => ["first", "second"]).flat());
                for (const render of renders) {
                    const drawing = cameras.find((candidate) => candidate.name === render.camera)!;
                    const other = cameras.find((candidate) => candidate !== drawing)!;
                    const usesPrePass = drawing._postProcesses.some((postProcess) => !!postProcess?._prePassEffectConfiguration);
                    expect(render.prePass).toBe(usesPrePass || route !== "the render targets of both cameras");
                    if (!render.prePass) {
                        continue;
                    }
                    expect(render.chain).toEqual(drawing._postProcesses.filter((postProcess) => !!postProcess));
                    if (render.input) {
                        expect(other._postProcesses).not.toContain(render.input);
                    }
                    if (drawing._postProcesses.length) {
                        expect(render.input).toBeTruthy();
                    }
                }
                expect(new Set(renders.map((render) => render.size))).toEqual(new Set([CanvasSize.join("x")]));
                // nothing is reallocated, and each camera with TAA feeds its history at one size
                expect(createRenderTargetTexture).not.toHaveBeenCalled();
                expect(take(created)).toEqual([]);
                expect(take(disposed)).toEqual([]);
                for (const index of withTaa) {
                    const own = histories.filter((history) => history.camera === cameras[index].name).map((history) => history.texture);
                    expect(own.length).toBe(12);
                    expect(new Set(own).size).toBe(2);
                    expect(new Set(own.map((bound) => `${bound!.width}x${bound!.height}`))).toEqual(new Set([CanvasSize.join("x")]));
                }
            });
        }
    );

    // A texture without a camera or post-processes of its own that the render targets of two cameras list is drawn by each of them, with the
    // post-processes of that camera. Its prepass has the layout of both, and is used only for the draws of a camera whose post-processes use
    // it: the other camera draws it as without a prepass, into the texture itself, not into a prepass target that nothing reads.
    describe("a texture that the render targets of two cameras list", () => {
        // a post-process using the depth and the normals of the prepass, as SSAO2 does (without sampling them, which a camera other than the
        // first could not do with the prepass of the scene)
        const effect = (owner: Camera) => {
            const postProcess = new PassPostProcess(`${owner.name} effect`, 1, owner);
            postProcess._prePassEffectConfiguration = {
                name: "depthAndNormals",
                enabled: false,
                texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE, Constants.PREPASS_NORMAL_TEXTURE_TYPE],
            };
            return postProcess;
        };

        type Draw = { camera: string; into: "prepass" | "texture" | "other"; attachments: boolean };
        // per draw of the box by the texture: whether image processing is applied by post-process
        let applyByPostProcess: { camera: string; value: boolean }[] = [];

        // the cameras, and the texture listed by those given, drawing a box (with a standard material, or the one given); each draw of the box
        // by the texture is recorded
        const start = async (rendered: Camera[], listing: Camera[], material?: Material) => {
            scene.activeCameras = rendered;
            const prePass = scene.enablePrePassRenderer()!;
            const box = CreateBox("drawn", {}, scene);
            box.material = material ?? new StandardMaterial("drawn", scene);
            const texture = cameraless();
            texture.renderList = [box];
            listing.forEach((owner) => owner.customRenderTargets.push(texture));
            let drawing = false;
            texture.onBeforeRenderObservable.add(() => (drawing = true));
            texture.onAfterRenderObservable.add(() => (drawing = false));
            const draws: Draw[] = [];
            box.onBeforeRenderObservable.add(() => {
                if (drawing) {
                    applyByPostProcess.push({ camera: scene.activeCamera!.name, value: scene.imageProcessingConfiguration.applyByPostProcess });
                    const bound = engine._currentRenderTarget;
                    draws.push({
                        camera: scene.activeCamera!.name,
                        into: bound === texture._prePassRenderTarget!.renderTarget ? "prepass" : bound === texture.renderTarget ? "texture" : "other",
                        attachments: prePass.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1 && prePass.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
                    });
                }
            });
            await settle();
            // (the draws of the frames to come)
            const next = (count = 2) => {
                draws.length = 0;
                applyByPostProcess = [];
                frames(count);
                return draws.slice();
            };
            return { prePass, texture, box, next };
        };

        // the draws of a frame, for the cameras drawing it in turn, given those whose post-processes use the prepass
        const frameOf = (drawing: Camera[], withEffect: Camera[]): Draw[] =>
            drawing.map((drawer) => ({
                camera: drawer.name,
                into: withEffect.includes(drawer) ? "prepass" : "texture",
                attachments: withEffect.length > 0,
            }));

        it.each([
            ["the first", [0]],
            ["the second", [1]],
        ])("draws it with its prepass only for the camera with a prepass effect, %s, frame after frame, without rebuilding the prepass", async (_name, withEffect) => {
            const cameras = [camera("first"), camera("second")];
            const effects = withEffect.map((index) => cameras[index]);
            effects.forEach(effect);
            const { box, next } = await start(cameras, cameras);
            take(created);
            take(disposed);
            const markAsDirty = vi.spyOn(box.material!, "markAsDirty");

            const frame = frameOf(cameras, effects);
            expect(next(3)).toEqual([...frame, ...frame, ...frame]);
            // (the attachments and the material state stay from draw to draw)
            expect(take(created)).toEqual([]);
            expect(take(disposed)).toEqual([]);
            expect(markAsDirty.mock.calls.filter(([flag]) => flag === Material.PrePassDirtyFlag)).toEqual([]);
        });

        it("follows the cameras that list it and their post-processes", async () => {
            const [first, second] = [camera("first"), camera("second")];
            const firstEffect = effect(first);
            const { texture, next } = await start([first, second], [first, second]);
            expect(next()).toEqual([...frameOf([first, second], [first]), ...frameOf([first, second], [first])]);

            // no longer listed by the second camera: the first one draws it with its prepass
            second.customRenderTargets.length = 0;
            expect(next()).toEqual([...frameOf([first], [first]), ...frameOf([first], [first])]);

            // listed again
            second.customRenderTargets.push(texture);
            expect(next()).toEqual([...frameOf([first, second], [first]), ...frameOf([first, second], [first])]);

            // a prepass effect attached to the second camera
            effect(second);
            expect(next()).toEqual([...frameOf([first, second], [first, second]), ...frameOf([first, second], [first, second])]);

            // the effect of the first camera disposed
            firstEffect.dispose(first);
            expect(next()).toEqual([...frameOf([first, second], [second]), ...frameOf([first, second], [second])]);

            // no longer listed by the second camera, the only one with an effect: the prepass of the texture is disabled
            second.customRenderTargets.length = 0;
            expect(next()).toEqual([...frameOf([first], []), ...frameOf([first], [])]);
            expect(texture._prePassRenderTarget!.enabled).toBe(false);

            texture.dispose();
            expect(next()).toEqual([]);
        });

        // A camera whose TAA keeps a history without reprojecting it needs no prepass effect, but its history has the size of its input: drawn
        // through the prepass, at the size of the canvas as the scene is, the history is kept from draw to draw and accumulates.
        it("draws it with its prepass for a camera whose TAA keeps a history without reprojection, which accumulates without reallocation", async () => {
            const [first, second] = [camera("first"), camera("second")];
            effect(first);
            new TAARenderingPipeline("taa", scene, [second]).reprojectHistory = false;
            const { next } = await start([first, second], [first, second]);
            next(2);
            const { factors } = watchTaa();
            const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");

            const frame = frameOf([first, second], [first, second]);
            expect(next(3)).toEqual([...frame, ...frame, ...frame]);
            expect(createRenderTargetTexture).not.toHaveBeenCalled();
            // (a resolve per draw of the texture and per render of the camera, each blending with its history)
            const weights = factors.filter((factor) => factor.camera === "second").map((factor) => factor.factor);
            expect(weights.length).toBe(6);
            expect(weights.every((weight) => weight < 1)).toBe(true);
        });

        // A camera drawing it without the prepass sets whether image processing is applied by post-process for its draw, as a draw with the
        // prepass does: by its materials, unless the camera has an image processing post-process.
        it.each([
            ["the camera without a prepass effect", 1],
            ["the camera with the prepass effect", 0],
        ])("applies image processing for each draw as the post-processes of the camera drawing it need, with image processing on %s", async (_name, withImageProcessing) => {
            const cameras = [camera("first"), camera("second")];
            effect(cameras[0]);
            new ImageProcessingPostProcess("imageProcessing", 1, cameras[withImageProcessing]);
            const { next } = await start(cameras, cameras);

            // (the second camera draws it into the input of its image processing post-process, if it has one)
            const frame = frameOf(cameras, [cameras[0]]).map((draw, index) => (index === withImageProcessing && index === 1 ? { ...draw, into: "other" as const } : draw));
            expect(next(2)).toEqual([...frame, ...frame]);
            const applied = cameras.map((drawer, index) => ({ camera: drawer.name, value: index === withImageProcessing }));
            expect(applyByPostProcess).toEqual([...applied, ...applied]);
        });

        // The subsurface scattering of a material composes every draw with the prepass of the texture: a camera without a prepass effect draws it
        // with its prepass too, so that the scattering applies to its draw.
        it("draws it with its prepass for every camera when the subsurface scattering of a material composes it", async () => {
            const cameras = [camera("first"), camera("second")];
            effect(cameras[0]);
            const material = new PBRMaterial("scattering", scene);
            material.subSurface.isScatteringEnabled = true;
            const { prePass, texture, next } = await start(cameras, cameras, material);

            const frame = frameOf(cameras, cameras);
            expect(next(2)).toEqual([...frame, ...frame]);
            const composition = texture._prePassRenderTarget!._beforeCompositionPostProcesses;
            expect(composition).toEqual([scene.subSurfaceConfiguration!.postProcess]);

            // without scattering, only the camera with the prepass effect draws it with its prepass; with scattering again, both do
            // (setting it marks the submeshes of the material as dirty, not the prepass)
            material.subSurface.isScatteringEnabled = false;
            prePass.markAsDirty();
            const withoutScattering = frameOf(cameras, [cameras[0]]);
            expect(next(2)).toEqual([...withoutScattering, ...withoutScattering]);
            expect(composition).toEqual([]);
            material.subSurface.isScatteringEnabled = true;
            prePass.markAsDirty();
            expect(next(2)).toEqual([...frame, ...frame]);
        });

        // A draw whose clear selected it without the prepass draws without it: the texture, or the input of the first post-process of the
        // camera, was prepared and cleared for it, and the prepass target was not. An observer of the image processing setting that the draw
        // sets can attach a prepass effect to the camera, and update the prepass: the camera draws it with its prepass from its next draw.
        it.each([
            ["attaches a prepass effect to the camera drawing it", false],
            ["attaches a prepass effect to the camera drawing it and updates the prepass", true],
        ])("draws it into what was cleared for the draw when an observer of the image processing setting %s", async (_name, update) => {
            const cameras = [camera("first"), camera("second")];
            effect(cameras[0]);
            new ImageProcessingPostProcess("imageProcessing", 1, cameras[1]);
            const { prePass, texture, box, next } = await start(cameras, cameras);
            // the framebuffer bound when the texture clears, and when it draws the box, for each draw by the second camera
            const cleared: Nullable<RenderTargetWrapper>[] = [];
            const drawnInto: Nullable<RenderTargetWrapper>[] = [];
            texture.onClearObservable.add((clearing) => {
                if (scene.activeCamera === cameras[1]) {
                    cleared.push(clearing._currentRenderTarget);
                }
                clearing.clear(scene.clearColor, true, true, true);
            });
            box.onBeforeRenderObservable.add(() => {
                if (scene.activeCamera === cameras[1] && cleared.length > drawnInto.length) {
                    drawnInto.push(engine._currentRenderTarget);
                }
            });
            let attached = false;
            scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
                if (!attached && scene.activeCamera === cameras[1] && cleared.length > drawnInto.length) {
                    attached = true;
                    effect(cameras[1]);
                    if (update) {
                        prePass.update();
                    }
                }
            });

            // (the second camera draws it into the input of its image processing post-process)
            const withoutEffect = frameOf(cameras, [cameras[0]]).map((draw, index) => (index === 1 ? { ...draw, into: "other" as const } : draw));
            expect(next(1)).toEqual(withoutEffect);
            expect(attached).toBe(true);
            expect(drawnInto).toHaveLength(1);
            expect(drawnInto[0]).toBe(cleared[0]);
            expect(drawnInto[0]).not.toBe(texture._prePassRenderTarget!.renderTarget);

            expect(next(1)).toEqual(frameOf(cameras, cameras));
            expect(drawnInto[1]).toBe(texture._prePassRenderTarget!.renderTarget);
            expect(drawnInto[1]).toBe(cleared[1]);
        });

        it("keeps the setting of its object renderer for a draw without the prepass of a texture that disables image processing", async () => {
            const cameras = [camera("first"), camera("second")];
            effect(cameras[0]);
            const { texture, next } = await start(cameras, cameras);
            texture.disableImageProcessing = true;

            expect(next(1)).toEqual(frameOf(cameras, [cameras[0]]));
            expect(applyByPostProcess[1]).toEqual({ camera: "second", value: true });
        });

        // A texture given post-processes of its own prepares its frame with them, before it clears, even once it has none left: its prepass
        // keeps the state of the last update, as on its own.
        it.each(["removePostProcess", "clearPostProcesses"])("keeps the state of the last update once its own post-process is taken out with %s", async (takeOut) => {
            const cameras = [camera("first"), camera("second")];
            effect(cameras[0]);
            const { texture, next } = await start(cameras, cameras);
            const own = new PassPostProcess("own", 1, null, undefined, engine);
            texture.addPostProcess(own);
            if (takeOut === "removePostProcess") {
                texture.removePostProcess(own);
            } else {
                texture.clearPostProcesses();
            }

            const frame = frameOf(cameras, cameras).map((draw) => ({ ...draw, attachments: true }));
            expect(next(2)).toEqual([...frame, ...frame]);
        });

        it("draws it with the prepass of a camera listing it that an observer of the check after the render targets adds, from that frame", async () => {
            const [first, added] = [camera("first"), camera("added")];
            effect(added);
            const { prePass, texture, next } = await start([first], [first, added]);
            expect(next()).toEqual([...frameOf([first], []), ...frameOf([first], [])]);

            // (the camera is added after the cameras' render targets were planned for the frame)
            const updateForFrame = prePass._updateForFrame;
            const check = vi.spyOn(prePass, "_updateForFrame").mockImplementation((...args) => {
                updateForFrame.apply(prePass, args);
                if (scene.activeCameras!.length === 1) {
                    scene.activeCameras = [first, added];
                }
            });
            expect(next(1)).toEqual(frameOf([first, added], [added]));
            expect(check).toHaveBeenCalled();
            expect(next(1)).toEqual(frameOf([first, added], [added]));
            expect(texture._prePassRenderTarget!.enabled).toBe(true);
        });
    });

    // The prepass renderer plans with the cameras that schedule the render target textures in a render of the scene: once a texture is no
    // longer scheduled (taken out of its list, its mesh disabled) but kept for its result, no camera is held for it anymore, whatever
    // post-processes it renders.
    type Owner = "the scene" | "a camera" | "a rig camera" | "an eye of a rig camera" | "a material of a mesh an eye sees";
    const owners: Owner[] = ["the scene", "a camera", "a rig camera", "an eye of a rig camera", "a material of a mesh an eye sees"];
    describe.each(owners.flatMap((owner) => [[owner, "its own post-processes"] as const, [owner, "the post-processes of its camera"] as const]))(
        "a texture scheduled by %s, rendering %s",
        (owner, postProcesses) => {
            it("holds no camera for it once it is no longer scheduled, without being disposed", async () => {
                const xr = rig("xr", [
                    [96, 64],
                    [96, 64],
                ]);
                const spectator = camera("spectator", [48, 80]);
                const { prePass } = await setup([xr, spectator]);
                const before = heldBefore(prePass, [xr, ...xr._rigCameras, spectator]);
                const eye = xr._rigCameras[0];
                const texture = new RenderTargetTexture("kept", { width: 40, height: 24 }, scene);
                texture.renderList = [];
                if (postProcesses === "its own post-processes") {
                    texture.addPostProcess(new PassPostProcess("own", 1, null, undefined, engine));
                } else {
                    texture.useCameraPostProcesses = true;
                }
                let unschedule: () => void;
                if (owner === "a material of a mesh an eye sees") {
                    // (only the left eye sees the mesh)
                    xr._rigCameras[1].layerMask = 0x10000000;
                    spectator.layerMask = 0x10000000;
                    unschedule = throughMaterial(texture);
                } else {
                    const list = owner === "the scene" ? scene.customRenderTargets : (owner === "a camera" ? spectator : owner === "a rig camera" ? xr : eye).customRenderTargets;
                    unschedule = fromList(() => list)(texture, spectator);
                }
                await settle();
                frames(2);
                expect(texture._prePassRenderTarget).toBeTruthy();
                const scheduler = owner === "a camera" ? spectator : owner === "a rig camera" ? xr : eye;
                if (owner !== "the scene") {
                    // (while it is scheduled, the camera scheduling it is part of the plan)
                    expect(heldBeyond(prePass, scheduler, before)).not.toEqual([]);
                }

                unschedule();
                frames(2);
                expect(prePass.renderTargets).toContain(texture._prePassRenderTarget);
                for (const held of [xr, ...xr._rigCameras, spectator]) {
                    expect(heldBeyond(prePass, held, before)).toEqual([]);
                }
            });
        }
    );

    // A texture rendered once (REFRESHRATE_RENDER_ONCE) stops counting once it has rendered, whether a camera lists it or a material
    // schedules it. Under snapshot rendering, the recorded frame renders it again in every frame: it keeps counting.
    describe.each([
        ["the render targets of the scene", (texture: RenderTargetTexture) => scene.customRenderTargets.push(texture)],
        ["the render targets of its camera", (texture: RenderTargetTexture, owner: Camera) => owner.customRenderTargets.push(texture)],
        ["a material of a mesh its camera sees", (texture: RenderTargetTexture) => throughMaterial(texture)],
    ])("TAA with reprojection on an offscreen camera, and a texture rendered once through %s", (_name, schedule) => {
        it.each([false, true])("counts it after its render only under snapshot rendering (snapshot rendering: %s)", async (snapshot) => {
            const main = camera("main", [64, 32]);
            const other = camera("other", [48, 80]);
            await setup([main, other], {
                pipeline: (cameras) => {
                    const taa = new TAARenderingPipeline("taa", scene, [cameras[0]]);
                    taa.reprojectHistory = true;
                    return taa;
                },
            });
            other.layerMask = 0x10000000;
            const texture = auxiliary(main);
            texture.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            const rendered = vi.fn();
            texture.onAfterRenderObservable.add(rendered);
            schedule(texture, main);
            frame();
            expect(rendered).toHaveBeenCalledTimes(1);
            expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
            // (only the prepass renderer sees snapshot rendering: the null engine renders no recorded frame)
            const internals = scene.prePassRenderer as unknown as { _engine: AbstractEngine };
            internals._engine = new Proxy(engine, { get: (target, key) => (key === "snapshotRendering" ? snapshot : Reflect.get(target, key, target)) });
            for (let i = 0; i < 4; i++) {
                frame();
                expect(boundSizes()[0]).toEqual(["main", ...(snapshot ? CanvasSize : [64, 32])]);
            }
            expect(rendered).toHaveBeenCalledTimes(1);
        });
    });

    // A frame graph renders the scene without the stages of the cameras: the prepass renderer plans nothing, and holds no camera, also
    // after cameras scheduled textures in the frames rendered without it. The texture renders with the post-processes of its camera.
    it("holds no camera when a frame graph renders the scene, and renders a listed texture with its camera", async () => {
        const main = camera("main", [64, 32]);
        const { prePass } = await setup([main, camera("other", [48, 80])]);
        const before = heldBefore(prePass, [main]);
        const texture = auxiliary(main);
        main.customRenderTargets.push(texture);
        frames(2);
        expect(heldBeyond(prePass, main, before)).not.toEqual([]);

        const frameGraph = new FrameGraph(scene);
        await frameGraph.buildAsync();
        scene.frameGraph = frameGraph;
        main.customRenderTargets.length = 0;
        scene.customRenderTargets.push(texture);
        const renders: { camera: string; chain: PostProcess[] }[] = [];
        texture.onAfterRenderObservable.add(() => {
            renders.push({
                camera: scene.activeCamera!.name,
                chain: (prePass as unknown as { _postProcessesSourceForThisPass: PostProcess[] })._postProcessesSourceForThisPass.slice(),
            });
        });
        frames(3);
        expect(renders.map((render) => render.camera)).toEqual(["main", "main", "main"]);
        expect(renders.every((render) => render.chain.length > 0 && render.chain.every((postProcess) => main._postProcesses.includes(postProcess)))).toBe(true);
        expect(heldBeyond(prePass, main, before)).toEqual([]);
        scene.frameGraph = null;
        frameGraph.dispose();
    });

    // The selection of the target of a camera runs for every camera of every frame (twice per frame for the eyes of an XR camera): in
    // steady frames it allocates nothing, and only reads the prepass targets of the render target textures for a camera whose
    // post-processes keep state per camera (a TAA history) and whose output does not have the size of the canvas.
    it.each([
        ["no camera has TAA", false, 0, "scene"],
        ["the spectator, on the canvas, has TAA", true, 0, "scene"],
        ["the spectator has TAA, and the texture is in the render targets of the XR camera", true, 0, "xr"],
        ["the spectator has TAA, and the texture is in the render targets of an eye of the XR camera", true, 0, "eye"],
        ["the spectator has TAA, and a material of a mesh the cameras see schedules the texture", true, 0, "material"],
    ])("does not read the prepass targets of the render target textures to select the target of a camera, when %s", async (_name, withTaa, reads, listedIn) => {
        const xr = rig("xr", [
            [96, 64],
            [96, 64],
        ]);
        const spectator = camera("spectator");
        const { prePass } = await setup([xr, spectator]);
        if (withTaa) {
            new TAARenderingPipeline("taa", scene, [spectator]).reprojectHistory = true;
        }
        // a texture rendered in every frame, with its own prepass
        const texture = auxiliary(spectator);
        if (listedIn === "material") {
            throughMaterial(texture);
        } else {
            (listedIn === "scene" ? scene : listedIn === "xr" ? xr : xr._rigCameras[1]).customRenderTargets.push(texture);
        }
        await settle();
        frames(3);
        expect(passes.map((pass) => pass.camera)).toEqual(["xr_L", "xr_R", "spectator"]);
        expect(texture._prePassRenderTarget).toBeTruthy();
        const createRenderTarget = vi.spyOn(prePass, "_createRenderTarget");
        const schedule = vi.spyOn(prePass as unknown as { _planRenderTargets: () => void }, "_planRenderTargets");
        const gather = vi.spyOn(prePass, "_gatherRenderTargets");
        const update = vi.spyOn(prePass as unknown as { _update: () => void }, "_update");
        // the arrays of the planned textures, reused from render to render
        const plan = (prePass as unknown as { _plan: Record<"targets" | "cameras" | "last" | "listedLast" | "gatheredLast", unknown[]> })._plan;
        const scheduledArrays = () => new Set([plan.targets, plan.cameras, plan.last, plan.listedLast, plan.gatheredLast]);
        const arraysBefore = scheduledArrays();
        const capacities = () => [...scheduledArrays()].map((array) => array.length).sort();
        const capacitiesBefore = capacities();
        const internals = prePass as unknown as { _getSceneTarget: (camera: Camera) => PrePassRenderTarget; _cameraRequiresCanvasSize: (camera: Camera) => boolean };
        const select = internals._getSceneTarget;
        let listReads = 0;
        let selecting = false;
        const getSceneTarget = vi.spyOn(internals, "_getSceneTarget").mockImplementation((rendered) => {
            selecting = true;
            try {
                return select.call(prePass, rendered);
            } finally {
                selecting = false;
            }
        });
        const scans = vi.spyOn(internals, "_cameraRequiresCanvasSize");
        const list = prePass.renderTargets;
        prePass.renderTargets = new Proxy(list, {
            get(target, key, receiver) {
                if (selecting) {
                    listReads++;
                }
                return Reflect.get(target, key, receiver);
            },
        });
        take(created);
        take(disposed);

        frames(5);
        prePass.renderTargets = list;
        expect(getSceneTarget).toHaveBeenCalledTimes(15);
        expect(listReads).toBe(reads);
        // (each eye checks the post-processes of its own camera: its output has another size than the canvas)
        expect(scans).toHaveBeenCalledTimes(5 * 2);
        // the listed textures are looked up once per render of the scene, the other scheduled ones once per camera, their prepass targets
        // exist, the layout of the prepass is not updated, and the arrays of the scheduled textures are reused, without growing
        expect(schedule).toHaveBeenCalledTimes(5);
        expect(gather).toHaveBeenCalledTimes(15);
        expect(update).not.toHaveBeenCalled();
        expect(scheduledArrays()).toEqual(arraysBefore);
        expect(capacities()).toEqual(capacitiesBefore);
        expect(createRenderTarget).not.toHaveBeenCalled();
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
    });

    describe.each([
        ["resized together", 0, 2],
        ["resized one frame apart", 1, 3],
    ])("two outputs of the same size %s, like the eyes of an XR camera, with a spectator on the canvas", (_name, stagger, bound) => {
        it("holds a bounded number of targets", async () => {
            const spectator = camera("spectator");
            const left = camera("left", [96, 64]);
            const right = camera("right", [96, 64]);
            await setup([spectator, left, right]);
            expect(sizesOf(alive)).toBe("640x360 96x64");
            let maxAlive = 0;

            for (let i = 1; i <= 2 * UnusedRenders; i++) {
                const size = { width: 96 + 2 * i, height: 64 + i };
                left.outputRenderTarget!.resize(size);
                if (stagger) {
                    frame();
                    maxAlive = Math.max(maxAlive, alive.size);
                }
                right.outputRenderTarget!.resize(size);
                frame();
                maxAlive = Math.max(maxAlive, alive.size);
                expect(passes.map((pass) => [pass.camera, pass.bound.width, pass.bound.height])).toEqual([
                    ["spectator", ...CanvasSize],
                    ["left", size.width, size.height],
                    ["right", size.width, size.height],
                ]);
                // the eyes share a target
                expect(passes[1].target).toBe(passes[2].target);
            }
            expect(maxAlive).toBeLessThanOrEqual(bound);
        });
    });

    it("renders a camera drawing both eyes at once in a target of the size of the canvas, after the default target went to an offscreen output", async () => {
        // the render target camera is rendered first: the default target takes the size of its output
        const target = camera("target", [64, 32]);
        const multiview = camera("multiview", [96, 64]);
        vi.spyOn(multiview.outputRenderTarget!, "getViewCount").mockReturnValue(2);
        const { prePass } = await setup([target, multiview]);
        expect(passes[0].target).toBe(prePass.defaultRT);
        take(created);
        take(disposed);

        const bound: RenderTargetWrapper[][] = [];
        for (let i = 0; i < 4; i++) {
            frame();
            expect(passes.map((pass) => [pass.camera, pass.bound.width, pass.bound.height])).toEqual([
                ["target", 64, 32],
                ["multiview", ...CanvasSize],
            ]);
            bound.push(passes.map((pass) => pass.bound));
        }
        // each keeps its target: nothing is resized back and forth
        for (const frameBound of bound) {
            expect(frameBound).toEqual(bound[0]);
        }
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);

        // both targets are in use: neither is released
        frames(UnusedRenders + 1);
        expect(take(disposed)).toEqual([]);
        expect(sizesOf(alive)).toBe("640x360 64x32");

        // a camera rendering to a multiview texture also gets the target of the canvas
        const single = camera("single");
        single._multiviewTexture = new RenderTargetTexture("multiview", { width: 96, height: 64 }, scene) as typeof single._multiviewTexture;
        prePass._setRenderTarget(null, single);
        expect([prePass.getRenderTarget().getRenderWidth(), prePass.getRenderTarget().getRenderHeight()]).toEqual(CanvasSize);
        expect(prePass.getRenderTarget()).toBe(passes[1].target);
    });

    it("keeps the prepass of a smaller render target texture at the size of the canvas with order independent transparency", async () => {
        const canvas = camera("canvas");
        const { prePass } = await setup([canvas]);
        // the null engine creates no raw internal texture (the depth peeling renderer creates its buffers with them)
        vi.spyOn(engine, "_createInternalTexture").mockImplementation((size: any) => {
            const texture = new InternalTexture(engine, InternalTextureSource.Unknown);
            texture.width = size.width ?? size;
            texture.height = size.height ?? size;
            texture.isReady = true;
            return texture;
        });
        // nor the blending states it sets
        (engine as unknown as { setAlphaEquation: () => void }).setAlphaEquation ??= () => {};
        vi.spyOn(engine, "applyStates").mockImplementation(() => {});
        scene.useOrderIndependentTransparency = true;
        const peeling = scene.depthPeelingRenderer!;
        expect(peeling).toBeInstanceOf(DepthPeelingRenderer);
        const material = new StandardMaterial("transparent", scene);
        material.alpha = 0.5;
        const box = CreateBox("box", {}, scene);
        box.material = material;
        const texture = new RenderTargetTexture("texture", { width: 64, height: 32 }, scene);
        texture.renderList = [box];
        texture.activeCamera = canvas;
        // its own prepass, for the post-processes of the camera
        texture.useCameraPostProcesses = true;
        scene.customRenderTargets.push(texture);
        await settle();
        const render = vi.spyOn(peeling, "render");
        const createTextures = vi.spyOn(peeling as unknown as { _createTextures: () => void }, "_createTextures");
        take(created);
        take(disposed);

        frames(4);
        // the transparent meshes of both passes are peeled
        expect(render.mock.calls.length).toBeGreaterThanOrEqual(8);
        // the prepass of the texture has the size of the canvas, like the buffers of the depth peeling renderer, which are not rebuilt
        expect([texture._prePassRenderTarget!.getRenderWidth(), texture._prePassRenderTarget!.getRenderHeight()]).toEqual(CanvasSize);
        expect(createTextures).not.toHaveBeenCalled();
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
        expect(sceneTargets(prePass)).toEqual([prePass.defaultRT]);

        // without order independent transparency, the texture sizes its prepass again
        scene.useOrderIndependentTransparency = false;
        frames(2);
        expect([texture._prePassRenderTarget!.getRenderWidth(), texture._prePassRenderTarget!.getRenderHeight()]).toEqual([64, 32]);
    });

    it.each([
        ["canvas", "target"],
        ["target", "canvas"],
    ])("binds to an auxiliary pass at the start of a frame the prepass of the camera rendered last (%s then %s)", async (first, last) => {
        const cameras: Record<string, Camera> = { canvas: camera("canvas"), target: camera("target", [64, 32]) };
        const { prePass } = await setup([cameras[first], cameras[last]]);
        const depthIndex = prePass.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE);
        // a node material sampling the depth of the prepass, bound while a scene render target texture with its own prepass is rendered
        const block = new PrePassTextureBlock("prePass");
        vi.spyOn(block.depth, "isConnected", "get").mockReturnValue(true);
        (block as unknown as { _depthSamplerName: string })._depthSamplerName = "prePassDepth";
        const nodeMaterial = { getScene: () => scene } as unknown as NodeMaterial;
        const texture = new RenderTargetTexture("auxiliary", { width: 48, height: 24 }, scene);
        texture.renderList = [];
        texture.activeCamera = cameras[last];
        scene.customRenderTargets.push(texture);
        const bound: InternalTexture[] = [];
        const effect = { setTexture: (_name: string, sampled: ThinTexture) => bound.push(sampled.getInternalTexture()!) } as unknown as Effect;
        texture.onAfterRenderObservable.add(() => block.bind(effect, nodeMaterial));
        frames(2);
        bound.length = 0;

        frames(3);
        // what the single target of the scene held then: the prepass of the camera rendered last, in the previous frame
        const lastTarget = passes[1].target;
        expect(passes[1].camera).toBe(last);
        expect(bound.length).toBe(3);
        expect(bound.every((texture) => texture === lastTarget.textures[depthIndex].getInternalTexture())).toBe(true);
        expect([bound[0].width, bound[0].height]).toEqual(last === "canvas" ? CanvasSize : [64, 32]);
    });

    // A texture without a camera of its own, rendered by hand, renders the TAA of the camera rendering it, here the first one: only that camera
    // keeps the size of the canvas. Once a camera lists it, it counts with that camera.
    it("counts a texture rendered by hand with the camera rendering it, then listed by a camera, with that camera only", async () => {
        const cameras = [camera("first", [64, 32]), camera("second", [48, 80])];
        await setup(cameras, { pipeline: taaOnEach(cameras) });
        const texture = cameraless();
        const observer = scene.onBeforeCameraRenderObservable.add((rendered) => rendered === cameras[0] && texture.render());
        await settle();
        expect(boundSizes()).toEqual([
            ["first", ...CanvasSize],
            ["second", 48, 80],
        ]);

        scene.onBeforeCameraRenderObservable.remove(observer);
        cameras[0].customRenderTargets.push(texture);
        for (let i = 0; i < 3; i++) {
            frame();
            expect(boundSizes()).toEqual([
                ["first", ...CanvasSize],
                ["second", 48, 80],
            ]);
        }
    });

    // A rig camera renders its list with each of its eyes: the prepass of a texture without a camera of its own keeps the size of the canvas
    // in the renders of every eye when a post-process of one of the eyes keeps state sized from its input, instead of alternating sizes.
    it("keeps at the size of the canvas, for every eye, the prepass of a texture that a rig camera lists when one eye keeps sized state", async () => {
        const xr = rig("xr", [
            [96, 64],
            [96, 64],
        ]);
        await setup([xr]);
        // (state kept per camera, like a TAA history, on the right eye only)
        new PassPostProcess("per camera state", 1, xr._rigCameras[1])._prePassSizedState = "perCamera";
        const texture = cameraless();
        xr.customRenderTargets.push(texture);
        const renders: string[] = [];
        texture.onAfterRenderObservable.add(() =>
            renders.push(`${scene.activeCamera!.name} ${texture._prePassRenderTarget!.getRenderWidth()}x${texture._prePassRenderTarget!.getRenderHeight()}`)
        );
        await settle();
        take(created);
        take(disposed);
        renders.length = 0;
        frames(3);
        expect(renders).toEqual(Array.from({ length: 3 }, () => [`xr_L ${CanvasSize.join("x")}`, `xr_R ${CanvasSize.join("x")}`]).flat());
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
    });

    // A texture of the render targets of the scene, also rendered by hand between the cameras, counts in exactly the frames it is listed in
    it("does not count a texture of the render targets of the scene after it is taken out, when it was also rendered by hand in the frame", async () => {
        const main = camera("main", [64, 32]);
        const other = camera("other", [48, 80]);
        await setup([main, other], { pipeline: taaOnEach([main]) });
        const texture = auxiliary(main);
        scene.customRenderTargets.push(texture);
        const observer = scene.onBeforeCameraRenderObservable.add((rendered) => rendered === other && texture.render());
        await settle();
        expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);

        scene.customRenderTargets.splice(scene.customRenderTargets.indexOf(texture), 1);
        scene.onBeforeCameraRenderObservable.remove(observer);
        frame();
        expect(boundSizes()[0]).toEqual(["main", 64, 32]);
    });

    // Records, per render of a texture, its draws (the framebuffer bound, the jitter of the TAA seen by its geometry) and the activations of
    // the first post-process of its camera, in order, and the framebuffers bound after its draw
    const watchTextureRender = (texture: RenderTargetTexture, mesh: ReturnType<typeof CreateBox>, first: PostProcess, jitter: () => number[]) => {
        let inside = false;
        let drawn = false;
        const events: (string | number)[][] = [];
        const boundAfterDraw: RenderTargetWrapper[] = [];
        const clears: Nullable<RenderTargetWrapper>[] = [];
        // the framebuffers the first post-process was prepared with, and the texture was drawn into
        const activatedInto: Nullable<RenderTargetWrapper>[] = [];
        const drawnInto: Nullable<RenderTargetWrapper>[] = [];
        texture.onBeforeBindObservable.add(() => {
            inside = true;
            drawn = false;
            events.length = 0;
            boundAfterDraw.length = 0;
            clears.length = 0;
            activatedInto.length = 0;
            drawnInto.length = 0;
        });
        texture.onAfterRenderObservable.add(() => (inside = false));
        first.onActivateObservable.add(() => {
            if (inside) {
                events.push(["activate", ...jitter()]);
                activatedInto.push(engine._currentRenderTarget);
            }
        });
        mesh.onBeforeRenderObservable.add(() => {
            if (inside) {
                drawn = true;
                events.push(["draw", ...jitter()]);
                drawnInto.push(engine._currentRenderTarget);
                boundAfterDraw.length = 0;
            }
        });
        const clear = engine.clear;
        vi.spyOn(engine, "clear").mockImplementation((...args: Parameters<NullEngine["clear"]>) => {
            if (inside && !drawn) {
                clears.push(engine._currentRenderTarget);
            }
            return clear.apply(engine, args);
        });
        const bindFramebuffer = engine.bindFramebuffer;
        vi.spyOn(engine, "bindFramebuffer").mockImplementation((...args: Parameters<NullEngine["bindFramebuffer"]>) => {
            if (inside && drawn) {
                boundAfterDraw.push(args[0]);
            }
            return bindFramebuffer.apply(engine, args);
        });
        return { events, clears, boundAfterDraw, activatedInto, drawnInto };
    };

    // The geometry of a texture rendering the TAA of its camera through its prepass uses the jitter the TAA prepares for that render: the
    // TAA is activated once per render of the texture, before it draws (also in the first render, before the texture has a prepass target)
    describe.each([
        ["reprojecting TAA (jitter applied by the materials)", true],
        ["TAA jittering the projection, followed by SSAO2", false],
    ])("the first post-process of the camera of a texture is a %s", (_name, reprojectHistory) => {
        it("prepares it once per render of the texture, before the texture draws, with the prepass of the texture as its input", async () => {
            const main = camera("main", [64, 32]);
            let taa!: TAARenderingPipeline;
            await setup([main, camera("other", [48, 80])], {
                pipeline: (cameras) => {
                    taa = new TAARenderingPipeline("taa", scene, [cameras[0]]);
                    taa.reprojectHistory = reprojectHistory;
                    if (!reprojectHistory) {
                        new SSAO2RenderingPipeline("ssao", scene, 1, [cameras[0]]);
                    }
                    return taa;
                },
            });
            const first = main._postProcesses.find((postProcess) => !!postProcess)!;
            expect(first.name).toBe("TAA");
            const manager = (taa as unknown as { _taaThinPostProcess: { _taaMaterialManager: { jitter: { x: number; y: number } } } })._taaThinPostProcess._taaMaterialManager;
            const jitter = () => (reprojectHistory ? [manager.jitter.x, manager.jitter.y] : [scene.getProjectionMatrix().m[8], scene.getProjectionMatrix().m[9]]);
            const box = CreateBox("drawn", {}, scene);
            const texture = auxiliary(main);
            texture.renderList = [box];
            const watched = watchTextureRender(texture, box, first, jitter);
            scene.customRenderTargets.push(texture);

            // the first render: the prepass target of the texture is created as it renders
            frame();
            expect(texture._prePassRenderTarget!.enabled).toBe(true);
            expect(watched.events.filter((event) => event[0] === "activate").length).toBe(1);
            expect(watched.events[0][0]).toBe("activate");

            await settle();
            for (let i = 0; i < 4; i++) {
                frame();
                expect(watched.events.map((event) => event[0])).toEqual(["activate", "draw"]);
                // the draw sees the jitter of this render, which changes from render to render
                expect(watched.events[1].slice(1)).toEqual(watched.events[0].slice(1));
                expect(watched.activatedInto).toEqual([texture._prePassRenderTarget!.renderTarget]);
                expect(watched.drawnInto).toEqual([texture._prePassRenderTarget!.renderTarget]);
            }
        });
    });

    // A texture rendered with its prepass that opts out of it (noPrePassRenderer) is prepared as without a prepass: its clear and its draws
    // go to the input of the first post-process of its camera (no longer its prepass target), and the post-processes render into the texture
    describe.each([
        ["a camera the scene renders", false],
        ["a camera only the texture renders", true],
    ])("a texture rendering the TAA of %s", (_name, offscreenCamera) => {
        it("keeps the normal preparation of its framebuffer once it opts out of its prepass, and its prepass when it opts in again", async () => {
            const main = camera("main", [64, 32]);
            const only = offscreenCamera ? camera("texture camera") : null;
            await setup([main, camera("other", [48, 80])], {
                pipeline: (cameras) => {
                    const taa = new TAARenderingPipeline("taa", scene, [only ?? cameras[0]]);
                    taa.reprojectHistory = true;
                    if (only) {
                        new SSAO2RenderingPipeline("ssao", scene, 1, [cameras[0]]);
                    }
                    return taa;
                },
            });
            const owner = only ?? main;
            const first = owner._postProcesses.find((postProcess) => !!postProcess)!;
            const box = CreateBox("drawn", {}, scene);
            const texture = auxiliary(owner);
            texture.renderList = [box];
            const watched = watchTextureRender(texture, box, first, () => []);
            scene.customRenderTargets.push(texture);
            await settle();
            frames(2);
            const prePassTarget = texture._prePassRenderTarget!;
            expect(watched.drawnInto).toEqual([prePassTarget.renderTarget]);

            for (const optOut of [true, false, true]) {
                texture.noPrePassRenderer = optOut;
                for (let i = 0; i < 3; i++) {
                    frame();
                    expect(watched.events.map((event) => event[0])).toEqual(["activate", "draw"]);
                    const [drawnInto] = watched.drawnInto;
                    if (optOut) {
                        // the input the first post-process was prepared with, which the post-processes then render into the texture
                        expect(watched.drawnInto).toEqual(watched.activatedInto);
                        expect(drawnInto).not.toBe(prePassTarget.renderTarget);
                        expect(watched.clears.length).toBeGreaterThan(0);
                        expect(watched.clears.every((bound) => bound === drawnInto)).toBe(true);
                        expect(watched.boundAfterDraw[watched.boundAfterDraw.length - 1]).toBe(texture.renderTarget);
                        // in every opted-out render, its own input: no prepass target, neither its own nor the one of the scene that
                        // the camera drawing the scene in the previous frame linked to the same post-process
                        expect(alive.has(drawnInto!)).toBe(false);
                        if (only) {
                            // (nothing else gives it an input)
                            expect(first._forcedOutputTexture).toBeFalsy();
                        } else {
                            // (the scene still renders the camera through a prepass target, linked to that post-process again)
                            const pass = passes.find((rendered) => rendered.camera === owner.name)!;
                            expect(alive.has(pass.bound)).toBe(true);
                            expect(pass.isSceneRT).toBe(true);
                            expect(first._forcedOutputTexture).toBe(pass.bound);
                        }
                    } else {
                        expect(watched.drawnInto).toEqual([prePassTarget.renderTarget]);
                        expect(watched.activatedInto).toEqual([prePassTarget.renderTarget]);
                    }
                }
            }
        });
    });

    // A texture that never renders with its prepass (opted out from its first render), rendering the TAA of a camera the scene renders: in
    // every render, it clears and draws into the input of the TAA, not into the prepass target of the scene that the render of the scene by
    // that camera links to the TAA
    it("draws a texture opted out of its prepass from its first render into the input of the first post-process of a camera the scene renders", async () => {
        const main = camera("main", [64, 32]);
        await setup([main, camera("other", [48, 80])], { pipeline: taaOnEach([main]) });
        const first = main._postProcesses.find((postProcess) => !!postProcess)!;
        const box = CreateBox("drawn", {}, scene);
        const texture = auxiliary(main);
        texture.renderList = [box];
        texture.noPrePassRenderer = true;
        const watched = watchTextureRender(texture, box, first, () => []);
        scene.customRenderTargets.push(texture);
        await settle();
        for (let i = 0; i < 3; i++) {
            frame();
            expect(watched.events.map((event) => event[0])).toEqual(["activate", "draw"]);
            const [drawnInto] = watched.drawnInto;
            expect(watched.drawnInto).toEqual(watched.activatedInto);
            expect(alive.has(drawnInto!)).toBe(false);
            expect(watched.clears.length).toBeGreaterThan(0);
            expect(watched.clears.every((bound) => bound === drawnInto)).toBe(true);
            expect(watched.boundAfterDraw[watched.boundAfterDraw.length - 1]).toBe(texture.renderTarget);
            // (the scene renders the camera through its prepass target, linked to the TAA)
            const pass = passes.find((rendered) => rendered.camera === "main")!;
            expect(alive.has(pass.bound)).toBe(true);
            expect(first._forcedOutputTexture).toBe(pass.bound);
        }
        expect(texture._prePassRenderTarget).toBeFalsy();
    });

    // The same texture, whose app gives the first post-process an input of its own as the texture binds: the prepass takes back only the
    // input it installed, so the texture draws into the app's input, which the post-process keeps (with its clear setting) until the scene
    // links its prepass target again
    it("leaves to the first post-process of its camera the input that the app gives it as a texture opted out of its prepass binds", async () => {
        const main = camera("main", [64, 32]);
        await setup([main, camera("other", [48, 80])], { pipeline: taaOnEach([main]) });
        const first = main._postProcesses.find((postProcess) => !!postProcess)!;
        const box = CreateBox("drawn", {}, scene);
        const texture = auxiliary(main);
        texture.renderList = [box];
        texture.noPrePassRenderer = true;
        const watched = watchTextureRender(texture, box, first, () => []);
        const custom = new RenderTargetTexture("app input", { width: 64, height: 32 }, scene).renderTarget!;
        const forced: Nullable<RenderTargetWrapper>[] = [];
        // (the input the TAA had as the texture bound: the prepass target that the scene linked to it in the previous frame)
        const linked: Nullable<RenderTargetWrapper>[] = [];
        texture.onBeforeBindObservable.add(() => {
            linked.push(first._forcedOutputTexture);
            first.inputTexture = custom;
        });
        texture.onAfterRenderObservable.add(() => forced.push(first._forcedOutputTexture));
        scene.customRenderTargets.push(texture);
        await settle();
        for (let i = 0; i < 3; i++) {
            forced.length = 0;
            linked.length = 0;
            frame();
            expect(linked.length).toBe(1);
            expect(alive.has(linked[0]!)).toBe(true);
            expect(watched.events.map((event) => event[0])).toEqual(["activate", "draw"]);
            expect(watched.activatedInto).toEqual([custom]);
            expect(watched.drawnInto).toEqual([custom]);
            expect(forced).toEqual([custom]);
            expect(first.autoClear).toBe(false);
            // (and the scene renders the camera through its prepass target, linked to the TAA again)
            const pass = passes.find((rendered) => rendered.camera === "main")!;
            expect(first._forcedOutputTexture).toBe(pass.bound);
        }
    });

    // A texture rendering post-processes of its camera that need no prepass, in a scene rendering one: its prepass target, created at its
    // first render, stays disabled, and the texture is prepared as without a prepass, from that first render on
    it("prepares a texture whose prepass target stays disabled as without a prepass, also in its first render", async () => {
        const main = camera("main", [64, 32]);
        await setup([main]);
        const own = camera("texture camera");
        const first = new PassPostProcess("pass", 1, own);
        const box = CreateBox("drawn", {}, scene);
        const texture = auxiliary(own);
        texture.renderList = [box];
        const watched = watchTextureRender(texture, box, first, () => []);
        scene.customRenderTargets.push(texture);
        frame();
        expect(texture._prePassRenderTarget!.enabled).toBe(false);
        expect(watched.events.map((event) => event[0])[0]).toBe("activate");
        expect(watched.events.filter((event) => event[0] === "activate").length).toBe(1);
        await settle();
        for (let i = 0; i < 3; i++) {
            frame();
            expect(watched.events.map((event) => event[0])).toEqual(["activate", "draw"]);
            expect(watched.drawnInto).toEqual(watched.activatedInto);
            expect(watched.drawnInto[0]).not.toBe(texture._prePassRenderTarget!.renderTarget);
            expect(watched.boundAfterDraw[watched.boundAfterDraw.length - 1]).toBe(texture.renderTarget);
        }
    });

    // A texture taking the post-processes of the camera drawing it, rendered by hand from a camera with a pass post-process (its prepass
    // target stays disabled), then from a camera with TAA: in its first render with that camera, the plan enables its target at the clear
    // stage, and the TAA is prepared once, before the draw, with that target as its input
    it("prepares the TAA of a camera once with the prepass of a texture that its first render with that camera enables", async () => {
        const first = camera("first", [64, 32]);
        const second = camera("second", [48, 80]);
        await setup([first, second], {
            pipeline: (cameras) => {
                new PassPostProcess("pass", 1, cameras[1]);
                return taaOnEach([cameras[0]])();
            },
        });
        const taa = first._postProcesses.find((postProcess) => !!postProcess)!;
        const box = CreateBox("drawn", {}, scene);
        const texture = cameraless();
        texture.renderList = [box];
        const watched = watchTextureRender(texture, box, taa, () => []);
        let renderer = second;
        scene.onBeforeCameraRenderObservable.add((rendered) => rendered === renderer && texture.render());
        await settle();
        frames(2);
        expect(texture._prePassRenderTarget!.enabled).toBe(false);
        expect(watched.events.map((event) => event[0])).toEqual(["draw"]);

        renderer = first;
        frame();
        const target = texture._prePassRenderTarget!;
        expect(target.enabled).toBe(true);
        expect(watched.events.map((event) => event[0])).toEqual(["activate", "draw"]);
        expect(watched.activatedInto).toEqual([target.renderTarget]);
        expect(watched.drawnInto).toEqual([target.renderTarget]);
    });

    // The fast path of snapshot rendering replays the draws of a texture without the stages of its render, the prepass ones included: the
    // texture is prepared as without a prepass, so that its clear and its replayed draws go to the input of the first post-process
    it("prepares a texture rendering the TAA of its camera through its prepass under the fast path of snapshot rendering", async () => {
        const main = camera("main", [64, 32]);
        await setup([main, camera("other", [48, 80])], { pipeline: taaOnEach([main]) });
        const first = main._postProcesses.find((postProcess) => !!postProcess)!;
        const box = CreateBox("drawn", {}, scene);
        const texture = auxiliary(main);
        texture.renderList = [box];
        const watched = watchTextureRender(texture, box, first, () => []);
        scene.customRenderTargets.push(texture);
        await settle();
        frames(2);
        expect(watched.events.map((event) => event[0])).toEqual(["activate", "draw"]);
        expect(texture._prePassRenderTarget!.enabled).toBe(true);

        // (the null engine replays no recorded frame: only the render of the texture sees the fast path)
        let replayed = false;
        texture.onBeforeBindObservable.add(() => (replayed = true));
        texture.onAfterUnbindObservable.add(() => (replayed = false));
        vi.spyOn(engine, "snapshotRendering", "get").mockImplementation(() => replayed);
        vi.spyOn(engine, "snapshotRenderingMode", "get").mockImplementation(() => (replayed ? Constants.SNAPSHOTRENDERING_FAST : Constants.SNAPSHOTRENDERING_STANDARD));
        for (let i = 0; i < 2; i++) {
            frame();
            expect(watched.events.map((event) => event[0])).toEqual(["activate"]);
            expect(watched.activatedInto.length).toBe(1);
            expect(watched.clears.length).toBeGreaterThan(0);
            expect(watched.clears.every((bound) => bound === watched.activatedInto[0])).toBe(true);
        }
    });

    // Each bind made while a multisampled target is bound resolves that target (WebGL): the binds made while the prepass target of a texture
    // is bound count as its resolves. A texture rendering the TAA of its camera through its prepass binds that target to clear it, and the
    // TAA, prepared with it as input before the draw, leaves it bound for the draw: two binds, and one resolve before and one after the draw.
    // The draw keeps the viewport of the camera (here its left half), as when the target was bound again for it.
    // (per frame, with the binds of the cameras: 4 with one camera, 5 with two; master and the previous revision bound the prepass target of
    // the texture 3 times per render, resolving it 3 times, and prepass targets 6 times per frame in both cases)
    describe.each([
        [1, 1, 4],
        [4, 1, 4],
        [1, 2, 5],
        [4, 2, 5],
    ])("a texture rendering the TAA of its camera through a prepass of %i samples, with %i cameras", (samples, cameraCount, perFrame) => {
        it("binds its prepass target twice per render and resolves it once before its draw and once after", async () => {
            const main = camera("main", [64, 32]);
            main.viewport = new Viewport(0, 0, 0.5, 1);
            const { prePass } = await setup(cameraCount === 1 ? [main] : [main, camera("other", [48, 80])], { pipeline: taaOnEach([main]) });
            const box = CreateBox("drawn", {}, scene);
            const texture = auxiliary(main);
            texture.renderList = [box];
            scene.customRenderTargets.push(texture);
            await settle();
            prePass.samples = samples;
            texture._prePassRenderTarget!.samples = samples;
            frames(2);
            const target = texture._prePassRenderTarget!.renderTarget!;
            let inside = false;
            let drawn = false;
            const counts = { bindsBefore: 0, resolvesBefore: 0, bindsAfter: 0, resolvesAfter: 0 };
            // per frame: the binds made while any prepass target is bound
            let frameResolves = 0;
            texture.onBeforeBindObservable.add(() => {
                inside = true;
                drawn = false;
            });
            texture.onAfterRenderObservable.add(() => (inside = false));
            // the viewport set last: by setViewport, or the whole target by a bind forcing it (the null engine only records the former)
            type ViewportState = Nullable<{ x: number; y: number; width: number; height: number }>;
            let viewport: ViewportState = null;
            const viewports: ViewportState[] = [];
            const setViewport = engine.setViewport;
            vi.spyOn(engine, "setViewport").mockImplementation((...args: Parameters<NullEngine["setViewport"]>) => {
                viewport = { x: args[0].x, y: args[0].y, width: args[0].width, height: args[0].height };
                return setViewport.apply(engine, args);
            });
            box.onBeforeRenderObservable.add(() => {
                if (inside) {
                    drawn = true;
                    viewports.push(viewport);
                }
            });
            const bindFramebuffer = engine.bindFramebuffer;
            vi.spyOn(engine, "bindFramebuffer").mockImplementation((...args: Parameters<NullEngine["bindFramebuffer"]>) => {
                if (args[4]) {
                    viewport = { x: 0, y: 0, width: 1, height: 1 };
                }
                frameResolves += engine._currentRenderTarget && alive.has(engine._currentRenderTarget) ? 1 : 0;
                if (inside) {
                    counts[drawn ? "bindsAfter" : "bindsBefore"] += args[0] === target ? 1 : 0;
                    counts[drawn ? "resolvesAfter" : "resolvesBefore"] += engine._currentRenderTarget === target ? 1 : 0;
                }
                return bindFramebuffer.apply(engine, args);
            });
            for (let i = 0; i < 3; i++) {
                Object.assign(counts, { bindsBefore: 0, resolvesBefore: 0, bindsAfter: 0, resolvesAfter: 0 });
                frameResolves = 0;
                frame();
                expect(drawn).toBe(true);
                expect(viewports.pop()).toEqual({ x: 0, y: 0, width: 0.5, height: 1 });
                expect(counts).toEqual({ bindsBefore: 2, resolvesBefore: 1, bindsAfter: 0, resolvesAfter: 1 });
                expect(frameResolves).toBe(perFrame);
            }
        });
    });

    // A texture rendered by hand, then scheduled: both count, so the camera whose TAA it renders keeps the size of the canvas and its
    // history, blended with the configured factor (a texture rendered by hand and the same texture scheduled are planned apart)
    it.each([
        ["listed in the render targets of the scene", (texture: RenderTargetTexture) => scene.customRenderTargets.push(texture)],
        ["listed in the render targets of its camera", (texture: RenderTargetTexture, owner: Camera) => owner.customRenderTargets.push(texture)],
        ["scheduled through a material", (texture: RenderTargetTexture) => throughMaterial(texture)],
    ])("keeps counting a texture rendered by hand once it is %s", async (_name, schedule) => {
        const main = camera("main", [64, 32]);
        let taa!: TAARenderingPipeline;
        await setup([main, camera("other", [48, 80])], {
            pipeline: (cameras) => {
                taa = new TAARenderingPipeline("taa", scene, [cameras[0]]);
                taa.reprojectHistory = true;
                return taa;
            },
        });
        const texture = auxiliary(main);
        const observer = scene.onBeforeCameraRenderObservable.add((rendered) => rendered === main && texture.render());
        await settle();
        frames(2);
        expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);

        scene.onBeforeCameraRenderObservable.remove(observer);
        schedule(texture, main);
        frame();
        const watched = watchTaa();
        const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
        take(created);
        take(disposed);
        for (let i = 0; i < 6; i++) {
            frame();
            expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
        }
        expect(createRenderTargetTexture).not.toHaveBeenCalled();
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
        // the camera and the texture feed one history (two textures), at one size
        expect(watched.textures().length).toBeGreaterThanOrEqual(12);
        expect(new Set(watched.textures()).size).toBe(2);
        expect(new Set(watched.textures().map((bound) => `${bound!.width}x${bound!.height}`))).toEqual(new Set([CanvasSize.join("x")]));
        expect(watched.weights()).toEqual(watched.textures().map(() => taa.factor));
    });

    // A texture without post-processes (it renders none of the camera's) does not hold a camera with TAA at the size of the canvas
    it.each([
        ["listed in the render targets of the scene", (texture: RenderTargetTexture) => scene.customRenderTargets.push(texture)],
        ["listed in the render targets of the camera", (texture: RenderTargetTexture, owner: Camera) => owner.customRenderTargets.push(texture)],
        ["scheduled through a material", (texture: RenderTargetTexture) => throughMaterial(texture)],
        ["rendered by hand", (texture: RenderTargetTexture, owner: Camera) => scene.onBeforeCameraRenderObservable.add((rendered) => rendered === owner && texture.render())],
    ])("keeps an offscreen camera with TAA at the size of its output beside a texture without post-processes %s", async (_name, schedule) => {
        const main = camera("main", [64, 32]);
        await setup([main, camera("other", [48, 80])], { pipeline: taaOnEach([main]) });
        const texture = new RenderTargetTexture("plain", { width: 40, height: 24 }, scene);
        texture.renderList = [];
        schedule(texture, main);
        await settle();
        const watched = watchTaa();
        for (let i = 0; i < 4; i++) {
            frame();
            expect(boundSizes()[0]).toEqual(["main", 64, 32]);
        }
        expect(texture._prePassRenderTarget).toBeTruthy();
        expect(new Set(watched.textures()).size).toBe(2);
    });

    // A texture of the render targets of the scene without a camera of its own renders before the cameras, with the camera left active by
    // the previous render (the last camera): its prepass takes the layout of the post-processes of that camera, here the velocity that the
    // reprojecting TAA of the second camera samples, which the first camera (SSAO2) does not need
    it("plans a texture of the render targets of the scene without a camera of its own with the camera it renders with", async () => {
        const first = camera("first", [64, 32]);
        const second = camera("second", [48, 80]);
        scene.activeCameras = [first, second];
        new SSAO2RenderingPipeline("ssao", scene, 1, [first]);
        new TAARenderingPipeline("taa", scene, [second]).reprojectHistory = true;
        await settle();
        const prePass = scene.prePassRenderer!;
        const texture = cameraless();
        scene.customRenderTargets.push(texture);
        const renders: { camera: string; size: string }[] = [];
        texture.onAfterRenderObservable.add(() =>
            renders.push({ camera: scene.activeCamera!.name, size: `${texture._prePassRenderTarget!.getRenderWidth()}x${texture._prePassRenderTarget!.getRenderHeight()}` })
        );
        let inside = false;
        texture.onBeforeBindObservable.add(() => (inside = true));
        texture.onAfterRenderObservable.add(() => (inside = false));
        const velocities: (InternalTexture | null | undefined)[] = [];
        // (setTexture is already spied on, see beforeEach)
        const setTexture = vi.mocked(Effect.prototype.setTexture);
        const sample = setTexture.getMockImplementation()!;
        setTexture.mockImplementation(function (this: Effect, name: string, bound: Nullable<ThinTexture>) {
            if (inside && name === "velocitySampler") {
                velocities.push(bound?.getInternalTexture());
            }
            sample.call(this, name, bound);
        });
        await settle();
        frames(2);
        // (an update of the prepass, made at the start of a render by a change of the plan: here another texture, that the first camera lists)
        first.customRenderTargets.push(cameraless());
        frame();
        renders.length = 0;
        velocities.length = 0;
        take(created);
        take(disposed);
        for (let i = 0; i < 4; i++) {
            frame();
            expect(boundSizes()).toEqual([
                ["first", 64, 32],
                ["second", ...CanvasSize],
            ]);
        }
        expect(renders).toEqual(Array.from({ length: 4 }, () => ({ camera: "second", size: CanvasSize.join("x") })));
        const velocityIndex = prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE);
        expect(velocityIndex).not.toBe(-1);
        expect(velocities.length).toBe(4);
        expect(velocities.every((velocity) => !!velocity && velocity === texture._prePassRenderTarget!.textures[velocityIndex].getInternalTexture())).toBe(true);
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
    });

    // A texture listed by the first camera (SSAO2) moves to the render targets of the scene, which render it with the last camera (reprojecting
    // TAA). Its scene entry is new although its target is not, and the camera it renders with is the one the scene would assume for it: the
    // velocity the TAA samples is in the layout from its first render there, and steady frames after it do not update the prepass.
    it("plans a texture moved from the render targets of a camera to those of the scene with the camera it renders with from its first render there", async () => {
        const first = camera("first", [64, 32]);
        const second = camera("second", [48, 80]);
        scene.activeCameras = [first, second];
        new SSAO2RenderingPipeline("ssao", scene, 1, [first]);
        new TAARenderingPipeline("taa", scene, [second]).reprojectHistory = true;
        await settle();
        const prePass = scene.prePassRenderer!;
        const texture = cameraless();
        first.customRenderTargets.push(texture);
        let inside = false;
        texture.onBeforeBindObservable.add(() => (inside = true));
        texture.onAfterRenderObservable.add(() => (inside = false));
        const velocities: (InternalTexture | null | undefined)[] = [];
        // (setTexture is already spied on, see beforeEach)
        const setTexture = vi.mocked(Effect.prototype.setTexture);
        const sample = setTexture.getMockImplementation()!;
        setTexture.mockImplementation(function (this: Effect, name: string, bound: Nullable<ThinTexture>) {
            if (inside && name === "velocitySampler") {
                velocities.push(bound?.getInternalTexture());
            }
            sample.call(this, name, bound);
        });
        await settle();
        frames(2);
        // (warmed with the first camera, which needs no velocity)
        expect(texture._prePassRenderTarget!.enabled).toBe(true);
        expect(prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE)).toBe(-1);

        first.customRenderTargets.splice(first.customRenderTargets.indexOf(texture), 1);
        scene.customRenderTargets.push(texture);
        const update = vi.spyOn(prePass as unknown as { _update: () => void }, "_update");
        // (the first frame after the transfer updates the prepass before the texture draws; the entry the first camera left is released
        // once after it: at most one more update, none in steady frames)
        const updates: number[] = [];
        for (let i = 0; i < 4; i++) {
            velocities.length = 0;
            update.mockClear();
            frame();
            updates.push(update.mock.calls.length);
            const velocityIndex = prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE);
            expect(velocityIndex).not.toBe(-1);
            expect(velocities).toEqual([texture._prePassRenderTarget!.textures[velocityIndex].getInternalTexture()]);
        }
        expect(updates[0]).toBeGreaterThan(0);
        expect(updates.slice(1).reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(1);
        update.mockClear();
        frames(4);
        expect(update).not.toHaveBeenCalled();
    });

    // A texture listed by one camera and rendered by hand from another one renders the post-processes of each in turn: both count, so its
    // prepass keeps one size in both renders (the size of the canvas, for the TAA of the second camera), and the second camera keeps its
    // history at that size
    it("sizes a texture listed by one camera and rendered by hand from another with both cameras", async () => {
        const listing = camera("listing", [64, 32]);
        const rendering = camera("rendering", [48, 80]);
        let taa!: TAARenderingPipeline;
        await setup([listing, rendering], {
            pipeline: (cameras) => {
                new SSAO2RenderingPipeline("ssao", scene, 1, [cameras[0]]);
                taa = new TAARenderingPipeline("taa", scene, [cameras[1]]);
                taa.reprojectHistory = true;
                return taa;
            },
        });
        const texture = cameraless();
        listing.customRenderTargets.push(texture);
        scene.onBeforeCameraRenderObservable.add((rendered) => rendered === rendering && texture.render());
        const renders: string[] = [];
        texture.onAfterRenderObservable.add(() =>
            renders.push(`${scene.activeCamera!.name} ${texture._prePassRenderTarget!.getRenderWidth()}x${texture._prePassRenderTarget!.getRenderHeight()}`)
        );
        await settle();
        frames(2);
        renders.length = 0;
        const watched = watchTaa();
        const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
        take(created);
        take(disposed);
        for (let i = 0; i < 6; i++) {
            frame();
            expect(boundSizes()).toEqual([
                ["listing", 64, 32],
                ["rendering", ...CanvasSize],
            ]);
        }
        expect(renders).toEqual(Array.from({ length: 6 }, () => [`listing ${CanvasSize.join("x")}`, `rendering ${CanvasSize.join("x")}`]).flat());
        expect(createRenderTargetTexture).not.toHaveBeenCalled();
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
        expect(new Set(watched.textures()).size).toBe(2);
        expect(new Set(watched.textures().map((bound) => `${bound!.width}x${bound!.height}`))).toEqual(new Set([CanvasSize.join("x")]));
        expect(watched.weights()).toEqual(watched.textures().map(() => taa.factor));
    });

    // A texture rendered by hand counts with the camera rendering it until it is disposed: the prepass renderer holds that camera until then,
    // or until the camera is disposed
    it.each(["the texture", "the camera"])("holds no camera for a texture rendered by hand once %s is disposed", async (disposedOne) => {
        const main = camera("main", [64, 32]);
        const extra = camera("extra", [32, 16]);
        const { prePass } = await setup([main, extra], { pipeline: taaOnEach([main, extra]) });
        const before = heldBefore(prePass, [main, extra]);
        const texture = cameraless();
        const observer = scene.onBeforeCameraRenderObservable.add((rendered) => rendered === extra && texture.render());
        await settle();
        frames(2);
        expect(heldBeyond(prePass, extra, before)).not.toEqual([]);

        scene.onBeforeCameraRenderObservable.remove(observer);
        if (disposedOne === "the texture") {
            texture.dispose();
        } else {
            scene.activeCameras = [main];
            extra.dispose();
        }
        frames(2);
        if (disposedOne === "the texture") {
            expect(heldBeyond(prePass, extra, before)).toEqual([]);
            expect(heldBeyond(prePass, main, before)).toEqual([]);
        } else {
            expect(heldReferences(prePass, extra)).toEqual([]);
            expect(heldBeyond(prePass, main, before).filter((path) => path !== "prePass._inheritedCameraForUpdate")).toEqual([]);
        }
    });

    // One prepass target at a time is linked to a post-process, the one whose input it has: a texture whose prepass target the TAA of its
    // camera had as input before the scene linked its own target leaves that input alone when it is disposed
    it("keeps the input that the scene linked to the first post-process of a camera when a texture linked to it before is disposed", async () => {
        const main = camera("main", [64, 32]);
        await setup([main, camera("other", [48, 80])], { pipeline: taaOnEach([main]) });
        const first = main._postProcesses.find((postProcess) => !!postProcess)!;
        const texture = auxiliary(main);
        scene.customRenderTargets.push(texture);
        const linked: Nullable<RenderTargetWrapper>[] = [];
        texture.onAfterRenderObservable.add(() => linked.push(first._forcedOutputTexture));
        await settle();
        frame();
        // (the texture linked its target to the TAA, then the scene linked its own)
        expect(linked[linked.length - 1]).toBe(texture._prePassRenderTarget!.renderTarget);
        const pass = passes.find((rendered) => rendered.camera === "main")!;
        expect(first._forcedOutputTexture).toBe(pass.bound);
        scene.customRenderTargets.length = 0;
        texture.dispose();
        expect(first._forcedOutputTexture).toBe(pass.bound);
        expect(first.autoClear).toBe(false);
    });

    // Textures rendering the TAA of one camera, alternately with their prepass and opted out of it: each draw with the prepass links its
    // target to the TAA, and each draw without it takes that link back. Taking it back finds the link from the TAA directly, without reading
    // the prepass targets, however many there are; each texture draws into its own prepass target or into the TAA's own input.
    it("takes back the input of the first post-process for each draw without the prepass without reading the prepass targets", async () => {
        const main = camera("main", [64, 32]);
        const { prePass } = await setup([main, camera("other", [48, 80])], { pipeline: taaOnEach([main]) });
        const box = CreateBox("drawn", {}, scene);
        let current: Nullable<RenderTargetTexture> = null;
        const drawn: { texture: RenderTargetTexture; bound: Nullable<RenderTargetWrapper> }[] = [];
        box.onBeforeRenderObservable.add(() => current && drawn.push({ texture: current, bound: engine._currentRenderTarget }));
        const textures: RenderTargetTexture[] = [];
        const add = (pairs: number) => {
            for (let i = 0; i < 2 * pairs; i++) {
                const texture = auxiliary(main);
                texture.renderList = [box];
                texture.noPrePassRenderer = i % 2 === 1;
                texture.onBeforeBindObservable.add(() => (current = texture));
                texture.onAfterRenderObservable.add(() => (current = null));
                scene.customRenderTargets.push(texture);
                textures.push(texture);
            }
        };
        const unlink = prePass._unlinkCameraInput;
        let unlinking = false;
        const unlinks = vi.spyOn(prePass, "_unlinkCameraInput").mockImplementation(() => {
            unlinking = true;
            unlink.call(prePass);
            unlinking = false;
        });
        let reads = 0;
        const steady = async () => {
            await settle();
            frames(2);
            prePass.renderTargets = new Proxy(prePass.renderTargets, {
                get: (target, key, receiver) => {
                    if (unlinking && typeof key === "string" && /^\d+$/.test(key)) {
                        reads++;
                    }
                    return Reflect.get(target, key, receiver);
                },
            });
            for (let i = 0; i < 3; i++) {
                reads = 0;
                unlinks.mockClear();
                drawn.length = 0;
                frame();
                expect(reads).toBe(0);
                expect(unlinks).toHaveBeenCalledTimes(textures.length / 2);
                expect(drawn.map((draw) => draw.texture)).toEqual(textures);
                // (without the prepass: into the TAA's own input, neither a prepass target nor the texture)
                const optedOut = drawn.filter((draw) => draw.texture.noPrePassRenderer);
                expect(optedOut.length).toBe(textures.length / 2);
                expect(optedOut.every((draw) => !alive.has(draw.bound!) && draw.bound !== draw.texture.renderTarget)).toBe(true);
                const withPrePass = drawn.filter((draw) => !draw.texture.noPrePassRenderer);
                expect(withPrePass.every((draw) => draw.bound === draw.texture._prePassRenderTarget!.renderTarget)).toBe(true);
            }
            prePass.renderTargets = prePass.renderTargets.slice();
        };
        add(2);
        await steady();
        add(6);
        await steady();
    });

    // The plan finds the entries of a texture from its prepass target: the work of a steady frame grows with the number of textures, not
    // with its square (counted as the reads of the arrays of the plan and of the render targets of the cameras)
    it("plans many stable listed and gathered textures in a steady frame with work linear in their number", async () => {
        const main = camera("main", [64, 32]);
        const other = camera("other", [48, 80]);
        const { prePass } = await setup([main, other], { pipeline: taaOnEach([main]) });
        const populated: { texture: RenderTargetTexture; unschedule?: () => void }[] = [];
        const add = (count: number) => {
            for (let i = 0; i < count; i++) {
                const listed = cameraless();
                main.customRenderTargets.push(listed);
                const gathered = cameraless();
                const material = new StandardMaterial("mirror", scene);
                material.reflectionTexture = gathered;
                const mesh = CreateBox("mirror", {}, scene);
                mesh.material = material;
                // (the scene no longer schedules it once the mesh and its material are disposed)
                populated.push({ texture: listed }, { texture: gathered, unschedule: () => (mesh.dispose(), material.dispose()) });
            }
        };
        let reads = 0;
        const counted = (array: unknown[]) =>
            new Proxy(array, {
                get: (target, key, receiver) => {
                    if (typeof key === "string" && /^\d+$/.test(key)) {
                        reads++;
                    }
                    return Reflect.get(target, key, receiver);
                },
            });
        const plan = (prePass as unknown as { _plan: Record<string, unknown> })._plan;
        const steadyReads = async () => {
            await settle();
            frames(2);
            const watchedPlan = (prePass as unknown as { _plan: Record<string, unknown> })._plan;
            for (const key of Object.keys(watchedPlan)) {
                if (Array.isArray(watchedPlan[key])) {
                    watchedPlan[key] = counted(watchedPlan[key] as unknown[]);
                }
            }
            main.customRenderTargets = counted(main.customRenderTargets) as RenderTargetTexture[];
            const count = watchedPlan.count;
            reads = 0;
            frame();
            const result = reads;
            frame();
            expect(watchedPlan.count).toBe(count);
            for (const key of Object.keys(watchedPlan)) {
                if (Array.isArray(watchedPlan[key])) {
                    // (back to the plain arrays: the proxies are not wrapped again)
                    watchedPlan[key] = (watchedPlan[key] as unknown[]).slice();
                }
            }
            main.customRenderTargets = main.customRenderTargets.slice();
            return result;
        };
        expect(plan).toBeNull();
        add(6);
        const few = await steadyReads();
        add(18);
        const many = await steadyReads();
        // 4 times the textures: about 4 times the reads (16 times if each texture scanned the plan or the lists)
        expect(many).toBeLessThan(few * 6);
        expect(many).toBeGreaterThan(few * 2);

        // Once the textures are disposed (a room unloaded), the steady frames read only what is left, not every entry the plan ever had
        const highWater = (prePass as unknown as { _plan: { count: number } })._plan.count;
        for (const { texture, unschedule } of populated) {
            unschedule?.();
            texture.dispose();
        }
        const none = await steadyReads();
        // (the plan had an entry per texture, gathered or listed, at least)
        expect(highWater).toBeGreaterThanOrEqual(48);
        // (the reads a frame makes without any texture: the sweeps visit no entry)
        expect(none).toBeLessThan(few / 4);
    }, 20000);

    // The first render of a scene, before its prepass renderer updated (its targets start disabled): a texture of the render targets of the
    // scene rendering the TAA of its camera renders before the scene clears, and its prepass target is created and enabled as it renders.
    // The TAA is prepared once, before the texture draws, with that target already its input.
    it.each([
        ["reprojecting TAA", true],
        ["TAA jittering the projection, followed by SSAO2", false],
    ])("prepares the %s of the camera of a texture of the scene once, with its prepass as input, in the first render of the scene", async (_name, reprojectHistory) => {
        const main = camera("main", [64, 32]);
        scene.activeCameras = [main, camera("other", [48, 80])];
        const taa = new TAARenderingPipeline("taa", scene, [main]);
        taa.reprojectHistory = reprojectHistory;
        if (!reprojectHistory) {
            new SSAO2RenderingPipeline("ssao", scene, 1, [main]);
        }
        const first = main._postProcesses.find((postProcess) => !!postProcess)!;
        expect(first.name).toBe("TAA");
        const box = CreateBox("drawn", {}, scene);
        const texture = auxiliary(main);
        texture.renderList = [box];
        const watched = watchTextureRender(texture, box, first, () => []);
        scene.customRenderTargets.push(texture);
        expect(scene.prePassRenderer!.enabled).toBe(false);
        expect(texture._prePassRenderTarget).toBeFalsy();

        frame();
        const target = texture._prePassRenderTarget!;
        expect(scene.prePassRenderer!.enabled).toBe(true);
        expect(target.enabled).toBe(true);
        expect(watched.events.filter((event) => event[0] === "activate").length).toBe(1);
        expect(watched.events[0][0]).toBe("activate");
        expect(watched.activatedInto).toEqual([target.renderTarget]);
        expect(watched.drawnInto.every((bound) => bound === target.renderTarget)).toBe(true);
        expect(watched.clears.every((bound) => bound === target.renderTarget)).toBe(true);

        await settle();
        for (let i = 0; i < 3; i++) {
            frame();
            expect(watched.events.map((event) => event[0])).toEqual(["activate", "draw"]);
            expect(watched.activatedInto).toEqual([target.renderTarget]);
            expect(watched.drawnInto).toEqual([target.renderTarget]);
        }
    });

    // A pass post-process overriding the hook through which a post-process declares its prepass needs: it requests the velocity without
    // setting the configuration field of the base implementation
    class VelocityRequestingPostProcess extends PassPostProcess {
        private _velocity: PrePassEffectConfiguration = { name: "velocityRequest", texturesRequired: [Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE], enabled: false };

        public override setPrePassRenderer(prePassRenderer: PrePassRenderer): boolean {
            this._velocity = prePassRenderer.addEffectConfiguration(this._velocity);
            this._velocity.enabled = true;
            return true;
        }
    }

    // A texture taking the post-processes of the camera drawing it, scheduled through a material that only one camera sees: when that camera's
    // post-processes use no prepass (a pass post-process), scheduling it and no longer scheduling it changes no layout of the prepass, which is
    // not updated. When they use it (TAA with reprojection, or a post-process overriding setPrePassRenderer), the prepass updates for each
    // change, and the texture renders with the velocity they request.
    describe.each([
        ["a pass post-process", "pass"],
        ["TAA with reprojection", "taa"],
        ["a post-process overriding setPrePassRenderer", "override"],
    ] as const)("a texture scheduled through a material that only a camera with %s sees", (_name, kind) => {
        const usesPrePass = kind !== "pass";
        it(`${usesPrePass ? "updates" : "does not update"} the prepass when the mesh of the material is hidden and shown`, async () => {
            const main = camera("main", [64, 32]);
            const other = camera("other", [48, 80]);
            const { prePass } = await setup([main, other], {
                pipeline: (cameras) => {
                    const ssao = new SSAO2RenderingPipeline("ssao", scene, 1, [cameras[0]]);
                    if (kind === "taa") {
                        new TAARenderingPipeline("taa", scene, [cameras[1]]).reprojectHistory = true;
                    } else if (kind === "override") {
                        new VelocityRequestingPostProcess("requesting", 1, cameras[1]);
                    } else {
                        new PassPostProcess("pass", 1, cameras[1]);
                    }
                    return ssao;
                },
            });
            const texture = cameraless();
            const rendered = vi.fn();
            texture.onAfterRenderObservable.add(rendered);
            const material = new StandardMaterial("mirror", scene);
            material.reflectionTexture = texture;
            const mesh = CreateBox("mirror", {}, scene);
            mesh.material = material;
            other.layerMask = 0x10000000;
            mesh.layerMask = 0x10000000;
            await settle();
            frames(2);
            const update = vi.spyOn(prePass as unknown as { _update: () => void }, "_update");
            for (let cycle = 0; cycle < 3; cycle++) {
                mesh.setEnabled(false);
                rendered.mockClear();
                frames(2);
                expect(rendered).not.toHaveBeenCalled();
                mesh.setEnabled(true);
                frames(2);
                expect(rendered).toHaveBeenCalledTimes(2);
                expect(boundSizes()).toEqual([
                    ["main", 64, 32],
                    ["other", ...(kind === "taa" ? CanvasSize : [48, 80])],
                ]);
                // (the velocity is in the layout while the texture is scheduled, whoever requests it)
                expect(prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE) !== -1).toBe(usesPrePass);
            }
            // (each hiding and each showing updates it, or none does)
            expect(update.mock.calls.length).toBe(usesPrePass ? Math.max(6, update.mock.calls.length) : 0);
            // (steady frames with the mesh shown do not update it)
            update.mockClear();
            frames(4);
            expect(update).not.toHaveBeenCalled();
        });
    });

    // A texture rendered by hand from an observer, every third frame, while a texture of the render targets of the scene renders (from an
    // observer of that texture): it is a render by hand, not one the scene schedules, and counts with the camera it renders with until it is
    // disposed. The camera whose TAA it renders keeps the size of the canvas between its renders, and one history.
    it("keeps the size and the TAA history of a camera whose TAA a texture renders by hand inside the render of a texture of the scene", async () => {
        const main = camera("main", [64, 32]);
        let taa!: TAARenderingPipeline;
        await setup([main, camera("other", [48, 80])], {
            pipeline: (cameras) => {
                taa = new TAARenderingPipeline("taa", scene, [cameras[0]]);
                taa.reprojectHistory = true;
                return taa;
            },
        });
        const listed = new RenderTargetTexture("listed", { width: 32, height: 32 }, scene);
        listed.renderList = [];
        scene.customRenderTargets.push(listed);
        const nested = auxiliary(main);
        const rendered = vi.fn();
        nested.onAfterRenderObservable.add(rendered);
        let frameIndex = 0;
        listed.onBeforeBindObservable.add(() => {
            if (frameIndex++ % 3 === 0) {
                nested.render();
            }
        });
        await settle();
        frames(UnusedRenders + 2);
        while (frameIndex % 3 !== 0) {
            frame();
        }
        rendered.mockClear();
        const watched = watchTaa();
        const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
        take(created);
        take(disposed);
        for (let i = 0; i < 12; i++) {
            frame();
            expect(boundSizes()[0]).toEqual(["main", ...CanvasSize]);
        }
        expect(rendered).toHaveBeenCalledTimes(4);
        // the camera and the texture feed one history, at one size, blended with the configured factor in every pass
        expect(watched.textures().length).toBe(12 + 4);
        expect(new Set(watched.textures()).size).toBe(2);
        expect(new Set(watched.textures().map((bound) => `${bound!.width}x${bound!.height}`))).toEqual(new Set([CanvasSize.join("x")]));
        expect(watched.weights()).toEqual(watched.textures().map(() => taa.factor));
        expect(createRenderTargetTexture).not.toHaveBeenCalled();
        expect(take(created)).toEqual([]);
        expect(take(disposed)).toEqual([]);
    });

    // A texture rendered by hand from one camera (its TAA keeps that camera at the size of the canvas), then listed by another one, with a TAA
    // of its own: when the app stops rendering it by hand and releases those renders, the first camera returns to the size of its output; when
    // it keeps rendering it by hand, both cameras keep the size of the canvas.
    describe.each([
        ["moves to the other camera", true],
        ["is drawn by both cameras", false],
    ])("a texture rendered by hand from a camera that %s", (_name, moves) => {
        it(`${moves ? "returns the first camera to the size of its output once its renders by hand are released" : "keeps both cameras at the size of the canvas"}`, async () => {
            const first = camera("first", [64, 32]);
            const second = camera("second", [48, 80]);
            const { prePass } = await setup([first, second], { pipeline: taaOnEach([first, second]) });
            const texture = cameraless();
            const observer = scene.onBeforeCameraRenderObservable.add((rendered) => rendered === first && texture.render());
            await settle();
            frames(2);
            expect(boundSizes()).toEqual([
                ["first", ...CanvasSize],
                ["second", 48, 80],
            ]);

            second.customRenderTargets.push(texture);
            if (moves) {
                scene.onBeforeCameraRenderObservable.remove(observer);
                frames(3);
                // (nothing tells that its renders by hand stopped rather than became sparse: it still counts with the first camera)
                expect(boundSizes()[0]).toEqual(["first", ...CanvasSize]);
                prePass.releaseManualRenders(texture, first);
            }
            frame();
            const watched = watchTaa();
            const createRenderTargetTexture = vi.spyOn(engine, "createRenderTargetTexture");
            take(created);
            take(disposed);
            for (let i = 0; i < 6; i++) {
                frame();
                expect(boundSizes()).toEqual([
                    ["first", ...(moves ? [64, 32] : CanvasSize)],
                    ["second", ...CanvasSize],
                ]);
            }
            expect(createRenderTargetTexture).not.toHaveBeenCalled();
            expect(take(created)).toEqual([]);
            expect(take(disposed)).toEqual([]);
            // each camera blends its history at one size with the configured factor
            for (const name of ["first", "second"]) {
                const histories = watched.histories.filter((history) => history.camera === name).map((history) => history.texture!);
                expect(histories.length).toBeGreaterThanOrEqual(6);
                expect(new Set(histories.map((bound) => `${bound.width}x${bound.height}`)).size).toBe(1);
            }
            expect(new Set(watched.weights()).size).toBe(1);
        });
    });

    describe.each([
        ["every-frame", RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME],
        ["render-once", RenderTargetTexture.REFRESHRATE_RENDER_ONCE],
    ])("cold-start camera customRenderTargets RTT (%s) whose activeCamera uses SSAO2", (_label, refreshRate) => {
        it("enables prepass attachments on the first frame while the scene camera has no prepass effects", async () => {
            const main = new FreeCamera("main", new Vector3(0, 0, -5), scene);
            const ssaoCam = new FreeCamera("ssaoCam", new Vector3(0, 0, -5), scene);
            scene.activeCamera = main;

            const mesh = CreateBox("box", { size: 1 }, scene);
            const mat = new StandardMaterial("mat", scene);
            mesh.material = mat;

            const ssao = new SSAO2RenderingPipeline("ssao", scene, 1, [ssaoCam]);
            const prePass = scene.prePassRenderer!;
            expect(prePass).toBeTruthy();

            const rtt = new RenderTargetTexture("camRtt", { width: 64, height: 48 }, scene, false);
            rtt.renderList = [mesh];
            rtt.activeCamera = ssaoCam;
            rtt.useCameraPostProcesses = true;
            rtt.refreshRate = refreshRate;
            main.customRenderTargets.push(rtt);

            const rttDrawStates: { enabled: boolean; targetEnabled: boolean; mrtCount: number; boundPrePass: boolean }[] = [];
            let inRttRender = false;
            let boundPrePassInRender = false;
            const origBindFramebuffer = engine.bindFramebuffer.bind(engine);
            const bindFramebufferSpy = vi.spyOn(engine, "bindFramebuffer").mockImplementation((texture, ...args) => {
                if (inRttRender && rtt._prePassRenderTarget && texture === rtt._prePassRenderTarget.renderTarget) {
                    boundPrePassInRender = true;
                }
                return origBindFramebuffer(texture, ...args);
            });
            rtt.onBeforeBindObservable.add(() => {
                inRttRender = true;
                boundPrePassInRender = false;
            });
            rtt.onAfterUnbindObservable.add(() => {
                inRttRender = false;
                rttDrawStates.push({
                    enabled: prePass.enabled,
                    targetEnabled: !!rtt._prePassRenderTarget?.enabled,
                    mrtCount: rtt._prePassRenderTarget?.count ?? 0,
                    boundPrePass: boundPrePassInRender,
                });
            });

            // Cold start: first scene.render() without any prior warm-up frame
            passes.length = 0;
            sampled.length = 0;
            scene.render();

            expect(prePass.enabled).toBe(true);
            expect(prePass.defaultRT.enabled).toBe(false);
            expect(rtt._prePassRenderTarget).toBeTruthy();
            expect(rtt._prePassRenderTarget!.enabled).toBe(true);
            expect(rttDrawStates).toHaveLength(1);
            expect(rttDrawStates[0].enabled).toBe(true);
            expect(rttDrawStates[0].targetEnabled).toBe(true);
            expect(rttDrawStates[0].mrtCount).toBeGreaterThan(1);
            expect(rttDrawStates[0].boundPrePass).toBe(true);
            const mainPass = passes.find((p) => p.camera === "main");
            expect(mainPass).toBeTruthy();
            expect(mainPass!.bound).toBeNull();

            // Second frame: render-once RTT must not re-render; every-frame RTT renders again with prepass
            passes.length = 0;
            scene.render();
            if (refreshRate === RenderTargetTexture.REFRESHRATE_RENDER_ONCE) {
                expect(rttDrawStates).toHaveLength(1);
            } else {
                expect(rttDrawStates).toHaveLength(2);
                expect(rttDrawStates[1].enabled).toBe(true);
                expect(rttDrawStates[1].targetEnabled).toBe(true);
                expect(rttDrawStates[1].boundPrePass).toBe(true);
            }

            bindFramebufferSpy.mockRestore();
            await scene.whenReadyAsync();
            ssao.dispose();
            rtt.dispose();
        });
    });

    it("enables prepass on the first frame for a render-once gathered RTT whose activeCamera uses SSAO2", async () => {
        const main = new FreeCamera("main", new Vector3(0, 0, -5), scene);
        const ssaoCam = new FreeCamera("ssaoCam", new Vector3(0, 0, -5), scene);
        scene.activeCamera = main;

        const mesh = CreateBox("box", { size: 1 }, scene);
        const mat = new StandardMaterial("mat", scene);
        const rtt = new RenderTargetTexture("gatheredRtt", { width: 64, height: 48 }, scene, false);
        rtt.renderList = [mesh];
        rtt.activeCamera = ssaoCam;
        rtt.useCameraPostProcesses = true;
        rtt.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
        mat.reflectionTexture = rtt;
        mesh.material = mat;

        const ssao = new SSAO2RenderingPipeline("ssao", scene, 1, [ssaoCam]);
        const prePass = scene.prePassRenderer!;

        const rttDrawStates: { enabled: boolean; targetEnabled: boolean; mrtCount: number; boundPrePass: boolean }[] = [];
        let inRttRender = false;
        let boundPrePassInRender = false;
        const origBindFramebuffer = engine.bindFramebuffer.bind(engine);
        const bindFramebufferSpy = vi.spyOn(engine, "bindFramebuffer").mockImplementation((texture, ...args) => {
            if (inRttRender && rtt._prePassRenderTarget && texture === rtt._prePassRenderTarget.renderTarget) {
                boundPrePassInRender = true;
            }
            return origBindFramebuffer(texture, ...args);
        });
        rtt.onBeforeBindObservable.add(() => {
            inRttRender = true;
            boundPrePassInRender = false;
        });
        rtt.onAfterUnbindObservable.add(() => {
            inRttRender = false;
            rttDrawStates.push({
                enabled: prePass.enabled,
                targetEnabled: !!rtt._prePassRenderTarget?.enabled,
                mrtCount: rtt._prePassRenderTarget?.count ?? 0,
                boundPrePass: boundPrePassInRender,
            });
        });

        scene.render();

        expect(prePass.enabled).toBe(true);
        expect(prePass.defaultRT.enabled).toBe(false);
        expect(rttDrawStates).toHaveLength(1);
        expect(rttDrawStates[0].enabled).toBe(true);
        expect(rttDrawStates[0].targetEnabled).toBe(true);
        expect(rttDrawStates[0].mrtCount).toBeGreaterThan(1);
        expect(rttDrawStates[0].boundPrePass).toBe(true);

        bindFramebufferSpy.mockRestore();
        await scene.whenReadyAsync();
        ssao.dispose();
        rtt.dispose();
    });

    it("enables prepass on the first frame for a render-once RTT inheriting a secondary activeCamera with SSAO2", async () => {
        const main = new FreeCamera("main", new Vector3(0, 0, -5), scene);
        const ssaoCam = new FreeCamera("ssaoCam", new Vector3(0, 0, -5), scene);
        scene.activeCameras = [main, ssaoCam];

        const mesh = CreateBox("box", { size: 1 }, scene);
        const mat = new StandardMaterial("mat", scene);
        mesh.material = mat;

        const ssao = new SSAO2RenderingPipeline("ssao", scene, 1, [ssaoCam]);
        const prePass = scene.prePassRenderer!;

        const rtt = new RenderTargetTexture("secondaryCamRtt", { width: 64, height: 48 }, scene, false);
        rtt.renderList = [mesh];
        rtt.useCameraPostProcesses = true;
        rtt.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
        ssaoCam.customRenderTargets.push(rtt);

        const rttDrawStates: { enabled: boolean; targetEnabled: boolean; mrtCount: number; boundPrePass: boolean }[] = [];
        let inRttRender = false;
        let boundPrePassInRender = false;
        const origBindFramebuffer = engine.bindFramebuffer.bind(engine);
        const bindFramebufferSpy = vi.spyOn(engine, "bindFramebuffer").mockImplementation((texture, ...args) => {
            if (inRttRender && rtt._prePassRenderTarget && texture === rtt._prePassRenderTarget.renderTarget) {
                boundPrePassInRender = true;
            }
            return origBindFramebuffer(texture, ...args);
        });
        rtt.onBeforeBindObservable.add(() => {
            inRttRender = true;
            boundPrePassInRender = false;
        });
        rtt.onAfterUnbindObservable.add(() => {
            inRttRender = false;
            rttDrawStates.push({
                enabled: prePass.enabled,
                targetEnabled: !!rtt._prePassRenderTarget?.enabled,
                mrtCount: rtt._prePassRenderTarget?.count ?? 0,
                boundPrePass: boundPrePassInRender,
            });
        });

        scene.render();

        expect(prePass.enabled).toBe(true);
        expect(prePass.defaultRT.enabled).toBe(false);
        expect(rttDrawStates).toHaveLength(1);
        expect(rttDrawStates[0].enabled).toBe(true);
        expect(rttDrawStates[0].targetEnabled).toBe(true);
        expect(rttDrawStates[0].mrtCount).toBeGreaterThan(1);
        expect(rttDrawStates[0].boundPrePass).toBe(true);

        bindFramebufferSpy.mockRestore();
        await scene.whenReadyAsync();
        ssao.dispose();
        rtt.dispose();
    });

    it("keeps a cleanly disabled prepass disabled without marking materials dirty when planning a plain camera RTT", async () => {
        const main = new FreeCamera("main", new Vector3(0, 0, -5), scene);
        scene.activeCamera = main;

        const mesh = CreateBox("box", { size: 1 }, scene);
        const mat = new StandardMaterial("mat", scene);
        mesh.material = mat;

        const prePass = scene.enablePrePassRenderer()!;
        // First update leaves prepass cleanly disabled
        prePass.update();
        expect(prePass.enabled).toBe(false);

        const rtt = new RenderTargetTexture("plainRtt", { width: 64, height: 48 }, scene, false);
        rtt.renderList = [mesh];
        main.customRenderTargets.push(rtt);

        const markDirtySpy = vi.spyOn(mat, "markAsDirty");
        scene.render();

        expect(prePass.enabled).toBe(false);
        expect(rtt._prePassRenderTarget).toBeTruthy();
        expect(rtt._prePassRenderTarget!.enabled).toBe(false);
        expect(markDirtySpy).not.toHaveBeenCalled();

        await scene.whenReadyAsync();
        rtt.dispose();
    });

    it("resolves a callback-producing plan update before committing the scene framebuffer when an observer switches to a canvas camera", async () => {
        const offscreenCam = new FreeCamera("offscreen", new Vector3(0, 0, -5), scene);
        const offscreenOutput = new RenderTargetTexture("offscreenOutput", { width: 64, height: 48 }, scene, false);
        offscreenCam.outputRenderTarget = offscreenOutput;
        const canvasCam = new FreeCamera("canvas", new Vector3(0, 0, -5), scene);
        const ssaoCam = new FreeCamera("ssaoCam", new Vector3(0, 0, -5), scene);
        scene.activeCamera = offscreenCam;

        const mesh = CreateBox("box", { size: 1 }, scene);
        const mat = new StandardMaterial("mat", scene);
        mesh.material = mat;

        // Attach SSAO2 and image processing only to ssaoCam (not active), then cleanly disable prepass.
        const ssao = new SSAO2RenderingPipeline("ssao", scene, 1, [ssaoCam]);
        const ipp = new ImageProcessingPostProcess("ipp", 1, ssaoCam);
        const prePass = scene.prePassRenderer!;
        prePass.update();
        expect(prePass.enabled).toBe(false);

        // Add a camera-local RTT on offscreenCam whose activeCamera triggers prepass + image processing when planned.
        const rtt = new RenderTargetTexture("camLocalRtt", { width: 64, height: 48 }, scene, false);
        rtt.renderList = [mesh];
        rtt.activeCamera = ssaoCam;
        rtt.useCameraPostProcesses = true;
        offscreenCam.customRenderTargets.push(rtt);

        let switched = false;
        const observer = scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (!switched && scene.imageProcessingConfiguration.applyByPostProcess) {
                switched = true;
                scene.activeCamera = canvasCam;
            }
        });

        const describeTarget = (rt: Nullable<RenderTargetWrapper>) => (rt === null ? "canvas" : rt === offscreenOutput.renderTarget ? "offscreenOutput" : "other");
        const clearTargets: string[] = [];
        const drawTargets: string[] = [];
        const origClear = engine.clear.bind(engine);
        const clearSpy = vi.spyOn(engine, "clear").mockImplementation((color, backBuffer, depth, stencil) => {
            if (scene.activeCamera === canvasCam) {
                clearTargets.push(describeTarget(engine._currentRenderTarget));
            }
            return origClear(color, backBuffer, depth, stencil);
        });
        const drawObserver = scene.onBeforeDrawPhaseObservable.add(() => {
            if (scene.activeCamera === canvasCam) {
                drawTargets.push(describeTarget(engine._currentRenderTarget));
            }
        });

        scene.render();

        expect(switched).toBe(true);
        expect(scene.activeCamera?.name).toBe("canvas");
        expect(clearTargets.length).toBeGreaterThan(0);
        expect(drawTargets.length).toBeGreaterThan(0);
        expect(clearTargets.every((t) => t === "canvas")).toBe(true);
        expect(drawTargets.every((t) => t === "canvas")).toBe(true);

        clearSpy.mockRestore();
        scene.onBeforeDrawPhaseObservable.remove(drawObserver);
        scene.imageProcessingConfiguration.onUpdateParameters.remove(observer);
        await scene.whenReadyAsync();
        ipp.dispose(ssaoCam);
        ssao.dispose();
        rtt.dispose();
        offscreenOutput.dispose();
    });

    it("replaces camera-local planned RTTs when pre-bind recheck switches to an offscreen camera sharing TAA without discarding scene or manual entries", async () => {
        const canvasCam = camera("candidateA");
        const offscreenCam = camera("offscreenB", [64, 32]);

        // Share TAA (with reprojection) across candidateA and offscreenB; attach image processing to candidateA so
        // candidateA's pre-bind check triggers onUpdateParameters and switches to offscreenB.
        const taa = new TAARenderingPipeline("taaSharedSwitch", scene, [canvasCam, offscreenCam]);
        taa.reprojectHistory = true;
        const ippA = new ImageProcessingPostProcess("ippCandidateA", 1, canvasCam);

        // Warm up offscreenB alone at its 64x32 output size so its TAA history is allocated and warmed.
        scene.activeCamera = offscreenCam;
        await settle();
        frames(3);
        const prePass = scene.prePassRenderer!;
        const warmedWatch = watchTaa();
        frames(2);
        const warmedHistoryTextures = new Set(warmedWatch.textures());
        expect(warmedHistoryTextures.size).toBe(2);
        for (const tex of warmedHistoryTextures) {
            expect([tex!.width, tex!.height]).toEqual([64, 32]);
        }
        expect(boundSizes()).toEqual([["offscreenB", 64, 32]]);
        warmedWatch.restore();

        // Also register an actual scene RTT draw and a manual render dependency that must NOT be discarded by the candidate retry.
        const sceneRtt = new RenderTargetTexture("actualSceneRtt", { width: 32, height: 32 }, scene, false);
        sceneRtt.renderList = [];
        sceneRtt.activeCamera = camera("sceneRttCam");
        scene.customRenderTargets.push(sceneRtt);

        const manualRtt = new RenderTargetTexture("manualDepRtt", { width: 32, height: 32 }, scene, false);
        manualRtt.renderList = [];
        manualRtt.activeCamera = camera("manualRttCam");
        manualRtt.render();
        expect(manualRtt._prePassRenderTarget).toBeTruthy();

        // Candidate A lists an RTT sharing A's post-processes (the shared TAA pipeline) that only A lists.
        const candidateARtt = cameraless();
        let candidateARttRendered = false;
        candidateARtt.onAfterRenderObservable.add(() => {
            candidateARttRendered = true;
        });
        canvasCam.customRenderTargets.push(candidateARtt);

        let switching = false;
        let switched = false;
        sceneRtt.onAfterRenderObservable.addOnce(() => {
            prePass.markAsDirty();
            switching = true;
        });
        const switchObserver = scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (switching && !switched && scene.activeCamera === canvasCam) {
                switched = true;
                scene.activeCamera = offscreenCam;
            }
        });

        const switchWatch = watchTaa();
        const createRttSpy = vi.spyOn(engine, "createRenderTargetTexture");

        // Start the frame on candidateA; sceneRtt renders, then check 1 of the pre-bind recheck plans candidateARtt,
        // triggers onUpdateParameters, switches to offscreenB, and check 2 must replace candidateA's camera-local entry
        // so offscreenB stays at 64x32 with its warmed TAA history intact.
        scene.activeCamera = canvasCam;
        frame();

        expect(switched).toBe(true);
        expect(candidateARttRendered).toBe(false);
        expect(scene.activeCamera).toBe(offscreenCam);
        expect(boundSizes()).toEqual([["offscreenB", 64, 32]]);
        expect(switchWatch.histories).toHaveLength(1);
        expect(switchWatch.histories[0].camera).toBe("offscreenB");
        expect(warmedHistoryTextures.has(switchWatch.histories[0].texture)).toBe(true);
        expect(switchWatch.weights()).toEqual([taa.factor]);

        // Offscreen B's TAA history must not have been recreated at canvas size.
        const createdCanvasSizedHistory = createRttSpy.mock.calls.filter(([size]) => {
            const w = typeof size === "number" ? size : size.width;
            const h = typeof size === "number" ? size : size.height;
            return w === CanvasSize[0] && h === CanvasSize[1];
        });
        expect(createdCanvasSizedHistory).toHaveLength(0);

        // Candidate A's camera-local entry was released, while sceneRtt and manualRtt remain in the plan.
        const plan = (prePass as any)._plan;
        const liveTargets = plan.live.map((idx: number) => plan.targets[idx]);
        expect(liveTargets).not.toContain(candidateARtt._prePassRenderTarget);
        expect(liveTargets).toContain(sceneRtt._prePassRenderTarget);
        expect(liveTargets).toContain(manualRtt._prePassRenderTarget);

        // Next steady frame on offscreenB still uses the same warmed history at 64x32.
        frame();
        expect(boundSizes()).toEqual([["offscreenB", 64, 32]]);
        expect(switchWatch.histories).toHaveLength(2);
        expect(warmedHistoryTextures.has(switchWatch.histories[1].texture)).toBe(true);
        expect(switchWatch.weights()).toEqual([taa.factor, taa.factor]);

        switchWatch.restore();
        createRttSpy.mockRestore();
        scene.imageProcessingConfiguration.onUpdateParameters.remove(switchObserver);
        scene.customRenderTargets.splice(scene.customRenderTargets.indexOf(sceneRtt), 1);
        ippA.dispose(canvasCam);
        taa.dispose();
        candidateARtt.dispose();
        sceneRtt.dispose();
        manualRtt.dispose();
    });

    it("rebinds the replacement camera framebuffer before clear and draw when a late-listed RTT registration hook switches cameras", async () => {
        const offscreenCam = camera("offscreenHookCam");
        const offscreenOutput = new RenderTargetTexture("offscreenHookOutput", { width: 64, height: 32 }, scene);
        offscreenCam.outputRenderTarget = offscreenOutput;
        const canvasCam = camera("canvasHookCam");

        // Enable prepass renderer on the scene while keeping scene prepass disabled (no prepass effects on either camera).
        scene.enablePrePassRenderer();
        scene.activeCamera = offscreenCam;
        await settle();
        expect(scene.prePass).toBe(false);

        const lateRtt = new RenderTargetTexture("lateHookRtt", { width: 32, height: 32 }, scene, false);
        lateRtt.renderList = [];
        const hookPass = new PassPostProcess("switchHookPass", 1, null, undefined, engine);
        let hookRan = false;
        const origSetPrePass = hookPass.setPrePassRenderer.bind(hookPass);
        hookPass.setPrePassRenderer = (prePassRenderer) => {
            if (!hookRan) {
                hookRan = true;
                scene.activeCamera = canvasCam;
            }
            return origSetPrePass(prePassRenderer);
        };
        lateRtt.addPostProcess(hookPass);

        let clearedTarget: Nullable<RenderTargetWrapper> | undefined;
        let drawnTarget: Nullable<RenderTargetWrapper> | undefined;
        let drawnCamera: Nullable<Camera> = null;
        const clearSpy = vi.spyOn(engine, "clear").mockImplementation(() => {
            if (hookRan && clearedTarget === undefined) {
                clearedTarget = engine._currentRenderTarget;
            }
        });
        const drawObserver = scene.onBeforeDrawPhaseObservable.add(() => {
            if (hookRan && drawnCamera === null) {
                drawnCamera = scene.activeCamera;
                drawnTarget = engine._currentRenderTarget;
            }
        });
        const addObserver = scene.onAfterRenderTargetsRenderObservable.add(() => {
            if (offscreenCam.customRenderTargets.indexOf(lateRtt) === -1) {
                offscreenCam.customRenderTargets.push(lateRtt);
            }
        });

        frame();

        scene.onAfterRenderTargetsRenderObservable.remove(addObserver);
        scene.onBeforeDrawPhaseObservable.remove(drawObserver);
        clearSpy.mockRestore();

        expect(hookRan).toBe(true);
        expect(scene.prePass).toBe(false);
        expect(scene.activeCamera).toBe(canvasCam);
        expect(drawnCamera).toBe(canvasCam);
        // Both clear and draw must target canvasCam's framebuffer (default framebuffer = null), not offscreenCam's outputRenderTarget.
        expect(clearedTarget).toBeNull();
        expect(drawnTarget).toBeNull();

        offscreenCam.customRenderTargets.length = 0;
        lateRtt.dispose();
        offscreenOutput.dispose();
    });

    it("notifies MirrorTexture.gammaSpace when a late-listed RTT with an image-processing chain flips applyByPostProcess", async () => {
        const cam = camera("mirrorTrackCam");
        scene.enablePrePassRenderer();
        scene.activeCamera = cam;
        await settle();

        const mirror = new MirrorTexture("gammaTrackMirror", 64, scene, false);
        mirror.renderList = [];
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
        expect(mirror.gammaSpace).toBe(true);

        const lateIppRtt = new RenderTargetTexture("lateIppRtt", { width: 32, height: 32 }, scene, false);
        lateIppRtt.renderList = [];
        const ipp = new ImageProcessingPostProcess("lateRttIpp", 1, null, undefined, engine);
        lateIppRtt.addPostProcess(ipp);

        let mirrorGammaBeforeDraw: boolean | undefined;
        let applyByPostProcessBeforeDraw: boolean | undefined;
        const drawObserver = scene.onBeforeDrawPhaseObservable.add(() => {
            if (mirrorGammaBeforeDraw === undefined) {
                mirrorGammaBeforeDraw = mirror.gammaSpace;
                applyByPostProcessBeforeDraw = scene.imageProcessingConfiguration.applyByPostProcess;
            }
        });
        const addObserver = scene.onAfterRenderTargetsRenderObservable.add(() => {
            if (cam.customRenderTargets.indexOf(lateIppRtt) === -1) {
                cam.customRenderTargets.push(lateIppRtt);
            }
        });

        frame();

        scene.onAfterRenderTargetsRenderObservable.remove(addObserver);
        scene.onBeforeDrawPhaseObservable.remove(drawObserver);

        expect(applyByPostProcessBeforeDraw).toBe(true);
        expect(mirrorGammaBeforeDraw).toBe(false);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        expect(mirror.gammaSpace).toBe(false);

        cam.customRenderTargets.length = 0;
        lateIppRtt.dispose();
        mirror.dispose();
    });

    it("preserves a live material-gather dependency when a temporary camera-list entry is removed in onAfterRenderTargetsRenderObservable", async () => {
        const output = new RenderTargetTexture("sharedGatherOutput", { width: 64, height: 32 }, scene);
        const first = camera("firstGather");
        const second = camera("secondGather");
        first.outputRenderTarget = output;
        second.outputRenderTarget = output;
        scene.activeCameras = [first, second];
        new SSAO2RenderingPipeline("ssaoGather", scene, 1, [first]);
        new TAARenderingPipeline("taaGather", scene, [second]).reprojectHistory = true;
        await settle();

        // Schedule the RTT through a material visible to both cameras and warm one frame so second gathers it.
        const texture = auxiliary(second);
        const unscheduleMaterial = throughMaterial(texture);
        await settle();
        expect(boundSizes()).toEqual([
            ["firstGather", ...CanvasSize],
            ["secondGather", ...CanvasSize],
        ]);

        const prePass = scene.prePassRenderer!;
        const clearColor = vi.spyOn(scene, "_clear");
        const drawn: { color: Nullable<InternalTexture>; allocated: boolean; mrtCount: number; clears: number }[] = [];
        const drawObserver = scene.onBeforeDrawPhaseObservable.add(() => {
            const bound = engine._currentRenderTarget!;
            drawn.push({ color: bound.texture, allocated: alive.has(bound), mrtCount: prePass.mrtCount, clears: clearColor.mock.calls.length });
        });

        // Temporarily list the already-gathered RTT on second before the pre-bind scan, then remove the list entry
        // during onAfterRenderTargetsRenderObservable while leaving the material reference intact.
        second.customRenderTargets.push(texture);
        const removeListObserver = scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
            const index = second.customRenderTargets.indexOf(texture);
            if (index !== -1) {
                second.customRenderTargets.splice(index, 1);
            }
        });

        frame();

        scene.onBeforeDrawPhaseObservable.remove(drawObserver);
        scene.onAfterRenderTargetsRenderObservable.remove(removeListObserver);
        clearColor.mockRestore();

        // The gathered slot survived the temporary list removal: both cameras keep the same live color attachment and layout with 1 clear.
        expect(drawn).toHaveLength(2);
        expect(drawn[1].color).toBe(drawn[0].color);
        expect(drawn[1].color).toBeTruthy();
        expect(drawn.map((draw) => draw.allocated)).toEqual([true, true]);
        expect(drawn.map((draw) => draw.mrtCount)).toEqual([drawn[0].mrtCount, drawn[0].mrtCount]);
        expect(drawn.map((draw) => draw.clears)).toEqual([1, 1]);
        expect(boundSizes()).toEqual([
            ["firstGather", ...CanvasSize],
            ["secondGather", ...CanvasSize],
        ]);

        unscheduleMaterial();
        texture.dispose();
        output.dispose();
    });

    it.each([
        { order: "remove before direct render", renderFirst: false },
        { order: "direct render before remove", renderFirst: true },
    ])(
        "preserves a direct render and warmed TAA history when onAfterRenderTargetsRenderObservable transitions a listed RTT to direct rendering ($order)",
        async ({ renderFirst }) => {
            const offscreenCam = camera("offscreenDirectCam");
            const offscreenOutput = new RenderTargetTexture("offscreenDirectOutput", { width: 64, height: 32 }, scene);
            offscreenCam.outputRenderTarget = offscreenOutput;
            scene.activeCamera = offscreenCam;

            const taa = new TAARenderingPipeline("taaListToDirect", scene, [offscreenCam]);
            taa.reprojectHistory = true;

            const rtt = auxiliary(offscreenCam);
            offscreenCam.customRenderTargets.push(rtt);

            // Warm up while listed so both rtt and offscreenCam render at canvas size with a warmed TAA history.
            await settle();
            frames(3);
            const warmedWatch = watchTaa();
            frames(2);
            const warmedHistoryTextures = new Set(warmedWatch.textures());
            expect(warmedHistoryTextures.size).toBe(2);
            for (const tex of warmedHistoryTextures) {
                expect([tex!.width, tex!.height]).toEqual(CanvasSize);
            }
            expect(boundSizes()).toEqual([["offscreenDirectCam", ...CanvasSize]]);
            warmedWatch.restore();

            const transitionWatch = watchTaa();
            const transitionObserver = scene.onAfterRenderTargetsRenderObservable.add(() => {
                const remove = () => {
                    const index = offscreenCam.customRenderTargets.indexOf(rtt);
                    if (index !== -1) {
                        offscreenCam.customRenderTargets.splice(index, 1);
                    }
                };
                if (renderFirst) {
                    rtt.render();
                    remove();
                } else {
                    remove();
                    rtt.render();
                }
            });

            // Transition frame: list entry is removed and rtt is rendered directly in the same callback.
            frame();
            expect(offscreenCam.customRenderTargets).toHaveLength(0);
            expect(boundSizes()).toEqual([["offscreenDirectCam", ...CanvasSize]]);
            expect(transitionWatch.histories.length).toBeGreaterThanOrEqual(2);
            for (const entry of transitionWatch.histories) {
                expect([entry.texture!.width, entry.texture!.height]).toEqual(CanvasSize);
                expect(warmedHistoryTextures.has(entry.texture)).toBe(true);
            }
            expect(transitionWatch.weights().every((w) => w === taa.factor)).toBe(true);

            // Following direct-render frame stays at canvas size using the same warmed history.
            frame();
            expect(boundSizes()).toEqual([["offscreenDirectCam", ...CanvasSize]]);
            for (const entry of transitionWatch.histories) {
                expect([entry.texture!.width, entry.texture!.height]).toEqual(CanvasSize);
                expect(warmedHistoryTextures.has(entry.texture)).toBe(true);
            }

            scene.onAfterRenderTargetsRenderObservable.remove(transitionObserver);
            transitionWatch.restore();
            taa.dispose();
            rtt.dispose();
            offscreenOutput.dispose();
        }
    );

    it.each([
        { when: "before the frame", removeInCallback: false },
        { when: "in onAfterRenderTargetsRenderObservable", removeInCallback: true },
    ])(
        "records material participation for a cameraless RTT visible only to the second camera while also listed, preserving velocity and live color on list removal ($when)",
        async ({ removeInCallback }) => {
            const output = new RenderTargetTexture("overlapGatherOutput", { width: 64, height: 32 }, scene);
            const first = camera("firstOverlap");
            const second = camera("secondOverlap");
            first.outputRenderTarget = output;
            second.outputRenderTarget = output;
            first.layerMask = 0x1;
            second.layerMask = 0x2;
            scene.activeCameras = [first, second];
            new SSAO2RenderingPipeline("ssaoOverlap", scene, 1, [first]);
            new TAARenderingPipeline("taaOverlap", scene, [second]).reprojectHistory = true;
            await settle();

            // Cameraless RTT referenced by a material visible ONLY to `second`, and simultaneously listed on `second` for multiple frames.
            const texture = cameraless();
            const material = new StandardMaterial("secondOnlyMirror", scene);
            material.reflectionTexture = texture;
            const mesh = CreateBox("secondOnlyBox", {}, scene);
            mesh.material = material;
            mesh.layerMask = 0x2;
            second.customRenderTargets.push(texture);

            // Overlap listed + material-gathered for at least two full frames.
            await settle();
            frames(2);
            expect(boundSizes()).toEqual([
                ["firstOverlap", ...CanvasSize],
                ["secondOverlap", ...CanvasSize],
            ]);

            const prePass = scene.prePassRenderer!;
            const clearColor = vi.spyOn(scene, "_clear");
            const drawn: { color: Nullable<InternalTexture>; allocated: boolean; hasVelocity: boolean; mrtCount: number; clears: number }[] = [];
            const drawObserver = scene.onBeforeDrawPhaseObservable.add(() => {
                const bound = engine._currentRenderTarget!;
                drawn.push({
                    color: bound.texture,
                    allocated: alive.has(bound),
                    hasVelocity: prePass.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE) !== -1,
                    mrtCount: prePass.mrtCount,
                    clears: clearColor.mock.calls.length,
                });
            });

            const removeListEntry = () => {
                const index = second.customRenderTargets.indexOf(texture);
                if (index !== -1) {
                    second.customRenderTargets.splice(index, 1);
                }
            };
            let removeObserver: ReturnType<typeof scene.onAfterRenderTargetsRenderObservable.addOnce> = null;
            if (removeInCallback) {
                removeObserver = scene.onAfterRenderTargetsRenderObservable.addOnce(removeListEntry);
            } else {
                removeListEntry();
            }

            frame();

            scene.onBeforeDrawPhaseObservable.remove(drawObserver);
            if (removeObserver) {
                scene.onAfterRenderTargetsRenderObservable.remove(removeObserver);
            }
            clearColor.mockRestore();

            expect(drawn).toHaveLength(2);
            expect(drawn[0].hasVelocity).toBe(true);
            expect(drawn[1].hasVelocity).toBe(true);
            expect(drawn[1].color).toBe(drawn[0].color);
            expect(drawn[1].color).toBeTruthy();
            expect(drawn.map((draw) => draw.allocated)).toEqual([true, true]);
            expect(drawn.map((draw) => draw.mrtCount)).toEqual([drawn[0].mrtCount, drawn[0].mrtCount]);
            expect(drawn.map((draw) => draw.clears)).toEqual([1, 1]);
            expect(boundSizes()).toEqual([
                ["firstOverlap", ...CanvasSize],
                ["secondOverlap", ...CanvasSize],
            ]);

            // Removing the material dependency afterwards releases the entry cleanly.
            mesh.setEnabled(false);
            frames(2);
            expect(boundSizes()).toEqual([
                ["firstOverlap", 64, 32],
                ["secondOverlap", 64, 32],
            ]);

            mesh.dispose();
            material.dispose();
            texture.dispose();
            output.dispose();
        }
    );

    it("does not promote a direct draw to a permanent manual dependency while another list owner still schedules the shared RTT across separate frames", async () => {
        const offscreenCam = camera("sharedDirectOffscreen", [64, 32]);
        const ownerA = camera("sharedDirectOwnerA");
        const ownerB = camera("sharedDirectOwnerB");
        scene.activeCameras = [offscreenCam, ownerA, ownerB];

        const taa = new TAARenderingPipeline("taaSharedDirect", scene, [offscreenCam]);
        taa.reprojectHistory = true;

        const sharedRtt = auxiliary(offscreenCam);
        ownerA.customRenderTargets.push(sharedRtt);
        ownerB.customRenderTargets.push(sharedRtt);

        await settle();
        expect(boundSizes()).toEqual([
            ["sharedDirectOffscreen", ...CanvasSize],
            ["sharedDirectOwnerA", ...CanvasSize],
            ["sharedDirectOwnerB", ...CanvasSize],
        ]);

        // Frame N: direct draw followed by removing ownerA only (ownerB still lists sharedRtt).
        const removeAObs = scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
            sharedRtt.render();
            const index = ownerA.customRenderTargets.indexOf(sharedRtt);
            if (index !== -1) {
                ownerA.customRenderTargets.splice(index, 1);
            }
        });
        frame();
        scene.onAfterRenderTargetsRenderObservable.remove(removeAObs);
        expect(boundSizes()[0]).toEqual(["sharedDirectOffscreen", ...CanvasSize]);

        // Frame N+1 (no direct draw): removing the remaining ownerB must return offscreenCam to its 64x32 output size.
        ownerB.customRenderTargets.length = 0;
        frame();
        expect(boundSizes()[0]).toEqual(["sharedDirectOffscreen", 64, 32]);

        taa.dispose();
        sharedRtt.dispose();
        offscreenCam.outputRenderTarget!.dispose();
    });

    it("keeps the late post-RTT recheck scoped to camera-local RTTs so adding to scene.customRenderTargets does not resize TAA a frame early", async () => {
        const offscreenCam = camera("scopedLateOffscreen", [64, 32]);
        scene.activeCamera = offscreenCam;
        const taa = new TAARenderingPipeline("taaScopedLate", scene, [offscreenCam]);
        taa.reprojectHistory = true;

        // Warm up at offscreen size [64, 32].
        await settle();
        frames(3);
        const warmedWatch = watchTaa();
        frames(2);
        const warmedHistoryTextures = new Set(warmedWatch.textures());
        expect(warmedHistoryTextures.size).toBe(2);
        for (const tex of warmedHistoryTextures) {
            expect([tex!.width, tex!.height]).toEqual([64, 32]);
        }
        expect(boundSizes()).toEqual([["scopedLateOffscreen", 64, 32]]);
        warmedWatch.restore();

        // A plain camera-local RTT (no TAA) and a scene-listed RTT that shares offscreenCam's TAA.
        const camRtt = new RenderTargetTexture("plainLateCamRtt", { width: 32, height: 32 }, scene, false);
        camRtt.renderList = [];
        const sceneRtt = auxiliary(offscreenCam);

        const transitionWatch = watchTaa();
        const addBothObs = scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
            offscreenCam.customRenderTargets.push(camRtt);
            scene.customRenderTargets.push(sceneRtt);
        });

        // Frame N: sceneRtt cannot draw until frame N+1; offscreenCam must stay at [64, 32] with its warmed TAA history intact.
        frame();
        scene.onAfterRenderTargetsRenderObservable.remove(addBothObs);
        expect(boundSizes()).toEqual([["scopedLateOffscreen", 64, 32]]);
        expect(transitionWatch.histories.length).toBeGreaterThanOrEqual(1);
        for (const entry of transitionWatch.histories) {
            expect([entry.texture!.width, entry.texture!.height]).toEqual([64, 32]);
            expect(warmedHistoryTextures.has(entry.texture)).toBe(true);
        }
        expect(transitionWatch.weights().every((w) => w === taa.factor)).toBe(true);
        transitionWatch.restore();

        // Frame N+1: sceneRtt now actually draws in scene.customRenderTargets and resizes offscreenCam to CanvasSize.
        frame();
        expect(boundSizes()).toEqual([["scopedLateOffscreen", ...CanvasSize]]);

        offscreenCam.customRenderTargets.length = 0;
        const sceneIndex = scene.customRenderTargets.indexOf(sceneRtt);
        if (sceneIndex !== -1) {
            scene.customRenderTargets.splice(sceneIndex, 1);
        }
        taa.dispose();
        camRtt.dispose();
        sceneRtt.dispose();
        offscreenCam.outputRenderTarget!.dispose();
    });

    it("skips a redundant physical framebuffer rebind on a list-only late RTT update, while still rebinding when a callback invalidates framebuffer, subresource, or viewport", async () => {
        const offscreenCam = camera("noRebindCam");
        const offscreenOutput = new RenderTargetTexture("noRebindOutput", { width: 64, height: 32 }, scene, true);
        offscreenOutput.samples = 4;
        offscreenCam.outputRenderTarget = offscreenOutput;
        scene.enablePrePassRenderer();
        scene.activeCamera = offscreenCam;
        await settle();
        expect(scene.prePass).toBe(false);

        const lateRtt = new RenderTargetTexture("listOnlyLateRtt", { width: 32, height: 32 }, scene, false);
        lateRtt.renderList = [];

        const bindSpy = vi.spyOn(engine, "bindFramebuffer");
        const unbindSpy = vi.spyOn(engine, "unBindFramebuffer");
        const countOutputBindsBeforeClear = (mutateInCallback: () => void) => {
            let bindsBeforeClear = 0;
            let unbindsBeforeClear = 0;
            let currentTargetAtClear: Nullable<RenderTargetWrapper> = null;
            let currentSubTargetAtClear = -1;
            let viewportAtClear = { x: -1, y: -1, z: -1, w: -1 };
            bindSpy.mockClear();
            unbindSpy.mockClear();
            const obs = scene.onAfterRenderTargetsRenderObservable.addOnce(mutateInCallback);
            const clearSpy = vi.spyOn(engine, "clear").mockImplementationOnce(() => {
                bindsBeforeClear = bindSpy.mock.calls.filter((call) => call[0] === offscreenOutput.renderTarget).length;
                unbindsBeforeClear = unbindSpy.mock.calls.filter((call) => call[0] === offscreenOutput.renderTarget).length;
                currentTargetAtClear = engine._currentRenderTarget;
                currentSubTargetAtClear = engine._currentSubTarget;
                const vp = (engine as any)._viewportCached;
                viewportAtClear = { x: vp.x, y: vp.y, z: vp.z, w: vp.w };
            });
            frame();
            scene.onAfterRenderTargetsRenderObservable.remove(obs);
            clearSpy.mockRestore();
            return { bindsBeforeClear, unbindsBeforeClear, currentTargetAtClear, currentSubTargetAtClear, viewportAtClear };
        };

        // 1. List-only update leaving framebuffer, subresource, and viewport intact: exactly 1 physical bind and 0 unbinds/resolves before clear.
        const listOnly = countOutputBindsBeforeClear(() => {
            offscreenCam.customRenderTargets.push(lateRtt);
        });
        expect(listOnly.bindsBeforeClear).toBe(1);
        expect(listOnly.unbindsBeforeClear).toBe(0);
        expect(listOnly.currentTargetAtClear).toBe(offscreenOutput.renderTarget);
        expect(listOnly.currentSubTargetAtClear).toBe(0);

        // 2. Callback invalidates framebuffer (unbinds to default framebuffer) + removes list entry: rebinds before clear.
        const unbound = countOutputBindsBeforeClear(() => {
            offscreenCam.customRenderTargets.length = 0;
            engine.restoreDefaultFramebuffer();
        });
        expect(unbound.bindsBeforeClear).toBe(2);
        expect(unbound.currentTargetAtClear).toBe(offscreenOutput.renderTarget);
        expect(unbound.currentSubTargetAtClear).toBe(0);

        // 3. Callback binds a different subresource (layer 1) of the same wrapper + adds list entry: rebinds subresource 0 before clear.
        const wrongSubresource = countOutputBindsBeforeClear(() => {
            offscreenCam.customRenderTargets.push(lateRtt);
            engine.bindFramebuffer(offscreenOutput.renderTarget!, 0, undefined, undefined, false, 0, 1);
        });
        expect(wrongSubresource.bindsBeforeClear).toBe(3); // initial bind + callback layer-1 bind + restoring layer-0 bind
        expect(wrongSubresource.currentTargetAtClear).toBe(offscreenOutput.renderTarget);
        expect(wrongSubresource.currentSubTargetAtClear).toBe(0);

        // 4. Callback invalidates viewport via setDirectViewport + removes list entry: rebinds to restore full viewport before clear.
        const wrongViewport = countOutputBindsBeforeClear(() => {
            offscreenCam.customRenderTargets.length = 0;
            engine.setDirectViewport(0, 0, 16, 16);
        });
        expect(wrongViewport.bindsBeforeClear).toBe(2);
        expect(wrongViewport.currentTargetAtClear).toBe(offscreenOutput.renderTarget);
        expect(wrongViewport.viewportAtClear).toEqual({ x: 0, y: 0, z: 64, w: 32 });

        bindSpy.mockRestore();
        unbindSpy.mockRestore();
        lateRtt.dispose();
        offscreenOutput.dispose();
    });
});
