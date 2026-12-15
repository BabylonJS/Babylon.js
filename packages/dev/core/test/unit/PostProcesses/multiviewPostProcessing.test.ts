import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type ThinEngine } from "core/Engines/thinEngine";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Color3, Color4 } from "core/Maths/math.color";
import { TAARenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { Logger } from "core/Misc/logger";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { ImageProcessingPostProcess } from "core/PostProcesses/imageProcessingPostProcess";
import { PostProcess } from "core/PostProcesses/postProcess";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import "core/Meshes/instancedMesh";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { MultiRenderTarget } from "core/Materials/Textures/multiRenderTarget";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { type Nullable } from "core/types";
import { Scene } from "core/scene";
import { StandardMaterial } from "core/Materials/standardMaterial";

import "core/Engines/Extensions/engine.multiview";
import "core/Engines/Extensions/engine.multiRender";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/pass.fragment";
import "core/Shaders/vrMultiviewToSingleview.fragment";
import "core/Shaders/geometry.fragment";
import "core/Shaders/geometry.vertex";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import "core/Rendering/geometryBufferRendererSceneComponent";
import "core/Rendering/depthRendererSceneComponent";
import "core/Rendering/prePassRendererSceneComponent";
import "core/Rendering/subSurfaceSceneComponent";
import "core/Shaders/subSurfaceScattering.fragment";
import "core/Shaders/imageProcessing.fragment";
import { Constants } from "core/Engines/constants";

// A rig rendered the way WebXR renders it with multiview layers: the parent camera renders both eyes at once into the two layers of its
// output, and the post-processes attached to the parent are given to the eyes (its rig cameras), which run them each for its own view.
describe("Post-processes of a camera rendering both eyes at once (multiview)", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 128, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        scene = new Scene(engine);
        CreateBox("box", { size: 1 }, scene).position.z = 3;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const createHead = () => {
        const head = new FreeCamera("head", Vector3.Zero(), scene);
        head.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        scene.activeCamera = head;
        return head;
    };

    // the eyes WebXRCamera creates, and gives the post-processes of the head
    const addEyes = (head: Camera) => {
        const eyes = [-0.032, 0.032].map((x, index) => {
            const eye = new TargetCamera(`eye${index}`, new Vector3(x, 0, 0), scene);
            eye.isRigCamera = true;
            eye.rigParent = head;
            return eye;
        });
        head._rigCameras.push(...eyes);
        head._cascadePostProcessesToRigCams();
        return eyes;
    };

    const renderMultiview = (head: Camera, size = 64) => {
        const output = new MultiviewRenderTarget(scene, { width: size, height: size });
        head.outputRenderTarget = output;
        head._renderingMultiview = true;
        return output;
    };

    const render = async () => {
        await scene.whenReadyAsync();
        scene.render();
    };

    // the post-processes that ran, with the camera of the scene when they ran, and the layer of the output they wrote
    const spyOnPostProcessing = () => {
        const finalized: { camera: string; postProcesses: string[]; target: any; layer: number }[] = [];
        const finalizeFrame = scene.postProcessManager._finalizeFrame;
        // (it observes the frames without changing them: every argument is forwarded, and the result returned)
        vi.spyOn(scene.postProcessManager, "_finalizeFrame").mockImplementation((...args) => {
            const [, target, , postProcesses, , layer = 0] = args;
            const ran = postProcesses ?? (scene.activeCamera!._postProcesses.filter((postProcess) => !!postProcess) as PostProcess[]);
            finalized.push({ camera: scene.activeCamera!.name, postProcesses: ran.map((postProcess) => postProcess.name), target, layer });
            return finalizeFrame.call(scene.postProcessManager, ...args);
        });
        return finalized;
    };

    it("runs the post-processes of each eye as the eye, into the layer of the eye, after one draw of both eyes", async () => {
        const head = createHead();
        new PassPostProcess("pass", 1, head);
        const eyes = addEyes(head);
        const output = renderMultiview(head);
        const finalized = spyOnPostProcessing();
        const draws: string[] = [];
        scene.onBeforeDrawPhaseObservable.add(() => draws.push(scene.activeCamera!.name));

        await render();

        // one draw, of both eyes
        expect(draws).toEqual(["head"]);
        expect(finalized.map(({ camera, postProcesses, layer }) => ({ camera, postProcesses, layer }))).toEqual([
            { camera: "eye0", postProcesses: ["pass"], layer: 0 },
            { camera: "eye1", postProcesses: ["pass"], layer: 1 },
        ]);
        // the layers of the output of the head
        expect(finalized[0].target).toBe(finalized[1].target);
        expect(finalized[0].target.is2DArray).toBe(true);
        expect(finalized[0].target.width).toBe(output.getRenderWidth());
        // the head is the camera of the scene again
        expect(scene.activeCamera).toBe(head);
        expect(eyes[0]._postProcesses[0]).toBe(head._postProcesses[0]);
    });

    it("writes both eyes into the output in one multiview draw, after the post-processes of each eye", async () => {
        const head = createHead();
        new PassPostProcess("pass", 1, head);
        addEyes(head);
        const output = renderMultiview(head);
        const finalized = spyOnPostProcessing();
        const bound: any[] = [];
        const bindMultiviewFramebuffer = engine.bindMultiviewFramebuffer;
        vi.spyOn(engine, "bindMultiviewFramebuffer").mockImplementation((target) => {
            bound.push(target);
            bindMultiviewFramebuffer.call(engine, target);
        });

        await render();

        // the last pass of each eye writes a texture array of the head's, never the output (a WebXR layer is only a multiview framebuffer)
        expect(finalized.map(({ target }) => target === output.renderTarget)).toEqual([false, false]);
        // then the output, both eyes at once
        expect(bound[bound.length - 1]).toBe(output.renderTarget);
    });

    it("renders the eyes without post-processes until they can run for each eye, never a single view into both eyes", async () => {
        const head = createHead();
        new PassPostProcess("pass", 1, head);
        addEyes(head);
        renderMultiview(head);
        // the shaders of the eyes' path still compile
        vi.spyOn(scene, "_prepareMultiviewPostProcessing").mockReturnValue(null);
        const finalized = spyOnPostProcessing();
        const prepareFrame = vi.spyOn(scene.postProcessManager, "_prepareFrame");

        await render();

        expect(finalized).toEqual([]);
        expect(prepareFrame).not.toHaveBeenCalled();
    });

    it("gives the post-processes attached before or after the eyes exist to the eyes", async () => {
        // attached before the session (the camera has no eyes yet)
        const head = createHead();
        const before = new PassPostProcess("before", 1, head);
        addEyes(head);
        renderMultiview(head);
        // and after
        new PassPostProcess("after", 1, head);
        const finalized = spyOnPostProcessing();

        await render();

        expect(finalized.map(({ camera, postProcesses }) => `${camera}: ${postProcesses.join(", ")}`)).toEqual(["eye0: before, after", "eye1: before, after"]);

        // detached: the eyes run the other one only
        head.detachPostProcess(before);
        finalized.length = 0;
        await render();
        expect(finalized.map(({ camera, postProcesses }) => `${camera}: ${postProcesses.join(", ")}`)).toEqual(["eye0: after", "eye1: after"]);
    });

    it("renders the eyes into the output without post-processes, and releases its targets, once the post-processes are gone", async () => {
        const head = createHead();
        const pass = new PassPostProcess("pass", 1, head);
        addEyes(head);
        const output = renderMultiview(head);
        await render();
        const postProcessing = head._multiviewPostProcessing as any;
        expect(postProcessing._sceneColors.length).toBe(1);

        pass.dispose(head);
        const finalized = spyOnPostProcessing();
        const bound: any[] = [];
        const bindMultiviewFramebuffer = engine.bindMultiviewFramebuffer;
        vi.spyOn(engine, "bindMultiviewFramebuffer").mockImplementation((target) => {
            bound.push(target);
            bindMultiviewFramebuffer.call(engine, target);
        });
        await render();

        expect(postProcessing._sceneColors.length).toBe(0);
        expect(postProcessing._sceneTarget).toBeNull();
        // the head renders into its output, with no post-process
        expect(bound).toEqual([output.renderTarget]);
        expect(finalized.every(({ postProcesses }) => postProcesses.length === 0)).toBe(true);
    });

    it("renders into targets of the size of the output, when the output changes size", async () => {
        const head = createHead();
        new PassPostProcess("pass", 1, head);
        addEyes(head);
        renderMultiview(head, 64);
        await render();
        const postProcessing = head._multiviewPostProcessing as any;
        expect(postProcessing._sceneColors[0].width).toBe(64);
        const outputLayers = postProcessing._eyeOutputs;
        expect(outputLayers.width).toBe(64);

        // the session's layer is resized (a new framebuffer scale factor)
        const output = renderMultiview(head, 96);
        await render();

        expect(postProcessing._sceneColors[0].width).toBe(96);
        expect(postProcessing._sceneColors[0].height).toBe(96);
        expect(postProcessing._sceneTarget.width).toBe(96);
        expect(postProcessing._eyeOutputs.width).toBe(output.getRenderWidth());
        expect(postProcessing._eyeOutputs).not.toBe(outputLayers);
    });

    it("releases its targets when the camera stops rendering both eyes at once, or is disposed", async () => {
        const head = createHead();
        new PassPostProcess("pass", 1, head);
        const eyes = addEyes(head);
        const output = renderMultiview(head);
        await render();
        const postProcessing = head._multiviewPostProcessing as any;
        const release = vi.spyOn(postProcessing, "dispose");

        // the eyes render one at a time (the session has no multiview layer anymore)
        head._renderingMultiview = false;
        head.outputRenderTarget = null;
        eyes.forEach((eye) => (eye.outputRenderTarget = output));
        await render();
        expect(release).toHaveBeenCalledTimes(1);
        expect(head._multiviewPostProcessing).toBeNull();

        // and both at once again, then the camera goes
        eyes.forEach((eye) => (eye.outputRenderTarget = null));
        renderMultiview(head);
        await render();
        const again = head._multiviewPostProcessing as any;
        expect(again).not.toBe(postProcessing);
        expect(again._sceneColors.length).toBe(1);
        const releaseAgain = vi.spyOn(again, "dispose");
        head.dispose();
        expect(releaseAgain).toHaveBeenCalledTimes(1);
        expect(again._sceneColors.length).toBe(0);
        expect(again._layerPostProcess).toBeNull();
    });

    it("does not change the post-processing of a camera rendering a single view", async () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        new PassPostProcess("pass", 1, camera);
        const finalized = spyOnPostProcessing();

        await render();

        expect(finalized.map(({ camera, postProcesses, layer, target }) => ({ camera, postProcesses, layer, target }))).toEqual([
            { camera: "camera", postProcesses: ["pass"], layer: 0, target: undefined },
        ]);
        expect(camera._multiviewPostProcessing).toBeFalsy();
    });

    it("does not warn about post-processes of a camera rendering both eyes at once", async () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const head = createHead();
        new PassPostProcess("pass", 1, head);
        addEyes(head);
        renderMultiview(head);

        await render();
        scene.render();

        expect(warn.mock.calls.filter(([message]) => `${message}`.includes("multiview"))).toEqual([]);
    });

    it("leaves the post-processes of the camera alone on an engine without multiview (a native engine)", async () => {
        const head = createHead();
        new PassPostProcess("pass", 1, head);
        addEyes(head);
        renderMultiview(head);
        engine.getCaps().multiview = null;

        scene.render();

        expect(head._multiviewPostProcessing).toBeFalsy();
    });

    it("renders the eyes without post-processes when post-processes are disabled in the scene", async () => {
        const head = createHead();
        new PassPostProcess("pass", 1, head);
        addEyes(head);
        const output = renderMultiview(head);
        scene.postProcessesEnabled = false;
        const bound: any[] = [];
        const bindMultiviewFramebuffer = engine.bindMultiviewFramebuffer;
        vi.spyOn(engine, "bindMultiviewFramebuffer").mockImplementation((target) => {
            bound.push(target);
            bindMultiviewFramebuffer.call(engine, target);
        });

        await render();

        expect(bound).toEqual([output.renderTarget]);
    });

    // the layer of the eyes' output each pass draws into last, while the eyes run their post-processes
    const recordEyeOutputWrites = (postProcessing: any) => {
        const written = new Map<number, string>();
        let bound: { target: unknown; layer: number } = { target: null, layer: 0 };
        const bindFramebuffer = (engine as ThinEngine).bindFramebuffer;
        vi.spyOn(engine as ThinEngine, "bindFramebuffer").mockImplementation((target, faceIndex, w, h, fullscreen, lod, layer) => {
            bound = { target, layer: layer ?? 0 };
            bindFramebuffer.call(engine as ThinEngine, target, faceIndex, w, h, fullscreen, lod, layer);
        });
        const apply = PostProcess.prototype.apply;
        vi.spyOn(PostProcess.prototype, "apply").mockImplementation(function (this: PostProcess) {
            const effect = apply.call(this);
            if (effect && bound.target === postProcessing()?._eyeOutputs) {
                written.set(bound.layer, this.name);
            }
            return effect;
        });
        return written;
    };

    it.each([
        // the eyes with a post-process of their own, and the type of its texture
        ["the left eye only", [Constants.TEXTURETYPE_HALF_FLOAT, null], Constants.TEXTURETYPE_HALF_FLOAT],
        ["the right eye only", [null, Constants.TEXTURETYPE_HALF_FLOAT], Constants.TEXTURETYPE_HALF_FLOAT],
        ["both eyes, the left one first", [Constants.TEXTURETYPE_UNSIGNED_BYTE, Constants.TEXTURETYPE_HALF_FLOAT], Constants.TEXTURETYPE_UNSIGNED_BYTE],
        ["both eyes, the right one with another type", [Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTURETYPE_UNSIGNED_BYTE], Constants.TEXTURETYPE_HALF_FLOAT],
    ] as const)("runs the post-processes of %s, the other eye presenting the color of the scene", async (_name, types, sceneColorType) => {
        const head = createHead();
        const eyes = addEyes(head);
        types.forEach((type, eye) => {
            if (type !== null) {
                new PassPostProcess(`own${eye}`, 1, eyes[eye], undefined, undefined, false, type);
            }
        });
        renderMultiview(head);
        const written = recordEyeOutputWrites(() => head._multiviewPostProcessing);
        const draws: string[] = [];
        scene.onBeforeDrawPhaseObservable.add(() => draws.push(scene.activeCamera!.name));

        await render();
        written.clear();
        draws.length = 0;
        scene.render();

        // one draw of both eyes, into the views the post-processes of the eyes read, of the type of the first post-process of the eyes
        expect(draws).toEqual(["head"]);
        const postProcessing = head._multiviewPostProcessing as any;
        expect(postProcessing._sceneColors.length).toBe(1);
        expect(postProcessing._sceneColors[0].texture.type).toBe(sceneColorType);
        expect(Object.fromEntries(written)).toEqual(Object.fromEntries(types.map((type, eye) => [eye, type === null ? "multiviewLayer" : `own${eye}`])));
    });

    describe("textures the post-processes sample in screen space", () => {
        beforeEach(() => {
            // multi render targets, which NullEngine does not create
            engine.getCaps().maxDrawBuffers = 8;
            engine.getCaps().drawBuffersExtension = true;
            vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
            vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
                const target = new RenderTargetWrapper(true, false, size, engine);
                target.setTextures(
                    Array.from({ length: options.textureCount! + (options.generateDepthTexture ? 1 : 0) }, () => {
                        const texture = new InternalTexture(engine, InternalTextureSource.MultiRenderTarget);
                        texture.width = target.width;
                        texture.height = target.height;
                        return texture;
                    })
                );
                return target;
            });
            vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation((target, isCube, onBeforeUnbind) =>
                engine.unBindFramebuffer(target, isCube, onBeforeUnbind)
            );
            vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
            vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
        });

        // the passes of a texture: the camera of the scene and the render target bound
        const renderAndRecordPasses = (target: RenderTargetTexture) => {
            const passes: { camera: string; target: unknown }[] = [];
            const observer = target.onBeforeRenderObservable.add(() => passes.push({ camera: scene.activeCamera!.name, target: engine._currentRenderTarget }));
            target.render();
            target.onBeforeRenderObservable.remove(observer);
            return passes;
        };

        const createTarget = (multi = false) => {
            const target = multi ? new MultiRenderTarget("gbuffer", 64, 2, scene, { generateDepthTexture: true }) : new RenderTargetTexture("depth", 64, scene);
            target.renderList = scene.meshes.slice();
            target._renderEyeTargetsInMultiview = true;
            return target;
        };

        it.each([
            ["a texture", false],
            ["a multi render target", true],
        ])("renders %s into a target of each eye, and holds the view of an eye while its post-processes run", (_name, multi) => {
            const head = createHead();
            addEyes(head);
            renderMultiview(head);
            scene.updateTransformMatrix();
            const target = createTarget(multi as boolean);
            const own = target.renderTarget!;
            const ownTextures = multi ? (target as MultiRenderTarget).textures.map((texture) => texture.getInternalTexture()) : [];

            const passes = renderAndRecordPasses(target);

            expect(passes.map(({ camera }) => camera)).toEqual(["eye0", "eye1"]);
            expect(passes[0].target).toBe(own);
            const eyeTarget = target._getEyeTarget(1)!;
            expect(passes[1].target).toBe(eyeTarget);
            expect(eyeTarget).not.toBe(own);
            expect(eyeTarget.width).toBe(own.width);
            // the texture holds the view of the left eye, and the scene the textures holding the view of each eye
            expect(target.renderTarget).toBe(own);
            expect(scene._eyeTargetTextures).toContain(target);
            expect(scene.activeCamera).toBe(head);

            target._useEyeTarget(1);
            expect(target.renderTarget).toBe(eyeTarget);
            expect(target.getInternalTexture()).toBe(eyeTarget.texture);
            if (multi) {
                const textures = (target as MultiRenderTarget).textures;
                expect(textures.map((texture) => texture.getInternalTexture())).toEqual(eyeTarget.textures);
                expect(textures[0].getInternalTexture()).not.toBe(ownTextures[0]);
            }
            target._useEyeTarget(0);
            expect(target.renderTarget).toBe(own);
            if (multi) {
                expect((target as MultiRenderTarget).textures.map((texture) => texture.getInternalTexture())).toEqual(ownTextures);
            }
        });

        it("renders the view of the camera, and releases the targets of the eyes, when the eyes render one at a time", () => {
            const head = createHead();
            const eyes = addEyes(head);
            renderMultiview(head);
            scene.updateTransformMatrix();
            const target = createTarget();
            target.render();
            const eyeTarget = target._getEyeTarget(1)!;
            const release = vi.spyOn(eyeTarget, "dispose");

            head._renderingMultiview = false;
            head.outputRenderTarget = null;
            scene.activeCamera = eyes[1];
            const passes = renderAndRecordPasses(target);

            expect(passes).toEqual([{ camera: "eye1", target: target.renderTarget }]);
            expect(release).toHaveBeenCalled();
            expect(target._eyeTargetCount).toBe(0);
            expect(scene._eyeTargetTextures).not.toContain(target);
        });

        it("creates the targets of the eyes again when the texture is resized, and releases them with the texture", () => {
            const head = createHead();
            addEyes(head);
            renderMultiview(head);
            scene.updateTransformMatrix();
            const target = createTarget();
            target.render();
            const eyeTarget = target._getEyeTarget(1)!;
            const release = vi.spyOn(eyeTarget, "dispose");

            target.resize(32);
            expect(release).toHaveBeenCalled();
            target.render();
            const resized = target._getEyeTarget(1)!;
            expect(resized).not.toBe(eyeTarget);
            expect(resized.width).toBe(32);

            const releaseResized = vi.spyOn(resized, "dispose");
            target.dispose();
            expect(releaseResized).toHaveBeenCalled();
            expect(scene._eyeTargetTextures).not.toContain(target);
        });

        it("renders with the view of the left eye a texture that does not ask for the views of the eyes, or renders another camera", () => {
            const head = createHead();
            addEyes(head);
            renderMultiview(head);
            scene.updateTransformMatrix();
            const target = createTarget();
            target._renderEyeTargetsInMultiview = false;
            expect(renderAndRecordPasses(target).map(({ camera }) => camera)).toEqual(["eye0"]);

            const other = new FreeCamera("other", new Vector3(0, 0, -5), scene);
            const ofOther = createTarget();
            ofOther.activeCamera = other;
            expect(renderAndRecordPasses(ofOther).map(({ camera }) => camera)).toEqual(["other"]);
            expect(ofOther._eyeTargetCount).toBe(0);
            expect(ofOther.activeCamera).toBe(other);

            // a texture rendering the view of the camera itself renders the views of its eyes, and keeps its camera
            const ofHead = createTarget();
            ofHead.activeCamera = head;
            expect(renderAndRecordPasses(ofHead).map(({ camera }) => camera)).toEqual(["eye0", "eye1"]);
            expect(ofHead.activeCamera).toBe(head);
        });

        it("gives the post-processes of each eye the geometry buffer and the depth map of the eye", async () => {
            const head = createHead();
            const geometryBuffer = scene.enableGeometryBufferRenderer()!;
            const depthRenderer = scene.enableDepthRenderer();
            const pass = new PassPostProcess("pass", 1, head);
            const sampled: { camera: string; geometry: Nullable<InternalTexture>; depth: Nullable<InternalTexture> }[] = [];
            pass.onApplyObservable.add(() => {
                sampled.push({
                    camera: scene.activeCamera!.name,
                    geometry: geometryBuffer.getGBuffer().textures[0].getInternalTexture(),
                    depth: depthRenderer.getDepthMap().getInternalTexture(),
                });
            });
            addEyes(head);
            renderMultiview(head);

            await render();

            const gBuffer = geometryBuffer.getGBuffer();
            const depthMap = depthRenderer.getDepthMap();
            expect(sampled).toEqual([
                { camera: "eye0", geometry: gBuffer._getEyeTarget(0)!.textures![0], depth: depthMap._getEyeTarget(0)!.texture },
                { camera: "eye1", geometry: gBuffer._getEyeTarget(1)!.textures![0], depth: depthMap._getEyeTarget(1)!.texture },
            ]);
            expect(sampled[0].geometry).not.toBe(sampled[1].geometry);
            expect(sampled[0].depth).not.toBe(sampled[1].depth);
            // the left eye's views again once the post-processes ran
            expect(gBuffer.textures[0].getInternalTexture()).toBe(sampled[0].geometry);
            expect(depthMap.getInternalTexture()).toBe(sampled[0].depth);
        });
        it("renders a depth map once, with the view of the left eye, when the eyes run no post-process, and per eye when they do", async () => {
            const head = createHead();
            const depthRenderer = scene.enableDepthRenderer();
            addEyes(head);
            renderMultiview(head);
            const depthMap = depthRenderer.getDepthMap();
            const passes: string[] = [];
            depthMap.onBeforeRenderObservable.add(() => passes.push(scene.activeCamera!.name));
            const eyeTargets = () => depthMap._eyeTargetCount;

            await render();
            passes.length = 0;
            scene.render();
            expect(passes).toEqual(["eye0"]);
            expect(eyeTargets()).toBe(0);

            // the post-processes of the eyes ask for the view of each eye, and release it when they go
            const pass = new PassPostProcess("pass", 1, head);
            await render();
            passes.length = 0;
            scene.render();
            expect(passes).toEqual(["eye0", "eye1"]);
            expect(eyeTargets()).toBe(2);

            pass.dispose(head);
            passes.length = 0;
            scene.render();
            expect(passes).toEqual(["eye0"]);
            expect(eyeTargets()).toBe(0);
        });

        it("renders the prepass of both eyes at once, and gives the post-processes of each eye the prepass of the eye", async () => {
            const head = createHead();
            const prePassRenderer = scene.enablePrePassRenderer()!;
            // a post-process reading the depth of the prepass
            const pass = new PassPostProcess("pass", 1, head);
            pass._prePassEffectConfiguration = { name: "depth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
            const eyes = addEyes(head);
            renderMultiview(head);
            const finalized = spyOnPostProcessing();
            const copies: { layer: number; targets: unknown[]; camera: string }[] = [];
            vi.spyOn(engine, "_copyMultiviewLayer").mockImplementation((_layers, layer, targets) =>
                copies.push({ layer, targets: targets.slice(), camera: scene.activeCamera!.name })
            );
            const afterDraw = prePassRenderer._afterDraw;
            const prePassPostProcessing: string[] = [];
            vi.spyOn(prePassRenderer, "_afterDraw").mockImplementation((faceIndex, layer) => {
                prePassPostProcessing.push(scene.activeCamera!.name);
                return afterDraw.call(prePassRenderer, faceIndex, layer);
            });
            // (each eye runs them with a destination of its own)
            const afterDrawEye = prePassRenderer._afterDrawEye;
            vi.spyOn(prePassRenderer, "_afterDrawEye").mockImplementation((...args) => {
                prePassPostProcessing.push(scene.activeCamera!.name);
                return afterDrawEye.call(prePassRenderer, ...args);
            });
            const draws: { camera: string; target: unknown }[] = [];
            scene.onBeforeDrawPhaseObservable.add(() => draws.push({ camera: scene.activeCamera!.name, target: engine._currentRenderTarget }));

            await render();
            draws.length = copies.length = prePassPostProcessing.length = finalized.length = 0;
            scene.render();

            const postProcessing = head._multiviewPostProcessing as any;
            expect(postProcessing.renderingPrePass).toBe(true);
            // with the multisampling of the output at least (a multisampled WebXR layer on Quest loses the context otherwise)
            expect(postProcessing._sceneTarget.samples).toBe(Math.max(prePassRenderer.samples, head.outputRenderTarget!.samples));
            // one draw of both eyes, into a texture array for each texture of the prepass
            const prePassTextures = prePassRenderer.defaultRT.textures.slice(0, prePassRenderer.defaultRT.count).map((texture) => texture.getInternalTexture());
            expect(prePassTextures.length).toBe(2);
            expect(draws).toEqual([{ camera: "head", target: postProcessing._sceneTarget }]);
            expect(postProcessing._sceneTarget._colorTextureArrays?.length ?? postProcessing._sceneColors.length).toBe(2);
            // then the prepass of each eye, its post-processes, and the post-processes of the eye
            expect(copies).toEqual([
                { layer: 0, targets: prePassTextures, camera: "eye0" },
                { layer: 1, targets: prePassTextures, camera: "eye1" },
            ]);
            expect(prePassPostProcessing).toEqual(["head", "eye0", "eye1"]);
            expect(finalized.map(({ camera, layer }) => ({ camera, layer }))).toEqual([
                { camera: "eye0", layer: 0 },
                { camera: "eye1", layer: 1 },
            ]);
            // the first post-process of each eye reads the prepass
            expect((eyes[1]._postProcesses[0] as any)._forcedOutputTexture).toBe(prePassRenderer.defaultRT.renderTarget);
        });

        // a post-process reading the depth of the prepass (SSAO2, for e.g.)
        const createPrePassEffect = (head: Camera) => {
            const prePassRenderer = scene.enablePrePassRenderer()!;
            const pass = new PassPostProcess("pass", 1, head);
            pass._prePassEffectConfiguration = { name: "depth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
            return { prePassRenderer, pass };
        };

        // the shaders of the eyes' path compile: they are imported and compiled asynchronously, in the first frames of a session
        const pendEyePath = () => {
            const isReady = PostProcess.prototype.isReady;
            return vi.spyOn(PostProcess.prototype, "isReady").mockImplementation(function (this: PostProcess) {
                return this.name === "multiviewLayer" ? false : isReady.call(this);
            });
        };

        const renderFrames = async (count = 3) => {
            for (let frame = 0; frame < count; frame++) {
                await vi.dynamicImportSettled();
                scene.render();
            }
        };

        // what the head's draw binds and compiles: its framebuffer, the attachments of the prepass, and the prepass outputs of its materials
        const recordHeadDraw = (renderPassId: () => number, head?: Camera) => {
            const draws: { target: unknown; prePassAttachments: boolean; prePassDefines: boolean | undefined }[] = [];
            let drawing = false;
            let prePassAttachments = false;
            vi.mocked(engine.bindAttachments).mockImplementation((attachments) => {
                if (drawing && attachments.length > 1) {
                    prePassAttachments = true;
                }
            });
            scene.onBeforeDrawPhaseObservable.add(() => {
                if (head && scene.activeCamera !== head) {
                    return;
                }
                drawing = true;
                prePassAttachments = false;
                draws.push({ target: engine._currentRenderTarget, prePassAttachments: false, prePassDefines: undefined });
            });
            scene.onAfterDrawPhaseObservable.add(() => {
                if (!drawing) {
                    return;
                }
                drawing = false;
                const draw = draws[draws.length - 1];
                draw.prePassAttachments = prePassAttachments;
                draw.prePassDefines = (scene.meshes[0].subMeshes[0]._getDrawWrapper(renderPassId())?.defines as any)?.PREPASS;
            });
            return draws;
        };

        // a camera rendering a single view to the canvas before or after the head (a spectator view), with an effect of its own on the prepass
        const createSpectator = () => {
            const spectator = new FreeCamera("spectator", new Vector3(0, 0, -5), scene);
            const spectatorPass = new PassPostProcess("spectatorPass", 1, spectator);
            spectatorPass._prePassEffectConfiguration = { name: "depth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
            return spectator;
        };

        // the head alone, or first or second of the active cameras: the first camera is not bound by the scene, and nothing before it binds
        // the output of the head
        const HeadPositions = [
            ["the only camera", (head: Camera) => [head]],
            ["the first of the active cameras", (head: Camera) => [head, createSpectator()]],
            ["after another camera", (head: Camera) => [createSpectator(), head]],
        ] as const;

        it.each(HeadPositions)("renders without the prepass, in one mode, while the path of the eyes is not ready, then with it: the head %s", async (_name, cameras) => {
            const head = createHead();
            const { prePassRenderer } = createPrePassEffect(head);
            addEyes(head);
            const output = renderMultiview(head);
            const activeCameras = cameras(head);
            if (activeCameras.length > 1) {
                scene.activeCameras = activeCameras.slice();
            }
            const finalized = spyOnPostProcessing();
            // the cameras composing the prepass
            const composedBy: string[] = [];
            const directRender = scene.postProcessManager._directRender;
            vi.spyOn(scene.postProcessManager, "_directRender").mockImplementation((...args) => {
                composedBy.push(scene.activeCamera!.name);
                return directRender.call(scene.postProcessManager, ...args);
            });
            const draws = recordHeadDraw(() => scene._getCameraRenderPassId(head), head);
            const pending = pendEyePath();

            await renderFrames();

            // the prepass is on (the effect asks for it), but the head draws as without it: into its output, with the attachment of its
            // output only, and materials without prepass outputs; nothing composes the prepass, and no single view is drawn into both eyes
            expect(scene.prePassRenderer!.defaultRT.enabled).toBe(true);
            expect((head._multiviewPostProcessing as any)._sceneTarget).toBeNull();
            expect(draws.length).toBeGreaterThan(0);
            for (const draw of draws) {
                expect(draw).toEqual({ target: output.renderTarget, prePassAttachments: false, prePassDefines: false });
            }
            expect(finalized.filter(({ camera }) => camera !== "spectator")).toEqual([]);
            expect(composedBy.filter((camera) => camera !== "spectator")).toEqual([]);
            // the suspension is kept with the camera, which does not outlive it
            expect((prePassRenderer as any)._suspendedCameras).toBeInstanceOf(WeakSet);
            expect((prePassRenderer as any)._suspendedCameras.has(head)).toBe(true);
            // the prepass renders again for what renders after the head
            expect(prePassRenderer._sceneTargetSuspended).toBe(false);
            expect(scene.prePass).toBe(true);

            // the shaders of the path are ready: the head draws both eyes into the prepass of its eyes, with the prepass outputs
            pending.mockRestore();
            draws.length = 0;
            await renderFrames();
            const postProcessing = head._multiviewPostProcessing as any;
            expect(postProcessing.renderingPrePass).toBe(true);
            expect(draws[draws.length - 1]).toEqual({ target: postProcessing._sceneTarget, prePassAttachments: true, prePassDefines: true });
            expect(
                finalized
                    .filter(({ camera }) => camera.startsWith("eye"))
                    .slice(-2)
                    .map(({ camera }) => camera)
            ).toEqual(["eye0", "eye1"]);
            expect((prePassRenderer as any)._suspendedCameras.has(head)).toBe(false);
        });

        it.each(HeadPositions)("keeps what a camera observer draws into the views of the eyes before their draw, with the prepass: the head %s", async (_name, cameras) => {
            const head = createHead();
            createPrePassEffect(head);
            addEyes(head);
            renderMultiview(head);
            const activeCameras = cameras(head);
            if (activeCameras.length > 1) {
                scene.activeCameras = activeCameras.slice();
            }
            await render();
            const postProcessing = head._multiviewPostProcessing as any;
            expect(postProcessing.renderingPrePass).toBe(true);

            // an observer drawing into the views of the eyes (a distinguishable color), then what the frame clears and draws there
            const drawnColor = new Color4(1, 0, 1, 1);
            const events: string[] = [];
            const clear = engine.clear;
            vi.spyOn(engine, "clear").mockImplementation((color, backBuffer, depth, stencil) => {
                if (engine._currentRenderTarget === postProcessing._sceneTarget) {
                    events.push(color === drawnColor ? "observer draws" : `clear${backBuffer ? " color" : ""}${depth ? " depth" : ""}`);
                }
                clear.call(engine, color, backBuffer, depth, stencil);
            });
            scene.onBeforeCameraRenderObservable.add((camera) => {
                if (camera === head) {
                    engine.clear(drawnColor, true, false, false);
                }
            });
            scene.onBeforeDrawPhaseObservable.add(() => {
                if (scene.activeCamera === head) {
                    events.push("scene draws");
                }
            });

            scene.render();

            // the views are cleared before the observer, once: what it drew stays for the draw of the eyes
            const observer = events.indexOf("observer draws");
            expect(observer).toBeGreaterThan(0);
            expect(events.slice(0, observer).some((event) => event.startsWith("clear"))).toBe(true);
            expect(events.slice(observer + 1)).toEqual(["scene draws"]);
        });

        it("starts the prepass of a camera rendering after the head anew, not on the prepass the eyes of the head leave", async () => {
            const head = createHead();
            createPrePassEffect(head);
            addEyes(head);
            renderMultiview(head);
            const spectator = createSpectator();
            scene.activeCameras = [head, spectator];
            await render();
            expect((head._multiviewPostProcessing as any).renderingPrePass).toBe(true);
            // the clears of the color of the prepass of the spectator (the eyes of the head leave the prepass of the right eye in it)
            const colorClears: unknown[] = [];
            const clear = engine.clear;
            vi.spyOn(engine, "clear").mockImplementation((color, backBuffer, depth, stencil) => {
                if (scene.activeCamera === spectator && backBuffer && engine._currentRenderTarget === scene.prePassRenderer!.defaultRT.renderTarget) {
                    colorClears.push(color);
                }
                clear.call(engine, color, backBuffer, depth, stencil);
            });

            scene.render();

            expect(colorClears).toContain(scene.clearColor);

            // two cameras rendering single views to the canvas still accumulate (an overlay)
            const overlay = createSpectator();
            scene.activeCameras = [spectator, overlay];
            await render();
            colorClears.length = 0;
            vi.mocked(engine.clear).mockImplementation((color, backBuffer, depth, stencil) => {
                if (scene.activeCamera === overlay && backBuffer && engine._currentRenderTarget === scene.prePassRenderer!.defaultRT.renderTarget) {
                    colorClears.push(color);
                }
                clear.call(engine, color, backBuffer, depth, stencil);
            });
            scene.render();
            expect(colorClears).not.toContain(scene.clearColor);
        });

        it("does not jitter the eyes for TAA while the path of the eyes is not ready, as they render without it", async () => {
            RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
            engine.getCaps().texelFetch = true;
            const head = createHead();
            const eyes = addEyes(head);
            const projections = eyes.map((eye) => {
                eye.freezeProjectionMatrix(Matrix.PerspectiveFovLH(1.2, 1, 0.1, 100));
                return eye.getProjectionMatrix().clone();
            });
            renderMultiview(head);
            const pipeline = new TAARenderingPipeline("taa", scene, [head]);
            const jittered = () => eyes.some((eye, index) => !eye.getProjectionMatrix().equals(projections[index]));
            const pending = pendEyePath();

            const finalized = spyOnPostProcessing();
            await renderFrames();
            expect(finalized).toEqual([]);
            expect(jittered()).toBe(false);

            pending.mockRestore();
            await renderFrames();
            expect(finalized.slice(-2).map(({ camera, postProcesses }) => `${camera}: ${postProcesses.join(", ")}`)).toEqual(["eye0: TAA, TAAPass", "eye1: TAA, TAAPass"]);
            expect(jittered()).toBe(true);
            pipeline.dispose();
            expect(jittered()).toBe(false);
        });

        it("draws the eyes for TAA with one sample of the sequence of each eye in each frame, which each eye goes through whole", async () => {
            RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
            engine.getCaps().texelFetch = true;
            const head = createHead();
            const eyes = addEyes(head);
            const projections = eyes.map((eye) => {
                eye.freezeProjectionMatrix(Matrix.PerspectiveFovLH(1.2, 1, 0.1, 100));
                return eye.getProjectionMatrix().clone();
            });
            renderMultiview(head);
            const pipeline = new TAARenderingPipeline("taa", scene, [head]);
            const samples = (pipeline as unknown as { _taaThinPostProcess: { samples: number } })._taaThinPostProcess.samples;
            // the jitter of each eye when both eyes are drawn (once, before the post-processes of each eye)
            const drawn = eyes.map(() => new Set<string>());
            scene.onBeforeDrawPhaseObservable.add(() => {
                eyes.forEach((eye, index) => {
                    const m = eye.getProjectionMatrix().m;
                    drawn[index].add([m[8] - projections[index].m[8], m[9] - projections[index].m[9]].map((value) => value.toFixed(6)).join());
                });
            });
            // (the eyes take their first frame to start: the frames after go through the sequence)
            await renderFrames(1);
            engine.endFrame();
            drawn.forEach((set) => set.clear());

            for (let frame = 0; frame < samples; frame++) {
                await renderFrames(1);
                engine.endFrame();
            }

            // the post-processes of the eyes keep the jitter the eyes were drawn with: they do not take every other sample
            expect(drawn.map((set) => set.size)).toEqual([samples, samples]);
            pipeline.dispose();
        });

        it("keeps the prepass of a camera rendering a single view, before and after a camera rendering both eyes at once without it", async () => {
            const head = createHead();
            createPrePassEffect(head);
            addEyes(head);
            const output = renderMultiview(head);
            const mono = new FreeCamera("mono", new Vector3(0, 0, -5), scene);
            const monoPass = new PassPostProcess("monoPass", 1, mono);
            monoPass._prePassEffectConfiguration = { name: "depth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
            scene.activeCameras = [mono, head];
            pendEyePath();
            const passes: { camera: string; target: unknown; prePass: boolean }[] = [];
            scene.onBeforeDrawPhaseObservable.add(() => passes.push({ camera: scene.activeCamera!.name, target: engine._currentRenderTarget, prePass: scene.prePass }));

            await renderFrames();

            const prePassTarget = scene.prePassRenderer!.defaultRT.renderTarget;
            expect(passes.slice(-2)).toEqual([
                { camera: "mono", target: prePassTarget, prePass: true },
                { camera: "head", target: output.renderTarget, prePass: false },
            ]);
            const defines = (renderPassId: number) => (scene.meshes[0].subMeshes[0]._getDrawWrapper(renderPassId)?.defines as any)?.PREPASS;
            expect(defines(mono.renderPassId)).toBe(true);
            expect(defines(scene._getCameraRenderPassId(head))).toBe(false);
        });

        // The composition of the prepass (the subsurface scattering of materials, then the image processing) runs for each eye, and writes
        // where the eye continues from: the input of the first post-process of the eye, or the layer of the eye when it has none. The eyes
        // can have different chains (an effect attached to one eye), and the head none: the composition never writes the output of the
        // head's draw, nor the canvas, where another camera (a spectator view) rendered before the head.
        const EyeEffects = [
            ["the right eye only", { head: false, left: false, right: true }],
            ["the left eye only", { head: false, left: true, right: false }],
            ["each eye, its own", { head: false, left: true, right: true }],
            ["the head (both eyes), and the right eye", { head: true, left: false, right: true }],
        ] as const;
        const SpectatorPositions = [
            ["the head alone", null],
            ["a spectator before the head", "before"],
            ["a spectator after the head", "after"],
        ] as const;

        for (const [effectsName, effects] of EyeEffects) {
            for (const [camerasName, spectatorPosition] of SpectatorPositions) {
                it(`composes the prepass of each eye into the input of its chain, or into its layer, never the canvas: an effect on ${effectsName}, ${camerasName}`, async () => {
                    const head = createHead();
                    const prePassRenderer = scene.enablePrePassRenderer()!;
                    // a material with subsurface scattering enables the prepass and its composition, as PBRBaseMaterial.setPrePassRenderer
                    vi.spyOn(scene.meshes[0].material ?? scene.defaultMaterial, "setPrePassRenderer").mockImplementation(() => {
                        scene.enableSubSurfaceForPrePass()!.enabled = true;
                        return true;
                    });
                    const eyes = addEyes(head);
                    if (effects.head) {
                        new PassPostProcess("ofHead", 1, head);
                    }
                    if (effects.left) {
                        new PassPostProcess("ofLeft", 1, eyes[0]);
                    }
                    if (effects.right) {
                        new PassPostProcess("ofRight", 1, eyes[1]);
                    }
                    renderMultiview(head);
                    if (spectatorPosition) {
                        const spectator = new FreeCamera("spectator", new Vector3(0, 0, -5), scene);
                        scene.activeCameras = spectatorPosition === "before" ? [spectator, head] : [head, spectator];
                    }
                    // (the post-processes of the eyes are not the head's: the scene does not wait for them)
                    for (let frame = 0; frame < 6; frame++) {
                        await vi.dynamicImportSettled();
                        await scene.whenReadyAsync();
                        scene.render();
                    }
                    const postProcessing = head._multiviewPostProcessing as any;
                    expect(postProcessing.renderingPrePass).toBe(true);
                    expect(prePassRenderer.defaultRT._beforeCompositionPostProcesses.map((postProcess) => postProcess.name)).toEqual(["subSurfaceScattering"]);
                    // (the image processing of the prepass follows it for the first of the active cameras)
                    const composition = spectatorPosition === "before" ? ["subSurfaceScattering"] : ["subSurfaceScattering", "prePassComposition"];

                    // every post-process draw of a frame: the camera of the scene, the target bound and its layer
                    const draws: { postProcess: string; camera: string; target: unknown; layer: number }[] = [];
                    let boundLayer = 0;
                    const bindFramebuffer = (engine as ThinEngine).bindFramebuffer;
                    vi.spyOn(engine as ThinEngine, "bindFramebuffer").mockImplementation((target, faceIndex, w, h, fullscreen, lod, layer) => {
                        boundLayer = layer ?? 0;
                        bindFramebuffer.call(engine as ThinEngine, target, faceIndex, w, h, fullscreen, lod, layer);
                    });
                    const apply = PostProcess.prototype.apply;
                    vi.spyOn(PostProcess.prototype, "apply").mockImplementation(function (this: PostProcess) {
                        const effect = apply.call(this);
                        if (effect) {
                            draws.push({
                                postProcess: this.name,
                                camera: scene.activeCamera!.name,
                                target: engine._currentRenderTarget,
                                layer: engine._currentRenderTarget ? boundLayer : 0,
                            });
                        }
                        return effect;
                    });

                    scene.render();

                    // the canvas (no render target) is written by the spectator only: its pixels stay when the head renders after it
                    const canvasDraws = draws.filter((draw) => draw.target === null);
                    expect(canvasDraws.filter((draw) => draw.camera !== "spectator")).toEqual([]);
                    expect(canvasDraws.length).toBe(spectatorPosition ? 1 : 0);
                    // nor the output of the head, a multiview framebuffer a single view cannot be drawn into
                    expect(draws.filter((draw) => draw.target === head.outputRenderTarget!.renderTarget)).toEqual([]);

                    const eyeOutputs = postProcessing._eyeOutputs;
                    for (let eye = 0; eye < 2; eye++) {
                        const eyeDraws = draws.filter((draw) => draw.camera === `eye${eye}`);
                        const chain = eyes[eye]._postProcesses.filter((postProcess) => !!postProcess) as PostProcess[];
                        // the composition of the prepass of the eye, then the chain of the eye, end in the layer of the eye
                        expect(eyeDraws.map((draw) => draw.postProcess)).toEqual([...composition, ...chain.map((postProcess) => postProcess.name)]);
                        const last = eyeDraws[eyeDraws.length - 1];
                        expect({ target: last.target, layer: last.layer }).toEqual({ target: eyeOutputs, layer: eye });
                        // the composition writes the input of the first post-process of the eye, when it has one
                        const composed = eyeDraws[composition.length - 1];
                        expect(composed.target).toBe(chain.length ? chain[0].inputTexture : eyeOutputs);
                        // and only the layer of the eye is written in the target of the eyes
                        expect(eyeDraws.filter((draw) => draw.target === eyeOutputs).every((draw) => draw.layer === eye)).toBe(true);
                    }
                });
            }
        }

        it("leaves what the draw of the scene reads alone when the prepass is set up for the chain of an eye, in steady frames", async () => {
            const head = createHead();
            createPrePassEffect(head);
            const eyes = addEyes(head);
            // an image processing of the right eye only: the scene is drawn for the head, whose materials apply the image processing
            const ofRight = new PassPostProcess("ofRight", 1, eyes[1]);
            vi.spyOn(ofRight, "getClassName").mockReturnValue("ImageProcessingPostProcess");
            renderMultiview(head);
            for (let frame = 0; frame < 4; frame++) {
                await vi.dynamicImportSettled();
                await scene.whenReadyAsync();
                scene.render();
            }
            expect((head._multiviewPostProcessing as any).renderingPrePass).toBe(true);
            const configurationUpdates = vi.fn();
            scene.imageProcessingConfiguration.onUpdateParameters.add(configurationUpdates);
            const autoClear = vi.fn();
            let sceneAutoClear = scene.autoClear;
            Object.defineProperty(scene, "autoClear", {
                configurable: true,
                get: () => sceneAutoClear,
                set: (value: boolean) => {
                    autoClear(scene.activeCamera!.name);
                    sceneAutoClear = value;
                },
            });
            const markAsDirty = vi.spyOn(scene.prePassRenderer!, "markAsDirty");

            for (let frame = 0; frame < 3; frame++) {
                scene.render();
            }

            // the materials are not told to prepare their image processing again in each frame, and the prepass is not set up again
            expect(configurationUpdates).not.toHaveBeenCalled();
            expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
            expect(autoClear.mock.calls.every(([camera]) => camera === "head")).toBe(true);
            expect(markAsDirty).not.toHaveBeenCalled();
        });

        it("presents the view of an eye without its post-processes while one of them cannot draw, never a layer it did not write", async () => {
            const head = createHead();
            new PassPostProcess("pass", 1, head);
            const late = new PassPostProcess("late", 1, head);
            addEyes(head);
            renderMultiview(head);
            await render();
            const postProcessing = head._multiviewPostProcessing as any;
            // the post-process drawing last into the layer of each eye
            const written = new Map<number, string>();
            let bound: { target: unknown; layer: number } = { target: null, layer: 0 };
            const bindFramebuffer = (engine as ThinEngine).bindFramebuffer;
            vi.spyOn(engine as ThinEngine, "bindFramebuffer").mockImplementation((target, faceIndex, w, h, fullscreen, lod, layer) => {
                bound = { target, layer: layer ?? 0 };
                bindFramebuffer.call(engine as ThinEngine, target, faceIndex, w, h, fullscreen, lod, layer);
            });
            const apply = PostProcess.prototype.apply;
            vi.spyOn(PostProcess.prototype, "apply").mockImplementation(function (this: PostProcess) {
                const effect = apply.call(this);
                if (effect && bound.target === postProcessing._eyeOutputs) {
                    written.set(bound.layer, this.name);
                }
                return effect;
            });

            scene.render();
            expect(Object.fromEntries(written)).toEqual({ 0: "late", 1: "late" });

            // the last post-process is enabled again while the session runs: its shader compiles
            written.clear();
            const lateIsReady = vi.spyOn((late as any)._effectWrapper, "isReady").mockReturnValue(false);
            scene.render();
            expect(Object.fromEntries(written)).toEqual({ 0: "multiviewLayer", 1: "multiviewLayer" });

            // an intermediate post-process, the same
            lateIsReady.mockRestore();
            const passIsReady = vi.spyOn((head._postProcesses[0] as any)._effectWrapper, "isReady").mockReturnValue(false);
            written.clear();
            scene.render();
            expect(Object.fromEntries(written)).toEqual({ 0: "multiviewLayer", 1: "multiviewLayer" });

            passIsReady.mockRestore();
            written.clear();
            scene.render();
            expect(Object.fromEntries(written)).toEqual({ 0: "late", 1: "late" });
        });

        it("creates its targets again after a context loss, with a multisampled prepass", async () => {
            const head = createHead();
            const { prePassRenderer } = createPrePassEffect(head);
            prePassRenderer.samples = 4;
            addEyes(head);
            renderMultiview(head);
            await render();
            scene.render();
            const postProcessing = head._multiviewPostProcessing as any;
            const lostTarget = postProcessing._sceneTarget;
            const lostColors = postProcessing._sceneColors.slice();
            const lostEyeOutputs = postProcessing._eyeOutputs;
            expect(lostTarget).toBeTruthy();
            expect(lostTarget.samples).toBe(4);
            const disposed = vi.spyOn(lostTarget, "dispose");

            const restored = vi.fn();
            engine.onContextRestoredObservable.add(restored);
            (engine as any)._restoreEngineAfterContextLost(async () => {});
            await vi.waitFor(() => expect(restored).toHaveBeenCalledOnce());
            const draws: unknown[] = [];
            scene.onBeforeDrawPhaseObservable.add(() => draws.push(engine._currentRenderTarget));
            scene.render();

            // a new framebuffer attaching new texture arrays, of the same kind
            expect(disposed).toHaveBeenCalled();
            expect(postProcessing._sceneTarget).not.toBe(lostTarget);
            expect(postProcessing._sceneTarget.samples).toBe(4);
            expect(postProcessing._sceneColors.length).toBe(lostColors.length);
            for (const color of postProcessing._sceneColors) {
                expect(lostColors).not.toContain(color);
            }
            expect(postProcessing._eyeOutputs).not.toBe(lostEyeOutputs);
            expect(draws).toEqual([postProcessing._sceneTarget]);
        });

        it.each([
            ["released (its post-processes go)", false],
            ["rebuilt after a context loss, then released", true],
        ])("deletes only the arrays its framebuffer owns when it is %s", async (_name, rebuilt) => {
            const head = createHead();
            const pass = new PassPostProcess("pass", 1, head);
            addEyes(head);
            const output = renderMultiview(head);
            // the depth/stencil array of the WebXR layer, which the views of the eyes are drawn with
            const layerDepthStencil = { name: "layer depth/stencil" };
            (output.renderTarget as any)._depthStencilTextureArray = layerDepthStencil;
            await render();
            // (the null engine creates the framebuffer without it: the next frame attaches it, as for the swap chain of a WebXR layer)
            scene.render();
            const postProcessing = head._multiviewPostProcessing as any;
            const sceneTarget = postProcessing._sceneTarget;
            expect(sceneTarget._depthStencilTextureArray).toBe(layerDepthStencil);
            // what the framebuffer holds when it is disposed: it deletes these
            let deleted: { color: unknown; depthStencil: unknown } | null = null;
            vi.spyOn(sceneTarget, "dispose").mockImplementation(() => {
                deleted = { color: sceneTarget._colorTextureArray ?? null, depthStencil: sceneTarget._depthStencilTextureArray ?? null };
            });

            const own = { color: { name: "rebuilt color" }, depthStencil: { name: "rebuilt depth/stencil" } };
            if (rebuilt) {
                // the engine rebuilds the multiview framebuffer with arrays of its own (RenderTargetWrapper._rebuild), then the restore observers run
                sceneTarget._colorTextureArray = own.color;
                sceneTarget._depthStencilTextureArray = own.depthStencil;
                engine.onContextRestoredObservable.notifyObservers(engine);
            } else {
                pass.dispose(head);
                scene.render();
            }

            expect(deleted).toEqual(rebuilt ? own : { color: null, depthStencil: null });
            expect(postProcessing._sceneTarget).toBeNull();
        });

        it("keeps separate material variants and writes auxiliary attachments when two multiview cameras share an output with different prepass modes", async () => {
            engine.getCaps().instancedArrays = true;
            const headWithPrePass = createHead();
            createPrePassEffect(headWithPrePass);
            addEyes(headWithPrePass);
            const output = renderMultiview(headWithPrePass);

            // Add a hardware-instanced mesh using per-render-pass instance storage (as on WebGPU) so we verify
            // instance registration and drawing stay on the same pass ID in both modes.
            const sourceMesh = CreateBox("instancedBox", { size: 1 }, scene);
            sourceMesh.position.set(0, 0, 3);
            sourceMesh._instanceDataStorage.useMonoDataStorageRenderPass = false;
            const baseMaterial = new StandardMaterial("baseMat", scene);
            const overrideMaterial = new StandardMaterial("outputOverrideMat", scene);
            sourceMesh.material = baseMaterial;
            output.setMaterialForRendering(sourceMesh, overrideMaterial);
            const instance = sourceMesh.createInstance("boxInstance");
            instance.position.set(1, 0, 3);

            // Warm up the prepass-enabled camera first so its effect is ready.
            scene.activeCameras = [headWithPrePass];
            await renderFrames(3);

            // Now add a second multiview camera sharing the same output that bypasses the prepass.
            const headBypass = new FreeCamera("headBypass", Vector3.Zero(), scene);
            headBypass.cameraRigMode = Camera.RIG_MODE_CUSTOM;
            addEyes(headBypass);
            headBypass.outputRenderTarget = output;
            headBypass._renderingMultiview = true;

            scene.activeCameras = [headWithPrePass, headBypass];
            await renderFrames(3);

            const recorded: {
                camera: string;
                registerPassId: number | undefined;
                passId: number;
                target: unknown;
                boundMaterial: unknown;
                prePassDefines: boolean | undefined;
                multiTarget: boolean | undefined;
                prePassAttachments: boolean;
                renderedInstances: number;
            }[] = [];

            let currentRecord: (typeof recorded)[number] | null = null;
            const lastRegisterPassId = new Map<string, number>();
            const origRegisterInstance = sourceMesh._registerInstanceForRenderId;
            vi.spyOn(sourceMesh, "_registerInstanceForRenderId").mockImplementation(function (this: typeof sourceMesh, instance, renderId) {
                if (scene.activeCamera) {
                    lastRegisterPassId.set(scene.activeCamera.name, engine.currentRenderPassId);
                }
                return origRegisterInstance.call(this, instance, renderId);
            });
            vi.mocked(engine.bindAttachments).mockImplementation((attachments) => {
                if (currentRecord && attachments.length > 1) {
                    currentRecord.prePassAttachments = true;
                }
            });
            const origOverrideBind = overrideMaterial.bindForSubMesh;
            vi.spyOn(overrideMaterial, "bindForSubMesh").mockImplementation(function (this: StandardMaterial, ...args: Parameters<typeof origOverrideBind>) {
                if (currentRecord && args[1] === sourceMesh) {
                    currentRecord.boundMaterial = overrideMaterial;
                }
                return origOverrideBind.call(this, ...args);
            });
            const origBaseBind = baseMaterial.bindForSubMesh;
            vi.spyOn(baseMaterial, "bindForSubMesh").mockImplementation(function (this: StandardMaterial, ...args: Parameters<typeof origBaseBind>) {
                if (currentRecord && args[1] === sourceMesh) {
                    currentRecord.boundMaterial = baseMaterial;
                }
                return origBaseBind.call(this, ...args);
            });
            const origRenderWithInstances = sourceMesh._renderWithInstances;
            vi.spyOn(sourceMesh, "_renderWithInstances").mockImplementation(function (this: typeof sourceMesh, ...args: Parameters<typeof origRenderWithInstances>) {
                const [subMesh, , batch] = args;
                if (currentRecord) {
                    currentRecord.renderedInstances += (batch?.visibleInstances?.[subMesh._id]?.length ?? 0) + 1;
                }
                return origRenderWithInstances.call(this, ...args);
            });

            scene.onBeforeDrawPhaseObservable.add(() => {
                const cam = scene.activeCamera!;
                currentRecord = {
                    camera: cam.name,
                    registerPassId: lastRegisterPassId.get(cam.name),
                    passId: engine.currentRenderPassId,
                    target: engine._currentRenderTarget,
                    boundMaterial: undefined,
                    prePassDefines: undefined,
                    multiTarget: undefined,
                    prePassAttachments: false,
                    renderedInstances: 0,
                };
                recorded.push(currentRecord);
            });
            scene.onAfterDrawPhaseObservable.add(() => {
                if (currentRecord) {
                    const dw = sourceMesh.subMeshes[0]._getDrawWrapper(currentRecord.passId);
                    currentRecord.prePassDefines = (dw?.defines as any)?.PREPASS;
                    currentRecord.multiTarget = dw?.effect?._multiTarget;
                    currentRecord = null;
                }
            });

            // Capture two steady frames after warmup
            await renderFrames(2);

            const withPrePassDraws = recorded.filter((r) => r.camera === "head");
            const bypassDraws = recorded.filter((r) => r.camera === "headBypass");
            expect(withPrePassDraws).toHaveLength(2);
            expect(bypassDraws).toHaveLength(2);

            const prePassSceneTarget = (headWithPrePass._multiviewPostProcessing as any)._sceneTarget;
            for (const draw of withPrePassDraws) {
                expect(draw.target).toBe(prePassSceneTarget);
                expect(draw.registerPassId).toBe(draw.passId);
                expect(draw.boundMaterial).toBe(overrideMaterial);
                expect(draw.prePassDefines).toBe(true);
                expect(draw.multiTarget).toBe(true);
                expect(draw.prePassAttachments).toBe(true);
                expect(draw.renderedInstances).toBeGreaterThan(1);
            }
            for (const draw of bypassDraws) {
                expect(draw.target).toBe(output.renderTarget);
                expect(draw.registerPassId).toBe(draw.passId);
                expect(draw.boundMaterial).toBe(overrideMaterial);
                expect(draw.prePassDefines).toBe(false);
                expect(draw.multiTarget).toBe(false);
                expect(draw.prePassAttachments).toBe(false);
                expect(draw.renderedInstances).toBeGreaterThan(1);
            }
            // Keys are distinct between modes and stable across frames.
            const basePassId = withPrePassDraws[0].passId;
            const companionPassId = bypassDraws[0].passId;
            expect(basePassId).toBe(withPrePassDraws[1].passId);
            expect(companionPassId).toBe(bypassDraws[1].passId);
            expect(basePassId).not.toBe(companionPassId);

            // Setting an explicit companion override must take precedence over the inherited base override in getter, draw, and dirtying.
            const companionOverrideMaterial = new StandardMaterial("companionOverrideMat", scene);
            const origCompanionBind = companionOverrideMaterial.bindForSubMesh;
            vi.spyOn(companionOverrideMaterial, "bindForSubMesh").mockImplementation(function (this: StandardMaterial, ...args: Parameters<typeof origCompanionBind>) {
                if (currentRecord && args[1] === sourceMesh) {
                    currentRecord.boundMaterial = companionOverrideMaterial;
                }
                return origCompanionBind.call(this, ...args);
            });
            sourceMesh.setMaterialForRenderPass(companionPassId, companionOverrideMaterial);
            expect(sourceMesh.getMaterialForRenderPass(companionPassId)).toBe(companionOverrideMaterial);
            expect(sourceMesh.getMaterialForRenderPass(basePassId)).toBe(overrideMaterial);

            recorded.length = 0;
            await renderFrames(1);
            const explicitPrePassDraw = recorded.find((r) => r.camera === "head")!;
            const explicitBypassDraw = recorded.find((r) => r.camera === "headBypass")!;
            expect(explicitPrePassDraw.boundMaterial).toBe(overrideMaterial);
            expect(explicitBypassDraw.boundMaterial).toBe(companionOverrideMaterial);
            // Dirtying check: with only the companion draw wrapper present, companionOverrideMaterial matches and shadowed overrideMaterial does not.
            const companionOnlyWrappers: Array<any> = [];
            companionOnlyWrappers[companionPassId] = sourceMesh.subMeshes[0]._getDrawWrapper(companionPassId);
            expect(sourceMesh._mayRenderWithMaterial(companionOverrideMaterial, companionOnlyWrappers)).toBe(true);
            expect(sourceMesh._mayRenderWithMaterial(overrideMaterial, companionOnlyWrappers)).toBe(false);

            // Clearing the explicit companion override falls back to the inherited base override again.
            sourceMesh.setMaterialForRenderPass(companionPassId, undefined);
            expect(sourceMesh.getMaterialForRenderPass(companionPassId)).toBe(overrideMaterial);
            recorded.length = 0;
            await renderFrames(1);
            const restoredBypassDraw = recorded.find((r) => r.camera === "headBypass")!;
            expect(restoredBypassDraw.boundMaterial).toBe(overrideMaterial);
            expect(sourceMesh._mayRenderWithMaterial(overrideMaterial, companionOnlyWrappers)).toBe(true);

            // Disposing the inherited override after both variants warmed up must release both base and companion draw wrappers.
            expect(sourceMesh.subMeshes[0]._getDrawWrapper(basePassId)).toBeTruthy();
            expect(sourceMesh.subMeshes[0]._getDrawWrapper(companionPassId)).toBeTruthy();
            overrideMaterial.dispose();
            expect(sourceMesh.subMeshes[0]._getDrawWrapper(basePassId)).toBeUndefined();
            expect(sourceMesh.subMeshes[0]._getDrawWrapper(companionPassId)).toBeUndefined();
            companionOverrideMaterial.dispose();
        });

        it("uses the frame's prepared prepass layout without rebuilding when a scene custom render target inherits a spectator camera with distinct requirements", async () => {
            const head = createHead();
            const { prePassRenderer } = createPrePassEffect(head);
            addEyes(head);
            renderMultiview(head);

            const spectator = new FreeCamera("spectator", new Vector3(0, 0, -5), scene);
            const spectatorPass = new PassPostProcess("spectatorNormals", 1, spectator);
            spectatorPass._prePassEffectConfiguration = {
                name: "normals",
                texturesRequired: [Constants.PREPASS_NORMAL_TEXTURE_TYPE],
                enabled: true,
            };

            // A scene custom render target without its own camera inherits the spectator (active at start of each steady frame).
            const inheritingRtt = new RenderTargetTexture("inheritingRtt", 64, scene, false);
            inheritingRtt.useCameraPostProcesses = true;
            inheritingRtt.renderList = scene.meshes;
            scene.customRenderTargets.push(inheritingRtt);

            scene.activeCameras = [head, spectator];
            await renderFrames(4);

            const updateSpy = vi.spyOn(prePassRenderer as any, "_update");
            const matDirtySpy = vi.spyOn(scene.defaultMaterial, "markAsDirty");

            // Steady multi-frame loop: no prepass rebuilds, and both head (depth) and spectator-inherited RTT (normals) attachments remain present.
            for (let frame = 0; frame < 3; frame++) {
                scene.render();
                expect(prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).not.toBe(-1);
                expect(prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE)).not.toBe(-1);
            }
            expect(updateSpy).not.toHaveBeenCalled();
            expect(matDirtySpy).not.toHaveBeenCalled();

            // Even when a mid-frame refresh is necessary right before the head prepares, the frame's inherited camera (spectator) is preserved.
            let dirtiedOnce = false;
            const dirtyObserver = scene.onAfterRenderTargetsRenderObservable.add(() => {
                if (!dirtiedOnce && !scene._intermediateRendering) {
                    dirtiedOnce = true;
                    prePassRenderer.markAsDirty();
                }
            });
            updateSpy.mockClear();
            scene.render();
            scene.onAfterRenderTargetsRenderObservable.remove(dirtyObserver);
            expect(dirtiedOnce).toBe(true);
            expect(prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).not.toBe(-1);
            expect(prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE)).not.toBe(-1);

            // Subsequent steady frames stay rebuild-free.
            updateSpy.mockClear();
            scene.render();
            scene.render();
            expect(updateSpy).not.toHaveBeenCalled();
            expect(prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE)).not.toBe(-1);

            inheritingRtt.dispose();
        });

        it("revalidates the prepared scene camera when onAfterRenderTargetsRenderObservable replaces activeCameras with a multiview prepass camera while preserving the frame inherited RTT camera", async () => {
            const plainA = new FreeCamera("plainA", new Vector3(0, 0, -5), scene);
            const multiviewB = createHead();
            const prePassRenderer = scene.enablePrePassRenderer()!;
            const ssaoLikePass = new PassPostProcess("ssaoNormals", 1, multiviewB);
            ssaoLikePass._prePassEffectConfiguration = {
                name: "ssaoLikeNormals",
                texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE, Constants.PREPASS_NORMAL_TEXTURE_TYPE],
                enabled: true,
            };
            addEyes(multiviewB);
            renderMultiview(multiviewB);

            const spectator = new FreeCamera("spectatorRttOwner", new Vector3(0, 0, -5), scene);
            const spectatorPass = new PassPostProcess("spectatorVelocity", 1, spectator);
            spectatorPass._prePassEffectConfiguration = {
                name: "spectatorVelocity",
                texturesRequired: [Constants.PREPASS_VELOCITY_TEXTURE_TYPE],
                enabled: true,
            };
            const inheritingRtt = new RenderTargetTexture("lateSwitchInheritingRtt", 64, scene, false);
            inheritingRtt.useCameraPostProcesses = true;
            inheritingRtt.renderList = scene.meshes;
            scene.customRenderTargets.push(inheritingRtt);

            // Warm up with [plainA, multiviewB, spectator] so plainA determines the scene prepass (no normals),
            // spectator is left active for the inheriting RTT (velocity), and _needsUpdate is false.
            scene.activeCameras = [plainA, multiviewB, spectator];
            await renderFrames(3);
            expect(prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE)).toBe(-1);
            expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).not.toBe(-1);

            // On the next frame, after prepass setup completes for [plainA, multiviewB, spectator],
            // onAfterRenderTargetsRenderObservable replaces activeCameras with [multiviewB].
            let switched = false;
            let normalIndexWhenBPrepared = -1;
            let velocityIndexWhenBPrepared = -1;
            const switchObserver = scene.onAfterRenderTargetsRenderObservable.add(() => {
                if (!switched && !scene._intermediateRendering) {
                    switched = true;
                    scene.activeCameras = [multiviewB];
                }
            });
            const drawObserver = scene.onBeforeDrawPhaseObservable.add(() => {
                if (switched && scene.activeCamera === multiviewB) {
                    normalIndexWhenBPrepared = prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE);
                    velocityIndexWhenBPrepared = prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE);
                }
            });

            scene.render();
            scene.onAfterRenderTargetsRenderObservable.remove(switchObserver);
            scene.onBeforeDrawPhaseObservable.remove(drawObserver);

            expect(switched).toBe(true);
            // multiviewB must have its normal attachment prepared on the same frame AND preserve the frame's inherited RTT velocity attachment.
            expect(normalIndexWhenBPrepared).not.toBe(-1);
            expect(velocityIndexWhenBPrepared).not.toBe(-1);

            inheritingRtt.dispose();
        });

        it("recovers cleanly without preparing a disposed head when onUpdateParameters disposes the camera selected during late post-RTT revalidation", async () => {
            const plainA = new FreeCamera("plainA", new Vector3(0, 0, -5), scene);
            const multiviewB = createHead();
            const prePassRenderer = scene.enablePrePassRenderer()!;
            const ssaoLikePass = new PassPostProcess("ssaoNormalsDispose", 1, multiviewB);
            ssaoLikePass._prePassEffectConfiguration = {
                name: "ssaoLikeNormalsDispose",
                texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE, Constants.PREPASS_NORMAL_TEXTURE_TYPE],
                enabled: true,
            };
            // ImageProcessingPostProcess on multiviewB causes prepass update to flip applyByPostProcess and notify onUpdateParameters.
            new ImageProcessingPostProcess("multiviewImageProcessing", 1, multiviewB);
            addEyes(multiviewB);
            renderMultiview(multiviewB);

            const spectator = new FreeCamera("spectatorDisposeCase", new Vector3(0, 0, -5), scene);
            const spectatorPass = new PassPostProcess("spectatorVelocityDispose", 1, spectator);
            spectatorPass._prePassEffectConfiguration = {
                name: "spectatorVelocityDispose",
                texturesRequired: [Constants.PREPASS_VELOCITY_TEXTURE_TYPE],
                enabled: true,
            };
            const inheritingRtt = new RenderTargetTexture("lateDisposeInheritingRtt", 64, scene, false);
            inheritingRtt.useCameraPostProcesses = true;
            inheritingRtt.renderList = scene.meshes;
            scene.customRenderTargets.push(inheritingRtt);

            scene.activeCameras = [plainA, spectator];
            await renderFrames(3);
            expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).not.toBe(-1);

            const drawnCameras: string[] = [];
            const drawObserver = scene.onBeforeDrawPhaseObservable.add(() => {
                if (scene.activeCamera) {
                    drawnCameras.push(scene.activeCamera.name);
                }
            });

            let switched = false;
            let disposedOnRefresh = false;
            const switchObserver = scene.onAfterRenderTargetsRenderObservable.add(() => {
                if (!switched && !scene._intermediateRendering) {
                    switched = true;
                    scene.activeCameras = [multiviewB];
                }
            });
            const updateObserver = scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
                if (switched && !disposedOnRefresh && !multiviewB.isDisposed()) {
                    disposedOnRefresh = true;
                    multiviewB.dispose();
                    scene.activeCameras = [plainA];
                }
            });

            expect(() => scene.render()).not.toThrow();

            scene.onAfterRenderTargetsRenderObservable.remove(switchObserver);
            scene.imageProcessingConfiguration.onUpdateParameters.remove(updateObserver);
            scene.onBeforeDrawPhaseObservable.remove(drawObserver);

            expect(switched).toBe(true);
            expect(disposedOnRefresh).toBe(true);
            expect(multiviewB.isDisposed()).toBe(true);
            expect(multiviewB._multiviewPostProcessing).toBeNull();
            expect(drawnCameras).toContain("plainA");
            expect(drawnCameras).not.toContain("head");
            // Inherited RTT velocity requirement from the original RTT camera is preserved.
            expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).not.toBe(-1);

            inheritingRtt.dispose();
        });

        it("refreshes prepass before preparing the head multiview target when a preceding spectator observer enables PBR subsurface scattering in the same frame", async () => {
            const spectator = new FreeCamera("spectatorFirst", new Vector3(0, 0, -5), scene);
            const head = createHead();
            new PassPostProcess("ofHead", 1, head);
            const eyes = addEyes(head);
            renderMultiview(head);

            const pbrMat = new PBRMaterial("sssPbrMat", scene);
            pbrMat.subSurface.scatteringDiffusionProfile = new Color3(1, 0.2, 0.1);
            pbrMat.subSurface.isScatteringEnabled = true;
            scene.meshes[0].material = pbrMat;

            // Warm up the SubSurfaceScatteringPostProcess shader once, then disable SSS so prepass is OFF
            // and head renders into a color-only multiview target in steady frames.
            scene.activeCameras = [spectator, head];
            await renderFrames(6);
            pbrMat.subSurface.isScatteringEnabled = false;
            scene.prePassRenderer!.markAsDirty();
            await renderFrames(3);
            const postProcessing = head._multiviewPostProcessing as any;
            expect(postProcessing.renderingPrePass).toBe(false);
            expect(scene.prePass).toBe(false);

            let headBoundAttachmentCount = 0;
            vi.mocked(engine.bindAttachments).mockImplementation((attachments) => {
                if (scene.activeCamera === head) {
                    headBoundAttachmentCount = Math.max(headBoundAttachmentCount, attachments.length);
                }
            });
            const composedDraws: { camera: string; postProcess: string }[] = [];
            const origApply = PostProcess.prototype.apply;
            vi.spyOn(PostProcess.prototype, "apply").mockImplementation(function (this: PostProcess) {
                const effect = origApply.call(this);
                if (effect && scene.activeCamera) {
                    composedDraws.push({ camera: scene.activeCamera.name, postProcess: this.name });
                }
                return effect;
            });

            // Re-enable PBR subsurface scattering inside spectator's after-camera observer on the SAME frame before head draws.
            let enabledInSpectatorObserver = false;
            const afterSpectatorObserver = scene.onAfterCameraRenderObservable.add((cam) => {
                if (cam === spectator && !enabledInSpectatorObserver) {
                    enabledInSpectatorObserver = true;
                    pbrMat.subSurface.isScatteringEnabled = true;
                    scene.prePassRenderer!.markAsDirty();
                }
            });

            scene.render();
            scene.onAfterCameraRenderObservable.remove(afterSpectatorObserver);

            expect(enabledInSpectatorObserver).toBe(true);
            const prePassRenderer = scene.prePassRenderer!;
            expect(prePassRenderer.enabled).toBe(true);
            expect(postProcessing.renderingPrePass).toBe(true);
            expect(prePassRenderer.getIndex(Constants.PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE)).not.toBe(-1);
            expect(prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).not.toBe(-1);
            expect(prePassRenderer.getIndex(Constants.PREPASS_ALBEDO_SQRT_TEXTURE_TYPE)).not.toBe(-1);
            expect(postProcessing._sceneColors.length).toBe(prePassRenderer.mrtCount);
            expect(headBoundAttachmentCount).toBeGreaterThan(1);

            // Both eyes must compose subSurfaceScattering and the head's eye pass in that same frame.
            for (let eye = 0; eye < 2; eye++) {
                const eyePostProcesses = composedDraws.filter((draw) => draw.camera === eyes[eye].name).map((draw) => draw.postProcess);
                expect(eyePostProcesses).toEqual(["subSurfaceScattering", "ofHead"]);
            }

            pbrMat.dispose();
        });

        it("does not capture multiview compositor resources when a pre-multiview prepass refresh observer disposes the head camera", async () => {
            const spectator = new FreeCamera("spectatorBeforeDispose", new Vector3(0, 0, -5), scene);
            // An ImageProcessingPostProcess on the primary camera makes prepass update flip applyByPostProcess and notify onUpdateParameters.
            new ImageProcessingPostProcess("spectatorDisposeIpp", 1, spectator);
            const head = createHead();
            new PassPostProcess("ofHeadDispose", 1, head);
            addEyes(head);
            renderMultiview(head);

            const pbrMat = new PBRMaterial("sssDisposePbrMat", scene);
            pbrMat.subSurface.isScatteringEnabled = false;
            scene.meshes[0].material = pbrMat;
            scene.activeCameras = [spectator, head];
            await renderFrames(3);

            const prepareSpy = vi.spyOn(head._multiviewPostProcessing!, "prepare");
            let triggered = false;
            let disposedDuringUpdate = false;
            const afterSpectatorObserver = scene.onAfterCameraRenderObservable.add((cam) => {
                if (cam === spectator && !triggered) {
                    triggered = true;
                    pbrMat.subSurface.scatteringDiffusionProfile = new Color3(1, 0.2, 0.1);
                    pbrMat.subSurface.isScatteringEnabled = true;
                }
            });
            const updateObserver = scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
                if (triggered && !disposedDuringUpdate && !head.isDisposed()) {
                    disposedDuringUpdate = true;
                    head.dispose();
                }
            });

            expect(() => scene.render()).not.toThrow();
            scene.onAfterCameraRenderObservable.remove(afterSpectatorObserver);
            scene.imageProcessingConfiguration.onUpdateParameters.remove(updateObserver);

            expect(triggered).toBe(true);
            expect(disposedDuringUpdate).toBe(true);
            expect(head.isDisposed()).toBe(true);
            expect(prepareSpy).not.toHaveBeenCalled();

            pbrMat.dispose();
        });

        it("avoids per-frame activeCameras array copies in steady split-screen frames and handles in-place edits and nested renders without allocating", async () => {
            const camA = new FreeCamera("splitA", new Vector3(0, 0, -5), scene);
            const camB = new FreeCamera("splitB", new Vector3(0, 0, -5), scene);
            const camC = new FreeCamera("splitC", new Vector3(0, 0, -5), scene);
            const prePassRenderer = scene.enablePrePassRenderer()!;
            const passC = new PassPostProcess("passCNormals", 1, camC);
            passC._prePassEffectConfiguration = {
                name: "splitNormals",
                texturesRequired: [Constants.PREPASS_NORMAL_TEXTURE_TYPE],
                enabled: true,
            };

            const activeCameras = [camA, camB];
            scene.activeCameras = activeCameras;
            await renderFrames(3);
            expect(prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE)).toBe(-1);

            const sliceSpy = vi.spyOn(activeCameras, "slice");

            // 1. Steady split-screen frame with NO onAfterRenderTargetsRenderObservable observer: zero snapshot/copy.
            expect(scene.onAfterRenderTargetsRenderObservable.hasObservers()).toBe(false);
            scene.render();
            scene.render();
            expect(sliceSpy).not.toHaveBeenCalled();
            expect((scene as any)._postRttCameraSnapshotStack).toHaveLength(0);

            // 2. Steady frames WITH an after-RTT observer: reuses snapshot stack with zero activeCameras.slice() copies.
            const noopObserver = scene.onAfterRenderTargetsRenderObservable.add(() => {});
            scene.render();
            scene.render();
            expect(sliceSpy).not.toHaveBeenCalled();
            expect((scene as any)._postRttCameraSnapshotStack).toHaveLength(0);
            scene.onAfterRenderTargetsRenderObservable.remove(noopObserver);

            // 3. Nested scene.render() + in-place edit of activeCameras[0] inside outer after-RTT observer:
            //    inner render preserves outer snapshot and outer frame detects the in-place edit without slicing.
            let nestedRan = false;
            let outerEditRan = false;
            let normalIndexWhenCDrew = -1;
            const nestedObserver = scene.onAfterRenderTargetsRenderObservable.add(() => {
                if (!nestedRan && !scene._intermediateRendering) {
                    nestedRan = true;
                    scene.render();
                    outerEditRan = true;
                    activeCameras[0] = camC;
                }
            });
            const drawObserver = scene.onBeforeDrawPhaseObservable.add(() => {
                if (outerEditRan && scene.activeCamera === camC) {
                    normalIndexWhenCDrew = prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE);
                }
            });

            scene.render();
            scene.onAfterRenderTargetsRenderObservable.remove(nestedObserver);
            scene.onBeforeDrawPhaseObservable.remove(drawObserver);

            expect(nestedRan).toBe(true);
            expect(outerEditRan).toBe(true);
            expect(sliceSpy).not.toHaveBeenCalled();
            expect(normalIndexWhenCDrew).not.toBe(-1);
            expect((scene as any)._postRttCameraSnapshotStack).toHaveLength(0);
        });

        it("keeps existing clear state on a shared RTT when a multiview head refreshes prepass between two single-view cameras", async () => {
            const sharedRtt = new RenderTargetTexture("sharedCameraOutput", 64, scene, false);
            const camFirst = new FreeCamera("sharedFirst", new Vector3(0, 0, -5), scene);
            const camSecond = new FreeCamera("sharedSecond", new Vector3(0, 0, -5), scene);
            camFirst.outputRenderTarget = sharedRtt;
            camSecond.outputRenderTarget = sharedRtt;

            const head = createHead();
            const eyes = addEyes(head);
            renderMultiview(head);
            // A rig eye referencing the shared RTT must not cause the multiview head's prepass refresh
            // to reset the shared RTT's clear state after camFirst has already drawn into it this frame.
            eyes[0].outputRenderTarget = sharedRtt;

            scene.enablePrePassRenderer();
            scene.activeCameras = [camFirst, head, camSecond];

            const sharedClears: Array<{ camera: string | undefined; clearColor: boolean; target: Nullable<RenderTargetWrapper> }> = [];
            const clearSpy = vi.spyOn(engine, "clear").mockImplementation(function (this: NullEngine, color, backBuffer, depth, stencil) {
                if (engine._currentRenderTarget === sharedRtt.renderTarget) {
                    sharedClears.push({ camera: scene.activeCamera?.name, clearColor: backBuffer, target: engine._currentRenderTarget });
                }
                return NullEngine.prototype.clear.call(this, color, backBuffer, depth, stencil);
            });

            // Frame 1 (prepass renderer attached, disabled): camFirst clears color once; head runs prepass refresh;
            // camSecond must NOT clear color again.
            scene.render();
            expect(sharedClears.map(({ camera, clearColor }) => ({ camera, clearColor }))).toEqual([
                { camera: "sharedFirst", clearColor: true },
                { camera: "sharedSecond", clearColor: false },
            ]);

            // Frame 2: next frame resets clear state once at frame start, so camFirst clears color once and camSecond still does not.
            sharedClears.length = 0;
            scene.render();
            expect(sharedClears.map(({ camera, clearColor }) => ({ camera, clearColor }))).toEqual([
                { camera: "sharedFirst", clearColor: true },
                { camera: "sharedSecond", clearColor: false },
            ]);

            // Frame 3 (resize between camFirst and head): replacing the backing wrapper must invalidate clear state
            // so camSecond gets a color clear on the replacement allocation, while a third camera on the same
            // replacement allocation does not re-clear it.
            const camThird = new FreeCamera("sharedThird", new Vector3(0, 0, -5), scene);
            camThird.outputRenderTarget = sharedRtt;
            scene.activeCameras = [camFirst, head, camSecond, camThird];
            const wrapperBeforeResize = sharedRtt.renderTarget;
            let resizedBetweenFirstAndHead = false;
            const resizeAfterFirstObserver = scene.onAfterRenderCameraObservable.add((camera) => {
                if (camera === camFirst && !resizedBetweenFirstAndHead) {
                    resizedBetweenFirstAndHead = true;
                    sharedRtt.resize(96);
                }
            });
            sharedClears.length = 0;
            scene.render();
            scene.onAfterRenderCameraObservable.remove(resizeAfterFirstObserver);

            const wrapperAfterFirstResize = sharedRtt.renderTarget;
            expect(resizedBetweenFirstAndHead).toBe(true);
            expect(wrapperAfterFirstResize).not.toBe(wrapperBeforeResize);
            expect(sharedClears.map(({ camera, clearColor }) => ({ camera, clearColor }))).toEqual([
                { camera: "sharedFirst", clearColor: true },
                { camera: "sharedSecond", clearColor: true },
                { camera: "sharedThird", clearColor: false },
            ]);
            expect(sharedClears[0].target).toBe(wrapperBeforeResize);
            expect(sharedClears[1].target).toBe(wrapperAfterFirstResize);
            expect(sharedClears[2].target).toBe(wrapperAfterFirstResize);

            // Frame 4 (resize after head, directly before camSecond without an intervening _checkCameraRenderTarget):
            // camSecond still gets a color clear on the new replacement allocation.
            let resizedAfterHead = false;
            const resizeAfterHeadObserver = scene.onAfterRenderCameraObservable.add((camera) => {
                if (camera === head && !resizedAfterHead) {
                    resizedAfterHead = true;
                    sharedRtt.resize(112);
                }
            });
            sharedClears.length = 0;
            scene.render();
            scene.onAfterRenderCameraObservable.remove(resizeAfterHeadObserver);

            const wrapperAfterSecondResize = sharedRtt.renderTarget;
            expect(resizedAfterHead).toBe(true);
            expect(wrapperAfterSecondResize).not.toBe(wrapperAfterFirstResize);
            expect(sharedClears.map(({ camera, clearColor }) => ({ camera, clearColor }))).toEqual([
                { camera: "sharedFirst", clearColor: true },
                { camera: "sharedSecond", clearColor: true },
                { camera: "sharedThird", clearColor: false },
            ]);
            expect(sharedClears[0].target).toBe(wrapperAfterFirstResize);
            expect(sharedClears[1].target).toBe(wrapperAfterSecondResize);
            expect(sharedClears[2].target).toBe(wrapperAfterSecondResize);

            // Frame 5 (prepass actively enabled with post-process composition onto sharedRtt): same single color clear
            // invariant without resize, and replacement gets a color clear when resized between camFirst and camSecond.
            scene.activeCameras = [camFirst, head, camSecond];
            const passWithPrePass = new PassPostProcess("sharedPrePass", 1, camFirst);
            passWithPrePass._prePassEffectConfiguration = {
                name: "sharedNormalsEffect",
                texturesRequired: [Constants.PREPASS_NORMAL_TEXTURE_TYPE],
                enabled: true,
            };
            new PassPostProcess("sharedSecondPass", 1, camSecond);
            await renderFrames(2);

            sharedClears.length = 0;
            scene.render();
            const firstColorClears = sharedClears.filter((entry) => entry.camera === "sharedFirst" && entry.clearColor);
            const secondColorClears = sharedClears.filter((entry) => entry.camera === "sharedSecond" && entry.clearColor);
            expect(firstColorClears.length).toBe(1);
            expect(secondColorClears.length).toBe(0);

            const prePassWrapperBeforeResize = sharedRtt.renderTarget;
            let resizedWithPrePass = false;
            const resizeWithPrePassObserver = scene.onAfterRenderCameraObservable.add((camera) => {
                if (camera === camFirst && !resizedWithPrePass) {
                    resizedWithPrePass = true;
                    sharedRtt.resize(80);
                }
            });
            sharedClears.length = 0;
            scene.render();
            scene.onAfterRenderCameraObservable.remove(resizeWithPrePassObserver);

            const prePassWrapperAfterResize = sharedRtt.renderTarget;
            expect(resizedWithPrePass).toBe(true);
            expect(prePassWrapperAfterResize).not.toBe(prePassWrapperBeforeResize);
            expect(sharedClears.filter((entry) => entry.camera === "sharedFirst" && entry.clearColor && entry.target === prePassWrapperBeforeResize).length).toBe(1);
            expect(sharedClears.filter((entry) => entry.camera === "sharedSecond" && entry.clearColor && entry.target === prePassWrapperAfterResize).length).toBe(1);

            clearSpy.mockRestore();
            sharedRtt.dispose();
        });

        it("keeps scene prepass MRT attachments unchanged and composites both eyes when an exhausted render-once RTT is added in the head's before-camera observer", async () => {
            const head = createHead();
            // Render a render-once RTT before PrePassRenderer is enabled so it is already exhausted (currentRefreshId !== -1)
            // and has no _prePassRenderTarget yet.
            const exhaustedRtt = new RenderTargetTexture("exhaustedRenderOnce", { width: 32, height: 32 }, scene, false);
            exhaustedRtt.renderList = [scene.meshes[0]];
            exhaustedRtt.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.customRenderTargets.push(exhaustedRtt);
            scene.render();
            scene.customRenderTargets.length = 0;
            expect(exhaustedRtt.currentRefreshId).not.toBe(-1);

            // Attach a prepass-requiring post-process that demands an additional MRT attachment (normals)
            // if the RTT were erroneously planned or allocated a PrePassRenderTarget.
            const rttNormalPass = new PassPostProcess("exhaustedNormals", 1, null, undefined, engine);
            rttNormalPass._prePassEffectConfiguration = {
                name: "exhaustedNormalsEffect",
                texturesRequired: [Constants.PREPASS_NORMAL_TEXTURE_TYPE],
                enabled: true,
            };
            exhaustedRtt.addPostProcess(rttNormalPass);

            const { prePassRenderer } = createPrePassEffect(head);
            addEyes(head);
            const settledOutput = renderMultiview(head, 64);
            await renderFrames(4);

            expect(exhaustedRtt._prePassRenderTarget).toBeFalsy();
            const headPrePassTarget = prePassRenderer._getSceneTarget(head);
            const countBefore = headPrePassTarget.count;
            const attachmentsBefore = headPrePassTarget.textures.slice(0, countBefore).map((texture) => texture.getInternalTexture()!);

            let rttDrawCount = 0;
            exhaustedRtt.onBeforeBindObservable.add(() => {
                rttDrawCount++;
            });

            const copies: Array<{ camera: string; layer: number; targets: InternalTexture[] }> = [];
            vi.spyOn(engine, "_copyMultiviewLayer").mockImplementation((_layers, layer, targets) => {
                copies.push({ camera: scene.activeCamera!.name, layer, targets: targets.slice() });
            });
            const finalized = spyOnPostProcessing();
            const boundMultiview: RenderTargetWrapper[] = [];
            const origBindMultiview = engine.bindMultiviewFramebuffer;
            vi.spyOn(engine, "bindMultiviewFramebuffer").mockImplementation((target) => {
                boundMultiview.push(target);
                origBindMultiview.call(engine, target);
            });

            let addedInBeforeCamera = false;
            const beforeCameraObserver = scene.onBeforeCameraRenderObservable.add((camera) => {
                if (camera === head && !addedInBeforeCamera) {
                    addedInBeforeCamera = true;
                    head.customRenderTargets.push(exhaustedRtt);
                }
            });

            // Frame 1: exhausted render-once RTT is added in head's before-camera observer.
            scene.render();
            scene.onBeforeCameraRenderObservable.remove(beforeCameraObserver);

            expect(addedInBeforeCamera).toBe(true);
            expect(rttDrawCount).toBe(0);
            expect(exhaustedRtt._prePassRenderTarget).toBeFalsy();
            expect(headPrePassTarget.count).toBe(countBefore);
            const attachmentsAfter = headPrePassTarget.textures.slice(0, headPrePassTarget.count).map((texture) => texture.getInternalTexture()!);
            expect(attachmentsAfter.length).toBe(attachmentsBefore.length);
            for (let i = 0; i < attachmentsBefore.length; i++) {
                expect(attachmentsAfter[i]).toBe(attachmentsBefore[i]);
            }
            expect(copies).toEqual([
                { camera: "eye0", layer: 0, targets: attachmentsBefore },
                { camera: "eye1", layer: 1, targets: attachmentsBefore },
            ]);
            expect(finalized.map(({ camera, layer }) => ({ camera, layer }))).toEqual([
                { camera: "eye0", layer: 0 },
                { camera: "eye1", layer: 1 },
            ]);
            expect(boundMultiview[boundMultiview.length - 1]).toBe(settledOutput.renderTarget);

            // Frame 2: keeping the exhausted render-once RTT listed on head still does not allocate, rebuild, or skip camera draws.
            copies.length = 0;
            finalized.length = 0;
            boundMultiview.length = 0;
            scene.render();

            expect(rttDrawCount).toBe(0);
            expect(exhaustedRtt._prePassRenderTarget).toBeFalsy();
            expect(headPrePassTarget.count).toBe(countBefore);
            const attachmentsFrame2 = headPrePassTarget.textures.slice(0, headPrePassTarget.count).map((texture) => texture.getInternalTexture()!);
            for (let i = 0; i < attachmentsBefore.length; i++) {
                expect(attachmentsFrame2[i]).toBe(attachmentsBefore[i]);
            }
            expect(copies).toEqual([
                { camera: "eye0", layer: 0, targets: attachmentsBefore },
                { camera: "eye1", layer: 1, targets: attachmentsBefore },
            ]);
            expect(finalized.map(({ camera, layer }) => ({ camera, layer }))).toEqual([
                { camera: "eye0", layer: 0 },
                { camera: "eye1", layer: 1 },
            ]);
            expect(boundMultiview[boundMultiview.length - 1]).toBe(settledOutput.renderTarget);

            // Frame 3: resetting the refresh counter makes it eligible again, so it allocates, draws once, and both eyes still composite.
            exhaustedRtt.resetRefreshCounter();
            finalized.length = 0;
            scene.render();
            expect(rttDrawCount).toBe(1);
            expect(exhaustedRtt._prePassRenderTarget).toBeTruthy();
            expect(finalized.map(({ camera, layer }) => ({ camera, layer }))).toEqual([
                { camera: "eye0", layer: 0 },
                { camera: "eye1", layer: 1 },
            ]);

            exhaustedRtt.dispose();
        });

        it("selects the head's own scene prepass target for sizing, eye copies, resolve suppression, and composition when a mono RTT camera owns defaultRT at another size", async () => {
            const monoOutput = new RenderTargetTexture("monoSmallOutput", { width: 32, height: 32 }, scene, false);
            const mono = new FreeCamera("monoSmall", new Vector3(0, 0, -5), scene);
            mono.outputRenderTarget = monoOutput;
            const monoPass = new PassPostProcess("monoDepth", 1, mono);
            monoPass._prePassEffectConfiguration = {
                name: "monoDepth",
                texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE],
                enabled: true,
            };

            const head = createHead();
            const prePassRenderer = scene.enablePrePassRenderer()!;
            prePassRenderer.samples = 4;
            // Enable subsurface scattering so prepass composition runs alongside each eye's post-process chain.
            vi.spyOn(scene.meshes[0].material ?? scene.defaultMaterial, "setPrePassRenderer").mockImplementation(() => {
                scene.enableSubSurfaceForPrePass()!.enabled = true;
                return true;
            });
            const headPass = new PassPostProcess("headPass", 1, head);
            headPass._prePassEffectConfiguration = {
                name: "headDepth",
                texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE],
                enabled: true,
            };
            const eyes = addEyes(head);
            renderMultiview(head, 64);

            scene.activeCameras = [mono, head];
            for (let frame = 0; frame < 6; frame++) {
                await vi.dynamicImportSettled();
                await scene.whenReadyAsync();
                scene.render();
            }

            // Mono owns defaultRT at 32x32, while head owns a distinct canvas-sized (128x128) scene prepass target.
            expect(prePassRenderer.defaultRT.getRenderWidth()).toBe(32);
            expect(prePassRenderer.defaultRT.getRenderHeight()).toBe(32);

            let headPrePassTarget: ReturnType<typeof prePassRenderer.getRenderTarget> | null = null;
            scene.onBeforeDrawPhaseObservable.add(() => {
                if (scene.activeCamera === head) {
                    headPrePassTarget = prePassRenderer.getRenderTarget();
                }
            });

            const copies: Array<{
                camera: string;
                layer: number;
                targets: InternalTexture[];
                headResolveDisabled: boolean | undefined;
                defaultResolveDisabled: boolean | undefined;
            }> = [];
            vi.spyOn(engine, "_copyMultiviewLayer").mockImplementation((_layers, layer, targets) => {
                copies.push({
                    camera: scene.activeCamera!.name,
                    layer,
                    targets: targets.slice(),
                    headResolveDisabled: headPrePassTarget?.renderTarget?.disableAutomaticMSAAResolve,
                    defaultResolveDisabled: prePassRenderer.defaultRT.renderTarget?.disableAutomaticMSAAResolve,
                });
            });

            const afterDrawEyeRecords: Array<{
                camera: string;
                currentTarget: ReturnType<typeof prePassRenderer.getRenderTarget>;
                headResolveDisabled: boolean | undefined;
                defaultResolveDisabled: boolean | undefined;
            }> = [];
            const origAfterDrawEye = prePassRenderer._afterDrawEye;
            vi.spyOn(prePassRenderer, "_afterDrawEye").mockImplementation((...args: Parameters<typeof origAfterDrawEye>) => {
                afterDrawEyeRecords.push({
                    camera: scene.activeCamera!.name,
                    currentTarget: prePassRenderer.getRenderTarget(),
                    headResolveDisabled: headPrePassTarget?.renderTarget?.disableAutomaticMSAAResolve,
                    defaultResolveDisabled: prePassRenderer.defaultRT.renderTarget?.disableAutomaticMSAAResolve,
                });
                return origAfterDrawEye.call(prePassRenderer, ...args);
            });

            const composedInputs: Array<{ camera: string; postProcess: string; input: unknown; prePassTarget: unknown }> = [];
            const origApply = PostProcess.prototype.apply;
            vi.spyOn(PostProcess.prototype, "apply").mockImplementation(function (this: PostProcess) {
                const effect = origApply.call(this);
                if (effect && (scene.activeCamera === eyes[0] || scene.activeCamera === eyes[1])) {
                    composedInputs.push({
                        camera: scene.activeCamera.name,
                        postProcess: this.name,
                        input: this._forcedOutputTexture ?? this.inputTexture,
                        prePassTarget: prePassRenderer.getRenderTarget(),
                    });
                }
                return effect;
            });

            const createMrtSpy = vi.mocked(engine.createMultipleRenderTarget);
            const createRttSpy = vi.spyOn(engine, "createRenderTargetTexture");
            createMrtSpy.mockClear();
            createRttSpy.mockClear();

            scene.render();

            expect(headPrePassTarget).toBeTruthy();
            expect(headPrePassTarget).not.toBe(prePassRenderer.defaultRT);
            expect(headPrePassTarget!.getRenderWidth()).toBe(128);
            expect(headPrePassTarget!.getRenderHeight()).toBe(128);

            // Sizing: multiview scene arrays and framebuffer match the head's scene prepass target (128x128), not defaultRT (32x32).
            const postProcessing = head._multiviewPostProcessing as unknown as {
                renderingPrePass: boolean;
                _sceneColors: RenderTargetWrapper[];
                _sceneTarget: RenderTargetWrapper;
            };
            expect(postProcessing.renderingPrePass).toBe(true);
            expect(postProcessing._sceneColors.length).toBe(headPrePassTarget!.count);
            for (const colorArray of postProcessing._sceneColors) {
                expect(colorArray.width).toBe(128);
                expect(colorArray.height).toBe(128);
            }
            expect(postProcessing._sceneTarget.width).toBe(128);
            expect(postProcessing._sceneTarget.height).toBe(128);

            // Eye copies: layers copy into head's own scene target textures (never mono's defaultRT textures),
            // and MSAA auto-resolve is suppressed on head's target (never on mono's defaultRT).
            const headTextures = headPrePassTarget!.textures.slice(0, headPrePassTarget!.count).map((texture) => texture.getInternalTexture()!);
            const defaultTextures = prePassRenderer.defaultRT.textures.slice(0, prePassRenderer.defaultRT.count).map((texture) => texture.getInternalTexture()!);
            expect(copies).toEqual([
                { camera: "eye0", layer: 0, targets: headTextures, headResolveDisabled: true, defaultResolveDisabled: false },
                { camera: "eye1", layer: 1, targets: headTextures, headResolveDisabled: true, defaultResolveDisabled: false },
            ]);
            expect(copies[0].targets).not.toEqual(defaultTextures);

            // Composition and prepass effects read head's own scene target while resolve suppression stays active on head's target.
            expect(afterDrawEyeRecords).toEqual([
                { camera: "eye0", currentTarget: headPrePassTarget, headResolveDisabled: true, defaultResolveDisabled: false },
                { camera: "eye1", currentTarget: headPrePassTarget, headResolveDisabled: true, defaultResolveDisabled: false },
            ]);
            for (let eye = 0; eye < 2; eye++) {
                const eyeDraws = composedInputs.filter((entry) => entry.camera === eyes[eye].name);
                expect(eyeDraws.map((entry) => entry.postProcess)).toEqual(["subSurfaceScattering", "headPass"]);
                expect(eyeDraws[0].input).toBe(headPrePassTarget!.renderTarget);
                expect(eyeDraws[0].prePassTarget).toBe(headPrePassTarget);
            }

            // Resolve suppression is restored after renderEyes finishes, and steady frames allocate no new targets.
            expect(headPrePassTarget!.renderTarget!.disableAutomaticMSAAResolve).toBe(false);
            expect(prePassRenderer.defaultRT.renderTarget!.disableAutomaticMSAAResolve).toBe(false);
            expect(createMrtSpy).not.toHaveBeenCalled();
            expect(createRttSpy).not.toHaveBeenCalled();

            monoOutput.dispose();
        });

        it.each([
            ["without prepass", false],
            ["with prepass", true],
        ] as const)(
            "finishes renderEyes onto the settled output target without throwing when onAfterDrawPhaseObservable clears outputRenderTarget (%s)",
            async (_label, usePrePass) => {
                const head = createHead();
                if (usePrePass) {
                    createPrePassEffect(head);
                } else {
                    new PassPostProcess("pass", 1, head);
                }
                addEyes(head);
                const settledOutput = renderMultiview(head, 64);
                await renderFrames(4);

                const finalized = spyOnPostProcessing();
                const boundMultiview: RenderTargetWrapper[] = [];
                const origBindMultiview = engine.bindMultiviewFramebuffer;
                vi.spyOn(engine, "bindMultiviewFramebuffer").mockImplementation((target) => {
                    boundMultiview.push(target);
                    origBindMultiview.call(engine, target);
                });

                let clearedInAfterDraw = false;
                const afterDrawObserver = scene.onAfterDrawPhaseObservable.add(() => {
                    if (scene.activeCamera === head && !clearedInAfterDraw) {
                        clearedInAfterDraw = true;
                        head.outputRenderTarget = null;
                    }
                });

                expect(() => scene.render()).not.toThrow();
                scene.onAfterDrawPhaseObservable.remove(afterDrawObserver);

                expect(clearedInAfterDraw).toBe(true);
                expect(head.outputRenderTarget).toBeNull();
                expect(head._multiviewPostProcessing!.isRenderingScene).toBe(false);
                expect(finalized.map(({ camera, layer }) => ({ camera, layer }))).toEqual([
                    { camera: "eye0", layer: 0 },
                    { camera: "eye1", layer: 1 },
                ]);
                expect(boundMultiview[boundMultiview.length - 1]).toBe(settledOutput.renderTarget);
            }
        );

        it.each([
            ["without prepass", false],
            ["with prepass", true],
        ] as const)("writes renderEyes to the original settled output target when onAfterDrawPhaseObservable swaps outputRenderTarget (%s)", async (_label, usePrePass) => {
            const head = createHead();
            if (usePrePass) {
                createPrePassEffect(head);
            } else {
                new PassPostProcess("pass", 1, head);
            }
            addEyes(head);
            const settledOutput = renderMultiview(head, 64);
            const swappedOutput = new MultiviewRenderTarget(scene, { width: 96, height: 96 });
            await renderFrames(4);

            const postProcessing = head._multiviewPostProcessing as unknown as {
                isRenderingScene: boolean;
                _eyeOutputs: RenderTargetWrapper;
            };
            const settledEyeOutputs = postProcessing._eyeOutputs;
            expect(settledEyeOutputs.width).toBe(64);

            const finalized = spyOnPostProcessing();
            const boundMultiview: RenderTargetWrapper[] = [];
            const origBindMultiview = engine.bindMultiviewFramebuffer;
            vi.spyOn(engine, "bindMultiviewFramebuffer").mockImplementation((target) => {
                boundMultiview.push(target);
                origBindMultiview.call(engine, target);
            });

            let swappedInAfterDraw = false;
            const afterDrawObserver = scene.onAfterDrawPhaseObservable.add(() => {
                if (scene.activeCamera === head && !swappedInAfterDraw) {
                    swappedInAfterDraw = true;
                    head.outputRenderTarget = swappedOutput;
                }
            });

            scene.render();
            scene.onAfterDrawPhaseObservable.remove(afterDrawObserver);

            expect(swappedInAfterDraw).toBe(true);
            expect(head.outputRenderTarget).toBe(swappedOutput);
            expect(postProcessing.isRenderingScene).toBe(false);
            expect(finalized.map(({ camera, layer }) => ({ camera, layer }))).toEqual([
                { camera: "eye0", layer: 0 },
                { camera: "eye1", layer: 1 },
            ]);
            // Final presentation went to the settled output (64x64), never to the swapped output (96x96).
            expect(boundMultiview[boundMultiview.length - 1]).toBe(settledOutput.renderTarget);
            expect(boundMultiview).not.toContain(swappedOutput.renderTarget);
            expect(postProcessing._eyeOutputs).toBe(settledEyeOutputs);
            expect(postProcessing._eyeOutputs.width).toBe(64);

            swappedOutput.dispose();
        });
    });
});
