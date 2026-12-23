import { expect, test } from "@playwright/test";
import { expectEffectFallback, renderEffectFallbackAsync } from "./effectFallbacks.shared";

test("An effect compiles without a define that a fallback removes", async ({ page }) => {
    expectEffectFallback(await renderEffectFallbackAsync(page, "webgl2"));
});

test("A GLSL ES 3 effect compiles without a define that a fallback removes, without preparing its sources again", async ({ page }) => {
    const result = await renderEffectFallbackAsync(page, "webgl2", true);
    expectEffectFallback(result);
    // WebGL leaves the conditionals of GLSL ES 3 sources to the driver, so the fallback only compiles them again with the new defines.
    expect(result.hookCalls).toEqual({ afterIncludes: 2, finalCode: 2 });
});

test("A GLSL ES 3 effect keeps a block comment that the define a fallback removes opens", async ({ page }) => {
    const result = await renderEffectFallbackAsync(page, "webgl2", true, "#define BROKEN /* breaks\nthe shader */");
    expectEffectFallback(result, ["#define BROKEN_EXTRA", "#define GREEN", "/* breaks", "the shader */"]);
});

test("A GLSL ES 3 effect compiles without a define after a block comment, which a fallback removes", async ({ page }) => {
    // The driver reads the comment as whitespace, so the directive defines BROKEN. The fallback removes the directive and keeps the comment.
    const result = await renderEffectFallbackAsync(page, "webgl2", true, "/* optional path */ #define BROKEN", "9.40.0");
    expectEffectFallback(result, ["#define BROKEN_EXTRA", "#define GREEN", "/* optional path */"]);
});
