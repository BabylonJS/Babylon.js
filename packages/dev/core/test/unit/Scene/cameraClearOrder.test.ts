/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { type AbstractEngine } from "core/Engines/abstractEngine";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinEngine } from "core/Engines/thinEngine";
import { WebGLRenderTargetWrapper } from "core/Engines/WebGL/webGLRenderTargetWrapper";
import "core/Engines/Extensions/engine.renderTarget";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Plane } from "core/Maths/math.plane";
import { Color3, Color4 } from "core/Maths/math.color";
import { type EffectLayer } from "core/Layers/effectLayer";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { PerfCollectionStrategy } from "core/Misc/PerformanceViewer/performanceViewerCollectionStrategies";
import { PrecisionDate } from "core/Misc/precisionDate";
import { SceneInstrumentation } from "core/Instrumentation/sceneInstrumentation";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Mesh as MeshClass, type Mesh } from "core/Meshes/mesh";
import { MeshLODLevel } from "core/Meshes/meshLODLevel";
import { MirrorTexture } from "core/Materials/Textures/mirrorTexture";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { RefractionTexture } from "core/Materials/Textures/refractionTexture";
import { Observable, type Observer } from "core/Misc/observable";
import { ParticleSystem } from "core/Particles/particleSystem";
import { Bone } from "core/Bones/bone";
import { Skeleton } from "core/Bones/skeleton";
import { BoundingInfo } from "core/Culling/boundingInfo";
import "core/Meshes/instancedMesh";
import { GaussianSplattingPartProxyMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingPartProxyMesh";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { TransformNode } from "core/Meshes/transformNode";
import { DirectionalLight } from "core/Lights/directionalLight";
import { CascadedShadowGenerator } from "core/Lights/Shadows/cascadedShadowGenerator";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { WebXRWebGPUProjectionLayerWrapper } from "core/XR/features/Layers/WebXRWebGPUProjectionLayer";
import { type WebXRSessionManager } from "core/XR/webXRSessionManager";

import "core/Engines/Extensions/engine.multiview";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
// the glow layer's blur, compiled while the test runs
import "core/Shaders/kernelBlur.fragment";
import "core/Shaders/kernelBlur.vertex";
import "core/Shaders/pass.fragment";
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";

describe("Clear of a camera's target", () => {
    let engine: NullEngine;
    let scene: Scene;
    let events: string[];
    let targets: Map<unknown, string>;
    let background: RenderTargetTexture;
    let boundLayer: number;

    // The name of the target bound when an event happens: a render target's name (and layer, for a target with layers), or "canvas".
    function Bound(): string {
        const target = engine._currentRenderTarget;
        if (!target) {
            return "canvas";
        }
        const name = targets.get(target) ?? "another target";
        return target.is2DArray ? `${name} layer ${boundLayer}` : name;
    }

    // Registers an observer of a test as one that does not draw into a camera's target (as the built-in ones that do not are)
    function NotDrawing<T>(observer: Nullable<Observer<T>>): Nullable<Observer<T>> {
        scene._observersDrawingIntoCameraTarget.set(observer!, () => false);
        return observer;
    }

    function Name(texture: RenderTargetTexture, name: string): RenderTargetTexture {
        targets.set(texture.renderTarget, name);
        return texture;
    }

    // A cascaded shadow map, which records its renders, for the scene's camera or for a camera of its own
    function CascadedShadows(camera?: Camera): CascadedShadowGenerator {
        engine._features.supportCSM = true;
        // NullEngine cannot allocate the depth texture CSM requests for its shadow map.
        vi.spyOn(engine, "_createDepthStencilTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.DepthStencil));
        const light = new DirectionalLight("light", new Vector3(0, -1, 1), scene);
        const shadows = new CascadedShadowGenerator(16, light, undefined, camera);
        shadows.addShadowCaster(scene.getMeshByName("box")!);
        const shadowMap = Name(shadows.getShadowMap()!, "shadows");
        // records the passes and does not draw into the camera's target
        scene._observersDrawingIntoCameraTarget.set(
            shadowMap.onBeforeBindObservable.add(() => events.push(`render shadows for ${scene.activeCamera!.name}`)),
            () => false
        );
        return shadows;
    }

    function RenderFrame(): string[] {
        scene.render();
        engine.endFrame();
        events.length = 0;
        scene.render();
        return events;
    }

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        events = [];
        targets = new Map();
        const box = CreateBox("box", { size: 1 }, scene);
        box.material = new StandardMaterial("material", scene);
        background = Name(new RenderTargetTexture("background", 32, scene), "background");
        background.renderList = [box];

        // NullEngine ignores the layer to bind: remember it. It does not tell either that a render target's framebuffer is bound, so
        // that binding the default framebuffer would not unbind it: tell it, as WebGL does.
        boundLayer = 0;
        const bindFramebuffer = engine.bindFramebuffer;
        vi.spyOn(engine, "bindFramebuffer").mockImplementation(function (this: NullEngine, rtWrapper: RenderTargetWrapper, ...rest: any[]) {
            boundLayer = rest[5] ?? 0;
            bindFramebuffer.call(this, rtWrapper, ...rest);
            (this as any)._currentFramebuffer = rtWrapper;
        });
        // The render targets' own clears are left out: only the clears of the cameras' targets are in question.
        vi.spyOn(engine, "clear").mockImplementation(() => {
            if (Bound() !== "background" && !Bound().startsWith("shadows")) {
                events.push(`clear ${Bound()}`);
            }
        });
        // records the passes and does not draw into the camera's target
        const recorder = background.onBeforeBindObservable.add(() => events.push(`render background for ${scene.activeCamera!.name}`));
        scene._observersDrawingIntoCameraTarget.set(recorder, () => false);
        scene.onBeforeDrawPhaseObservable.add(() => events.push(`draw ${scene.activeCamera!.name} into ${Bound()}`));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    // A rig as WebXR builds it on WebGPU: each eye renders into a projection layer's array layer through a target of its own,
    // the right eye is flagged as such (so the scene's own clear skips it) and the layer's clear observer clears both eyes.
    describe("of a WebXR rig on WebGPU", () => {
        beforeEach(() => {
            (engine as any).wrapWebGPUTexture = (texture: { width: number; height: number }) => {
                const internalTexture = new InternalTexture(engine, InternalTextureSource.External, true);
                internalTexture.width = internalTexture.baseWidth = texture.width;
                internalTexture.height = internalTexture.baseHeight = texture.height;
                return internalTexture;
            };
            (engine as any).updateWrappedWebGPUTexture = () => {};
            const subImage = (eye: string): any => ({
                colorTexture: { width: 32, height: 32 },
                depthStencilTexture: { width: 32, height: 32 },
                viewport: { x: 0, y: 0, width: 32, height: 32 },
                getViewDescriptor: () => ({ baseArrayLayer: eye === "right" ? 1 : 0 }),
            });
            const binding: any = { getViewSubImage: (_layer: unknown, view: XRView) => subImage(view.eye) };
            const wrapper = new WebXRWebGPUProjectionLayerWrapper({ textureWidth: 32, textureHeight: 32 } as any, false, binding, "depth24plus-stencil8");
            const provider = wrapper.createRenderTargetTextureProvider({ scene, sessionMode: "immersive-vr" } as unknown as WebXRSessionManager);

            const head = new FreeCamera("head", new Vector3(0, 0, -5), scene);
            head.cameraRigMode = Camera.RIG_MODE_CUSTOM;
            head._rigCameras = ["left", "right"].map((eye, index) => {
                const camera = new TargetCamera(eye, new Vector3(index ? 0.032 : -0.032, 0, -5), scene);
                camera.isRigCamera = true;
                camera.rigParent = head;
                camera._isRightCamera = eye === "right";
                camera.outputRenderTarget = Name(provider.getRenderTargetTextureForView({ eye } as XRView)!, eye);
                return camera;
            });
            head.customRenderTargets.push(background);
            scene.activeCamera = head;
        });

        it("clears each eye after the camera's render targets, so they do not end its render pass", () => {
            expect(RenderFrame()).toEqual([
                "clear canvas",
                "render background for left",
                "clear left",
                "draw left into left",
                "render background for right",
                "clear right",
                "draw right into right",
            ]);
        });

        it("clears each eye after a shadow map too, whose bind and unbind observers do not draw into it", () => {
            const light = new DirectionalLight("light", new Vector3(0, -1, 1), scene);
            const shadows = new ShadowGenerator(16, light);
            shadows.addShadowCaster(scene.meshes[0]);
            Name(shadows.getShadowMap()!, "shadows");
            NotDrawing(shadows.getShadowMap()!.onBeforeRenderObservable.add(() => events.push(`render shadows for ${scene.activeCamera!.name}`)));
            scene.activeCamera!.customRenderTargets.length = 0;

            expect(RenderFrame()).toEqual(["clear canvas", "render shadows for left", "clear left", "draw left into left", "clear right", "draw right into right"]);
        });

        // A cascaded shadow map computes its cascades from the frustums of both eyes, whichever eye renders: its bind observer
        // computes the sibling eye's matrices, which notifies that eye's matrix observers in the other eye's render.
        it.each([
            { observers: "known not to draw", registered: true, expected: ["render shadows for left", "clear left", "draw left into left"] },
            { observers: "that may draw", registered: false, expected: ["clear left", "paint into left", "render shadows for left", "draw left into left"] },
        ])("clears each eye before a cascaded shadow map whose sibling eye has view observers $observers", ({ registered, expected }) => {
            CascadedShadows();
            scene.activeCamera!.customRenderTargets.length = 0;
            const [left, right] = scene.activeCamera!._rigCameras;
            // the eyes move: their matrices are computed again in each frame
            scene.onBeforeRenderObservable.add(() => {
                left.position.x += 0.001;
                right.position.x += 0.001;
            });
            // an observer known not to draw does not
            const observer = right.onViewMatrixChangedObservable.add(() => {
                if (!registered && scene.activeCamera === left) {
                    events.push(`paint into ${Bound()}`);
                }
            });
            if (registered) {
                scene._observersDrawingIntoCameraTarget.set(observer, () => false);
            }

            const frame = RenderFrame();
            expect(frame.slice(frame.indexOf("clear canvas") + 1, frame.indexOf("draw left into left") + 1)).toEqual(expected);
        });

        // PCF shadows turn the color writes off in their pass, which the scene renders in the left eye's frame: a LOD level selection
        // callback there that binds the eye's target to draw into it has the eye cleared then, with the eye's color writes, and the
        // pass gets its own back; one that does not leaves the clear after the render targets
        it.each([
            { binding: "binds the eye's target", binds: true },
            { binding: "draws into the shadow map", binds: false },
        ])("clears the left eye with its color writes past the pass of a PCF shadow map whose callback $binding", ({ binds }) => {
            engine._features.supportShadowSamplers = true;
            const light = new DirectionalLight("light", new Vector3(0, -1, 1), scene);
            const shadows = new ShadowGenerator(16, light);
            shadows.usePercentageCloserFiltering = true;
            expect(shadows.filter).toBe(ShadowGenerator.FILTER_PCF);
            const shadowMap = Name(shadows.getShadowMap()!, "shadows");
            // rendered by the shadow map's pass only, which selects its LOD level
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            scene.removeMesh(mesh);
            shadowMap.renderList = [mesh];
            const left = scene.activeCamera!._rigCameras[0].outputRenderTarget!;
            const writes: string[] = [];
            vi.mocked(engine.clear).mockImplementation(() => {
                if (Bound() === "left") {
                    writes.push(`clear left: ${engine.getColorWrite()}`);
                }
            });
            mesh.onLODLevelSelection = () => {
                writes.push(`callback in ${Bound()}: ${engine.getColorWrite()}`);
                if (binds) {
                    engine.bindFramebuffer(left.renderTarget!);
                    writes.push(`paint into ${Bound()}: ${engine.getColorWrite()}`);
                    engine.bindFramebuffer(shadowMap.renderTarget!);
                }
            };

            for (let frame = 0; frame < 3; frame++) {
                writes.length = 0;
                scene.render();
                engine.endFrame();
                expect(writes).toEqual(binds ? ["callback in shadows: false", "clear left: true", "paint into left: false"] : ["callback in shadows: false", "clear left: true"]);
            }
        });

        // The eyes' targets are two layers of one texture: the right eye's target binds its own layer for the right eye, and layer 0 (the
        // left eye's) when the engine binds it directly. A callback in a pass that binds the right eye's layer has the right eye cleared
        // then; one that binds layer 0 has nothing cleared, and the right eye is cleared after the render targets.
        it.each([
            {
                binding: "the right eye's layer",
                bind: (right: RenderTargetTexture) => right._bindFrameBuffer(),
                expected: ["clear right layer 1", "paint into right layer 1", "draw right into right layer 1"],
            },
            {
                binding: "layer 0 of the right eye's target",
                bind: (right: RenderTargetTexture) => engine.bindFramebuffer(right.renderTarget!),
                expected: ["paint into right layer 0", "clear right layer 1", "draw right into right layer 1"],
            },
        ])("clears the right eye's layer when a callback in a render target's pass binds $binding", ({ bind, expected }) => {
            const right = scene.activeCamera!._rigCameras[1].outputRenderTarget!;
            const Eye = () => `${Bound()} layer ${boundLayer}`;
            vi.mocked(engine.clear).mockImplementation(() => {
                if (Bound() === "left" || Bound() === "right") {
                    events.push(`clear ${Eye()}`);
                }
            });
            scene.onBeforeDrawPhaseObservable.add(() => events.push(`draw ${scene.activeCamera!.name} into ${Eye()}`));
            background.customRenderFunction = () => {
                if (scene.activeCamera!.name === "right") {
                    bind(right);
                    events.push(`paint into ${Eye()}`);
                    engine.bindFramebuffer(background.renderTarget!);
                }
            };

            for (let frame = 0; frame < 3; frame++) {
                expect(RenderFrame().filter((event) => event.includes("right layer"))).toEqual(expected);
                engine.endFrame();
            }
        });

        // A camera draw render-target step that binds layer 0 of the right-eye wrapper and reports it rendered no target
        // must still trigger a rebind of layer 1 before the deferred clear runs, so the clear never hits layer 0.
        it("rebinds layer 1 before clearing when a camera draw render-target step leaves layer 0 of the right eye bound and returns false", () => {
            const rigParent = scene.activeCamera!;
            const rightCamera = rigParent._rigCameras[1];
            const right = rightCamera.outputRenderTarget!;
            // Suppress both the rig parent's and the eye's targets so no RTT sets needRebind before the subresource check runs
            rigParent.customRenderTargets = [];
            rightCamera.customRenderTargets = [];
            const Eye = () => `${Bound()} layer ${boundLayer}`;
            vi.mocked(engine.clear).mockImplementation(() => {
                if (Bound() === "left" || Bound() === "right") {
                    events.push(`clear ${Eye()}`);
                }
            });
            scene.onBeforeDrawPhaseObservable.add(() => events.push(`draw ${scene.activeCamera!.name} into ${Eye()}`));
            scene._cameraDrawRenderTargetStage.registerStep(0, scene as any, (camera: Camera) => {
                if (camera === rightCamera) {
                    engine.bindFramebuffer(right.renderTarget!);
                    events.push(`paint into ${Eye()}`);
                }
                return false;
            });

            for (let frame = 0; frame < 3; frame++) {
                expect(RenderFrame().filter((event) => event.includes("right layer"))).toEqual([
                    "paint into right layer 0",
                    "clear right layer 1",
                    "draw right into right layer 1",
                ]);
                engine.endFrame();
            }
        });

        // The eyes' color writes are on when their clears are issued: the scene does not set them (each call is a command on Native)
        it("sets no color writes for the eyes' clears when they are on", () => {
            const setColorWrite = vi.spyOn(engine, "setColorWrite");
            RenderFrame();
            setColorWrite.mockClear();

            for (let frame = 0; frame < 3; frame++) {
                expect(RenderFrame()).toContain("clear right");
                engine.endFrame();
            }
            expect(setColorWrite).not.toHaveBeenCalled();
        });

        it("clears each eye before a render target whose bind observers may draw into it", () => {
            background.onBeforeBindObservable.add(() => events.push(`paint into ${Bound()}`));

            expect(RenderFrame()).toEqual([
                "clear canvas",
                "clear left",
                "render background for left",
                "paint into left",
                "draw left into left",
                "clear right",
                "render background for right",
                "paint into right",
                "draw right into right",
            ]);
        });

        it("clears each eye before its draws when no render target renders", () => {
            background.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.render();

            expect(RenderFrame()).toEqual(["clear canvas", "clear left", "draw left into left", "clear right", "draw right into right"]);
        });

        // The background leaves no target bound: the camera's target is bound for its clear only.
        it.each([
            {
                rig: "each eye in a pass of its own",
                multiview: false,
                expected: [
                    "render background for left",
                    "clear left",
                    "paint into canvas",
                    "draw left into left",
                    "render background for right",
                    "clear right",
                    "paint into canvas",
                    "draw right into right",
                ],
            },
            {
                rig: "both eyes in a multiview pass",
                multiview: true,
                expected: ["render background for head", "clear views", "paint into canvas", "draw head into views"],
            },
        ])("leaves the canvas bound for the bind observers of a render target after another, with $rig", ({ multiview, expected }) => {
            if (multiview) {
                const head = scene.activeCamera!;
                engine.getCaps().multiview = {};
                head.outputRenderTarget = Name(new MultiviewRenderTarget(scene, { width: 32, height: 32 }), "views");
                // a WebXR multiview layer's target
                head.outputRenderTarget._usedOnlyAsCameraOutput = true;
                head._renderingMultiview = true;
            }
            const next = Name(new RenderTargetTexture("next", 32, scene), "next");
            next.renderList = [scene.getMeshByName("box")!];
            scene.activeCamera!.customRenderTargets.push(next);
            next.onBeforeBindObservable.add(() => events.push(`paint into ${Bound()}`));

            const frame = RenderFrame().filter((event) => event !== "clear next");
            expect(frame.slice(frame.indexOf("clear canvas") + 1)).toEqual(expected);
        });

        // A LOD level selection callback in the pass of a render target of a multiview camera: the pass draws a single view, which
        // the callback finds (no clear comes into the pass), and the camera's clear comes after the render targets, with both views.
        it("leaves a render target's pass of a multiview camera alone, and clears both views after it", () => {
            const head = scene.activeCamera!;
            engine.getCaps().multiview = {};
            head.outputRenderTarget = Name(new MultiviewRenderTarget(scene, { width: 32, height: 32 }), "views");
            // a WebXR multiview layer's target
            head.outputRenderTarget._usedOnlyAsCameraOutput = true;
            head._renderingMultiview = true;
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            scene.removeMesh(mesh);
            background.renderList = [mesh];

            function State(): string {
                return [
                    Bound(),
                    `stereo ${scene._transformIsStereo}`,
                    `single-view ubo ${scene.getSceneUniformBuffer() === scene._singleViewSceneUbo}`,
                    `view ${scene.getViewMatrix().m[12].toFixed(3)}`,
                    `projection ${scene.getProjectionMatrix().m[0].toFixed(3)}`,
                ].join(", ");
            }
            const clear = vi.mocked(engine.clear);
            const recordClear = clear.getMockImplementation()!;
            clear.mockImplementation((...args: any[]) => {
                if (Bound() === "views") {
                    events.push(`clear: ${State()}`);
                }
                recordClear(...(args as [any, boolean, boolean, boolean]));
            });
            NotDrawing(background.onBeforeRenderObservable.add(() => events.push(`pass: ${State()}`)));
            mesh.onLODLevelSelection = () => events.push(`callback: ${State()}`);
            scene.onBeforeDrawPhaseObservable.add(() => events.push(`draw: ${State()}`));

            for (let frame = 0; frame < 3; frame++) {
                const states = RenderFrame().filter((event) => event.includes(": "));
                expect(states.map((state) => state.slice(0, state.indexOf(":")))).toEqual(["pass", "callback", "clear", "draw"]);
                const [pass, callback, clearState, draw] = states.map((state) => state.slice(state.indexOf(": ") + 2));
                expect(pass).toContain("background, stereo false, single-view ubo true");
                expect(callback).toBe(pass);
                expect(clearState).toContain("views, stereo true, single-view ubo false");
                expect(clearState).toBe(draw);
                engine.endFrame();
            }
        });
    });

    describe("of cameras rendering to the canvas and to a texture", () => {
        let output: RenderTargetTexture;
        let other: RenderTargetTexture;

        beforeEach(() => {
            const canvasCamera = new FreeCamera("canvas camera", new Vector3(0, 0, -5), scene);
            const textureCamera = new FreeCamera("texture camera", new Vector3(0, 0, -5), scene);
            output = Name(new RenderTargetTexture("output", 32, scene), "output");
            // used by the cameras alone, as a WebXR view's target is: its clear can wait for the render targets
            output._usedOnlyAsCameraOutput = true;
            other = Name(new RenderTargetTexture("other", 32, scene), "other");
            textureCamera.outputRenderTarget = output;
            textureCamera.customRenderTargets.push(background);
            scene.activeCameras = [canvasCamera, textureCamera];
        });

        it("clears the texture camera's target after its render targets", () => {
            expect(RenderFrame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "render background for texture camera",
                "clear output",
                "draw texture camera into output",
            ]);
        });

        it("clears the camera's target before a before-camera observer leaves another target bound", () => {
            scene.onBeforeCameraRenderObservable.add((camera) => {
                if (camera.outputRenderTarget === output) {
                    engine.bindFramebuffer(other.renderTarget!);
                }
            });
            scene.onAfterRenderTargetsRenderObservable.add(() => {
                if (scene.activeCamera!.outputRenderTarget === output) {
                    engine.bindFramebuffer(output.renderTarget!);
                }
            });
            background.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.render();

            expect(RenderFrame()).toEqual(["clear canvas", "draw canvas camera into canvas", "clear output", "draw texture camera into output"]);
        });

        it("keeps a before-camera observer's drawing into the camera's target", () => {
            scene.onBeforeCameraRenderObservable.add((camera) => {
                if (camera.outputRenderTarget === output) {
                    events.push(`paint background into ${Bound()}`);
                }
            });
            background.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.render();

            expect(RenderFrame()).toEqual(["clear canvas", "draw canvas camera into canvas", "clear output", "paint background into output", "draw texture camera into output"]);
        });

        // An observer known not to draw into the camera's target left the canvas bound and made a later one draw: that one drew
        // into the canvas when the target was cleared before them. The target is bound for its clear only, and again for the
        // camera's draws.
        it.each([
            { renderTargets: "no render target", withBackground: false },
            { renderTargets: "a render target", withBackground: true },
        ])("leaves the canvas bound for an observer that one which unbound the camera's target makes draw, with $renderTargets", ({ withBackground }) => {
            let dirty = false;
            const unbinder = scene.onBeforeCameraRenderObservable.add((camera) => {
                if (camera.outputRenderTarget === output) {
                    engine.unBindFramebuffer(output.renderTarget!);
                    dirty = true;
                }
            });
            scene._observersDrawingIntoCameraTarget.set(unbinder, () => false);
            const painter = scene.onAfterActiveMeshesEvaluationObservable.add(() => {
                if (dirty) {
                    events.push(`paint into ${Bound()}`);
                }
                dirty = false;
            });
            scene._observersDrawingIntoCameraTarget.set(painter, () => dirty);
            if (!withBackground) {
                scene.activeCameras![1].customRenderTargets.length = 0;
            }

            expect(RenderFrame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "clear output",
                "paint into canvas",
                ...(withBackground ? ["render background for texture camera"] : []),
                "draw texture camera into output",
            ]);
        });

        it("keeps an active-mesh evaluation observer's drawing into the camera's target", () => {
            scene.onAfterActiveMeshesEvaluationObservable.add(() => {
                if (scene.activeCamera!.outputRenderTarget === output) {
                    events.push(`paint into ${Bound()}`);
                }
            });

            expect(RenderFrame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "clear output",
                "paint into output",
                "render background for texture camera",
                "draw texture camera into output",
            ]);
        });

        // The particles' observers run in the evaluation of the active meshes: with no render target, the clear would come last.
        it.each(["onBeforeParticlesRenderingObservable", "onAfterParticlesRenderingObservable"] as const)(
            "keeps a %s observer's drawing into the camera's target, with no render target",
            (observable) => {
                scene.activeCameras![1].customRenderTargets.length = 0;
                scene[observable].add(() => {
                    if (scene.activeCamera!.outputRenderTarget === output) {
                        events.push(`paint into ${Bound()}`);
                    }
                });

                expect(RenderFrame()).toEqual(["clear canvas", "draw canvas camera into canvas", "clear output", "paint into output", "draw texture camera into output"]);
            }
        );

        // A moving mesh's world matrix observers run in the evaluation of the active meshes: with no render target, the clear would
        // come last.
        it("keeps a moving mesh's world matrix observer's drawing into the camera's target, with no render target", () => {
            scene.activeCameras![1].customRenderTargets.length = 0;
            const box = scene.getMeshByName("box")!;
            scene.onAfterCameraRenderObservable.add(() => (box.position.x += 0.01));
            box.onAfterWorldMatrixUpdateObservable.add(() => {
                if (scene.activeCamera!.outputRenderTarget === output) {
                    events.push(`paint into ${Bound()}`);
                }
            });

            expect(RenderFrame()).toEqual(["clear canvas", "draw canvas camera into canvas", "clear output", "paint into output", "draw texture camera into output"]);
        });

        // A Gaussian splat part proxy's world matrix observer copies the part's matrix into its compound mesh, whose sort request reads
        // the view matrix of each active camera: a camera moved since it rendered computes its view again and runs its view observers
        // while the camera's target is bound
        it.each([
            { observers: "no view observer", observe: (_camera: Camera, _paint: () => void) => {}, mayDraw: false },
            {
                observers: "a view observer known not to draw",
                observe: (camera: Camera) =>
                    scene._observersDrawingIntoCameraTarget.set(
                        camera.onViewMatrixChangedObservable.add(() => {}),
                        () => false
                    ),
                mayDraw: false,
            },
            { observers: "a view observer that may draw", observe: (camera: Camera, paint: () => void) => camera.onViewMatrixChangedObservable.add(paint), mayDraw: true },
        ])("keeps the drawing of the view observers of another camera that a moving Gaussian splat part's sort runs, with $observers", ({ observe, mayDraw }) => {
            (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
            const [canvasCamera, textureCamera] = scene.activeCameras!;
            const compound = new GaussianSplattingMesh("compound", null, scene);
            // the worker's sort path, the worker answering at once
            const sorts: number[] = [];
            (compound as any)._worker = {
                postMessage: (message: { cameraId?: number }) => {
                    if (message.cameraId !== undefined) {
                        sorts.push(message.cameraId);
                        (compound as any)._canPostToWorker = true;
                    }
                },
                terminate: () => {},
            };
            // no splat data: the depths the worker would fill
            (compound as any)._depthMix = new BigInt64Array(1);
            const proxy = new GaussianSplattingPartProxyMesh("part", scene, compound, 0, new BoundingInfo(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)), 1, 0);
            scene.onAfterCameraRenderObservable.add((camera) => {
                if (camera === canvasCamera) {
                    // the canvas camera moves after it rendered, and the part before the texture camera evaluates it
                    canvasCamera.position.x += 0.01;
                    proxy.position.x += 0.01;
                }
            });
            observe(canvasCamera, () => {
                if (scene.activeCamera === textureCamera) {
                    events.push(`paint into ${Bound()}`);
                }
            });
            RenderFrame();
            sorts.length = 0;

            expect(RenderFrame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                ...(mayDraw ? ["clear output", "paint into output", "render background for texture camera"] : ["render background for texture camera", "clear output"]),
                "draw texture camera into output",
            ]);
            // the part's sort ran for the canvas camera in the texture camera's render
            expect(sorts).toContain(canvasCamera.uniqueId);
        });

        // The ways to add an observer to an observable and leave it with none
        const ObserverRemovals: ((observable: Observable<any>) => void)[] = [
            (observable) => observable.remove(observable.add(() => {})),
            (observable) => observable.add(() => {}).remove(),
            (observable) => observable.add(() => {}).remove(true),
            (observable) => {
                const callback = () => {};
                observable.add(callback);
                observable.removeCallback(callback);
            },
            (observable) => {
                observable.addOnce(() => {});
                observable.notifyObservers(null as any);
            },
            (observable) => {
                observable.add(() => {});
                observable.clear();
            },
        ];

        // Deciding whether to defer the clear checks the world matrix observers of the nodes that have some, not each node of the
        // scene, nor those whose observers were removed (however they were)
        it("checks the world matrix observers of the nodes that have some only", () => {
            const nodes: TransformNode[] = [];
            for (let index = 0; index < 1000; index++) {
                nodes.push(index % 5 ? new TransformNode(`node ${index}`, scene) : CreateBox(`mesh ${index}`, { size: 1 }, scene));
            }
            const observed = nodes[3];
            scene._observersDrawingIntoCameraTarget.set(
                observed.onAfterWorldMatrixUpdateObservable.add(() => {}),
                () => false
            );
            // nodes that had an observer and have none left
            ObserverRemovals.forEach((remove, index) => remove(nodes[7 + index].onAfterWorldMatrixUpdateObservable));
            const observables = new Set<unknown>(nodes.map((node) => node.onAfterWorldMatrixUpdateObservable));
            scene.render();
            engine.endFrame();
            let visits = 0;
            const observers = Object.getOwnPropertyDescriptor(Observable.prototype, "observers")!.get!;
            vi.spyOn(Observable.prototype, "observers", "get").mockImplementation(function (this: Observable<any>) {
                if (observables.has(this)) {
                    visits++;
                }
                return observers.call(this);
            });

            expect(RenderFrame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "render background for texture camera",
                "clear output",
                "draw texture camera into output",
            ]);
            // the observed node, once in each of the two frames' render of the texture camera (the canvas camera's target is cleared
            // with the frame)
            expect(visits).toBe(2);
        });

        // A LOD level selection callback is not predicted: the clear comes right before a callback that runs. Deciding whether to
        // defer the clear reads no mesh, and a callback that does not run (its mesh is not evaluated) leaves the clear deferred.
        it("clears the camera's target before the LOD level selection callbacks that run only", () => {
            const meshes: Mesh[] = [];
            for (let index = 0; index < 1000; index++) {
                const mesh = CreateBox(`mesh ${index}`, { size: 1 }, scene);
                mesh.addLODLevel(1000, null);
                meshes.push(mesh);
            }
            const levelReads = vi.spyOn(MeshClass.prototype, "getLODLevels");
            const clears = vi.spyOn(scene, "_clearCameraFrameBufferBeforeCallback");
            const deferred = ["clear canvas", "draw canvas camera into canvas", "render background for texture camera", "clear output", "draw texture camera into output"];

            // 1,000 meshes with LOD levels and no callback: nothing is asked of the scene
            expect(RenderFrame()).toEqual(deferred);
            expect(clears).toHaveBeenCalledTimes(0);

            // a callback on a mesh that is not evaluated does not run
            meshes[500].onLODLevelSelection = () => {
                if (scene.activeCamera!.outputRenderTarget === output) {
                    events.push(`paint into ${Bound()}`);
                }
            };
            meshes[500].setEnabled(false);
            expect(RenderFrame()).toEqual(deferred);
            expect(clears).toHaveBeenCalledTimes(0);

            meshes[500].setEnabled(true);
            expect(RenderFrame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "clear output",
                "paint into output",
                "render background for texture camera",
                "draw texture camera into output",
            ]);
            // once for each selection of that mesh's LOD: by each of the two cameras, in each of the two frames
            expect(clears).toHaveBeenCalledTimes(4);
            // the LOD levels of the meshes are not read to decide
            expect(levelReads).toHaveBeenCalledTimes(0);
        });

        // A mesh only a render target selects the LOD of (it left the scene, say) has its callback run in the render target's pass. A
        // callback is a plain field: nothing tells of it before it runs. In the pass, the camera's target is not bound: the callback
        // finds the pass's binding, its drawing into the bound target goes into the pass's target, and its binding of the camera's
        // target, to draw into it, clears that target first. From the first frame, and in each frame: no history is kept.
        it.each([
            { pass: "a render target of the camera", useStep: false, bindOutput: false },
            { pass: "a render target of the camera", useStep: false, bindOutput: true },
            { pass: "a render target that a step of the camera draw render target stage renders", useStep: true, bindOutput: false },
            { pass: "a render target that a step of the camera draw render target stage renders", useStep: true, bindOutput: true },
        ])(
            "clears the camera's target before a LOD level selection callback that runs in $pass, from the first frame (binding the camera's output: $bindOutput)",
            ({ useStep, bindOutput }) => {
                const mesh = CreateBox("lod", { size: 1 }, scene);
                mesh.addLODLevel(1000, null);
                // the cameras do not evaluate it: the render target selects its LOD
                scene.removeMesh(mesh);
                const pass = useStep ? other : background;
                pass.renderList = [...(pass.renderList ?? []), mesh];
                if (useStep) {
                    scene._cameraDrawRenderTargetStage.registerStep(0, scene as any, (camera: Camera) => {
                        if (camera.outputRenderTarget !== output) {
                            return false;
                        }
                        scene._clearCameraFrameBufferBeforeRenderTarget(other, false);
                        other.render();
                        return true;
                    });
                }
                const passName = useStep ? "other" : "background";
                mesh.onLODLevelSelection = () => {
                    const renderTarget = engine._currentRenderTarget!;
                    const layer = boundLayer;
                    // the binding of the pass, whatever was cleared before
                    events.push(`callback with ${Bound()} bound`);
                    if (bindOutput) {
                        engine.bindFramebuffer(output.renderTarget!);
                    }
                    events.push(`paint into ${Bound()}`);
                    if (bindOutput) {
                        (engine as AbstractEngine).bindFramebuffer(renderTarget, 0, undefined, undefined, undefined, 0, layer);
                    }
                };

                const expected = [
                    "clear canvas",
                    "draw canvas camera into canvas",
                    "render background for texture camera",
                    `callback with ${passName} bound`,
                    ...(bindOutput ? ["clear output", "paint into output"] : [`paint into ${passName}`, "clear output"]),
                    "draw texture camera into output",
                ];
                // the first frame, then the steady state: the same passes in each frame, the camera's target cleared once
                for (let frame = 0; frame < 5; frame++) {
                    events.length = 0;
                    scene.render();
                    engine.endFrame();
                    expect(events.filter((event) => !event.startsWith("clear other"))).toEqual(expected);
                }

                // the callback unset: the clear is deferred past the render targets again
                mesh.onLODLevelSelection = undefined as any;
                events.length = 0;
                scene.render();
                expect(events.filter((event) => !event.startsWith("clear other"))).toEqual([
                    "clear canvas",
                    "draw canvas camera into canvas",
                    "render background for texture camera",
                    "clear output",
                    "draw texture camera into output",
                ]);
            }
        );

        // That clear, in the pass of a render target, when a callback binds the camera's target: it is the clear recorded before the
        // render targets, and changes nothing of the pass's state (its camera, transform, viewport, render pass id, scene UBO,
        // view-history pass, forced eye position); the callback binds the pass's layer again itself.
        it("clears the camera's target in the pass of a layered render target with a camera of its own when a callback binds it, leaving the pass's state alone", () => {
            const passCamera = new FreeCamera("pass camera", new Vector3(3, 2, -9), scene);
            passCamera.viewport.width = 0.5;
            const layered = Name(new RenderTargetTexture("layered", { width: 64, height: 16, layers: 2 }, scene), "layered");
            layered.activeCamera = passCamera;
            // NullEngine does not flag the texture: a pass per layer
            layered.getInternalTexture()!.is2DArray = true;
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            scene.removeMesh(mesh);
            layered.renderList = [mesh];
            const textureCamera = scene.activeCameras![1];
            textureCamera.customRenderTargets = [layered];
            // The pass binds a scene UBO of its own and forces its eye position, as a mirror does (the object renderers of WebGPU bind
            // their own UBO too), with built-in observers that do not draw into the camera's target
            const cameraUbo = scene.getSceneUniformBuffer();
            const passUbo = scene.createSceneUniformBuffer("pass");
            const passEye = new Vector3(7, 7, 7);
            NotDrawing(
                layered.onBeforeRenderObservable.add(() => {
                    scene.setSceneUniformBuffer(passUbo);
                    scene._forcedViewPosition = passEye;
                })
            );
            NotDrawing(
                layered.onAfterRenderObservable.add(() => {
                    scene.setSceneUniformBuffer(cameraUbo);
                    scene._forcedViewPosition = null;
                })
            );

            function State(): string {
                const viewport = engine.currentViewport!;
                const ubo = scene.getSceneUniformBuffer();
                return [
                    scene.activeCamera!.name,
                    Bound(),
                    `view ${scene.getViewMatrix().m[12].toFixed(2)}`,
                    `projection ${scene.getProjectionMatrix().m[0].toFixed(3)}`,
                    `viewport ${viewport.width}`,
                    `pass ${engine.currentRenderPassId}`,
                    `intermediate ${scene._intermediateRendering}`,
                    `ubo ${ubo === cameraUbo ? "camera" : ubo === passUbo ? "pass" : "other"}`,
                    `view history ${scene._viewPassId}`,
                    `eye ${scene.bindEyePosition(null).x.toFixed(2)}`,
                ].join(", ");
            }
            const states: string[] = [];
            const clear = vi.mocked(engine.clear);
            const recordClear = clear.getMockImplementation()!;
            clear.mockImplementation((...args: any[]) => {
                if (Bound() === "output") {
                    states.push(`clear: ${State()}`);
                }
                recordClear(...(args as [any, boolean, boolean, boolean]));
            });
            NotDrawing(layered.onBeforeRenderObservable.add(() => states.push(`pass: ${State()}`)));
            // draws into the camera's target, which it binds, then binds the pass's layer again
            const callback = () => {
                states.push(`callback: ${State()}`);
                const layer = boundLayer;
                engine.bindFramebuffer(output.renderTarget!);
                (engine as AbstractEngine).bindFramebuffer(layered.renderTarget!, 0, undefined, undefined, undefined, 0, layer);
                states.push(`after: ${State()}`);
            };
            mesh.onLODLevelSelection = callback;

            for (let frame = 0; frame < 2; frame++) {
                states.length = 0;
                scene.render();
                engine.endFrame();
                // each layer's pass, the clear in the pass that selects the LOD first, when its callback binds the camera's target
                const passes = states.filter((state) => state.startsWith("pass: "));
                expect(passes.length).toBe(2);
                const clearIndex = states.findIndex((state) => state.startsWith("clear: "));
                const callbackIndex = states.findIndex((state) => state.startsWith("callback: "));
                expect(states.filter((state) => state.startsWith("clear: ")).length).toBe(1);
                expect(callbackIndex).toBe(states.indexOf(passes[0]) + 1);
                expect(clearIndex).toBe(callbackIndex + 1);
                const pass = passes[0].slice("pass: ".length);
                expect(pass).toContain("pass camera, layered layer 0");
                expect(pass).toContain("viewport 0.5");
                expect(pass).toContain("intermediate true");
                expect(pass).toContain(`ubo pass, view history ${layered.renderPassId}, eye 7.00`);
                // the pass's state when the callback starts, at the clear (but the camera's target the callback bound), and after it
                expect(states[callbackIndex].slice("callback: ".length)).toBe(pass);
                expect(states[clearIndex].slice("clear: ".length)).toBe(pass.replace("layered layer 0", "output"));
                expect(states[clearIndex + 1].slice("after: ".length)).toBe(pass);
            }

            // the second layer's pass selects the LOD when the first one does not: its layer is bound for the callback
            mesh.onLODLevelSelection = undefined as any;
            const selector = layered.onBeforeRenderObservable.add((layer) => {
                if (layer === 1) {
                    mesh.onLODLevelSelection = () => states.push(`callback: ${State()}`);
                    // selected again in this pass
                    (mesh as any)._internalAbstractMeshDataInfo._currentLOD.clear();
                    (layered as any)._objectRenderer._defaultRenderListPrepared = false;
                } else {
                    mesh.onLODLevelSelection = undefined as any;
                }
            });
            NotDrawing(selector);
            states.length = 0;
            scene.render();
            const layerCallback = states.find((state) => state.startsWith("callback: "))!;
            expect(layerCallback).toContain("pass camera, layered layer 1");
            // it does not bind the camera's target: the clear comes after the render targets
            expect(states.findIndex((state) => state.startsWith("clear: "))).toBeGreaterThan(states.indexOf(layerCallback));
        });

        // A hook of a render target that runs while its pass is bound can bind the camera's output and draw into it: a hook not known
        // not to draw has the camera's target cleared before that render target, whether the clear would come in a later pass (before
        // a LOD level selection callback there) or after the render targets. The RTT-only state the hook may set (a scissor) is not
        // in effect for the clear either.
        type BoundPassHook = { hook: string; add: (renderTarget: RenderTargetTexture, hook: () => void) => Nullable<Observer<any>> };
        const boundPassHooks: BoundPassHook[] = [
            { hook: "onBeforeRenderObservable", add: (renderTarget, hook) => renderTarget.onBeforeRenderObservable.add(hook) },
            { hook: "onBeforeRenderingManagerRenderObservable", add: (renderTarget, hook) => renderTarget._renderer.onBeforeRenderingManagerRenderObservable.add(hook) },
            { hook: "onClearObservable", add: (renderTarget, hook) => renderTarget.onClearObservable.add(hook) },
            { hook: "onAfterRenderingManagerRenderObservable", add: (renderTarget, hook) => renderTarget._renderer.onAfterRenderingManagerRenderObservable.add(hook) },
            { hook: "onAfterRenderObservable", add: (renderTarget, hook) => renderTarget.onAfterRenderObservable.add(hook) },
        ];
        it.each(
            boundPassHooks.flatMap((hook) => [
                { ...hook, later: "a LOD level selection callback in a later render target's pass", withCallback: true },
                { ...hook, later: "no LOD level selection callback", withCallback: false },
            ])
        )("keeps the drawing into the camera's target of a render target's $hook, with $later", ({ add, withCallback }) => {
            const textureCamera = scene.activeCameras![1];
            const paint = () => {
                if (scene.activeCamera === textureCamera) {
                    const passTarget = engine._currentRenderTarget!;
                    const layer = boundLayer;
                    engine.bindFramebuffer(output.renderTarget!);
                    events.push(`paint into ${Bound()}`);
                    (engine as AbstractEngine).bindFramebuffer(passTarget, 0, undefined, undefined, undefined, 0, layer);
                }
            };
            add(background, paint);
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            scene.removeMesh(mesh);
            other.renderList = [mesh];
            textureCamera.customRenderTargets.push(other);
            if (withCallback) {
                mesh.onLODLevelSelection = () => scene.activeCamera === textureCamera && events.push(`callback with ${Bound()} bound`);
            }

            for (let frame = 0; frame < 3; frame++) {
                const textureCameraFrame = RenderFrame()
                    .filter((event) => event !== "clear other")
                    .slice(2);
                expect(textureCameraFrame).toEqual([
                    "clear output",
                    "render background for texture camera",
                    "paint into output",
                    ...(withCallback ? ["callback with other bound"] : []),
                    "draw texture camera into output",
                ]);
                engine.endFrame();
            }

            // registered as not drawing: the clear is deferred again, and the hook's binding of the camera's output still clears it first
            const observables: Observable<any>[] = [
                background.onBeforeRenderObservable,
                background._renderer.onBeforeRenderingManagerRenderObservable,
                background.onClearObservable,
                background._renderer.onAfterRenderingManagerRenderObservable,
                background.onAfterRenderObservable,
            ];
            for (const observable of observables) {
                for (const observer of observable.observers) {
                    NotDrawing(observer);
                }
            }
            expect(
                RenderFrame()
                    .filter((event) => event !== "clear other")
                    .slice(2)
            ).toEqual([
                "render background for texture camera",
                "clear output",
                "paint into output",
                ...(withCallback ? ["callback with other bound"] : []),
                "draw texture camera into output",
            ]);
        });

        // The built-in hooks of the passes of shadow maps, mirrors and refraction textures do not draw into the camera's target: its
        // clear stays deferred past them, in each frame.
        it.each([
            {
                pass: "a shadow map",
                arrange: () => {
                    const shadows = new ShadowGenerator(16, new DirectionalLight("light", new Vector3(0, -1, 1), scene));
                    shadows.addShadowCaster(scene.getMeshByName("box")!);
                    return shadows.getShadowMap()!;
                },
            },
            {
                pass: "a cascaded shadow map",
                arrange: () => CascadedShadows().getShadowMap()!,
            },
            {
                pass: "a mirror",
                arrange: () => {
                    const mirror = new MirrorTexture("mirror", 32, scene);
                    mirror.renderList = [scene.getMeshByName("box")!];
                    return mirror;
                },
            },
            {
                pass: "a refraction texture",
                arrange: () => {
                    const refraction = new RefractionTexture("refraction", 32, scene);
                    refraction.renderList = [scene.getMeshByName("box")!];
                    return refraction;
                },
            },
        ])("clears the camera's target after the passes of $pass, whose built-in hooks do not draw into it", ({ arrange }) => {
            const textureCamera = scene.activeCameras![1];
            const renderTarget = Name(arrange(), "built-in");
            textureCamera.customRenderTargets = [renderTarget];
            NotDrawing(renderTarget.onBeforeBindObservable.add(() => scene.activeCamera === textureCamera && events.push("render built-in")));
            for (let frame = 0; frame < 3; frame++) {
                const textureCameraFrame = RenderFrame()
                    .filter((event) => !event.startsWith("clear built-in") && !event.startsWith("render shadows"))
                    .slice(2);
                expect(textureCameraFrame).toEqual(["render built-in", "clear output", "draw texture camera into output"]);
                engine.endFrame();
            }
        });

        // A mirror or a refraction texture sets a clip plane for its pass: the camera's clear that a LOD level selection callback brings
        // into that pass (or into a plain render target's), binding the camera's target, runs no observer and changes no plane: the
        // pass's draws after it find the pass's planes, the application's in the other slots.
        it.each([
            {
                pass: "a mirror",
                arrange: () => {
                    const mirror = new MirrorTexture("mirror", 32, scene);
                    return { renderTarget: mirror as RenderTargetTexture, plane: () => mirror.mirrorPlane, leavesPlane1: true };
                },
            },
            {
                pass: "a refraction texture",
                arrange: () => {
                    const refraction = new RefractionTexture("refraction", 32, scene);
                    // a refraction texture sets the scene's first plane to null after its pass, whatever it was before
                    return { renderTarget: refraction as RenderTargetTexture, plane: () => refraction.refractionPlane, leavesPlane1: false };
                },
            },
            {
                pass: "a plain render target",
                arrange: () => ({ renderTarget: new RenderTargetTexture("plain", 32, scene), plane: () => null, leavesPlane1: true }),
            },
        ])("leaves the clip planes of the pass of $pass alone when a callback there has the camera's target cleared", ({ arrange }) => {
            const { renderTarget, plane, leavesPlane1 } = arrange();
            Name(renderTarget, "clipped");
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            scene.removeMesh(mesh);
            renderTarget.renderList = [mesh];
            const textureCamera = scene.activeCameras![1];
            textureCamera.customRenderTargets = [renderTarget];
            mesh.onLODLevelSelection = () => {
                const bound = engine._currentRenderTarget!;
                engine.bindFramebuffer(output.renderTarget!);
                engine.bindFramebuffer(bound);
            };
            const appPlane = new Plane(0, 1, 0, 0);
            const appPlane4 = new Plane(1, 0, 0, 0);
            const ClipPlanes = () =>
                [scene.clipPlane, scene.clipPlane2, scene.clipPlane3, scene.clipPlane4, scene.clipPlane5, scene.clipPlane6]
                    .map((clipPlane) =>
                        clipPlane && clipPlane === plane() ? "pass" : clipPlane === appPlane ? "app" : clipPlane === appPlane4 ? "app4" : clipPlane ? "other" : "none"
                    )
                    .join(" ");
            const reads: string[] = [];
            const clear = vi.mocked(engine.clear);
            const recordClear = clear.getMockImplementation()!;
            clear.mockImplementation((...args: any[]) => {
                if (Bound() === "output") {
                    reads.push(`clear: ${ClipPlanes()}`);
                }
                recordClear(...(args as [any, boolean, boolean, boolean]));
            });
            NotDrawing(renderTarget._renderer.onBeforeRenderingManagerRenderObservable.add(() => reads.push(`draws: ${ClipPlanes()}`)));

            for (const withAppPlanes of [false, true, false, true]) {
                scene.clipPlane = withAppPlanes ? appPlane : null;
                scene.clipPlane4 = withAppPlanes ? appPlane4 : null;
                reads.length = 0;
                scene.render();
                engine.endFrame();
                const app = withAppPlanes ? "app none none app4 none none" : "none none none none none none";
                const passFirst = plane() ? "pass" : withAppPlanes ? "app" : "none";
                const pass = `${passFirst} none none ${withAppPlanes ? "app4" : "none"} none none`;
                expect(reads).toEqual([`clear: ${pass}`, `draws: ${pass}`]);
                // the scene's planes after the pass, as the pass left them
                expect(ClipPlanes()).toBe(leavesPlane1 ? app : app.replace(/^app/, "none"));
            }
        });

        // The clear that a LOD level selection callback brings into a render target's pass, binding the camera's output, is left out of
        // the render targets' time: in the scene instrumentation's time (from the object renderer's init to its finish) and in the
        // Performance Viewer's.
        it("keeps the camera's clear in a render target's pass out of the render targets' time", () => {
            let now = 0;
            vi.spyOn(PrecisionDate, "Now", "get").mockImplementation(() => now);
            const clear = engine.clear as any;
            const recordClear = clear.getMockImplementation();
            clear.mockImplementation((...args: any[]) => {
                // The camera output's clear takes 1000 ms
                if (Bound() === "output") {
                    now += 1000;
                }
                recordClear(...args);
            });
            // binding the background takes 100 ms
            const bind = vi.mocked(engine.bindFramebuffer);
            const recordBind = bind.getMockImplementation()!;
            bind.mockImplementation(function (this: NullEngine, rtWrapper: RenderTargetWrapper, ...rest: any[]) {
                if (rtWrapper === background.renderTarget) {
                    now += 100;
                }
                recordBind.call(this, rtWrapper, ...rest);
            });
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            scene.removeMesh(mesh);
            background.renderList = [mesh];
            // the selection takes 1 ms, and binds the camera's output (clearing it) then the background again
            mesh.onLODLevelSelection = () => {
                now += 1;
                engine.bindFramebuffer(output.renderTarget!);
                engine.bindFramebuffer(background.renderTarget!);
            };
            const instrumentation = new SceneInstrumentation(scene);
            instrumentation.captureRenderTargetsRenderTime = true;
            const strategy = PerfCollectionStrategy.RenderTargetsStrategy()(scene);

            for (let frame = 0; frame < 3; frame++) {
                expect(RenderFrame()).toEqual([
                    "clear canvas",
                    "draw canvas camera into canvas",
                    "render background for texture camera",
                    "clear output",
                    "draw texture camera into output",
                ]);
                // the background's bind for its pass, then the selection and its binds, without the clear
                expect(instrumentation.renderTargetsRenderTimeCounter.current).toBe(201);
                expect(strategy.getData()).toBe(201);
                engine.endFrame();
            }

            // a counter that stops listening leaves the clear alone
            instrumentation.captureRenderTargetsRenderTime = false;
            strategy.dispose();
            expect(scene._onCameraClearInRenderTargetsObservable.hasObservers()).toBe(false);
            instrumentation.dispose();
        });

        // A render target the scene renders before its cameras (a render-once one, say) has no camera's clear to bring forward: a LOD
        // level selection callback in its pass tells the cameras nothing. Their clears stay deferred, in that frame and after it.
        it("keeps the clear deferred for the cameras after a LOD level selection callback ran in a render target of the scene", () => {
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            scene.removeMesh(mesh);
            const oneShot = Name(new RenderTargetTexture("one shot", 32, scene), "one shot");
            oneShot.renderList = [mesh];
            oneShot.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.customRenderTargets.push(oneShot);
            const callback = vi.fn(() => events.push(`callback with ${Bound()} bound`));
            mesh.onLODLevelSelection = callback;
            const deferred = ["clear canvas", "draw canvas camera into canvas", "render background for texture camera", "clear output", "draw texture camera into output"];

            scene.render();
            engine.endFrame();
            expect(callback).toHaveBeenCalledTimes(1);
            expect(events.filter((event) => !event.startsWith("clear one shot"))).toEqual(["callback with one shot bound", ...deferred]);

            for (let frame = 0; frame < 3; frame++) {
                events.length = 0;
                scene.render();
                engine.endFrame();
                expect(events).toEqual(deferred);
            }

            // the texture and the callback removed
            scene.customRenderTargets.length = 0;
            oneShot.dispose();
            mesh.dispose();
            expect(RenderFrame()).toEqual(deferred);
            expect(callback).toHaveBeenCalledTimes(1);
        });

        // Deciding costs the same whatever the scene holds: with LOD levels and no callback, in a render target's list too, nothing is
        // asked of the scene and no mesh is read to decide
        it("keeps the clear deferred, and reads nothing to decide, with LOD levels and no callback in a render target's pass", () => {
            const meshes: Mesh[] = [];
            for (let index = 0; index < 200; index++) {
                const mesh = CreateBox(`mesh ${index}`, { size: 1 }, scene);
                mesh.addLODLevel(1000, null);
                // half of them are selected by the render target only
                if (index % 2) {
                    scene.removeMesh(mesh);
                }
                meshes.push(mesh);
            }
            background.renderList = meshes;
            const clears = vi.spyOn(scene, "_clearCameraFrameBufferBeforeCallback");
            const levelReads = vi.spyOn(MeshClass.prototype, "getLODLevels");
            const binds = vi.mocked(engine.bindFramebuffer);
            const deferred = ["clear canvas", "draw canvas camera into canvas", "render background for texture camera", "clear output", "draw texture camera into output"];

            scene.render();
            engine.endFrame();
            binds.mockClear();
            for (let frame = 0; frame < 4; frame++) {
                events.length = 0;
                scene.render();
                engine.endFrame();
                expect(events).toEqual(deferred);
            }
            expect(clears).toHaveBeenCalledTimes(0);
            expect(levelReads).toHaveBeenCalledTimes(0);
            // per frame: the background once, the output once (bound for the camera, still bound for its clear and its draws)
            expect(binds).toHaveBeenCalledTimes(4 * 3);
        });

        // The camera's target is cleared right before a LOD level selection callback: a clear observer of the camera's output runs then,
        // and can unset or replace the callback. The callback set after the clear is the one that runs.
        it.each([
            { branch: "nearer than its nearest level", distance: 1000 },
            { branch: "past a level", distance: 1 },
            { branch: "at the distance of its nearest level", distance: 5 },
        ])("calls the LOD level selection callback set after the camera's clear, for a mesh $branch", ({ distance }) => {
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(distance, null);
            const first = vi.fn(() => {
                if (scene.activeCamera!.outputRenderTarget === output) {
                    events.push(`paint into ${Bound()}`);
                }
            });
            const replacement = vi.fn(() => events.push(`replacement paints into ${Bound()}`));
            mesh.onLODLevelSelection = first;
            RenderFrame();
            first.mockClear();

            let next: any = undefined;
            output.onClearObservable.add(() => {
                events.push(`clear ${Bound()}`);
                mesh.onLODLevelSelection = next;
            });

            // unset by the clear observer: no callback runs for the texture camera
            mesh.onLODLevelSelection = first;
            events.length = 0;
            expect(() => scene.render()).not.toThrow();
            engine.endFrame();
            expect(events).toEqual(["clear canvas", "draw canvas camera into canvas", "clear output", "render background for texture camera", "draw texture camera into output"]);
            // by the canvas camera only
            expect(first).toHaveBeenCalledTimes(1);

            // replaced by the clear observer: the replacement runs, after the clear
            mesh.onLODLevelSelection = first;
            next = replacement;
            events.length = 0;
            scene.render();
            expect(events).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "clear output",
                "replacement paints into output",
                "render background for texture camera",
                "draw texture camera into output",
            ]);
            expect(first).toHaveBeenCalledTimes(2);
            expect(replacement).toHaveBeenCalledTimes(1);
        });

        // A camera's rendering that throws leaves no clear pending: a LOD selection or a render target outside the rendering of a camera
        // does not bind or clear the target of that camera
        it.each([
            {
                failure: "the provider of the active mesh candidates",
                arrange: (fails: () => boolean) => {
                    const getActiveMeshCandidates = scene.getActiveMeshCandidates;
                    scene.getActiveMeshCandidates = () => {
                        if (fails()) {
                            throw new Error("failure");
                        }
                        return getActiveMeshCandidates();
                    };
                },
            },
            {
                failure: "the evaluation of a mesh",
                arrange: (fails: () => boolean) => {
                    const box = scene.getMeshByName("box")!;
                    const computeWorldMatrix = box.computeWorldMatrix;
                    box.computeWorldMatrix = function (this: Mesh, ...args: any[]) {
                        if (fails()) {
                            throw new Error("failure");
                        }
                        return computeWorldMatrix.apply(this, args as any);
                    } as any;
                },
            },
            {
                failure: "a step of the camera draw render target stage",
                arrange: (fails: () => boolean) => {
                    scene._cameraDrawRenderTargetStage.registerStep(0, scene as any, () => {
                        if (fails()) {
                            throw new Error("failure");
                        }
                        return false;
                    });
                },
            },
        ])("leaves no clear pending when $failure throws", ({ arrange }) => {
            const deferred = ["clear canvas", "draw canvas camera into canvas", "render background for texture camera", "clear output", "draw texture camera into output"];
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            const next = Name(new RenderTargetTexture("next", 32, scene), "next");
            // an observer not known not to draw
            next.onBeforeBindObservable.add(() => {});
            let armed = false;
            arrange(() => armed && scene.activeCamera!.outputRenderTarget === output);
            expect(RenderFrame()).toEqual(deferred);

            armed = true;
            expect(() => scene.render()).toThrow("failure");
            armed = false;
            // the aborted frame left the flag of the render targets set, as it does on master
            scene._intermediateRendering = false;
            expect((scene as any)._clearDeferred).toBe(false);

            const binds = (engine.bindFramebuffer as any).mock.calls.length;
            const restores = vi.spyOn(engine, "restoreDefaultFramebuffer");
            const nestedSpy = vi.spyOn(scene as any, "_renderForCameraInDeferredClear");
            events.length = 0;
            const callback = vi.fn();
            mesh.onLODLevelSelection = callback;
            mesh.getLOD(scene.activeCameras![1]);
            scene._clearCameraFrameBufferBeforeRenderTarget(next, false);
            expect(callback).toHaveBeenCalledTimes(1);
            expect(events).toEqual([]);
            expect((engine.bindFramebuffer as any).mock.calls.length).toBe(binds);
            expect(restores).toHaveBeenCalledTimes(0);

            // the next frames render as top-level cameras without entering the nested deferred-clear path
            mesh.onLODLevelSelection = undefined as any;
            engine.endFrame();
            expect(RenderFrame()).toEqual(deferred);
            expect(nestedSpy).not.toHaveBeenCalled();
        });

        // The clear that a LOD level selection callback brings forward runs while the active meshes are evaluated: the time of their
        // evaluation leaves it out, with the work of its observers, as it did when the target was cleared before the evaluation
        it("keeps the camera's clear before a LOD level selection callback out of the time of the active meshes' evaluation", () => {
            let now = 0;
            vi.spyOn(PrecisionDate, "Now", "get").mockImplementation(() => now);
            const clear = engine.clear as any;
            const recordClear = clear.getMockImplementation();
            clear.mockImplementation((...args: any[]) => {
                // The camera output's clear takes 1000 ms
                if (Bound() === "output") {
                    now += 1000;
                }
                recordClear(...args);
            });
            const mesh = CreateBox("lod", { size: 1 }, scene);
            mesh.addLODLevel(1000, null);
            // the selection takes 1 ms
            mesh.onLODLevelSelection = () => (now += 1);
            const strategy = PerfCollectionStrategy.MeshesSelectionStrategy()(scene);
            const instrumentation = new SceneInstrumentation(scene);
            instrumentation.captureActiveMeshesEvaluationTime = true;

            // steady state: in each frame
            for (let frame = 0; frame < 3; frame++) {
                expect(RenderFrame()).toEqual([
                    "clear canvas",
                    "draw canvas camera into canvas",
                    "clear output",
                    "render background for texture camera",
                    "draw texture camera into output",
                ]);
                expect(strategy.getData()).toBe(1);
                expect(instrumentation.activeMeshesEvaluationTimeCounter.current).toBe(1);
                engine.endFrame();
            }

            // a counter that stops listening leaves the clear alone
            instrumentation.captureActiveMeshesEvaluationTime = false;
            strategy.dispose();
            expect(scene._onCameraClearInActiveMeshesEvaluationObservable.hasObservers()).toBe(false);
            instrumentation.dispose();
        });

        // A counter that starts listening while the clear runs (enabled by the engine's clear, another counter listening already) is told
        // of the end of a clear it did not see the start of, in an evaluation or a render targets' pass it did not see the start of
        // either: it has no sample for that one, and measures the next ones.
        it.each([
            {
                counter: "the Meshes Selection strategy",
                inRenderTargets: false,
                start: () => {
                    const strategy = PerfCollectionStrategy.MeshesSelectionStrategy()(scene);
                    return { read: () => strategy.getData(), stop: () => strategy.dispose() };
                },
            },
            {
                counter: "the scene instrumentation's active meshes evaluation time",
                inRenderTargets: false,
                start: () => {
                    const instrumentation = new SceneInstrumentation(scene);
                    instrumentation.captureActiveMeshesEvaluationTime = true;
                    return { read: () => instrumentation.activeMeshesEvaluationTimeCounter.current, stop: () => instrumentation.dispose() };
                },
            },
            {
                counter: "the Render Targets strategy",
                inRenderTargets: true,
                start: () => {
                    const strategy = PerfCollectionStrategy.RenderTargetsStrategy()(scene);
                    return { read: () => strategy.getData(), stop: () => strategy.dispose() };
                },
            },
        ])("gives no sample to $counter when it starts listening during the camera's clear", ({ inRenderTargets, start }) => {
            let now = 5000;
            vi.spyOn(PrecisionDate, "Now", "get").mockImplementation(() => now);
            let counter: Nullable<{ read: () => number; stop: () => void }> = null;
            let startsCounter = false;
            const clear = engine.clear as any;
            const recordClear = clear.getMockImplementation();
            clear.mockImplementation((...args: any[]) => {
                // The camera output's clear takes 1000 ms, and may start the counter
                if (Bound() === "output") {
                    now += 1000;
                    if (startsCounter) {
                        counter ??= start();
                    }
                }
                recordClear(...args);
            });
            if (inRenderTargets) {
                // a bind observer that may draw: the clear comes before the render target, whose rendering takes 1 ms
                background.onBeforeBindObservable.add(() => (now += 1));
            } else {
                const mesh = CreateBox("lod", { size: 1 }, scene);
                mesh.addLODLevel(1000, null);
                // the selection takes 1 ms
                mesh.onLODLevelSelection = () => (now += 1);
            }
            // another counter listens already: the clear is notified
            const other = inRenderTargets ? PerfCollectionStrategy.RenderTargetsStrategy()(scene) : PerfCollectionStrategy.MeshesSelectionStrategy()(scene);
            scene.render();
            engine.endFrame();
            expect(other.getData()).toBe(1);

            startsCounter = true;
            scene.render();
            engine.endFrame();
            expect(other.getData()).toBe(1);
            // not the time since the clear, nor a negative time
            expect(counter!.read()).toBe(0);

            for (let frame = 0; frame < 2; frame++) {
                scene.render();
                engine.endFrame();
                expect(other.getData()).toBe(1);
                expect(counter!.read()).toBe(1);
            }
            counter!.stop();
            other.dispose();
        });

        // The scene forgets the observables, skeletons and meshes whose observers or callbacks no longer run (their owner disposed, its
        // observers cleared, the last LOD level removed), and keeps tracking those that run again (subscribed after a clear, a mesh
        // detached from the scene whose instances still render)
        describe("over the lifecycle of the observers and callbacks", () => {
            function Paint(): void {
                if (scene.activeCamera!.outputRenderTarget === output) {
                    events.push(`paint into ${Bound()}`);
                }
            }

            // Whether one of the scene's own lists or sets holds the object
            function HeldByScene(object: unknown): boolean {
                return Object.values(scene).some((value) => (Array.isArray(value) && value.includes(object)) || (value instanceof Set && value.has(object)));
            }

            function DirtySkeleton(): Skeleton {
                const skeleton = new Skeleton("skeleton", "skeleton", scene);
                new Bone("bone", skeleton);
                scene.getMeshByName("box")!.skeleton = skeleton;
                scene.onAfterCameraRenderObservable.add(() => skeleton._markAsDirty());
                return skeleton;
            }

            function MovingBox(): Mesh {
                const box = scene.getMeshByName("box") as Mesh;
                scene.onAfterCameraRenderObservable.add(() => (box.position.x += 0.01));
                return box;
            }

            function LODMesh(name: string): Mesh {
                const mesh = CreateBox(name, { size: 1 }, scene);
                mesh.addLODLevel(1000, null);
                mesh.onLODLevelSelection = Paint;
                return mesh;
            }

            const deferred = ["clear canvas", "draw canvas camera into canvas", "render background for texture camera", "clear output", "draw texture camera into output"];
            const painted = [
                "clear canvas",
                "draw canvas camera into canvas",
                "clear output",
                "paint into output",
                "render background for texture camera",
                "draw texture camera into output",
            ];

            it.each([
                {
                    lifecycle: "a moving node's world matrix observers cleared, then a drawing observer added",
                    act: () => {
                        const observable = MovingBox().onAfterWorldMatrixUpdateObservable;
                        observable.add(() => {});
                        observable.clear();
                        RenderFrame();
                        observable.add(Paint);
                    },
                    expected: painted,
                },
                {
                    lifecycle: "a dirty skeleton's before-compute observers cleared, then a drawing observer added",
                    act: () => {
                        const observable = DirtySkeleton().onBeforeComputeObservable;
                        observable.add(() => {});
                        observable.clear();
                        RenderFrame();
                        observable.add(Paint);
                    },
                    expected: painted,
                },
                {
                    lifecycle: "a skeleton disposed with a drawing observer",
                    act: () => {
                        const skeleton = DirtySkeleton();
                        skeleton.onBeforeComputeObservable.add(Paint);
                        scene.getMeshByName("box")!.skeleton = null;
                        skeleton.dispose();
                        expect(HeldByScene(skeleton.onBeforeComputeObservable)).toBe(false);
                        expect(skeleton.onBeforeComputeObservable.hasObservers()).toBe(false);
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a node disposed with a drawing observer",
                    act: () => {
                        const node = new TransformNode("node", scene);
                        node.onAfterWorldMatrixUpdateObservable.add(Paint);
                        node.dispose();
                        expect(HeldByScene(node.onAfterWorldMatrixUpdateObservable)).toBe(false);
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "meshes with an LOD level selection callback disposed under a custom LOD selector",
                    act: () => {
                        scene.customLODSelector = (mesh) => mesh;
                        const meshes = [LODMesh("lod 1"), LODMesh("lod 2")];
                        RenderFrame();
                        for (const mesh of meshes) {
                            mesh.dispose();
                        }
                        RenderFrame();
                        for (const mesh of meshes) {
                            expect(HeldByScene(mesh)).toBe(false);
                        }
                        scene.customLODSelector = null as any;
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a mesh with an LOD level selection callback whose last LOD level is removed",
                    act: () => {
                        const mesh = LODMesh("lod");
                        RenderFrame();
                        mesh.removeLODLevel(null);
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a mesh whose LOD level selection callback is unset",
                    act: () => {
                        const mesh = LODMesh("lod");
                        RenderFrame();
                        mesh.onLODLevelSelection = null as any;
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a mesh subclass that initialises the LOD level selection callback as a field",
                    act: () => {
                        class PaintingMesh extends MeshClass {
                            public override onLODLevelSelection = Paint;
                        }
                        const mesh = new PaintingMesh("lod", scene);
                        scene.getMeshByName("box")!.geometry!.applyToMesh(mesh);
                        mesh.addLODLevel(1000, null);
                    },
                    expected: painted,
                },
                {
                    lifecycle: "a mesh whose LOD level selection callback is an own property, as a JavaScript class field defines it",
                    act: () => {
                        const mesh = CreateBox("lod", { size: 1 }, scene);
                        mesh.addLODLevel(1000, null);
                        Object.defineProperty(mesh, "onLODLevelSelection", { value: Paint, writable: true, enumerable: true, configurable: true });
                    },
                    expected: painted,
                },
                {
                    lifecycle: "a mesh with an LOD level selection callback whose LOD levels are emptied through getLODLevels()",
                    act: () => {
                        const mesh = LODMesh("lod");
                        RenderFrame();
                        mesh.getLODLevels().length = 0;
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a mesh whose LOD level selection callback is set with no LOD level, then a level pushed through getLODLevels()",
                    act: () => {
                        const mesh = CreateBox("lod", { size: 1 }, scene);
                        mesh.onLODLevelSelection = Paint;
                        RenderFrame();
                        mesh.getLODLevels().push(new MeshLODLevel(1000, null));
                    },
                    expected: painted,
                },
                {
                    lifecycle: "a mesh with an LOD level selection callback that is not evaluated (the active meshes are frozen without it)",
                    act: () => {
                        const mesh = LODMesh("lod");
                        mesh.setEnabled(false);
                        RenderFrame();
                        scene.freezeActiveMeshes();
                        RenderFrame();
                        mesh.setEnabled(true);
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a node disposed, whose dispose callback adds a drawing observer",
                    act: () => {
                        const node = new TransformNode("node", scene);
                        node.onAfterWorldMatrixUpdateObservable.add(() => {});
                        node.onDisposeObservable.add(() => node.onAfterWorldMatrixUpdateObservable.add(Paint));
                        node.dispose();
                        expect(node.onAfterWorldMatrixUpdateObservable.hasObservers()).toBe(true);
                        expect(HeldByScene(node.onAfterWorldMatrixUpdateObservable)).toBe(false);
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a mesh disposed, whose dispose callback adds a drawing observer",
                    act: () => {
                        const mesh = CreateBox("disposed", { size: 1 }, scene);
                        mesh.onDisposeObservable.add(() => mesh.onAfterWorldMatrixUpdateObservable.add(Paint));
                        mesh.dispose();
                        expect(mesh.onAfterWorldMatrixUpdateObservable.hasObservers()).toBe(true);
                        expect(HeldByScene(mesh.onAfterWorldMatrixUpdateObservable)).toBe(false);
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a skeleton disposed, then a drawing observer added",
                    act: () => {
                        const skeleton = DirtySkeleton();
                        skeleton.onBeforeComputeObservable.add(() => {});
                        scene.getMeshByName("box")!.skeleton = null;
                        skeleton.dispose();
                        skeleton.onBeforeComputeObservable.add(Paint);
                        expect(HeldByScene(skeleton.onBeforeComputeObservable)).toBe(false);
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a moving node's only world matrix observer, which draws, moved to the top of the list",
                    act: () => {
                        const observable = MovingBox().onAfterWorldMatrixUpdateObservable;
                        observable.makeObserverTopPriority(observable.add(Paint));
                    },
                    expected: painted,
                },
                {
                    lifecycle: "a mesh with an LOD level selection callback removed from the scene, whose instance still renders",
                    act: () => {
                        const mesh = LODMesh("lod");
                        mesh.createInstance("instance");
                        RenderFrame();
                        scene.removeMesh(mesh);
                    },
                    expected: painted,
                },
                {
                    lifecycle: "a mesh with an LOD level selection callback removed from the scene and added again",
                    act: () => {
                        const mesh = LODMesh("lod");
                        RenderFrame();
                        scene.removeMesh(mesh);
                        RenderFrame();
                        scene.addMesh(mesh);
                    },
                    expected: painted,
                },
                {
                    lifecycle: "a node disposed after its world matrix observable, which has a drawing observer, was replaced",
                    act: () => {
                        const node = new TransformNode("node", scene);
                        const observable = node.onAfterWorldMatrixUpdateObservable;
                        observable.add(Paint);
                        node.onAfterWorldMatrixUpdateObservable = new Observable<TransformNode>();
                        node.dispose();
                        expect(HeldByScene(observable)).toBe(false);
                    },
                    expected: deferred,
                },
                {
                    lifecycle: "a skeleton disposed after its before-compute observable, which has a drawing observer, was replaced",
                    act: () => {
                        const skeleton = DirtySkeleton();
                        const observable = skeleton.onBeforeComputeObservable;
                        observable.add(Paint);
                        skeleton.onBeforeComputeObservable = new Observable<Skeleton>();
                        scene.getMeshByName("box")!.skeleton = null;
                        skeleton.dispose();
                        expect(HeldByScene(observable)).toBe(false);
                    },
                    expected: deferred,
                },
            ])("$lifecycle", ({ act, expected }) => {
                act();

                expect(RenderFrame()).toEqual(expected);
            });

            // The scene forgets an observable when its last observer is removed, whether or not the registered observables are checked
            // again: a callback or a state that keeps the clear first, checked before them, does not keep the nodes reachable
            it.each([
                { state: "a persistent LOD level selection callback", setup: () => void LODMesh("lod") },
                { state: "a custom LOD selector", setup: () => void (scene.customLODSelector = (mesh) => mesh) },
                { state: "a before-camera observer that may draw", setup: () => void scene.onBeforeCameraRenderObservable.add(() => {}) },
                { state: "render targets disabled", setup: () => void (scene.renderTargetsEnabled = false) },
                { state: "no frame rendered since", setup: null },
            ])("forgets the nodes whose observers were removed and that left the scene, with $state", async ({ setup }) => {
                setup?.();
                RenderFrame();
                const nodes = ObserverRemovals.map((remove, index) => {
                    const node = new TransformNode(`node ${index}`, scene);
                    remove(node.onAfterWorldMatrixUpdateObservable);
                    scene.removeTransformNode(node);
                    return node;
                });
                // the removals that were deferred are done
                await new Promise((resolve) => setTimeout(resolve, 0));
                if (setup) {
                    RenderFrame();
                }

                for (const node of nodes) {
                    expect(HeldByScene(node.onAfterWorldMatrixUpdateObservable)).toBe(false);
                }
            });
        });

        // A dirty skeleton's before-compute observers and the LOD callbacks run in the evaluation of the active meshes: with no render
        // target, the clear would come last.
        it.each([
            {
                callback: "a dirty skeleton's before-compute observer",
                add: (paint: () => void) => {
                    const skeleton = new Skeleton("skeleton", "skeleton", scene);
                    new Bone("bone", skeleton);
                    scene.getMeshByName("box")!.skeleton = skeleton;
                    scene.onAfterCameraRenderObservable.add(() => skeleton._markAsDirty());
                    skeleton.onBeforeComputeObservable.add(paint);
                },
            },
            {
                callback: "the scene's custom LOD selector",
                add: (paint: () => void) =>
                    (scene.customLODSelector = (mesh) => {
                        paint();
                        return mesh;
                    }),
            },
            {
                callback: "a mesh's LOD level selection callback",
                add: (paint: () => void) => {
                    const box = scene.getMeshByName("box") as Mesh;
                    box.addLODLevel(1000, null);
                    box.onLODLevelSelection = paint;
                },
            },
        ])("keeps $callback's drawing into the camera's target, with no render target", ({ add }) => {
            scene.activeCameras![1].customRenderTargets.length = 0;
            add(() => {
                if (scene.activeCamera!.outputRenderTarget === output) {
                    events.push(`paint into ${Bound()}`);
                }
            });

            expect(RenderFrame()).toEqual(["clear canvas", "draw canvas camera into canvas", "clear output", "paint into output", "draw texture camera into output"]);
        });

        it("clears the camera's target after its render targets past the particles' observers when particles are disabled", () => {
            scene.particlesEnabled = false;
            scene.onBeforeParticlesRenderingObservable.add(() => events.push(`paint into ${Bound()}`));
            scene.onAfterParticlesRenderingObservable.add(() => events.push(`paint into ${Bound()}`));

            expect(RenderFrame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "render background for texture camera",
                "clear output",
                "draw texture camera into output",
            ]);
        });

        // A cascaded shadow map computes its cascades from the matrices of its own camera, when it has one, whichever camera renders
        it.each([
            { observers: "known not to draw", registered: true, expected: ["render shadows for texture camera", "clear output", "draw texture camera into output"] },
            {
                observers: "that may draw",
                registered: false,
                expected: ["clear output", "paint into output", "render shadows for texture camera", "draw texture camera into output"],
            },
        ])("clears the camera's target before a cascaded shadow map whose own camera has view observers $observers", ({ registered, expected }) => {
            const textureCamera = scene.activeCameras![1];
            const shadowCamera = new FreeCamera("shadow camera", new Vector3(0, 0, -5), scene);
            // the scene's render targets render for the first camera: the texture camera renders the shadow map again
            textureCamera.customRenderTargets = [CascadedShadows(shadowCamera).getShadowMap()!];
            // the shadow camera moves: its matrices are computed again in each camera's render
            scene.onAfterCameraRenderObservable.add(() => (shadowCamera.position.x += 0.001));
            // an observer known not to draw does not
            const observer = shadowCamera.onViewMatrixChangedObservable.add(() => {
                if (!registered && scene.activeCamera === textureCamera) {
                    events.push(`paint into ${Bound()}`);
                }
            });
            if (registered) {
                scene._observersDrawingIntoCameraTarget.set(observer, () => false);
            }

            const frame = RenderFrame();
            expect(frame.slice(frame.indexOf("draw canvas camera into canvas") + 1)).toEqual(expected);
        });

        it("keeps an unbind observer's drawing into the canvas a second camera renders to", () => {
            // The first camera's target is cleared with the frame; a second one's in its own render.
            const second = new FreeCamera("second camera", new Vector3(0, 0, -5), scene);
            second.customRenderTargets.push(background);
            scene.activeCameras = [scene.activeCameras![0], second];
            background.onAfterUnbindObservable.add(() => events.push(`paint into ${Bound()}`));

            expect(RenderFrame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "clear canvas",
                "render background for second camera",
                "paint into canvas",
                "draw second camera into canvas",
            ]);
        });

        it("clears the target the caller bound, before the render targets, when the scene renders into it", () => {
            scene._useCurrentFrameBuffer = true;
            const frame = () => {
                engine.bindFramebuffer(other.renderTarget!);
                scene.render();
                engine.endFrame();
            };
            frame();
            events.length = 0;
            frame();

            expect(events.slice(events.indexOf("draw canvas camera into other") + 1, events.indexOf("render background for texture camera") + 1)).toEqual([
                "clear other",
                "render background for texture camera",
            ]);
        });

        it("clears the camera's target after its render targets past observers known not to draw into it", () => {
            const observer = scene.onBeforeCameraRenderObservable.add(() => events.push(`update a texture`));
            scene._observersDrawingIntoCameraTarget.set(observer, () => false);

            expect(RenderFrame()).toEqual([
                "clear canvas",
                "update a texture",
                "draw canvas camera into canvas",
                "update a texture",
                "render background for texture camera",
                "clear output",
                "draw texture camera into output",
            ]);
        });

        it("binds the camera's target again before the clear when a step left another target bound", () => {
            scene._cameraDrawRenderTargetStage.registerStep(0, scene as any, (camera: Camera) => {
                if (camera.outputRenderTarget === output) {
                    engine.bindFramebuffer(other.renderTarget!);
                }
                return false;
            });
            background.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.render();

            expect(RenderFrame()).toEqual(["clear canvas", "draw canvas camera into canvas", "clear output", "draw texture camera into output"]);
        });

        // A step that renders another camera, and gives the scene this camera back, leaves this camera's recorded clear alone, whether
        // the other camera's clear is issued at once or deferred too
        it.each([
            { other: "clears its target at once", deferred: false },
            { other: "defers its clear too", deferred: true },
        ])("clears the camera's target with its own clear after a step renders another camera that $other", ({ deferred }) => {
            const textureCamera = scene.activeCameras![1];
            const innerCamera = new FreeCamera("inner camera", new Vector3(0, 0, -5), scene);
            innerCamera.outputRenderTarget = Name(new RenderTargetTexture("inner", 32, scene), "inner");
            innerCamera.outputRenderTarget._usedOnlyAsCameraOutput = deferred;
            innerCamera.outputRenderTarget.clearColor = new Color4(0.5, 0, 0, 1);
            output.clearColor = new Color4(0.25, 0, 0, 1);
            vi.mocked(engine.clear).mockImplementation((color) => {
                const bound = Bound();
                if (bound === "output" || bound === "inner") {
                    events.push(`clear ${bound} with ${color?.r}`);
                }
            });
            scene._cameraDrawRenderTargetStage.registerStep(0, scene as any, (camera: Camera) => {
                if (camera === textureCamera) {
                    innerCamera.outputRenderTarget!._cleared = false;
                    scene._renderForCamera(innerCamera);
                    scene._activeCamera = textureCamera;
                }
                return camera === textureCamera;
            });

            for (let frame = 0; frame < 3; frame++) {
                expect(RenderFrame().filter((event) => event.startsWith("clear") || event.startsWith("draw"))).toEqual([
                    "draw canvas camera into canvas",
                    "clear inner with 0.5",
                    "draw inner camera into inner",
                    "clear output with 0.25",
                    "draw texture camera into output",
                ]);
                engine.endFrame();
            }
        });

        // A step that renders another camera sharing the outer camera's output subresource consumes the outer deferred clear
        // when it binds that attachment so the outer clear runs before the inner draw and does not erase it afterwards.
        it("consumes the outer deferred clear before a nested camera draws into the same output subresource", () => {
            const textureCamera = scene.activeCameras![1];
            const innerCamera = new FreeCamera("inner camera", new Vector3(0, 0, -5), scene);
            innerCamera.outputRenderTarget = output;
            output.clearColor = new Color4(0.25, 0, 0, 1);
            vi.mocked(engine.clear).mockImplementation((color) => {
                if (Bound() === "output") {
                    events.push(`clear output with ${color?.r}`);
                }
            });
            scene._cameraDrawRenderTargetStage.registerStep(0, scene as any, (camera: Camera) => {
                if (camera === textureCamera) {
                    const prevAutoClear = scene.autoClear;
                    scene.autoClear = false;
                    try {
                        scene._renderForCamera(innerCamera);
                    } finally {
                        scene.autoClear = prevAutoClear;
                        scene._activeCamera = textureCamera;
                    }
                }
                return camera === textureCamera;
            });

            for (let frame = 0; frame < 3; frame++) {
                expect(RenderFrame().filter((event) => event.startsWith("clear") || event.startsWith("draw"))).toEqual([
                    "draw canvas camera into canvas",
                    "clear output with 0.25",
                    "draw inner camera into output",
                    "draw texture camera into output",
                ]);
                engine.endFrame();
            }
        });

        // A nested _renderForCamera from a second scene sharing the same engine and output (with autoClear = false) chains onto
        // the outer scene's _onFramebufferBound listener during its recording bind, so the outer deferred clear runs before the
        // inner scene draws and does not overwrite it afterwards.
        it("consumes the outer scene's deferred clear before a nested camera from another scene draws into the same output", () => {
            const textureCamera = scene.activeCameras![1];
            const innerScene = new Scene(engine);
            innerScene.autoClear = false;
            const innerCamera = new FreeCamera("inner scene camera", new Vector3(0, 0, -5), innerScene);
            innerCamera.outputRenderTarget = output;
            const innerBox = CreateBox("inner box", { size: 1 }, innerScene);
            innerBox.material = new StandardMaterial("inner mat", innerScene);
            innerBox.onBeforeDrawObservable.add(() => {
                events.push(`draw ${innerScene.activeCamera?.name} into ${Bound()}`);
            });
            output.clearColor = new Color4(0.25, 0, 0, 1);
            vi.mocked(engine.clear).mockImplementation((color) => {
                if (Bound() === "output") {
                    events.push(`clear output with ${color?.r}`);
                }
            });
            scene._cameraDrawRenderTargetStage.registerStep(0, scene as any, (camera: Camera) => {
                if (camera === textureCamera) {
                    innerScene._renderForCamera(innerCamera);
                }
                return camera === textureCamera;
            });

            try {
                for (let frame = 0; frame < 3; frame++) {
                    expect(RenderFrame().filter((event) => event.startsWith("clear") || event.startsWith("draw"))).toEqual([
                        "draw canvas camera into canvas",
                        "clear output with 0.25",
                        "draw inner scene camera into output",
                        "draw texture camera into output",
                    ]);
                    engine.endFrame();
                }
            } finally {
                innerScene.dispose();
            }
        });

        // Sibling RenderTargetWrappers wrapping the same underlying GPU texture (such as WebGPU XR per-eye wrappers over one
        // projection-layer texture array) consume the deferred clear when bound to the same layer/lod, but leave it deferred when
        // bound to a different layer.
        it("consumes the deferred clear when a sibling wrapper over the same underlying texture binds the same layer", () => {
            const textureCamera = scene.activeCameras![1];
            const sharedColorResource = { id: "xr-color-array" };
            const sharedDepthResource = { id: "xr-depth-array" };
            output.renderTarget!.texture!._hardwareTexture = { underlyingResource: sharedColorResource } as any;
            const sharedDepthA = new RenderTargetTexture("depthA", 16, scene).renderTarget!.texture!;
            sharedDepthA._hardwareTexture = { underlyingResource: sharedDepthResource } as any;
            output.renderTarget!.setDepthStencilTexture(sharedDepthA, false);

            const sibling = Name(new RenderTargetTexture("sibling", 32, scene), "sibling");
            sibling.renderTarget!.texture!._hardwareTexture = { underlyingResource: sharedColorResource } as any;
            const sharedDepthB = new RenderTargetTexture("depthB", 16, scene).renderTarget!.texture!;
            sharedDepthB._hardwareTexture = { underlyingResource: sharedDepthResource } as any;
            sibling.renderTarget!.setDepthStencilTexture(sharedDepthB, false);

            let bindSiblingLayer = 1;
            const obs = background.onBeforeRenderObservable.add(() => {
                if (scene.activeCamera === textureCamera) {
                    const passTarget = engine._currentRenderTarget!;
                    (engine as AbstractEngine).bindFramebuffer(sibling.renderTarget!, 0, undefined, undefined, undefined, 0, bindSiblingLayer);
                    events.push(`paint into ${Bound()} layer ${bindSiblingLayer}`);
                    (engine as AbstractEngine).bindFramebuffer(passTarget, 0, undefined, undefined, undefined, 0, 0);
                }
            });
            NotDrawing(obs);

            // Binding the sibling wrapper to a different layer (1) leaves layer 0's clear deferred until after render targets.
            expect(
                RenderFrame()
                    .filter((event) => !event.startsWith("clear background") && !event.startsWith("clear depth"))
                    .slice(2)
            ).toEqual(["render background for texture camera", "paint into sibling layer 1", "clear output", "draw texture camera into output"]);
            engine.endFrame();

            // Binding the sibling wrapper to the same layer (0) consumes the deferred clear before the sibling paints into it.
            bindSiblingLayer = 0;
            expect(
                RenderFrame()
                    .filter((event) => !event.startsWith("clear background") && !event.startsWith("clear depth"))
                    .slice(2)
            ).toEqual(["render background for texture camera", "clear sibling", "paint into sibling layer 0", "draw texture camera into output"]);
            engine.endFrame();
        });

        // On WebGL, two framebuffers can share a color texture while owning separate generated depth renderbuffers
        // (_depthStencilTexture === null and _generateDepthBuffer === true on both). Binding the sibling must only
        // consume the shared color clear without clearing the sibling's depth or skipping the camera's own depth clear,
        // whereas two wrappers sharing the same backend _depthStencilBuffer consume both color and depth.
        it("keeps separate generated depth buffers independent when sibling wrappers share a color texture", () => {
            const textureCamera = scene.activeCameras![1];
            const sharedColorResource = { id: "webgl-shared-color" };
            const outputWrapper = output.renderTarget!;
            outputWrapper.texture!._hardwareTexture = { underlyingResource: sharedColorResource } as any;
            outputWrapper._depthStencilTexture = null;
            outputWrapper._generateDepthBuffer = true;
            outputWrapper._generateStencilBuffer = false;
            (outputWrapper as any)._depthStencilBuffer = { id: "depth-rb-output" };

            const sibling = Name(new RenderTargetTexture("sibling", 32, scene), "sibling");
            const siblingWrapper = sibling.renderTarget!;
            siblingWrapper.texture!._hardwareTexture = { underlyingResource: sharedColorResource } as any;
            siblingWrapper._depthStencilTexture = null;
            siblingWrapper._generateDepthBuffer = true;
            siblingWrapper._generateStencilBuffer = false;
            (siblingWrapper as any)._depthStencilBuffer = { id: "depth-rb-sibling" };

            vi.mocked(engine.clear).mockImplementation((_color, backBuffer, depth, stencil) => {
                const name = Bound();
                if (name === "output" || name === "sibling") {
                    events.push(`clear ${name} (${backBuffer ? "C" : "-"}${depth ? "D" : "-"}${stencil ? "S" : "-"})`);
                }
            });

            const obs = background.onBeforeRenderObservable.add(() => {
                if (scene.activeCamera === textureCamera) {
                    const passTarget = engine._currentRenderTarget!;
                    (engine as AbstractEngine).bindFramebuffer(siblingWrapper, 0, undefined, undefined, undefined, 0, 0);
                    events.push(`paint into ${Bound()}`);
                    (engine as AbstractEngine).bindFramebuffer(passTarget, 0, undefined, undefined, undefined, 0, 0);
                }
            });
            NotDrawing(obs);

            // Distinct generated depth renderbuffers: sibling clears color only (preserving sibling depth),
            // and the camera's own output later clears depth/stencil only (preserving sibling's color paint).
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "clear sibling (C--)", "paint into sibling", "clear output (-DS)", "draw texture camera into output"]);
            engine.endFrame();

            // Unconfirmed generated depth buffers (no backend _depthStencilBuffer handle): also kept independent.
            delete (outputWrapper as any)._depthStencilBuffer;
            delete (siblingWrapper as any)._depthStencilBuffer;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "clear sibling (C--)", "paint into sibling", "clear output (-DS)", "draw texture camera into output"]);
            engine.endFrame();

            // Backend-confirmed shared depth renderbuffer (WebGL shareDepth): sibling consumes the full clear.
            const sharedDepthRb = { id: "depth-rb-shared" };
            (outputWrapper as any)._depthStencilBuffer = sharedDepthRb;
            (siblingWrapper as any)._depthStencilBuffer = sharedDepthRb;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "clear sibling (CDS)", "paint into sibling", "draw texture camera into output"]);
            engine.endFrame();

            // Single-sample WebGL: if the sibling replaces its depth via setDepthStencilTexture while leaving the stale
            // shared _depthStencilBuffer pointer behind from an earlier shareDepth, bindFramebuffer binds _depthStencilTexture
            // instead of _depthStencilBuffer — so the sibling must NOT consume the camera's depth/stencil clear.
            const siblingDepthTex = new InternalTexture(engine, InternalTextureSource.DepthStencil);
            siblingDepthTex._hardwareTexture = { underlyingResource: { id: "sibling-depth-tex" } } as any;
            (siblingWrapper as any)._depthStencilTexture = siblingDepthTex;
            (siblingWrapper as any)._depthStencilTextureWithStencil = true;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "clear sibling (C--)", "paint into sibling", "clear output (-DS)", "draw texture camera into output"]);
            (siblingWrapper as any)._depthStencilTexture = null;
            (siblingWrapper as any)._depthStencilTextureWithStencil = false;
            siblingDepthTex.dispose();
            engine.endFrame();

            // Read-only depth on a shared-depth sibling (WebGPU depthReadOnly) must not consume the camera's depth clear.
            siblingWrapper.depthReadOnly = true;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "clear sibling (C-S)", "paint into sibling", "clear output (-D-)", "draw texture camera into output"]);
            siblingWrapper.depthReadOnly = false;
            engine.endFrame();

            // Shared resolve texture + equal sample count (> 1) with distinct WebGL multisample color renderbuffers must not consume
            // the camera's color clear on the sibling (nor clear the sibling's multisample color).
            (outputWrapper as any)._samples = 4;
            (siblingWrapper as any)._samples = 4;
            (outputWrapper as any)._MSAAFramebuffer = { id: "msaa-fb-output" };
            (siblingWrapper as any)._MSAAFramebuffer = { id: "msaa-fb-sibling" };
            delete (outputWrapper as any)._depthStencilBuffer;
            delete (siblingWrapper as any)._depthStencilBuffer;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "paint into sibling", "clear output (CDS)", "draw texture camera into output"]);
            engine.endFrame();

            // Distinct WebGL _MSAAFramebuffers that share an auto-managed MSAA color + depth renderbuffer DO share attachments.
            const sharedGlColorRb = { id: "gl-msaa-color-rb" };
            const sharedGlDepthRb = { id: "gl-msaa-depth-rb" };
            const origColorHw = outputWrapper.texture!._hardwareTexture;
            const origSiblingColorHw = siblingWrapper.texture!._hardwareTexture;
            const sharedGlColorHw = {
                underlyingResource: { id: "gl-resolve-color" },
                getMSAARenderBuffer: () => sharedGlColorRb,
            } as any;
            outputWrapper.texture!._autoMSAAManagement = true;
            outputWrapper.texture!._hardwareTexture = sharedGlColorHw;
            siblingWrapper.texture!._autoMSAAManagement = true;
            siblingWrapper.texture!._hardwareTexture = sharedGlColorHw;
            const sharedGlDepthTex = new InternalTexture(engine, InternalTextureSource.DepthStencil);
            sharedGlDepthTex._autoMSAAManagement = true;
            sharedGlDepthTex._hardwareTexture = {
                underlyingResource: { id: "gl-resolve-depth" },
                getMSAARenderBuffer: () => sharedGlDepthRb,
            } as any;
            (outputWrapper as any)._depthStencilTexture = sharedGlDepthTex;
            (outputWrapper as any)._depthStencilTextureWithStencil = true;
            (siblingWrapper as any)._depthStencilTexture = sharedGlDepthTex;
            (siblingWrapper as any)._depthStencilTextureWithStencil = true;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "clear sibling (CDS)", "paint into sibling", "draw texture camera into output"]);
            engine.endFrame();

            // Rebuilding sibling's MSAA framebuffer via updateRenderTargetTextureSampleCount (4 -> 1 -> 4) creates a new
            // _depthStencilBuffer attached to _MSAAFramebuffer without changing _depthStencilTexture: verify both that
            // WebGLRenderTargetWrapper + updateRenderTargetTextureSampleCount updates _msaaDepthStencilBuffer and that the
            // matcher keeps DS pending for output while still clearing shared color (C) on sibling.
            const mockGl: any = {
                FRAMEBUFFER: 1,
                RENDERBUFFER: 2,
                COLOR_ATTACHMENT0: 3,
                DEPTH_ATTACHMENT: 4,
                DEPTH_STENCIL_ATTACHMENT: 5,
                createFramebuffer: () => ({ id: "gl-fb-" + Math.random() }),
                deleteFramebuffer: () => {},
                deleteRenderbuffer: () => {},
                framebufferRenderbuffer: () => {},
                renderbufferStorageMultisample: () => {},
            };
            const mockGlEngine: any = {
                webGLVersion: 2,
                _gl: mockGl,
                _currentFramebuffer: null,
                _bindUnboundFramebuffer: () => {},
                getCaps: () => ({ maxMSAASamples: 4 }),
                _getRGBABufferInternalSizedFormat: () => 0,
                _createRenderBuffer: () => ({ id: "gl-color-rb-" + Math.random() }),
                _setupFramebufferDepthAttachments: () => ({ id: "gl-rebuilt-depth-rb" }),
            };
            const realGlWrapperA = new WebGLRenderTargetWrapper(false, false, { width: 32, height: 32 }, mockGlEngine, mockGl);
            const realGlWrapperB = new WebGLRenderTargetWrapper(false, false, { width: 32, height: 32 }, mockGlEngine, mockGl);
            realGlWrapperA._samples = 4;
            realGlWrapperB._samples = 4;
            realGlWrapperA._MSAAFramebuffer = { id: "real-msaa-a" } as any;
            realGlWrapperB._MSAAFramebuffer = { id: "real-msaa-b" } as any;
            realGlWrapperA._generateDepthBuffer = true;
            realGlWrapperA._generateStencilBuffer = true;
            realGlWrapperB._generateDepthBuffer = true;
            realGlWrapperB._generateStencilBuffer = true;
            const realColorTexB = new InternalTexture(engine, InternalTextureSource.RenderTarget);
            realColorTexB._hardwareTexture = { releaseMSAARenderBuffers: () => {}, addMSAARenderBuffer: () => {} } as any;
            realGlWrapperB.setTextures(realColorTexB);
            sharedGlDepthTex.format = Constants.TEXTUREFORMAT_DEPTH24_STENCIL8;
            realGlWrapperA.setDepthStencilTexture(sharedGlDepthTex, false);
            realGlWrapperB.setDepthStencilTexture(sharedGlDepthTex, false);
            expect(realGlWrapperA._msaaDepthStencilBuffer).toBe(sharedGlDepthRb);
            expect(realGlWrapperB._msaaDepthStencilBuffer).toBe(sharedGlDepthRb);
            expect((Scene as any)._SharesDepthStencilAttachment(realGlWrapperA, realGlWrapperB)).toBe(true);

            // Change B's sample count 4 -> 1 -> 4: _depthStencilTexture stays sharedGlDepthTex, but _msaaDepthStencilBuffer is now the new renderbuffer.
            ThinEngine.prototype.updateRenderTargetTextureSampleCount.call(mockGlEngine, realGlWrapperB, 1);
            ThinEngine.prototype.updateRenderTargetTextureSampleCount.call(mockGlEngine, realGlWrapperB, 4);
            expect(realGlWrapperB._depthStencilTexture).toBe(sharedGlDepthTex);
            expect(realGlWrapperB._msaaDepthStencilBuffer).not.toBe(sharedGlDepthRb);
            expect(realGlWrapperB._msaaDepthStencilBuffer).toBe(realGlWrapperB._depthStencilBuffer);
            expect((Scene as any)._SharesDepthStencilAttachment(realGlWrapperA, realGlWrapperB)).toBe(false);

            (outputWrapper as any)._msaaDepthStencilBuffer = sharedGlDepthRb;
            (outputWrapper as any)._msaaDepthStencilHasStencil = true;
            (siblingWrapper as any)._depthStencilBuffer = realGlWrapperB._depthStencilBuffer;
            (siblingWrapper as any)._msaaDepthStencilBuffer = realGlWrapperB._msaaDepthStencilBuffer;
            (siblingWrapper as any)._msaaDepthStencilHasStencil = true;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "clear sibling (C--)", "paint into sibling", "clear output (-DS)", "draw texture camera into output"]);
            engine.endFrame();
            delete (outputWrapper as any)._msaaDepthStencilBuffer;
            delete (outputWrapper as any)._msaaDepthStencilHasStencil;
            delete (siblingWrapper as any)._depthStencilBuffer;
            delete (siblingWrapper as any)._msaaDepthStencilBuffer;
            delete (siblingWrapper as any)._msaaDepthStencilHasStencil;

            // WebGPU MSAA (samples > 1, no _MSAAFramebuffer): two wrappers sharing the same WebGPUHardwareTexture
            // for color and depth bind the same MSAA GPUTexture per layer/index and DO consume the camera's clear.
            delete (outputWrapper as any)._MSAAFramebuffer;
            delete (siblingWrapper as any)._MSAAFramebuffer;
            const webgpuColorMsaaTex = { id: "webgpu-msaa-color" };
            const webgpuDepthMsaaTex = { id: "webgpu-msaa-depth" };
            const sharedWebGpuColorHw = {
                underlyingResource: { id: "webgpu-resolve-color" },
                getMSAATexture: () => webgpuColorMsaaTex,
                _getExistingMSAATexture: (idx = 0) => (idx === 0 ? webgpuColorMsaaTex : null),
            };
            const sharedWebGpuDepthHw = {
                underlyingResource: { id: "webgpu-resolve-depth" },
                getMSAATexture: () => webgpuDepthMsaaTex,
                _getExistingMSAATexture: (idx = 0) => (idx === 0 ? webgpuDepthMsaaTex : null),
            };
            outputWrapper.texture!._autoMSAAManagement = false;
            outputWrapper.texture!._hardwareTexture = sharedWebGpuColorHw as any;
            siblingWrapper.texture!._autoMSAAManagement = false;
            siblingWrapper.texture!._hardwareTexture = sharedWebGpuColorHw as any;
            sharedGlDepthTex._autoMSAAManagement = false;
            sharedGlDepthTex._hardwareTexture = sharedWebGpuDepthHw as any;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "clear sibling (CDS)", "paint into sibling", "draw texture camera into output"]);
            engine.endFrame();

            // WebGPU MSAA with distinct WebGPUHardwareTexture wrappers (and distinct MSAA textures) sharing only
            // the resolve underlyingResource must NOT consume each other's MSAA clears.
            const siblingSeparateColorTex = new InternalTexture(engine, InternalTextureSource.RenderTarget);
            siblingSeparateColorTex._hardwareTexture = {
                underlyingResource: sharedWebGpuColorHw.underlyingResource,
                getMSAATexture: () => ({ id: "webgpu-msaa-color-other" }),
                _getExistingMSAATexture: () => ({ id: "webgpu-msaa-color-other" }),
            } as any;
            const siblingSeparateDepthTex = new InternalTexture(engine, InternalTextureSource.DepthStencil);
            siblingSeparateDepthTex._hardwareTexture = {
                underlyingResource: sharedWebGpuDepthHw.underlyingResource,
                getMSAATexture: () => ({ id: "webgpu-msaa-depth-other" }),
                _getExistingMSAATexture: () => ({ id: "webgpu-msaa-depth-other" }),
            } as any;
            const origSiblingColorTex = siblingWrapper.textures![0];
            siblingWrapper.textures![0] = siblingSeparateColorTex;
            (siblingWrapper as any)._depthStencilTexture = siblingSeparateDepthTex;
            expect(
                RenderFrame().filter(
                    (event) => event.startsWith("clear output") || event.startsWith("clear sibling") || event.startsWith("paint") || event.includes("texture camera")
                )
            ).toEqual(["render background for texture camera", "paint into sibling", "clear output (CDS)", "draw texture camera into output"]);
            siblingWrapper.textures![0] = origSiblingColorTex;
            outputWrapper.texture!._hardwareTexture = origColorHw;
            siblingWrapper.texture!._hardwareTexture = origSiblingColorHw;
            (outputWrapper as any)._depthStencilTexture = null;
            (siblingWrapper as any)._depthStencilTexture = null;
            sharedGlDepthTex.dispose();
            siblingSeparateColorTex.dispose();
            siblingSeparateDepthTex.dispose();
            engine.endFrame();
        });

        // When a gather-stage step renders a nested camera into the current framebuffer (consuming the outer clear) and
        // then leaves a different framebuffer bound with no later render target or draw-render-target step, the outer
        // camera must still restore its own output framebuffer without clearing it a second time.
        it("restores the outer camera framebuffer without replaying a clear already consumed by a nested camera in the gather stage", () => {
            const textureCamera = scene.activeCameras![1];
            textureCamera.customRenderTargets = [];
            const innerCamera = new FreeCamera("gather inner camera", new Vector3(0, 0, -5), scene);
            const strayTarget = Name(new RenderTargetTexture("strayTarget", 32, scene), "strayTarget");
            output.clearColor = new Color4(0.5, 0, 0, 1);
            vi.mocked(engine.clear).mockImplementation((color) => {
                if (Bound() === "output") {
                    events.push(`clear output with ${color?.r}`);
                }
            });
            scene._gatherActiveCameraRenderTargetsStage.registerStep(0, scene as any, () => {
                if (scene.activeCamera === textureCamera) {
                    const prevAutoClear = scene.autoClear;
                    scene.autoClear = false;
                    try {
                        // Reuse the currently bound camera output framebuffer (bindFrameBuffer = false)
                        scene._renderForCamera(innerCamera, undefined, false);
                        // Leave a different framebuffer bound before returning with no later RTTs or draw-stage steps
                        (engine as AbstractEngine).bindFramebuffer(strayTarget.renderTarget!, 0, undefined, undefined, undefined, 0, 0);
                    } finally {
                        scene.autoClear = prevAutoClear;
                        scene._activeCamera = textureCamera;
                    }
                }
            });

            expect(scene._cameraDrawRenderTargetStage.length).toBe(0);
            for (let frame = 0; frame < 3; frame++) {
                expect(RenderFrame().filter((event) => event.startsWith("clear") || event.startsWith("draw"))).toEqual([
                    "draw canvas camera into canvas",
                    "clear output with 0.5",
                    "draw gather inner camera into output",
                    "draw texture camera into output",
                ]);
                engine.endFrame();
            }
            strayTarget.dispose();
        });

        // When a gather-stage nested render consumes the outer deferred clear and leaves the same wrapper bound on a
        // different LOD level, the outer camera still remembers its recorded subresource and rebinds LOD 0 before drawing.
        it("restores the outer camera's recorded subresource when a nested render consumes its clear and changes the bound LOD on the same wrapper", () => {
            const textureCamera = scene.activeCameras![1];
            textureCamera.customRenderTargets = [];
            const innerCamera = new FreeCamera("gather lod inner camera", new Vector3(0, 0, -5), scene);
            const observedDrawLods: number[] = [];
            scene.onBeforeDrawPhaseObservable.add(() => {
                if (scene.activeCamera === textureCamera) {
                    observedDrawLods.push(engine._currentRenderTargetLodLevel);
                }
            });
            scene._gatherActiveCameraRenderTargetsStage.registerStep(0, scene as any, () => {
                if (scene.activeCamera === textureCamera) {
                    const prevAutoClear = scene.autoClear;
                    scene.autoClear = false;
                    try {
                        scene._renderForCamera(innerCamera, undefined, false);
                        // Leave the same output wrapper bound at a different LOD level with no later RTTs
                        (engine as AbstractEngine).bindFramebuffer(output.renderTarget!, 0, undefined, undefined, undefined, 1, 0);
                    } finally {
                        scene.autoClear = prevAutoClear;
                        scene._activeCamera = textureCamera;
                    }
                }
            });

            for (let frame = 0; frame < 2; frame++) {
                observedDrawLods.length = 0;
                const frameEvents = RenderFrame().filter((event) => event.startsWith("clear output") || event.startsWith("draw"));
                expect(frameEvents).toEqual(["draw canvas camera into canvas", "clear output", "draw gather lod inner camera into output", "draw texture camera into output"]);
                expect(observedDrawLods).toEqual([0, 0]);
                engine.endFrame();
            }
        });

        // When a gather-stage step renders two nested cameras on the same scene (the first consumes the outer clear, and the
        // second renders into a different output target or leaves the same wrapper on a different LOD with no later RTTs),
        // the outer invocation preserves its consumed flag and recorded subresource so the outer camera still clears once and
        // draws into its own output subresource.
        it("preserves the outer consumed-clear flag and recorded subresource across two nested camera renders in the gather stage", () => {
            const textureCamera = scene.activeCameras![1];
            textureCamera.customRenderTargets = [];
            const firstNested = new FreeCamera("gather nested 1", new Vector3(0, 0, -5), scene);
            const secondNested = new FreeCamera("gather nested 2", new Vector3(0, 0, -5), scene);
            const secondTarget = Name(new RenderTargetTexture("secondNestedTarget", 32, scene), "secondNestedTarget");
            secondNested.outputRenderTarget = secondTarget;
            output.clearColor = new Color4(0.5, 0, 0, 1);
            vi.mocked(engine.clear).mockImplementation((color) => {
                if (Bound() === "output") {
                    events.push(`clear output with ${color?.r}`);
                }
            });
            const observedDrawLods: number[] = [];
            scene.onBeforeDrawPhaseObservable.add(() => {
                if (scene.activeCamera === textureCamera) {
                    observedDrawLods.push(engine._currentRenderTargetLodLevel);
                }
            });
            let changeLodAfterSecond = false;
            scene._gatherActiveCameraRenderTargetsStage.registerStep(0, scene as any, () => {
                if (scene.activeCamera === textureCamera) {
                    const prevAutoClear = scene.autoClear;
                    scene.autoClear = false;
                    try {
                        // First nested render reuses and consumes the outer camera's deferred clear
                        scene._renderForCamera(firstNested, undefined, false);
                        // Second nested render runs after _clearDeferred is already false and leaves secondTarget bound
                        scene._renderForCamera(secondNested, undefined, true);
                        if (changeLodAfterSecond) {
                            (engine as AbstractEngine).bindFramebuffer(output.renderTarget!, 0, undefined, undefined, undefined, 1, 0);
                        }
                    } finally {
                        scene.autoClear = prevAutoClear;
                        scene._activeCamera = textureCamera;
                    }
                }
            });

            expect(scene._cameraDrawRenderTargetStage.length).toBe(0);
            for (const changeLod of [false, true]) {
                changeLodAfterSecond = changeLod;
                observedDrawLods.length = 0;
                const frameEvents = RenderFrame().filter((event) => event.startsWith("clear") || event.startsWith("draw"));
                expect(frameEvents).toEqual([
                    "draw canvas camera into canvas",
                    "clear output with 0.5",
                    "draw gather nested 1 into output",
                    "draw gather nested 2 into secondNestedTarget",
                    "draw texture camera into output",
                ]);
                expect(observedDrawLods).toEqual([0, 0]);
                engine.endFrame();
            }
            secondTarget.dispose();
        });

        // When an eligible eye camera records a deferred clear, an active-mesh LOD callback replays that clear and then
        // renders an effect into a scratch RTT leaving the default framebuffer bound with no scheduled RTTs or post-processes,
        // the eye camera must still rebind its eye target (without clearing a second time) and draw into it rather than canvas.
        it("rebinds an eligible eye target when an LOD callback replays its deferred clear and leaves the default framebuffer bound with no scheduled RTT", () => {
            const textureCamera = scene.activeCameras![1];
            textureCamera.customRenderTargets = [];
            const scratch = Name(new RenderTargetTexture("lodScratch", 32, scene), "lodScratch");
            output.clearColor = new Color4(0.25, 0, 0, 1);
            vi.mocked(engine.clear).mockImplementation((color) => {
                if (Bound() === "output") {
                    events.push(`clear output with ${color?.r}`);
                }
            });

            const lodMesh = CreateBox("lodBox", { size: 1 }, scene);
            const farLod = CreateBox("lodBoxFar", { size: 1 }, scene);
            lodMesh.addLODLevel(100, farLod);
            lodMesh.onLODLevelSelection = () => {
                if (scene.activeCamera === textureCamera) {
                    // Render an effect into a scratch RTT and unbind it, leaving the default framebuffer bound.
                    engine.bindFramebuffer(scratch.renderTarget!);
                    engine.unBindFramebuffer(scratch.renderTarget!);
                }
            };

            expect(scene._cameraDrawRenderTargetStage.length).toBe(0);
            for (let frame = 0; frame < 2; frame++) {
                const frameEvents = RenderFrame().filter((event) => event.startsWith("clear") || event.startsWith("draw"));
                expect(frameEvents).toEqual(["draw canvas camera into canvas", "clear output with 0.25", "draw texture camera into output"]);
                engine.endFrame();
            }
            lodMesh.dispose();
            farLod.dispose();
            scratch.dispose();
        });

        // On the eager-clear path (no clear was deferred and no render target ran), a scratch target left bound by
        // onBeforeCameraRenderObservable stays bound into onAfterRenderTargetsRenderObservable so a second observer can restore it.
        it("preserves a scratch framebuffer bound in onBeforeCameraRenderObservable into onAfterRenderTargetsRenderObservable on the eager-clear path", () => {
            const textureCamera = scene.activeCameras![1];
            textureCamera.customRenderTargets = [];
            const scratch = Name(new RenderTargetTexture("scratch", 32, scene), "scratch");
            const seenInAfterRenderTargets: string[] = [];
            // Deliberately not registered as NotDrawing so the camera takes the eager-clear path (deferClear = false).
            scene.onBeforeCameraRenderObservable.add((camera) => {
                if (camera === textureCamera) {
                    engine.bindFramebuffer(scratch.renderTarget!);
                }
            });
            scene.onAfterRenderTargetsRenderObservable.add(() => {
                if (scene.activeCamera === textureCamera) {
                    seenInAfterRenderTargets.push(Bound());
                    engine.bindFramebuffer(output.renderTarget!);
                }
            });

            for (let frame = 0; frame < 2; frame++) {
                seenInAfterRenderTargets.length = 0;
                const frameEvents = RenderFrame().filter((event) => event.startsWith("clear output") || event.includes("texture camera"));
                expect(seenInAfterRenderTargets).toEqual(["scratch", "scratch"]);
                expect(frameEvents).toEqual(["clear output", "draw texture camera into output"]);
                engine.endFrame();
            }
            scratch.dispose();
        });

        // A particle system's stop observers and animation end callback run in the evaluation of the active meshes, when the system
        // stops or has no particle left: the camera's target is cleared before them, in that frame only
        it.each([
            {
                callback: "stop observers",
                arrange: (particles: ParticleSystem, paint: () => void) => {
                    particles.targetStopDuration = Number.EPSILON;
                    particles.onStoppedObservable.add(paint);
                },
            },
            {
                callback: "animation end callback",
                arrange: (particles: ParticleSystem, paint: () => void) => {
                    particles.onAnimationEnd = paint;
                    particles.stop();
                },
            },
        ])("clears the camera's target before a particle system's $callback", ({ arrange }) => {
            // the particles animate in the texture camera's render
            const textureCamera = scene.activeCameras![1];
            NotDrawing(scene.onBeforeCameraRenderObservable.add((camera) => (scene.particlesEnabled = camera === textureCamera)));
            const particles = new ParticleSystem("particles", 8, scene);
            particles.emitter = Vector3.Zero();
            // NullEngine compiles no effect for it
            vi.spyOn(particles, "isReady").mockReturnValue(true);
            const Frame = () => {
                events.length = 0;
                scene.render();
                engine.endFrame();
                return events.slice();
            };
            Frame();
            particles.start();
            arrange(particles, () => events.push(`paint into ${Bound()}`));

            expect(Frame()).toEqual([
                "clear canvas",
                "draw canvas camera into canvas",
                "clear output",
                "paint into output",
                "render background for texture camera",
                "draw texture camera into output",
            ]);
            expect(Frame()).toEqual(["clear canvas", "draw canvas camera into canvas", "render background for texture camera", "clear output", "draw texture camera into output"]);
        });

        // A camera that renders one layer of its target: a bind of another layer (by a step here) is not told from a bind of the
        // camera's layer, so the target is cleared before the render targets, as on master
        it("clears a target with layers before the render targets", () => {
            const layered = Name(new RenderTargetTexture("layered", { width: 32, height: 32, layers: 2 }, scene), "layered");
            layered._usedOnlyAsCameraOutput = true;
            scene.activeCameras![1].outputRenderTarget = layered;
            scene._cameraDrawRenderTargetStage.registerStep(0, scene as any, (camera: Camera) => {
                if (camera.outputRenderTarget === layered) {
                    layered._bindFrameBuffer(0, 1);
                }
                return false;
            });
            background.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.render();

            // the camera draws into the layer the step left bound, as on master
            expect(RenderFrame()).toEqual(["clear canvas", "draw canvas camera into canvas", "clear layered layer 0", "draw texture camera into layered layer 1"]);
        });

        // A clear between two render targets binds the camera's target for the clear only, and changes no transform: the hook of the
        // later render target reads the transform it read when the target was cleared before the render targets.
        describe.each([
            { first: "a plain render target", ownCamera: false, changesAspectRatio: false },
            { first: "a render target with its own camera", ownCamera: true, changesAspectRatio: false },
            { first: "a render target that changes the aspect ratio", ownCamera: false, changesAspectRatio: true },
            { first: "a render target with its own camera that changes the aspect ratio", ownCamera: true, changesAspectRatio: true },
            { first: "a shadow map", ownCamera: false, changesAspectRatio: false, shadows: true },
            // the clear computes the camera's new pose: the hook reads the view and the eye position of the pose it rendered from
            { first: "a render target that moves the camera", ownCamera: false, changesAspectRatio: false, movesCamera: true },
            // the hook sets an equal view again (a copy of the scene's view) before it reads the eye position
            { first: "a render target that moves the camera, for a hook that sets the view again", ownCamera: false, changesAspectRatio: false, movesCamera: true, setsView: true },
        ])("after $first, with a square output on a widescreen canvas", ({ ownCamera, changesAspectRatio, shadows, movesCamera, setsView }) => {
            it.each([
                { hook: "a bind observer", add: (next: RenderTargetTexture, read: () => void) => next.onBeforeBindObservable.add(read) },
                { hook: "an init observer of its object renderer", add: (next: RenderTargetTexture, read: () => void) => next._renderer.onInitRenderingObservable.add(read) },
                {
                    hook: "a view matrix observer of its own camera",
                    add: (next: RenderTargetTexture, read: () => void) => {
                        next.activeCamera = new FreeCamera("next camera", new Vector3(0, 0, -5), scene);
                        scene.onBeforeRenderObservable.add(() => (next.activeCamera!.position.x += 0.01));
                        next.activeCamera.onViewMatrixChangedObservable.add(read);
                    },
                },
                {
                    hook: "a blur observer of an effect layer",
                    add: (next: RenderTargetTexture, read: () => void) => {
                        scene.activeCameras![1].customRenderTargets.pop();
                        next.dispose();
                        const layer = new HighlightLayer("highlight", scene);
                        layer.addMesh(scene.getMeshByName("box") as any, Color3.Red());
                        // a blur observer that may draw clears the target before the layer's main texture renders: the main
                        // texture's bind observer reads the transform before the layer installs its own matrices
                        layer.onBeforeBlurObservable.add(() => {});
                        layer.mainTexture.onBeforeBindObservable.add(read);
                    },
                },
            ])("gives $hook of the next render target the transform it had with the clear before the render targets", ({ add }) => {
                (engine as any)._options.renderWidth = 128;
                const textureCamera = scene.activeCameras![1];
                if (ownCamera || changesAspectRatio) {
                    background.dispose();
                    background = Name(new RenderTargetTexture("background", { width: 64, height: 16 }, scene, { doNotChangeAspectRatio: !changesAspectRatio }), "background");
                    background.renderList = scene.meshes.slice();
                    textureCamera.customRenderTargets = [background];
                }
                if (ownCamera) {
                    background.activeCamera = new FreeCamera("background camera", new Vector3(0, 5, -5), scene);
                    background.activeCamera.fov = 0.5;
                }
                if (movesCamera) {
                    // The camera renders from one pose and the first render target moves it, in each frame
                    scene.onBeforeRenderObservable.add(() => textureCamera.position.set(0, 0, -5));
                    scene._observersDrawingIntoCameraTarget.set(
                        background.onAfterUnbindObservable.add(() => scene.activeCamera === textureCamera && textureCamera.position.set(1, 2, -5)),
                        () => false
                    );
                }
                if (shadows) {
                    const light = new DirectionalLight("light", new Vector3(0, -1, 1), scene);
                    new ShadowGenerator(16, light).addShadowCaster(scene.getMeshByName("box")!);
                    scene.getMeshByName("box")!.receiveShadows = true;
                }
                const next = Name(new RenderTargetTexture("next", 32, scene), "next");
                next.renderList = [scene.getMeshByName("box")!];
                textureCamera.customRenderTargets.push(next);

                // the scene's matrices, and the eye position it binds
                const Matrices = () =>
                    [
                        ...[scene.getViewMatrix(), scene.getProjectionMatrix(), scene.getTransformMatrix()].map((matrix) => Array.from(matrix.m)),
                        scene.bindEyePosition(null).asArray(),
                    ]
                        .map((values) => values.map((value) => value.toFixed(3)).join(" "))
                        .join(" | ");
                const reads: string[] = [];
                add(next, () => {
                    if (scene.activeCamera === textureCamera) {
                        if (setsView) {
                            scene.setTransformMatrix(scene.getViewMatrix().clone(), scene.getProjectionMatrix());
                        }
                        reads.push(`hook, ${Bound()} bound: ${Matrices()}`);
                    }
                });
                const clearSpy = vi.mocked(engine.clear);
                const recordClear = clearSpy.getMockImplementation()!;
                clearSpy.mockImplementation((...args: any[]) => {
                    if (Bound() === "output" && scene.activeCamera === textureCamera) {
                        reads.push("clear");
                    }
                    recordClear(...(args as [any, boolean, boolean, boolean]));
                });
                // the camera draws with its own eye position again
                scene.onBeforeDrawPhaseObservable.add(() => scene.activeCamera === textureCamera && reads.push(`eye ${Matrices().split(" | ")[3]}`));
                scene.onBeforeDrawPhaseObservable.add(() => scene.activeCamera === textureCamera && reads.push(`draw ${scene.getProjectionMatrix().m[0].toFixed(3)}`));
                // records the first render target's render, and does not draw into the camera's target
                scene._observersDrawingIntoCameraTarget.set(
                    background.onAfterUnbindObservable.add(() => scene.activeCamera === textureCamera && reads.push("first render target rendered")),
                    () => false
                );
                const Frame = () => {
                    scene.render();
                    engine.endFrame();
                    reads.length = 0;
                    scene.render();
                    return reads.slice();
                };

                const deferred = Frame();
                // An observer that may draw before the render targets: the camera's target is cleared first, as it was before.
                scene.onBeforeRenderTargetsRenderObservable.add(() => {});
                const early = Frame();

                // The clear came between the render targets (before them in the other frame)
                const clear = (frame: string[]) => frame.indexOf("clear");
                expect(clear(deferred)).toBe(deferred.indexOf("first render target rendered") + 1);
                expect(clear(early)).toBe(0);
                // The hook reads the same matrices, with the same target bound, as with the clear before the render targets.
                const hookReads = (frame: string[]) => frame.filter((read) => read.startsWith("hook"));
                expect(hookReads(deferred).length).toBeGreaterThan(0);
                expect(hookReads(deferred)).toEqual(hookReads(early));
                expect(deferred.at(-1)).toBe(early.at(-1));
                expect(deferred.at(-2)).toBe(early.at(-2));
                expect(
                    deferred.at(-2)!.startsWith(
                        `eye ${textureCamera.globalPosition
                            .asArray()
                            .map((value) => value.toFixed(3))
                            .join(" ")} `
                    )
                ).toBe(true);
            });
        });

        // The clear comes after the render targets, or between two of them when a hook of the second may draw into the target
        it.each([
            { clear: "after the render targets", arrange: () => [] },
            {
                clear: "before a render target whose bind observers may draw",
                arrange: () => {
                    const next = Name(new RenderTargetTexture("next", 32, scene), "next");
                    next.renderList = [scene.getMeshByName("box")!];
                    scene.activeCameras![1].customRenderTargets.push(next);
                    next.onBeforeBindObservable.add(() => {});
                    return ["render background for texture camera", "clear output", "clear next"];
                },
            },
            {
                clear: "before an effect layer whose blur observers may draw",
                arrange: () => {
                    const layer = new HighlightLayer("highlight", scene);
                    layer.addMesh(scene.getMeshByName("box") as any, Color3.Red());
                    layer.onBeforeBlurObservable.add(() => {});
                    // the layer's main texture is another target
                    return ["render background for texture camera", "clear output", "clear another target"];
                },
            },
        ])("keeps the camera's clear $clear out of the Performance Viewer's render-target time", ({ arrange }) => {
            let now = 0;
            vi.spyOn(PrecisionDate, "Now", "get").mockImplementation(() => now);
            const clear = engine.clear as any;
            const recordClear = clear.getMockImplementation();
            clear.mockImplementation((...args: any[]) => {
                // The camera output's clear takes 1000 ms, rendering the background 1 ms.
                if (Bound() === "output") {
                    now += 1000;
                }
                recordClear(...args);
            });
            NotDrawing(background.onAfterRenderObservable.add(() => (now += 1)));
            const order = arrange();
            const strategy = PerfCollectionStrategy.RenderTargetsStrategy()(scene);

            const frame = RenderFrame();
            expect(frame).toContain("clear output");
            // the clear between two render targets of the texture camera
            const textureCameraFrame = frame.slice(frame.indexOf("draw canvas camera into canvas") + 1);
            expect(textureCameraFrame.filter((event) => order.includes(event))).toEqual(order);
            expect(strategy.getData()).toBe(1);
            strategy.dispose();
        });

        // The clear that a hook brings before the camera's render targets end runs while they render: a clear observer that draws a
        // mesh must see the camera's pass, and the render targets after it their own.
        it.each([
            {
                site: "a render target's bind observer",
                arrange: (record: (name: string) => () => void) => {
                    background.onBeforeBindObservable.add(record("bind observer"));
                    const next = Name(new RenderTargetTexture("next", 32, scene), "next");
                    scene.activeCameras![1].customRenderTargets.push(next);
                    scene._observersDrawingIntoCameraTarget.set(next.onBeforeBindObservable.add(record("next render target")), () => false);
                    return ["clear observer: camera pass", "bind observer: intermediate", "next render target: intermediate"];
                },
            },
            {
                site: "an effect layer's blur observer",
                arrange: (record: (name: string) => () => void) => {
                    const layer = new HighlightLayer("highlight", scene, { camera: scene.activeCameras![1] });
                    layer.addMesh(scene.getMeshByName("box") as any, Color3.Red());
                    layer.onBeforeBlurObservable.add(record("blur observer"));
                    return ["clear observer: camera pass", "blur observer: intermediate"];
                },
            },
        ])("clears the camera's target with the camera's pass state before $site", ({ arrange }) => {
            const states: string[] = [];
            const record = (name: string) => () => states.push(`${name}: ${scene._isInIntermediateRendering() ? "intermediate" : "camera pass"}`);
            const expected = arrange(record);
            const clear = record("clear observer");
            output.onClearObservable.add(() => {
                if (scene.activeCamera!.outputRenderTarget === output) {
                    clear();
                }
            });

            RenderFrame();
            // the first clear of the output is the frame's, before the cameras render
            expect(states.slice(states.indexOf("clear observer: camera pass", 1))).toEqual(expected);
        });

        // A before-camera observer's check runs right before it: a matrix observer can change whether it draws.
        it.each([
            { matrixObserver: "a projection observer known not to draw", registered: true },
            { matrixObserver: "a projection observer that may draw", registered: false },
        ])("clears the camera's target before a before-camera observer that $matrixObserver makes draw", ({ registered }) => {
            const textureCamera = scene.activeCameras![1] as FreeCamera;
            let dirty = false;
            const observer = scene.onBeforeCameraRenderObservable.add((camera) => {
                if (dirty && camera === textureCamera) {
                    events.push(`paint into ${Bound()}`);
                }
                dirty = false;
            });
            scene._observersDrawingIntoCameraTarget.set(observer, () => dirty);
            const projectionObserver = textureCamera.onProjectionMatrixChangedObservable.add(() => (dirty = true));
            if (registered) {
                scene._observersDrawingIntoCameraTarget.set(projectionObserver, () => false);
            }
            // the projection is computed again in the camera's render
            scene.onBeforeRenderObservable.add(() => (textureCamera.fov += 0.01));

            const frame = RenderFrame();
            expect(frame.slice(frame.indexOf("draw canvas camera into canvas") + 1)).toEqual([
                "clear output",
                "paint into output",
                "render background for texture camera",
                "draw texture camera into output",
            ]);
        });

        // What master does before the camera's render targets, and the deferral keeps there
        describe("as master orders it", () => {
            function TextureCameraFrame(): string[] {
                const frame = RenderFrame();
                return frame.slice(frame.indexOf("draw canvas camera into canvas") + 1);
            }

            // A target the application gave the camera can be sampled by a material of a render target that the camera renders: it is
            // cleared before them, as on master. Only targets that the cameras use alone (a WebXR view's) and the canvas wait.
            it("clears an application's texture camera's target before its render targets, which may sample it", () => {
                output._usedOnlyAsCameraOutput = false;
                const sampler = Name(new RenderTargetTexture("sampler", 32, scene), "sampler");
                const box = CreateBox("sampling box", { size: 1 }, scene);
                scene.removeMesh(box);
                const material = new StandardMaterial("sampling", scene);
                material.diffuseTexture = output;
                box.material = material;
                sampler.renderList = [box];
                NotDrawing(sampler.onBeforeBindObservable.add(() => events.push(`render sampler for ${scene.activeCamera!.name}`)));
                scene.activeCameras![1].customRenderTargets.push(sampler);

                // the sampler's own clear left out
                expect(TextureCameraFrame().filter((event) => event !== "clear sampler")).toEqual([
                    "clear output",
                    "render background for texture camera",
                    "render sampler for texture camera",
                    "draw texture camera into output",
                ]);
            });

            // A render target's callbacks run while it renders: its render list predicate while the camera's target is still bound
            // (the target is cleared before that render target), the others in its pass, from where a callback can bind the camera's
            // output (EffectRenderer lets it) and draw into it (binding the output clears it first)
            type Callback = { callback: string; set: (renderTarget: RenderTargetTexture, paint: () => void) => object };
            const callbacks: Callback[] = [
                {
                    callback: "renderListPredicate",
                    set: (renderTarget, paint) =>
                        (renderTarget.renderListPredicate = () => {
                            paint();
                            return true;
                        }),
                },
                {
                    callback: "getCustomRenderList",
                    set: (renderTarget, paint) =>
                        (renderTarget.getCustomRenderList = (_layerOrFace, renderList) => {
                            paint();
                            return renderList as Nullable<Array<any>>;
                        }),
                },
                {
                    callback: "customIsReadyFunction",
                    set: (renderTarget, paint) =>
                        (renderTarget.customIsReadyFunction = () => {
                            paint();
                            return true;
                        }),
                },
                { callback: "customRenderFunction", set: (renderTarget, paint) => (renderTarget.customRenderFunction = paint) },
            ];
            // Draws into the camera's output, binding it if another target is bound, then binds that one again
            function PaintIntoOutput(): void {
                const bound = engine._currentRenderTarget;
                if (bound !== output.renderTarget) {
                    engine.bindFramebuffer(output.renderTarget!);
                }
                events.push(`paint into ${Bound()}`);
                if (bound && bound !== output.renderTarget) {
                    engine.bindFramebuffer(bound);
                }
            }

            it.each(callbacks)("clears the camera's target before a drawing of a render target's $callback into it", ({ set }) => {
                set(background, PaintIntoOutput);
                // the predicate is called again each frame
                background.renderList = null;

                for (let frame = 0; frame < 3; frame++) {
                    const events = TextureCameraFrame();
                    const paints = events.filter((event) => event === "paint into output").length;
                    expect(events.filter((event) => event === "clear output").length).toBe(1);
                    // a drawing, when the callback runs, comes after the clear
                    expect(paints === 0 || events.indexOf("clear output") < events.indexOf("paint into output")).toBe(true);
                    expect(events[events.length - 1]).toBe("draw texture camera into output");
                    engine.endFrame();
                }
            });

            it("clears the camera's target before a render target whose renderListPredicate may draw into the bound target", () => {
                callbacks[0].set(background, PaintIntoOutput);
                expect(TextureCameraFrame()).toEqual(["clear output", "paint into output", "render background for texture camera", "draw texture camera into output"]);
            });

            it.each(callbacks)("keeps the clear deferred past a render target whose $callback is known not to draw", ({ set }) => {
                scene._observersDrawingIntoCameraTarget.set(
                    set(background, () => {}),
                    () => false
                );

                expect(TextureCameraFrame()).toEqual(["render background for texture camera", "clear output", "draw texture camera into output"]);
            });

            // The camera output's clear observers run where master runs them, before the before-camera observers: one that is not known
            // to clear only (it may draw, or change the scene for the frame) has the target cleared there as well
            it("notifies the camera output's clear observers before the before-camera observers", () => {
                output.onClearObservable.add(() => events.push(`clear observer of ${Bound()}`));
                NotDrawing(
                    scene.onBeforeCameraRenderObservable.add((camera) => {
                        if (camera.outputRenderTarget === output) {
                            events.push("before camera");
                        }
                    })
                );

                expect(TextureCameraFrame()).toEqual(["clear observer of output", "before camera", "render background for texture camera", "draw texture camera into output"]);
            });

            // The clear issued after the render targets is the one master issues before them, with the color of that time
            it("clears the camera's target after its render targets with the clear color it had before them", () => {
                vi.mocked(engine.clear).mockImplementation((color) => {
                    if (Bound() === "output") {
                        events.push(`clear output with ${color?.r}`);
                    }
                });
                output.clearColor = new Color4(0.25, 0, 0, 1);
                NotDrawing(
                    scene.onBeforeCameraRenderObservable.add((camera) => {
                        if (camera.outputRenderTarget === output) {
                            output.clearColor.r = 0.75;
                        }
                    })
                );
                scene.onAfterRenderCameraObservable.add(() => (output.clearColor.r = 0.25));

                expect(TextureCameraFrame()).toEqual(["render background for texture camera", "clear output with 0.25", "draw texture camera into output"]);
            });

            // A render target that renders through post processes binds the input of the first one in its pass, with a size of its own
            // (pixel perfect) and a viewport of its own: a LOD level selection callback of an RTT-only mesh there finds that input
            // bound with that viewport, as no clear comes into the pass; the camera's target is cleared after the render targets
            it.each([
                {
                    postProcesses: "its own pixel-perfect post process",
                    arrange: () => {
                        const postProcess = new PassPostProcess("pixel perfect", 1, null, undefined, engine);
                        postProcess.enablePixelPerfectMode = true;
                        background.addPostProcess(postProcess);
                    },
                },
                {
                    postProcesses: "the post processes of its own camera",
                    arrange: () => {
                        const passCamera = new FreeCamera("pass camera", new Vector3(0, 0, -5), scene);
                        new PassPostProcess("pass camera post process", 1, passCamera);
                        background.activeCamera = passCamera;
                    },
                },
            ])("leaves the pass of a render target that renders through $postProcesses alone", ({ arrange }) => {
                arrange();
                const mesh = CreateBox("lod", { size: 1 }, scene);
                mesh.addLODLevel(1000, null);
                scene.removeMesh(mesh);
                background.renderList = [mesh];
                let bound: Nullable<RenderTargetWrapper> = null;
                let viewport = { x: 0, y: 0, z: 0, w: 0 };
                NotDrawing(
                    background._renderer.onBeforeRenderObservable.add(() => {
                        bound = engine._currentRenderTarget;
                        viewport = { ...(engine as any)._viewportCached };
                    })
                );
                mesh.onLODLevelSelection = () => {
                    events.push("callback");
                    expect(engine._currentRenderTarget).toBe(bound);
                    expect((engine as any)._viewportCached).toEqual(viewport);
                };

                const frame = TextureCameraFrame();
                expect(frame.filter((event) => !event.startsWith("clear another"))).toEqual([
                    "render background for texture camera",
                    "callback",
                    "clear output",
                    "draw texture camera into output",
                ]);
            });

            // A hook in a render target's pass that sets a scissor, then binds the camera's output to draw into it: the clear that bind
            // brings clears what the clear before the render targets clears (no scissor there), and the hook finds its scissor again
            it("clears the camera's target with the scissor of the clear's time when a hook in a pass sets one before binding it", () => {
                const scissors: string[] = [];
                const Scissor = () =>
                    engine._currentScissorEnabled ? `${engine._currentScissorX} ${engine._currentScissorY} ${engine._currentScissorWidth} ${engine._currentScissorHeight}` : "none";
                vi.mocked(engine.clear).mockImplementation(() => {
                    if (Bound() === "output") {
                        scissors.push(`clear: ${Scissor()}`);
                    }
                });
                background.customRenderFunction = () => {
                    engine.enableScissor(2, 3, 4, 5);
                    engine.bindFramebuffer(output.renderTarget!);
                    scissors.push(`paint: ${Scissor()}`);
                    engine.bindFramebuffer(background.renderTarget!);
                    engine.disableScissor();
                };

                for (let frame = 0; frame < 3; frame++) {
                    scissors.length = 0;
                    scene.render();
                    engine.endFrame();
                    expect(scissors).toEqual(["clear: none", "paint: 2 3 4 5"]);
                }
            });

            // A clear that a bind in a render target's pass brings, and that throws, gives the pass its color writes back and leaves
            // its clip planes alone; the scene stops watching the binds
            it("gives a render target's pass its state back when the camera's clear in it throws", () => {
                const passPlane = new Plane(0, 0, 1, 0);
                const appPlane = new Plane(0, 1, 0, 0);
                const mesh = CreateBox("lod", { size: 1 }, scene);
                mesh.addLODLevel(1000, null);
                scene.removeMesh(mesh);
                background.renderList = [mesh];
                mesh.onLODLevelSelection = PaintIntoOutput;
                NotDrawing(
                    background.onBeforeRenderObservable.add(() => {
                        scene.clipPlane = passPlane;
                        engine.setColorWrite(false);
                    })
                );
                RenderFrame();
                vi.mocked(engine.clear).mockImplementation(() => {
                    if (Bound() === "output") {
                        throw new Error("clear failure");
                    }
                });
                scene.clipPlane = appPlane;

                expect(() => scene.render()).toThrow("clear failure");
                expect(engine.getColorWrite()).toBe(false);
                expect(scene.clipPlane).toBe(passPlane);
                expect(engine._onFramebufferBound).toBeNull();
                engine.setColorWrite(true);
            });
        });
    });

    // Each public hook that runs after a camera's target is bound and before its deferred clear, with an observer that draws into
    // the bound target, or into the camera's target, which it binds itself: the target is cleared before that drawing. A camera
    // rendering to a texture renders first, so that the canvas camera's clear is a color clear. An observer not known not to draw
    // may select the camera's target whatever target is bound when it runs (EffectRenderer lets it): the hooks that run while no
    // target is bound clear a camera's target before them, whatever the camera renders to.
    describe("with a hook that may draw into the target before its clear", () => {
        let first: FreeCamera;
        let auxiliaryCamera: FreeCamera;
        let rendering: Nullable<Camera>;

        const cameras = {
            canvas: { name: "canvas camera", target: "canvas", camera: null as unknown as FreeCamera },
            texture: { name: "texture camera", target: "output", camera: null as unknown as FreeCamera },
        };

        beforeEach(() => {
            first = new FreeCamera("first camera", new Vector3(0, 0, -5), scene);
            first.outputRenderTarget = Name(new RenderTargetTexture("first output", 32, scene), "first output");
            cameras.canvas.camera = new FreeCamera("canvas camera", new Vector3(0, 0, -5), scene);
            cameras.texture.camera = new FreeCamera("texture camera", new Vector3(0, 0, -5), scene);
            cameras.texture.camera.outputRenderTarget = Name(new RenderTargetTexture("output", 32, scene), "output");
            // used by the cameras alone, as a WebXR view's target is: their clears can wait for the render targets
            first.outputRenderTarget._usedOnlyAsCameraOutput = true;
            cameras.texture.camera.outputRenderTarget._usedOnlyAsCameraOutput = true;
            auxiliaryCamera = new FreeCamera("auxiliary camera", new Vector3(0, 5, -5), scene);
            for (const { camera } of Object.values(cameras)) {
                camera.customRenderTargets.push(background);
            }
            // The cameras move and zoom: their matrices are computed again in their render.
            scene.onBeforeRenderObservable.add(() => {
                for (const camera of [cameras.canvas.camera, cameras.texture.camera, auxiliaryCamera]) {
                    camera.position.x += 0.01;
                    camera.fov += 0.001;
                }
            });
            // Tells a color clear from a clear of the depth and stencil only; the effect layers' own targets are left out.
            vi.mocked(engine.clear).mockImplementation((_color, backBuffer) => {
                const bound = Bound();
                if (bound !== "background" && bound !== "another target") {
                    events.push(`clear ${bound}${backBuffer ? "" : " depth and stencil"}`);
                }
            });
            rendering = null;
            const renderForCamera = scene._renderForCamera;
            vi.spyOn(scene, "_renderForCamera").mockImplementation(function (this: Scene, camera: Camera, ...rest: any[]) {
                rendering = camera;
                try {
                    renderForCamera.call(this, camera, ...rest);
                } finally {
                    rendering = null;
                }
            });
        });

        type Hook = { hook: string; whileNoTargetIsBound?: boolean; draw: (camera: FreeCamera, paint: () => void) => void };
        const hooks: Hook[] = [
            { hook: "the camera's view matrix observers", draw: (camera, paint) => camera.onViewMatrixChangedObservable.add(paint) },
            { hook: "the camera's projection matrix observers", draw: (camera, paint) => camera.onProjectionMatrixChangedObservable.add(paint) },
            {
                hook: "the view matrix observers of the camera's parent camera",
                draw: (camera, paint) => {
                    const parent = new TargetCamera("parent", Vector3.Zero(), scene);
                    camera.parent = parent;
                    parent.onViewMatrixChangedObservable.add(paint);
                },
            },
            {
                hook: "the world matrix observers of the camera's moving parent",
                draw: (camera, paint) => {
                    const parent = new TransformNode("camera parent", scene);
                    camera.parent = parent;
                    MoveAfterEachCamera(parent);
                    parent.onAfterWorldMatrixUpdateObservable.add(paint);
                },
            },
            { hook: "onBeforeCameraRenderObservable", draw: (_camera, paint) => scene.onBeforeCameraRenderObservable.add(paint) },
            {
                hook: "the world matrix observers of a moving mesh",
                draw: (_camera, paint) => {
                    const box = scene.getMeshByName("box")!;
                    MoveAfterEachCamera(box);
                    box.onAfterWorldMatrixUpdateObservable.add(paint);
                },
            },
            {
                hook: "the world matrix observers of a mesh's moving parent",
                draw: (_camera, paint) => {
                    const parent = new TransformNode("box parent", scene);
                    scene.getMeshByName("box")!.parent = parent;
                    MoveAfterEachCamera(parent);
                    parent.onAfterWorldMatrixUpdateObservable.add(paint);
                },
            },
            {
                hook: "the before-compute observers of a dirty skeleton",
                draw: (_camera, paint) => {
                    const skeleton = new Skeleton("skeleton", "skeleton", scene);
                    new Bone("bone", skeleton);
                    scene.getMeshByName("box")!.skeleton = skeleton;
                    scene.onAfterCameraRenderObservable.add(() => skeleton._markAsDirty());
                    skeleton.onBeforeComputeObservable.add(paint);
                },
            },
            {
                hook: "the scene's custom LOD selector",
                draw: (_camera, paint) =>
                    (scene.customLODSelector = (mesh) => {
                        paint();
                        return mesh;
                    }),
            },
            {
                hook: "a mesh's LOD level selection callback",
                draw: (_camera, paint) => {
                    const box = scene.getMeshByName("box") as Mesh;
                    box.addLODLevel(1000, null);
                    box.onLODLevelSelection = paint;
                },
            },
            { hook: "onBeforeActiveMeshesEvaluationObservable", draw: (_camera, paint) => scene.onBeforeActiveMeshesEvaluationObservable.add(paint) },
            { hook: "onAfterActiveMeshesEvaluationObservable", draw: (_camera, paint) => scene.onAfterActiveMeshesEvaluationObservable.add(paint) },
            { hook: "onBeforeParticlesRenderingObservable", draw: (_camera, paint) => scene.onBeforeParticlesRenderingObservable.add(paint) },
            { hook: "onAfterParticlesRenderingObservable", draw: (_camera, paint) => scene.onAfterParticlesRenderingObservable.add(paint) },
            { hook: "onBeforeRenderTargetsRenderObservable", draw: (_camera, paint) => scene.onBeforeRenderTargetsRenderObservable.add(paint) },
            { hook: "a render target's bind observers", draw: (_camera, paint) => background.onBeforeBindObservable.add(paint) },
            // the object renderers are in scene.objectRenderers
            { hook: "a render target's object renderer's init observers", draw: (_camera, paint) => background._renderer.onInitRenderingObservable.add(paint) },
            {
                hook: "the view matrix observers of a render target's own camera",
                draw: (_camera, paint) => {
                    background.activeCamera = auxiliaryCamera;
                    auxiliaryCamera.onViewMatrixChangedObservable.add(paint);
                },
            },
            // After the background, which leaves no target bound: the camera's target is bound for its clear only, and the hooks
            // find the canvas bound again, as they did when the target was cleared before the render targets.
            {
                hook: "the bind observers of a render target after another",
                whileNoTargetIsBound: true,
                draw: (camera, paint) => NextRenderTarget(camera).onBeforeBindObservable.add(paint),
            },
            {
                hook: "the init observers of the object renderer of a render target after another",
                whileNoTargetIsBound: true,
                draw: (camera, paint) => NextRenderTarget(camera)._renderer.onInitRenderingObservable.add(paint),
            },
            {
                hook: "the view matrix observers of the own camera of a render target after another",
                whileNoTargetIsBound: true,
                draw: (camera, paint) => {
                    NextRenderTarget(camera).activeCamera = auxiliaryCamera;
                    auxiliaryCamera.onViewMatrixChangedObservable.add(paint);
                },
            },
            {
                hook: "the bind observers of an effect layer's main texture, after a render target",
                whileNoTargetIsBound: true,
                draw: (_camera, paint) => HighlightedBox().mainTexture.onBeforeBindObservable.add(paint),
            },
            { hook: "a render target's unbind observers", whileNoTargetIsBound: true, draw: (_camera, paint) => background.onAfterUnbindObservable.add(paint) },
            {
                hook: "a render target's object renderer's finish observers",
                whileNoTargetIsBound: true,
                draw: (_camera, paint) => background._renderer.onFinishRenderingObservable.add(paint),
            },
            {
                hook: "a highlight layer's observers before its blur",
                whileNoTargetIsBound: true,
                draw: (_camera, paint) => HighlightedBox().onBeforeBlurObservable.add(paint),
            },
            {
                hook: "a highlight layer's observers after its blur",
                whileNoTargetIsBound: true,
                draw: (_camera, paint) => HighlightedBox().onAfterBlurObservable.add(paint),
            },
        ];

        // A node that moves after each camera's render computes its world matrix again in the next camera's render
        function MoveAfterEachCamera(node: TransformNode): void {
            scene.onAfterCameraRenderObservable.add(() => (node.position.x += 0.01));
        }

        function NextRenderTarget(camera: FreeCamera): RenderTargetTexture {
            const next = Name(new RenderTargetTexture("next", 32, scene), "another target");
            next.renderList = [scene.getMeshByName("box")!];
            camera.customRenderTargets.push(next);
            return next;
        }

        function BindTarget(target: Nullable<RenderTargetWrapper>): void {
            if (target) {
                engine.bindFramebuffer(target);
            } else if (engine._currentRenderTarget) {
                engine.unBindFramebuffer(engine._currentRenderTarget);
            }
        }

        // Draws into the camera's target, which it binds itself, then binds the target bound before it again
        function PaintIntoCameraTarget(camera: FreeCamera, paint: () => void): () => void {
            return () => {
                const previous = engine._currentRenderTarget;
                BindTarget(camera.outputRenderTarget?.renderTarget ?? null);
                paint();
                BindTarget(previous);
            };
        }

        function HighlightedBox(): HighlightLayer {
            const layer = new HighlightLayer("highlight", scene);
            layer.addMesh(scene.getMeshByName("box") as any, Color3.Red());
            return layer;
        }

        // Records the render of an effect layer's main texture, with an observer known not to draw
        function RecordRender(layer: EffectLayer, name: string): string {
            const observer = layer.mainTexture.onAfterUnbindObservable.add(() => events.push(`render ${name} for ${rendering?.name}`));
            scene._observersDrawingIntoCameraTarget.set(observer, () => false);
            return name;
        }

        // The events of the camera's target, in its render
        function TargetEvents(target: string): string[] {
            return events.filter((event) => event.startsWith(`clear ${target}`) || event.endsWith(` into ${target}`));
        }

        describe.each(Object.keys(cameras) as (keyof typeof cameras)[])("of the %s camera", (kind) => {
            describe.each([
                { drawing: "into the bound target", bindsCameraTarget: false },
                { drawing: "into the camera's target it binds", bindsCameraTarget: true },
            ])("drawing $drawing", ({ bindsCameraTarget }) => {
                it.each(hooks)("$hook", ({ draw, whileNoTargetIsBound }) => {
                    const { camera, name, target } = cameras[kind];
                    scene.activeCameras = [first, camera];
                    const paint = () => {
                        if (rendering === camera) {
                            events.push(`paint into ${Bound()}`);
                        }
                    };
                    draw(camera, bindsCameraTarget ? PaintIntoCameraTarget(camera, paint) : paint);

                    RenderFrame();
                    // a hook may run more than once: its successive drawings are one event here
                    const own = TargetEvents(target).filter((event, index, all) => event !== all[index - 1]);
                    // else it draws into the canvas
                    const drawsIntoTarget = bindsCameraTarget || !whileNoTargetIsBound || kind === "canvas";
                    expect(own).toEqual(
                        drawsIntoTarget ? [`clear ${target}`, `paint into ${target}`, `draw ${name} into ${target}`] : [`clear ${target}`, `draw ${name} into ${target}`]
                    );
                    // ... into the canvas only: bound before the clear, it is bound again after it
                    const painted = new Set(events.filter((event) => event === "paint into canvas" || event === `paint into ${target}`));
                    expect([...painted]).toEqual([drawsIntoTarget ? `paint into ${target}` : "paint into canvas"]);
                });
            });

            // Each effect layer is checked right before its main texture renders: an earlier layer can enable it in the stage
            it("clears the target before an effect layer that an earlier layer enables in the stage", () => {
                const { camera, name, target } = cameras[kind];
                scene.activeCameras = [first, camera];
                const earlier = HighlightedBox();
                const later = HighlightedBox();
                later.isEnabled = false;
                // enables the later layer in the camera's render, and does not draw into the camera's target
                const enabler = earlier.onAfterBlurObservable.add(() => (later.isEnabled = rendering === camera));
                scene._observersDrawingIntoCameraTarget.set(enabler, () => false);
                scene.onAfterCameraRenderObservable.add(() => (later.isEnabled = false));
                later.onAfterBlurObservable.add(PaintIntoCameraTarget(camera, () => rendering === camera && events.push(`paint into ${Bound()}`)));

                RenderFrame();
                expect(TargetEvents(target)).toEqual([`clear ${target}`, `paint into ${target}`, `draw ${name} into ${target}`]);
            });

            // A first layer whose pass binds the camera's target and draws into it has the target cleared then: a later layer with a hook
            // that may draw into it finds the clear issued, and does not clear again over that drawing
            it("clears the target once when an effect layer's pass draws into it before a later layer that may draw into it", () => {
                const { camera, name, target } = cameras[kind];
                scene.activeCameras = [first, camera];
                const earlier = HighlightedBox();
                const later = HighlightedBox();
                const renderer = earlier.mainTexture._renderer;
                const render = renderer.customRenderFunction!;
                const paint = PaintIntoCameraTarget(camera, () => rendering === camera && events.push(`paint into ${Bound()}`));
                renderer.customRenderFunction = (opaque, alphaTest, transparent, depthOnly, beforeTransparents) => {
                    render(opaque, alphaTest, transparent, depthOnly, beforeTransparents);
                    paint();
                };
                later.onAfterBlurObservable.add(PaintIntoCameraTarget(camera, () => rendering === camera && events.push(`paint into ${Bound()} again`)));

                for (let frame = 0; frame < 3; frame++) {
                    RenderFrame();
                    expect(TargetEvents(target).filter((event, index, all) => event !== all[index - 1])).toEqual([
                        `clear ${target}`,
                        `paint into ${target}`,
                        `draw ${name} into ${target}`,
                    ]);
                    expect(events).toContain(`paint into ${target} again`);
                    engine.endFrame();
                }
            });

            // A callback in a render target's pass (no list of them is kept) that binds the camera's target to draw into it has that
            // target cleared then; the canvas, which an unbind binds, is cleared before the render targets. In each frame.
            it("clears the target when a callback in a render target's pass binds it to draw into it", () => {
                const { camera, name, target } = cameras[kind];
                scene.activeCameras = [first, camera];
                background.customRenderFunction = PaintIntoCameraTarget(camera, () => rendering === camera && events.push(`paint into ${Bound()}`));

                for (let frame = 0; frame < 3; frame++) {
                    const events = RenderFrame();
                    expect(events.filter((event) => event.startsWith(`clear ${target}`) || event.endsWith(` into ${target}`))).toEqual([
                        `clear ${target}`,
                        `paint into ${target}`,
                        `draw ${name} into ${target}`,
                    ]);
                    expect(engine._onFramebufferBound).toBeNull();
                    engine.endFrame();
                }
            });

            // ... and a layer whose main texture does not render in the frame runs no hook of it
            it("clears the target after the render targets past an effect layer whose main texture does not render in the frame", () => {
                const { camera, name, target } = cameras[kind];
                scene.activeCameras = [first, camera];
                const layer = HighlightedBox();
                // the main texture does not render in the camera's render
                const mainTexture = layer.mainTexture;
                const shouldRender = mainTexture._shouldRender;
                vi.spyOn(mainTexture, "_shouldRender").mockImplementation(() => rendering !== camera && shouldRender.call(mainTexture));
                layer.onAfterBlurObservable.add(PaintIntoCameraTarget(camera, () => rendering === camera && events.push(`paint into ${Bound()}`)));
                scene._onRenderTargetsRenderedObservable.add(() => rendering === camera && events.push(`render targets rendered for ${name}`));

                const frame = RenderFrame();
                expect(TargetEvents(target)).toEqual([`clear ${target}`, `draw ${name} into ${target}`]);
                // the canvas is cleared first, as on master: it is bound without a bind each time a render target unbinds
                expect(frame.indexOf(`clear ${target}`) > frame.indexOf(`render targets rendered for ${name}`)).toBe(kind !== "canvas");
            });

            // The clear stays after the last render target: the background, or an effect layer's main texture (whose built-in unbind
            // observers blur into the layer's own textures).
            it.each([
                { scene: "without hooks", arrange: () => "background" },
                { scene: "with a highlight layer without blur observers", arrange: () => RecordRender(HighlightedBox(), "highlight") },
                { scene: "with a glow layer", arrange: () => RecordRender(new GlowLayer("glow", scene), "glow") },
            ])("clears the target after the render targets $scene", ({ arrange }) => {
                const { camera, name, target } = cameras[kind];
                scene.activeCameras = [first, camera];
                const last = arrange();

                const frame = RenderFrame();
                expect(TargetEvents(target)).toEqual([`clear ${target}`, `draw ${name} into ${target}`]);
                expect(frame.indexOf(`render ${last} for ${name}`)).toBeGreaterThan(-1);
                // the canvas is cleared first, as on master: it is bound without a bind each time a render target unbinds
                expect(frame.indexOf(`clear ${target}`) > frame.indexOf(`render ${last} for ${name}`)).toBe(kind !== "canvas");
            });
        });
    });

    // The Performance Viewer's render-target time stops before a deferred clear: the internal notification it stops on comes before
    // every onAfterRenderTargetsRenderObservable notification, also those of the scene's own render targets.
    describe("render-target time", () => {
        let camera: FreeCamera;

        beforeEach(() => {
            camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            background.activeCamera = camera;
            scene.customRenderTargets.push(background);
        });

        it.each([
            { frame: "rendered by the scene's cameras", useFrameGraph: false },
            { frame: "rendered by a frame graph", useFrameGraph: true },
        ])("ends before each notification of the end of the render targets, in a frame $frame", ({ useFrameGraph }) => {
            camera.customRenderTargets.push(background);
            if (useFrameGraph) {
                scene.frameGraph = new FrameGraph(scene);
            }
            scene._onRenderTargetsRenderedObservable.add(() => events.push("time stops"));
            scene.onAfterRenderTargetsRenderObservable.add(() => events.push("render targets rendered"));

            const notifications = RenderFrame().filter((event) => event === "time stops" || event === "render targets rendered");
            // the scene's render targets, then the camera's
            const pairs = useFrameGraph ? 1 : 2;
            expect(notifications).toEqual(new Array(pairs).fill(["time stops", "render targets rendered"]).flat());
        });

        it("measures the scene's render targets in a frame rendered by a frame graph", () => {
            scene.frameGraph = new FrameGraph(scene);
            let now = 0;
            vi.spyOn(PrecisionDate, "Now", "get").mockImplementation(() => now);
            // rendering the scene's render target takes 5 ms
            background.onAfterRenderObservable.add(() => (now += 5));
            const strategy = PerfCollectionStrategy.RenderTargetsStrategy()(scene);

            expect(RenderFrame()).toContain("render background for camera");
            expect(strategy.getData()).toBe(5);
            strategy.dispose();
        });
    });
});
