import { describe, it, expect } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { ReflectionProbe } from "core/Probes/reflectionProbe";
import { ReflectionProbeParse } from "core/Probes/reflectionProbe.pure";
import { Scene } from "core/scene";

describe("ReflectionProbe serialization", () => {
    it("preserves samples and refreshRate when serialized and parsed", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const probe = new ReflectionProbe("probe", 16, scene);

        probe.samples = 4;
        probe.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;

        const serialized = probe.serialize();
        expect(serialized.samples).toBe(4);
        expect(serialized.refreshRate).toBe(RenderTargetTexture.REFRESHRATE_RENDER_ONCE);

        const parsedScene = new Scene(engine);
        const parsed = ReflectionProbeParse(serialized, parsedScene, "");

        expect(parsed).not.toBeNull();
        expect(parsed!.samples).toBe(4);
        expect(parsed!.refreshRate).toBe(RenderTargetTexture.REFRESHRATE_RENDER_ONCE);

        engine.dispose();
    });

    it("keeps default samples and refreshRate when older data omits them", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const probe = new ReflectionProbe("probe", 16, scene);
        const serialized = probe.serialize();
        delete serialized.samples;
        delete serialized.refreshRate;

        const parsedScene = new Scene(engine);
        const parsed = ReflectionProbeParse(serialized, parsedScene, "");

        expect(parsed).not.toBeNull();
        expect(parsed!.samples).toBe(1);
        expect(parsed!.refreshRate).toBe(RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME);

        engine.dispose();
    });
});
