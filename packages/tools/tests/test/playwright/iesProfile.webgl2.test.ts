import { test } from "@playwright/test";
import { evaluateIESProfileTests } from "./iesProfile.utils";

test.describe("WebGL2", () => evaluateIESProfileTests("webgl2"));
// The WebGL2 project runs the WebGL1 engine too: WebGL1 has no red texture format and no textureSize.
test.describe("WebGL1", () => evaluateIESProfileTests("webgl1"));
