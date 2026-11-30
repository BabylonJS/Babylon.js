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
