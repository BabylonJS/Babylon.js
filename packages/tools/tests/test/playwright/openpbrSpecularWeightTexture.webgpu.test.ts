import { test } from "@playwright/test";
import { evaluateOpenPBRSpecularWeightTextureTests } from "./openpbrSpecularWeightTexture.utils";

// The nightly suites load Babylon from the production CDN, which does not have this fix until the next release.
// PR builds set CDN_BASE_URL to their snapshot, where the test must run.
test.skip((process.env.CDN_BASE_URL ?? "").startsWith("https://cdn.babylonjs.com"), "Tests a fix that is not in the published build yet");

evaluateOpenPBRSpecularWeightTextureTests("webgpu");
