import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";

import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";

// A rig as WebXR builds it without multiview: each eye renders into a target of its own (a layer's sub-image), and the
// render targets of the scene's camera (shadow maps, a refraction background) render for each eye before it.
describe("Clear of a camera's target", () => {
    let engine: NullEngine;
    let scene: Scene;
    let events: string[];
    let eyes: TargetCamera[];
    let background: RenderTargetTexture;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        const parent = new FreeCamera("head", new Vector3(0, 0, -5), scene);
        parent.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        eyes = ["left", "right"].map((name, index) => {
            const eye = new TargetCamera(name, new Vector3(index ? 0.032 : -0.032, 0, -5), scene);
            eye.isRigCamera = true;
            eye.rigParent = parent;
            eye.outputRenderTarget = new RenderTargetTexture(`${name} target`, 32, scene);
            return eye;
        });
        parent._rigCameras = eyes;
        scene.activeCamera = parent;
        const box = CreateBox("box", { size: 1 }, scene);
        box.material = new StandardMaterial("material", scene);
        background = new RenderTargetTexture("background", 32, scene);
        background.renderList = [box];
        parent.customRenderTargets.push(background);

        events = [];
        const clear = engine.clear.bind(engine);
        engine.clear = (color, backBuffer, depth, stencil) => {
            const eye = eyes.find((eye) => eye.outputRenderTarget!.renderTarget === engine._currentRenderTarget);
            if (eye) {
                events.push(`clear ${eye.name}`);
            }
            clear(color, backBuffer, depth, stencil);
        };
        background.onBeforeBindObservable.add(() => events.push(`render background for ${scene.activeCamera!.name}`));
        scene.onBeforeDrawPhaseObservable.add(() => events.push(`draw ${scene.activeCamera!.name}`));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function RenderFrame(): string[] {
        scene.render();
        events.length = 0;
        scene.render();
        return events;
    }

    it("comes after the camera's render targets, so they do not end its render pass", () => {
        expect(RenderFrame()).toEqual(["render background for left", "clear left", "draw left", "render background for right", "clear right", "draw right"]);
    });

    it("comes before the camera's draws when no render target renders", () => {
        background.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
        scene.render();

        expect(RenderFrame()).toEqual(["clear left", "draw left", "clear right", "draw right"]);
    });
});
