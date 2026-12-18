import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { type Color3 } from "core/Maths/math.color";

// A rig rendered with multiview (OVR_multiview2) the way WebXR renders it: the parent camera renders both eyes at once into the two
// layers of its output. A glass pane refracts (without bending) a background that is red on the left of the scene and green on its
// right. Each eye must see, through the glass, the background as seen from that eye.
test("refracts the background of each eye with multiview", async ({ page }) => {
    await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

    const result = await page.evaluate(async () => {
        const BABYLON = window.BABYLON;
        const size = 64;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const engine = new BABYLON.Engine(canvas, false);
        try {
            if (!engine.getCaps().multiview) {
                return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
            }
            const scene = new BABYLON.Scene(engine);
            scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);

            // eyes 1 m apart looking along +z, with a field of view of 2 * atan(0.5)
            const projection = BABYLON.Matrix.PerspectiveFovLH(2 * Math.atan(0.5), 1, 0.1, 100);
            const parent = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
            parent.freezeProjectionMatrix(projection.clone());
            parent.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
            const eyes = [-0.5, 0.5].map((x, index) => {
                const eye = new BABYLON.TargetCamera(`eye${index}`, new BABYLON.Vector3(x, 0, 0), scene);
                eye.isRigCamera = true;
                eye.rigParent = parent;
                eye.freezeProjectionMatrix(projection.clone());
                return eye;
            });
            parent._rigCameras.push(...eyes);
            // as WebXR sets it up: the output of the parent is a 2-layer multiview target
            const multiviewParent = parent as any;
            multiviewParent._resizeOrCreateMultiviewTexture(size, size);
            const output = multiviewParent._multiviewTexture;
            multiviewParent._multiviewTexture = null;
            parent.outputRenderTarget = output;
            parent._renderingMultiview = true;
            scene.activeCamera = parent;

            const createPanel = (name: string, x: number, color: Color3) => {
                const panel = BABYLON.MeshBuilder.CreatePlane(name, { size: 10 }, scene);
                panel.position.set(x, 0, 10);
                const material = new BABYLON.StandardMaterial(name, scene);
                material.disableLighting = true;
                material.emissiveColor = color;
                panel.material = material;
                return panel;
            };
            const panels = [createPanel("red", -5, BABYLON.Color3.Red()), createPanel("green", 5, BABYLON.Color3.Green())];

            // the background captured for the glass, as transmission captures it
            const background = new BABYLON.RenderTargetTexture("background", size, scene, { type: BABYLON.Constants.TEXTURETYPE_HALF_FLOAT });
            background.renderList = panels;
            background._renderEyeLayersInMultiview = true;

            const glass = new BABYLON.PBRMaterial("glass", scene);
            glass.albedoColor = BABYLON.Color3.Black();
            glass.metallic = 0;
            glass.roughness = 0;
            glass.subSurface.isRefractionEnabled = true;
            glass.subSurface.indexOfRefraction = 1;
            glass.subSurface.refractionTexture = background;
            const pane = BABYLON.MeshBuilder.CreatePlane("pane", { size: 20 }, scene);
            pane.position.z = 2;
            pane.material = glass;

            await scene.whenReadyAsync();
            for (let frame = 0; frame < 4; frame++) {
                scene.render();
            }

            // the pixel of each eye at a horizontal tangent of 0.3 (left eye) or -0.3 (right eye): through the glass, the left eye sees the
            // background 2.5 m right of the middle of the scene, and the right eye 2.5 m left of it. The left eye's view of the background,
            // sampled for the right eye, would show it 1.5 m right of the middle.
            const gl = (engine as any)._gl as WebGL2RenderingContext;
            const readPixel = (layer: number, x: number) => {
                const pixel = new Uint8Array(4);
                const framebuffer = gl.createFramebuffer();
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
                gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, output.renderTarget._colorTextureArray, 0, layer);
                gl.readPixels(x, size / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                gl.deleteFramebuffer(framebuffer);
                return Array.from(pixel);
            };
            const tangentToPixel = (tangent: number) => Math.round(((tangent / 0.5 + 1) / 2) * size);

            return {
                eyeLayers: !!background._eyeLayersTexture,
                left: readPixel(0, tangentToPixel(0.3)),
                right: readPixel(1, tangentToPixel(-0.3)),
                error: gl.getError(),
            };
        } finally {
            engine.dispose();
        }
    });

    test.skip("skipped" in result, "skipped" in result ? result.skipped : "");
    if ("skipped" in result) {
        return;
    }
    expect(result.error).toBe(0);
    expect(result.eyeLayers).toBe(true);
    // green for the left eye, red for the right eye
    expect(result.left[1]).toBeGreaterThan(128);
    expect(result.left[0]).toBeLessThan(64);
    expect(result.right[0]).toBeGreaterThan(128);
    expect(result.right[1]).toBeLessThan(64);
});
