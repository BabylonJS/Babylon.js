import { test } from "@playwright/test";
import { expectSelectionOutlines, renderSelectionOutlinesAsync } from "./selectionOutlineLayer.shared";

test("the selection outline layer draws antialiased outlines of the exact thickness, without gaps, dimmed where hidden", async ({ page }) => {
    const results = await renderSelectionOutlinesAsync(page, "webgl2");
    test.skip(!!results.unsupported, results.unsupported);
    expectSelectionOutlines(results);
});
