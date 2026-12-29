import { test } from "@playwright/test";
import { expectGaussianSplattingAxes, renderGaussianSplattingAxesAsync } from "./gaussianSplattingAxes.shared";

test("Gaussian splats that are a circle or stretched horizontally on screen are drawn with the right axes", async ({ page }) => {
    expectGaussianSplattingAxes(await renderGaussianSplattingAxesAsync(page, "webgpu"));
});
