import { test } from "@playwright/test";
import { evaluateOpenPBRSpecularWeightTextureTests } from "./openpbrSpecularWeightTexture.utils";

// The nightly suites load Babylon from the production CDN, which does not have this fix until the next release.
test.skip(!!process.env.CDN_BASE_URL, "Tests a fix that is not in the published build yet");

evaluateOpenPBRSpecularWeightTextureTests("webgl2");
