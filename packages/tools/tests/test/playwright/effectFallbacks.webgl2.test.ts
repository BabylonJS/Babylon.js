import { test } from "@playwright/test";
import { expectEffectFallback, renderEffectFallbackAsync } from "./effectFallbacks.shared";

test("An effect compiles without a define that a fallback removes", async ({ page }) => {
    expectEffectFallback(await renderEffectFallbackAsync(page, "webgl2"));
});
