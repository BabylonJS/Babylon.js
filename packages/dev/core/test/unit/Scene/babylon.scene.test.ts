import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { Color4 } from "core/Maths/math.color";
import { NullEngine } from "core/Engines/nullEngine";
import { Mesh } from "core/Meshes";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { Viewport } from "core/Maths/math.viewport";
import { Tags } from "core/Misc";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { vi } from "vitest";

describe("Babylon Scene", () => {
    let subject: Engine;
    let scene: Scene;

    beforeEach(function () {
        subject = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(subject);
    });

    it("sizes the first post-process from each camera output and falls back to the canvas", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const postProcess = new PassPostProcess("half", 0.5, camera);
        const output = new RenderTargetTexture("camera output", { width: 96, height: 128 }, scene);
        camera.outputRenderTarget = output;
        scene.render();
        expect([postProcess.width, postProcess.height]).toEqual([48, 64]);

        output.resize({ width: 160, height: 192 });
        scene.render();
        expect([postProcess.width, postProcess.height]).toEqual([80, 96]);

        camera.outputRenderTarget = null;
        scene.render();
        expect([postProcess.width, postProcess.height]).toEqual([128, 128]);
    });

    describe("keeps at least one pixel on each axis of a ratio-scaled first post-process", () => {
        // [output (null: the 256x256 canvas), ratio, viewport width (with adaptScaleToCurrentViewport), expected texture size]
        const cases: [string, { width: number; height: number } | null, number, number | null, number[]][] = [
            ["a 1-pixel wide output", { width: 1, height: 128 }, 0.5, null, [1, 64]],
            ["a 1-pixel high output", { width: 128, height: 1 }, 0.5, null, [64, 1]],
            ["a 1x1 output", { width: 1, height: 1 }, 0.25, null, [1, 1]],
            ["a 3x5 output at a small ratio", { width: 3, height: 5 }, 0.1, null, [1, 1]],
            ["a regular output", { width: 96, height: 128 }, 0.5, null, [48, 64]],
            ["the canvas", null, 0.5, null, [128, 128]],
            ["the canvas through a thin viewport", null, 0.5, 0.001, [1, 128]],
        ];
        for (const [name, outputSize, ratio, viewportWidth, expected] of cases) {
            for (const pixelPerfect of [false, true]) {
                it(`${name} at ratio ${ratio}${pixelPerfect ? ", in pixel-perfect mode" : ""}`, () => {
                    const camera = new FreeCamera("camera", Vector3.Zero(), scene);
                    const postProcess = new PassPostProcess("scaled", ratio, camera);
                    postProcess.enablePixelPerfectMode = pixelPerfect;
                    if (viewportWidth !== null) {
                        camera.viewport = new Viewport(0, 0, viewportWidth, 1);
                        postProcess.adaptScaleToCurrentViewport = true;
                    }
                    if (outputSize) {
                        camera.outputRenderTarget = new RenderTargetTexture("camera output", outputSize, scene);
                    }
                    const created: { width: number; height: number }[] = [];
                    const createRenderTargetTexture = subject.createRenderTargetTexture.bind(subject);
                    vi.spyOn(subject, "createRenderTargetTexture").mockImplementation((size: any, options: any) => {
                        created.push({ width: size.width, height: size.height });
                        return createRenderTargetTexture(size, options);
                    });
                    const bindFramebuffer = vi.spyOn(subject, "bindFramebuffer");

                    scene.render();

                    expect([postProcess.width, postProcess.height]).toEqual(expected);
                    expect(created).toEqual([{ width: expected[0], height: expected[1] }]);
                    const binds = bindFramebuffer.mock.calls.filter((call) => call[0] === postProcess.inputTexture);
                    expect(binds.length).toBe(1);
                    // in pixel-perfect mode, the viewport it binds covers the scaled size of the output (not reduced by the viewport), of at least one pixel
                    const pixelPerfectViewport = viewportWidth === null ? expected : [128, 128];
                    expect([binds[0][2], binds[0][3]]).toEqual(pixelPerfect ? pixelPerfectViewport : [undefined, undefined]);
                });
            }
        }
    });

    it("Tags", () => {
        const mesh1 = new Mesh("mesh1", scene);
        Tags.AddTagsTo(mesh1, "tag1 tag2");

        const mesh2 = new Mesh("mesh2", scene);
        Tags.AddTagsTo(mesh2, "tag1 tag3");

        const getByTags1 = scene.getMeshesByTags("tag1");
        expect(getByTags1).toEqual([mesh1, mesh2]);

        const getByTags2 = scene.getMeshesByTags("tag2");
        expect(getByTags2).toEqual([mesh1]);

        const getByTags3 = scene.getMeshesByTags("tag1", (mesh) => mesh.name === "mesh2");
        expect(getByTags3).toEqual([mesh2]);
    });

    it("Restores the first of the active cameras with its render pass", () => {
        const first = new FreeCamera("first", Vector3.Zero(), scene);
        const second = new FreeCamera("second", Vector3.Zero(), scene);
        scene.activeCameras = [first, second];
        // The first frame leaves the second camera active, with its render pass, so the next frame restores the first camera.
        scene.render();

        // Observers of the camera change, which can read pass-specific state such as materials, see the restored camera's render pass.
        const passes: number[] = [];
        scene.onActiveCameraChanged.add(() => {
            if (scene.activeCamera === first) {
                passes.push(subject.currentRenderPassId);
            }
        });
        scene.render();

        expect(first.renderPassId).not.toBe(second.renderPassId);
        expect(passes).toEqual([first.renderPassId]);
    });

    it("Clears the output render target of a camera that a render target makes first, when the camera change moves it to second place", () => {
        const first = new FreeCamera("first", Vector3.Zero(), scene);
        const added = new FreeCamera("added", Vector3.Zero(), scene);
        first.outputRenderTarget = new RenderTargetTexture("firstOutput", 16, scene);
        const output = new RenderTargetTexture("addedOutput", 16, scene);
        output.clearColor = new Color4(1, 0, 1, 1);
        added.outputRenderTarget = output;
        scene.activeCameras = [first];
        scene.render();
        // The added camera's output render target is marked as cleared by an earlier frame, and the camera is not active when the next frame starts.
        output._cleared = true;

        // A render target makes the added camera the first one, and an observer of the camera change puts it back in second place.
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        scene.customRenderTargets.push(target);
        target.onAfterRenderObservable.addOnce(() => {
            scene.activeCameras = [added];
        });
        scene.onActiveCameraChanged.add(() => {
            if (scene.activeCamera === added) {
                scene.activeCameras = [first, added];
            }
        });
        const clears: boolean[] = [];
        const clear = subject.clear;
        subject.clear = (color, backBuffer, depth, stencil) => {
            if (color === output.clearColor) {
                clears.push(backBuffer);
            }
            clear.call(subject, color, backBuffer, depth, stencil);
        };
        scene.render();

        // The added camera draws second, and clears the color of its output render target.
        expect(clears).toEqual([true]);
    });

    it("Draws the active cameras that an observer sets after a camera draws", () => {
        const first = new FreeCamera("first", Vector3.Zero(), scene);
        const second = new FreeCamera("second", Vector3.Zero(), scene);
        const replacing = new FreeCamera("replacing", Vector3.Zero(), scene);
        scene.activeCameras = [first, second];
        scene.onAfterRenderCameraObservable.addOnce(() => {
            scene.activeCameras = [first, replacing];
        });
        const drawn: string[] = [];
        scene.onBeforeCameraRenderObservable.add((camera) => {
            drawn.push(camera.name);
        });

        scene.render();

        expect(drawn).toEqual(["first", "replacing"]);
    });

    it("Checks the readiness of the material that a camera with an output render target draws with", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const output = new RenderTargetTexture("output", 16, scene);
        camera.outputRenderTarget = output;
        const box = CreateBox("box", {}, scene);
        const ready = new StandardMaterial("ready", scene);
        vi.spyOn(ready, "isReadyForSubMesh").mockReturnValue(true);
        box.material = ready;
        expect(scene.isReady(false)).toBe(true);

        // The camera draws to its output render target with another material, which is not ready.
        const unready = new StandardMaterial("unready", scene);
        vi.spyOn(unready, "isReadyForSubMesh").mockReturnValue(false);
        output.setMaterialForRendering(box, unready);

        expect(camera.renderPassId).not.toBe(output.renderPassId);
        expect(scene.isReady(false)).toBe(false);
    });

    describe("isReady with customRenderTargets", () => {
        it("should return false when a custom RTT is not ready for rendering", () => {
            const rtt = new RenderTargetTexture("testRTT", 256, scene);
            vi.spyOn(rtt, "isReadyForRendering").mockReturnValue(false);
            scene.customRenderTargets.push(rtt);

            expect(scene.isReady(true)).toBe(false);
        });

        it("should return true when a custom RTT is ready for rendering", () => {
            const rtt = new RenderTargetTexture("testRTT", 256, scene);
            vi.spyOn(rtt, "isReadyForRendering").mockReturnValue(true);
            scene.customRenderTargets.push(rtt);

            expect(scene.isReady(true)).toBe(true);
        });

        it("should not check custom RTTs when checkRenderTargets is false", () => {
            const rtt = new RenderTargetTexture("testRTT", 256, scene);
            const spy = vi.spyOn(rtt, "isReadyForRendering").mockReturnValue(false);
            scene.customRenderTargets.push(rtt);

            expect(scene.isReady(false)).toBe(true);
            expect(spy).not.toHaveBeenCalled();
        });
    });
});
