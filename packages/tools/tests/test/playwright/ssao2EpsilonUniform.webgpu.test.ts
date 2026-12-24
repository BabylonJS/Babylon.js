import { test } from "@playwright/test";
import { expectSsao2Epsilon, renderSsao2EpsilonAsync } from "./ssao2EpsilonUniform.shared";

test("SSAO2 binds epsilon as a uniform: a new epsilon changes the output without building a new effect", async ({ page }) => {
    const results = await renderSsao2EpsilonAsync(page, "webgpu");
    test.skip(!!results.unsupported, results.unsupported);
    expectSsao2Epsilon(results);
});
