import { VRCameraMetrics } from "core/Cameras/VR/vrCameraMetrics";
import { VRDeviceOrientationFreeCamera } from "core/Cameras/VR/vrDeviceOrientationFreeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { vi } from "vitest";

import "core/Engines/Extensions/engine.multiview";
import "core/Shaders/vrMultiviewToSingleview.fragment";

// a VR rig rendered in multiview, then copied to each eye by the eye's first post-process
describe("Scene rendering a multiview camera to single views", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 256, renderHeight: 128, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine.getCaps().multiview = true;
        // the null engine has no multiview targets: a regular target stands for one
        (engine as any).createMultiviewRenderTargetTexture = (width: number, height: number) => engine.createRenderTargetTexture({ width, height }, {});
        (engine as any).bindMultiviewFramebuffer = () => {};
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // [eye outputs (null: the canvas)]
    const cases: [string, ({ width: number; height: number } | null)[]][] = [
        ["eyes rendering to the canvas (unchanged)", [null, null]],
        [
            "eyes rendering to their own targets",
            [
                { width: 96, height: 64 },
                { width: 96, height: 64 },
            ],
        ],
        [
            "eyes rendering to targets of different sizes",
            [
                { width: 96, height: 64 },
                { width: 80, height: 48 },
            ],
        ],
    ];

    for (const [name, outputs] of cases) {
        it(`sizes the first post-process of each eye from the eye's output, and renders into it: ${name}`, () => {
            const metrics = VRCameraMetrics.GetDefault();
            metrics.multiviewEnabled = true;
            const camera = new VRDeviceOrientationFreeCamera("vr", new Vector3(0, 0, -10), scene, false, metrics);
            expect(camera._useMultiviewToSingleView).toBe(true);
            const eyes = camera._rigCameras;
            eyes.forEach((eye, i) => {
                const output = outputs[i];
                if (output) {
                    eye.outputRenderTarget = new RenderTargetTexture(eye.name + " output", output, scene);
                }
            });
            const copy = camera._rigPostProcess!;
            const scale = metrics.postProcessScaleFactor;
            // per eye: the size of the copy when it activates for the eye, then the target the eye's result goes to
            const activated: number[][] = [];
            copy.onActivateObservable.add(() => activated.push([copy.width, copy.height]));
            // the copy's effect is not compiled on the null engine: the target it would draw to is enough
            const finalizeFrame = vi.spyOn(scene.postProcessManager, "_finalizeFrame").mockImplementation(() => {});

            scene.render();

            const rendered = activated.map(([width, height], i) => ({ width, height, output: finalizeFrame.mock.calls[i][1] ?? null }));
            expect(rendered).toEqual(
                eyes.map((eye, i) => {
                    const size = outputs[i] ?? { width: 256, height: 128 };
                    return {
                        width: (size.width * scale) | 0,
                        height: (size.height * scale) | 0,
                        output: eye.outputRenderTarget ? eye.outputRenderTarget.renderTarget : null,
                    };
                })
            );
        });
    }
});
