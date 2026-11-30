import { describe, expect, it } from "vitest";
import { type Effect } from "core/Materials/effect";
import { EffectFallbacks } from "core/Materials/effectFallbacks";

describe("EffectFallbacks.reduce", () => {
    const effect = {} as Effect;

    function reduceOnce(defines: string, ...fallbackDefines: string[]) {
        const fallbacks = new EffectFallbacks();
        for (const define of fallbackDefines) {
            fallbacks.addFallback(0, define);
        }
        return fallbacks.reduce(defines, effect);
    }

    it("removes the whole directive of a define that has a value", () => {
        expect(reduceOnce("#define GREEN\n#define BROKEN 1\n", "BROKEN")).toBe("#define GREEN\n");
    });

    it("leaves a define whose name starts with the removed one", () => {
        expect(reduceOnce("#define BROKEN_EXTRA\n#define BROKEN\n#define GREEN", "BROKEN")).toBe("#define BROKEN_EXTRA\n#define GREEN");
        expect(reduceOnce("#define SHADOW10\n#define GREEN", "SHADOW1")).toBe("#define SHADOW10\n#define GREEN");
    });

    it("removes every define of the rank", () => {
        expect(reduceOnce("#define FOG\n#define GREEN\n#define POINTSIZE", "POINTSIZE", "FOG")).toBe("#define GREEN");
    });
});
