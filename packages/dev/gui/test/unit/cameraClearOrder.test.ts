import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import { AdvancedDynamicTexture } from "../../src/2D/advancedDynamicTexture";

import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";

// A GUI texture updates in onBeforeCameraRenderObservable, before a camera's target is cleared when the clear is deferred past the
// camera's render targets. When it renders, it runs user code (its layout and render observers), which may draw into that target.
describe("Clear of a camera's target with a GUI texture", () => {
    let engine: NullEngine;
    let scene: Scene;
    let output: RenderTargetTexture;
    let background: RenderTargetTexture;
    let gui: AdvancedDynamicTexture;
    let events: string[];
    let camera: FreeCamera;

    function Bound(): string {
        const target = engine._currentRenderTarget;
        return target === output.renderTarget ? "output" : target === background.renderTarget ? "background" : target ? "another target" : "canvas";
    }

    // Renders a frame, then records the next one; beforeRecording runs between the two.
    function RenderFrame(beforeRecording?: () => void): string[] {
        scene.render();
        engine.endFrame();
        beforeRecording?.();
        events.length = 0;
        scene.render();
        return events;
    }

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
        // A 2D context that accepts every call.
        const context: any = new Proxy({}, { get: (target: any, key) => (key in target ? target[key] : () => ({ width: 0 })) });
        vi.spyOn(engine, "createCanvas").mockImplementation((width, height) => ({ width, height, getContext: () => context, toDataURL: vi.fn() }) as any);
        scene = new Scene(engine);
        events = [];
        camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        output = new RenderTargetTexture("output", 32, scene);
        // used by the camera alone, as a WebXR view's target is: its clear can wait for the render targets
        output._usedOnlyAsCameraOutput = true;
        camera.outputRenderTarget = output;
        const box = CreateBox("box", { size: 1 }, scene);
        box.material = new StandardMaterial("material", scene);
        background = new RenderTargetTexture("background", 32, scene);
        background.renderList = [box];
        camera.customRenderTargets.push(background);

        gui = new AdvancedDynamicTexture("gui", 64, 64, scene);
        gui.onEndRenderObservable.add(() => events.push(`GUI render observer draws into ${Bound()}`));
        vi.spyOn(engine, "clear").mockImplementation(() => {
            if (Bound() === "output") {
                events.push("clear output");
            }
        });
        // records the passes and does not draw into the camera's target
        scene._observersDrawingIntoCameraTarget.set(
            background.onBeforeBindObservable.add(() => events.push("render background")),
            () => false
        );
        scene.onBeforeDrawPhaseObservable.add(() => events.push(`draw into ${Bound()}`));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    // Scene.render clears the target of a camera that renders to a texture once first; the camera's own clear follows.
    it("is cleared before a GUI render observer runs", () => {
        camera.customRenderTargets.length = 0;

        expect(RenderFrame(() => gui.markAsDirty())).toEqual(["clear output", "clear output", "GUI render observer draws into output", "draw into output"]);
    });

    it("is cleared after the camera's render targets while the GUI texture does not render", () => {
        expect(RenderFrame()).toEqual(["clear output", "render background", "clear output", "draw into output"]);
    });

    // The GUI texture is clean when the camera's render begins; the camera's projection-change callback dirties it, between the
    // bind of the camera's target and the before-camera observers.
    // A callback that may draw keeps the clear before it, as when the camera's target was cleared first.
    it.each([
        { callback: "a callback known not to draw", registered: true, frame: ["clear output", "projection changes", "clear output"] },
        { callback: "a callback that may draw", registered: false, frame: ["clear output", "clear output", "projection changes"] },
    ])("is cleared before a GUI render observer runs when $callback dirties the GUI texture on a projection change", ({ registered, frame }) => {
        camera.customRenderTargets.length = 0;
        const observer = camera.onProjectionMatrixChangedObservable.add(() => {
            events.push("projection changes");
            gui.markAsDirty();
        });
        if (registered) {
            scene._observersDrawingIntoCameraTarget.set(observer, () => false);
        }
        // the projection is computed again in the camera's render
        scene.onBeforeRenderObservable.add(() => (camera.fov += 0.01));

        expect(RenderFrame()).toEqual([...frame, "GUI render observer draws into output", "draw into output"]);
    });
});
