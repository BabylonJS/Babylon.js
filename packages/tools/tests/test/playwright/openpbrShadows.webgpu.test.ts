import { test } from "@playwright/test";
import { expectOpenPBRShadows, renderOpenPBRShadowsAsync } from "./openpbrShadows.shared";

test("OpenPBRMaterial receives every kind of shadow as PBRMaterial does", async ({ page }) => {
    expectOpenPBRShadows(await renderOpenPBRShadowsAsync(page, "webgpu"));
});
