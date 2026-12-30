import { test } from "@playwright/test";
import { evaluateIESProfileTests } from "./iesProfile.utils";

test.describe("WebGL2", () => evaluateIESProfileTests("webgl2"));
// The WebGL2 project runs the WebGL1 engine too, with and without EXT_shader_texture_lod: WebGL1 has no red texture format and
// no textureSize, and reads the profile at an explicit level of detail only with the extension.
test.describe("WebGL1", () => evaluateIESProfileTests("webgl1"));
test.describe("WebGL1 without EXT_shader_texture_lod", () => evaluateIESProfileTests("webgl1-without-texture-lod"));
