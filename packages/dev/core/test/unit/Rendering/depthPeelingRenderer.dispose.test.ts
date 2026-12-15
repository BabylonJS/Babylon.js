import { describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Logger } from "core/Misc/logger";
import { DepthPeelingRenderer } from "core/Rendering/depthPeelingRenderer";
import { Scene } from "core/scene";

describe("DepthPeelingRenderer", () => {
    it("can be disposed when it could not enable the prepass renderer", () => {
        // The NullEngine (WebGL 1) has no prepass renderer: the constructor warns and stops before creating its textures
        const engine = new NullEngine();
        // the draw buffer layouts the renderer builds first need a GL context
        (engine as unknown as { buildTextureLayout: () => number[] }).buildTextureLayout = () => [];
        const scene = new Scene(engine);
        const warn = Logger.Warn;
        const warnings: string[] = [];
        Logger.Warn = (message: string) => warnings.push(message);
        try {
            const renderer = new DepthPeelingRenderer(scene);
            expect(warnings.some((message) => message.includes("could not enable PrePass"))).toBe(true);

            expect(() => renderer.dispose()).not.toThrow();
        } finally {
            Logger.Warn = warn;
            engine.dispose();
        }
    });
});
