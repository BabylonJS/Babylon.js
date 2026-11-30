/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import { WebXRWebGPUProjectionLayerWrapper } from "core/XR/features/Layers/WebXRWebGPUProjectionLayer";
import { type WebXRSessionManager } from "core/XR/webXRSessionManager";

import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";

describe("Clear of a camera's target", () => {
    let engine: NullEngine;
    let scene: Scene;
    let events: string[];
    let targets: Map<unknown, string>;
    let background: RenderTargetTexture;

    // The name of the target bound when an event happens: a render target's name, or "canvas".
    function Bound(): string {
        return engine._currentRenderTarget ? (targets.get(engine._currentRenderTarget) ?? "another target") : "canvas";
    }

    function Name(texture: RenderTargetTexture, name: string): RenderTargetTexture {
        targets.set(texture.renderTarget, name);
        return texture;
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

        // The render targets' own clears are left out: only the clears of the cameras' targets are in question.
        vi.spyOn(engine, "clear").mockImplementation(() => {
            if (Bound() !== "background") {
                events.push(`clear ${Bound()}`);
            }
        });
        background.onBeforeBindObservable.add(() => events.push(`render background for ${scene.activeCamera!.name}`));
        scene.onBeforeDrawPhaseObservable.add(() => events.push(`draw ${scene.activeCamera!.name} into ${Bound()}`));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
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

        it("clears each eye before its draws when no render target renders", () => {
            background.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.render();

            expect(RenderFrame()).toEqual(["clear canvas", "clear left", "draw left into left", "clear right", "draw right into right"]);
        });
    });

    describe("of cameras rendering to the canvas and to a texture", () => {
        let output: RenderTargetTexture;
        let other: RenderTargetTexture;

        beforeEach(() => {
            const canvasCamera = new FreeCamera("canvas camera", new Vector3(0, 0, -5), scene);
            const textureCamera = new FreeCamera("texture camera", new Vector3(0, 0, -5), scene);
            output = Name(new RenderTargetTexture("output", 32, scene), "output");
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

        it("clears the camera's target after its render targets past observers known not to draw into it", () => {
            const observer = scene.onBeforeCameraRenderObservable.add(() => events.push(`update a texture`));
            scene._observersNotDrawingIntoCameraTarget.add(observer);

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
    });
});
