import { describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Logger } from "core/Misc/logger";
import { DepthPeelingRenderer } from "core/Rendering/depthPeelingRenderer";
import "core/Rendering/prePassRendererSceneComponent";
import { Scene } from "core/scene";

describe("DepthPeelingRenderer", () => {
    it("can be disposed when it could not enable the prepass renderer", () => {
        // The NullEngine has no draw buffers: the prepass renderer is not supported, the constructor warns and stops before creating
        // its textures
        const engine = new NullEngine();
        expect(engine.getCaps().drawBuffersExtension).toBe(false);
        // the draw buffer layouts the renderer builds first need a GL context
        (engine as unknown as { buildTextureLayout: () => number[] }).buildTextureLayout = () => [];
        const scene = new Scene(engine);
        const { Warn: warn, Error: error } = Logger;
        const messages: string[] = [];
        Logger.Warn = Logger.Error = (message: string) => messages.push(message);
        try {
            const renderer = new DepthPeelingRenderer(scene);
            expect(messages.some((message) => message.includes("PrePassRenderer needs WebGL 2 support"))).toBe(true);
            expect(messages.some((message) => message.includes("could not enable PrePass"))).toBe(true);
            expect(scene.prePassRenderer).toBeNull();

            expect(() => renderer.dispose()).not.toThrow();
        } finally {
            Logger.Warn = warn;
            Logger.Error = error;
            engine.dispose();
        }
    });
});
