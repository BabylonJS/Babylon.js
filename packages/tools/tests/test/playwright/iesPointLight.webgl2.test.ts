import { test } from "@playwright/test";
import { evaluateIESPointLightTests } from "./iesPointLight.utils";

test.describe("WebGL2", () => evaluateIESPointLightTests("webgl2"));
// The WebGL2 project runs the WebGL1 engine too: WebGL1 has no red texture format and no textureSize.
test.describe("WebGL1", () => evaluateIESPointLightTests("webgl1"));
