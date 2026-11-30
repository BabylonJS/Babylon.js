import { test } from "@playwright/test";
import { expectOpenPBRShadows, renderOpenPBRShadowsAsync } from "./openpbrShadows.shared";

// The nightly suites run these tests against the published build on the production CDN, which does not have this fix yet.
test.skip(!!process.env.CDN_BASE_URL?.startsWith("https://cdn.babylonjs.com"), "Tests a fix that is not in the published build yet");

test("OpenPBRMaterial receives every kind of shadow as PBRMaterial does", async ({ page }) => {
    expectOpenPBRShadows(await renderOpenPBRShadowsAsync(page, "webgl2"));
});
