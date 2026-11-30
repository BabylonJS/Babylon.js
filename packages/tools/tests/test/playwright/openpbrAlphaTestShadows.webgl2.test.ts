import { test } from "@playwright/test";
import { expectOpenPBRAlphaTest, renderOpenPBRAlphaTestAsync } from "./openpbrAlphaTestShadows.shared";

test("alpha-tested OpenPBRMaterial cuts out the same half in its color, shadow and depth passes", async ({ page }) => {
    const results = await renderOpenPBRAlphaTestAsync(page, "webgl2");
    test.skip(!!results.unsupported, results.unsupported);
    expectOpenPBRAlphaTest(results);
});
