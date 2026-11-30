import { test } from "@playwright/test";
import { expectDepthAlphaTest, renderDepthAlphaTestAsync } from "./depthAlphaTest.shared";

// The nightly suites run these tests against the published build on the production CDN, which does not have this fix yet.
test.skip(!!process.env.CDN_BASE_URL?.startsWith("https://cdn.babylonjs.com"), "Tests a fix that is not in the published build yet");

test("the depth renderer and the geometry buffer renderer cut out an alpha-tested mesh as its color pass does", async ({ page }) => {
    const results = await renderDepthAlphaTestAsync(page, "webgpu");
    test.skip(!!results.unsupported, results.unsupported);
    expectDepthAlphaTest(results);
});
