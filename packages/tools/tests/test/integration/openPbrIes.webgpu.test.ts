import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

test("OpenPBR samples IES spot profiles with native WebGPU shaders", async ({ page }) => {
    const { baseUrl } = getGlobalConfig();
    await page.goto(baseUrl + "/empty.html");
    await page.waitForFunction(() => window.BABYLON?.OpenPBRMaterial);
    const supported = await page.evaluate(() => window.BABYLON.WebGPUEngine.IsSupportedAsync);
    test.skip(!supported, "WebGPU is not available");

    const results = await page.evaluate(async () => {
        const B = window.BABYLON;
        const canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
        const engine = new B.WebGPUEngine(canvas, { antialias: false });
        await engine.initAsync();

        try {
            const results = [];
            const falloffModes = {
                DEFAULT: B.Light.FALLOFF_DEFAULT,
                GLTF: B.Light.FALLOFF_GLTF,
                PHYSICAL: B.Light.FALLOFF_PHYSICAL,
                STANDARD: B.Light.FALLOFF_STANDARD,
            };
            const size = 32;
            for (const [mode, falloffType] of Object.entries(falloffModes)) {
                const scene = new B.Scene(engine);
                scene.clearColor.set(0, 0, 0, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -3), scene);
                camera.setTarget(B.Vector3.Zero());

                const receiver = B.MeshBuilder.CreatePlane("receiver", { size: 2 }, scene);
                const material = new B.OpenPBRMaterial("receiver", scene);
                material.specularWeight = 0;
                receiver.material = material;

                const spot = new B.SpotLight("IES spot", new B.Vector3(0, 0, -2), new B.Vector3(0, 0, 1), Math.PI / 2, 1, scene);
                spot.falloffType = falloffType;
                spot.intensity = 4;
                spot.range = 10;
                const profile = B.RawTexture.CreateRTexture(
                    new Uint8Array([255, 0]),
                    2,
                    1,
                    scene,
                    false,
                    false,
                    B.Texture.NEAREST_SAMPLINGMODE,
                    B.Constants.TEXTURETYPE_UNSIGNED_BYTE
                );
                spot.iesProfileTexture = profile;

                const target = new B.RenderTargetTexture("readback", size, scene);
                target.renderList = [receiver];
                scene.customRenderTargets.push(target);
                const renderCenter = async () => {
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                    const pixels = (await target.readPixels()) as Uint8Array;
                    return pixels[(size * (size / 2) + size / 2) * 4];
                };

                engine._device.pushErrorScope("validation");
                try {
                    await scene.whenReadyAsync(true);
                    const lit = await renderCenter();
                    // Keep the same shader and light while replacing the profile's intensity.
                    profile.update(new Uint8Array([0, 0]));
                    const dark = await renderCenter();
                    const effect = receiver.subMeshes[0].effect;
                    const error = await engine._device.popErrorScope();
                    results.push({ mode, lit, dark, shaderLanguage: effect?.shaderLanguage, defines: effect?.defines, error: error?.message });
                } finally {
                    scene.dispose();
                }
            }
            return { results, wgsl: B.ShaderLanguage.WGSL };
        } finally {
            engine.dispose();
        }
    });

    for (const { mode, lit, dark, shaderLanguage, defines, error } of results.results) {
        expect(error, mode).toBeUndefined();
        expect(shaderLanguage, mode).toBe(results.wgsl);
        expect(defines, mode).toContain("#define IESLIGHTTEXTURE0");
        if (mode === "DEFAULT") {
            expect(defines, mode).not.toContain("#define LIGHT_FALLOFF_");
        } else {
            expect(defines, mode).toContain(`#define LIGHT_FALLOFF_${mode}0`);
        }
        expect(lit, mode).toBeGreaterThan(32);
        expect(dark, mode).toBeLessThan(5);
    }
});
