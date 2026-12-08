import { describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";

describe("Effect pipeline name", () => {
    it("is the effect's key with its lines joined by |, carriage returns included", async () => {
        const engine = new NullEngine();
        const effect = engine.createEffect(
            { vertexSource: "void main() {}", fragmentSource: "void main() {}" },
            {
                attributes: [],
                uniformsNames: [],
                samplers: [],
                defines: "#define A\r\n#define B\n#define C",
                fallbacks: null,
                onCompiled: null,
                onError: null,
            },
            engine
        );
        await new Promise<void>((resolve) => effect.executeWhenCompiled(() => resolve()));

        expect(effect.getPipelineContext()!._name).toBe("void main() {}+void main() {}@#define A\r|#define B|#define C");
        engine.dispose();
    });
});
