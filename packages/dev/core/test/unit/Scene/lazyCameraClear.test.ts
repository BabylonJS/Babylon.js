import { afterEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { DirectionalLight } from "core/Lights/directionalLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { MirrorTexture } from "core/Materials/Textures/mirrorTexture";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Color3, Color4 } from "core/Maths/math.color";
import { Plane } from "core/Maths/math.plane";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { type Observable } from "core/Misc/observable";
import { type Nullable } from "core/types";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { ReflectionProbe } from "core/Probes/reflectionProbe";
import { Scene } from "core/scene";
import { WebXRWebGPUProjectionLayerWrapper } from "core/XR/features/Layers/WebXRWebGPUProjectionLayer";
import { type WebXRSessionManager } from "core/XR/webXRSessionManager";

import "core/Engines/Extensions/engine.multiview";
import "core/Layers/effectLayerSceneComponent";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/glowBlurPostProcess.fragment";
import "core/Shaders/glowMapGeneration.fragment";
import "core/Shaders/glowMapGeneration.vertex";
import "core/Shaders/glowMapMerge.fragment";
import "core/Shaders/glowMapMerge.vertex";
import "core/Shaders/kernelBlur.fragment";
import "core/Shaders/kernelBlur.vertex";
import "core/Shaders/pass.fragment";
import "core/Shaders/postprocess.vertex";
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";

/**
 * What a frame leaves in each target, and what the frame read from the targets while it rendered: all that an application can
 * observe of the order of the clears and the draws. The lazy clear of a camera's target must leave both as issuing the clear
 * at once does.
 */
interface IFrame {
    /** For each target, what its color, depth and stencil hold: the clear that last cleared them and what was drawn since */
    contents: Record<string, { color: string[]; depth: string[]; stencil: string[] }>;
    /** What each read saw of the target it read, in order */
    reads: string[];
    /** What was issued, in order, whatever the target */
    events: string[];
    /** How many times the hook under test ran */
    fired: number;
}

interface IWorld {
    engine: NullEngine;
    scene: Scene;
    box: Mesh;
    /** The camera whose observers the hooks use */
    camera: Camera;
    /** The render target the camera renders before it draws */
    auxiliary: RenderTargetTexture;
    /** The render target the camera renders into, if it does not render into the canvas */
    output: RenderTargetTexture | null;
    /** The name of the camera's target, as the frame calls it */
    target: string;
    name: (texture: RenderTargetTexture, name: string) => RenderTargetTexture;
    /** Draws into the bound target, as an application would with an effect renderer */
    paint: (what: string) => void;
    /** Samples a render target, and records what it holds */
    sample: (texture: RenderTargetTexture) => void;
    /** Records what the camera's target holds without asking the engine, as a page that reads its canvas does */
    peek: () => void;
    frame: IFrame;
}

const Engines: NullEngine[] = [];

function CreateWorld(lazy: boolean): IWorld {
    const engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
    Engines.push(engine);
    engine.lazyClear = lazy;
    // the canvas too: what follows does not read it without the engine (see lazyCanvasClear)
    engine.lazyCanvasClear = lazy;
    const scene = new Scene(engine);
    const box = CreateBox("box", { size: 1 }, scene);
    box.material = new StandardMaterial("material", scene);

    const names = new Map<RenderTargetWrapper, string>();
    const textures = new Map<RenderTargetTexture, string>();
    const frame: IFrame = { contents: {}, reads: [], events: [], fired: 0 };
    let label = "mesh";

    // NullEngine tells which render target is bound as WebGL does: a render target stays bound until it is unbound (its unbind
    // callback still draws into it), and a clear issued lazily while another target is bound is issued with its own target bound.
    // A target with layers keeps the layer it was last bound with.
    const layers = new Map<RenderTargetWrapper, number>();
    const bindFramebuffer = engine.bindFramebuffer;
    vi.spyOn(engine, "bindFramebuffer").mockImplementation(function (this: NullEngine, ...args: Parameters<typeof bindFramebuffer>) {
        bindFramebuffer.apply(this, args);
        layers.set(args[0], args[6] ?? 0);
    });
    const bound = (): string => {
        const target = engine._currentFramebuffer as unknown as Nullable<RenderTargetWrapper>;
        if (!target) {
            return "canvas";
        }
        let name = names.get(target);
        if (!name) {
            for (const [texture, textureName] of textures) {
                const eyeLayersTarget = (texture as unknown as { _eyeLayers?: Nullable<{ renderTarget: RenderTargetWrapper }> })._eyeLayers?.renderTarget;
                if (eyeLayersTarget === target) {
                    name = textureName;
                    names.set(target, textureName);
                    break;
                }
            }
        }
        name ??= "another target";
        return target.is2DArray ? `${name} layer ${layers.get(target)}` : name;
    };
    const content = (target: string) => (frame.contents[target] ||= { color: [], depth: [], stencil: [] });

    // The clears the engine issues, whenever it issues them: a clear leaves nothing of what its buffers held
    vi.spyOn(engine, "_clearNow").mockImplementation((color, backBuffer, depth, stencil) => {
        const target = bound();
        const clearColor = backBuffer && color ? ` color ${[color.r, color.g, color.b, color.a].join(",")}` : "";
        if (clearColor) {
            content(target).color = [`cleared to${clearColor}`];
        }
        if (depth) {
            content(target).depth = ["cleared"];
        }
        if (stencil) {
            content(target).stencil = ["cleared"];
        }
        frame.events.push(`clear${clearColor}${depth ? " depth" : ""}${stencil ? " stencil" : ""} -> ${target}`);
    });
    // The draws: the engine's own function runs first, as it issues a recorded clear before the draw
    for (const draw of ["drawElementsType", "drawArraysType"] as const) {
        const original = engine[draw];
        vi.spyOn(engine, draw).mockImplementation(function (this: NullEngine, ...args: Parameters<typeof original>) {
            original.apply(this, args);
            const target = bound();
            const buffers = content(target);
            buffers.color.push(`draw ${label}`);
            buffers.depth.push(`draw ${label}`);
            buffers.stencil.push(`draw ${label}`);
            frame.events.push(`draw ${label} -> ${target}`);
        });
    }

    const name = (texture: RenderTargetTexture, textureName: string) => {
        names.set(texture.renderTarget!, textureName);
        textures.set(texture, textureName);
        return texture;
    };
    const paint = (what: string) => {
        label = what;
        engine.drawElementsType(0, 0, 3);
        label = "mesh";
    };
    const sample = (texture: RenderTargetTexture) => {
        engine._bindTexture(0, texture.getInternalTexture()!);
        const textureName = names.get(texture.renderTarget!)!;
        frame.reads.push(`${textureName}: ${JSON.stringify(frame.contents[textureName] ?? null)}`);
    };

    const auxiliary = name(new RenderTargetTexture("auxiliary", 32, scene), "auxiliary");
    auxiliary.renderList = [box];

    const world: IWorld = {
        engine,
        scene,
        box,
        camera: null!,
        auxiliary,
        output: null,
        target: "canvas",
        name,
        paint,
        sample,
        peek: () => frame.reads.push(`${world.target}: ${JSON.stringify(frame.contents[world.target] ?? null)}`),
        frame,
    };
    return world;
}

async function RenderFrameAsync(world: IWorld): Promise<IFrame> {
    const { engine, scene, frame } = world;
    engine.beginFrame();
    scene.render();
    engine.endFrame();
    // the effects compile (a reflection probe never gets ready with NullEngine)
    for (let index = 0; index < 20 && (index < 3 || !scene.isReady()); index++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        engine.beginFrame();
        scene.render();
        engine.endFrame();
    }
    frame.contents = {};
    frame.reads.length = 0;
    frame.events.length = 0;
    frame.fired = 0;
    engine.beginFrame();
    scene.render();
    engine.endFrame();
    return frame;
}

// The targets a camera renders into
const Targets: { [name: string]: (world: IWorld) => void } = {
    "the canvas": (world) => {
        world.camera = new FreeCamera("camera", new Vector3(0, 0, -5), world.scene);
        world.camera.customRenderTargets.push(world.auxiliary);
    },
    "a render target": (world) => {
        world.camera = new FreeCamera("camera", new Vector3(0, 0, -5), world.scene);
        world.camera.customRenderTargets.push(world.auxiliary);
        world.output = world.name(new RenderTargetTexture("output", 32, world.scene), "output");
        world.camera.outputRenderTarget = world.output;
        world.target = "output";
    },
    "the canvas, after a camera that renders into a render target": (world) => {
        const first = new FreeCamera("first", new Vector3(0, 0, -5), world.scene);
        first.outputRenderTarget = world.name(new RenderTargetTexture("first output", 32, world.scene), "first output");
        world.camera = new FreeCamera("camera", new Vector3(0, 0, -5), world.scene);
        world.camera.customRenderTargets.push(world.auxiliary);
        world.scene.activeCameras = [first, world.camera];
    },
    "a render target, after a camera that renders into the canvas": (world) => {
        const first = new FreeCamera("first", new Vector3(0, 0, -5), world.scene);
        world.camera = new FreeCamera("camera", new Vector3(0, 0, -5), world.scene);
        world.camera.customRenderTargets.push(world.auxiliary);
        world.output = world.name(new RenderTargetTexture("output", 32, world.scene), "output");
        world.camera.outputRenderTarget = world.output;
        world.target = "output";
        world.scene.activeCameras = [first, world.camera];
    },
    "the canvas, after another camera that renders into it": (world) => {
        const first = new FreeCamera("first", new Vector3(0, 0, -5), world.scene);
        first.customRenderTargets.push(world.auxiliary);
        world.camera = new FreeCamera("camera", new Vector3(0, 0, -5), world.scene);
        world.camera.customRenderTargets.push(world.auxiliary);
        world.scene.activeCameras = [first, world.camera];
    },
    "the canvas, through a post-process": (world) => {
        world.camera = new FreeCamera("camera", new Vector3(0, 0, -5), world.scene);
        world.camera.customRenderTargets.push(world.auxiliary);
        const postProcess = new PassPostProcess("pass", 1, world.camera);
        postProcess.onActivateObservable.add(() => {
            // the texture the post-process reads: the camera's meshes are drawn into it
            const input = postProcess.inputTexture;
            world.name({ renderTarget: input } as RenderTargetTexture, "post-process input");
        });
    },
    "a render target, through a post-process": (world) => {
        world.camera = new FreeCamera("camera", new Vector3(0, 0, -5), world.scene);
        world.camera.customRenderTargets.push(world.auxiliary);
        world.output = world.name(new RenderTargetTexture("output", 32, world.scene), "output");
        world.camera.outputRenderTarget = world.output;
        world.target = "output";
        const postProcess = new PassPostProcess("pass", 1, world.camera);
        postProcess.onActivateObservable.add(() => {
            world.name({ renderTarget: postProcess.inputTexture } as RenderTargetTexture, "post-process input");
        });
    },
    // A rig as WebXR builds it on WebGPU: each eye renders into an array layer of a projection layer through a target of its
    // own, and the layer's clear observer clears both eyes (the scene skips the right one)
    "the layers of a WebXR projection layer (WebGPU)": (world) => {
        const { engine, scene } = world;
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
            camera.outputRenderTarget = world.name(provider.getRenderTargetTextureForView({ eye } as XRView)!, eye);
            return camera;
        });
        head.customRenderTargets.push(world.auxiliary);
        scene.activeCamera = head;
        world.camera = head._rigCameras[0];
        world.output = head._rigCameras[0].outputRenderTarget;
        world.target = "left";
    },
    "a multiview render target": (world) => {
        const { scene } = world;
        world.engine.getCaps().multiview = true;
        const head = new FreeCamera("head", new Vector3(0, 0, -5), scene);
        head.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        head._rigCameras = [-1, 1].map((side, index) => {
            const eye = new TargetCamera(`eye${index}`, new Vector3(side * 0.032, 0, -5), scene);
            eye.isRigCamera = true;
            eye.rigParent = head;
            return eye;
        });
        world.output = world.name(new MultiviewRenderTarget(scene, { width: 32, height: 32 }), "multiview");
        head.outputRenderTarget = world.output;
        head._renderingMultiview = true;
        head.customRenderTargets.push(world.auxiliary);
        scene.activeCamera = head;
        world.camera = head;
        world.target = "multiview";
    },
};

// The hooks an application has between the moment a scene clears a camera's target and the camera's first draw, and a few after
const Hooks: { [name: string]: (world: IWorld) => Observable<any> | ((callback: () => void) => void) } = {
    "the camera's view matrix observers": (world) => {
        // the camera moves: its matrices are computed again in each frame
        world.scene.onBeforeRenderObservable.add(() => (world.camera.position.x += 0.001));
        return world.camera.onViewMatrixChangedObservable;
    },
    "the camera's projection matrix observers": (world) => {
        world.scene.onBeforeRenderObservable.add(() => (world.camera.fov += 0.001));
        return world.camera.onProjectionMatrixChangedObservable;
    },
    onBeforeCameraRenderObservable: (world) => world.scene.onBeforeCameraRenderObservable,
    onBeforeActiveMeshesEvaluationObservable: (world) => world.scene.onBeforeActiveMeshesEvaluationObservable,
    onAfterActiveMeshesEvaluationObservable: (world) => world.scene.onAfterActiveMeshesEvaluationObservable,
    onBeforeParticlesRenderingObservable: (world) => world.scene.onBeforeParticlesRenderingObservable,
    onAfterParticlesRenderingObservable: (world) => world.scene.onAfterParticlesRenderingObservable,
    "a mesh's world matrix observers, in the evaluation of the active meshes": (world) => {
        world.scene.onBeforeRenderObservable.add(() => (world.box.position.x += 0.001));
        return world.box.onAfterWorldMatrixUpdateObservable;
    },
    "the scene's LOD selector": (world) => (callback) => {
        world.scene.customLODSelector = (mesh) => {
            callback();
            return mesh;
        };
    },
    onBeforeRenderTargetsRenderObservable: (world) => world.scene.onBeforeRenderTargetsRenderObservable,
    "the view matrix observers of a render target's own camera": (world) => {
        const own = new FreeCamera("own", new Vector3(0, 1, -5), world.scene);
        world.auxiliary.activeCamera = own;
        world.scene.onBeforeRenderObservable.add(() => (own.position.x += 0.001));
        return own.onViewMatrixChangedObservable;
    },
    "a render target's onBeforeBindObservable": (world) => world.auxiliary.onBeforeBindObservable,
    "a render target's onClearObservable": (world) => world.auxiliary.onClearObservable,
    "a render target's onBeforeRenderObservable": (world) => world.auxiliary.onBeforeRenderObservable,
    "a render target's render list predicate": (world) => (callback) => {
        world.auxiliary.renderList = null;
        world.auxiliary.renderListPredicate = () => {
            callback();
            return true;
        };
    },
    "a render target's object renderer's onInitRenderingObservable": (world) => (world.auxiliary as any)._objectRenderer.onInitRenderingObservable,
    "a render target's object renderer's onBeforeRenderingManagerRenderObservable": (world) => (world.auxiliary as any)._objectRenderer.onBeforeRenderingManagerRenderObservable,
    "a mesh's onBeforeRenderObservable, in a render target's pass and in the camera's": (world) => world.box.onBeforeRenderObservable,
    "a material's onBindObservable, in a render target's pass and in the camera's": (world) => world.box.material!.onBindObservable,
    "a render target's object renderer's onFinishRenderingObservable": (world) => (world.auxiliary as any)._objectRenderer.onFinishRenderingObservable,
    "a render target's onAfterRenderObservable": (world) => world.auxiliary.onAfterRenderObservable,
    "a render target's onAfterUnbindObservable": (world) => world.auxiliary.onAfterUnbindObservable,
    "an effect layer's main texture's onBeforeBindObservable": (world) => CreateGlowLayer(world).mainTexture.onBeforeBindObservable,
    "a glow layer's main texture's onAfterUnbindObservable": (world) => CreateGlowLayer(world).mainTexture.onAfterUnbindObservable,
    "a highlight layer's onBeforeBlurObservable": (world) => CreateHighlightLayer(world).onBeforeBlurObservable,
    "a highlight layer's onAfterBlurObservable": (world) => CreateHighlightLayer(world).onAfterBlurObservable,
    onAfterRenderTargetsRenderObservable: (world) => world.scene.onAfterRenderTargetsRenderObservable,
    onBeforeDrawPhaseObservable: (world) => world.scene.onBeforeDrawPhaseObservable,
    onBeforeRenderingGroupObservable: (world) => world.scene.onBeforeRenderingGroupObservable,
    onAfterDrawPhaseObservable: (world) => world.scene.onAfterDrawPhaseObservable,
    onAfterCameraRenderObservable: (world) => world.scene.onAfterCameraRenderObservable,
};

function CreateGlowLayer(world: IWorld): GlowLayer {
    const layer = new GlowLayer("glow", world.scene, { mainTextureFixedSize: 16, blurKernelSize: 8 });
    (world.box.material as StandardMaterial).emissiveColor = Color3.Red();
    world.name(layer.mainTexture, "glow");
    return layer;
}

function CreateHighlightLayer(world: IWorld): HighlightLayer {
    const layer = new HighlightLayer("highlight", world.scene, { mainTextureFixedSize: 16, blurTextureSizeRatio: 1 });
    layer.addMesh(world.box, Color3.Red());
    world.name(layer.mainTexture, "highlight");
    return layer;
}

// HighlightLayer does not support multiview rendering and is intentionally skipped for multiview cameras.
const NonMultiviewHooks = new Set(["a highlight layer's onBeforeBlurObservable", "a highlight layer's onAfterBlurObservable"]);

// What a hook does
const Actions: { [name: string]: (world: IWorld) => void } = {
    "draws nothing": () => {},
    "draws into the bound target": (world) => world.paint("hook"),
    "binds the camera's target and draws into it": (world) => {
        world.scene._bindFrameBuffer(world.scene.activeCamera, false);
        world.paint("hook");
    },
    "clears the bound target": (world) => world.engine.clear(new Color4(1, 0, 0, 1), true, true, true),
    "binds the camera's target and clears its depth": (world) => {
        world.scene._bindFrameBuffer(world.scene.activeCamera, false);
        world.engine.clear(null, false, true, false);
    },
    "samples the camera's target": (world) => {
        if (world.output) {
            world.sample(world.output);
        } else {
            world.sample(world.auxiliary);
        }
    },
    "renders another render target": (world) => {
        const scene = world.scene;
        let other = scene.getMeshByName("other screen")?.metadata as RenderTargetTexture;
        if (!other) {
            other = world.name(new RenderTargetTexture("other", 16, scene), "other");
            other.renderList = [world.box];
            CreateBox("other screen", { size: 0.01 }, scene).metadata = other;
        }
        if (!other._isRendering) {
            other._isRendering = true;
            const camera = scene.activeCamera;
            other.render();
            scene.activeCamera = camera;
            other._isRendering = false;
        }
    },
};

declare module "core/Materials/Textures/renderTargetTexture" {
    interface RenderTargetTexture {
        _isRendering?: boolean;
    }
}

async function RunAsync(target: string, hook: string | null, action: string | null, lazy: boolean, customize?: (world: IWorld) => void): Promise<IFrame> {
    const world = CreateWorld(lazy);
    Targets[target](world);
    customize?.(world);
    if (hook && action) {
        const act = () => {
            world.frame.fired++;
            Actions[action](world);
        };
        const installed = Hooks[hook](world);
        if (typeof installed === "function") {
            installed(act);
        } else {
            installed.add(act);
        }
    }
    return await RenderFrameAsync(world);
}

// The position of the first event that matches, or -1
function IndexOf(events: string[], pattern: RegExp): number {
    return events.findIndex((event) => pattern.test(event));
}

describe("Lazy clear of a camera's target", () => {
    afterEach(() => {
        for (const engine of Engines.splice(0)) {
            for (const scene of engine.scenes.slice()) {
                scene.dispose();
            }
            engine.dispose();
        }
        vi.restoreAllMocks();
    });

    describe.each(Object.keys(Targets))("of a camera that renders into %s", (target) => {
        it("issues the clear after the render targets the camera renders first, in the pass that draws its meshes", async () => {
            const { events } = await RunAsync(target, null, null, true);
            const targetName = CreateTargetName(target);
            const clears = events.map((event, index) => (new RegExp(`^clear.* -> ${targetName}$`).test(event) ? index : -1)).filter((index) => index >= 0);

            expect(clears.length).toBeGreaterThan(0);
            // the camera's render target is rendered before the first clear
            expect(events.slice(0, clears[0])).toContain("draw mesh -> auxiliary");
            for (const clear of clears) {
                // nothing is issued for another target between a clear and the next draw into the camera's target
                const draw = events.findIndex((event, index) => index > clear && new RegExp(`^draw .* -> ${targetName}$`).test(event));
                expect(draw).toBeGreaterThan(clear);
                expect(events.slice(clear, draw).every((event) => event.endsWith(` -> ${targetName}`))).toBe(true);
            }
        });

        it("leaves in every target what issuing the clear at once leaves", async () => {
            const lazy = await RunAsync(target, null, null, true);
            const eager = await RunAsync(target, null, null, false);

            expect(lazy.contents).toEqual(eager.contents);
        });

        const hooksForTarget = target === "a multiview render target" ? Object.keys(Hooks).filter((hook) => !NonMultiviewHooks.has(hook)) : Object.keys(Hooks);
        describe.each(hooksForTarget)("when %s", (hook) => {
            it.each(Object.keys(Actions))("%s", async (action) => {
                const lazy = await RunAsync(target, hook, action, true);
                const eager = await RunAsync(target, hook, action, false);

                expect(lazy.fired).toBeGreaterThan(0);
                expect(lazy.fired).toBe(eager.fired);
                expect(lazy.contents).toEqual(eager.contents);
                expect(lazy.reads).toEqual(eager.reads);
            });
        });
    });

    function CreateTargetName(target: string): string {
        const world = CreateWorld(true);
        Targets[target](world);
        return world.target;
    }

    // What reads the camera's target without the engine (a page that reads its canvas, the browser that presents it) must find it
    // cleared once the camera has rendered, were nothing drawn into it: no draw issues the clear then
    describe.each(["the canvas", "a render target", "the layers of a WebXR projection layer (WebGPU)", "a multiview render target"])(
        "of a camera that draws nothing into %s",
        (target) => {
            const empty = (world: IWorld) => {
                world.box.setEnabled(false);
            };

            it.each(["onAfterDrawPhaseObservable", "onAfterCameraRenderObservable"])("is issued when the camera has rendered: %s finds the target cleared", async (hook) => {
                const peek = (world: IWorld) => {
                    empty(world);
                    (world.scene[hook as "onAfterCameraRenderObservable"] as Observable<any>).add(() => world.peek());
                };
                const lazy = await RunAsync(target, null, null, true, peek);
                const eager = await RunAsync(target, null, null, false, peek);

                expect(lazy.reads.length).toBeGreaterThan(0);
                expect(lazy.reads).toEqual(eager.reads);
                expect(lazy.contents).toEqual(eager.contents);
            });

            it("is issued when the scene has rendered, without the engine ending the frame", async () => {
                const lazyWorld = CreateWorld(true);
                const eagerWorld = CreateWorld(false);
                for (const world of [lazyWorld, eagerWorld]) {
                    Targets[target](world);
                    empty(world);
                    world.scene.render();
                    world.frame.contents = {};
                    world.scene.render();
                }

                expect(lazyWorld.engine._lazyClearPending).toBe(false);
                expect(lazyWorld.frame.contents[lazyWorld.target]).toBeDefined();
                expect(lazyWorld.frame.contents).toEqual(eagerWorld.frame.contents);
            });
        }
    );

    it("is recorded by default for a render target, and not for the canvas: a page may read the canvas without the engine", async () => {
        const engine = new NullEngine();
        Engines.push(engine);
        expect(engine.lazyClear).toBe(true);
        expect(engine.lazyCanvasClear).toBe(false);

        // a hook that reads the canvas between the camera's clear and its first draw finds it cleared, as it did before
        const defaults = (world: IWorld) => {
            world.engine.lazyCanvasClear = false;
            world.auxiliary.onAfterRenderObservable.add(() => world.peek());
        };
        const lazy = await RunAsync("the canvas", null, null, true, defaults);
        const eager = await RunAsync("the canvas", null, null, false, defaults);
        expect(lazy.reads.length).toBeGreaterThan(0);
        expect(lazy.reads).toEqual(eager.reads);
        expect(lazy.events).toEqual(eager.events);

        // the clear of a render target is still issued after the render targets the camera renders first
        const output = await RunAsync("a render target", null, null, true, (world) => (world.engine.lazyCanvasClear = false));
        const targetName = CreateTargetName("a render target");
        const clear = IndexOf(output.events, new RegExp(`^clear.* -> ${targetName}$`));
        expect(clear).toBeGreaterThan(output.events.indexOf("draw mesh -> auxiliary"));
        expect(output.events[clear + 1]).toBe(`draw mesh -> ${targetName}`);
    });

    it("is issued when the scene has rendered, for a camera that is not rendered", async () => {
        const skip = (world: IWorld) => {
            world.camera._skipRendering = true;
            world.scene.onAfterRenderObservable.add(() => world.peek());
        };
        const lazy = await RunAsync("the canvas", null, null, true, skip);
        const eager = await RunAsync("the canvas", null, null, false, skip);

        expect(lazy.reads).toEqual(eager.reads);
        expect(lazy.reads[0]).toContain("cleared");
    });

    it("issues at once the clear that starts a frame when the engine asks for it (a WebGL canvas)", async () => {
        const eagerFrame = (world: IWorld) => {
            vi.spyOn(world.engine, "_canDeferFrameClear").mockReturnValue(false);
        };
        const lazy = await RunAsync("the canvas", null, null, true, eagerFrame);
        const eager = await RunAsync("the canvas", null, null, false);

        expect(lazy.events).toEqual(eager.events);
        expect(lazy.events[0]).toMatch(/^clear.* -> canvas$/);

        // the clears of the cameras that follow are still recorded
        const second = await RunAsync("the canvas, after another camera that renders into it", null, null, true, eagerFrame);
        const clear = second.events.findIndex((event) => event === "clear depth stencil -> canvas");
        expect(second.events[clear - 1]).toBe("draw mesh -> auxiliary");
        expect(second.events[clear + 1]).toBe("draw mesh -> canvas");
    });

    it("issues at once the clear of the canvas of a frame rendered by a rig: its cameras render into other targets", async () => {
        // every clear issued lazily is then issued with its target bound: none needs a render pass of its own
        const bound: boolean[] = [];
        const spy = (world: IWorld) => {
            const issueLazyClear = (world.engine as any)._issueLazyClear;
            (world.engine as any)._issueLazyClear = function (this: NullEngine, target: unknown, isBound: boolean, ...args: unknown[]) {
                bound.push(isBound);
                issueLazyClear.call(this, target, isBound, ...args);
            };
        };
        const lazy = await RunAsync("the layers of a WebXR projection layer (WebGPU)", null, null, true, spy);

        expect(lazy.events[0]).toMatch(/^clear.* -> canvas$/);
        expect(bound.length).toBeGreaterThan(0);
        expect(bound).not.toContain(false);
    });

    it("is issued when the camera has rendered, were its last post-process not ready to draw into its target", async () => {
        const notReady = (world: IWorld) => {
            const postProcess = world.camera._postProcesses[0]!;
            vi.spyOn(postProcess, "apply").mockReturnValue(null);
            world.scene.onAfterCameraRenderObservable.add(() => world.peek());
        };
        const lazy = await RunAsync("the canvas, through a post-process", null, null, true, notReady);
        const eager = await RunAsync("the canvas, through a post-process", null, null, false, notReady);

        expect(lazy.reads.length).toBeGreaterThan(0);
        expect(lazy.reads).toEqual(eager.reads);
        expect(lazy.contents).toEqual(eager.contents);
    });

    describe("with the render targets a scene renders for a camera", () => {
        const RenderTargets: { [name: string]: (world: IWorld) => string } = {
            "a shadow map": (world) => {
                const light = new DirectionalLight("light", new Vector3(0, -1, 1), world.scene);
                const shadows = new ShadowGenerator(16, light);
                shadows.addShadowCaster(world.box);
                world.box.receiveShadows = true;
                world.name(shadows.getShadowMap()!, "shadows");
                return "shadows";
            },
            "a mirror": (world) => {
                const mirror = new MirrorTexture("mirror", 16, world.scene);
                mirror.mirrorPlane = new Plane(0, -1, 0, -2);
                mirror.renderList = [world.box];
                (world.box.material as StandardMaterial).reflectionTexture = mirror;
                world.name(mirror, "mirror");
                return "mirror";
            },
            "a reflection probe": (world) => {
                const probe = new ReflectionProbe("probe", 16, world.scene);
                probe.renderList!.push(world.box);
                (world.box.material as StandardMaterial).reflectionTexture = probe.cubeTexture;
                world.name(probe.cubeTexture, "probe");
                return "probe";
            },
            "an effect layer": (world) => {
                CreateGlowLayer(world);
                return "glow";
            },
            "a highlight layer": (world) => {
                CreateHighlightLayer(world);
                return "highlight";
            },
        };

        describe.each(Object.keys(RenderTargets))("%s", (renderTarget) => {
            // HighlightLayer does not support multiview rendering and is intentionally skipped for multiview cameras.
            const targetsForRenderTarget =
                renderTarget === "a highlight layer"
                    ? ["the canvas", "a render target", "the layers of a WebXR projection layer (WebGPU)"]
                    : ["the canvas", "a render target", "the layers of a WebXR projection layer (WebGPU)", "a multiview render target"];
            it.each(targetsForRenderTarget)("clears %s after it, and leaves in every target what issuing the clear at once leaves", async (target) => {
                let name = "";
                const customize = (world: IWorld) => {
                    world.camera.customRenderTargets.length = 0;
                    world.scene.activeCamera!.customRenderTargets.length = 0;
                    name = RenderTargets[renderTarget](world);
                };
                const lazy = await RunAsync(target, null, null, true, customize);
                const eager = await RunAsync(target, null, null, false, customize);
                const targetName = CreateTargetName(target);

                expect(lazy.contents).toEqual(eager.contents);
                expect(lazy.contents[name] !== undefined || Object.keys(lazy.contents).some((key) => key.startsWith(`${name} layer `))).toBe(true);

                const events = lazy.events;
                const clear = IndexOf(events, new RegExp(`^clear.* -> ${targetName}$`));
                const rendered = IndexOf(events, new RegExp(` -> ${name}`));
                expect(rendered).toBeGreaterThan(-1);
                expect(clear).toBeGreaterThan(rendered);
                // issuing the clear at once clears the target first
                const eagerEvents = eager.events;
                expect(IndexOf(eagerEvents, new RegExp(`^clear.* -> ${targetName}$`))).toBeLessThan(IndexOf(eagerEvents, new RegExp(` -> ${name}`)));
            });
        });
    });
});
