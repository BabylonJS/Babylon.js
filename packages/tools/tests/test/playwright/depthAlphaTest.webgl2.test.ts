import { test } from "@playwright/test";
import { expectDepthAlphaTest, renderDepthAlphaTestAsync } from "./depthAlphaTest.shared";

test("the depth renderer and the geometry buffer renderer cut out an alpha-tested mesh as its color pass does", async ({ page }) => {
    const results = await renderDepthAlphaTestAsync(page, "webgl2");
    test.skip(!!results.unsupported, results.unsupported);
    expectDepthAlphaTest(results);
});
