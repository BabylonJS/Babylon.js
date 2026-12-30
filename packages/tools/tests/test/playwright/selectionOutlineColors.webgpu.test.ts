import { test } from "@playwright/test";
import { expectSelectionOutlineColors, renderSelectionOutlineColorsAsync } from "./selectionOutlineColors.shared";

test("the selection outline layer outlines each selection in the color of its color index", async ({ page }) => {
    const results = await renderSelectionOutlineColorsAsync(page, "webgpu");
    expectSelectionOutlineColors(results);
});
