import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Logger } from "core/Misc/logger";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("PostProcessManager with multiview render targets", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const cameraRenderingTo = (viewCount: number) => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        const renderTarget = new RenderTargetTexture("output", 64, scene);
        vi.spyOn(renderTarget, "getViewCount").mockReturnValue(viewCount);
        camera.outputRenderTarget = renderTarget;
        scene.activeCamera = camera;
        return camera;
    };

    it("warns once that the post-processes of a camera rendering to a multiview render target are not supported", () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const camera = cameraRenderingTo(2);

        // no post-process: no warning
        scene.postProcessManager._prepareFrame();
        expect(warn).not.toHaveBeenCalled();

        new PassPostProcess("pass", 1, camera);
        scene.postProcessManager._prepareFrame();
        scene.postProcessManager._prepareFrame();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain("multiview");
    });

    it("does not warn for a camera rendering to a single view render target", () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const camera = cameraRenderingTo(1);
        new PassPostProcess("pass", 1, camera);

        scene.postProcessManager._prepareFrame();

        expect(warn).not.toHaveBeenCalled();
    });
});
